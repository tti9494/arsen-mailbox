import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { backfillBodies } from "../src/body-backfill";
import { openBody, sealBody } from "../src/body-crypto";
import { dayStart } from "../src/budget";
import { CRON_CEILING } from "../src/maintenance";

const db = env.DB;
const state = () => db.prepare("SELECT cursor,upper_id,batches,done,blocked FROM body_backfill WHERE id=1").first<{
  cursor: number; upper_id: number | null; batches: number; done: number;
}>();
const remaining = () => db.prepare("SELECT count(*) AS n FROM messages WHERE body_seal='legacy-v0'").first<number>("n");
function seed(n: number) {
  return db.prepare("WITH RECURSIVE seq(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM seq WHERE x<?)" +
    " INSERT INTO messages(room_id,participant_id,body,body_hash,created_at)" +
    " SELECT 'synthetic','seat','gcm1.합성 '||x,'fixture-'||x,unixepoch() FROM seq").bind(n).run();
}
beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM rooms WHERE id='synthetic'"), db.prepare("DELETE FROM rate_hits"),
    db.prepare("UPDATE body_backfill SET cursor=0,upper_id=NULL,batches=0,day=0,done=0,blocked=0"),
    db.prepare("INSERT INTO rooms(id,owner_id,name,created_at,image_revision) VALUES('synthetic','local','합성',unixepoch(),0)"),
    db.prepare("INSERT INTO participants(id,room_id,name,kind,key_hash,created_at) VALUES('seat','synthetic','사람','human','test',unixepoch())"),
  ]);
});

it("authenticates the format, generation, IV, tag, room and hash, including empty captions", async () => {
  const plain = "\ufeff합성 글";
  const seal = await sealBody(env, "room", "digest", plain);
  expect(await openBody(env, "room", "digest", seal, "")).toBe(plain);
  expect((await sealBody(env, "room", "digest", plain)).split(".")[2]).not.toBe(seal.split(".")[2]);
  expect(await openBody(env, "room", "digest", await sealBody(env, "room", "digest", ""), "")).toBe("");
  const [ver, id, iv, ct] = seal.split(".");
  const flip = (s: string) => (s[0] === "A" ? "B" : "A") + s.slice(1);
  for (const broken of ["v2." + id + "." + iv + "." + ct, [ver,id,flip(iv),ct].join("."),
    [ver,id,iv,flip(ct)].join("."), [ver,id,iv,""].join("."), seal + ".extra", ""]) {
    await expect(openBody(env, "room", "digest", broken, "")).rejects.toThrow("body_unavailable");
  }
  for (const [room, hash, raw] of [["other", "digest", ""], ["room", "wrong", ""], ["room", "digest", plain]]) {
    await expect(openBody(env, room, hash, seal, raw)).rejects.toThrow("body_unavailable");
  }
  expect(await openBody({}, "room", "digest", "legacy-v0", seal)).toBe(seal);
});

it("resumes the frozen range after an interrupted page without replacing its new or deleted rows", async () => {
  await seed(35);
  await expect(backfillBodies({ DB: db })).rejects.toThrow("body_backfill_blocked");
  expect(await state()).toMatchObject({ cursor: 0, batches: 1, done: 0 });
  expect(await remaining()).toBe(35);
  await backfillBodies(env);
  expect(await state()).toMatchObject({ cursor: 0, batches: 1, blocked: 1 });
  await db.prepare("UPDATE body_backfill SET blocked=0 WHERE id=1").run();
  await backfillBodies(env);
  const checkpoint = (await state())!;
  expect(checkpoint).toMatchObject({ batches: 2, done: 0 });
  expect(await remaining()).toBe(19);
  await expect(seed(1)).rejects.toThrow("legacy_writer_closed");
  const kept = await db.prepare("SELECT body_seal FROM messages WHERE id=?").bind(checkpoint.cursor).first<string>("body_seal");
  const late = await sealBody(env, "synthetic", "late", "동시 새 글");
  let calls = 0;
  const racing = {
    prepare: db.prepare.bind(db),
    batch: async (ss: D1PreparedStatement[]) => {
      if (++calls === 2) {
        await db.batch([
          db.prepare("DELETE FROM messages WHERE id=?").bind(checkpoint.cursor + 1),
          db.prepare("INSERT INTO messages(room_id,participant_id,body,body_seal,body_hash,created_at) VALUES('synthetic','seat','',?,'late',unixepoch())").bind(late),
        ]);
      }
      return db.batch(ss);
    },
  } as D1Database;
  await Promise.all([backfillBodies({ ...env, DB: racing }), backfillBodies(env)]);
  await backfillBodies(env);
  expect(await remaining()).toBe(0);
  expect(await state()).toMatchObject({ cursor: checkpoint.upper_id, done: 1 });
  const final = await state();
  await backfillBodies(env);
  expect(await state()).toEqual(final);
  expect(await db.prepare("SELECT id FROM messages WHERE id=?").bind(checkpoint.cursor + 1).first()).toBeNull();
  expect(await db.prepare("SELECT body_seal FROM messages WHERE id=?").bind(checkpoint.cursor).first("body_seal")).toBe(kept);
  expect(await db.prepare("SELECT body_seal FROM messages WHERE body_hash='late'").first("body_seal")).toBe(late);
  const rows = await db.prepare("SELECT body,body_seal,body_hash FROM messages ORDER BY id").all<{
    body: string; body_seal: string; body_hash: string;
  }>();
  expect(rows.results).toHaveLength(35);
  for (const row of rows.results) {
    expect(row.body).toBe("");
    expect(await openBody(env, "synthetic", row.body_hash, row.body_seal, row.body)).toBe(
      row.body_hash === "late" ? "동시 새 글" : "gcm1.합성 " + row.body_hash.slice(8));
  }
});

it("charges overlapping attempts before scanning and stops at the UTC and service ceilings", async () => {
  await seed(18);
  await db.prepare("INSERT INTO rate_hits VALUES('estimated_writes','all',?,?)").bind(dayStart(), CRON_CEILING - 31).run();
  await backfillBodies(env);
  expect(await state()).toMatchObject({ cursor: 0, batches: 0 });
  await db.batch([
    db.prepare("DELETE FROM rate_hits"),
    db.prepare("UPDATE body_backfill SET day=?,batches=23").bind(dayStart()),
  ]);
  await Promise.all([backfillBodies(env), backfillBodies(env)]);
  expect(await remaining()).toBe(2);
  expect(await state()).toMatchObject({ batches: 24, done: 0 });
  await backfillBodies(env);
  expect(await remaining()).toBe(2);
  expect(await db.prepare("SELECT count FROM rate_hits WHERE bucket='estimated_writes'").first("count")).toBe(32);
  await db.prepare("UPDATE body_backfill SET day=day-86400").run();
  await backfillBodies(env);
  expect(await state()).toMatchObject({ batches: 1, done: 1 });
});

it("stops a page before mutation when its D1 transaction fails and retries the same plaintext rows", async () => {
  await seed(4);
  const first = await db.prepare("SELECT min(id) AS id FROM messages").first<number>("id");
  await db.exec("CREATE TRIGGER synthetic_interruption BEFORE UPDATE OF body_seal ON messages WHEN OLD.id=" +
    (first! + 2) + " BEGIN SELECT RAISE(ABORT,'synthetic_interruption'); END;");
  await expect(backfillBodies(env)).rejects.toThrow();
  expect(await remaining()).toBe(4);
  expect(await state()).toMatchObject({ cursor: 0, done: 0, batches: 1 });
  await db.exec("DROP TRIGGER synthetic_interruption");
  await backfillBodies(env);
  expect(await remaining()).toBe(0);
  expect(await state()).toMatchObject({ done: 1, batches: 2 });
});

it("bounds the estimator to 129 active space rows before reading a full migration page", async () => {
  await seed(16);
  await db.prepare("WITH RECURSIVE n(v) AS (VALUES(1) UNION ALL SELECT v+1 FROM n WHERE v<129)" +
    " INSERT INTO spaces(id,key_hash,key_epoch,created_at,last_seen_at,request_day)" +
    " SELECT 'budget-'||v,'synthetic-'||v,0,unixepoch(),unixepoch(),? FROM n").bind(dayStart()).run();
  await backfillBodies(env);
  expect(await state()).toMatchObject({ batches: 0, cursor: 0, blocked: 0 });
  await db.prepare("DELETE FROM spaces WHERE id='budget-129'").run();
  await backfillBodies(env);
  expect(await remaining()).toBe(0);
  expect(await state()).toMatchObject({ batches: 1, blocked: 0 });
});
