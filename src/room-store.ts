import { json, nowSeconds, type Env } from "./app";
import { STOP_MUTATIONS } from "./budget";
import { Refused } from "./policy";
import { catalog, compatible, currentProducts, findRelease } from "./store-catalog";
import { storeWriteLimit, type StorePrincipal } from "./store";
import { spaceLimit } from "./traffic";
import { requireSql } from "./transaction";
import type { spaceCredential } from "./v2";

export async function roomStore(env: Env, principal: StorePrincipal,
  space: Awaited<ReturnType<typeof spaceCredential>>, room: string | undefined, method: string,
  body: Record<string, unknown>) {
  const db = env.DB;
  if (space.epoch !== principal.epoch) throw new Refused("forbidden");
  const guards = [principal.guard, space.guard, requireSql(db,"forbidden",
    "EXISTS(SELECT 1 FROM account_spaces a JOIN spaces s ON s.id=a.space_id WHERE a.space_id=? AND a.account_id=?" +
    " AND s.status='active' AND s.key_epoch=?)",space.id,principal.accountId,principal.epoch)];
  if (!room) {
    const result = await db.batch([...guards,
      db.prepare("SELECT id,name FROM rooms WHERE owner_id=? ORDER BY created_at,id LIMIT 30").bind(space.id),
      db.prepare("SELECT product_id FROM store_entitlements WHERE account_id=?").bind(principal.accountId)]);
    const owned = new Set(result.at(-1)!.results.map(r => (r as {product_id:string}).product_id));
    const products = currentProducts.filter(p => owned.has(p.id) && compatible(p.compatibility)).map(p => ({
      id:p.id, name:p.name, version:p.version, versions:catalog.filter(v => v.id===p.id && compatible(v.compatibility)).map(v=>v.version)
    }));
    return json({rooms:result.at(-2)!.results,products});
  }
  guards.push(requireSql(db,"forbidden","EXISTS(SELECT 1 FROM rooms WHERE owner_id=? AND id=?)",space.id,room));
  const rows = "SELECT product_id,version FROM store_room_settings WHERE room_id=? AND account_id=?";
  if (method === "GET") {
    const result = await db.batch([...guards,db.prepare(rows).bind(room,principal.accountId)]);
    return json({settings:result.at(-1)!.results});
  }
  const {product_id:id,version,expected_version:prior} = body;
  if (Object.keys(body).length !== 3 || typeof id !== "string" || !currentProducts.some(p => p.id === id) ||
      !(version === null || typeof version === "string") || !(prior === null || typeof prior === "string" && prior.length <= 32))
    throw new Refused("invalid");
  const release = typeof version === "string" ? findRelease(id,version) : null;
  if (version !== null && (!release || !compatible(release.compatibility))) return json({error:"incompatible"},409);
  guards.push(requireSql(db,"forbidden","EXISTS(SELECT 1 FROM store_entitlements WHERE account_id=? AND product_id=?)",principal.accountId,id));
  const now = nowSeconds();
  const limit = spaceLimit(db,space.id,now,true,16,STOP_MUTATIONS,space.allocation);
  const change = version === null
    ? db.prepare("DELETE FROM store_room_settings WHERE room_id=? AND product_id=? AND account_id=? AND version=?")
      .bind(room,id,principal.accountId,prior)
    : db.prepare("INSERT INTO store_room_settings(room_id,account_id,product_id,version) SELECT ?1,?2,?3,?4" +
      " WHERE ?5 IS NULL OR EXISTS(SELECT 1 FROM store_room_settings WHERE room_id=?1 AND product_id=?3 AND account_id=?2 AND version=?5)" +
      " ON CONFLICT(room_id,product_id) DO UPDATE SET version=excluded.version" +
      " WHERE account_id=excluded.account_id AND version=?5 AND version<>excluded.version").bind(room,principal.accountId,id,version,prior);
  const result = await db.batch<{version:string}>([...guards,...limit.guards,...storeWriteLimit(env,principal.accountId,now),
    change,...limit.updates,db.prepare(rows + " AND product_id=?").bind(room,principal.accountId,id)]);
  const current = result.at(-1)!.results[0]?.version ?? null;
  return current === version ? json({enabled:version !== null,version}) : json({error:"settings_changed"},409);
}
