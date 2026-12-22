import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import worker, { sha256hex, type Env } from "../src/app";
import { live, session } from "../src/account-session";
import { dayStart, readWriteEstimate, STOP_MUTATIONS } from "../src/budget";
import { LIMITS } from "../src/policy";
import { roomStore } from "../src/room-store";
import { routeStore } from "../src/store";
import { spaceCredential } from "../src/v2";

const origin = "http://127.0.0.1:18157", product = "gureumsongi-study";
const local: Env = {...env, KEY_EPOCH:"0", SOURCE_HASH_KEY:"fixture", ACCOUNT_ORIGIN:origin};
const db = local.DB;
async function fixture() {
  const account = crypto.randomUUID(), space = crypto.randomUUID(), room = crypto.randomUUID();
  const raw = crypto.randomUUID(), key = "ams_" + crypto.randomUUID().replaceAll("-","");
  const headers = {cookie:"arsen_session="+raw, origin, "content-type":"application/json"};
  const proof = {...headers, authorization:"Bearer "+key};
  const request = (path:string, headers:HeadersInit, body?:object) => new Request(origin+path,{
    method:body?"POST":"GET",headers,body:body ? JSON.stringify(body) : undefined});
  await db.batch([
    db.prepare("INSERT INTO accounts(id,email) VALUES(?,?)").bind(account,account+"@example.test"),
    db.prepare("INSERT INTO account_sessions(digest,account_id,expires,epoch) VALUES(?,?,unixepoch()+300,0)").bind(await sha256hex(raw),account),
    db.prepare("INSERT INTO spaces(id,key_hash,key_epoch,created_at,last_seen_at) VALUES(?,?,0,unixepoch(),unixepoch())").bind(space,await sha256hex(key)),
    db.prepare("INSERT INTO account_spaces(space_id,account_id) VALUES(?,?)").bind(space,account),
    db.prepare("INSERT INTO rooms(id,owner_id,name,created_at) VALUES(?,?,?,unixepoch())").bind(room,space,"시험 회의실"),
  ]);
  const claimRequest = () => request("/api/store/claim/"+product,headers,{});
  const ownerRequest = request("/api/room-store/rooms",proof);
  const verified = (await session(claimRequest(),local))!;
  const principal = {accountId:account, epoch:verified.epoch, guard:live(local,verified)};
  const owner = await spaceCredential(ownerRequest,local,false,true,2,null);
  const setting = (version:string|null, prior:string|null) => ({product_id:product,version,expected_version:prior});
  const path = "/api/room-store/rooms/"+room+"/settings";
  return {account,space,room,principal,owner,claimRequest,setting,
    claim:()=>worker.fetch(claimRequest(),local),
    change:(version:string|null, prior:string|null)=>worker.fetch(request(path,proof,setting(version,prior)),local),
    entitlement:()=>db.prepare("SELECT COUNT(*) n FROM store_entitlements WHERE account_id=?").bind(account).first<number>("n"),
    installed:()=>db.prepare("SELECT version FROM store_room_settings WHERE room_id=?").bind(room).first<string>("version")};
}

it("meters free acquisition and room writes in one account window, including retries",async()=>{
  const f=await fixture();
  expect((await f.claim()).status).toBe(200);
  const limit=LIMITS.store_write[0];
  for(let i=1;i<limit;i++) expect((await f.claim()).status).toBe(200);
  expect((await f.claim()).status).toBe(429);
  expect((await f.change("1.0.1",null)).status).toBe(429);
  expect(await f.entitlement()).toBe(1); expect(await f.installed()).toBeNull();
});

it("accepts duplicate settings once and preserves the winning version during simultaneous choices",async()=>{
  const f=await fixture(); await f.claim();
  const results=await Promise.all([f.change("1.0.1",null), f.change("1.0.0",null)]);
  expect(results.map(r=>r.status).sort()).toEqual([200,409]);
  const winner=await f.installed(); expect(winner).toBeTruthy();
  expect((await f.change(winner,null)).status).toBe(200);
  expect((await f.change(null,winner)).status).toBe(200);
  expect((await f.change(null,winner)).status).toBe(200);
  expect(await f.installed()).toBeNull();
});

it("denies acquisition and installation at the daily write boundary without charging rejected requests",async()=>{
  const f=await fixture();await f.claim();
  const g=await fixture(), day=dayStart();
  const sql="SELECT count FROM rate_hits WHERE bucket='estimated_writes' AND subject='all' AND window_start=?";
  const old=await db.prepare(sql).bind(day).first<number>("count") ?? 0;
  const almostFull = STOP_MUTATIONS - 1 - ((await readWriteEstimate(db,day)) - old);
  try {
    await db.prepare("UPDATE rate_hits SET count=? WHERE bucket='estimated_writes' AND subject='all' AND window_start=?")
      .bind(almostFull,day).run();
    expect((await g.claim()).status).toBe(429); expect((await f.change("1.0.1",null)).status).toBe(429);
    expect(await g.entitlement()).toBe(0); expect(await f.installed()).toBeNull();
    expect(await db.prepare(sql).bind(day).first("count")).toBe(almostFull);
  } finally {
    await db.prepare("UPDATE rate_hits SET count=? WHERE bucket='estimated_writes' AND subject='all' AND window_start=?").bind(old,day).run();
  }
});

it.each(["logout","expiry","rotation","unlink","space-epoch","restore"] as const)(
  "rechecks a previously authenticated change after %s in the mutation batch",async transition=>{
    const f=await fixture(); await f.claim();
    const mutate=()=>roomStore(local,f.principal,f.owner,f.room,"POST",f.setting("1.0.1",null));
    const epoch=await db.prepare("SELECT value FROM mailbox_meta WHERE key='epoch_floor'").first<number>("value");
    try {
      if(transition==="logout") await db.prepare("DELETE FROM account_sessions WHERE account_id=?").bind(f.account).run();
      if(transition==="expiry") await db.prepare("UPDATE account_sessions SET expires=unixepoch() WHERE account_id=?").bind(f.account).run();
      if(transition==="rotation") await db.prepare("UPDATE spaces SET key_hash=? WHERE id=?").bind(await sha256hex(crypto.randomUUID()),f.space).run();
      if(transition==="unlink") await db.prepare("DELETE FROM account_spaces WHERE space_id=?").bind(f.space).run();
      if(transition==="space-epoch") await db.prepare("UPDATE spaces SET key_epoch=1 WHERE id=?").bind(f.space).run();
      if(transition==="restore") await db.prepare("INSERT OR REPLACE INTO mailbox_meta(key,value) VALUES('epoch_floor',1)").run();
      await expect(mutate()).rejects.toThrow(/v2_forbidden/);
      if(["logout","expiry","restore"].includes(transition))
        await expect(routeStore(f.claimRequest(),local,async()=>f.principal)).rejects.toThrow(/v2_forbidden/);
      expect(await f.installed()).toBeNull();
    } finally {
      if(transition==="restore") {
        if(epoch===null) await db.prepare("DELETE FROM mailbox_meta WHERE key='epoch_floor'").run();
        else await db.prepare("UPDATE mailbox_meta SET value=? WHERE key='epoch_floor'").bind(epoch).run();
      }
    }
});
