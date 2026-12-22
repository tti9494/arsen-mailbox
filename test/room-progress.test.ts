import { expect, it } from "vitest";
import { call, db, response, space } from "./assistant-fixture";

async function roomFixture(name = "진행 시험방") {
  const owner = await space();
  const room = await response(call("/api/rooms", owner.key, "POST", { name }));
  const path = "/api/rooms/" + room.room_id;
  const add = (who: string) => response(call(path + "/participants", owner.key, "POST", { name: who, kind: "assistant" }));
  await response(call(path + "/conversation", owner.key, "PATCH", { mode: "mentioned", leader_participant_id: null, chain: false, revision: 0 }));
  const post = (key: string, text: string, reply_to?: number, status = 200) =>
    response(call(path + "/messages", key, "POST", { text, reply_to }), status);
  const start = (key: string, id: number | string, status = 200, at = path) =>
    response(call(at + "/questions/" + id + "/start", key, "POST", {}), status);
  return { owner, path, add, post, start };
}

it("lets only the addressed assistant mark a question started, once, until it answers", async () => {
  const { owner, path, add, post, start } = await roomFixture();
  const a = await add("가비서"), b = await add("나비서");
  const guest = await response(call(path + "/participants", owner.key, "POST", { kind: "human", name: "손님" }));
  const q = await post(owner.key, "@가비서 공개 링크 요약 부탁");

  expect((await start(b.key, q.id, 404)).error).toBe("not_found");
  expect((await start(guest.key, q.id, 403)).error).toBe("forbidden");
  expect((await start(a.key, "0", 404)).error).toBe("not_found");
  const first = await start(a.key, q.id);
  expect(first).toMatchObject({ question_id: q.id, started_at: expect.any(Number) });
  expect(await start(a.key, q.id)).toEqual(first);

  const seen = await response(call(path + "/messages?since=0", owner.key));
  expect(seen.progress).toEqual([{ question_id: q.id, participant_id: a.participant_id, started_at: first.started_at, attempt: null }]);
  expect(seen.questions).toEqual([expect.objectContaining({ question_id: q.id, participant_id: a.participant_id,
    started_at: first.started_at, attempt: null, reply_id: null })]);

  const reply = await post(a.key, "요약입니다.", q.id);
  const after = await response(call(path + "/messages?since=0", owner.key));
  expect(after.progress).toEqual([]);
  expect(after.questions).toEqual([expect.objectContaining({ question_id: q.id, reply_id: reply.id, started_at: first.started_at })]);
  expect((await start(a.key, q.id, 404)).error).toBe("not_found");
});

it("never reaches another room's question and reports the server's BYOK attempt", async () => {
  const one = await roomFixture("방 하나"), two = await roomFixture("방 둘");
  const a = await one.add("가비서"), other = await two.add("가비서");
  const q = await one.post(one.owner.key, "@가비서 첫 방 질문");
  // The other room's assistant addresses this question through its own room: no such question there.
  expect((await two.start(other.key, q.id, 404)).error).toBe("not_found");
  // This room's assistant key on the other room's path is refused before any lookup.
  expect((await one.start(a.key, q.id, 403, two.path)).error).toBe("forbidden");
  const untouched = await db.prepare("SELECT started_at FROM question_targets WHERE question_id=?").bind(q.id).first("started_at");
  expect(untouched).toBeNull();

  await db.prepare("INSERT INTO participant_ai_attempts(message_id,participant_id,state) VALUES(?,?,'failed')")
    .bind(q.id, a.participant_id).run();
  const seen = await response(call(one.path + "/messages?since=0", one.owner.key));
  expect(seen.progress).toEqual([{ question_id: q.id, participant_id: a.participant_id, started_at: null, attempt: "failed" }]);
  const elsewhere = await response(call(two.path + "/messages?since=0", two.owner.key));
  expect(elsewhere.progress).toEqual([]);
  // An assistant's own read carries no room-wide progress.
  expect((await response(call(one.path + "/messages?since=0", a.key))).progress).toBeUndefined();
});

it("keeps an earlier step's wait: a later step cannot start before the previous answer", async () => {
  const { owner, add, post, start } = await roomFixture();
  const a = await add("가비서"), b = await add("나비서");
  void a;
  const q = await post(owner.key, "@가비서 → @나비서 차례로 답해 주세요");
  const steps = await db.prepare("SELECT step FROM question_targets WHERE question_id=? ORDER BY step").bind(q.id).all();
  expect(steps.results.map(r => r.step)).toEqual([1, 2]);
  expect((await start(b.key, q.id, 404)).error).toBe("not_found");
});
