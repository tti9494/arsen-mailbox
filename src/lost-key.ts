import { EPOCH_NOT_LOWERED } from "./app";
import { DailyCapacity, dayStart, reserveBulk, spaceRevocationCost } from "./budget";
import { cleanName, Refused } from "./policy";
import { requireSql, refusal } from "./transaction";

export function spaceNickname(raw: unknown) {
  if (raw == null || raw === "") return null;
  if (typeof raw !== "string" || raw.length > 128 || /[\u0000-\u001f\u007f]/u.test(raw)) throw new Refused("invalid");
  const name = raw.normalize("NFKC").trim().replace(/ +/g, " ").toLowerCase().normalize("NFC");
  if (!name) return null;
  if (/\p{Nd}(?:[ ._-]*\p{Nd}){8}/u.test(name)) throw new Refused("invalid");
  return cleanName(name);
}

export const lossState = (space: string) =>
  "(SELECT CASE WHEN state IN ('access','manual') AND ended_at<=unixepoch()-86400 THEN NULL ELSE state END" +
  " FROM ops_loss_requests WHERE space_id=" + space + " ORDER BY seq DESC LIMIT 1)";

export function cancelPending(db: D1Database, id: string, actor: "credential" | "recovery", room?: string) {
  return db.prepare("UPDATE ops_loss_requests SET state='access',ended_at=unixepoch(),ended_by=?" +
    " WHERE space_id=? AND state='pending' AND deadline>unixepoch()" +
    " AND (? IS NULL OR EXISTS(SELECT 1 FROM rooms WHERE id=? AND owner_id=?))")
    .bind(actor, id, room ?? null, room ?? null, id);
}

// A request with no reservation linearizes at the credential SELECT. On the exceptional path,
// revalidate the same credential in the transaction that cancels the currently pending request.
export async function cancelOnAccess(db: D1Database, id: string, guard: D1PreparedStatement, room?: string) {
  const [, , state] = await db.batch<{ state: string | null }>([guard, cancelPending(db, id, "credential", room),
    db.prepare("SELECT " + lossState("?") + " AS state").bind(id)]);
  return state.results[0].state;
}

export function closeSpace(db: D1Database, id: string, now: number) {
  return [
    db.prepare("UPDATE ops_loss_requests SET state='manual',ended_at=?,ended_by='space_owner' WHERE space_id=? AND state='pending'").bind(now,id),
    db.prepare("UPDATE spaces SET status='deleted',deleted_at=? WHERE id=? AND status='active'").bind(now,id),
    db.prepare("UPDATE participants SET revoked=1 WHERE revoked=0 AND room_id IN(SELECT id FROM rooms WHERE owner_id=?)").bind(id),
    db.prepare("DELETE FROM recovery_codes WHERE space_id=?").bind(id),
  ];
}

export async function expireLostKey(db: D1Database, now: number, ceiling: number, epoch: number) {
  const row = await db.prepare("SELECT receipt,space_id,key_epoch FROM ops_loss_requests WHERE EXISTS(SELECT 1 FROM spaces WHERE id=space_id AND status='active') AND state='pending' AND deadline<=?" +
    " ORDER BY deadline,seq LIMIT 1").bind(now).first<{receipt:string; space_id:string;key_epoch:number}>();
  if (!row) return;
  const id = row.space_id;
  if (row.key_epoch !== epoch) {
    await db.batch([requireSql(db,"key_epoch_invalid",EPOCH_NOT_LOWERED,epoch),
      ...reserveBulk(db,dayStart(),ceiling,"16"),
      db.prepare("UPDATE ops_loss_requests SET state='manual',ended_by='epoch_change',ended_at=? WHERE receipt=? AND state='pending'")
        .bind(now,row.receipt)]);
    return;
  }
  try {
    await db.batch([
      requireSql(db, "not_found", "EXISTS(SELECT 1 FROM ops_loss_requests q JOIN spaces s ON s.id=q.space_id" +
        " WHERE q.receipt=? AND q.state='pending' AND q.deadline<=? AND s.status='active')", row.receipt,now),
      requireSql(db,"key_epoch_invalid",EPOCH_NOT_LOWERED,epoch),
      ...reserveBulk(db, dayStart(), ceiling, spaceRevocationCost + "+80", id,id),
      db.prepare("UPDATE ops_loss_requests SET state='closed',ended_at=?,ended_by='maintenance' WHERE receipt=?").bind(now,row.receipt),
      ...closeSpace(db,id,now),
    ]);
  } catch (e) {
    const reason = refusal(e);
    if (!(reason instanceof DailyCapacity) && reason?.code !== "not_found") throw e;
  }
}
