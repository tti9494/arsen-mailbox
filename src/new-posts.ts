import { memberVisibility } from "./conversation-control";
import { LIMITS } from "./policy";
import { retentionCutoff } from "./retention";

// Fewer passed-over posts than this are cheaper to look at again than to write down.
const REMEMBER = 10;

/** answers only "is anything waiting?" for a helper program, so an assistant app need not start its AI.
 * Never moves last_read_id / first_read_at / last_read_at and never reports a count, a sender or a word of text.
 * How far it looked is kept apart from the reading position, in rate_hits, which the hourly sweep already empties.
 * The two revisions in the name drop that mark whenever a passed-over post could become visible: a changed room rule,
 * a changed retention period or an erased post. */
export async function hasNewPosts(db: D1Database, who: {
  id: string; room_id: string; kind: string; space_id: string | null; last_read_id: number; conversation_rev: number;
  scan_next_id: number; scan_next_rev: number; retention_rev: number; retention_days: number | null;
}, now: number): Promise<boolean> {
  const day = now - now % 86400, payer = who.space_id ?? who.id;
  const mark = [who.id, who.space_id ?? "", who.conversation_rev, who.retention_rev].join(":");
  const kept = "COALESCE((SELECT count FROM rate_hits WHERE bucket=? AND subject=? AND window_start=?),0)";
  const { seen, spent } = (await db.prepare("SELECT " + kept + " AS seen," + kept + " AS spent")
    .bind("new_seen", mark, day, "new_scan", payer, day).first<{ seen: number; spent: number }>())!;
  let start = Math.max(who.last_read_id, seen, who.scan_next_rev === who.retention_rev ? who.scan_next_id : 0);
  const visible = who.space_id && who.kind === "assistant" ? memberVisibility("m.id", "?1", "?2") : "1";
  let found: number | null = null, passed = 0, more = true;
  // A long backlog with nothing to show is looked at once more, further. Past that it answers "yes"; the next check goes on from there.
  for (const size of spent < LIMITS.new_scan[0] ? [100, 900] : [REMEMBER]) {
    const ids = (await db.prepare("SELECT id FROM messages WHERE room_id=? AND id>? ORDER BY id LIMIT " + size)
      .bind(who.room_id, start).all<{ id: number }>()).results.map((row) => row.id);
    if (ids.length) found = await db.prepare("SELECT m.id FROM messages m WHERE m.room_id=?2 AND m.id>?3 AND m.id<=?4" +
      " AND m.participant_id<>?1 AND COALESCE(m.relayed_for,'')<>?1 AND m.created_at>?5 AND " + visible + " ORDER BY m.id LIMIT 1")
      .bind(who.id, who.room_id, start, ids.at(-1)!, retentionCutoff(who.retention_days, now)).first<number>("id");
    const hidden = found === null ? ids : ids.filter((id) => id < found!);
    passed += hidden.length;
    start = hidden.at(-1) ?? start;
    more = ids.length === size;
    if (found !== null || !more) break;
  }
  if (passed >= REMEMBER) {
    const save = "INSERT INTO rate_hits(bucket,subject,window_start,count) VALUES(?,?,?,?)" +
      " ON CONFLICT(bucket,subject,window_start) DO UPDATE SET count=";
    await db.batch([
      // Two programs on one key can finish out of order; the mark only moves forward.
      db.prepare(save + "MAX(count,excluded.count)").bind("new_seen", mark, day, start),
      db.prepare(save + "count+excluded.count").bind("new_scan", payer, day, passed),
    ]);
  }
  return found !== null || more;
}
