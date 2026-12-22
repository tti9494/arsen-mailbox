// Usage: node test/space-rollback.mjs /path/to/frozen-v2.10.2
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_readConfig, unstable_splitSqlQuery } from "wrangler";
const old = process.argv[2], dir = await mkdtemp(join(tmpdir(),"room-rollback-"));
assert.ok(old);
const hash = x => createHash("sha256").update(x).digest("hex");
const key = randomBytes(32);
const {vars, compatibility_date} = unstable_readConfig({config:"src/wrangler.local.jsonc"});
async function opts(cwd) {
  const bundle = await build({absWorkingDir:resolve(cwd),entryPoints:["src/index.ts"],bundle:true,format:"esm",write:false});
  return convertV4MiniflareOptions({host:"127.0.0.1",port:0,modules:true,script:bundle.outputFiles[0].text,
    compatibilityDate:compatibility_date,d1Databases:["DB"],d1Persist:dir,logRequests:false,unsafeRegisterWorker:false,
    bindings:{...vars, KEY_EPOCH:"17", BODY_KEYRING:JSON.stringify({active:hash(key),keys:[key.toString("base64")]})},
    outboundService:async req=>req.url==="https://challenges.cloudflare.com/turnstile/v0/siteverify"?
      Response.json({success:true}):new Response(null,{status:502})});
}
const next = await opts("."), prior = await opts(old);
const mf = new Miniflare(prior);
async function sqlFile(file) {
  const db = await mf.getD1Database("DB");
  await db.batch(unstable_splitSqlQuery(await readFile(file,"utf8")).map(s=>db.prepare(s)));
}
async function request(path, method, key, body, status=200) {
  const result=await mf.dispatchFetch("http://127.0.0.1"+path,{method,headers:{"content-type":"application/json",
    ...(key?.startsWith("ams_")?{authorization:"Bearer "+key}:key?{"x-mailbox-key":key}:{})},
    ...(body?{body:JSON.stringify(body)}:{})});
  assert.equal(result.status,status,method+" "+path.split("/").at(-1));
  return result.json();
}
try {
  for(const file of (await readdir(join(old,"migrations"))).filter(n=>n.endsWith(".sql")).sort()) await sqlFile(join(old,"migrations",file));
  let db=await mf.getD1Database("DB");
  const invite="ami_"+randomBytes(24).toString("hex");
  await db.prepare("INSERT INTO invite_codes(code_hash,created_at,max_uses,expires_at) VALUES(?,unixepoch(),2,unixepoch()+300)").bind(hash(invite)).run();
  const {key:owner}=await request("/api/spaces","POST",null,{invite,turnstile:"XXXX.DUMMY.TOKEN.XXXX"});
  const {room_id}=await request("/api/rooms","POST",owner,{name:"원복 시험"});
  const path="/api/rooms/"+room_id, member=path+"/participants", posts=path+"/messages";
  const a=await request(member,"POST",owner,{name:"가람",kind:"assistant",ai_type:"chatgpt"});
  const b=await request(member,"POST",owner,{name:"누리",kind:"assistant",ai_type:"gemini"});
  const other=await request("/api/rooms","POST",owner,{name:"다른 방"});
  const otherPath="/api/rooms/"+other.room_id;
  const outsider=await request(otherPath+"/participants","POST",owner,{name:"손님",kind:"human"});
  await sqlFile("migrations/0029_assistant_access.sql");await mf.setOptions(next);
  const note="공유 메모\n원복 후에도 있는 메모 🪴";
  await request(posts,"POST",owner,{text:note});
  db=await mf.getD1Database("DB");
  const data=await db.prepare("SELECT body,body_seal FROM messages WHERE room_id=?").bind(room_id).first();
  assert.equal(data.body,"");assert.ok(data.body_seal.startsWith("gcm1."));
  await request(posts,"GET",outsider.key,null,403);
  assert.ok(!(await request(otherPath+"/messages","GET",owner)).messages.some(m=>m.text===note));
  await request(member+"/"+a.participant_id,"PATCH",owner,{assistant_enabled:false});
  await request(member+"/"+b.participant_id+"/revoke","POST",owner,{});
  const before=await db.prepare("SELECT key_hash FROM participants WHERE id=?").bind(a.participant_id).first("key_hash");
  await sqlFile("scripts/space-downgrade.sql");
  await mf.setOptions(prior);
  await request(posts,"GET",a.key,null,403);await request(posts,"GET",b.key,null,403);
  assert.ok((await request(posts+"?since=0","GET",owner)).messages.some(m=>m.text===note));
  await request(posts,"POST",owner,{text:"되돌린 방의 대화"});
  await mf.setOptions(next);await sqlFile("scripts/space-resume.sql");db=await mf.getD1Database("DB");
  assert.deepEqual(await db.prepare("SELECT key_hash,revoked,assistant_enabled FROM participants WHERE id=?").bind(a.participant_id).first(),
    {key_hash:before,revoked:0,assistant_enabled:0});
  await request(posts,"GET",a.key,null,403);await request(posts,"GET",b.key,null,403);
  await request(member+"/"+a.participant_id,"PATCH",owner,{assistant_enabled:true});
  await request(posts,"GET",a.key);
  console.log("PASS original generation, encrypted note, room isolation, prior chat and permanent revocation");

  const downgrade = () => sqlFile("scripts/space-downgrade.sql");
  const resume = () => sqlFile("scripts/space-resume.sql");
  const toggle = (seat, on, status = 200) => request(member + "/" + seat.participant_id,
    "PATCH", owner, {assistant_enabled:on}, status);
  const manage = (seat, action) => request(member + "/" + seat.participant_id + "/" + action, "POST", owner, {});
  const access = (credential, status) => request(posts, "GET", credential, null, status);
  const state = async id => (await mf.getD1Database("DB")).prepare(
    "SELECT revoked,assistant_enabled,key_epoch FROM participants WHERE id=?").bind(id).first();

  await toggle(a, false);
  assert.deepEqual(await state(a.participant_id), {revoked:0, assistant_enabled:0, key_epoch:-18});
  const rotated = await manage(a, "reissue");
  assert.equal(rotated.assistant_enabled, 0);
  await access(rotated.key, 403);
  await Promise.all([downgrade(), toggle(a, true)]);
  await access(rotated.key, 200);
  await Promise.all([downgrade(), toggle(a, false)]);
  await downgrade();
  await mf.setOptions(prior);
  await access(rotated.key, 403);
  const activeSeat = await request(member, "POST", owner, {name:"파랑",kind:"assistant",ai_type:"gemini"});
  await request(posts, "POST", owner, {text:"대리 답장", relayed_for:a.participant_id},404);
  await request(posts, "POST", owner, {text:"@가람 → @파랑 순서대로"},404);
  const broadcast = await request(posts, "POST", owner, {text:"@전체 오늘 일정"});
  const view = await request(posts+"?since=0", "GET", activeSeat.key);
  assert.deepEqual(view.questions.filter(q => q.question_id===broadcast.id).map(q=>q.participant_id),
    [activeSeat.participant_id]);
  const legacyKey = await manage(a, "reissue");
  await access(legacyKey.key, 200);
  await access(rotated.key, 403);
  assert.deepEqual(await state(a.participant_id), {revoked:0, assistant_enabled:1, key_epoch:17});
  await mf.setOptions(next);
  await resume();
  await resume();
  await request(posts,"POST",owner,{text:"@가람 재상향 후 회신 확인"});
  await access(legacyKey.key, 200);
  await toggle(a, false);
  await downgrade();
  await mf.setOptions(prior);
  await manage(a, "revoke");
  await mf.setOptions(next);
  await Promise.all([resume(), resume()]);
  await toggle(a, true, 404);
  assert.equal((await state(a.participant_id)).revoked, 1);
  await access(legacyKey.key, 403);
  console.log("PASS new OFF reissue, old usable reissue, old-key denial, interleaved ON/OFF, repeat and permanent revoke");

  // A second synthetic space contains only paused seats and has no outstanding send tickets.
  const second = await request("/api/spaces", "POST", null, {invite,turnstile:"XXXX.DUMMY.TOKEN.XXXX"});
  async function pausedRoom(name) {
    const created = await request("/api/rooms","POST",second.key,{name});
    const url = "/api/rooms/" + created.room_id;
    const seat = await request(url+"/participants","POST",second.key,{name:"연두",kind:"assistant",ai_type:"gemini"});
    await request(url+"/participants/"+seat.participant_id,"PATCH",second.key,{assistant_enabled:false});
    return {created,url,seat};
  }
  const bulk = await pausedRoom("일괄 폐기");
  await downgrade();
  await mf.setOptions(prior);
  const revoked = await request("/api/me/participants/revoke-all","POST",second.key,{});
  assert.equal(revoked.revoked_count, 1);
  await mf.setOptions(next);
  await resume();
  await request(bulk.url+"/participants/"+bulk.seat.participant_id,"PATCH",second.key,{assistant_enabled:true},404);
  assert.equal((await state(bulk.seat.participant_id)).revoked,1);
  await request(bulk.url+"/messages","GET",bulk.seat.key,null,403);
  console.log("PASS legacy revoke-all with only OFF seats, count and new owner roster");

  const small = await pausedRoom("즉시 삭제");
  const large = await pausedRoom("지연 삭제");
  const closing = await pausedRoom("공간 삭제");
  db = await mf.getD1Database("DB");
  await db.prepare("WITH RECURSIVE generated(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM generated WHERE n<8000)"+
    " INSERT INTO messages(room_id,participant_id,body,body_hash,created_at) SELECT ?,?,'test','row-'||n,unixepoch() FROM generated")
    .bind(large.created.room_id,large.created.owner_participant_id).run();
  await downgrade();
  await mf.setOptions(prior);
  assert.deepEqual(await request(small.url,"DELETE",second.key), {deleted:true});
  assert.deepEqual(await request(large.url,"DELETE",second.key), {deleted:true,cleanup_pending:true});
  await request("/api/me","DELETE",second.key,{confirm:"삭제"});
  await mf.setOptions(next);
  await resume();
  await resume();
  assert.equal(await state(small.seat.participant_id), null);
  for (const room of [large,closing]) {
    assert.equal((await state(room.seat.participant_id)).revoked,1);
    await request(room.url+"/messages","GET",room.seat.key,null,403);
  }
  await request("/api/me","GET",second.key,null,403);
  assert.ok((await request(posts+"?since=0","GET",owner)).messages.some(m=>m.text===note));
  console.log("PASS immediate and deferred room deletion, space deletion, neighbor isolation, replay after interruption");
} finally {await mf.dispose();await rm(dir,{recursive:true,force:true});}
