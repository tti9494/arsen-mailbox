import { openBody, type BodyKeys } from "./body-crypto";
import { STOP_MUTATIONS, spaceDailyWriteLimit } from "./budget";
import { Refused } from "./policy";
import { retentionCutoff, retentionGuard } from "./retention";
import { advanceParticipantRead, participantReadGuard, spaceLimit, spaceRateError } from "./traffic";
import { requireSql } from "./transaction";

const MAX_ACTORS = 64;
const MAX_TRACKED = 30;
// These flags are persisted and must keep their values as the palette changes.
export const REACTION_FLAGS: Readonly<Record<string, number>> = {
  useful: 1, read: 2, appreciate: 4, love: 8, laugh: 16, celebrate: 32, look: 64, idea: 128, question: 256,
};

export function reactionIds(raw: string) {
  if (raw === "") return [];
  const parts = raw.split(",");
  if (parts.length > MAX_TRACKED || parts.some((id) => !/^[1-9]\d{0,14}$/.test(id))) throw new Refused("invalid");
  return [...new Set(parts.map(Number))];
}

function aggregates(actors: string, actor: string) {
  const values: Record<string, number> = JSON.parse(actors);
  const flags = Object.values(values);
  return Object.entries(REACTION_FLAGS).flatMap(([key, flag]) => {
    const count = flags.filter((bits) => bits & flag).length;
    return count ? [{ key, count, mine: ((values[actor] || 0) & flag) !== 0 }] : [];
  });
}

type Actor = {
  id: string;
  room_id: string;
  space_id: string | null;
  retention_days: number | null;
  retention_rev: number;
  kind: string;
};
type Pin = { id: number; body: string; body_hash: string; body_seal: string; created_at: number; sender: string };

export const reactionPage = (db: D1Database, room: string, cutoff: number, ids: number[]) => db.prepare(
  "SELECT m.id,r.actors FROM json_each(?) x CROSS JOIN messages m ON m.id=x.value" +
  " JOIN message_reactions r ON r.message_id=m.id WHERE m.room_id=? AND m.created_at>?",
).bind(JSON.stringify(ids), room, cutoff);

export const pinnedMessage = (db: D1Database, room: string, cutoff: number) => db.prepare(
  "SELECT m.id,m.body,m.body_hash,m.body_seal,m.created_at,COALESCE(a.name,p.name) AS sender" +
  " FROM room_pinned_message pin JOIN messages m ON m.id=pin.message_id AND m.room_id=pin.room_id" +
  " JOIN participants p ON p.id=m.participant_id LEFT JOIN participants a ON a.id=m.relayed_for" +
  " WHERE pin.room_id=? AND m.created_at>?",
).bind(room, cutoff);

export async function chatActionMetadata(env: BodyKeys, who: Actor, ids: number[], reactionRows: unknown[], pinRows: unknown[]) {
  const pin = (pinRows as Pin[])[0];
  return {
    checked_ids: ids,
    reactions: (reactionRows as {id: number; actors: string}[]).map(({ id, actors }) => ({ id, items: aggregates(actors, who.id) })),
    pin: pin ? {
      id: pin.id, sender: pin.sender, created_at: pin.created_at,
      text: Array.from(await openBody(env, who.room_id, pin.body_hash, pin.body_seal, pin.body)).slice(0, 500).join(""),
    } : null,
  };
}

function requireLiveMessage(db: D1Database, room: string, id: number, cutoff: number) {
  return requireSql(db, "not_found", "EXISTS(SELECT 1 FROM messages WHERE id=? AND room_id=? AND created_at>?)",
    id, room, cutoff);
}

export async function mutateChatAction(
  db: D1Database, who: Actor, owner: boolean, guards: D1PreparedStatement[],
  action: { kind: "reaction"; id: number } | { kind: "pin" }, body: Record<string, unknown>,
  now: number, writeLimit: string | undefined,
) {
  if (!who.space_id || who.kind !== "human" || action.kind === "pin" && !owner) throw new Refused("forbidden");
  const cutoff = retentionCutoff(who.retention_days, now);
  const scope = spaceLimit(db, who.space_id, now, owner, 24, STOP_MUTATIONS, spaceDailyWriteLimit(writeLimit));
  const common = [...guards, retentionGuard(db, who.space_id, who.retention_days, who.retention_rev),
    ...scope.guards, ...scope.updates,
    ...(owner ? [] : [participantReadGuard(db, who.id, now), advanceParticipantRead(db, who.id, now)])];
  if (action.kind === "pin") {
    const id = body.message_id;
    if (Object.keys(body).length !== 1 || id !== null && (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1))
      throw new Refused("invalid");
    await db.batch([...common, ...(id === null ? [
      db.prepare("DELETE FROM room_pinned_message WHERE room_id=?").bind(who.room_id),
    ] : [
      requireLiveMessage(db, who.room_id, id, cutoff),
      db.prepare("INSERT INTO room_pinned_message(room_id,message_id) VALUES(?,?)" +
        " ON CONFLICT(room_id) DO UPDATE SET message_id=excluded.message_id").bind(who.room_id, id),
    ])]).catch(e => spaceRateError(db, who.space_id!, now, e));
    return { message_id: id };
  }

  if (Object.keys(body).length !== 2 || typeof body.reaction !== "string" ||
      !Object.hasOwn(REACTION_FLAGS, body.reaction) || typeof body.enabled !== "boolean") throw new Refused("invalid");
  const flag = REACTION_FLAGS[body.reaction];
  const actorPath = '$."' + who.id + '"';
  const current = "COALESCE(json_extract(actors,?3),0)";
  const update = body.enabled ? `(${current}|?4)` : `(${current}&~?4)`;
  const change = body.enabled
    ? db.prepare("INSERT INTO message_reactions(message_id,actors) VALUES(?1,json_object(?2,?4))" +
        " ON CONFLICT(message_id) DO UPDATE SET actors=json_set(actors,?3," + update + ")")
      .bind(action.id, who.id, actorPath, flag)
    : db.prepare("UPDATE message_reactions SET actors=CASE WHEN " + update + "=0 THEN json_remove(actors,?3)" +
        " ELSE json_set(actors,?3," + update + ") END WHERE message_id=?1 AND json_extract(actors,?3) IS NOT NULL" +
        " AND ?2 IS NOT NULL").bind(action.id, who.id, actorPath, flag);
  const rows = await db.batch<{ actors: string }>([
    ...common,
    requireLiveMessage(db, who.room_id, action.id, cutoff),
    ...(body.enabled ? [requireSql(db, "quota", "NOT EXISTS(SELECT 1 FROM message_reactions r WHERE r.message_id=?" +
      " AND json_extract(r.actors,?) IS NULL AND (SELECT COUNT(*) FROM json_each(r.actors))>=?)",
      action.id, actorPath, MAX_ACTORS)] : []),
    change,
    db.prepare("DELETE FROM message_reactions WHERE message_id=? AND actors='{}'").bind(action.id),
    db.prepare("SELECT actors FROM message_reactions WHERE message_id=?").bind(action.id),
  ]).catch(e => spaceRateError(db, who.space_id!, now, e));
  return { id: action.id, items: aggregates(rows.at(-1)!.results[0]?.actors ?? "{}", who.id) };
}
