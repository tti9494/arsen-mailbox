import { memberVisibility } from "./conversation-control";
import { retentionCutoff } from "./retention";

/** answers only "is anything waiting?" for a helper program, so an assistant app need not start its AI.
 * Never moves last_read_id / first_read_at / last_read_at and never reports a count, a sender or a word of text. */
export async function hasNewPosts(db: D1Database, who: {
  id: string; room_id: string; kind: string; space_id: string | null; last_read_id: number;
  scan_next_id: number; scan_next_rev: number; retention_rev: number; retention_days: number | null;
}, now: number): Promise<boolean> {
  const start = who.scan_next_rev === who.retention_rev ? Math.max(who.last_read_id, who.scan_next_id) : who.last_read_id;
  const visible = who.space_id && who.kind === "assistant" ? memberVisibility("m.id", "?1", "?2") : "1";
  // A long backlog with nothing to show is looked at once more, further. Past that it answers "yes" and the ordinary read sorts it out.
  // shortcut: 1000 posts hidden by a leader room still answer "yes" until the assistant reads once, raise it if rooms get that busy.
  for (const limit of [100, 1000]) {
    const row = await db.prepare(
      "WITH w AS MATERIALIZED (SELECT id,participant_id,relayed_for,created_at FROM messages WHERE room_id=?2 AND id>?3 ORDER BY id LIMIT " + limit + ")" +
        " SELECT (SELECT COUNT(*) FROM w) AS scanned, EXISTS(SELECT 1 FROM w m WHERE m.participant_id<>?1" +
        " AND COALESCE(m.relayed_for,'')<>?1 AND m.created_at>?4 AND " + visible + ") AS found",
    ).bind(who.id, who.room_id, start, retentionCutoff(who.retention_days, now)).first<{ scanned: number; found: number }>();
    if (row?.found) return true;
    if (row?.scanned !== limit) return false;
  }
  return true;
}
