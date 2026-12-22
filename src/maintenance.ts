import { expireLostKey } from "./lost-key";
import { DailyCapacity, dayStart, readWriteEstimate, reserveBulk, roomDeletionCost } from "./budget";
import { CLOSED_ROOM_OWNER, SECONDS_PER_DAY } from "./retention";
import { refusal } from "./transaction";

const PAGE = 120;
const MESSAGE_SCAN = 480;
const SPACE_SCAN = 32;
export const CRON_CEILING = 55_000;
// Retired rooms handled per run, and the page of approval rows each sheds before its row goes (8 points per row).
const RETIRED_PER_RUN = 3, AUDIT_PAGE = 2000, CARD_PAGE = 500;
const joins = " FROM messages m JOIN rooms r ON r.id=m.room_id LEFT JOIN spaces s ON s.id=r.owner_id";
const deadSpace = "s.status='deleted' AND s.deleted_at<=?1-86400";
const discarded = "(" + deadSpace + " OR r.owner_id='" + CLOSED_ROOM_OWNER + "')";
const expired = "(" + discarded +
  " OR (m.created_at<=?1-7*86400 AND m.created_at<=CASE WHEN s.id IS NULL THEN ?1-30*86400 ELSE ?1-s.retention_days*86400 END))";
const cursor = (key: string) => `COALESCE((SELECT value FROM mailbox_meta WHERE key='${key}'),0)`;
const setCursor = (db: D1Database, key: string, value: number) => db.prepare(
  "INSERT INTO mailbox_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value",
).bind(key, value);

export async function maintain(db: D1Database, now: number, epoch?: number): Promise<number> {
  const day = dayStart();
  let removed = 0;
  try {
    const estimate = await readWriteEstimate(db, day);
    if (estimate >= CRON_CEILING) return 0;
    if (epoch !== undefined) await expireLostKey(db, now, CRON_CEILING, epoch);
    const { results, meta } = await db.prepare(
      "WITH scan AS MATERIALIZED (SELECT id FROM messages WHERE id>" + cursor("sweep_messages") +
      " ORDER BY id LIMIT ?2)" +
      " SELECT m.id,m.room_id," + discarded + " AS dead," +
      " CASE WHEN " + expired + " THEN 12+CASE WHEN " + discarded + " THEN 8 ELSE 0 END" +
      " +8*(SELECT count(*) FROM question_targets WHERE question_id=m.id)" +
      " +12*EXISTS(SELECT 1 FROM message_images WHERE message_id=m.id)" +
      " +12*(SELECT count(*) FROM question_targets WHERE reply_id=m.id) ELSE 0 END AS cost" +
      " FROM scan CROSS JOIN messages m ON m.id=scan.id CROSS JOIN rooms r ON r.id=m.room_id" +
      " LEFT JOIN spaces s ON s.id=r.owner_id ORDER BY m.id",
    ).bind(now, MESSAGE_SCAN).all<{ id: number; room_id: string; dead: number; cost: number }>();
    const ids: number[] = [];
    const visited: number[] = [];
    const rooms = new Set<string>();
    let cost = 6 + Math.ceil(meta.rows_read / 50);
    for (const row of results) {
      if (row.cost && (ids.length >= PAGE || cost + row.cost > Math.min(4000, CRON_CEILING - estimate))) break;
      visited.push(row.id);
      if (!row.cost) continue;
      if (row.dead) rooms.add(row.room_id);
      ids.push(row.id);
      cost += row.cost;
    }
    const advance = visited.length === results.length && results.length < MESSAGE_SCAN ? 0 : visited.at(-1);
    if (advance !== undefined) {
      const set = "m.id IN (SELECT value FROM json_each(?2))";
      const selected = JSON.stringify(ids);
      const visitedIds = JSON.stringify(visited);
      const orphaned = "id IN (SELECT value FROM json_each(?)) AND reply_to IS NOT NULL" +
        " AND (NOT EXISTS(SELECT 1 FROM messages parent WHERE parent.id=messages.reply_to)" +
        " OR reply_to IN (SELECT value FROM json_each(?)))";
      const result = await db.batch([
        ...reserveBulk(db, day, CRON_CEILING,
          "?+4*(SELECT count(*) FROM messages WHERE " + orphaned + ")", cost, visitedIds, selected),
        db.prepare("INSERT OR IGNORE INTO explicit_room_deletion(room_id) SELECT DISTINCT m.room_id" +
          joins + " WHERE " + set + " AND " + discarded).bind(now, selected),
        db.prepare("DELETE FROM messages WHERE id IN (SELECT m.id" + joins + " WHERE " + set + " AND " + expired + ") RETURNING id")
          .bind(now, selected),
        db.prepare("DELETE FROM explicit_room_deletion WHERE room_id IN (SELECT value FROM json_each(?))")
          .bind(JSON.stringify([...rooms])),
        db.prepare("UPDATE messages SET reply_to=NULL WHERE id IN (SELECT value FROM json_each(?)) AND reply_to IS NOT NULL" +
          " AND NOT EXISTS(SELECT 1 FROM messages parent WHERE parent.id=messages.reply_to)").bind(visitedIds),
        setCursor(db, "sweep_messages", advance),
      ]);
      removed = result[3].results.length;
    }

    const dead = await db.prepare("WITH scan AS MATERIALIZED (SELECT rowid,id,status,deleted_at FROM spaces WHERE rowid>" +
      cursor("sweep_spaces") + " ORDER BY rowid LIMIT ?2)" +
      " SELECT rowid,id,status='deleted' AND deleted_at<=?1 AS eligible FROM scan ORDER BY rowid",
    ).bind(now - SECONDS_PER_DAY, SPACE_SCAN).all<{ rowid: number; id: string; eligible: number }>();
    const eligible = dead.results.filter((row) => row.eligible).map((row) => row.id);
    const candidates = JSON.stringify(eligible);
    const tickets = "SELECT rowid FROM send_tickets WHERE created_at<=? ORDER BY created_at LIMIT " + PAGE;
    const rates = "SELECT rowid FROM (SELECT rowid FROM rate_hits WHERE window_start<=? ORDER BY window_start LIMIT " + PAGE +
      ") UNION SELECT rowid FROM (SELECT rowid FROM rate_hits INDEXED BY rate_auth_cleanup" +
      " WHERE bucket IN ('auth_fail','auth_fail_day') AND window_start<? ORDER BY window_start LIMIT " + PAGE + ") LIMIT " + PAGE;
    const sourceRows = "SELECT id FROM spaces WHERE created_ip_hash IS NOT NULL AND created_at<? ORDER BY created_at LIMIT " + PAGE;
    const ended = "SELECT id FROM spaces WHERE id IN (SELECT value FROM json_each(?)) AND status='deleted'" +
      " AND NOT EXISTS(SELECT 1 FROM rooms WHERE owner_id=spaces.id)";
    const gifts = "SELECT rowid FROM room_gifts WHERE cleanup_at<=? ORDER BY cleanup_at LIMIT " + PAGE;
    // 539: approval cards whose time ran out, and card summaries a day after the card ended (audit rows stay).
    const dueCards = "SELECT rowid FROM room_actions INDEXED BY room_actions_due WHERE state IN ('pending','approved')" +
      " AND expires_at<=? ORDER BY expires_at LIMIT " + PAGE;
    const oldSummaries = "SELECT rowid FROM room_actions INDEXED BY room_actions_summary_due WHERE summary_kept=1" +
      " AND state IN ('denied','succeeded','failed','expired') AND updated_at<=? ORDER BY updated_at LIMIT " + PAGE;
    const overhead = [tickets, rates, sourceRows, ended, gifts, dueCards, oldSummaries].map((q, i) => [8, 10, 8, 16, 8, 12, 8][i] +
      "*(SELECT count(*) FROM (" + q + "))").join("+");
    const readCost = 16 + Math.ceil((dead.meta.rows_read + eligible.length * 127) / 50);
    await db.batch([
      ...reserveBulk(db, day, CRON_CEILING, "?+" + overhead, readCost, now - 1800, now - 2 * SECONDS_PER_DAY, day, day, candidates, now,
        now, now - SECONDS_PER_DAY),
      db.prepare("DELETE FROM send_tickets WHERE rowid IN (" + tickets + ")").bind(now - 1800),
      db.prepare("DELETE FROM rate_hits WHERE rowid IN (" + rates + ")").bind(now - 2 * SECONDS_PER_DAY, day),
      db.prepare("UPDATE spaces SET created_ip_hash=NULL WHERE id IN (" + sourceRows + ")").bind(day),
      db.prepare("DELETE FROM spaces WHERE id IN (" + ended + ")").bind(candidates),
      db.prepare("DELETE FROM room_gifts WHERE rowid IN (" + gifts + ")").bind(now),
      db.prepare("UPDATE room_actions SET state='expired',revision=revision+1,updated_at=?1,updated_by='system'" +
        " WHERE rowid IN (" + dueCards.replace("?", "?1") + ")").bind(now),
      db.prepare("UPDATE room_actions SET summary='(끝난 지 하루가 지나 지웠습니다)',summary_kept=0" +
        " WHERE rowid IN (" + oldSummaries + ")").bind(now - SECONDS_PER_DAY),
      setCursor(db, "sweep_spaces", dead.results.length < SPACE_SCAN ? 0 : dead.results.at(-1)!.rowid),
    ]);

    // Retired rooms can be removed once their old messages have drained in bounded pages.
    // A few retired rooms per run. Each first sheds its approval cards and audit rows in bounded pages (539), so no
    // room's history can make its own deletion exceed the cron ceiling, and a room that cannot go this run is skipped
    // instead of stopping the rooms behind it and the cleanup steps below.
    const closedEmpty = (await db.prepare(
      "SELECT room.id FROM (SELECT id FROM rooms WHERE owner_id=? ORDER BY rowid LIMIT ?)" +
      " room WHERE NOT EXISTS(SELECT 1 FROM messages WHERE room_id=room.id) LIMIT " + RETIRED_PER_RUN,
    ).bind(CLOSED_ROOM_OWNER, SPACE_SCAN).all<{ id: string }>()).results.map(r => r.id);
    const deadRooms = eligible.length && closedEmpty.length < RETIRED_PER_RUN ? (await db.prepare(
      "SELECT r.id FROM json_each(?2) candidate CROSS JOIN spaces s ON s.id=candidate.value" +
      " CROSS JOIN rooms r ON r.owner_id=s.id WHERE " + deadSpace +
      " AND NOT EXISTS(SELECT 1 FROM messages WHERE room_id=r.id) LIMIT " + RETIRED_PER_RUN,
     ).bind(now, candidates).all<{ id: string }>()).results.map(r => r.id) : [];
    for (const retired of [...closedEmpty, ...deadRooms].slice(0, RETIRED_PER_RUN)) {
      try {
        const audit = "SELECT rowid FROM room_action_audit WHERE room_id=? ORDER BY id LIMIT " + AUDIT_PAGE;
        const cards = "SELECT id FROM room_actions INDEXED BY room_actions_room WHERE room_id=? ORDER BY id LIMIT " + CARD_PAGE;
        const left = await db.prepare("SELECT (SELECT count(*) FROM (" + audit + ")) AS audit,(SELECT count(*) FROM (" + cards + ")) AS cards")
          .bind(retired, retired).first<{ audit: number; cards: number }>();
        if (left && (left.audit || left.cards)) {
          await db.batch([
            ...reserveBulk(db, day, CRON_CEILING, "8*(SELECT count(*) FROM (" + audit + "))+24*(SELECT count(*) FROM (" + cards + "))",
              retired, retired),
            db.prepare("DELETE FROM room_action_audit WHERE rowid IN (" + audit + ")").bind(retired),
            db.prepare("DELETE FROM room_actions WHERE id IN (" + cards + ")").bind(retired),
          ]);
          if (left.audit >= AUDIT_PAGE || left.cards >= CARD_PAGE) continue;
        }
        await db.batch([
          ...reserveBulk(db, day, CRON_CEILING, roomDeletionCost, retired, retired, retired, retired, retired),
          db.prepare("DELETE FROM rooms WHERE id=? AND NOT EXISTS(SELECT 1 FROM messages WHERE room_id=?)").bind(retired, retired),
        ]);
      } catch (e) {
        if (!(refusal(e) instanceof DailyCapacity)) throw e;
      }
    }
    // Keep the existing maintenance work first. Empty audit queues cost one index probe and no writes.
    const due = "SELECT seq FROM ops_loss_requests WHERE ended_at IS NOT NULL" +
      " AND unixepoch(ended_at,'unixepoch','+1 year')<=? ORDER BY unixepoch(ended_at,'unixepoch','+1 year'),seq LIMIT 16";
    if (await db.prepare("SELECT EXISTS(" + due + ") AS due").bind(now).first<number>("due")) {
      await db.batch([
        ...reserveBulk(db, day, CRON_CEILING, "8*(SELECT count(*) FROM (" + due + "))", now),
        db.prepare("DELETE FROM ops_loss_requests WHERE seq IN (" + due + ")").bind(now),
      ]);
    }
    const expiredDigests = "SELECT feedback_id FROM feedback_context WHERE removed_image_hash IS NOT NULL" +
      " AND discarded_at<=? ORDER BY discarded_at LIMIT " + PAGE;
    const cutoff = now - 30 * SECONDS_PER_DAY;
    if (await db.prepare("SELECT EXISTS(" + expiredDigests + ") AS due").bind(cutoff).first<number>("due")) {
      await db.batch([
        ...reserveBulk(db, day, CRON_CEILING, "8*(SELECT count(*) FROM (" + expiredDigests + "))", cutoff),
        db.prepare("UPDATE feedback_context SET removed_image_hash=NULL,discarded_at=NULL WHERE feedback_id IN (" + expiredDigests + ")").bind(cutoff),
      ]);
    }
    for (const table of ["account_challenges","account_flows","account_sessions","sso_codes","sso_transactions"]) {
      const key=table==="sso_transactions"?"state":"digest";
      const due = "SELECT "+key+" FROM "+table+" WHERE expires<=? ORDER BY expires LIMIT 16";
      if (await db.prepare("SELECT EXISTS("+due+") AS due").bind(now).first<number>("due")) {
        await db.batch([...reserveBulk(db,day,CRON_CEILING,"16*(SELECT count(*) FROM ("+due+"))",now),
          db.prepare("DELETE FROM "+table+" WHERE "+key+" IN ("+due+")").bind(now)]);
      }
    }
    return removed;
  } catch (e) {
    if (refusal(e) instanceof DailyCapacity) return removed;
    throw e;
  }
}
