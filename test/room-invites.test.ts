import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker, { newKey, sha256hex, type Env } from "../src/app";

const challenge = "XXXX.DUMMY.TOKEN.XXXX";
const local = {
  ...env, PUBLIC_BASE_URL: undefined, KEY_EPOCH: "0", SOURCE_HASH_KEY: "room-invites-test-fixture",
  TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
};
const db = env.DB;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (url: string, request: RequestInit) => {
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    return Response.json({ success: (request.body as URLSearchParams).get("response") === challenge });
  }));
});
afterEach(() => vi.unstubAllGlobals());

function call(path: string, method = "GET", key?: string, body?: object, bindings: Env = local, extras = {}) {
  const headers: Record<string, string> = { "content-type": "application/json", ...extras };
  if (key?.startsWith("amk_")) headers["x-mailbox-key"] = key;
  else if (key) headers.authorization = "Bearer " + key;
  return worker.fetch(new Request("http://127.0.0.1" + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  }), bindings);
}

type Reply = {
  room_id: string; key: string; participant_id: string; human_link: string; link: string; error: string;
  invite: { status: string; max_uses: number; used_count: number }; participants: { name: string }[];
  created_at: number; expires_at: number; id: number;
};
async function ok(response: Promise<Response>) {
  const res = await response;
  expect(res.status).toBe(200);
  return res.json<Reply>();
}
async function fixture(limit = 15) {
  const id = newKey("fixture_");
  const owner = newKey("ams_");
  await db.prepare("INSERT INTO spaces(id,key_hash,key_epoch,participant_limit,created_at,last_seen_at) VALUES(?,?,0,?,unixepoch(),unixepoch())")
    .bind(id, await sha256hex(owner), limit).run();
  const { room_id: room } = await ok(call("/api/rooms", "POST", owner, { name: "같이 보는 방" }));
  const path = `/api/rooms/${room}`;
  const invites = path + "/invites";
  const member = (name: string) => ok(call(path + "/participants", "POST", owner, { kind: "human", name }));
  const issue = (max: number, hours?: number) => ok(call(invites, "POST", owner, { max_uses: max, hours }));
  return { id, owner, room, path, invites, member, issue };
}
const fragment = (link: string, name = "i") => new URLSearchParams(new URL(link).hash.slice(1)).get(name)!;
const join = (link: string, room: string, name: string, turnstile = challenge) =>
  call("/api/invites/join", "POST", undefined, { invite: fragment(link), room_id: room, name, turnstile });

it("allows room owners to issue a share link with a 24-hour default and enforces role, room and Turnstile boundaries", async () => {
  const a = await fixture();
  const b = await fixture();
  const old = await a.member("기존 손님");
  const issued = await a.issue(3);
  expect(issued.expires_at - issued.created_at).toBe(86400);
  expect(new URL(issued.link).pathname).toBe(`/r/${a.room}/`);
  expect((await call(a.invites, "GET", b.owner)).status).toBe(404);
  expect((await call(a.invites, "GET", old.key)).status).toBe(403);
  expect((await call(a.invites, "DELETE", old.key)).status).toBe(403);
  expect((await call(a.path + "/messages", "GET", fragment(issued.link))).status).toBe(403);
  const wrongRoom = await join(issued.link, b.room, "잘못된 방");
  expect(wrongRoom.status).toBe(403);
  expect(await wrongRoom.json()).toEqual({ error: "invite_unavailable" });
  const failedChallenge = await join(issued.link, a.room, "확인 실패", "rejected");
  expect(failedChallenge.status).toBe(403);
  expect(await failedChallenge.json()).toEqual({ error: "human_verification_failed" });
  const input = { invite: fragment(issued.link), room_id: a.room, name: "다온", turnstile: challenge };
  expect((await call("/api/invites/join", "POST", undefined, input, local, { origin: "https://elsewhere.test" })).status).toBe(403);
  expect((await call("/api/invites/join", "POST", a.owner, input)).status).toBe(400);
  expect((await call("/api/invites/join", "POST", undefined, input, { ...local, TURNSTILE_SECRET: "" })).status).toBe(403);
  const response = await call(a.invites, "GET", a.owner);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.text()).not.toContain(fragment(issued.link));
  expect(await db.prepare("SELECT token_hash FROM room_invites WHERE room_id=?").bind(a.room).first("token_hash"))
    .toBe(await sha256hex(fragment(issued.link)));
});

it("gives distinct human keys for the same invite and rolls back duplicate name claims", async () => {
  const a = await fixture();
  const issued = await a.issue(4);
  const results = await Promise.all([
    join(issued.link, a.room, "다온"),
    join(issued.link, a.room, "다온"),
    join(issued.link, a.room, "마루"),
  ]);
  expect(results.map(r => r.status).sort()).toEqual([200, 200, 409]);
  const joined = await Promise.all(results.filter(r => r.ok).map(r => r.json<Reply>()));
  const keys = joined.map(value => fragment(value.link, "k"));
  expect(new Set(keys).size).toBe(2);
  expect(new Set(joined.map(value => value.participant_id)).size).toBe(2);
  for (const key of keys) {
    expect(key).toMatch(/^amk_[\w-]{32}$/);
    expect((await call(a.path + "/messages", "GET", key)).status).toBe(200);
  }
  const info = await ok(call(a.invites, "GET", a.owner));
  expect(info.invite.used_count).toBe(2);
  expect(info.participants.map(p => p.name).sort()).toEqual(["다온", "마루"]);
  const sent = await ok(call(a.path + "/messages", "POST", keys[0], { text: "암호화되는 회의 메모" }));
  const row = await db.prepare("SELECT body,body_seal FROM messages WHERE id=?").bind(sent.id).first();
  expect(row?.body).not.toBe("암호화되는 회의 메모");
  expect(row?.body_seal).not.toBe("legacy-v0");
});

it("consumes the last use once and enforces current room capacity independently of the issuance limit", async () => {
  const a = await fixture(3);
  const first = await a.issue(1);
  const responses = await Promise.all([join(first.link, a.room, "다온"), join(first.link, a.room, "마루")]);
  expect(responses.map(r => r.status).sort()).toEqual([200, 403]);
  expect((await ok(call(a.invites, "GET", a.owner))).invite).toMatchObject({ status: "full", used_count: 1 });
  expect((await call(a.invites, "POST", a.owner, { max_uses: 2, hours: 24 })).status).toBe(429);
  const second = await a.issue(1);
  await a.member("별도 초대");
  expect((await join(second.link, a.room, "정원 초과")).status).toBe(429);
  expect((await ok(call(a.invites, "GET", a.owner))).invite.used_count).toBe(0);
});

it("rotates, expires and revokes links while keeping existing personal credentials and join history valid", async () => {
  const a = await fixture();
  const old = await a.member("기존 손님");
  const first = await a.issue(2);
  const joined = await ok(join(first.link, a.room, "다온"));
  const second = await a.issue(2, 1);
  expect((await join(first.link, a.room, "마루")).status).toBe(403);
  await db.prepare("UPDATE room_invites SET expires_at=unixepoch() WHERE room_id=?").bind(a.room).run();
  const expired = await join(second.link, a.room, "마루");
  expect(expired.status).toBe(403);
  expect(await expired.json()).toEqual({ error: "invite_unavailable" });
  expect((await ok(call(a.invites, "GET", a.owner))).invite.status).toBe("expired");
  const third = await a.issue(2);
  await ok(call(a.invites, "DELETE", a.owner, undefined, { ...local, KEY_EPOCH: "closed" }));
  const canceled = await join(third.link, a.room, "마루");
  expect(canceled.status).toBe(403);
  expect(await canceled.json()).toEqual({ error: "invite_unavailable" });
  expect((await ok(call(a.invites, "GET", a.owner))).invite.status).toBe("revoked");
  expect((await call(a.path + "/messages", "GET", fragment(old.human_link, "k"))).status).toBe(200);
  expect((await call(a.path + "/messages", "GET", fragment(joined.link, "k"))).status).toBe(200);
  expect((await ok(call(a.invites, "GET", a.owner))).participants.map(p => p.name)).toEqual(["다온"]);
});

it("blocks pending lost-key deletion and owner key rotation and cleans up on room removal", async () => {
  const a = await fixture();
  const first = await a.issue(2);
  await db.prepare(
    "INSERT INTO ops_loss_requests(receipt,space_id,created_at,deadline,requested_by,key_epoch) VALUES('invite-loss',?,unixepoch(),unixepoch()+604800,'ops-fixture',0)",
  ).bind(a.id).run();
  expect((await join(first.link, a.room, "새 참가자")).status).toBe(403);
  expect(await db.prepare("SELECT state FROM ops_loss_requests WHERE receipt='invite-loss'").first("state")).toBe("pending");
  const { key } = await ok(call("/api/me/rotate", "POST", a.owner));
  expect((await join(first.link, a.room, "새 참가자")).status).toBe(403);
  expect((await ok(call(a.invites, "GET", key))).invite.status).toBe("revoked");
  const issue = await ok(call(a.invites, "POST", key, { max_uses: 2 }));
  const who = await ok(join(issue.link, a.room, "새 참가자"));
  await ok(call(a.path, "DELETE", key, { confirm: "삭제" }));
  expect(await db.prepare("SELECT room_id FROM room_invites WHERE room_id=?").bind(a.room).first()).toBeNull();
  expect(await db.prepare("SELECT participant_id FROM room_invite_members WHERE participant_id=?").bind(who.participant_id).first()).toBeNull();
});
