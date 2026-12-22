import { authenticate, EPOCH_NOT_LOWERED, json, type Env } from "./app";
import { Refused } from "./policy";

export async function spaceEntryIdentity(env: Env, space: string, guard: D1PreparedStatement | null, room?: string,
  live?: { check: D1PreparedStatement; reason: Refused }) {
  // Without a guard this is the read-only answer while the day's capacity is spent (v2.ts capacityRead):
  // the live-credential check runs in the same read batch instead.
  if (!guard && !live) throw new Refused("forbidden");
  const [alive, result] = await env.DB.batch<Record<string, unknown>>([
    guard ?? live!.check,
    env.DB.prepare(
      "SELECT COALESCE(NULLIF(s.nickname,''),'공간 주인') AS name,r.name AS room_name" +
        " FROM spaces s LEFT JOIN rooms r ON r.owner_id=s.id AND r.id=?1" +
        " WHERE s.id=?2 AND (?1 IS NULL OR r.id IS NOT NULL)",
    ).bind(room ?? null, space),
  ]);
  if (!guard && !alive.results.length) throw live!.reason;
  if (!result.results.length) throw new Refused("not_found");
  return json(result.results[0]);
}

export async function participantEntryIdentity(env: Env, request: Request, room: string) {
  const who = await authenticate(env, request, room, request.headers.get("x-mailbox-key"), "read", false, 2, undefined, true);
  if (!who.space_id) throw new Refused("forbidden");
  const identity = await env.DB.prepare(
    "SELECT p.name,r.name AS room_name FROM participants p JOIN rooms r ON r.id=p.room_id" +
      " JOIN spaces s ON s.id=r.owner_id WHERE p.id=? AND p.room_id=? AND p.key_hash=? AND p.key_epoch=?" +
      " AND p.revoked=0 AND p.assistant_enabled=1 AND p.assistant_access_rev=? AND s.status='active'" +
      " AND " + EPOCH_NOT_LOWERED,
  ).bind(who.id, room, who.key_hash, who.key_epoch, who.assistant_access_rev, who.key_epoch).first();
  if (!identity) throw new Refused("forbidden");
  return json(identity);
}
