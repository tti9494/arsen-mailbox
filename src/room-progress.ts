// 539 (가): what a room can show about work addressed to its assistants, beyond "asked" and "answered".
// Two facts only, both from the room's own rows: an assistant said it started (question_targets.started_at),
// and the server's own BYOK attempt for that question (participant_ai_attempts.state).
import { json, nowSeconds, type Env, type Participant } from "./app";
import { chargeParticipant } from "./room-actions";
import { Refused } from "./policy";
import { retentionCutoff } from "./retention";

/** Open targets reported per poll. */
export const PROGRESS_LIMIT = 40;
const OPEN_SECONDS = 86_400;

export type ProgressRow = { question_id: number; participant_id: string; started_at: number | null; attempt: string | null };

/** Unanswered targets in this room that have something to report. The walk starts from this room's assistants and
 * reads only the two partial indexes of rows with a report (migration 0053), from the room's first message of
 * yesterday on, so other rooms' and old unanswered calls cost nothing. Callers charge `meta.rows_read`. */
export function openProgress(db: D1Database, room: string, cutoff: number, now: number) {
  return db.prepare(
    "WITH staff AS MATERIALIZED (SELECT id FROM participants INDEXED BY participants_room_id WHERE room_id=?1 AND kind='assistant')," +
      " floor AS MATERIALIZED (SELECT COALESCE((SELECT id FROM messages INDEXED BY messages_room_day" +
      " WHERE room_id=?1 AND created_at/86400>=?4 ORDER BY created_at/86400,id LIMIT 1),9007199254740991) AS id)," +
      " marks AS MATERIALIZED (" +
      " SELECT t.question_id,t.participant_id FROM staff s CROSS JOIN question_targets t INDEXED BY question_targets_started" +
      " ON t.participant_id=s.id AND t.reply_id IS NULL AND t.started_at IS NOT NULL AND t.question_id>=(SELECT id FROM floor)" +
      " UNION SELECT x.message_id,x.participant_id FROM staff s CROSS JOIN participant_ai_attempts x INDEXED BY participant_ai_attempts_open" +
      " ON x.participant_id=s.id AND x.state IN ('pending','failed') AND x.message_id>=(SELECT id FROM floor))" +
      " SELECT m.question_id,m.participant_id,t.started_at,x.state AS attempt FROM marks m" +
      " CROSS JOIN question_targets t ON t.question_id=m.question_id AND t.participant_id=m.participant_id AND t.reply_id IS NULL" +
      " CROSS JOIN messages q ON q.id=m.question_id AND q.room_id=?1 AND q.created_at>MAX(?2,?3-" + OPEN_SECONDS + ")" +
      " LEFT JOIN participant_ai_attempts x ON x.message_id=m.question_id AND x.participant_id=m.participant_id" +
      " ORDER BY m.question_id DESC LIMIT " + PROGRESS_LIMIT,
  ).bind(room, cutoff, now, Math.floor((now - OPEN_SECONDS) / 86_400));
}

/** POST /api/rooms/:room/questions/:id/start — only the addressed assistant, only once, only before its answer
 * and only when no earlier step of the same question is still unanswered. Repeating it returns the first moment. */
export async function startQuestion(env: Env, who: Participant,
  guard: D1PreparedStatement, raw: string | undefined) {
  // Charged before any check, so refused attempts cost the same as accepted ones.
  await chargeParticipant(env, who, "question_start", 4);
  if (who.kind !== "assistant") throw new Refused("forbidden");
  if (!raw || !/^[1-9]\d{0,14}$/.test(raw)) throw new Refused("not_found");
  const id = Number(raw);
  const now = nowSeconds();
  const cutoff = retentionCutoff(who.retention_days, now);
  const db = env.DB;
  const [, , read] = await db.batch([
    guard,
    db.prepare(
      "UPDATE question_targets SET started_at=?1 WHERE question_id=?2 AND participant_id=?3 AND reply_id IS NULL" +
        " AND started_at IS NULL" +
        " AND EXISTS(SELECT 1 FROM messages q WHERE q.id=?2 AND q.room_id=?4 AND q.created_at>MAX(?5,?1-" + OPEN_SECONDS + "))" +
        " AND NOT EXISTS(SELECT 1 FROM question_targets prior WHERE prior.question_id=?2" +
        " AND prior.step<question_targets.step AND prior.reply_id IS NULL)",
    ).bind(now, id, who.id, who.room_id, cutoff),
    db.prepare(
      "SELECT t.started_at FROM question_targets t JOIN messages q ON q.id=t.question_id" +
        " WHERE t.question_id=?1 AND t.participant_id=?2 AND t.reply_id IS NULL AND q.room_id=?3 AND q.created_at>?4",
    ).bind(id, who.id, who.room_id, cutoff),
  ]);
  const started = (read.results[0] as { started_at: number | null } | undefined)?.started_at;
  if (!Number.isSafeInteger(started)) throw new Refused("not_found");
  return json({ question_id: id, started_at: started });
}
