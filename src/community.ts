import { ASSISTANT_DEFAULTS } from "../public/js/assistant-defaults.js";
import { releases } from "../public/community-data.json";
import { SECURITY_HEADERS, sha256hex, type Env } from "./app";
import { addWriteEstimate, budgetGuard, DailyCapacity } from "./budget";
import { CRON_CEILING } from "./maintenance";
import { refusal } from "./transaction";

const DAY = 86_400;
const MAX_SCANNED_SEATS = 7_500;
const MAX_SCANNED_SPACES = 1_000;
// At 50 rows/point, prepay the bounded scan and 100k one-row lookups (the Free account's HTTP limit).
const DAILY_RESERVATION = 3500;


function excludedRooms(setting?: string) {
  if (setting?.trim() === "none") return [];
  const ids = setting?.split(",").map(id => id.trim());
  return ids && ids.length <= 64 && ids.every(id => /^[\w-]{1,64}$/.test(id)) ? [...new Set(ids)].sort() : null;
}

export async function refreshPublicStats(env: Env, now: number) {
  const excluded = excludedRooms(env.COMMUNITY_TEST_ROOM_IDS);
  if (!excluded) return;
  const db = env.DB, day = now - now % DAY;
  const claim = "id=1 AND attempted_day<?";
  if (!await db.prepare("SELECT 1 AS due FROM public_stats WHERE " + claim).bind(day).first("due")) return;
  try {
    const [, { meta }] = await db.batch([
      budgetGuard(db, day, CRON_CEILING,
        ["?*(SELECT count(*) FROM public_stats WHERE " + claim + ")", DAILY_RESERVATION, day]),
      db.prepare("UPDATE public_stats SET attempted_day=? WHERE " + claim).bind(day, day),
      addWriteEstimate(db, day, DAILY_RESERVATION, true),
    ]);
    if (meta.changes !== 1) return;
  } catch (error) {
    if (refusal(error) instanceof DailyCapacity) return;
    throw error;
  }

  const spaces = await db.prepare(
    "SELECT count(*) AS scanned, COALESCE(sum(status='active'),0) AS active" +
    " FROM (SELECT status FROM spaces ORDER BY rowid LIMIT ?)",
  ).bind(MAX_SCANNED_SPACES + 1).first<{ scanned: number; active: number }>();
  if (!spaces || spaces.scanned > MAX_SCANNED_SPACES) return;

  const { results } = await db.prepare(
    "WITH seats AS MATERIALIZED (SELECT kind,is_owner,revoked,room_id,ai_type,last_read_at" +
      " FROM participants ORDER BY rowid LIMIT ?1)," +
    " eligible AS (SELECT CASE WHEN p.ai_type IN (SELECT value FROM json_each(?2)) THEN p.ai_type END AS type," +
      " p.last_read_at FROM seats p CROSS JOIN rooms r ON r.id=p.room_id" +
      " CROSS JOIN spaces s ON s.id=r.owner_id" +
      " WHERE p.kind='assistant' AND p.is_owner=0 AND p.revoked=0 AND s.status='active'" +
      " AND r.id NOT IN (SELECT value FROM json_each(?3)))" +
    " SELECT type,count(*) AS count,sum(COALESCE(last_read_at BETWEEN ?4 AND ?5,0)) AS recent" +
    " FROM eligible WHERE (SELECT count(*) FROM seats)<=?6 GROUP BY type" +
    " UNION ALL SELECT NULL,count(*),-1 FROM seats",
  ).bind(MAX_SCANNED_SEATS + 1, JSON.stringify(Object.keys(ASSISTANT_DEFAULTS)), JSON.stringify(excluded),
    now - 7 * DAY, now, MAX_SCANNED_SEATS).all<{ type: string | null; count: number; recent: number }>();
  const scanned = results.find(row => row.recent === -1);
  if (!scanned || scanned.count > MAX_SCANNED_SEATS) return;
  const buckets = results.filter(row => row.recent !== -1);
  const types = buckets.filter(row => row.type !== null && row.count >= 3)
    .map(({ type, count }) => ({ type, count }))
    .sort((a, b) => b.count - a.count || a.type!.localeCompare(b.type!));
  const other = buckets.length > types.length;
  const active = buckets.reduce((sum, row) => sum + row.recent, 0);
  const snapshot = {
    updated_at: new Date(now * 1000).toISOString(),
    active_spaces: spaces.active < 3 ? "<3" : spaces.active,
    // When a type is suppressed, a precise recent total may disclose it by subtraction.
    active_assistants_7d: active < 3 ? "<3" : other ? "3+" : active,
    types,
    other,
  };
  await db.prepare("UPDATE public_stats SET snapshot_day=?,snapshot=?,config_tag=?" +
    " WHERE id=1 AND attempted_day=?")
    .bind(day, JSON.stringify(snapshot), await sha256hex(excluded.join(",")), day).run();
}

export async function publicStats(env: Env, origin: string, now: number) {
  const day = now - now % DAY;
  const excluded = excludedRooms(env.COMMUNITY_TEST_ROOM_IDS);
  const tag = excluded && await sha256hex(excluded.join(","));
  const key = new URL("/api/public-stats", origin);
  key.search = new URLSearchParams({ day: String(day), policy: tag ?? "", version: releases[0].version }).toString();
  const cacheKey = new Request(key);
  // A canonical cache key avoids allowing request headers or query strings to partition the cache.
  const cached = tag && await caches.default.match(cacheKey).catch(() => undefined);
  if (cached) return new Response(cached.body, { headers: cached.headers });
  const snapshot = tag ?
    await env.DB.prepare("SELECT snapshot FROM public_stats WHERE id=1 AND snapshot_day=? AND config_tag=?")
      .bind(day, tag).first<string>("snapshot") : null;
  const payload = {
    version: releases[0].version,
    deployed_at: releases[0].date,
    ...(snapshot ? JSON.parse(snapshot) : {
      updated_at: null, active_spaces: null, active_assistants_7d: null, types: [], other: false,
    }),
  };
  const remaining = day + DAY - now;
  const response = Response.json(payload, { headers: {
    ...SECURITY_HEADERS,
    "cache-control": "public, max-age=" + Math.min(remaining, snapshot ? 300 : 90) +
      ", s-maxage=" + Math.min(remaining, snapshot ? DAY : 90),
  } });
  response.headers.delete("pragma");
  if (tag) await caches.default.put(cacheKey, response.clone()).catch(() => {});
  return response;
}
