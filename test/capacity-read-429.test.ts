// 20261205: 하루 한도에 닿아도 공간 주인의 GET /api/me·/api/rooms·/api/me/entry는 D1 쓰기 없이 200으로 답하고, 쓰기 요청은 그대로 429다.
import { expect, it } from "vitest";
import { call, db, local, response, space } from "./assistant-fixture";
import { dayStart, STOP_TRAFFIC } from "../src/budget";

const WRITE = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i;

// A fresh D1 handle per test: its own in-memory caches. Every prepared statement is recorded, and so is every
// statement actually sent to D1 (first/all/run/raw or inside a batch), so an attempted-and-rolled-back write shows too.
function recording() {
  const prepared: string[] = [], executed: string[] = [];
  const sqlOf = new WeakMap<object, string>();
  const tag = (st: D1PreparedStatement, sql: string): D1PreparedStatement => {
    sqlOf.set(st, sql);
    const bind = st.bind.bind(st);
    st.bind = (...values: unknown[]) => tag(bind(...values), sql);
    for (const name of ["first", "all", "run", "raw"] as const) {
      const original = (st[name] as (...a: unknown[]) => unknown).bind(st);
      (st as any)[name] = (...a: unknown[]) => { executed.push(sql); return original(...a); };
    }
    return st;
  };
  const DB = new Proxy(db, {
    get(target, prop) {
      if (prop === "prepare") return (sql: string) => { prepared.push(sql); return tag(target.prepare(sql), sql); };
      if (prop === "batch") return (statements: D1PreparedStatement[]) => {
        for (const st of statements) executed.push(sqlOf.get(st) ?? "?");
        return target.batch(statements);
      };
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return { prepared, executed, env: { ...local, SPACE_DAILY_WRITE_LIMIT: "12000", DB } };
}
const writes = (list: string[]) => list.filter(sql => WRITE.test(sql));
const closeService = () => db.prepare("INSERT INTO rate_hits VALUES('estimated_writes','all',?,?)" +
  " ON CONFLICT(bucket,subject,window_start) DO UPDATE SET count=excluded.count").bind(dayStart(), STOP_TRAFFIC).run();
const reopenService = () => db.prepare("DELETE FROM rate_hits WHERE bucket='estimated_writes'").run();

async function snapshot(id: string) {
  const row = await db.prepare("SELECT request_day,request_count,request_write_estimate,request_minute,request_minute_count,last_seen_at FROM spaces WHERE id=?")
    .bind(id).first();
  const hits = await db.prepare("SELECT bucket,subject,window_start,count FROM rate_hits ORDER BY bucket,subject,window_start").all();
  return JSON.stringify([row, hits.results]);
}

async function ownerWithRoom(name: string) {
  const owner = await space();
  const setup = recording();
  const room = await response(call("/api/rooms", owner.key, "POST", { name }, setup.env));
  await response(call("/api/rooms/" + room.room_id + "/messages", owner.key, "POST", { text: "한도 전 마지막 글" }, setup.env));
  await db.prepare("UPDATE spaces SET last_seen_at=unixepoch()-3600 WHERE id=?").bind(owner.id).run();
  return { ...owner, room: room.room_id as string };
}

it("service closure (92,000): the owner still reads /api/me and /api/rooms, nothing is written, every write is refused", async () => {
  const owner = await ownerWithRoom("한도 방");
  await db.prepare("INSERT INTO rate_hits VALUES('estimated_writes','all',?,?) ON CONFLICT(bucket,subject,window_start) DO UPDATE SET count=excluded.count")
    .bind(dayStart(), STOP_TRAFFIC).run();
  try {
    const { env, prepared, executed } = recording();
    const before = await snapshot(owner.id);
    const me = await call("/api/me", owner.key, "GET", undefined, env);
    expect(me.status).toBe(200);
    expect(me.headers.get("x-mailbox-capacity")).toBe("service_day");
    expect(await me.json()).toMatchObject({ space_id: owner.id, usage: { service_capacity: { stage: "closed" } } });
    const list = await call("/api/rooms", owner.key, "GET", undefined, env);
    expect(list.status).toBe(200);
    const body = await list.json<Record<string, any>>();
    expect(body.read_only).toBe(true);
    expect(body.rooms).toHaveLength(1);
    expect(body.rooms[0]).toMatchObject({ room_id: owner.room, name: "한도 방", last_message: "한도 전 마지막 글", unread_count: 0 });
    expect(body.rooms[0].participants.some((p: { is_owner: number }) => p.is_owner === 1)).toBe(true);
    // A new key link still passes the entry check.
    expect(await response(call("/api/me/entry/" + owner.room, owner.key, "GET", undefined, env)))
      .toEqual({ name: "공간 주인", room_name: "한도 방" });
    // The entry check is paced per space, not per room id: changing the room id does not open a new slot.
    for (const path of ["/api/me/entry", "/api/me/entry/a", "/api/me/entry/b"])
      expect([path, (await call(path, owner.key, "GET", undefined, env)).status]).toEqual([path, 429]);
    expect(writes(prepared)).toEqual([]);
    expect(writes(executed)).toEqual([]);
    expect(await snapshot(owner.id)).toBe(before);

    // Writes and every other read keep the closure.
    for (const [path, method, payload] of [
      ["/api/rooms", "POST", { name: "새 방" }],
      ["/api/me", "PATCH", { room_limit: 6 }],
      ["/api/rooms/" + owner.room + "/messages", "POST", { text: "보내기" }],
      ["/api/rooms/" + owner.room, "DELETE", { confirm: "삭제" }],
      ["/api/rooms/" + owner.room + "/messages", "GET", undefined],
      ["/api/rooms?x=1", "GET", undefined],
    ] as const) {
      const refused = await call(path, owner.key, method, payload, env);
      expect([path, method, refused.status]).toEqual([path, method, 429]);
    }
    expect(await snapshot(owner.id)).toBe(before);

    // The read-only answer is paced per space and route; an unknown key gets the old refusal.
    expect((await call("/api/rooms", owner.key, "GET", undefined, env)).status).toBe(429);
    const stranger = await call("/api/rooms", "ams_" + "x".repeat(32), "GET", undefined, env);
    expect(stranger.status).toBe(429);
  } finally {
    await reopenService();
  }
});

it("service closure: repeated unknown keys from one source stop reaching D1 at all", async () => {
  await closeService();
  try {
    const { env, prepared, executed } = recording();
    const unknown = (n: number) => "ams_" + String(n).padStart(32, "u");
    for (let n = 0; n < 10; n++) expect((await call("/api/me", unknown(n), "GET", undefined, env)).status).toBe(429);
    prepared.length = 0;
    executed.length = 0;
    for (let n = 10; n < 15; n++)
      for (const path of ["/api/me", "/api/rooms", "/api/me/entry/r" + n])
        expect((await call(path, unknown(n), "GET", undefined, env)).status).toBe(429);
    expect(prepared).toEqual([]);
    expect(executed).toEqual([]);
  } finally {
    await reopenService();
  }
});

it("space allocation (12,000): reads fall back without writing, writes keep the space notice", async () => {
  const owner = await ownerWithRoom("공간 한도 방");
  await db.prepare("UPDATE spaces SET request_day=?,request_write_estimate=11999 WHERE id=?").bind(dayStart(), owner.id).run();
  const { env, executed } = recording();
  const before = await snapshot(owner.id);
  const me = await call("/api/me", owner.key, "GET", undefined, env);
  expect(me.status).toBe(200);
  expect(me.headers.get("x-mailbox-capacity")).toBe("space_day");
  const list = await response(call("/api/rooms", owner.key, "GET", undefined, env));
  expect(list.rooms.map((r: { room_id: string }) => r.room_id)).toEqual([owner.room]);
  expect(await response(call("/api/me/entry", owner.key, "GET", undefined, env))).toEqual({ name: "공간 주인", room_name: null });
  // The spent space is refused from its snapshot, so not even a rolled-back metering write is attempted.
  expect(writes(executed)).toEqual([]);
  expect(await snapshot(owner.id)).toBe(before);
  const refused = await call("/api/rooms", owner.key, "POST", { name: "더" }, env);
  expect(refused.status).toBe(429);
  expect(await refused.json()).toMatchObject({ error: "quota", scope: "space_day" });
  expect((await call("/api/rooms/" + owner.room + "/messages", owner.key, "POST", { text: "더" }, env)).status).toBe(429);
  expect(await snapshot(owner.id)).toBe(before);
});

it("space allocation + pending lost-key claim: the entry check stays refused; owner access still cancels the claim as before", async () => {
  const owner = await ownerWithRoom("분실 신고 공간 한도 방");
  await db.prepare("UPDATE spaces SET request_day=?,request_write_estimate=12000 WHERE id=?").bind(dayStart(), owner.id).run();
  await db.prepare("INSERT INTO ops_loss_requests(receipt,space_id,created_at,deadline,requested_by,key_epoch) VALUES('cap-loss-space',?,unixepoch(),unixepoch()+604800,'ops-fixture',0)")
    .bind(owner.id).run();
  const { env } = recording();
  const pending = () => db.prepare("SELECT state FROM ops_loss_requests WHERE receipt='cap-loss-space'").first<string>("state");
  // /api/me/entry never decides a lost-key claim (roomScope null), so the read-only path refuses it.
  const entry = await call("/api/me/entry", owner.key, "GET", undefined, env);
  expect(entry.status).toBe(429);
  expect(await entry.json()).toMatchObject({ error: "quota", scope: "space_day" });
  expect(await pending()).toBe("pending");
  // GET /api/me is the owner's metered access: it cancels the claim exactly as before this change, then reads read-only.
  const me = await call("/api/me", owner.key, "GET", undefined, env);
  expect(me.status).toBe(200);
  expect(await pending()).not.toBe("pending");
});

it("a pending lost-key claim is not answered by the read-only path", async () => {
  const owner = await ownerWithRoom("분실 신고 방");
  await db.prepare("UPDATE spaces SET request_day=?,request_write_estimate=12000 WHERE id=?").bind(dayStart(), owner.id).run();
  await db.prepare("INSERT INTO ops_loss_requests(receipt,space_id,created_at,deadline,requested_by,key_epoch) VALUES('cap-loss',?,unixepoch(),unixepoch()+604800,'ops-fixture',0)")
    .bind(owner.id).run();
  await closeService();
  try {
    const { env } = recording();
    expect((await call("/api/rooms", owner.key, "GET", undefined, env)).status).toBe(429);
    expect((await call("/api/me", owner.key, "GET", undefined, env)).status).toBe(429);
    expect((await call("/api/me/entry", owner.key, "GET", undefined, env)).status).toBe(429);
  } finally {
    await reopenService();
  }
});

it("below the limits nothing changes: reads are metered and return unread counts", async () => {
  const owner = await ownerWithRoom("평소 방");
  const { env } = recording();
  const before = await db.prepare("SELECT request_count FROM spaces WHERE id=?").bind(owner.id).first<number>("request_count");
  const list = await call("/api/rooms", owner.key, "GET", undefined, env);
  expect(list.status).toBe(200);
  expect(list.headers.get("x-mailbox-capacity")).toBeNull();
  expect((await list.json<Record<string, unknown>>()).read_only).toBeUndefined();
  expect(await db.prepare("SELECT request_count FROM spaces WHERE id=?").bind(owner.id).first<number>("request_count")).toBe(before! + 1);
});
