import { expect, it } from "vitest";
import { call, db, response, space } from "./assistant-fixture";

async function roomFixture(name = "승인 시험방") {
  const owner = await space();
  const room = await response(call("/api/rooms", owner.key, "POST", { name }));
  const path = "/api/rooms/" + room.room_id;
  const assistant = await response(call(path + "/participants", owner.key, "POST", { name: "실행 비서", kind: "assistant" }));
  const other = await response(call(path + "/participants", owner.key, "POST", { name: "다른 비서", kind: "assistant" }));
  const guest = await response(call(path + "/participants", owner.key, "POST", { name: "검토 담당", kind: "human" }));
  const ask = (body: unknown, status = 200, key = assistant.key) => response(call(path + "/actions", key, "POST", body), status);
  const decide = (key: string, card: any, decision = "approve", status = 200, at = path) =>
    response(call(at + "/actions/" + card.id + "/decide", key, "POST", { decision, revision: card.revision, target_hash: card.target_hash }), status);
  const run = (key: string, id: number, execution_id: string, status = 200) =>
    response(call(path + "/actions/" + id + "/run", key, "POST", { execution_id }), status);
  return { owner, room: room.room_id, path, assistant, other, guest, ask, decide, run };
}
const audit = (id: number) => db.prepare("SELECT revision,actor,event,state FROM room_action_audit WHERE action_id=? ORDER BY id").bind(id).all()
  .then(r => r.results.map(x => [x.revision, x.event, x.state]));

it("records a read as done without a card, and holds everything else for the approver", async () => {
  const f = await roomFixture();
  const read = (await f.ask({ kind: "read", summary: "공개 링크 요약" })).action;
  expect(read).toMatchObject({ id: null, kind: "read", state: "succeeded" });
  // A read takes no card and leaves no row: nothing to run, answer or accumulate.
  expect(await db.prepare("SELECT count(*) AS n FROM room_action_audit WHERE room_id=?").bind(f.room).first("n")).toBe(0);
  expect(await db.prepare("SELECT count(*) AS n FROM room_actions WHERE room_id=?").bind(f.room).first("n")).toBe(0);

  const card = (await f.ask({ kind: "synthetic", summary: "합성 저장" })).action;
  expect(card).toMatchObject({ state: "pending", revision: 1 });
  // Before approval nothing runs, and the refusal leaves no trace in the card's state.
  expect((await f.run(f.assistant.key, card.id, "exec-early-001", 409)).error).toBe("action_not_approved");
  expect((await response(call(f.path + "/actions", f.assistant.key))).actions[0]).toMatchObject({ id: card.id, state: "pending" });
  expect((await f.ask({ kind: "pay", summary: "x".repeat(201) }, 400)).error).toBe("invalid");
  expect((await f.ask({ kind: "transfer", summary: "없는 종류" }, 400)).error).toBe("invalid");
  // People cannot file requests; the owner's space key cannot either.
  expect((await f.ask({ kind: "save", summary: "사람 요청" }, 403, f.guest.key)).error).toBe("forbidden");
  expect((await f.ask({ kind: "save", summary: "주인 요청" }, 403, f.owner.key)).error).toBe("forbidden");
});

it("lets only the designated approver answer, once, against the exact card", async () => {
  const f = await roomFixture();
  const card = (await f.ask({ kind: "synthetic", summary: "합성 발송" })).action;
  expect((await f.decide(f.assistant.key, card, "approve", 403)).error).toBe("forbidden");
  expect((await f.decide(f.other.key, card, "approve", 403)).error).toBe("forbidden");
  expect((await f.decide(f.guest.key, card, "approve", 403)).error).toBe("forbidden");
  expect((await f.decide(f.owner.key, { ...card, revision: 2 }, "approve", 409)).error).toBe("policy_changed");
  expect((await f.decide(f.owner.key, { ...card, target_hash: "0".repeat(64) }, "approve", 409)).error).toBe("policy_changed");
  const approved = (await f.decide(f.owner.key, card)).action;
  expect(approved).toMatchObject({ state: "approved", revision: 2 });
  expect(await f.decide(f.owner.key, card)).toMatchObject({ repeated: true, action: { state: "approved" } });
  expect((await f.decide(f.owner.key, card, "deny", 409)).error).toBe("action_decided");
  expect(await audit(card.id)).toEqual([[1, "request", "pending"], [2, "approved", "approved"]]);
});

it("runs an approved card exactly once, by its requester, and only the synthetic kind does anything", async () => {
  const f = await roomFixture();
  const card = (await f.ask({ kind: "synthetic", summary: "합성 게시" })).action;
  await f.decide(f.owner.key, card);
  expect((await f.run(f.other.key, card.id, "exec-other-001", 404)).error).toBe("not_found");
  const [a, b] = await Promise.all([
    call(f.path + "/actions/" + card.id + "/run", f.assistant.key, "POST", { execution_id: "exec-race-aaa" }),
    call(f.path + "/actions/" + card.id + "/run", f.assistant.key, "POST", { execution_id: "exec-race-bbb" }),
  ]);
  expect([a.status, b.status].sort()).toEqual([200, 409]);
  const winner = a.status === 200 ? "exec-race-aaa" : "exec-race-bbb";
  expect((await f.run(f.assistant.key, card.id, winner)).repeated).toBe(true);
  const done = await db.prepare("SELECT state,revision,execution_id,failure_code FROM room_actions WHERE id=?").bind(card.id).first();
  expect(done).toEqual({ state: "succeeded", revision: 4, execution_id: winner, failure_code: null });
  expect(await audit(card.id)).toEqual([[1, "request", "pending"], [2, "approved", "approved"], [3, "executing", "executing"], [4, "succeeded", "succeeded"]]);

  const real = (await f.ask({ kind: "send", summary: "실제 발송 요청" })).action;
  await f.decide(f.owner.key, real);
  expect((await f.run(f.assistant.key, real.id, "exec-real-001")).action).toMatchObject({ state: "failed", failure_code: "no_executor" });
  // A denied card never runs.
  const denied = (await f.ask({ kind: "delete", summary: "삭제 요청" })).action;
  expect((await f.decide(f.owner.key, denied, "deny")).action.state).toBe("denied");
  expect((await f.run(f.assistant.key, denied.id, "exec-deny-001", 409)).error).toBe("action_not_approved");
  // A used execution id cannot claim another card.
  const again = (await f.ask({ kind: "synthetic", summary: "다음 카드" })).action;
  await f.decide(f.owner.key, again);
  expect((await f.run(f.assistant.key, again.id, winner, 409)).error).toBe("action_decided");
  expect((await db.prepare("SELECT state FROM room_actions WHERE id=?").bind(again.id).first("state"))).toBe("approved");
});

it("never moves a card or its trail backward, even from SQL", async () => {
  const f = await roomFixture();
  const card = (await f.ask({ kind: "synthetic", summary: "되돌리기 시험" })).action;
  await f.decide(f.owner.key, card);
  await expect(db.prepare("UPDATE room_actions SET state='pending',revision=revision+1 WHERE id=?").bind(card.id).run()).rejects.toThrow(/room_action_backward/);
  await expect(db.prepare("UPDATE room_actions SET state='executing' WHERE id=?").bind(card.id).run()).rejects.toThrow(/room_action_backward/);
  await expect(db.prepare("UPDATE room_action_audit SET state='pending' WHERE action_id=?").bind(card.id).run()).rejects.toThrow(/append_only/);
  await expect(db.prepare("DELETE FROM room_action_audit WHERE action_id=?").bind(card.id).run()).rejects.toThrow(/append_only/);
  // Reconnecting reads the server's state again: still approved.
  const seen = await response(call(f.path + "/messages?since=0", f.owner.key));
  expect(seen.actions).toEqual([expect.objectContaining({ id: card.id, state: "approved", revision: 2, approver_id: expect.any(String) })]);
  expect((await response(call(f.path + "/messages?since=0", f.owner.key))).actions[0].state).toBe("approved");
  // Opening the room (latest page) already carries the cards; loading older history does not need them.
  expect((await response(call(f.path + "/messages?latest=1", f.owner.key))).actions[0]).toMatchObject({ id: card.id, state: "approved" });
});

it("keeps every card inside its room", async () => {
  const one = await roomFixture("방 하나"), two = await roomFixture("방 둘");
  const card = (await one.ask({ kind: "synthetic", summary: "첫 방 카드" })).action;
  expect((await one.decide(two.owner.key, card, "approve", 404)).error).toBe("not_found");
  expect((await one.decide(two.owner.key, card, "approve", 404, two.path)).error).toBe("not_found");
  expect((await one.decide(one.guest.key, card, "approve", 403, two.path)).error).toBe("forbidden");
  expect((await response(call(two.path + "/actions", two.owner.key))).actions).toEqual([]);
  expect((await response(call(two.path + "/messages?since=0", two.owner.key))).actions).toEqual([]);
  expect((await response(call(one.path + "/actions", two.owner.key), 404)).error).toBe("not_found");
  expect((await response(call(two.path + "/actions/" + card.id + "/run", two.assistant.key, "POST", { execution_id: "exec-cross-01" }), 404)).error).toBe("not_found");
  expect(await db.prepare("SELECT state FROM room_actions WHERE id=?").bind(card.id).first("state")).toBe("pending");
});

it("moves approval to a named person of the room and back to the owner when that person leaves", async () => {
  const f = await roomFixture();
  const set = (approver_participant_id: string | null, status = 200, key = f.owner.key) =>
    response(call(f.path + "/approver", key, "PATCH", { approver_participant_id }), status);
  expect((await set(f.assistant.participant_id, 404)).error).toBe("not_found");
  expect((await set(f.guest.participant_id, 403, f.guest.key)).error).toBe("forbidden");
  await set(f.guest.participant_id);
  const card = (await f.ask({ kind: "synthetic", summary: "담당자 승인" })).action;
  expect((await f.decide(f.owner.key, card, "approve", 403)).error).toBe("forbidden");
  expect((await f.decide(f.guest.key, card)).action).toMatchObject({ state: "approved", decided_by: f.guest.participant_id });
  await response(call(f.path + "/participants/" + f.guest.participant_id + "/revoke", f.owner.key, "POST", {}));
  expect(await db.prepare("SELECT approver_participant_id FROM rooms WHERE id=?").bind(f.room).first("approver_participant_id")).toBeNull();
  const next = (await f.ask({ kind: "synthetic", summary: "주인 승인" })).action;
  expect((await f.decide(f.owner.key, next)).action.state).toBe("approved");
});

it("expires an unanswered card, exports only hashes and states, and deletes with its room", async () => {
  const f = await roomFixture();
  const card = (await f.ask({ kind: "publish", summary: "비밀스러운 게시 제목" })).action;
  await db.prepare("UPDATE room_actions SET expires_at=unixepoch()-1 WHERE id=?").bind(card.id).run();
  expect((await response(call(f.path + "/messages?since=0", f.owner.key))).actions[0].state).toBe("expired");
  expect((await f.decide(f.owner.key, card, "approve", 409)).error).toBe("action_expired");
  expect(await db.prepare("SELECT state FROM room_actions WHERE id=?").bind(card.id).first("state")).toBe("expired");
  await response(call(f.path + "/messages", f.owner.key, "POST", { text: "내보내기 전 글" }));
  const md = await response(call(f.path + "/export?format=md&since=0", f.owner.key));
  expect(md.chunk).toContain("승인 기록");
  expect(md.chunk).toContain(card.target_hash);
  expect(md.chunk).not.toContain("비밀스러운 게시 제목");
  const json = await response(call(f.path + "/export?format=json&since=0", f.owner.key));
  expect(JSON.parse("[" + json.chunk + "]").filter((r: any) => r.approval_audit).map((r: any) => r.approval_audit.state))
    .toEqual(["pending", "expired"]);
  await response(call(f.path, f.owner.key, "DELETE"));
  expect(await db.prepare("SELECT count(*) AS n FROM room_action_audit WHERE room_id=?").bind(f.room).first("n")).toBe(0);
});
