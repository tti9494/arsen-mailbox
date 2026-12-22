// 539 독립 보안 검수 필수 수정 1~7의 반례가 이제 막히는지 확인한다.
import { expect, it } from "vitest";
import { call, db, response, space } from "./assistant-fixture";
import { openProgress } from "../src/room-progress";
import { roomActions } from "../src/room-actions";
import { maintain } from "../src/maintenance";

async function roomFixture(name = "수리 확인방") {
  const owner = await space();
  const room = await response(call("/api/rooms", owner.key, "POST", { name }));
  const path = "/api/rooms/" + room.room_id;
  const assistant = await response(call(path + "/participants", owner.key, "POST", { name: "실행 비서", kind: "assistant" }));
  const other = await response(call(path + "/participants", owner.key, "POST", { name: "다른 비서", kind: "assistant" }));
  const guest = await response(call(path + "/participants", owner.key, "POST", { name: "검토 담당", kind: "human" }));
  const ask = (body: unknown, status = 200, key = assistant.key) => response(call(path + "/actions", key, "POST", body), status);
  return { owner, room: room.room_id as string, path, assistant, other, guest, ask };
}
const clearRate = () => db.prepare("DELETE FROM rate_hits WHERE bucket IN ('room_action','read','space')").run();
const usage = (id: string) => db.prepare("SELECT request_count c,request_write_estimate e FROM spaces WHERE id=?").bind(id).first<{ c: number; e: number }>();
const seedCalls = (roomId: string, assistant: string, n: number, at: number) => db.prepare(
  "INSERT INTO messages(room_id,participant_id,body,body_hash,created_at,question_route)" +
  " WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?3)" +
  " SELECT ?1,(SELECT id FROM participants WHERE room_id=?1 AND is_owner=1),'q'||i,hex(randomblob(16)),?4,json_array(json_object('id',?2,'step',NULL)) FROM n")
  .bind(roomId, assistant, n, at).run();
const fillCards = (roomId: string, requester: string, n: number, state = "denied", at = Math.floor(Date.now() / 1000) - 200_000) => db.prepare(
  "INSERT INTO room_actions(room_id,requester_id,kind,summary,target_hash,state,created_at,expires_at,updated_at,updated_by)" +
  " WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?3)" +
  " SELECT ?1,?2,'synthetic','채움',?4,?5,?6,?6+86400,?6,?2 FROM n").bind(roomId, requester, n, "b".repeat(64), state, at).run();

it("1: progress reads only this room's reportable rows, however many unanswered calls exist elsewhere or here", async () => {
  const quiet = await roomFixture("조용한 방"), busy = await roomFixture("남의 바쁜 방");
  const now = Math.floor(Date.now() / 1000);
  const read = async (room = quiet.room) => (await openProgress(db, room, now - 30 * 86400, now).all()).meta.rows_read;
  const before = await read();
  await seedCalls(busy.room, busy.assistant.participant_id, 3000, now - 40 * 86400);
  await seedCalls(busy.room, busy.assistant.participant_id, 2000, now - 60);
  expect(await read()).toBe(before);
  expect(before).toBeLessThan(20);
  // The busy room itself: 5,000 open calls, none started — still a handful of index probes.
  expect(await read(busy.room)).toBeLessThan(20);
  // Marks in the busy room are found, and only those.
  await db.prepare("UPDATE question_targets SET started_at=?1 WHERE question_id IN (SELECT id FROM messages WHERE room_id=?2 AND created_at=?3 ORDER BY id DESC LIMIT 3)")
    .bind(now - 30, busy.room, now - 60).run();
  const marked = await openProgress(db, busy.room, now - 30 * 86400, now).all();
  expect(marked.results).toHaveLength(3);
  expect(marked.meta.rows_read).toBeLessThan(40);
});

it("2: deleting a message or a participant uses the new indexes instead of walking every card", async () => {
  const filler = await roomFixture("카드가 쌓인 방"), victim = await roomFixture("무관한 방");
  await fillCards(filler.room, filler.assistant.participant_id, 5000);
  const plans = async (sql: string, arg: unknown) => (await db.prepare("EXPLAIN QUERY PLAN " + sql).bind(arg).all()).results.map((r: any) => r.detail).join(" | ");
  expect(await plans("UPDATE room_actions SET question_id=NULL WHERE question_id=?", 1)).toContain("room_actions_question");
  expect(await plans("DELETE FROM room_actions WHERE requester_id=?", "x")).toContain("room_actions_requester");
  const id = await db.prepare("INSERT INTO messages(room_id,participant_id,body,body_hash,created_at)" +
    " VALUES(?1,(SELECT id FROM participants WHERE room_id=?1 AND is_owner=1),'지울 글',hex(randomblob(16)),unixepoch()) RETURNING id")
    .bind(victim.room).first<number>("id");
  expect((await db.prepare("DELETE FROM messages WHERE id=?").bind(id).run()).meta.rows_read).toBeLessThan(50);
  expect((await db.prepare("DELETE FROM rooms WHERE id=?").bind(victim.room).run()).meta.rows_read).toBeLessThan(500);
});

it("3: card list, approver change and refused requests are all limited and charged", async () => {
  const f = await roomFixture();
  await f.ask({ kind: "synthetic", summary: "카드" });
  await clearRate();
  const reads0 = await db.prepare("SELECT read_count FROM participants WHERE id=?").bind(f.guest.participant_id).first<number>("read_count");
  const statuses = new Map<number, number>();
  for (let i = 0; i < 30; i++) {
    const r = await call(f.path + "/actions", f.guest.key);
    statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1); await r.arrayBuffer();
  }
  expect(statuses.get(429)).toBeGreaterThan(0);
  expect(await db.prepare("SELECT read_count FROM participants WHERE id=?").bind(f.guest.participant_id).first<number>("read_count")).toBeGreaterThan(reads0!);

  await clearRate();
  const before = await usage(f.owner.id);
  const writes = new Map<number, number>();
  for (let i = 0; i < 70; i++) {
    const r = await call(f.path + "/approver", f.owner.key, "PATCH", { approver_participant_id: i % 2 ? null : f.guest.participant_id });
    writes.set(r.status, (writes.get(r.status) ?? 0) + 1); await r.arrayBuffer();
  }
  const after = await usage(f.owner.id);
  expect(writes.get(429)).toBeGreaterThan(0);
  expect(after!.e - before!.e).toBeGreaterThanOrEqual(64 * 50);

  // Refused requests (bad input, wrong key) spend the same per-minute allowance.
  await clearRate();
  const refused = new Map<number, number>();
  for (let i = 0; i < 35; i++) {
    const r = await call(f.path + "/actions", f.assistant.key, "POST", { kind: "nonsense", summary: "x" });
    refused.set(r.status, (refused.get(r.status) ?? 0) + 1); await r.arrayBuffer();
  }
  expect(refused.get(429)).toBeGreaterThan(0);
  await clearRate();
  await db.prepare("UPDATE spaces SET request_minute_count=0 WHERE id=?").bind(f.owner.id).run();
  const e0 = (await usage(f.owner.id))!.e;
  const card = (await f.ask({ kind: "synthetic", summary: "주인 결정 청구" })).action;
  await response(call(f.path + "/actions/" + card.id + "/decide", f.owner.key, "POST", { decision: "deny", revision: card.revision, target_hash: card.target_hash }));
  expect((await usage(f.owner.id))!.e - e0).toBeGreaterThanOrEqual(64);
});

it("5: expired cards, reads and one busy assistant never lock the room out of approval", async () => {
  const f = await roomFixture();
  for (let i = 0; i < 10; i++) await f.ask({ kind: "synthetic", summary: "대기 " + i });
  for (let i = 0; i < 10; i++) await f.ask({ kind: "synthetic", summary: "다른 대기 " + i }, 200, f.other.key);
  await clearRate();
  expect((await f.ask({ kind: "save", summary: "스물한 번째" }, 429)).error).toBe("action_limit");
  // A day later every waiting card has expired: new requests go through and the old ones are recorded as expired by the system.
  await db.prepare("UPDATE room_actions SET expires_at=unixepoch()-10 WHERE room_id=?").bind(f.room).run();
  expect((await f.ask({ kind: "save", summary: "만료 뒤 새 요청" })).action.state).toBe("pending");
  expect((await db.prepare("SELECT state,updated_by,count(*) n FROM room_actions WHERE room_id=? GROUP BY state,updated_by ORDER BY state").bind(f.room).all()).results)
    .toEqual([{ state: "expired", updated_by: "system", n: 20 }, { state: "pending", updated_by: f.assistant.participant_id, n: 1 }]);
  // One assistant holds at most 10 open cards; the other can still ask.
  await clearRate();
  for (let i = 0; i < 9; i++) await f.ask({ kind: "synthetic", summary: "독점 " + i });
  expect((await f.ask({ kind: "synthetic", summary: "열한 번째" }, 429)).error).toBe("action_limit");
  expect((await f.ask({ kind: "send", summary: "다른 비서 요청" }, 200, f.other.key)).action.state).toBe("pending");
  // 200 reads take no card and no place.
  for (let i = 0; i < 200; i++) {
    if (i % 25 === 0) await clearRate();
    await f.ask({ kind: "read", summary: "읽기 " + i }, 200, f.other.key);
  }
  await clearRate();
  expect((await f.ask({ kind: "publish", summary: "읽기 뒤 요청" }, 200, f.other.key)).action.state).toBe("pending");
  // A room full of ended cards: the oldest make room, and the approver still sees every waiting card first.
  await fillCards(f.room, f.assistant.participant_id, 230);
  const list = (await response(call(f.path + "/messages?since=0", f.owner.key))).actions;
  const waiting = (await db.prepare("SELECT id FROM room_actions WHERE room_id=? AND state='pending' ORDER BY id").bind(f.room).all()).results.map((r: any) => r.id);
  expect(list.slice(0, waiting.length).map((a: any) => a.id)).toEqual(waiting);
  const rows = await roomActions(db, f.room, Math.floor(Date.now() / 1000)).all();
  expect(rows.meta.rows_read).toBeLessThan(200);
  await clearRate();
  await f.ask({ kind: "synthetic", summary: "정리 확인" }, 200, f.other.key);
  // At most 200 kept cards besides the open ones (at most 20).
  expect(await db.prepare("SELECT count(*) n FROM room_actions WHERE room_id=?").bind(f.room).first("n")).toBeLessThanOrEqual(220);
  expect(await db.prepare("SELECT count(*) n FROM room_actions WHERE room_id=? AND state NOT IN ('pending','approved','executing')").bind(f.room).first("n")).toBeLessThanOrEqual(199);
});

it("6: a summary follows message rules: no bidi overrides, no secret-looking text", async () => {
  const f = await roomFixture();
  expect((await f.ask({ kind: "pay", summary: "메모 저장 ‮원 000,000,9 금송‬" }, 400)).error).toBe("invalid");
  expect((await f.ask({ kind: "send", summary: "비밀번호: hunter2!9 를 외부로 보냄" }, 400)).error).toBe("invalid");
  expect((await f.ask({ kind: "read", summary: "비밀번호: hunter2!9" }, 400)).error).toBe("invalid");
  expect(await db.prepare("SELECT count(*) n FROM room_actions WHERE room_id=?").bind(f.room).first("n")).toBe(0);
  // NFC: a decomposed 한글 summary is stored composed.
  const card = (await f.ask({ kind: "save", summary: "한 글 저장" })).action;
  expect(card.summary).toBe("한 글 저장");
});

it("7: clearing the conversation, deleting a card's question and a day after the end all blank the summary", async () => {
  const f = await roomFixture("보존 확인방");
  const q = await response(call(f.path + "/messages", f.owner.key, "POST", { text: "고객 김OO 계약 건 정리해 줘" }));
  const open = (await f.ask({ kind: "send", summary: "고객 김OO 계약 요약을 외부 메일로 발송", question_id: q.id })).action;
  const loose = (await f.ask({ kind: "save", summary: "질문 없이 붙인 요약" })).action;
  const cleared = await call(f.path + "/messages", f.owner.key, "DELETE", { until_id: q.id, confirm: "대화 비우기" });
  expect(cleared.status).toBe(200); await cleared.arrayBuffer();
  const rows = (await db.prepare("SELECT id,state,summary,summary_kept,question_id FROM room_actions WHERE room_id=? ORDER BY id").bind(f.room).all()).results;
  expect(rows).toEqual([
    { id: open.id, state: "expired", summary: "(대화 비우기로 지웠습니다)", summary_kept: 0, question_id: null },
    { id: loose.id, state: "expired", summary: "(대화 비우기로 지웠습니다)", summary_kept: 0, question_id: null },
  ]);
  expect((await db.prepare("SELECT count(*) n FROM room_action_audit WHERE room_id=? AND target_hash=?").bind(f.room, open.target_hash).first("n"))).toBe(2);

  // A single deleted question takes its card's summary with it (foreign-key SET NULL fires the trigger).
  const q2 = await response(call(f.path + "/messages", f.owner.key, "POST", { text: "두 번째 질문" }));
  await clearRate();
  const linked = (await f.ask({ kind: "share", summary: "두 번째 질문 공유", question_id: q2.id })).action;
  await response(call(f.path + "/messages/" + q2.id, f.owner.key, "DELETE", { confirm: "글 삭제" }));
  expect(await db.prepare("SELECT state||'|'||summary_kept FROM room_actions WHERE id=?").bind(linked.id).first()).toEqual({ "state||'|'||summary_kept": "expired|0" });

  // Maintenance: open cards past their time expire, and ended cards' summaries go a day after the end.
  await clearRate();
  const late = (await f.ask({ kind: "synthetic", summary: "아무도 안 본 카드" })).action;
  await db.prepare("UPDATE room_actions SET expires_at=unixepoch()-5 WHERE id=?").bind(late.id).run();
  const now = Math.floor(Date.now() / 1000);
  // Earlier tests in this file used up the day's estimate; the cron sweep skips itself above its ceiling.
  const freshDay = () => db.batch([db.prepare("UPDATE spaces SET request_write_estimate=0"), db.prepare("DELETE FROM rate_hits WHERE bucket='estimated_writes'")]);
  await freshDay();
  await maintain(db, now);
  expect(await db.prepare("SELECT state,updated_by,summary_kept FROM room_actions WHERE id=?").bind(late.id).first()).toEqual({ state: "expired", updated_by: "system", summary_kept: 1 });
  // Each run handles one bounded page, oldest first. Earlier tests in this file left thousands of ended cards in other
  // rooms ahead of this one; take them out of the sweep so one run reaches this card.
  await db.prepare("UPDATE room_actions SET summary_kept=0 WHERE room_id<>?").bind(f.room).run();
  await freshDay();
  await maintain(db, now + 86_401);
  expect(await db.prepare("SELECT summary,summary_kept FROM room_actions WHERE id=?").bind(late.id).first()).toEqual({ summary: "(끝난 지 하루가 지나 지웠습니다)", summary_kept: 0 });
});
