import { type BodyKeys, type StoredBody, openBody, sealBody } from "./body-crypto";
import { addWriteEstimate, dayCount, dayStart } from "./budget";
import { CRON_CEILING } from "./maintenance";

const PAGE = 16;
const DAILY_BATCHES = 24;
const READ_RESERVE = 512;
const WRITE_RESERVE = 32;

// One invocation reserves one page before reading any messages. Failed/overlapping attempts keep their charge.
export async function backfillBodies(env: BodyKeys & { DB: D1Database }) {
  const db = env.DB, day = dayStart();
  const reserved = await db.batch<{ cursor: number; upper_id: number }>([
    db.prepare("UPDATE body_backfill SET day=?1,upper_id=COALESCE(upper_id,(SELECT COALESCE(MAX(id),0) FROM messages)),batches=CASE WHEN day=?1 THEN batches+1 ELSE 1 END" +
      " WHERE id=1 AND done=0 AND blocked=0 AND (day<?1 OR (day=?1 AND batches<?2)) AND " + dayCount +
      "+(SELECT CASE WHEN count(*)>128 THEN ? ELSE COALESCE(sum(request_write_estimate),0) END" +
      " FROM (SELECT request_write_estimate FROM spaces WHERE request_day=?1 LIMIT 129))+?<=? RETURNING cursor,upper_id")
      .bind(day, DAILY_BATCHES, "estimated_writes", "all", day, CRON_CEILING, WRITE_RESERVE, CRON_CEILING),
    addWriteEstimate(db, day, WRITE_RESERVE, true),
  ]);
  const reservation = reserved[0];
  if (!reservation.results.length) return;
  const { cursor: start, upper_id } = reservation.results[0];
  const scan = await db.prepare("SELECT id,room_id,body_hash,body_seal,body FROM messages WHERE id>? AND id<=? ORDER BY id LIMIT ?")
    .bind(start, upper_id, PAGE).all<StoredBody & { id: number; room_id: string }>();
  const { results } = scan;
  let reads = 0, writes = 0;
  async function checkCost(statements: D1Result[]) {
    for (const { meta } of statements) {
      reads += meta.rows_read;
      writes += meta.rows_written;
    }
    if (reads > READ_RESERVE || writes >= WRITE_RESERVE) {
      await db.prepare("UPDATE body_backfill SET blocked=1 WHERE id=1").run();
      throw new Error("body_backfill_cost");
    }
  }
  await checkCost([...reserved, scan]);
  const updates: D1PreparedStatement[] = [];
  try {
    for (const row of results) {
      if (row.body_seal !== "legacy-v0") {
        await openBody(env, row.room_id, row.body_hash, row.body_seal, row.body);
        continue;
      }
      const seal = await sealBody(env, row.room_id, row.body_hash, row.body);
      if (await openBody(env, row.room_id, row.body_hash, seal, "") !== row.body) throw new Error("body_backfill_verify");
      updates.push(db.prepare("UPDATE messages SET body='',body_seal=? WHERE id=? AND room_id=? AND body_hash=?" +
        " AND body_seal='legacy-v0' AND unixepoch()/86400*86400=? AND EXISTS(SELECT 1 FROM body_backfill WHERE id=1 AND blocked=0)")
        .bind(seal, row.id, row.room_id, row.body_hash, day));
    }
  } catch {
    await db.prepare("UPDATE body_backfill SET blocked=1 WHERE id=1 AND cursor=? AND done=0").bind(start).run();
    throw new Error("body_backfill_blocked");
  }
  const end = results.at(-1)?.id ?? start;
  // A delete stays deleted. A changed legacy row keeps the page pending. A stale runner cannot move the cursor back.
  updates.push(db.prepare("UPDATE body_backfill SET cursor=?1,done=?2 WHERE id=1 AND blocked=0 AND cursor=?3 AND day=?4" +
    " AND unixepoch()/86400*86400=?4 AND NOT EXISTS(SELECT 1 FROM messages WHERE id>?3 AND id<=?1 AND body_seal='legacy-v0')")
    .bind(end, Number(results.length < PAGE), start, day));
  await checkCost(await db.batch(updates));
}
