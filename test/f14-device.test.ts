import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import worker, { sha256hex } from "../src/app";

const home = "https://account.arsen-ai.com";
const box = "https://mailbox.arsen-ai.com";
const cfg = { ...env, ACCOUNT_ORIGIN: home, MAILBOX_ORIGIN: box, KEY_EPOCH: "0", SOURCE_HASH_KEY: "test" };
const db = env.DB;
const token = () => crypto.randomUUID().replaceAll("-", "");

async function device(account: string) {
  const parent = token(), child = token();
  const parentDigest = await sha256hex(parent);
  await db.batch([
    db.prepare("INSERT INTO account_sessions(digest,account_id,expires,epoch) VALUES(?,?,unixepoch()+600,0)")
      .bind(parentDigest, account),
    db.prepare("INSERT INTO account_sessions(digest,account_id,expires,epoch,audience,parent_digest) VALUES(?,?,unixepoch()+600,0,'mailbox',?)")
      .bind(await sha256hex(child), account, parentDigest),
  ]);
  return { home: "__Host-arsen_home_session=" + parent, box: "__Host-arsen_mailbox_session=" + child };
}

it("shares a linked room list only on independently proven devices and revokes the selected login", async () => {
  const owner = token(), other = token(), space = token(), key = "ams_" + token(), room = token();
  await db.batch([
    ...[owner, other].map(id => db.prepare("INSERT INTO accounts VALUES(?,?)").bind(id, id + "@example.test")),
    db.prepare("INSERT INTO spaces(id,key_hash,key_epoch,created_at,last_seen_at) VALUES(?,?,0,unixepoch(),unixepoch())")
      .bind(space, await sha256hex(key)),
    db.prepare("INSERT INTO account_spaces VALUES(?,?)").bind(space, owner),
    db.prepare("INSERT INTO rooms(id,owner_id,name,created_at) VALUES(?,?,?,unixepoch())").bind(room, space, "합성 방"),
  ]);
  const a = await device(owner), b = await device(owner), c = await device(other);
  const list = (cookie: string, proof?: string) => worker.fetch(new Request(box + "/api/room-store/rooms", {
    headers: { cookie, ...(proof ? { authorization: "Bearer " + proof } : {}) },
  }), cfg);
  for (const res of [await list(a.box), await list("", key), await list(c.box, key)]) {
    expect(res.ok).toBe(false);
    const body = await res.text();
    expect(body).not.toContain(room);
    expect(body).not.toContain("합성 방");
  }
  for (const d of [a, b]) {
    const res = await list(d.box, key);
    expect((await res.json<{ rooms: { id: string }[] }>()).rooms.map(r => r.id)).toEqual([room]);
  }
  await db.prepare("UPDATE rooms SET name='변경된 방' WHERE id=?").bind(room).run();
  const refreshed = await list(b.box, key);
  expect((await refreshed.json<{ rooms: { name: string }[] }>()).rooms[0].name).toBe("변경된 방");

  const exit = await worker.fetch(new Request(home + "/api/account/logout-device", {
    method: "POST", headers: { origin: home, cookie: a.home, "content-type": "application/json" }, body: "{}",
  }), cfg);
  expect(exit.status).toBe(200);
  expect((await exit.json<{ device_exit: string }>()).device_exit).toBe(box + "/device/logout");
  expect((await list(a.box, key)).ok).toBe(false);
  expect((await list(b.box, key)).ok).toBe(true);
  await db.prepare("DELETE FROM account_spaces WHERE space_id=?").bind(space).run();
  expect((await list(b.box, key)).ok).toBe(false);
});

it("accepts only a POST from the account origin for cross-host device cleanup", async () => {
  for (const [method, origin, status] of [["POST", home, 200], ["POST", "https://unknown.test", 403], ["GET", home, 403]] as const) {
    const res = await worker.fetch(new Request(box + "/device/logout", { method, headers: { origin } }), cfg);
    expect(res.status).toBe(status);
  }
});

it("keeps key-only entry and standalone account entry fixed", async () => {
  const exit = await worker.fetch(new Request(home + "/api/account/key-only"), cfg);
  expect(exit.status).toBe(303);
  expect(exit.headers.get("location")).toBe(box + "/app");
  expect(exit.headers.get("set-cookie")).toContain("Max-Age=0");
  const standalone = await worker.fetch(new Request(home + "/api/sso/start?destination=rooms"), { ...cfg, MAILBOX_ORIGIN: undefined });
  expect(standalone.headers.get("location")).toBe("/account");
});
