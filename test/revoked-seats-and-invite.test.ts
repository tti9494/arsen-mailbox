import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker, { newKey, sha256hex, type Env } from "../src/app";

const challenge = "XXXX.DUMMY.TOKEN.XXXX";
const local: Env = {
  ...env,
  PUBLIC_BASE_URL: undefined,
  KEY_EPOCH: "0",
  SOURCE_HASH_KEY: "revoked-seats-invite-test",
  TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
  SIGNUP_OPEN: "invite",
};
const db = env.DB;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (url: string, request: RequestInit) => {
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    return Response.json({ success: (request.body as URLSearchParams).get("response") === challenge });
  }));
});
afterEach(() => vi.unstubAllGlobals());

function call(path: string, method = "GET", key?: string, body?: object, bindings: Env = local) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key?.startsWith("amk_")) headers["x-mailbox-key"] = key;
  else if (key) headers.authorization = "Bearer " + key;
  return worker.fetch(new Request("http://127.0.0.1" + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  }), bindings);
}

async function ok<T = Record<string, unknown>>(response: Promise<Response>): Promise<T> {
  const res = await response;
  expect(res.status).toBe(200);
  return res.json<T>();
}

const fragment = (link: string, name = "i") => new URLSearchParams(new URL(link).hash.slice(1)).get(name)!;

it("excludes revoked=1 participants from room seat limits across participant add, reissue, and share invites", async () => {
  const spaceId = newKey("fixture_");
  const owner = newKey("ams_");
  await db.prepare(
    "INSERT INTO spaces(id,key_hash,key_epoch,participant_limit,created_at,last_seen_at) VALUES(?,?,0,3,unixepoch(),unixepoch())",
  ).bind(spaceId, await sha256hex(owner)).run();

  const { room_id: room } = await ok<{ room_id: string }>(call("/api/rooms", "POST", owner, { name: "정원 회귀 테스트 방" }));
  const base = `/api/rooms/${room}`;

  // Fill remaining 2 seats (owner + 1 human + 1 assistant = 3 active == participant_limit).
  const human1 = await ok<{ participant_id: string }>(
    call(`${base}/participants`, "POST", owner, { kind: "human", name: "사람1" }),
  );
  const bot1 = await ok<{ participant_id: string }>(
    call(`${base}/participants`, "POST", owner, { kind: "assistant", name: "비서1", ai_type: "claude" }),
  );

  expect((await call(`${base}/participants`, "POST", owner, { kind: "human", name: "초과인원" })).status).toBe(429);
  expect((await ok<{ seats: number }>(call(`${base}/invites`, "GET", owner))).seats).toBe(0);
  expect((await call(`${base}/invites`, "POST", owner, { max_uses: 1, hours: 24 })).status).toBe(429);

  // Revoke both non-owner participants -> 2 active seats become available again.
  await ok(call(`${base}/participants/${human1.participant_id}/revoke`, "POST", owner));
  await ok(call(`${base}/participants/${bot1.participant_id}/revoke`, "POST", owner));
  expect((await ok<{ seats: number }>(call(`${base}/invites`, "GET", owner))).seats).toBe(2);

  // Add 1 assistant -> 2 active, 1 seat left.
  const bot2 = await ok<{ participant_id: string }>(
    call(`${base}/participants`, "POST", owner, { kind: "assistant", name: "비서2", ai_type: "chatgpt" }),
  );
  expect((await ok<{ seats: number }>(call(`${base}/invites`, "GET", owner))).seats).toBe(1);

  // Share invite requesting 2 seats is still rejected; requesting 1 seat succeeds and join fills the last seat.
  expect((await call(`${base}/invites`, "POST", owner, { max_uses: 2, hours: 24 })).status).toBe(429);
  const invite = await ok<{ link: string }>(call(`${base}/invites`, "POST", owner, { max_uses: 1, hours: 24 }));
  const joined = await ok<{ participant_id: string }>(
    call("/api/invites/join", "POST", undefined, {
      invite: fragment(invite.link),
      room_id: room,
      name: "초대손님",
      turnstile: challenge,
    }),
  );

  // Now active == 3 (owner + bot2 + joined). Adding or reissuing a revoked seat must be refused.
  expect((await ok<{ seats: number }>(call(`${base}/invites`, "GET", owner))).seats).toBe(0);
  expect((await call(`${base}/participants`, "POST", owner, { kind: "human", name: "추가실패" })).status).toBe(429);
  expect((await call(`${base}/participants/${human1.participant_id}/reissue`, "POST", owner, {})).status).toBe(429);
  // Reissuing an already active seat keeps active count unchanged and succeeds.
  expect((await call(`${base}/participants/${bot2.participant_id}/reissue`, "POST", owner, {})).status).toBe(200);

  // Revoking the joined participant frees 1 seat again, allowing a new human to be added and blocking the next.
  await ok(call(`${base}/participants/${joined.participant_id}/revoke`, "POST", owner));
  expect((await ok<{ seats: number }>(call(`${base}/invites`, "GET", owner))).seats).toBe(1);
  await ok(call(`${base}/participants`, "POST", owner, { kind: "human", name: "새손님" }));
  expect((await call(`${base}/participants`, "POST", owner, { kind: "human", name: "다시초과" })).status).toBe(429);
});

it("refuses signup on an expired/exhausted invite code and allows signup after extending that existing row via UPDATE", async () => {
  const code = newKey("invite_test_");
  const codeHash = await sha256hex(code);
  await db.prepare(
    "INSERT INTO invite_codes(code_hash,created_at,max_uses,used,expires_at,note) VALUES(?,unixepoch()-86400,100,100,unixepoch()-3600,'common-test')",
  ).bind(codeHash).run();

  // Before UPDATE: expired & exhausted -> 403 forbidden.
  const denied = await call("/api/spaces", "POST", undefined, { invite: code, turnstile: challenge });
  expect(denied.status).toBe(403);

  // Extend the existing row via UPDATE (no INSERT, preserve used=100).
  await db.prepare(
    "UPDATE invite_codes SET expires_at=unixepoch()+90*86400, max_uses=used+200 WHERE code_hash=?",
  ).bind(codeHash).run();

  // After UPDATE: signup succeeds with 200 and increments used to 101.
  const created = await ok<{ space_id: string; key: string }>(
    call("/api/spaces", "POST", undefined, { invite: code, turnstile: challenge }),
  );
  expect(created.space_id).toBeTruthy();
  const row = await db.prepare("SELECT used, max_uses FROM invite_codes WHERE code_hash=?").bind(codeHash).first<{ used: number; max_uses: number }>();
  expect(row).toEqual({ used: 101, max_uses: 300 });
});
