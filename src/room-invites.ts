import { recordKeyIssuance } from "./key-issuance";
import { allow, currentEpoch, EPOCH_NOT_LOWERED, exhausted, json, newId, newKey, nowSeconds, sha256hex, sourceOf, type Env } from "./app";
import { MAX_ROOM_PARTICIPANTS } from "./brand";
import { spaceDailyWriteLimit, STOP_MUTATIONS } from "./budget";
import { verifyHuman } from "./enrollment";
import { humanLink } from "./guide";
import { lossState } from "./lost-key";
import { cleanName, Refused } from "./policy";
import { spaceLimit, spaceRateError } from "./traffic";
import { refusal, requireSql } from "./transaction";

const DEFAULT_HOURS = 24;
const MAX_HOURS = 168;
const roomSeats = "(SELECT count(*) FROM participants WHERE room_id=? AND revoked=0)";

export async function manageRoomInvites(
  env: Env, url: URL, room: string, owner: string, guards: D1PreparedStatement[], method: string, body: Record<string, unknown>,
) {
  const db = env.DB;
  if (method === "GET") {
    const batch = await db.batch<Record<string, unknown>>([
      ...guards,
      db.prepare(
        "SELECT i.max_uses,i.used_count,i.expires_at,i.created_at," +
          " CASE WHEN i.revoked=1 OR i.owner_key_hash<>s.key_hash OR i.key_epoch<>s.key_epoch THEN 'revoked'" +
          " WHEN i.expires_at<=unixepoch() THEN 'expired' WHEN i.used_count=i.max_uses THEN 'full' ELSE 'open' END AS status" +
          " FROM room_invites i JOIN rooms r ON r.id=i.room_id JOIN spaces s ON s.id=r.owner_id WHERE i.room_id=?",
      ).bind(room),
      db.prepare(
        "SELECT p.name,p.created_at,p.revoked FROM participants p JOIN room_invite_members j ON j.participant_id=p.id" +
          " WHERE p.room_id=? ORDER BY p.created_at,p.id",
      ).bind(room),
      db.prepare("SELECT max(0,participant_limit-" + roomSeats + ") AS seats FROM spaces WHERE id=?").bind(room, owner),
    ]);
    return json({
      invite: batch[guards.length].results[0] ?? null,
      participants: batch[guards.length + 1].results,
      seats: batch[guards.length + 2].results[0].seats,
    });
  }
  if (method === "DELETE") {
    await db.batch([...guards, db.prepare("UPDATE room_invites SET revoked=1 WHERE room_id=?").bind(room)]);
    return json({ revoked: true });
  }
  if (method !== "POST") throw new Refused("not_found");
  const max = body.max_uses;
  const hours = body.hours ?? DEFAULT_HOURS;
  if (typeof max !== "number" || !Number.isInteger(max) || max < 1 || max > MAX_ROOM_PARTICIPANTS ||
      typeof hours !== "number" || !Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS)
    throw new Refused("invalid");
  const token = newKey("ami_room_");
  const hash = await sha256hex(token);
  const batch = await db.batch<Record<string, unknown>>([
    ...guards,
    requireSql(db, "quota", roomSeats + "+? <= (SELECT participant_limit FROM spaces WHERE id=?)", room, max, owner),
    db.prepare(
      "INSERT INTO room_invites(room_id,token_hash,owner_key_hash,key_epoch,max_uses,expires_at,created_at)" +
        " SELECT ?,?,key_hash,key_epoch,?,unixepoch()+?*3600,unixepoch() FROM spaces WHERE id=?" +
        " ON CONFLICT(room_id) DO UPDATE SET token_hash=excluded.token_hash,owner_key_hash=excluded.owner_key_hash," +
        " key_epoch=excluded.key_epoch,max_uses=excluded.max_uses,used_count=0,expires_at=excluded.expires_at," +
        " revoked=0,created_at=excluded.created_at RETURNING max_uses,used_count,expires_at,created_at",
    ).bind(room, hash, max, hours, owner),
  ]);
  const link = new URL(`/r/${encodeURIComponent(room)}/`, env.PUBLIC_BASE_URL || url.origin);
  link.hash = "i=" + token;
  return json({ ...batch.at(-1)!.results[0], status: "open", link: link.href });
}

export async function joinRoomInvite(request: Request, env: Env, url: URL, body: Record<string, unknown>) {
  const { invite, room_id: room } = body;
  if (url.search || typeof invite !== "string" || !/^ami_room_[\w-]{32}$/.test(invite) ||
      typeof room !== "string" || !/^[\w-]{1,80}$/.test(room)) throw new Refused("invalid");
  if (!env.SOURCE_HASH_KEY?.trim()) throw new Refused("forbidden");
  const name = cleanName(body.name);
  const source = await sourceOf(request, env);
  if (await exhausted(env, "auth_fail", source)) throw new Refused("rate_limited");
  let humanVerified = false;
  try {
    await verifyHuman(env, url, body.turnstile);
    humanVerified = true;
    return await issueParticipant(env, url, room, invite, name);
  } catch (error) {
    const reason = refusal(error);
    if (reason?.code === "forbidden") {
      if (!(await allow(env, "auth_fail", source))) throw new Refused("rate_limited");
      throw new Refused(humanVerified ? "invite_unavailable" : "human_verification_failed");
    }
    throw reason ?? error;
  }
}

async function issueParticipant(env: Env, url: URL, room: string, token: string, name: string) {
  const db = env.DB;
  const [epoch, hash] = await Promise.all([currentEpoch(env), sha256hex(token)]);
  const liveInvite =
    " FROM room_invites i JOIN rooms r ON r.id=i.room_id JOIN spaces s ON s.id=r.owner_id" +
    " WHERE i.room_id=? AND i.token_hash=? AND i.key_epoch=? AND s.key_epoch=i.key_epoch AND s.status='active'" +
    " AND i.owner_key_hash=s.key_hash AND i.revoked=0 AND i.expires_at>unixepoch() AND i.used_count<i.max_uses" +
    " AND COALESCE(" + lossState("s.id") + ",'')<>'pending'";
  const owner = await db.prepare("SELECT r.owner_id" + liveInvite).bind(room, hash, epoch).first<string>("owner_id");
  if (!owner) throw new Refused("forbidden");
  const pid = newId();
  const key = newKey("amk_");
  const now = nowSeconds();
  const limits = spaceLimit(db, owner, now, false, 16, STOP_MUTATIONS, spaceDailyWriteLimit(env.SPACE_DAILY_WRITE_LIMIT));
  // All guards and both counters share the participant insertion's transaction.
  await db.batch([
    requireSql(db, "key_epoch_invalid", EPOCH_NOT_LOWERED, epoch),
    requireSql(db, "forbidden", "EXISTS(SELECT 1" + liveInvite + " AND r.owner_id=?)", room, hash, epoch, owner),
    requireSql(db, "quota", roomSeats + " < (SELECT participant_limit FROM spaces WHERE id=?)", room, owner),
    ...limits.guards,
    ...limits.updates,
    db.prepare(
      "INSERT INTO participants(id,room_id,name,kind,key_hash,key_epoch,ai_type,delivery,created_at)" +
        " VALUES(?,?,?,'human',?,?,'human','header',unixepoch())",
    ).bind(pid, room, name, await sha256hex(key), epoch),
    recordKeyIssuance(db, pid),
    db.prepare("INSERT INTO room_invite_members(participant_id) VALUES(?)").bind(pid),
    db.prepare("UPDATE room_invites SET used_count=used_count+1 WHERE room_id=? AND token_hash=?").bind(room, hash),
  ]).catch(error => spaceRateError(db, owner, now, error));
  return json({ participant_id: pid, name, link: humanLink(env.PUBLIC_BASE_URL || url.origin, room, key) });
}
