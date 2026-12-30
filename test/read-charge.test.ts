// 평소 읽기의 점수가 실제로 읽은 줄(1점에 50줄)에서 크게 벗어나지 않는지, 한도를 넘겨 훑어도 값을 다 내는지, 한꺼번에 몰려도 막이가 먼저인지 본다.
import { expect, it, vi } from "vitest";
import { dayStart } from "../src/budget";
import { call, db, local, response, space } from "./assistant-fixture";

const used = { read: 0 };
const add = (r: any) => { used.read += r.meta?.rows_read ?? 0; return r; };
const wrap = (s: any): any => ({ raw: s, bind: (...a: unknown[]) => wrap(s.bind(...a)), all: async () => add(await s.all()), run: async () => add(await s.run()),
  first: async (c?: string) => { const row = add(await s.all()).results[0] ?? null; return c && row ? row[c] : row; } });
// A new binding each time: the per-minute snapshot is cold, which is the dearest case.
const cold = (limit = "12000") => ({ ...local, SPACE_DAILY_WRITE_LIMIT: limit,
  DB: { prepare: (q: string) => wrap(db.prepare(q)), batch: async (l: any[]) => (await db.batch(l.map((s) => s.raw))).map(add) } as unknown as D1Database });
const points = async (id: string) => (await db.prepare("SELECT request_write_estimate AS n FROM spaces WHERE id=?").bind(id).first<number>("n"))!;

async function busySpace(rooms = 1) {
  const owner = await space(), ids: string[] = [];
  for (let i = 0; i < rooms; i++) ids.push((await response(call("/api/rooms", owner.key, "POST", { name: "방" + i }))).room_id);
  const bot = await response(call(`/api/rooms/${ids[0]}/participants`, owner.key, "POST", { kind: "assistant", name: "비서", ai_type: "pickle" }));
  const post = await response(call(`/api/rooms/${ids[0]}/messages`, owner.key, "POST", { text: "안녕하세요" }));
  return { owner, ids, bot, last: post.id as number };
}
async function activeSpaces(total: number) {
  const have = (await db.prepare("SELECT count(*) AS n FROM spaces WHERE request_day=?").bind(dayStart()).first<number>("n"))!;
  await db.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?1) INSERT INTO spaces(id,key_hash,key_epoch,created_at,last_seen_at,request_day,request_count)" +
    " SELECT 'filler'||hex(randomblob(6)),hex(randomblob(32)),0,?2,?2,?2,1 FROM n").bind(total - have, dayStart()).run();
}
async function measured(s: Awaited<ReturnType<typeof busySpace>>, path: string, key: string, limit?: string) {
  const before = await points(s.owner.id); used.read = 0;
  const r = await call(path, key, "GET", undefined, cold(limit));
  return { status: r.status, read: used.read, cost: await points(s.owner.id) - before, body: await r.json<any>() };
}

it("charges a page read and the room list for the rows they read, at any number of active spaces", async () => {
  const s = await busySpace(2);
  for (const total of [29, 130]) {
    await activeSpaces(total);
    for (const [path, key] of [[`/api/rooms/${s.ids[0]}/messages?since=${s.last}`, s.owner.key], ["/api/rooms", s.owner.key]]) {
      const r = await measured(s, path, key);
      expect(r.status).toBe(200);
      expect(r.cost * 50).toBeGreaterThanOrEqual(r.read - 25);
      expect(r.cost * 50).toBeLessThan(r.read + 100);
    }
  }
});

it("charges the room list more when it had to look through a long unread history", async () => {
  const s = await busySpace(), quiet = await measured(s, "/api/rooms", s.owner.key);
  const columns = (await db.prepare("SELECT name FROM pragma_table_info('messages') WHERE name NOT IN ('id','question_route','participant_id')").all<{ name: string }>()).results.map((c) => c.name).join(",");
  await db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<150) INSERT INTO messages(${columns},participant_id) SELECT ${columns},?2 FROM n,(SELECT * FROM messages WHERE room_id=?1 ORDER BY id DESC LIMIT 1)`)
    .bind(s.ids[0], s.bot.participant_id).run();
  const busy = await measured(s, "/api/rooms", s.owner.key);
  expect(busy.body.rooms[0].unread_count).toBe(100);
  expect(busy.cost).toBeGreaterThan(quiet.cost);
  expect(busy.cost * 50).toBeGreaterThanOrEqual(busy.read - 25);
});

it("pays in full for a room list that passes the daily cap, so repeating it cannot scan for free", async () => {
  const s = await busySpace(2);
  await db.prepare("UPDATE spaces SET request_day=?,request_write_estimate=11998 WHERE id=?").bind(dayStart(), s.owner.id).run();
  await activeSpaces(130); // the list now costs more than the two points left
  const first = await measured(s, "/api/rooms", s.owner.key);
  expect(first.status).toBe(200); // the owner's list is still served past the cap, as before
  expect(first.cost).toBeGreaterThan(2);
  const again = await measured(s, "/api/rooms", s.owner.key);
  expect(again.cost).toBe(0);
  expect(again.read).toBeLessThan(first.read);
});

it("scans the room list no more often than the per-minute limit when requests arrive together", async () => {
  const s = await busySpace(2), one = await measured(s, "/api/rooms", s.owner.key), before = await points(s.owner.id);
  vi.spyOn(Date, "now").mockReturnValue((Math.floor(Date.now() / 60000) + 1) * 60000 + 1000); // one whole, unused minute
  try {
    used.read = 0;
    const env = cold(), all = await Promise.all(Array.from({ length: 300 }, () => call("/api/rooms", s.owner.key, "GET", undefined, env)));
    const count = (status: number) => all.filter((r) => r.status === status).length;
    expect([count(200), count(429)]).toEqual([60, 240]);
    expect(await points(s.owner.id) - before).toBeLessThanOrEqual(60 * one.cost);
    expect(used.read).toBeLessThan(60 * one.read + 240 * 20); // a refused request reads only its key and the limits
  } finally { vi.restoreAllMocks(); }
});
