import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import worker, { newKey, sha256hex, type Env } from "../src/app";

const local = { ...env, KEY_EPOCH: "0", SOURCE_HASH_KEY: "entry-gate-test-fixture" };
const db = env.DB;

async function request(path: string, key?: string, method = "GET", body?: object, bindings: Env = local) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key?.startsWith("amk_")) headers["x-mailbox-key"] = key;
  else if (key) headers.authorization = "Bearer " + key;
  return worker.fetch(new Request("http://127.0.0.1" + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  }), bindings);
}

async function fixture(nickname = "보름") {
  const id = newKey("fixture_");
  const owner = newKey("ams_");
  await db.prepare("INSERT INTO spaces(id,key_hash,key_epoch,created_at,last_seen_at,nickname) VALUES(?,?,0,unixepoch(),unixepoch(),?)")
    .bind(id, await sha256hex(owner), nickname).run();
  const roomResponse = await request("/api/rooms", owner, "POST", { name: "검토방" });
  expect(roomResponse.status).toBe(200);
  const { room_id } = await roomResponse.json<{ room_id: string }>();
  const path = `/api/rooms/${room_id}`;
  async function add(name: string, kind: string) {
    const response = await request(path + "/participants", owner, "POST", { name, kind });
    expect(response.status).toBe(200);
    return response.json<{ key: string; participant_id: string }>();
  }
  return { id, owner, room_id, path, add };
}

it("only returns the intended owner's or person's display identity and keeps credential scopes separate", async () => {
  const { owner, room_id, path, add } = await fixture();
  const guest = await add("다온", "human");
  const assistant = await add("가람", "assistant");
  expect(await (await request("/api/me/entry", owner)).json()).toEqual({ name: "보름", room_name: null });
  expect(await (await request("/api/me/entry/" + room_id, owner)).json()).toEqual({ name: "보름", room_name: "검토방" });
  expect(await (await request(path + "/entry", guest.key)).json()).toEqual({ name: "다온", room_name: "검토방" });
  expect((await request("/api/me/entry/other", owner)).status).toBe(404);
  expect((await request("/api/rooms/other/entry", guest.key)).status).toBe(403);
  expect(await (await request(path + "/entry", assistant.key)).json()).toEqual({ name: "가람", room_name: "검토방" });
  expect((await request(path + "/participants", assistant.key)).status).toBe(403);
  expect((await request(path + "/entry", owner)).status).toBe(401);
  expect((await request("/api/me/entry", guest.key)).status).toBe(401);
  expect((await request(path + "/entry")).status).toBe(401);
});

it("leaves the pending loss request and unread activity unchanged until normal entry", async () => {
  const { id, owner, path, add } = await fixture("저녁");
  const guest = await add("다온", "human");
  await db.prepare(
    "INSERT INTO ops_loss_requests(receipt,space_id,created_at,deadline,requested_by,key_epoch) VALUES('entry-loss',?,unixepoch(),unixepoch()+604800,'ops-fixture',0)",
  ).bind(id).run();
  expect((await request("/api/me/entry", owner)).status).toBe(200);
  expect((await request(path + "/entry", guest.key)).status).toBe(200);
  expect(await db.prepare("SELECT state FROM ops_loss_requests WHERE receipt='entry-loss'").first("state")).toBe("pending");
  expect(await db.prepare("SELECT first_read_at FROM participants WHERE id=?").bind(guest.participant_id).first("first_read_at")).toBeNull();
  await db.prepare("UPDATE participants SET revoked=1 WHERE id=?").bind(guest.participant_id).run();
  expect((await request(path + "/entry", guest.key)).status).toBe(403);
  expect((await request(path + "/entry", guest.key, "GET", undefined, { ...local, KEY_EPOCH: "closed" })).status).toBe(503);
});
