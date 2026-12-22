import { json, nowSeconds, rateHit, readBody, type Env } from "./app";
import { compatible, currentProducts, findRelease, hostVersion, listing } from "./store-catalog";
import { addWriteEstimate, budgetGuard, STOP_MUTATIONS } from "./budget";
import { requireSql } from "./transaction";
import { Refused } from "./policy";

export type StorePrincipal = { accountId: string; epoch: number; guard: D1PreparedStatement };

const deny = () => json({ error: "forbidden" }, 403);
const invalid = () => json({ error: "invalid" }, 400);
const settingRows = "SELECT t.product_id,t.version FROM store_room_settings t" +
  " JOIN rooms r ON r.id=t.room_id JOIN spaces s ON s.id=r.owner_id AND s.status='active'" +
  " JOIN account_spaces a ON a.space_id=s.id AND a.account_id=t.account_id" +
  " JOIN store_entitlements e ON e.product_id=t.product_id AND e.account_id=t.account_id WHERE t.room_id=?";

// Called only by the host's room route with its ordinary room credential guards.
export async function roomPresentation(db: D1Database, room: string, guards: D1PreparedStatement[]) {
  if (!guards.length) throw new Refused("forbidden");
  const result = await db.batch<{product_id: string; version: string}>([...guards, db.prepare(settingRows).bind(room)]);
  const rows = result[result.length - 1].results;
  const products = rows.map(row => findRelease(row.product_id, row.version)).filter(p => p && compatible(p.compatibility));
  const skin = products.find(p => p && "theme" in p);
  const pack = products.find(p => p && "feature_pack" in p);
  return { skin: skin ? { id: skin.id, version: skin.version } : null,
    tools: pack && "feature_pack" in pack ? pack.feature_pack : null };
}

export async function routeStore(req: Request, env: Env, getPrincipal: () => Promise<StorePrincipal | null>): Promise<Response | null> {
  const url = new URL(req.url);
  if (!url.pathname.startsWith("/api/store/")) return null;
  if (req.headers.has("authorization") || req.headers.has("x-mailbox-key")) return deny();
  if (url.search) return invalid();
  const path = url.pathname.slice("/api/store/".length);
  const post = req.method === "POST";
  if (post && req.headers.get("origin") !== url.origin) return deny();
  if (!post && req.method !== "GET") return json({error:"method"}, 405);
  if (!post && path === "catalog") return json({host_version:hostVersion, products:listing()});
  const claim = /^claim\/([a-z0-9-]+)$/.exec(path);
  if (!(post ? claim : path === "me" || path === "purchases")) return json({error:"not_found"},404);
  const principal = await getPrincipal();
  if (!principal) return !post && path === "me" ? json({signed_in:false}) : json({error:"login_required"},401);
  const db = env.DB;
  if (!post && path === "me") {
    await db.batch([principal.guard]);
    return json({signed_in:true});
  }
  if (!post) {
    const [,purchases] = await db.batch([principal.guard,
      db.prepare("SELECT product_id,source FROM store_entitlements WHERE account_id=? ORDER BY product_id").bind(principal.accountId)]);
    return json({purchases:purchases.results});
  }
  if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json") return invalid();
  const body = await readBody(req,384);
  if (Object.keys(body).length) return invalid();
  const product = currentProducts.find(p => p.id === claim![1]);
  if (!product || product.pricing.tier !== "free" || product.pricing.price_krw !== 0) return deny();
  if (!compatible(product.compatibility)) return json({error:"incompatible"},409);
  const now = nowSeconds(), day = now - now % 86400;
  await db.batch([principal.guard, budgetGuard(db,day,STOP_MUTATIONS,12),
    ...storeWriteLimit(env,principal.accountId,now),
    db.prepare("INSERT INTO store_entitlements(account_id,product_id,source) VALUES(?,?,'free')" +
      " ON CONFLICT(account_id,product_id) DO NOTHING").bind(principal.accountId,product.id),
    addWriteEstimate(db,day,12)]);
  return json({product_id:product.id});
}

// Count accepted attempts (including idempotent retries) inside the mutation transaction.
export function storeWriteLimit(env: Env, account: string, now: number) {
  return [rateHit(env,"store_write",account,now), requireSql(env.DB,"rate_limited","changes()=1")];
}
