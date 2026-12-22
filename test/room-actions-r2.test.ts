// 539 수리분 확인 N1·N2의 반례가 이제 막히는지 확인한다.
// 반례: (R-정기 작업, R-내보내기, R-전역 예산, r2b)
import { expect, it } from "vitest";
import { call, db, response, space } from "./assistant-fixture";
import { maintain } from "../src/maintenance";

async function roomFixture(name = "R2 확인방") {
  const owner = await space();
  const room = await response(call("/api/rooms", owner.key, "POST", { name }));
  const path = "/api/rooms/" + room.room_id;
  const assistant = await response(call(path + "/participants", owner.key, "POST", { name: "실행 비서", kind: "assistant" }));
  const ask = (body: unknown, status = 200) => response(call(path + "/actions", assistant.key, "POST", body), status);
  const decide = (card: any) => response(call(path + "/actions/" + card.id + "/decide", owner.key, "POST",
    { decision: "approve", revision: card.revision, target_hash: card.target_hash }));
  return { owner, room: room.room_id as string, path, assistant, ask, decide };
}
const clearRate = () => db.batch([db.prepare("DELETE FROM rate_hits WHERE bucket IN ('room_action','read','space','send','question_start')"),
  db.prepare("UPDATE spaces SET request_minute_count=0"), db.prepare("UPDATE participants SET read_count=0")]);
const freshDay = () => db.batch([db.prepare("UPDATE spaces SET request_write_estimate=0,request_count=0"),
  db.prepare("DELETE FROM rate_hits WHERE bucket='estimated_writes'")]);
const usage = (id: string) => db.prepare("SELECT request_write_estimate e FROM spaces WHERE id=?").bind(id).first<number>("e");
// Audit rows written straight to the table: action 0 is the shape an earlier draft left for reads, action 1 a card's trail.
const fillAudit = (roomId: string, actor: string, n: number, action = 0) => db.prepare(
  "INSERT INTO room_action_audit(action_id,room_id,revision,actor,event,state,target_hash,created_at)" +
  " WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?3)" +
  " SELECT ?5,?1,1,?2,CASE WHEN ?5=0 THEN 'read_auto' ELSE 'request' END,'pending',?4,unixepoch() FROM n")
  .bind(roomId, actor, n, "d".repeat(64), action).run();
const rooms = (id: string) => db.prepare("SELECT count(*) n FROM rooms WHERE id=?").bind(id).first<number>("n");

it("N1: reads through the API leave no row at all", async () => {
  const f = await roomFixture();
  await clearRate();
  for (let i = 0; i < 25; i++) await f.ask({ kind: "read", summary: "읽기 " + i });
  expect(await db.prepare("SELECT count(*) n FROM room_action_audit WHERE room_id=?").bind(f.room).first("n")).toBe(0);
  expect(await db.prepare("SELECT count(*) n FROM room_actions WHERE room_id=?").bind(f.room).first("n")).toBe(0);
});

it("R-정기 작업: a retired room with a long approval history sheds it in pages, and never holds back other rooms or later cleanup", async () => {
  const heavy = await roomFixture("기록이 쌓인 방");
  await fillAudit(heavy.room, heavy.assistant.participant_id, 7000);
  await fillAudit(heavy.room, heavy.assistant.participant_id, 4000, 1);
  await clearRate(); await freshDay();
  expect((await response(call(heavy.path, heavy.owner.key, "DELETE"))).cleanup_pending).toBe(true);
  // While the room was live its trail could not be deleted; once detached, maintenance may.
  const later = await roomFixture("뒤에 분리된 방");
  await db.batch([db.prepare("UPDATE participants SET revoked=1 WHERE room_id=?").bind(later.room),
    db.prepare("UPDATE rooms SET owner_id='!closed-room' WHERE id=?").bind(later.room)]);
  const now = Math.floor(Date.now() / 1000);
  const runs = [];
  for (let i = 0; i < 8; i++) {
    await db.prepare("DELETE FROM account_challenges WHERE digest='r2-probe'").run();
    await db.prepare("INSERT INTO account_challenges(digest,purpose,email,expires,epoch) VALUES('r2-probe','login','probe@example.test',1,0)").run();
    await freshDay();
    await maintain(db, now + i * 3600);
    runs.push({ heavy: await rooms(heavy.room), later: await rooms(later.room),
      cleanup: (await db.prepare("SELECT count(*) n FROM account_challenges WHERE digest='r2-probe'").first<number>("n")) === 0 });
  }
  // Every run reached the cleanup after the room step; the other detached room went in the first run; the heavy room
  // went once its 11,000 audit rows were drained (2,000 per run).
  expect(runs.every(r => r.cleanup)).toBe(true);
  expect(runs[0].later).toBe(0);
  expect(runs.findIndex(r => r.heavy === 0)).toBeGreaterThan(0);
  expect(runs.at(-1)!.heavy).toBe(0);
  expect(await db.prepare("SELECT count(*) n FROM room_action_audit WHERE room_id=?").bind(heavy.room).first("n")).toBe(0);
});

it("R-정기 작업: a live room's trail still cannot be deleted", async () => {
  const f = await roomFixture();
  await fillAudit(f.room, f.assistant.participant_id, 3, 1);
  await expect(db.prepare("DELETE FROM room_action_audit WHERE room_id=?").bind(f.room).run()).rejects.toThrow(/append_only/);
});

it("R-내보내기: old read rows never push a card out, and a long trail is exported whole, in pages", async () => {
  const f = await roomFixture("내보내기 방");
  const card = (await f.ask({ kind: "pay", summary: "결제 승인" })).action;
  await f.decide(card);
  await response(call(f.path + "/messages", f.owner.key, "POST", { text: "내보내기 전 글" }));
  await fillAudit(f.room, f.assistant.participant_id, 1000);
  await fillAudit(f.room, f.assistant.participant_id, 1200, card.id);
  await clearRate();
  // The client's own loop: since/until/policy until `more` is false.
  const collect = async (format: string) => {
    const chunks: string[] = [];
    let since = 0, until: number | null = null, policy: string | null = null, pages = 0;
    for (;;) {
      await clearRate();
      const q = new URLSearchParams({ format, since: String(since) });
      if (until !== null) { q.set("until", String(until)); q.set("policy", policy!); }
      const r = await response(call(f.path + "/export?" + q, f.owner.key));
      pages++;
      if (r.chunk) chunks.push(r.chunk);
      if (!r.more) break;
      expect(r.next).toBeGreaterThan(since);
      since = r.next; until = r.until; policy = r.policy;
    }
    return { chunks, pages };
  };
  const md = await collect("md");
  const text = md.chunks.join("");
  expect(md.pages).toBe(3); // 1,202 audit rows in pages of 500, the first one after the messages
  expect(text).toContain(card.target_hash);
  expect((text.match(/승인 기록 #/g) ?? []).length).toBe(2 + 1200);
  expect(text).not.toContain("승인 기록 #0 ");
  expect((text.match(/## 승인 기록/g) ?? []).length).toBe(1);
  expect(text).toContain("내보내기 전 글");
  const json = await collect("json");
  const parsed = JSON.parse("[\n" + json.chunks.join(",\n") + "\n]");
  expect(parsed.filter((r: any) => r.approval_audit).length).toBe(1202);
  expect(parsed.filter((r: any) => r.text === "내보내기 전 글").length).toBe(1);
});

it("N2: approval requests are charged to the space's day budget, not only the service-wide estimate", async () => {
  const f = await roomFixture();
  await clearRate();
  const e0 = await usage(f.owner.id);
  const statuses = new Map<number, number>();
  for (let i = 0; i < 40; i++) {
    const r = await call(f.path + "/actions", f.assistant.key, "POST", { kind: "read", summary: "읽기 " + i });
    statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1); await r.arrayBuffer();
  }
  expect(statuses.get(200)).toBe(30);
  expect(statuses.get(429)).toBe(10);
  expect((await usage(f.owner.id))! - e0!).toBeGreaterThanOrEqual(30 * 6);
  // The "started" mark is charged the same way.
  const q = await response(call(f.path + "/messages", f.owner.key, "POST", { text: "@실행 비서 질문" }));
  const e1 = await usage(f.owner.id);
  await response(call(f.path + "/questions/" + q.id + "/start", f.assistant.key, "POST", {}));
  expect((await usage(f.owner.id))! - e1!).toBeGreaterThanOrEqual(4);
});

it("R-비우기: a card made after the last message, without a question, is cleared too", async () => {
  const f = await roomFixture("비우기 방");
  const q = await response(call(f.path + "/messages", f.owner.key, "POST", { text: "마지막 글" }));
  const card = (await f.ask({ kind: "save", summary: "글보다 늦게 만든 카드" })).action;
  // Two minutes after the last message, as in the review's counterexample.
  await db.prepare("UPDATE messages SET created_at=created_at-120 WHERE id=?").bind(q.id).run();
  const cleared = await call(f.path + "/messages", f.owner.key, "DELETE", { until_id: q.id, confirm: "대화 비우기" });
  expect(cleared.status).toBe(200); await cleared.arrayBuffer();
  expect(await db.prepare("SELECT state,summary_kept FROM room_actions WHERE id=?").bind(card.id).first())
    .toEqual({ state: "expired", summary_kept: 0 });
});
