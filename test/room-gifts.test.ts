import { expect, it } from "vitest";
import worker, { purge, sha256hex } from "../src/app";
import { call, db, local, response, space } from "./assistant-fixture";

const outbox = "/api/me/room-gifts";
const incoming = "/api/room-gifts/";
type Space = Awaited<ReturnType<typeof space>>;
const create = (from: Space, name: string, template_id?: string) =>
  response(call(outbox, from.key, "POST", { name, template_id }));
const tokenOf = (link: string) => new URLSearchParams(new URL(link).hash.slice(1)).get("gift")!;
const preview = (to: Space, token: string, status = 200) => response(call(incoming + "preview", to.key, "POST", { token }), status);
const accept = (to: Space, token: string, status = 200) =>
  response(call(incoming + "accept", to.key, "POST", { token, confirm: true }), status);
const rooms = async (owner: Space) => (await response(call("/api/rooms", owner.key))).rooms;

it("issues a private offer and gives only the accepting space an independent templated room", async () => {
  const sender = await space(), recipient = await space();
  const existing = await response(call("/api/rooms", sender.key, "POST", { name: "보내는 공간의 원본" }));
  const path = "/api/rooms/" + existing.room_id;
  const source = await response(call(path + "/participants", sender.key, "POST",
    { kind: "assistant", name: "내 연결 비서", agent_scope: "reply", role_note: "원본 역할" }));
  const guest = await response(call(path + "/participants", sender.key, "POST", { name: "원본 손님", kind: "human" }));
  const provided = await response(call(path + "/participants", sender.key, "POST", {
    kind: "assistant", name: "원본 API 비서", ai_type: "chatgpt",
    byok: { api_key: "fixture_gift_unshared_001", provider: "openai", daily_cap: 2, consent: "room-message-v1" },
  }, { ...local, BYOK_ENABLED: "on" }));
  await response(call(path + "/messages", sender.key, "POST", { text: "원래 방의 비공개 대화" }));
  await response(call(outbox, sender.key, "POST", { name: "원본 넘기기", room_id: existing.room_id }), 400);
  await response(call(outbox, sender.key, "POST", { name: "원본 복사", clone_assistants: [source.participant_id] }), 400);
  await response(call(outbox, guest.key, "POST", { name: "역할 제한" }), 403);
  const issued = await create(sender, "새 검수실", "review");
  const token = tokenOf(issued.gift_link);
  expect(new URL(issued.gift_link).search).toBe("");
  expect(token).toMatch(/^amg_[\w-]{32}$/);
  expect(await db.prepare("SELECT token_hash FROM room_gifts WHERE id=?").bind(issued.id).first("token_hash"))
    .toBe(await sha256hex(token));
  const outgoing = await response(call(outbox, sender.key));
  expect(outgoing.gifts).toEqual([expect.objectContaining({ id: issued.id, room_name: "새 검수실" })]);
  expect(JSON.stringify(outgoing)).not.toContain(token);
  await response(call(path + "/messages", sender.key, "POST", { text: issued.gift_link }), 400);
  await response(call(incoming + "preview", guest.key, "POST", { token }), 403);
  await response(worker.fetch(new Request("http://127.0.0.1" + incoming + "preview", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }),
  }), local), 401);
  await preview(sender, token, 404);
  await accept(sender, token, 404);
  await response(call(incoming + "accept", recipient.key, "POST", { token, confirm: false }), 400);
  expect(await preview(recipient, token)).toMatchObject({ state: "pending", room_name: "새 검수실", template: "코드·QA 검수",
    roles: ["코드 검토", "품질 검토"] });
  expect(await rooms(recipient)).toHaveLength(0);
  expect(await rooms(sender)).toHaveLength(1);

  const settled = await accept(recipient, token);
  expect(settled).toEqual({ state: "accepted", room_id: expect.any(String) });
  expect(settled.room_id).not.toBe(existing.room_id);
  expect(await accept(recipient, token)).toEqual(settled);
  expect(await preview(recipient, token)).toEqual(settled);
  expect(await rooms(recipient)).toHaveLength(1);
  const target = "/api/rooms/" + settled.room_id;
  await response(call(target + "/participants", sender.key), 404);
  await response(call(target + "/messages", guest.key), 403);
  await response(call(target + "/messages", source.key, "GET", undefined, local, undefined, true), 403);
  await response(call(path + "/messages", recipient.key), 404);
  const roster = await response(call(target + "/participants", recipient.key));
  expect(roster.participants.map((p: { name: string }) => p.name)).toEqual(["공간 주인", "코드 검토", "품질 검토"]);
  const starter = roster.participants[1];
  expect(starter).toMatchObject({ agent_scope: null, byok: null });
  const renewed = await response(call(target + "/participants/" + starter.participant_id + "/reissue", recipient.key, "POST", {}));
  expect(renewed.key).not.toBe(source.key);
  await response(call(path + "/messages", renewed.key), 403);
  expect(await response(call(target + "/room_scene", recipient.key))).toEqual({ room_scene: "dark-office" });
  const messages = await response(call(target + "/messages", recipient.key));
  expect(messages.messages.map((m: { text: string }) => m.text)).toEqual([expect.stringContaining("변경 목적")]);
  expect(await db.prepare("SELECT body,body_seal FROM messages WHERE room_id=?").bind(settled.room_id).first())
    .toMatchObject({ body: "", body_seal: expect.stringMatching(/^gcm1\./) });
  expect(await db.prepare("SELECT count(*) AS n FROM participant_ai_keys WHERE participant_id=?").bind(provided.participant_id).first("n")).toBe(1);
  expect(await response(call(outbox + "/" + issued.id, sender.key, "DELETE", undefined), 409)).toEqual({ error: "gift_consumed" });
});

it("keeps cancellation, expiry and credential rotation scoped to the sender", async () => {
  const sender = await space(), recipient = await space();
  const gift = await create(sender, "취소할 선물");
  const token = tokenOf(gift.gift_link);
  await response(call(outbox + "/" + gift.id, recipient.key, "DELETE"), 404);
  const cancels = () => response(call(outbox + "/" + gift.id, sender.key, "DELETE"));
  expect(await cancels()).toEqual({ cancelled: true });
  expect(await cancels()).toEqual({ cancelled: true });
  await accept(recipient, token, 404);
  const next = await create(sender, "다시 만든 선물", "welcome");
  expect(tokenOf(next.gift_link)).not.toBe(token);
  const expired = await create(sender, "기한 지난 선물");
  await db.prepare("UPDATE room_gifts SET expires_at=unixepoch(),cleanup_at=unixepoch() WHERE id=?").bind(expired.id).run();
  await preview(recipient, tokenOf(expired.gift_link), 404);
  await purge(local);
  expect(await db.prepare("SELECT id FROM room_gifts WHERE id=?").bind(expired.id).first()).toBeNull();
  await response(call("/api/me/rotate", sender.key, "POST", {}));
  await accept(recipient, tokenOf(next.gift_link), 404);
  expect(await db.prepare("SELECT state,room_name,template_id FROM room_gifts WHERE id=?").bind(next.id).first())
    .toEqual({ state: "cancelled", room_name: null, template_id: null });
});

it("leaves a capped offer pending, then atomically accepts only one cross-space claim", async () => {
  const sender = await space(), recipient = await space(), other = await space();
  await db.prepare("UPDATE spaces SET room_limit=1 WHERE id=?").bind(recipient.id).run();
  await response(call("/api/rooms", recipient.key, "POST", { name: "이미 있던 방" }));
  const gift = await create(sender, "동시에 받는 방", "review");
  const token = tokenOf(gift.gift_link);
  await accept(recipient, token, 429);
  expect((await preview(recipient, token)).state).toBe("pending");
  await db.prepare("UPDATE spaces SET room_limit=3,participant_limit=2 WHERE id=?").bind(recipient.id).run();
  await accept(recipient, token, 429);
  expect(await rooms(recipient)).toHaveLength(1);
  await db.prepare("UPDATE spaces SET participant_limit=8 WHERE id=?").bind(recipient.id).run();
  const attempt = (owner: Space) => call(incoming + "accept", owner.key, "POST", { token, confirm: true });
  const [a, b] = await Promise.all([attempt(recipient), attempt(other)]);
  expect([a.status, b.status].sort()).toEqual([200, 404]);
  const winner = a.ok ? recipient : other;
  const loser = a.ok ? other : recipient;
  const result = await (a.ok ? a : b).json();
  expect(await accept(winner, token)).toEqual(result);
  await preview(loser, token, 404);
  expect(await db.prepare("SELECT count(*) AS n FROM rooms WHERE name='동시에 받는 방'").first("n")).toBe(1);
});

it("returns the same receipt for two in-flight accepts by the same space", async () => {
  const sender = await space(), recipient = await space();
  const gift = await create(sender, "수락 응답 재시도", "welcome");
  const token = tokenOf(gift.gift_link);
  const [first, second] = await Promise.all([accept(recipient, token), accept(recipient, token)]);
  expect(first).toEqual(second);
  expect(await rooms(recipient)).toHaveLength(1);
});
