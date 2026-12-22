import { MAX_ROOM_PARTICIPANTS } from "./brand";
import { dayStart, reserveBulk, STOP_MUTATIONS } from "./budget";
import { Refused } from "./policy";
import { advanceParticipantRead, participantReadGuard, spaceLimit, spaceRateError } from "./traffic";
import { requireSql } from "./transaction";

const PAGE = 8;
const ids = "SELECT value FROM json_each(?1)";

// For a very popular parent, the sweep clears remaining orphan IDs later. Readers suppress them immediately.
export const LIVE_REPLY_SQL = "CASE WHEN EXISTS(SELECT 1 FROM messages parent WHERE parent.id=m.reply_to" +
  " AND parent.room_id=m.room_id) THEN m.reply_to END AS reply_to";

export async function eraseMessages(db: D1Database, room: string, actor: string | null, target: number, clear: boolean,
  guards: D1PreparedStatement[], space: string | null, allocation: number) {
  const predicate = clear ? "id<=?" : "id=?";
  const filter = "room_id=? AND " + predicate + (actor === null ? "" : " AND participant_id=?");
  const args = [room, target, ...(actor === null ? [] : [actor])];
  // Even a page of all-participant questions must fit the smallest configured daily allocation.
  const limit = Math.min(PAGE, Math.max(1, Math.floor((allocation - 128) / (24 + 12 * MAX_ROOM_PARTICIPANTS))));
  const selected = await db.batch<{ id: number }>([...guards, db.prepare("SELECT id FROM messages WHERE " +
    filter + " ORDER BY id LIMIT ?").bind(...args, limit)]);
  const targets = selected.at(-1)!.results;
  if (!clear && !targets.length) throw new Refused("not_found");
  if (!targets.length) return { deleted: 0, more: false, charged: false };
  const list = JSON.stringify(targets.map(row => row.id));
  const cost = "128+24*json_array_length(?)" +
    "+12*(SELECT count(*) FROM json_each(?) x CROSS JOIN question_targets t ON t.question_id=x.value)" +
    // 539: clearing also closes and blanks the room's approval cards up to that point (at most 200 per room).
    (clear ? "+8*(SELECT count(*) FROM room_actions INDEXED BY room_actions_room WHERE room_id=?)" : "");
  const costArgs = clear ? [list, list, room] : [list, list];
  const now = Math.floor(Date.now()/1000);
  const scope = space ? spaceLimit(db, space, now, actor === null, [cost, ...costArgs], STOP_MUTATIONS, allocation) : null;
  const reserve = scope ? [...scope.guards, ...scope.updates] : reserveBulk(db, dayStart(), STOP_MUTATIONS, cost, ...costArgs);
  const result = await db.batch<{ more: number }>([
    ...guards, ...(actor ? [participantReadGuard(db, actor, now)] : []), ...reserve,
    ...(actor ? [advanceParticipantRead(db, actor, now)] : []),
    ...(clear ? [] : [requireSql(db, "not_found", "EXISTS(SELECT 1 FROM messages WHERE " + filter + ")", ...args)]),
    db.prepare("INSERT INTO explicit_room_deletion(room_id) VALUES(?)").bind(room),
    db.prepare("UPDATE messages SET reply_to=NULL WHERE id IN (SELECT id FROM messages INDEXED BY messages_reply" +
      " WHERE reply_to IN (" + ids + ") AND room_id=?2 LIMIT 32)").bind(list, room),
    // Clearing the conversation takes with it the summaries of every card made up to this request, including cards
    // made after its last message; open ones can no longer be answered. Audit rows (hashes and states only) stay.
    ...(clear ? [
      db.prepare("UPDATE room_actions SET state='expired',revision=revision+1,updated_at=?2,updated_by='system'" +
        " WHERE room_id=?1 AND state IN ('pending','approved') AND created_at<=?2").bind(room, now),
      db.prepare("UPDATE room_actions SET summary='(대화 비우기로 지웠습니다)',summary_kept=0" +
        " WHERE room_id=?1 AND summary_kept=1 AND created_at<=?2").bind(room, now),
    ] : []),
    db.prepare("DELETE FROM messages WHERE id IN (" + ids + ") AND room_id=?2" +
      (actor === null ? "" : " AND participant_id=?3") + " RETURNING id").bind(list, room, ...(actor === null ? [] : [actor])),
    db.prepare("DELETE FROM explicit_room_deletion WHERE room_id=?").bind(room),
    // The existing policy revision fences in-flight reads, history pages and multi-page exports.
    space ? db.prepare("UPDATE spaces SET retention_rev=retention_rev+1 WHERE id=?").bind(space) :
      db.prepare("UPDATE rooms SET image_revision=image_revision+1 WHERE id=?").bind(room),
    db.prepare("SELECT EXISTS(SELECT 1 FROM messages WHERE room_id=? AND id<=?) AS more").bind(room, clear ? target : 0),
  ]).catch(e => space ? spaceRateError(db, space, now, e) : Promise.reject(e));
  return { charged: true, deleted: result.at(-4)!.results.length, more: Boolean(result.at(-1)!.results[0].more) };
}
