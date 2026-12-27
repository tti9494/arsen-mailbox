import { json, SECURITY_HEADERS, sha256hex, type Env } from "./app";
import { sealBody } from "./body-crypto";

// Stage 2 hardcoded allowlist: ONLY pickle -> com.pickle.client.
export const ALLOWED_WAKE_APPS = {
  pickle: { appId: "pickle", packageId: "com.pickle.client", slotId: "slot_pickle" },
} as const;

export type AllowedWakeAppId = keyof typeof ALLOWED_WAKE_APPS;

export const WAKE_TTL_MS = 300_000; // 5 minutes
export const WAKE_DEDUPE_WINDOW_MS = 60_000; // 1 minute per app
export const WAKE_POLL_INTERVAL_SEC = 10;
export const WAKE_TIMESTAMP_WINDOW_SEC = 60;
export const WAKE_MAX_ACK_BODY_BYTES = 4096;
export const WAKE_MAX_REASON_LENGTH = 120;
export const WAKE_LOCKED_NOTICE = "폰 잠김으로 미전달";
export const MAX_WAKE_HOPS = 2;
export const WAKE_EVENT_NAME = "agent.wake";
export const WAKE_ADAPTER_NAME = "poke_bridge";

// Strip Unicode control characters (Cc) and format/bidi characters (Cf, e.g. U+0000, ESC, U+202E, U+2066..U+2069).
const CONTROL_AND_FORMAT_RE = /[\p{Cc}\p{Cf}]/gu;

export function sanitizeWakeReason(raw: string): string {
  return raw.replace(CONTROL_AND_FORMAT_RE, "").trim();
}

export function canRelayWakeHop(currentHopCount: number, maxHops = MAX_WAKE_HOPS): boolean {
  return Number.isSafeInteger(currentHopCount) && currentHopCount >= 1 && currentHopCount < maxHops;
}

const ACK_STATUSES = new Set([
  "sent",
  "skipped_locked",
  "skipped_rate_limited",
  "skipped_busy_expired",
  "aborted_node_mismatch",
  "aborted_paused",
  "error",
] as const);

const RETURNED_SCREENS = new Set(["home", "screen_off", "unchanged"] as const);

const encoder = new TextEncoder();

// Matches @피클-노트20, @피클, or @pickle (case-insensitive) at start/whitespace/opening punctuation
// and followed by end/whitespace/closing punctuation.
// Strictly excludes other device aliases (@피클-예비1, @피클-예비2), emails (a@pickle.com), and prefixes (@pickles).
const PICKLE_MENTION_RE =
  /(?:^|[\s([{"'「『<,.;:!?])@(피클-노트20|피클|pickle)(?=$|[\s)\]}"'」』>,.;:!?])/iu;

export function parseAllowedWakeRooms(raw?: string): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  );
}

export function wakeConfigured(env: Env): boolean {
  return (
    env.WAKE_ENABLED === "1" &&
    typeof env.WAKE_BRIDGE_SECRET === "string" &&
    env.WAKE_BRIDGE_SECRET.length > 0 &&
    parseAllowedWakeRooms(env.WAKE_ALLOWED_ROOM_IDS).size > 0
  );
}

export function extractPickleMentionTarget(text: string): "피클-노트20" | "피클" | null {
  const match = PICKLE_MENTION_RE.exec(text);
  if (!match) return null;
  return match[1].toLowerCase() === "피클-노트20" ? "피클-노트20" : "피클";
}

/** which phone Pickle an owner post calls, given the names in the room. "@피클 2" belongs to the
 * participant named "피클 2". In a room whose Pickles all have longer names a bare "@피클" is not the phone's Pickle,
 * unless the phone itself ("피클-노트20") is there.
 * "pickle" and "피클" are one word here, and a run of spaces counts as one. */
export function pickleCalled(text: string, names: string[]): "피클-노트20" | "피클" | null {
  const plain = (value: string) => value.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ").replace(/^pickle(?![a-z])/, "피클");
  const known = names.map(plain);
  const others = known.filter((name) => !["피클", "피클-노트20"].includes(name));
  let rest = text.normalize("NFC");
  for (;;) {
    const match = PICKLE_MENTION_RE.exec(rest);
    if (!match) return null;
    const called = plain(rest.slice(rest.indexOf("@", match.index) + 1));
    const another = others.some((name) => name.startsWith(plain(match[1])) && called.startsWith(name) &&
      !/^[\p{L}\p{N}_]/u.test(called.slice(name.length).replace(/^(?:님(?:에게|한테|께)?|에게|한테|께|아|야|이랑|하고|와|과|랑|도)(?![\p{L}\p{N}_])/u, "")));
    const target = match[1].toLowerCase() === "피클-노트20" ? "피클-노트20" : "피클";
    const longerOnly = target === "피클" && !known.includes("피클") && !known.includes("피클-노트20") && others.some((name) => /^피클[\s\d_-]/.test(name));
    if (!another && !longerOnly) return target;
    rest = rest.slice(match.index + match[0].length);
  }
}

export function mentionsPickle(text: string): boolean {
  return extractPickleMentionTarget(text) !== null;
}

function randomHex(bytes: number): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== 64 || b.length !== 64) return false;
  if (!/^[0-9a-f]{64}$/.test(a) || !/^[0-9a-f]{64}$/.test(b)) return false;
  let diff = 0;
  for (let i = 0; i < 64; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function verifyWakeRequest(
  request: Request,
  url: URL,
  rawBody: string,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  const tsHeader = request.headers.get("x-wake-timestamp");
  const nonceHeader = request.headers.get("x-wake-nonce");
  const sigHeader = request.headers.get("x-wake-signature");
  if (!tsHeader || !nonceHeader || !sigHeader) return false;
  if (!/^\d{1,12}$/.test(tsHeader)) return false;
  const ts = Number(tsHeader);
  if (!Number.isSafeInteger(ts) || Math.abs(nowSec - ts) > WAKE_TIMESTAMP_WINDOW_SEC) return false;
  if (!/^[0-9a-fA-F]{16,128}$/.test(nonceHeader)) return false;
  const providedSig = sigHeader.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedSig)) return false;

  const bodyHash = await sha256hex(rawBody);
  const canonical = `${request.method.toUpperCase()}\n${url.pathname}\n${tsHeader}\n${nonceHeader}\n${bodyHash}`;
  const expectedSig = await hmacSha256Hex(secret, canonical);
  return timingSafeEqualHex(expectedSig, providedSig);
}

export async function signedWakeJson(
  pathname: string,
  payload: unknown,
  secret: string,
  nowSec = Math.floor(Date.now() / 1000),
): Promise<Response> {
  const rawBody = JSON.stringify(payload);
  const bodyHash = await sha256hex(rawBody);
  const ts = String(nowSec);
  const canonical = `RESPONSE\n${pathname}\n${ts}\n${bodyHash}`;
  const sig = await hmacSha256Hex(secret, canonical);
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    ...SECURITY_HEADERS,
    "x-wake-timestamp": ts,
    "x-wake-signature": sig,
  });
  return new Response(rawBody, { status: 200, headers });
}

function hasWebhookConfig(member: Record<string, unknown>): boolean {
  const webhookUrl = member.webhook_url;
  if (typeof webhookUrl === "string" && webhookUrl.trim().length > 0) return true;
  const webhook = member.webhook;
  if (typeof webhook === "string" && webhook.trim().length > 0) return true;
  const delivery = member.delivery;
  if (typeof delivery === "string" && delivery.trim().toLowerCase() === "webhook") return true;
  const aiType = member.ai_type;
  if (typeof aiType === "string" && aiType.trim().toLowerCase() === "webhook") return true;
  const roleNote = member.role_note;
  if (typeof roleNote === "string" && /\bwebhook(?:_url)?\s*[:=]\s*https?:\/\//i.test(roleNote)) return true;
  return false;
}

export interface OwnerPostWakeInput {
  roomId: string;
  postId: number;
  body: string;
  isOwner: boolean;
  nowMs?: number;
  hopCount?: number;
}

export async function onOwnerPostCreated(
  env: Env,
  input: OwnerPostWakeInput,
): Promise<{ action: "ignored" | "enqueued" | "suppressed_dedupe"; jobId?: string }> {
  // Condition 1: WAKE_ENABLED==="1", WAKE_BRIDGE_SECRET set, roomId in WAKE_ALLOWED_ROOM_IDS.
  if (!wakeConfigured(env)) return { action: "ignored" };
  if (!parseAllowedWakeRooms(env.WAKE_ALLOWED_ROOM_IDS).has(input.roomId)) {
    return { action: "ignored" };
  }
  // Hop guard (spec v1): block any hop_count > MAX_WAKE_HOPS (or invalid).
  const hopCount = input.hopCount ?? 1;
  if (!Number.isSafeInteger(hopCount) || hopCount < 1 || hopCount > MAX_WAKE_HOPS) {
    return { action: "ignored" };
  }
  // Condition 2: Must be room owner (prevent loops from assistants/guests/system posts).
  if (!input.isOwner) return { action: "ignored" };
  // Condition 3: Must mention @피클-노트20, @피클, or @pickle at word/punctuation boundary.
  if (!extractPickleMentionTarget(input.body)) return { action: "ignored" };
  const roster = await env.DB.prepare("SELECT name FROM participants WHERE room_id = ? AND revoked = 0")
    .bind(input.roomId).all<{ name: string }>();
  const mentionTarget = pickleCalled(input.body, roster.results.map((p) => p.name));
  if (!mentionTarget) return { action: "ignored" };

  // Condition 4 (Rule 7): Exclude webhook assistants matching the targeted pickle participant name.
  const pickleMembers = (
    mentionTarget === "피클-노트20"
      ? await env.DB.prepare(
          "SELECT * FROM participants WHERE room_id = ? AND revoked = 0 AND lower(trim(name)) = '피클-노트20'",
        )
          .bind(input.roomId)
          .all<Record<string, unknown>>()
      : await env.DB.prepare(
          "SELECT * FROM participants WHERE room_id = ? AND revoked = 0 AND lower(trim(name)) IN ('피클', 'pickle')",
        )
          .bind(input.roomId)
          .all<Record<string, unknown>>()
  ).results;
  if (pickleMembers.some(hasWebhookConfig)) {
    return { action: "ignored" };
  }

  const nowMs = input.nowMs ?? Date.now();
  const app = ALLOWED_WAKE_APPS.pickle;
  const jobId = `wake_${randomHex(12)}`;

  // Condition 5 (Rule 2 + N1 atomic dedupe): single atomic INSERT..SELECT WHERE NOT EXISTS.
  // Under concurrent posts within 60s, exactly 1 inserts 'pending' (changes=1) and the rest record 'suppressed_dedupe'.
  // Never store post body, author name, or room title.
  const insertRes = await env.DB.prepare(
    "INSERT INTO wake_jobs (job_id, app_id, package_id, room_id, post_id, status, reason, created_at, expires_at, executed_at, returned_screen, hop_count, max_hops, updated_at)" +
      " SELECT ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, NULL, NULL, ?, ?, ?" +
      " WHERE NOT EXISTS (" +
      "   SELECT 1 FROM wake_jobs WHERE app_id = ? AND status IN ('pending', 'sent') AND created_at > ?" +
      " )",
  )
    .bind(
      jobId,
      app.appId,
      app.packageId,
      input.roomId,
      input.postId,
      nowMs,
      nowMs + WAKE_TTL_MS,
      hopCount,
      MAX_WAKE_HOPS,
      nowMs,
      app.appId,
      nowMs - WAKE_DEDUPE_WINDOW_MS,
    )
    .run();

  if ((insertRes.meta?.changes ?? 0) === 0) {
    await env.DB.prepare(
      "INSERT INTO wake_jobs (job_id, app_id, package_id, room_id, post_id, status, reason, created_at, expires_at, executed_at, returned_screen, hop_count, max_hops, updated_at)" +
        " VALUES (?, ?, ?, ?, ?, 'suppressed_dedupe', ?, ?, ?, ?, NULL, ?, ?, ?)",
    )
      .bind(
        jobId,
        app.appId,
        app.packageId,
        input.roomId,
        input.postId,
        "1분 내 중복 호출 억제",
        nowMs,
        nowMs,
        nowMs,
        hopCount,
        MAX_WAKE_HOPS,
        nowMs,
      )
      .run();
    return { action: "suppressed_dedupe", jobId };
  }

  return { action: "enqueued", jobId };
}

async function handleWakePull(request: Request, env: Env, url: URL): Promise<Response> {
  const secret = env.WAKE_BRIDGE_SECRET!;
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);

  // Verify HMAC BEFORE touching D1 (0 D1 reads/writes on auth failure).
  if (!(await verifyWakeRequest(request, url, "", secret, nowSec))) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }

  const appParam = url.searchParams.get("app");
  if (appParam !== ALLOWED_WAKE_APPS.pickle.appId) {
    return json({ ok: false, error: "invalid_app" }, 400);
  }

  // Strictly read-only SELECT (0 D1 writes). Never includes post body, author, room title, poke_text, or room_url.
  const row = await env.DB.prepare(
    "SELECT job_id, app_id, package_id, room_id, post_id, created_at, expires_at, hop_count, max_hops" +
      " FROM wake_jobs" +
      " WHERE app_id = ? AND status = 'pending' AND expires_at > ?" +
      " ORDER BY created_at ASC, rowid ASC" +
      " LIMIT 1",
  )
    .bind(ALLOWED_WAKE_APPS.pickle.appId, nowMs)
    .first<{
      job_id: string;
      app_id: string;
      package_id: string;
      room_id: string;
      post_id: number;
      created_at: number;
      expires_at: number;
      hop_count: number;
      max_hops: number;
    }>();

  return signedWakeJson(
    url.pathname,
    {
      ok: true,
      server_time: nowMs,
      poll_interval_sec: WAKE_POLL_INTERVAL_SEC,
      job: row
        ? {
            job_id: row.job_id,
            app_id: row.app_id,
            package_id: row.package_id,
            room_id: row.room_id,
            post_id: row.post_id,
            created_at: row.created_at,
            expires_at: row.expires_at,
            event: WAKE_EVENT_NAME,
            adapter: WAKE_ADAPTER_NAME,
            target_package: ALLOWED_WAKE_APPS.pickle.packageId,
            agent_slot_id: ALLOWED_WAKE_APPS.pickle.slotId,
            task_id: `post_${row.post_id}`,
            hop_count: row.hop_count,
            max_hops: row.max_hops,
          }
        : null,
    },
    secret,
    nowSec,
  );
}

async function readRawBounded(request: Request, maxBytes: number): Promise<string | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    return null;
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

async function recordLockedRoomNotice(env: Env, roomId: string, postId: number): Promise<boolean> {
  // Pure direct INSERT into messages: never calls sendMessage, never triggers wake/question routing/webhooks.
  const owner = await env.DB.prepare(
    "SELECT id FROM participants WHERE room_id = ? AND is_owner = 1 AND revoked = 0 LIMIT 1",
  )
    .bind(roomId)
    .first<{ id: string }>();
  if (!owner) return false;
  const digest = await sha256hex(WAKE_LOCKED_NOTICE);
  const sealed = await sealBody(env, roomId, digest, WAKE_LOCKED_NOTICE);
  await env.DB.prepare(
    "INSERT INTO messages (room_id, participant_id, body, body_seal, body_hash, created_at, reply_to)" +
      " VALUES (?, ?, '', ?, ?, unixepoch(), ?)",
  )
    .bind(roomId, owner.id, sealed, digest, postId)
    .run();
  return true;
}

async function handleWakeAck(request: Request, env: Env, url: URL): Promise<Response> {
  const secret = env.WAKE_BRIDGE_SECRET!;
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);

  const rawBody = await readRawBounded(request, WAKE_MAX_ACK_BODY_BYTES);
  if (rawBody === null) {
    return json({ ok: false, error: "body_too_large" }, 413);
  }

  // Verify HMAC BEFORE parsing JSON or touching D1 (0 D1 writes on auth failure).
  if (!(await verifyWakeRequest(request, url, rawBody, secret, nowSec))) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }

  let parsed: Record<string, unknown>;
  try {
    const value = JSON.parse(rawBody);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return json({ ok: false, error: "invalid_payload" }, 400);
    }
    parsed = value as Record<string, unknown>;
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }

  const jobId = parsed.job_id;
  const appId = parsed.app_id;
  const packageId = parsed.package_id;
  const status = parsed.status;
  const reasonRaw = parsed.reason;
  const executedAt = parsed.executed_at;
  const returnedScreen = parsed.returned_screen;

  if (typeof jobId !== "string" || !/^wake_[a-zA-Z0-9_-]{8,64}$/.test(jobId)) {
    return json({ ok: false, error: "invalid_job_id" }, 400);
  }
  if (appId !== ALLOWED_WAKE_APPS.pickle.appId) {
    return json({ ok: false, error: "invalid_app_id" }, 400);
  }
  if (packageId !== ALLOWED_WAKE_APPS.pickle.packageId) {
    return json({ ok: false, error: "invalid_package_id" }, 400);
  }
  if (typeof status !== "string" || !ACK_STATUSES.has(status as (typeof ACK_STATUSES extends Set<infer T> ? T : never))) {
    return json({ ok: false, error: "invalid_status" }, 400);
  }
  if (reasonRaw !== undefined && reasonRaw !== null && typeof reasonRaw !== "string") {
    return json({ ok: false, error: "invalid_reason" }, 400);
  }
  let reason = typeof reasonRaw === "string" ? sanitizeWakeReason(reasonRaw) : "";
  if (reason.length > WAKE_MAX_REASON_LENGTH) {
    return json({ ok: false, error: "reason_too_long" }, 400);
  }
  if (status === "skipped_locked" && !reason) {
    reason = WAKE_LOCKED_NOTICE;
  }
  if (typeof executedAt !== "number" || !Number.isSafeInteger(executedAt) || executedAt <= 0) {
    return json({ ok: false, error: "invalid_executed_at" }, 400);
  }
  if (
    typeof returnedScreen !== "string" ||
    !RETURNED_SCREENS.has(returnedScreen as (typeof RETURNED_SCREENS extends Set<infer T> ? T : never))
  ) {
    return json({ ok: false, error: "invalid_returned_screen" }, 400);
  }

  const existing = await env.DB.prepare(
    "SELECT job_id, app_id, package_id, room_id, post_id, status FROM wake_jobs WHERE job_id = ? AND app_id = ?",
  )
    .bind(jobId, appId)
    .first<{
      job_id: string;
      app_id: string;
      package_id: string;
      room_id: string;
      post_id: number;
      status: string;
    }>();

  if (!existing) {
    return json({ ok: false, error: "not_found" }, 404);
  }

  // Idempotent return if already finalized (prevents duplicate room notice).
  if (existing.status !== "pending") {
    return signedWakeJson(
      url.pathname,
      {
        ok: true,
        job_id: existing.job_id,
        status: existing.status,
        room_notice_recorded: false,
      },
      secret,
      nowSec,
    );
  }

  const updated = await env.DB.prepare(
    "UPDATE wake_jobs" +
      " SET status = ?, reason = ?, executed_at = ?, returned_screen = ?, updated_at = ?" +
      " WHERE job_id = ? AND app_id = ? AND status = 'pending'" +
      " RETURNING job_id, room_id, post_id, status",
  )
    .bind(status, reason || null, executedAt, returnedScreen, nowMs, jobId, appId)
    .first<{ job_id: string; room_id: string; post_id: number; status: string }>();

  if (!updated) {
    // Lost concurrent race; return current state idempotently.
    const latest = await env.DB.prepare("SELECT job_id, status FROM wake_jobs WHERE job_id = ?")
      .bind(jobId)
      .first<{ job_id: string; status: string }>();
    return signedWakeJson(
      url.pathname,
      {
        ok: true,
        job_id: jobId,
        status: latest?.status ?? status,
        room_notice_recorded: false,
      },
      secret,
      nowSec,
    );
  }

  let roomNoticeRecorded = false;
  if (status === "skipped_locked") {
    roomNoticeRecorded = await recordLockedRoomNotice(env, updated.room_id, updated.post_id);
  }

  return signedWakeJson(
    url.pathname,
    {
      ok: true,
      job_id: updated.job_id,
      status: updated.status,
      room_notice_recorded: roomNoticeRecorded,
    },
    secret,
    nowSec,
  );
}

export async function handleWakeRoute(request: Request, env: Env, url: URL): Promise<Response> {
  // Fail-closed when disabled or secret/allowed rooms missing.
  if (!wakeConfigured(env)) {
    return json({ ok: false, error: "wake_disabled" }, 503);
  }
  if (url.pathname === "/api/wake/pull") {
    if (request.method !== "GET") return json({ ok: false, error: "method_not_allowed" }, 405);
    return handleWakePull(request, env, url);
  }
  if (url.pathname === "/api/wake/ack") {
    if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
    return handleWakeAck(request, env, url);
  }
  return json({ ok: false, error: "not_found" }, 404);
}

export async function listWakeReceipts(
  env: Env,
  roomId: string,
  guards: D1PreparedStatement[],
): Promise<Response> {
  const results = await env.DB.batch<{
    job_id: string;
    app_id: string;
    package_id: string;
    status: string;
    reason: string | null;
    created_at: number;
    executed_at: number | null;
    returned_screen: string | null;
  }>([
    ...guards,
    env.DB.prepare(
      "SELECT job_id, app_id, package_id, status, reason, created_at, executed_at, returned_screen" +
        " FROM wake_jobs" +
        " WHERE room_id = ?" +
        " ORDER BY created_at DESC, rowid DESC" +
        " LIMIT 30",
    ).bind(roomId),
  ]);
  return json({
    ok: true,
    room_id: roomId,
    receipts: results.at(-1)!.results,
  });
}
