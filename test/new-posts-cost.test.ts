import { env } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/app";
import { DEFAULT_SPACE_DAILY_WRITE_LIMIT } from "../src/budget";
import { memberVisibility } from "../src/conversation-control";
import { LIMITS } from "../src/policy";
import { call, db, local, response, space } from "./assistant-fixture";

type Room = { id: string; key: string; room: string };
type Seat = { participant_id: string; key: string };

/** Counts D1 rows for everything the Worker does with this binding. One binding, as in one running Worker, keeps its per-minute caches. */
const shared = counter();
function meter() { shared.used.read = shared.used.written = 0; return { used: { get read() { return shared.used.read; }, get written() { return shared.used.written; } }, bindings: shared.bindings }; }
function counter() {
  const used = { read: 0, written: 0 };
  const add = (r: any) => { used.read += r.meta?.rows_read ?? 0; used.written += r.meta?.rows_written ?? 0; return r; };
  const wrap = (s: any): any => ({ raw: s, bind: (...a: unknown[]) => wrap(s.bind(...a)),
    first: async (column?: string) => { const row = add(await s.all()).results[0] ?? null; return column && row ? row[column] : row; },
    all: async () => add(await s.all()), run: async () => add(await s.run()) });
  const DB = { prepare: (sql: string) => wrap(db.prepare(sql)),
    batch: async (list: any[]) => (await db.batch(list.map((s) => s.raw))).map(add) } as unknown as D1Database;
  return { used, bindings: { ...local, DB } as Env };
}
const get = (r: { room: string }, p: Seat, path = "new", bindings: Env = local) =>
  worker.fetch(new Request(`http://127.0.0.1/r/${r.room}/${path}`, { headers: { "x-mailbox-key": p.key } }), bindings);
/** The per-minute allowances are not what these tests are about. */
const rest = () => db.batch([db.prepare("UPDATE participants SET read_count=0"), db.prepare("DELETE FROM rate_hits WHERE bucket='send'")]);
const look = async (r: { room: string }, p: Seat) => { await rest(); return (await response(get(r, p))).new as boolean; };
const measure = async (r: { room: string }, p: Seat) => {
  await rest();
  const m = meter(), answer = (await response(get(r, p, "new", m.bindings))).new as boolean;
  return { answer, ...m.used };
};
const add = (r: Room, name: string) =>
  response(call(`/api/rooms/${r.room}/participants`, r.key, "POST", { kind: "assistant", name, ai_type: "pickle" })) as unknown as Promise<Seat>;
const say = async (r: Room, text: string, more = {}) =>
  (await response(call(`/api/rooms/${r.room}/messages`, r.key, "POST", { text, ...more }))).id as number;
const answer = async (r: Room, p: Seat, text: string, reply_to: number) => (await response(worker.fetch(new Request(
  `http://127.0.0.1/r/${r.room}/send`, { method: "POST", headers: { "x-mailbox-key": p.key, "content-type": "application/json" },
    body: JSON.stringify({ text, reply_to }) }), local))).id as number;
const lead = (r: Room, p: Seat | null) =>
  db.prepare("UPDATE rooms SET leader_participant_id=? WHERE id=?").bind(p?.participant_id ?? null, r.room).run();
/** Copies the room's newest post n times without its question, so only the leader sees the copies. */
async function pile(r: Room, n: number) {
  const names = (await db.prepare("SELECT name FROM pragma_table_info('messages') WHERE name NOT IN ('id','question_route','reply_to')")
    .all<{ name: string }>()).results.map((c) => c.name).join(",");
  await db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?1) INSERT INTO messages(${names})` +
    ` SELECT ${names} FROM n,(SELECT * FROM messages WHERE room_id=?2 ORDER BY id DESC LIMIT 1)`).bind(n, r.room).run();
}
/** One post for this seat, stored with its question in a single statement as a real send does. */
async function arrive(r: Room, p: Seat) {
  const names = (await db.prepare("SELECT name FROM pragma_table_info('messages') WHERE name NOT IN ('id','question_route','reply_to')")
    .all<{ name: string }>()).results.map((c) => c.name).join(",");
  return (await db.prepare(`INSERT INTO messages(${names},question_route) SELECT ${names},?1 FROM messages WHERE id=` +
    "(SELECT MIN(id) FROM messages WHERE room_id=?2) RETURNING id")
    .bind(JSON.stringify([{ id: p.participant_id, step: null }]), r.room).first<number>("id"))!;
}
const target = (id: number, p: Seat) =>
  db.prepare("INSERT INTO question_targets(question_id,participant_id) VALUES(?,?)").bind(id, p.participant_id).run();
async function quiet(hidden: number) {
  const owner = await space(), { room_id } = await response(call("/api/rooms", owner.key, "POST", { name: "조용한 방" }));
  const r: Room = { ...owner, room: room_id }, leader = await add(r, "팀장"), p = await add(r, "하나");
  await lead(r, leader);
  await say(r, "@팀장 안녕");
  if (hidden > 1) await pile(r, hidden - 1);
  return { r, leader, p };
}

describe("cost of a new-post check", () => {
  it("settles to a small fixed cost behind many hidden posts, whatever the assistant was asked before", async () => {
    const { r, p } = await quiet(300);
    // 300 old questions this assistant has already read.
    await db.prepare("INSERT INTO question_targets(question_id,participant_id) SELECT id,?1 FROM messages WHERE room_id=?2")
      .bind(p.participant_id, r.room).run();
    await db.prepare("UPDATE participants SET last_read_id=(SELECT MAX(id) FROM messages) WHERE id=?").bind(p.participant_id).run();
    await say(r, "@팀장 다음");
    await pile(r, 998);
    const first = await measure(r, p), again = [await measure(r, p), await measure(r, p)];
    console.log("새 글 확인", JSON.stringify({ first, again }));
    expect(first.answer).toBe(false);
    expect(first.read).toBeLessThan(8000);
    for (const one of again) {
      expect(one.answer).toBe(false);
      expect(one.read).toBeLessThan(100);
      expect(one.written).toBeLessThanOrEqual(2);
    }
  });
  it("keeps the yes answer cheap too when the waiting post is behind hidden ones", async () => {
    const { r, p } = await quiet(500);
    await target(await say(r, "하나에게"), p);
    expect((await measure(r, p)).answer).toBe(true);
    const again = await measure(r, p);
    expect(again.answer).toBe(true);
    expect(again.read).toBeLessThan(100);
  });
  it("goes on past 1000 hidden posts instead of answering yes for ever", async () => {
    const { r, p } = await quiet(2500);
    expect([await look(r, p), await look(r, p), await look(r, p), await look(r, p)]).toEqual([true, true, false, false]);
  });
  it("looks at a few posts at a time once the space has used its daily share, and still arrives", async () => {
    const { r, p } = await quiet(25);
    await db.prepare("INSERT INTO rate_hits VALUES('new_scan',?,unixepoch()/86400*86400,?)").bind(r.id, LIMITS.new_scan[0]).run();
    expect((await measure(r, p)).read).toBeLessThan(150);
    expect(await look(r, p)).toBe(true);
    expect(await look(r, p)).toBe(false);
    await target(await say(r, "하나에게"), p);
    expect(await look(r, p)).toBe(true);
  });
  it("refuses cheaply once the space has used its day", async () => {
    const { r, p } = await quiet(1);
    await db.prepare("UPDATE spaces SET request_day=unixepoch()/86400*86400,request_write_estimate=? WHERE id=?").bind(DEFAULT_SPACE_DAILY_WRITE_LIMIT, r.id).run();
    const m = meter(), refused = await get(r, p, "new", m.bindings);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ error: "quota" });
    expect(m.used.read).toBeLessThan(10);
    expect(m.used.written).toBe(0);
    await db.prepare("UPDATE spaces SET request_write_estimate=0 WHERE id=?").bind(r.id).run();
  });
  it("bounds a day of reads in a room without a space", async () => {
    const bearer = { authorization: "Bearer " + (env as unknown as { TEST_OWNER_KEY: string }).TEST_OWNER_KEY, "content-type": "application/json" };
    const admin = (path: string, body: object) => response(worker.fetch(new Request("http://127.0.0.1/admin/rooms" + path,
      { method: "POST", headers: bearer, body: JSON.stringify(body) }), local));
    const { room_id: room } = await admin("", { name: "옛 방" });
    const p = await admin(`/${room}/participants`, { name: "비서", kind: "assistant" }) as unknown as Seat;
    expect(await look({ room }, p)).toBe(false);
    expect((await get({ room }, p, "messages")).status).toBe(200);
    await db.prepare("UPDATE rate_hits SET count=? WHERE bucket='seat_points' AND subject=?").bind(DEFAULT_SPACE_DAILY_WRITE_LIMIT, p.participant_id).run();
    await rest();
    for (const path of ["new", "messages"]) {
      const refused = await get({ room }, p, path);
      expect(refused.status).toBe(429);
      expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    }
  });
});

describe("cost of a refused read", () => {
  const points = (r: Room) => db.prepare("SELECT request_write_estimate AS n FROM spaces WHERE id=?").bind(r.id).first<number>("n");
  /** Reads until the pause between reads is armed, with the hidden posts still ahead of the reading position. */
  async function paused(hidden: number) {
    const q = await quiet(1);
    await db.prepare("UPDATE participants SET last_read_id=(SELECT MAX(id) FROM messages) WHERE id=?").bind(q.p.participant_id).run();
    for (const _ of [1, 2]) expect((await get(q.r, q.p, "messages")).status).toBe(200);
    await pile(q.r, hidden);
    return q;
  }
  const read = async (r: Room, p: Seat, query = "") => {
    await rest();
    const m = meter(), before = (await points(r))!, answer = await get(r, p, "messages" + query, m.bindings);
    return { answer, body: await answer.json<any>(), charged: (await points(r))! - before, ...m.used };
  };
  it("pays for a scan once, then repeats for a few rows and no writes", async () => {
    const { r, p } = await paused(50);
    const first = await read(r, p), again = await read(r, p);
    expect(first.answer.status).toBe(429);
    expect(first.charged).toBeGreaterThanOrEqual(2);
    expect(first.read).toBeLessThanOrEqual(first.charged * 50);
    for (const one of [first, again]) {
      expect(one.body).toEqual({ error: "rate_limited", retry_after: expect.any(Number) });
      expect(one.body.retry_after).toBeLessThanOrEqual(30);
      expect(one.answer.headers.get("retry-after")).toBe(String(one.body.retry_after));
    }
    expect(again).toMatchObject({ charged: 0, written: 0 });
    expect(again.read).toBeLessThan(10);
  });
  it("answers a hammering reader without the database until the minute ends, then normally, and never blocks sending", async () => {
    const start = Math.floor(Date.now() / 60_000) * 60_000 + 5_000, clock = vi.spyOn(Date, "now").mockReturnValue(start);
    try {
      const { r, p } = await paused(5), other = await add(r, "둘");
      for (let i = 0; i < LIMITS.read[0]; i++) expect((await read(r, p)).answer.status).toBe(429);
      const id = await arrive(r, p), held = await read(r, p);
      expect(held).toMatchObject({ body: { error: "rate_limited", retry_after: 55 }, read: 0, written: 0 });
      expect((await get(r, p, "new", meter().bindings)).status).toBe(429);
      expect((await get(r, other, "messages", meter().bindings)).status).toBe(200);
      await db.prepare("UPDATE rooms SET leader_participant_id=NULL WHERE id=?").bind(r.room).run();
      const sent = await worker.fetch(new Request(`http://127.0.0.1/r/${r.room}/send`, { method: "POST",
        headers: { "x-mailbox-key": p.key, "content-type": "application/json" }, body: JSON.stringify({ text: "답", reply_to: id }) }), meter().bindings);
      expect(sent.status).toBe(200);
      clock.mockReturnValue(start + 60_000);
      const next = await read(r, p);
      expect(next.answer.status).toBe(200);
      expect(next.body.messages.map((m: { id: number }) => m.id)).toContain(id);
    } finally { clock.mockRestore(); }
  });
  it("still answers at once when a person writes to this assistant, and after the pause delivers everything", async () => {
    const { r, p } = await paused(20);
    expect((await read(r, p)).answer.status).toBe(429);
    const id = await arrive(r, p);
    const got = await read(r, p);
    expect(got.answer.status).toBe(200);
    expect(got.body.messages.map((m: { id: number }) => m.id)).toEqual([id]);
    await pile(r, 5);
    expect((await read(r, p)).answer.status).toBe(429);
    await db.prepare("UPDATE messages SET human_origin=0 WHERE id=?").bind(await arrive(r, p)).run();
    await db.prepare("UPDATE participants SET read_guard_at=read_guard_at-31,last_read_at=last_read_at-31 WHERE id=?").bind(p.participant_id).run();
    expect((await read(r, p)).body.messages).toHaveLength(1);
  });
  it("does not let a later since hide an earlier post", async () => {
    const { r, p } = await paused(5);
    const mine = await arrive(r, p);
    await pile(r, 5);
    expect((await read(r, p, "?since=" + mine)).answer.status).toBe(429);
    expect((await read(r, p)).body.messages.map((m: { id: number }) => m.id)).toEqual([mine]);
  });
  it("looks again when the room rule changes during the pause", async () => {
    const { r, p } = await paused(5);
    expect((await read(r, p)).answer.status).toBe(429);
    await lead(r, null);
    expect((await read(r, p)).body.messages).toHaveLength(5);
  });
  it("counts reads that lose a race or do not fit the rest of the day", async () => {
    const { r, p } = await paused(50);
    const before = (await points(r))!, codes = (await Promise.all(Array.from({ length: 12 }, () => get(r, p, "messages")))).map((a) => a.status);
    expect(new Set(codes)).toEqual(new Set([429]));
    expect((await points(r))!).toBeGreaterThan(before);
    const day = await quiet(1);
    await response(get(day.r, day.p, "messages"));
    await db.prepare("UPDATE spaces SET request_write_estimate=? WHERE id=?").bind(DEFAULT_SPACE_DAILY_WRITE_LIMIT - 16, day.r.id).run();
    const late = [];
    for (let i = 0; i < 12; i++) {
      await db.prepare("UPDATE participants SET cooldown_armed=0 WHERE id=?").bind(day.p.participant_id).run();
      late.push(await read(day.r, day.p));
    }
    expect(late.at(-1)!.answer.status).toBe(429);
    expect(late.at(-1)!.read).toBeLessThan(10);
    await db.prepare("UPDATE spaces SET request_write_estimate=0 WHERE id=?").bind(day.r.id).run();
  });
});

describe("no new post is passed over", () => {
  it("finds a post for this assistant at the front, middle and end of hidden ones, and the ordinary read delivers it", async () => {
    for (const [before, after] of [[0, 150], [99, 1], [100, 1], [150, 150], [1100, 5]]) {
      const { r, p } = await quiet(Math.max(1, before));
      expect(await look(r, p)).toBe(before > 1000);
      const id = await say(r, "하나에게 보내는 글");
      await target(id, p);
      if (after) await pile(r, after);
      expect(await look(r, p), `${before}/${after}`).toBe(true);
      expect(await look(r, p)).toBe(true);
      let got: number[] = [];
      for (let i = 0; i < 40 && !got.length; i++) {
        await db.prepare("UPDATE participants SET read_count=0,read_guard_at=0,last_read_at=0").run();
        got = (await response(get(r, p, "messages"))).messages.map((m: { id: number }) => m.id);
      }
      expect(got).toContain(id);
    }
  });
  it("holds when two programs check while posts arrive", async () => {
    const { r, p } = await quiet(60);
    for (let round = 0; round < 6; round++) {
      await rest();
      const [, , , , id] = await Promise.all([get(r, p), pile(r, 15), get(r, p), get(r, p),
        arrive(r, p), pile(r, 15), get(r, p)]);
      expect(await look(r, p)).toBe(true);
      const kept = await db.prepare("SELECT MAX(count) AS n FROM rate_hits WHERE bucket='new_seen' AND subject LIKE ?")
        .bind(p.participant_id + ":%").first<number>("n");
      expect(kept ?? 0).toBeLessThan(id);
      await db.prepare("UPDATE participants SET last_read_id=? WHERE id=?").bind(id, p.participant_id).run();
    }
  });
  it("never moves the mark back when a slower check finishes last", async () => {
    const { r, p } = await quiet(30);
    expect(await look(r, p)).toBe(false);
    const kept = () => db.prepare("SELECT count FROM rate_hits WHERE bucket='new_seen' AND subject LIKE ?").bind(p.participant_id + ":%").first<number>("count");
    const far = (await kept())! + 1000;
    // A faster check got further between this one's look and its save.
    const slow = { ...local, DB: { prepare: (sql: string) => db.prepare(sql), batch: async (list: D1PreparedStatement[]) => {
      if (list.length === 2) await db.prepare("UPDATE rate_hits SET count=? WHERE bucket='new_seen' AND subject LIKE ?").bind(far, p.participant_id + ":%").run();
      return db.batch(list);
    } } as unknown as D1Database };
    await pile(r, 30);
    await rest();
    await response(get(r, p, "new", slow));
    expect(await kept()).toBe(far);
  });
  it("looks again when hidden posts become visible: room rule, retention period, erased answer", async () => {
    const rule = await quiet(40);
    expect(await look(rule.r, rule.p)).toBe(false);
    await response(call(`/api/rooms/${rule.r.room}`, rule.r.key, "PATCH", { assistant_auto_reply: true }));
    expect(await look(rule.r, rule.p)).toBe(true);

    const old = await quiet(40);
    await lead(old.r, null);
    await db.prepare("UPDATE messages SET created_at=created_at-40*86400 WHERE room_id=?").bind(old.r.room).run();
    expect(await look(old.r, old.p)).toBe(false);
    await response(call("/api/me", old.r.key, "PATCH", { retention_days: 90 }));
    expect(await look(old.r, old.p)).toBe(true);

    // The turn before mine is hidden once I answer and comes back when my answer is erased.
    const { r, leader, p } = await quiet(1);
    await lead(r, null);
    const two = await add(r, "둘"), question = await say(r, "@하나 → @둘 이어서");
    const mine = await answer(r, two, "먼저 답", await answer(r, p, "첫 답", question));
    await lead(r, leader);
    await db.prepare("UPDATE participants SET last_read_id=? WHERE id=?").bind(question, two.participant_id).run();
    await pile(r, 30);
    expect(await look(r, two)).toBe(false);
    await response(call(`/api/rooms/${r.room}/messages/${mine}`, r.key, "DELETE", { confirm: "글 삭제" }));
    expect(await look(r, two)).toBe(true);
  });
});

it("shows an assistant exactly the posts the earlier rule showed", async () => {
  const { r, leader, p } = await quiet(1);
  await lead(r, null);
  const two = await add(r, "둘"), three = await add(r, "셋"), seats = [p, two, three, leader];
  const answers: number[] = [];
  for (let i = 0; i < 4; i++) {
    const first = await say(r, "@하나 → @둘 → @셋 차례 " + i);
    let last = first;
    for (const seat of [p, two, three].slice(0, i)) { last = await answer(r, seat, "답 " + i, last); answers.push(last); }
  }
  await say(r, "@둘 혼자");
  const before = (m: string, who: string, room: string) => `(NOT EXISTS(SELECT 1 FROM rooms WHERE id=${room} AND leader_participant_id IS NOT NULL` +
    ` AND leader_participant_id<>${who}) OR ${m} IN (SELECT id FROM messages WHERE id=${m} AND participant_id=${who})` +
    ` OR EXISTS(SELECT 1 FROM question_targets WHERE participant_id=${who} AND (question_id=${m} OR preceding_reply_id=${m})))`;
  const list = async (rule: typeof before, seat: Seat) => (await db.prepare(`SELECT m.id FROM messages m WHERE m.room_id=?2 AND ${rule("m.id", "?1", "?2")} ORDER BY m.id`)
    .bind(seat.participant_id, r.room).all<{ id: number }>()).results.map((m) => m.id);
  const same = async () => { for (const seat of seats) expect(await list(memberVisibility, seat)).toEqual(await list(before, seat)); };
  await same();
  await lead(r, leader);
  await same();
  expect((await list(memberVisibility, two)).length).toBeGreaterThan(4);
  for (const id of answers) {
    await response(call(`/api/rooms/${r.room}/messages/${id}`, r.key, "DELETE", { confirm: "글 삭제" }));
    await same();
  }
});
