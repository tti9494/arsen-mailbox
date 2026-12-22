import { newId, newKey, nowSeconds, sha256hex, type Env } from "./app";
import { STOP_MUTATIONS } from "./budget";
import { lossState } from "./lost-key";
import { cleanName, Refused } from "./policy";
import { prepareRoomCreation, roomCreationOptionsFrom } from "./room-templates";
import { spaceLimit, spaceRateError } from "./traffic";
import { refusal, requireSql } from "./transaction";

type Actor = { id: string; epoch: number; guard: D1PreparedStatement; allocation: number };
type Input = Record<string, unknown>;
const LIFETIME = 86400;
const RECEIPT_LIFETIME = 7 * LIFETIME;
const available = "state='pending' AND expires_at>unixepoch()";
// A prior owner remains able to open their existing rooms, but pending-loss spaces cannot issue or receive gifts.
const eligible = "status='active' AND COALESCE(" + lossState("spaces.id") + ",'')<>'pending'";
const senderLive = "EXISTS(SELECT 1 FROM spaces WHERE id=g.sender_id AND key_epoch=?4 AND " + eligible + ")";

function parseTemplate(input: string | null) {
  try { return roomCreationOptionsFrom(input === null ? {} : { template_id: input }); }
  catch { throw new Refused("not_found"); }
}

export async function outgoingRoomGift(env: Env, actor: Actor, origin: string, method: string, id: string | undefined, body: Input) {
  const db = env.DB;
  const active = requireSql(db, "forbidden", "EXISTS(SELECT 1 FROM spaces WHERE id=? AND " + eligible + ")", actor.id);
  if (method === "GET" && !id) {
    const rows = await db.batch([actor.guard, active,
      db.prepare("SELECT id,room_name,template_id,expires_at FROM room_gifts WHERE sender_id=? AND " + available +
        " ORDER BY expires_at DESC,id").bind(actor.id)]);
    return { gifts: rows.at(-1)!.results };
  }
  if (method === "POST" && !id) {
    if (Object.keys(body).some(field => field !== "name" && field !== "template_id")) throw new Refused("invalid");
    const name = cleanName(body.name);
    roomCreationOptionsFrom(body);
    const token = newKey("amg_");
    const gift = newId();
    const expiry = nowSeconds() + LIFETIME;
    const link = new URL("/app/", env.PUBLIC_BASE_URL || origin);
    link.hash = "gift=" + token;
    await db.batch([actor.guard, active,
      requireSql(db, "quota", "(SELECT count(*) FROM room_gifts WHERE sender_id=? AND " + available + ")<3", actor.id),
      db.prepare("INSERT INTO room_gifts(id,token_hash,sender_id,room_name,template_id,expires_at,cleanup_at) VALUES(?,?,?,?,?,?,?)")
        .bind(gift, await sha256hex(token), actor.id, name, (body.template_id as string | undefined) ?? null, expiry, expiry),
    ]);
    return { id: gift, room_name: name, expires_at: expiry, gift_link: link.href };
  }
  if (method === "DELETE" && id && /^[\w-]{12}$/.test(id) && !Object.keys(body).length) {
    const rows = await db.batch<{ state: string }>([actor.guard,
      db.prepare("UPDATE room_gifts SET state='cancelled',room_name=NULL,template_id=NULL,cleanup_at=unixepoch()+?" +
        " WHERE sender_id=? AND id=? AND " + available).bind(RECEIPT_LIFETIME, actor.id, id),
      db.prepare("SELECT state FROM room_gifts WHERE id=? AND sender_id=? AND (expires_at>unixepoch() OR state<>'pending')")
        .bind(id, actor.id)]);
    const state = rows.at(-1)!.results[0]?.state;
    if (state === "accepted") throw new Refused("gift_consumed");
    if (state !== "cancelled") throw new Refused("not_found");
    return { cancelled: true };
  }
  throw new Refused("not_found");
}

type Offer = { id: string; room_name: string; template_id: string | null; expires_at: number };
type Receipt = { room_id: string };

export async function incomingRoomGift(env: Env, actor: Actor, origin: string, action: string, body: Input) {
  const accept = action === "accept";
  if (!accept && action !== "preview") throw new Refused("not_found");
  const { token } = body;
  if (typeof token !== "string" || !/^amg_[\w-]{32}$/.test(token) ||
      Object.keys(body).length !== (accept ? 2 : 1) || (accept && body.confirm !== true))
    throw new Refused("invalid");
  const db = env.DB;
  const hash = await sha256hex(token);
  const active = requireSql(db, "forbidden", "EXISTS(SELECT 1 FROM spaces WHERE id=? AND " + eligible + ")", actor.id);
  const guards = [actor.guard, active];
  const receipt = async () => {
    const rows = await db.batch<Receipt>([...guards, db.prepare(
      "SELECT g.room_id FROM room_gifts g JOIN rooms r ON r.id=g.room_id AND r.owner_id=g.recipient_id" +
      " WHERE g.token_hash=? AND g.recipient_id=? AND g.state='accepted' AND g.cleanup_at>unixepoch()",
    ).bind(hash, actor.id)]);
    return rows.at(-1)!.results[0];
  };
  const valid = "g.token_hash=?1 AND g.sender_id<>?2 AND g.state='pending' AND g.expires_at>unixepoch()" +
    " AND (?3 IS NULL OR g.id=?3) AND " + senderLive;
  const pending = await db.batch<Offer>([...guards,
    db.prepare("SELECT g.id,g.room_name,g.template_id,g.expires_at FROM room_gifts g WHERE " + valid)
      .bind(hash, actor.id, null, actor.epoch),
  ]);
  const draft = pending.at(-1)!.results[0];
  if (!draft) {
    const settled = await receipt();
    if (settled) return { state: "accepted", room_id: settled.room_id };
    throw new Refused("not_found");
  }
  const options = parseTemplate(draft.template_id);
  if (!accept) return { state: "pending", room_name: draft.room_name, expires_at: draft.expires_at,
    template: options.template?.label ?? null, roles: options.template?.roles.map(role => role.name) ?? [] };
  const room = newId(), owner = newId(), now = nowSeconds();
  const creation = await prepareRoomCreation(env, options, actor.id, room, owner, actor.epoch, draft.room_name, origin);
  const limits = spaceLimit(db, actor.id, now, true, 16 + creation.additions * 20, STOP_MUTATIONS, actor.allocation);
  try {
    await db.batch([
      ...guards,
      requireSql(db, "not_found", "EXISTS(SELECT 1 FROM room_gifts g WHERE " + valid + ")",
        hash, actor.id, draft.id, actor.epoch),
      ...limits.guards, ...limits.updates,
      ...creation.guards,
      ...creation.statements,
      db.prepare("UPDATE room_gifts SET state='accepted',recipient_id=?,room_id=?,room_name=NULL,template_id=NULL," +
        " cleanup_at=unixepoch()+? WHERE id=?").bind(actor.id, room, RECEIPT_LIFETIME, draft.id),
    ]);
  } catch (error) {
    if (refusal(error)?.code === "not_found") {
      const settled = await receipt();
      if (settled) return { state: "accepted", room_id: settled.room_id };
    }
    return spaceRateError(db, actor.id, now, error);
  }
  // The recipient can issue their own connections from the room roster.
  return { state: "accepted", room_id: room };
}
