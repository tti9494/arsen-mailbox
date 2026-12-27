import { expect, it } from "vitest";
import worker from "../src/app";
import { call, db, local, response, space } from "./assistant-fixture";

// Review 5: measures what the new connection text costs per answer, so a later change that makes a check dearer is noticed.
it("counts requests, charged writes and rows for one answer and its quick re-checks", async () => {
  const owner = await space(), { room_id: room } = await response(call("/api/rooms", owner.key, "POST", { name: "사용량 방" }));
  const p = await response(call(`/api/rooms/${room}/participants`, owner.key, "POST", { kind: "assistant", name: "피클", ai_type: "pickle" }));
  let read = 0, written = 0;
  const add = (meta: any) => { read += meta?.rows_read ?? 0; written += meta?.rows_written ?? 0; };
  const statement = (s: any): any => ({ raw: s, bind: (...a: unknown[]) => statement(s.bind(...a)),
    first: async (column?: string) => { const r = await s.all(); add(r.meta); const row = r.results[0] ?? null; return column && row ? row[column] : row; },
    all: async () => { const r = await s.all(); add(r.meta); return r; }, run: async () => { const r = await s.run(); add(r.meta); return r; } });
  const DB = { prepare: (sql: string) => statement(db.prepare(sql)),
    batch: async (list: any[]) => { const all = await db.batch(list.map((s) => s.raw)); all.forEach((r) => add(r.meta)); return all; } } as unknown as D1Database;
  const measure = async (path: string, body?: unknown) => {
    const at = () => db.prepare("SELECT request_count AS n,request_write_estimate AS w FROM spaces WHERE id=(SELECT owner_id FROM rooms WHERE id=?)").bind(room).first<{ n: number; w: number }>();
    const before = (await at())!; read = written = 0;
    const r = await worker.fetch(new Request(`http://127.0.0.1/r/${room}/${path}`, { method: body ? "POST" : "GET",
      headers: { "x-mailbox-key": p.key, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }), { ...local, DB });
    const text = await r.text(), after = (await at())!;
    expect(r.status, text).toBe(200);
    return { request: after.n - before.n, charged: after.w - before.w, read, written };
  };
  const { id } = await response(call(`/api/rooms/${room}/messages`, owner.key, "POST", { text: "@피클 안녕" }));
  const cost = { look: await measure("new"), readAll: await measure("messages"), answer: await measure("send", { text: "안녕하세요", reply_to: id }), again: [] as any[] };
  for (let i = 0; i < 5; i++) cost.again.push(await measure("new"));
  console.log("사용량", JSON.stringify(cost));
  expect(p.connection_text).toContain("다섯 번까지만");
  for (const one of cost.again) expect(one).toMatchObject({ request: 1, charged: 2 });
  expect(Math.max(...cost.again.map((one) => one.written))).toBeLessThanOrEqual(2);
  expect(cost.look.read).toBeLessThan(cost.readAll.read);

  // Looking past 100 hidden posts reads more rows but still charges and writes the same.
  const leader = await response(call(`/api/rooms/${room}/participants`, owner.key, "POST", { kind: "assistant", name: "팀장", ai_type: "other" }));
  await db.prepare("UPDATE rooms SET leader_participant_id=? WHERE id=?").bind(leader.participant_id, room).run();
  const columns = (await db.prepare("SELECT name FROM pragma_table_info('messages') WHERE name<>'id'").all<{ name: string }>()).results.map((c) => c.name).join(",");
  await response(call(`/api/rooms/${room}/messages`, owner.key, "POST", { text: "@팀장 안녕" }));
  for (const [n, total] of [[98, 99], [900, 999]]) {
    await db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?1) INSERT INTO messages(${columns}) SELECT ${columns} FROM n,(SELECT * FROM messages WHERE room_id=?2 ORDER BY id DESC LIMIT 1)`).bind(n, room).run();
    const one = await measure("new");
    console.log("숨긴 글", total, JSON.stringify(one));
    expect(one).toMatchObject({ request: 1, charged: 2 });
  }
});
