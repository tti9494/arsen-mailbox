import { expect, it } from "vitest";
import { call, db, response, space } from "./assistant-fixture";

it("copies approved metadata while minting independent seats and sealing the welcome note", async () => {
  const owner = await space();
  const original = await response(call("/api/rooms", owner.key, "POST", { name: "원래 방" }));
  const path = "/api/rooms/" + original.room_id;
  const source = await response(call(path + "/participants", owner.key, "POST",
    { kind: "assistant", name: "원본 비서", ai_type: "vooy", agent_scope: "reply", interval_minutes: 37, role_note: "기록 담당" }));
  await response(call(path + "/participants/" + source.participant_id, owner.key, "PATCH",
    { avatar_preset: "vooy", assistant_enabled: false }));
  const options = await response(call("/api/me/room-templates", owner.key));
  expect(options.templates).toHaveLength(4);
  expect(options.candidates).toEqual([expect.objectContaining({ name: "원본 비서", assistant_enabled: 0 })]);
  expect(JSON.stringify(options)).not.toContain(source.key);
  const created = await response(call("/api/rooms", owner.key, "POST",
    { name: "새 검수실", template_id: "review", clone_assistants: [source.participant_id] }));
  const target = "/api/rooms/" + created.room_id;
  expect(created.connections).toHaveLength(3);
  const receipts = await db.prepare("SELECT i.delivery,i.issued_at FROM participant_key_issuance i JOIN participants p" +
    " ON p.id=i.participant_id AND p.key_hash=i.key_hash WHERE p.room_id=?").bind(created.room_id).all();
  expect(receipts.results).toEqual(Array(3).fill({ delivery: "header", issued_at: expect.any(Number) }));
  const cloned = created.connections[0];
  expect(cloned).toMatchObject({ name: "원본 비서", assistant_enabled: false });
  expect(cloned.participant_id).not.toBe(source.participant_id);
  expect(cloned.connection_text).not.toContain(source.key);
  expect(await db.prepare("SELECT ai_type,agent_scope,interval_minutes,role_note,avatar_preset,key_epoch FROM participants WHERE id=?")
    .bind(cloned.participant_id).first()).toEqual({
      ai_type: "vooy", agent_scope: null, interval_minutes: 37, role_note: "기록 담당", avatar_preset: "vooy", key_epoch: -1,
    });
  const fresh = cloned.connection_text.match(/amk_[\w-]{32}/)?.[0];
  expect(fresh).toBeTruthy();
  await response(call(target + "/messages", source.key, "GET", undefined, undefined, undefined, true), 403);
  await response(call(target + "/messages", fresh), 403);
  await response(call(target + "/participants/" + cloned.participant_id, owner.key, "PATCH", { assistant_enabled: true }));
  await response(call(path + "/messages", fresh), 403);
  const chat = await response(call(target + "/messages", fresh));
  expect(chat.messages[0].text).toContain("변경 목적");
  expect(await db.prepare("SELECT body,body_seal FROM messages WHERE room_id=?").bind(created.room_id).first())
    .toMatchObject({ body: "", body_seal: expect.stringMatching(/^gcm1\./) });
  expect(await response(call(target + "/room_scene", owner.key))).toEqual({ room_scene: "dark-office" });
});

it("rejects another space's source and incompatible templates atomically", async () => {
  const first = await space(), other = await space();
  const room = await response(call("/api/rooms", first.key, "POST", { name: "소스 방" }));
  const source = await response(call("/api/rooms/" + room.room_id + "/participants", first.key, "POST",
    { kind: "assistant", name: "기획 비서" }));
  await response(call("/api/rooms", other.key, "POST", { name: "타 공간", clone_assistants: [source.participant_id] }), 404);
  await response(call("/api/rooms", first.key, "POST",
    { name: "같은 이름", template_id: "editorial", clone_assistants: [source.participant_id] }), 409);
  await response(call("/api/rooms", other.key, "POST", { name: "잘못된 구성", template_id: "constructor" }), 400);
  expect(await db.prepare("SELECT count(*) AS n FROM rooms WHERE owner_id IN (?,?)")
    .bind(first.id, other.id).first("n")).toBe(1);
});

it("separates room-count and seat-limit responses without changing the permitted room creation", async () => {
  const owner = await space();
  const original = await response(call("/api/rooms", owner.key, "POST", { name: "기존 방" }));
  await db.prepare("UPDATE spaces SET participant_limit=2 WHERE id=?").bind(owner.id).run();
  const seats = await response(call("/api/rooms", owner.key, "POST", { name: "좌석 확인", template_id: "editorial" }), 429);
  expect(seats).toEqual({ error: "quota", scope: "room_seats" });
  await db.prepare("UPDATE spaces SET room_limit=1 WHERE id=?").bind(owner.id).run();
  const rooms = await response(call("/api/rooms", owner.key, "POST", { name: "방 한도 확인" }), 429);
  expect(rooms).toEqual({ error: "quota", scope: "space_rooms" });
  const existing = await response(call("/api/rooms", owner.key));
  expect(existing.rooms.map((item: {room_id: string}) => item.room_id)).toEqual([original.room_id]);
});
