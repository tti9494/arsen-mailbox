// 539 (나): approval cards. The server decides who may approve, keeps every step forward-only (see migration 0054)
// and runs nothing before approval. Only the synthetic kind has an executor, and it has no effect beyond its own row:
// saving, sending, publishing, paying, deleting and sharing are not connected yet and fail as "no_executor".
import { allow, json, nowSeconds, sha256hex, type Participant } from "./app";
import type { Env } from "./app";
import { spaceDailyWriteLimit, STOP_MUTATIONS } from "./budget";
import { CONTROL, Refused, SENSITIVE } from "./policy";
import { retentionCutoff } from "./retention";
import { spaceLimit, spaceRateError } from "./traffic";

export const ACTION_KINDS = ["read", "save", "send", "publish", "pay", "delete", "share", "synthetic"] as const;
type Kind = typeof ACTION_KINDS[number];
// A room keeps at most ROOM_KEEP cards (the oldest ended ones make room); at most OPEN_CAP are open, OPEN_PER_ASKER
// of them from one assistant. Cards whose time ran out are expired before counting, so they never hold a place.
const ROOM_KEEP = 200, OPEN_CAP = 20, OPEN_PER_ASKER = 10, LIFETIME = 86_400, RECENT = 20;
const OPEN = "('pending','approved','executing')";

/** The approver of a room: the named participant, else the room's owner seat. Never an assistant. */
const APPROVER = "(SELECT COALESCE(r.approver_participant_id,(SELECT o.id FROM participants o WHERE o.room_id=r.id AND o.is_owner=1))" +
  " FROM rooms r WHERE r.id=?)";
const COLUMNS = "a.id,a.requester_id,a.question_id,a.kind,a.summary,a.target_hash,a.state,a.revision,a.created_at,a.expires_at," +
  "a.decided_by,a.decided_at,a.result_ref,a.failure_code,a.updated_at";

export type ActionRow = { id: number; requester_id: string; question_id: number | null; kind: Kind; summary: string;
  target_hash: string; state: string; revision: number; created_at: number; expires_at: number; decided_by: string | null;
  decided_at: number | null; result_ref: number | null; failure_code: string | null; updated_at: number };

/** One room's open cards (at most OPEN_CAP) and its RECENT newest cards that ended within a day, with who approves.
 * Both walks are index-bounded, so the read never grows with the room's history. Waiting cards come first, oldest
 * first, so a new card never takes the place of the one an approver is about to answer. */
export function roomActions(db: D1Database, room: string, now: number) {
  return db.prepare(
    "WITH approver AS MATERIALIZED (SELECT " + APPROVER.replace("?", "?1") + " AS id)," +
      " open AS MATERIALIZED (SELECT id FROM room_actions INDEXED BY room_actions_open WHERE room_id=?1 AND state IN " + OPEN +
      " LIMIT " + (OPEN_CAP * 2) + ")," +
      " recent AS MATERIALIZED (SELECT id FROM room_actions INDEXED BY room_actions_room WHERE room_id=?1 ORDER BY id DESC LIMIT " + RECENT + ")" +
      " SELECT " + COLUMNS + ",(SELECT id FROM approver) AS approver_id," +
      " CASE WHEN a.state IN ('pending','approved') AND a.expires_at<=?2 THEN 'expired' ELSE a.state END AS shown_state" +
      " FROM (SELECT id FROM open UNION SELECT id FROM recent) k CROSS JOIN room_actions a ON a.id=k.id" +
      " WHERE a.state IN " + OPEN + " OR a.updated_at>?2-" + LIFETIME +
      " ORDER BY a.state='pending' AND a.expires_at>?2 DESC,CASE WHEN a.state='pending' THEN a.id END,a.id DESC",
  ).bind(room, now);
}

export function publicActions(rows: (ActionRow & { approver_id: string | null; shown_state: string })[]) {
  return rows.map(({ shown_state, ...a }) => ({ ...a, state: shown_state }));
}

const body = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const fingerprint = (room: string, requester: string, kind: string, summary: string, question: number | null) =>
  sha256hex(JSON.stringify(["mailbox:room-action:v1", room, requester, kind, summary, question]));

/** Per-participant minute limit, then the points go to the space's day budget (which also counts toward the
 * service-wide estimate), as every other participant action does. Charged before any check. */
export async function chargeParticipant(env: Env, who: Participant, bucket: string, cost: number) {
  if (!await allow(env, bucket, who.id, 0)) throw new Refused("rate_limited", 60);
  if (!who.space_id) throw new Refused("forbidden");
  const now = nowSeconds(), db = env.DB;
  const scope = spaceLimit(db, who.space_id, now, false, cost, STOP_MUTATIONS, spaceDailyWriteLimit(env.SPACE_DAILY_WRITE_LIMIT));
  await db.batch([...scope.guards, ...scope.updates]).catch(e => spaceRateError(db, who.space_id!, now, e));
}
const limited = (env: Env, who: Participant, cost = 6) => chargeParticipant(env, who, "room_action", cost);

/** The same rules as a message: NFC, no control or bidi-override characters, no secret-looking text, 1..200. */
export function cleanSummary(value: unknown) {
  if (typeof value !== "string" || CONTROL.test(value)) throw new Refused("invalid");
  const text = value.normalize("NFC").replace(/\s+/g, " ").trim();
  if (!text || [...text].length > 200) throw new Refused("invalid");
  if (SENSITIVE.test(text)) throw new Refused("text_sensitive");
  return text;
}

/** Cards whose time ran out stop holding an open place. Bounded by the open-card index. */
function expireDue(db: D1Database, room: string, now: number) {
  return db.prepare("UPDATE room_actions SET state='expired',revision=revision+1,updated_at=?2,updated_by='system'" +
    " WHERE id IN (SELECT id FROM room_actions INDEXED BY room_actions_open WHERE room_id=?1 AND state IN " + OPEN +
    " LIMIT " + (OPEN_CAP * 2) + ") AND state IN ('pending','approved') AND expires_at<=?2").bind(room, now);
}

/** POST /api/rooms/:room/actions — an assistant asks. A read is answered at once and stored nowhere; anything else waits.
 * Charged before any check, so a refused request costs what an accepted one does. */
export async function requestAction(env: Env, who: Participant, guard: D1PreparedStatement, raw: unknown) {
  await limited(env, who);
  if (who.kind !== "assistant") throw new Refused("forbidden");
  const input = body(raw);
  if (Object.keys(input).some(k => !["kind", "summary", "question_id"].includes(k))) throw new Refused("invalid");
  const kind = input.kind as Kind;
  if (!ACTION_KINDS.includes(kind)) throw new Refused("invalid");
  const summary = cleanSummary(input.summary);
  const question = input.question_id === undefined || input.question_id === null ? null : input.question_id;
  if (question !== null && !(Number.isSafeInteger(question) && (question as number) > 0)) throw new Refused("invalid");
  const now = nowSeconds(), db = env.DB;
  const hash = await fingerprint(who.room_id, who.id, kind, summary, question as number | null);
  const cutoff = retentionCutoff(who.retention_days, now);
  const asked = "(?3 IS NULL OR EXISTS(SELECT 1 FROM messages q WHERE q.id=?3 AND q.room_id=?1 AND q.created_at>?8))";
  if (kind === "read") {
    // A read never waits and leaves no row: nothing accumulates per room, so nothing can grow without bound.
    const [, found] = await db.batch([guard, db.prepare("SELECT 1 AS ok WHERE " + asked)
      .bind(who.room_id, who.id, question, kind, summary, hash, now, cutoff)]);
    if (!found.results.length) throw new Refused("not_found");
    return json({ action: { id: null, kind, summary, question_id: question, target_hash: hash, state: "succeeded", created_at: now } });
  }
  const results = await db.batch([
    guard,
    expireDue(db, who.room_id, now),
    // The oldest ended cards make room; open cards are never removed. Their audit rows stay.
    db.prepare("DELETE FROM room_actions WHERE id IN (SELECT id FROM room_actions INDEXED BY room_actions_room WHERE room_id=?1" +
      " ORDER BY id DESC LIMIT -1 OFFSET " + (ROOM_KEEP - 1) + ") AND state NOT IN " + OPEN).bind(who.room_id),
    db.prepare(
      "INSERT INTO room_actions(room_id,requester_id,question_id,kind,summary,target_hash,state,created_at,expires_at,updated_at,updated_by)" +
        " SELECT ?1,?2,?3,?4,?5,?6,'pending',?7,?7+" + LIFETIME + ",?7,?2 WHERE " + asked +
        " AND (SELECT count(*) FROM room_actions INDEXED BY room_actions_open WHERE room_id=?1 AND state IN " + OPEN + ")<" + OPEN_CAP +
        " AND (SELECT count(*) FROM room_actions INDEXED BY room_actions_open WHERE room_id=?1 AND requester_id=?2 AND state IN " + OPEN + ")<" + OPEN_PER_ASKER +
        " RETURNING " + COLUMNS.replaceAll("a.", ""),
    ).bind(who.room_id, who.id, question, kind, summary, hash, now, cutoff),
  ]);
  const row = results.at(-1)!.results[0] as ActionRow | undefined;
  if (!row) {
    if (question !== null && !await db.prepare("SELECT 1 FROM messages WHERE id=? AND room_id=? AND created_at>?")
      .bind(question, who.room_id, cutoff).first()) throw new Refused("not_found");
    throw new Refused("action_limit");
  }
  return json({ action: row });
}

/** GET /api/rooms/:room/actions — an assistant sees its own; people see the room's (also sent with each poll). */
export async function listActions(env: Env, who: Participant, guards: D1PreparedStatement[]) {
  const now = nowSeconds(), db = env.DB;
  const read = (await db.batch([...guards, roomActions(db, who.room_id, now)])).at(-1)!;
  const rows = publicActions(read.results as Parameters<typeof publicActions>[0]);
  return json({ actions: who.kind === "assistant" ? rows.filter(r => r.requester_id === who.id) : rows });
}

/** POST /api/rooms/:room/actions/:id/decide {decision, revision, target_hash} — only the room's approver. */
export async function decideAction(env: Env, who: Participant, guards: D1PreparedStatement[], rawId: string | undefined, raw: unknown) {
  await limited(env, who, 4);
  const id = actionId(rawId), input = body(raw);
  const decision = input.decision;
  if (Object.keys(input).some(k => !["decision", "revision", "target_hash"].includes(k)) ||
      (decision !== "approve" && decision !== "deny") || !Number.isSafeInteger(input.revision) ||
      typeof input.target_hash !== "string" || !/^[a-f0-9]{64}$/.test(input.target_hash)) throw new Refused("invalid");
  if (who.kind !== "human") throw new Refused("forbidden");
  const now = nowSeconds(), db = env.DB;
  const next = decision === "approve" ? "approved" : "denied";
  const results = await db.batch([
    ...guards,
    db.prepare(
      "UPDATE room_actions SET state=?1,revision=revision+1,decided_by=?2,decided_at=?3,updated_at=?3,updated_by=?2" +
        " WHERE id=?4 AND room_id=?5 AND state='pending' AND revision=?6 AND target_hash=?7 AND expires_at>?3" +
        " AND ?2=" + APPROVER.replace("?", "?5") + " RETURNING " + COLUMNS.replaceAll("a.", ""),
    ).bind(next, who.id, now, id, who.room_id, input.revision as number, input.target_hash),
  ]);
  const row = results.at(-1)!.results[0] as ActionRow | undefined;
  if (row) return json({ action: row });
  // Nothing changed: say why without revealing another room's rows.
  const current = await db.prepare("SELECT " + COLUMNS + "," + APPROVER.replace("?", "?2") + " AS approver_id FROM room_actions a" +
    " WHERE a.id=?1 AND a.room_id=?2").bind(id, who.room_id).first<ActionRow & { approver_id: string | null }>();
  if (!current) throw new Refused("not_found");
  if (current.approver_id !== who.id) throw new Refused("forbidden");
  // The same answer repeated (a double click, a retry after a lost response) returns what was recorded.
  if (current.state === next && current.decided_by === who.id) return json({ action: current, repeated: true });
  if (current.state === "pending" && current.expires_at <= now) {
    await expire(db, current, now);
    throw new Refused("action_expired");
  }
  if (current.state !== "pending") throw new Refused("action_decided");
  throw new Refused("policy_changed");
}

// Time ran out: recorded as the system's step, not as whoever happened to look.
async function expire(db: D1Database, row: ActionRow, now: number) {
  await db.prepare("UPDATE room_actions SET state='expired',revision=revision+1,updated_at=?1,updated_by='system'" +
    " WHERE id=?2 AND state IN ('pending','approved') AND expires_at<=?1").bind(now, row.id).run();
}

/** POST /api/rooms/:room/actions/:id/run {execution_id} — the requesting assistant, once, only after approval. */
export async function runAction(env: Env, who: Participant, guard: D1PreparedStatement, rawId: string | undefined, raw: unknown) {
  await limited(env, who, 4);
  if (who.kind !== "assistant") throw new Refused("forbidden");
  const id = actionId(rawId), input = body(raw);
  if (Object.keys(input).some(k => k !== "execution_id") || typeof input.execution_id !== "string" ||
      !/^[\w-]{8,64}$/.test(input.execution_id)) throw new Refused("invalid");
  const now = nowSeconds(), db = env.DB, execution = input.execution_id;
  // Claim and finish in one transaction: approved → executing → succeeded (synthetic) or failed (not connected).
  // An execution id already used by another card violates UNIQUE and changes nothing.
  const results = await db.batch([
    guard,
    db.prepare("UPDATE room_actions SET state='executing',revision=revision+1,execution_id=?1,updated_at=?2,updated_by=?3" +
      " WHERE id=?4 AND room_id=?5 AND requester_id=?3 AND state='approved' AND expires_at>?2").bind(execution, now, who.id, id, who.room_id),
    db.prepare("UPDATE room_actions SET state=CASE WHEN kind='synthetic' THEN 'succeeded' ELSE 'failed' END,revision=revision+1," +
      "failure_code=CASE WHEN kind='synthetic' THEN NULL ELSE 'no_executor' END,updated_at=?2,updated_by=?3" +
      " WHERE id=?4 AND room_id=?5 AND requester_id=?3 AND state='executing' AND execution_id=?1 RETURNING " + COLUMNS.replaceAll("a.", ""))
      .bind(execution, now, who.id, id, who.room_id),
  ]).catch(e => { if (/UNIQUE constraint failed: room_actions\.execution_id/.test(String(e))) return null; throw e; });
  const row = results?.at(-1)!.results[0] as ActionRow | undefined;
  if (row) return json({ action: row });
  const current = await db.prepare("SELECT " + COLUMNS + ",a.execution_id FROM room_actions a WHERE a.id=?1 AND a.room_id=?2 AND a.requester_id=?3")
    .bind(id, who.room_id, who.id).first<ActionRow & { execution_id: string | null }>();
  if (!current) throw new Refused("not_found");
  // The same claim repeated returns its one result; any other claim of a used card is refused.
  if (current.execution_id === execution) {
    const { execution_id: _e, ...shown } = current;
    return json({ action: shown, repeated: true });
  }
  if ((current.state === "approved" || current.state === "pending") && current.expires_at <= now) {
    await expire(db, current, now);
    throw new Refused("action_expired");
  }
  if (current.state === "pending" || current.state === "denied" || current.state === "expired") throw new Refused("action_not_approved");
  throw new Refused("action_decided");
}

/** PATCH /api/rooms/:room/approver {approver_participant_id} — the space owner names a human of this room, or null. */
export async function setApprover(env: Env, space: { id: string; guard: D1PreparedStatement; allocation: number }, room: string, raw: unknown) {
  const input = body(raw), next = input.approver_participant_id;
  const db = env.DB, now = nowSeconds(), spaceId = space.id;
  // An owner write like any other: the space's per-minute limit, 64 points and the read-only stage.
  const scope = spaceLimit(db, spaceId, now, true, 64, STOP_MUTATIONS, space.allocation);
  await db.batch([...scope.guards, ...scope.updates]).catch(e => spaceRateError(db, spaceId, now, e));
  if (Object.keys(input).length !== 1 || !(next === null || (typeof next === "string" && /^[\w-]{6,64}$/.test(next))))
    throw new Refused("invalid");
  const results = await db.batch([
    space.guard,
    db.prepare("UPDATE rooms SET approver_participant_id=?1 WHERE id=?2 AND owner_id=?3 AND (?1 IS NULL OR EXISTS(" +
      "SELECT 1 FROM participants p WHERE p.id=?1 AND p.room_id=?2 AND p.kind='human' AND p.is_owner=0 AND p.revoked=0))" +
      " RETURNING approver_participant_id").bind(next, room, spaceId),
  ]);
  if (!results.at(-1)!.results.length) throw new Refused("not_found");
  return json({ room_id: room, approver_participant_id: next });
}

/** Export: per action only id, kind, state, hash and times — never the summary. */
export const AUDIT_EXPORT_PAGE = 500;
/** One page of a room's card trail after audit row `after`, in the order it was written. Rows without a card
 * (action_id 0, left by an earlier draft that recorded reads) are not exported. One extra row says whether more follow. */
export function actionAudit(db: D1Database, room: string, after = 0) {
  return db.prepare("SELECT id,action_id,revision,event,state,target_hash,created_at FROM room_action_audit INDEXED BY room_action_audit_room" +
    " WHERE room_id=?1 AND action_id>0 AND id>?2 ORDER BY id LIMIT " + (AUDIT_EXPORT_PAGE + 1)).bind(room, after);
}

function actionId(raw: string | undefined) {
  if (!raw || !/^[1-9]\d{0,14}$/.test(raw)) throw new Refused("not_found");
  return Number(raw);
}

