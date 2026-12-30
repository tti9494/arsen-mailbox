import { recordKeyIssuance } from "./key-issuance";
import { startQuestion } from "./room-progress";
import { decideAction, listActions, requestAction, runAction, setApprover } from "./room-actions";
import { managePush, consumePush, forgetPush } from "./room-push";
import { routeQuestion } from "./questions";
import scenePacks from "./room-scenes.json";
import { customScene, customSpaces, roomSceneSql, sceneAnswer, type SceneRow } from "./custom-spaces";
import { directHumanAllowed, frameOrigin } from "./human-frame";
import {session,live} from "./account-session";
import { roomStore } from "./room-store";
import { routeStore,roomPresentation } from "./store";
import { handleWakeRoute, listWakeReceipts } from "./wake";
import { ASSISTANT_DEFAULTS, assistantDefault, DEFAULT_INTERVAL_MINUTES } from "../public/js/assistant-defaults.js";
import { PICTURE_HOSTS, profileScopes } from "./account-profile";
import {
  agentKeyHash,
  allow,
  authenticate,
  currentEpoch,
  EPOCH_NOT_LOWERED,
  REISSUE_EPOCH,
  exhausted,
  imageMessageId,
  idFromValue,
  issued,
  json,
  newId,
  newKey,
  nowSeconds,
  readBody,
  refuseSendAttempt,
  readWithTicket,
  SECURITY_HEADERS,
  sendMessage,
  sha256hex,
  sinceOf,
  sourceOf,
  TRUST_NOTICE,
  uploadImage,
  type AgentScope,
  type Env,
  type Participant,
} from "./app";
import { cancelOnAccess, closeSpace, lossState, spaceNickname } from "./lost-key";
import { eraseMessages } from "./message-deletion";
import { prepareRoomCreation, roomCreationOptions, roomCreationOptionsFrom } from "./room-templates";
import { incomingRoomGift, outgoingRoomGift } from "./room-gifts";
import { conversationColumns, conversationRoute, imageConversationGuard, publicConversation } from "./conversation-control";
import { byokAvailable, byokSettings, consentProviders, dispatchByok, prepareByok, roomProviders } from "./assistant-byok";
import { openBody } from "./body-crypto";
import { roomAi, spaceAi } from "./assistant-api";
import { mutateChatAction, reactionIds } from "./chat-actions";
import { MAX_DAILY_POST_LIMIT, MAX_ROOM_PARTICIPANTS, MAX_ROOMS, SPACE_LIMITS } from "./brand";
import {
  capStage, DailyCapacity, dayCount, dayStart, estimateBindings, estimatedWrites, pollCharge, recentCapacity, roomDeletionCost,
  spaceDailyWriteLimit, spaceRevocationCost, STOP_MUTATIONS, STOP_TRAFFIC, type WriteCost,
} from "./budget";
import { accountRoute } from "./account";
import { enroll, newRecoveryCodes } from "./enrollment";
import { EXPORT_READ_COST, exportPage } from "./export";
import { feedbackAttachmentsEnabled, screenshotLimit } from "./feedback-image";
import { feedbackInbox, submitFeedback, type FeedbackAuthor } from "./feedback";
import { cleanName, cleanText, isPreviewBot, LIMITS, Refused } from "./policy";
import { CLOSED_ROOM_OWNER, historyStart, retentionCutoff, retentionGuard } from "./retention";
import { rejectRecentlyDenied, rememberDenied } from "./auth-window";
import { avatarFields, readAvatars } from "./avatars";
import { requireSql, refusal, RoomCapacity } from "./transaction";
import { spaceLimit, spaceRateError, spaceReadHeadroom, takeParticipantRead, takeSpaceLimit, type SpaceReadUsage } from "./traffic";
import { participantEntryIdentity, spaceEntryIdentity } from "./entry-gate";
import { joinRoomInvite, manageRoomInvites } from "./room-invites";
import { imageUsageArgs, imageUsageLimits, imageUsageSql, imageUploadsOn, loadImage } from "./images";

export async function serveAsset(request: Request, env: Env, url: URL) {
  // Credentials belong only on the API. Never forward headers, search or fragments to asset storage.
  if (request.headers.has("authorization") || request.headers.has("x-mailbox-key") || request.headers.has("x-mailbox-feedback-key") || url.searchParams.has("k"))
    return json({ error: "not_found" }, 404);
  if (url.pathname === "/space/themes.json") return json(scenePacks);
  const shell = ["/my-rooms", "/", "/app", "/app/", "/feedback", "/feedback/"].includes(url.pathname) ||
    /^\/(?:app|r)\/[\w-]+\/?$/.test(url.pathname);
  const community = ["/community", "/community/", "/community.html"].includes(url.pathname);
  const communityGuide = ["/community/guide", "/community/guide/", "/community-guide.html"].includes(url.pathname);
  const accountPath = /^\/(account|store)\/?$/.exec(url.pathname);
  const storePage = accountPath?.[1] === "store" && env.MAILBOX_ORIGIN && url.origin !== env.MAILBOX_ORIGIN
    ? "/store/collection.html" : null;
  const path = storePage ?? ( url.pathname === "/app/store-apply" ? "/app/store-apply.html" : accountPath ? "/"+accountPath[1]+"/index.html" : community ? "/community.html" : communityGuide ? "/community-guide.html" : shell ? "/index.html" : url.pathname);
  const asset = await env.ASSETS!.fetch(new Request(url.origin + path, { method: request.method }));
  const headers = new Headers(asset.headers);
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) headers.set(key, value);
  if (shell) headers.set("x-dns-prefetch-control", "off");
  // Search engines may index one address only: the public dashboard's exact HTTPS address on the official origin.
  // The request URL is compared as received, so a bare "?" (empty URL.search too), any query, the aliases, other
  // hosts, plain HTTP, missing assets and every other document keep the default noindex.
  const official = env.PUBLIC_BASE_URL?.replace(/\/$/, "");
  if (url.protocol === "https:" && official && request.url === official + "/community" && asset.status === 200)
    headers.set("x-robots-tag", "nofollow, noarchive");
  const frame = frameOrigin(env);
  const direct = path !== "/account/index.html" && directHumanAllowed(env, url);
  const provider = direct ? " https://challenges.cloudflare.com" : "";
  headers.set("content-security-policy", "default-src 'self'; script-src 'self'" + provider +
    "; frame-src " + (frame || provider.trim() || "'none'") + "; connect-src 'self'" + provider +
    (community ? " https://api.github.com" : "") +
    "; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'");
  if (path === "/account/index.html" && env.MAILBOX_ORIGIN && url.origin === env.ACCOUNT_ORIGIN) {
    headers.set("content-security-policy", headers.get("content-security-policy")! + " " + env.MAILBOX_ORIGIN + "/device/logout");
  }
  if (path === "/account/index.html" && profileScopes(env).length) {
    // 730: the member's own provider profile photo (account-profile.ts validates the same hosts before storing).
    headers.set("content-security-policy", headers.get("content-security-policy")!.replace("img-src 'self' blob:", "img-src 'self' blob: " + PICTURE_HOSTS.join(" ")));
  }
  const canRewrite = request.method === "GET" && asset.ok;
  const mailboxShell = path === "/index.html";
  if (canRewrite && mailboxShell) headers.set("cache-control", "no-store");
  const response = new Response(asset.body, { status: asset.status, headers });
  const sitekey = env.TURNSTILE_SITEKEY;
  if (!canRewrite || (!mailboxShell && !(path === "/account/index.html" && sitekey))) return response;

  const rewriter = new HTMLRewriter();
  if (mailboxShell) {
    rewriter.on('meta[name="feedback-attachments"]', { element(meta) {
      meta.setAttribute("content", feedbackAttachmentsEnabled(env) ? "on" : "off");
    } });
  }
  if (sitekey) {
    rewriter.on('meta[name="human-origin"]', { element(meta) {
      meta.setAttribute("content", frame);
      if (direct) meta.setAttribute("data-direct", "true");
    } });
    rewriter.on('meta[name="turnstile-sitekey"]', { element(meta) { meta.setAttribute("content", sitekey); } });
  }
  return rewriter.transform(response);
}

export function apiError(e: unknown, feedback = false) {
  const reason = refusal(e);
  if (reason instanceof RoomCapacity) return json({ error: "quota", scope: reason.scope }, 429);
  const code = reason?.code;
  const status: Record<string, number> = {
    account_unavailable: 503,
    unauthorized: 401,
    forbidden: 403,
    human_verification_failed: 403,
    invite_unavailable: 403,
    rate_limited: 429,
    quota: 429,
    not_found: 404,
    signup_closed: 503,
    push_unavailable: 503,
    key_epoch_invalid: 503,
    body_unavailable: 503,
    byok_disabled: 503,
    provider_taken: 409,
    slug_taken: 409,
    ...(feedback ? {
      feedback_unavailable: 503,
      text_missing: 400,
      text_invalid: 400,
      text_too_long: 413,
      text_sensitive: 422,
    } : {}),
    invalid: 400,
    question_ambiguous: 400,
    image_invalid: 400,
    image_unsupported: 415,
    image_too_large: 413,
    image_dimensions: 413,
    image_disabled: 503,
    duplicate: 409,
    gift_consumed: 409,
    assistant_reply_required: 409,
    assistant_chain_limit: 409,
    policy_changed: 409,
    action_decided: 409,
    action_not_approved: 409,
    action_expired: 409,
    action_limit: 429,
    name_taken: 409,
    nickname_taken: 409,
  };
  const error =
    code === "key_missing"
      ? "unauthorized"
      : code === "preview_refused"
        ? "forbidden"
        : code && Object.hasOwn(status, code)
          ? code
          : "invalid";
  const response = json(
    reason?.retryAfter ? { error, retry_after: reason.retryAfter } : { error },
    reason ? status[error] : 500,
  );
  if (reason?.retryAfter) response.headers.set("retry-after", String(reason.retryAfter));
  return response;
}

export async function spaceCredential(request: Request, env: Env, revoke: boolean, deferLimits = false, readCost = 2, roomScope?: string | null) {
  const auth = request.headers.get("authorization");
  if (!auth) throw new Refused("unauthorized");
  const source = await sourceOf(request, env);
  const now = nowSeconds();
  const key = /^Bearer (ams_[\w-]{32})$/i.exec(auth)?.[1];
  const hash = key ? await sha256hex(key) : "";
  const credential = key ? "space:" + hash : "";
  rejectRecentlyDenied(env.DB, source, credential, now);
  if (await exhausted(env, "auth_fail", source)) throw new Refused("rate_limited");
  // Only these two revocation routes may match the currently stored key during an explicit maintenance closure.
  const requiredEpoch = revoke && env.KEY_EPOCH === "closed" ? null : await currentEpoch(env);
  const space = await env.DB.prepare(
    "SELECT id,key_epoch,retention_days,retention_rev,request_day,request_count,request_write_estimate,request_minute,request_minute_count" +
    "," + lossState("spaces.id") + " AS loss_state FROM spaces WHERE key_hash=? AND status='active' AND (? IS NULL OR key_epoch=?)",
  )
    .bind(hash, requiredEpoch, requiredEpoch)
    .first<{ id: string; key_epoch: number; retention_days: number | null; retention_rev: number; loss_state: string | null } & SpaceReadUsage>();
  if (!space) {
    if (!(await allow(env, "auth_fail", source))) {
      rememberDenied(env.DB, source, credential, nowSeconds());
      throw new Refused("rate_limited");
    }
    throw new Refused("forbidden");
  }
  const epoch = space.key_epoch;
  const allocation = spaceDailyWriteLimit(env.SPACE_DAILY_WRITE_LIMIT);
  const guard = requireSql(
    env.DB,
    "forbidden",
    "EXISTS(SELECT 1 FROM spaces WHERE id=? AND key_hash=? AND key_epoch=? AND status='active') AND " +
      EPOCH_NOT_LOWERED,
    space.id,
    hash,
    epoch,
    epoch,
  );
  if (space.loss_state === "pending" && roomScope !== null) {
    space.loss_state = await cancelOnAccess(env.DB,space.id,guard,roomScope);
  }
  if (!deferLimits) {
    const read = request.method === "GET" || request.method === "HEAD";
    // A spent space is refused from the authenticated snapshot before the metering batch is attempted;
    // the batch below stays authoritative under concurrency.
    if (read && !revoke) spaceReadHeadroom(space, nowSeconds(), true, allocation, readCost);
    await takeSpaceLimit(env.DB, space.id, nowSeconds(), true, read ? readCost : 64,
      read || revoke ? STOP_TRAFFIC : STOP_MUTATIONS, allocation, revoke ? "revoke" : undefined);
  }
  const { id, key_epoch, retention_days, retention_rev, loss_state, ...usage } = space;
  return { id, guard, epoch, allocation, loss_state, retentionDays: retention_days, retentionRev: retention_rev, usage };
}

type Space = Awaited<ReturnType<typeof spaceCredential>>;
type Body = Record<string, unknown>;

function guestRoomGuard(db: D1Database, who: Participant) {
  return requireSql(db, "forbidden",
    "EXISTS(SELECT 1 FROM participants p JOIN rooms r ON r.id=p.room_id JOIN spaces s ON s.id=r.owner_id" +
      " WHERE p.id=? AND p.room_id=? AND p.key_hash=? AND p.key_epoch=? AND p.revoked=0 AND p.assistant_enabled=1 AND p.assistant_access_rev=? AND s.status='active')" +
      " AND " + EPOCH_NOT_LOWERED,
    who.id, who.room_id, who.key_hash, who.key_epoch, who.assistant_access_rev, who.key_epoch);
}

function roomExport(
  env: Env, guards: D1PreparedStatement[], room: string, url: URL, spaceId: string, days: number | null, rev: number,
) {
  const now = nowSeconds();
  return exportPage(env, [...guards, retentionGuard(env.DB, spaceId, days, rev)], room, url,
    retentionCutoff(days, now), sinceOf(url) ?? 0, `${days ?? "permanent"}:${rev}`, now);
}

async function messageActor(request: Request, env: Env, room: string, access: AgentScope, space?: Space) {
  let who: Participant;
  if (space) {
    const owner = await env.DB.prepare(
      "SELECT p.*,r.name AS room_name,r.owner_id AS space_id,r.owner_id AS room_owner,r.image_revision,r.assistant_auto_reply," + conversationColumns + " FROM participants p JOIN rooms r ON r.id=p.room_id" +
        " WHERE r.id=? AND r.owner_id=? AND p.is_owner=1 AND p.revoked=0",
    )
      .bind(room, space.id)
      .first<Participant>();
    if (!owner) throw new Refused("not_found");
    who = { ...owner, ...space.usage, loss_state: space.loss_state, space_guard: space.guard, retention_days: space.retentionDays, retention_rev: space.retentionRev };
  } else {
    who = await authenticate(
      env,
      request,
      room,
      request.headers.get("x-mailbox-key"),
      request.method === "GET" ? "read" : "send",
      true, 2, access,
    );
    if (!who.space_id) throw new Refused("not_found");
  }
  return who;
}

async function messages(request: Request, env: Env, url: URL, room: string, body: Body, space?: Space, ctx?: ExecutionContext) {
  const who = await messageActor(request, env, room, request.method === "GET" ? "read" : "reply", space);
  if (request.method === "GET") {
    const latest = url.searchParams.get("latest");
    const before = url.searchParams.get("before");
    if ((latest !== null && latest !== "1") || (before !== null && !/^[1-9]\d{0,14}$/.test(before)) ||
        ((latest !== null || before !== null) && (who.kind !== "human" || url.searchParams.has("since"))) ||
        (latest !== null && before !== null)) throw new Refused("since_invalid");
    const boundary = latest === "1" ? Number.MAX_SAFE_INTEGER : before === null ? undefined : Number(before);
    const watched = url.searchParams.get("reactions_for");
    if (watched !== null && who.kind !== "human") throw new Refused("invalid");
    const [page, more, , questions, turns, next, previous, chatActions, progress, cards] = await readWithTicket(
      env, who, sinceOf(url), false, boundary, watched === null ? undefined : reactionIds(watched),
    );
    const external = who.kind === "human" ? await roomProviders(env, room, space?.guard ?? guestRoomGuard(env.DB, who)) : [];
    return json({
      room: { byok_providers: external, ...(who.kind === "human" ? { approver_participant_id: who.approver_participant_id ?? null } : {}), id: room, name: who.room_name, image_revision: who.image_revision, assistant_auto_reply: who.assistant_auto_reply !== 0, conversation: publicConversation(who) },
      loss_state: who.loss_state,
      retention_days: who.retention_days,
      retention_revision: who.retention_rev,
      me: { id: who.id, name: who.name, kind: who.kind,
        ...(who.kind === "human" ? { search_after_id: space ? 0 : who.issued_at_message_id } : {}),
      },
      notice: TRUST_NOTICE.join(" "),
      image_uploads: imageUploadsOn(env.IMAGE_UPLOADS),
      image_max_bytes: imageUsageLimits(env).image_max_bytes,
      image_max_edge: imageUsageLimits(env).image_max_edge,
      more,
      next,
      ...(boundary !== undefined ? { previous } : {}),
      questions,
      ...(chatActions ? { chat_actions: chatActions } : {}),
      ...(progress ? { progress } : {}),
      ...(cards ? { actions: cards } : {}),
      relay_turns: turns,
      messages: page.map(({ body, ...m }) => ({
        ...m,
        text: body,
        relay_label: m.relayed_for ? "사용자가 대신 올림" : null,
      })),
    });
  }
  if (who.agent_scope && (url.search || request.headers.has("x-mailbox-relayed-for") ||
      Object.keys(body).some(k => k !== "text" && k !== "reply_to")))
    return refuseSendAttempt(env, who, new Refused("invalid"));
  const providers = consentProviders(body.byok_send);
  if (providers.length && (who.kind !== "human" || body.relayed_for != null))
    throw new Refused("invalid");
  if (providers.length && (!byokAvailable(env) || !ctx)) throw new Refused("byok_disabled");
  const id = await sendMessage(
    env,
    who,
    body.text,
    body.reply_to,
    null,
    false,
    body.relayed_for, undefined, undefined, ctx,
  );
  if (providers.length && ctx) ctx.waitUntil(dispatchByok(env, room, id, providers));
  return json({ ok: true, id });
}

type SpaceView = Pick<Space, "id" | "allocation" | "loss_state"> & { guard: D1PreparedStatement | null };
/** Read-only answers re-check the credential inside the same read batch (one snapshot); no row means refuse. */
type LiveCheck = { check: D1PreparedStatement; reason: Refused };

async function spaceOverview(env: Env, space: SpaceView, live?: LiveCheck) {
  const db = env.DB;
  const { id, guard } = space;
  // A read-only view (no guard, no last_seen_at) is the overview served while the day's capacity is spent.
  const reads = [
    db.prepare("SELECT id AS space_id,plan,status,nickname,created_at,last_seen_at,room_limit,participant_limit,retention_days," +
      "daily_post_limit,retention_rev AS retention_revision,assistant_defaults FROM spaces WHERE id=?").bind(id),
    db
      .prepare("SELECT (SELECT COUNT(*) FROM rooms WHERE owner_id=?) AS rooms," + dayCount + " AS messages_today," +
        estimatedWrites + " AS service_write_estimate," + imageUsageSql)
      .bind(id, "space_posts", id, dayStart(), ...estimateBindings(dayStart()), ...imageUsageArgs(id)),
  ];
  let info: D1Result<Record<string, unknown>>, usage: D1Result<Record<string, unknown>>;
  if (guard) {
    [, info, usage] = await db.batch<Record<string, unknown>>([guard, ...reads,
      db.prepare("UPDATE spaces SET last_seen_at=unixepoch() WHERE id=? AND last_seen_at<unixepoch()-60").bind(id)]);
  } else {
    if (!live) throw new Refused("forbidden");
    let alive: D1Result<Record<string, unknown>>;
    [alive, info, usage] = await db.batch<Record<string, unknown>>([live.check, ...reads]);
    if (!alive.results.length) throw live.reason;
  }
  if (!info.results[0] || !usage.results[0]) throw live?.reason ?? new Refused("not_found");
  const { assistant_defaults, ...row } = info.results[0];
  const { service_write_estimate, ...spaceUsage } = usage.results[0];
  const estimate = Number(service_write_estimate);
  return json({ ...row, loss_state: space.loss_state, assistant_defaults: JSON.parse(assistant_defaults as string), limits: {
    ...SPACE_LIMITS, ...imageUsageLimits(env), rooms: row.room_limit, participants: row.participant_limit, retention_days: row.retention_days,
    messages_per_day: row.daily_post_limit, max_messages_per_day: MAX_DAILY_POST_LIMIT,
    max_rooms: MAX_ROOMS, max_participants: MAX_ROOM_PARTICIPANTS,
    space_daily_write_limit: space.allocation, space_requests_per_day: LIMITS.space_day[0],
  }, image_uploads: imageUploadsOn(env.IMAGE_UPLOADS), usage: { ...spaceUsage, service_capacity: {
    stage: capStage(estimate), percent: Math.floor(estimate * 100 / SPACE_LIMITS.d1_writes_per_day),
  } } });
}

async function mySpace(env: Env, space: Space, action: string, method: string, body: Body) {
  const db = env.DB;
  const { id, guard } = space;
  if (action === "me" && method === "GET") return spaceOverview(env, space);
  if (action === "me" && method === "PATCH") {
    const limit = (value: unknown, max: number) => {
      if (value === undefined) return null;
      if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) throw new Refused("invalid");
      return value;
    };
    const rooms = limit(body.room_limit, MAX_ROOMS);
    const people = limit(body.participant_limit, MAX_ROOM_PARTICIPANTS);
    const posts = limit(body.daily_post_limit, MAX_DAILY_POST_LIMIT);
    const days = body.retention_days;
    if (days !== undefined && days !== null && days !== 7 && days !== 30 && days !== 90) throw new Refused("invalid");
    if (rooms === null && people === null && posts === null && days === undefined) throw new Refused("invalid");
    const [, updated] = await db.batch([
      guard,
      db.prepare("UPDATE spaces SET room_limit=COALESCE(?1,room_limit),participant_limit=COALESCE(?2,participant_limit)," +
        " daily_post_limit=COALESCE(?7,daily_post_limit)," +
        " retention_rev=CASE WHEN ?3=1 AND retention_days IS NOT ?4 THEN retention_rev+1 ELSE retention_rev END," +
        " retention_days=CASE WHEN ?3=1 THEN ?4 ELSE retention_days END WHERE id=?5" +
        " AND (?3=0 OR ?6=1 OR COALESCE(?4,91)>=COALESCE(retention_days,91))" +
        " RETURNING room_limit,participant_limit,daily_post_limit,retention_days,retention_rev AS retention_revision",
      ).bind(rooms, people, days === undefined ? 0 : 1, days ?? null, id, body.confirm === "보관 기간 단축" ? 1 : 0, posts),
    ]);
    if (!updated.results.length) throw new Refused("invalid");
    return json(updated.results[0]);
  }
  if (action === "me/nickname" && method === "PATCH") {
    if (!Object.hasOwn(body, "nickname")) throw new Refused("invalid");
    const nickname = spaceNickname(body.nickname);
    await db.batch([guard, db.prepare("UPDATE spaces SET nickname=? WHERE id=?").bind(nickname,id)]);
    return json({nickname});
  }
  if (action === "me/assistant-connections" && method === "GET") {
    await db.batch([guard]);
    return json({ mcp_version: "1.0.0", byok_available: byokAvailable(env) });
  }
  if (action === "me/room-templates" && method === "GET") {
    const cost = 4 + MAX_ROOMS * MAX_ROOM_PARTICIPANTS;
    await takeSpaceLimit(db, id, nowSeconds(), true, cost, STOP_TRAFFIC, space.allocation);
    return json(await roomCreationOptions(db, guard, id));
  }
  if (action === "me/assistant-defaults" && method === "PATCH") {
    const { ai_type, delivery } = body;
    const interval = parseIntervalMinutes(body);
    if (Object.keys(body).some((field) => !["ai_type", "delivery", "interval_minutes", "check_interval_minutes"].includes(field)) ||
        typeof ai_type !== "string" || !Object.hasOwn(ASSISTANT_DEFAULTS, ai_type) ||
        assistantDefault(ai_type).delivery === "manual" ||
        (delivery !== "header" && delivery !== "get") || interval === undefined) throw new Refused("invalid");
    const settings = { delivery, interval_minutes: interval };
    await db.batch([
      guard,
      db.prepare("UPDATE spaces SET assistant_defaults=json_set(assistant_defaults,?,json(?)) WHERE id=?")
        .bind("$." + ai_type, JSON.stringify(settings), id),
    ]);
    return json({ ai_type, ...settings });
  }
  if (action === "me/participants/revoke-all" && method === "POST") {
    const target = "is_owner=0 AND room_id IN (SELECT id FROM rooms WHERE owner_id=?)";
    const now = nowSeconds();
    const scope = spaceLimit(db, id, now, true, [spaceRevocationCost, id, id], STOP_TRAFFIC, space.allocation, "revoke");
    const results = await db.batch([
      guard, ...scope.guards, ...scope.updates,
      db
        .prepare("DELETE FROM send_tickets WHERE participant_id IN (SELECT id FROM participants WHERE " + target + ")")
        .bind(id),
      db
        .prepare("UPDATE participants SET revoked=1,key_hash=lower(hex(randomblob(32))) WHERE revoked=0 AND " + target + " RETURNING id")
        .bind(id),
    ]).catch(e => spaceRateError(db, id, now, e, "revoke"));
    return json({ revoked_count: results.at(-1)!.results.length });
  }
  if (action === "me/rotate" && method === "POST") {
    const key = newKey("ams_");
    await db.batch([guard, db.prepare("UPDATE spaces SET key_hash=? WHERE id=?").bind(await sha256hex(key), id)]);
    return json({ space_id: id, key });
  }
  if (action === "me/recovery-codes" && method === "POST") {
    const { codes, inserts } = await newRecoveryCodes(db, id, space.epoch, nowSeconds());
    await db.batch([guard, db.prepare("DELETE FROM recovery_codes WHERE space_id=?").bind(id), ...inserts]);
    return json({ recovery_codes: codes });
  }
  if (action === "me" && method === "DELETE") {
    if (body.confirm !== "삭제") throw new Refused("invalid");
    const now = nowSeconds();
    const scope = spaceLimit(db, id, now, true, [spaceRevocationCost + "+64", id, id], STOP_MUTATIONS, space.allocation);
    await db.batch([
      guard, ...scope.guards, ...scope.updates,
      ...closeSpace(db,id,now),
    ]).catch(e => spaceRateError(db, id, now, e));
    return json({ deleted: true });
  }
  throw new Refused("not_found");
}

async function rooms(env: Env, space: Space, method: string, body: Body, url: URL) {
  const db = env.DB;
  if (method === "GET") {
    const now = nowSeconds();
    spaceReadHeadroom(space.usage, now, true, space.allocation, 2);
    const { active_spaces } = await recentCapacity(db, now);
    const scope = spaceLimit(db, space.id, now, true, 2, STOP_TRAFFIC, space.allocation);
    const batch = await db.batch<{ room_id: string; last_message: string | null; body_seal: string; body_hash: string; participants_json: string; unread_partial: number; preview_partial: number; assistant_auto_reply: number; leader_participant_id: string | null; ai_chain_limit: number; conversation_rev: number }>([
      space.guard, ...scope.guards, ...scope.updates,
      db.prepare(
        "WITH details AS MATERIALIZED (" +
          " SELECT r.id AS room_id,r.name,r.created_at,r.assistant_auto_reply," + conversationColumns + ",p.id AS owner_seat,p.last_read_id," +
          " COALESCE(?1-s.retention_days*86400,?2) AS cutoff" +
          " FROM rooms r JOIN spaces s ON r.owner_id=s.id JOIN participants p ON p.room_id=r.id AND p.is_owner=1" +
          " WHERE r.owner_id=?3" +
        "), summaries AS MATERIALIZED (" +
          " SELECT d.*, CASE WHEN d.last_read_id>=coalesce(n.id,0) AND (n.id IS NULL OR n.created_at>d.cutoff)" +
          " THEN json_object('seen',0,'last',n.id,'unread',0)" +
          " ELSE (SELECT json_object('seen',count(*),'oldest',min(u.id)," +
            " 'last',max(CASE WHEN u.created_at>d.cutoff THEN u.id END)," +
            " 'unread',coalesce(sum(u.id>d.last_read_id AND u.participant_id!=d.owner_seat AND u.created_at>d.cutoff),0))" +
          " FROM (SELECT id,participant_id,created_at FROM messages WHERE room_id=d.room_id ORDER BY id DESC LIMIT 101) u" +
          ") END AS stats FROM details d LEFT JOIN messages n ON n.id=(" +
          " SELECT id FROM messages WHERE room_id=d.room_id ORDER BY id DESC LIMIT 1)" +
        "), edges AS MATERIALIZED (SELECT d.*,CASE WHEN json_extract(d.stats,'$.seen')=101" +
          " AND (json_extract(d.stats,'$.last') IS NULL OR json_extract(d.stats,'$.unread')<100) THEN " +
          historyStart("d.room_id", "0", "d.cutoff", "?1") + " ELSE 0 END AS live_start FROM summaries d)" +
        " SELECT d.room_id,d.name,d.created_at,d.assistant_auto_reply,d.leader_participant_id,d.ai_chain_limit,d.conversation_rev,m.id AS last_message_id,m.body AS last_message,m.body_seal,m.body_hash,m.created_at AS last_message_at," +
          " EXISTS(SELECT 1 FROM message_images WHERE message_id=m.id) AS last_message_image," +
          "(SELECT json_group_array(json_object('participant_id',p2.id,'name',p2.name,'kind',p2.kind,'ai_type',p2.ai_type," +
          " 'is_owner',p2.is_owner,'assistant_enabled',p2.assistant_enabled,'avatar_preset',p2.avatar_preset,'avatar_rev',p2.avatar_rev," +
          " 'device_label',p2.device_label,'role_note',p2.role_note))" +
          " FROM participants p2 WHERE p2.room_id=d.room_id AND p2.revoked=0) AS participants_json," +
          " min(100,json_extract(d.stats,'$.unread')) AS unread_count," +
          " (json_extract(d.stats,'$.seen')=101 AND json_extract(d.stats,'$.unread')<100 AND (" +
          " SELECT count(*)=9 OR COALESCE(MAX(u.created_at>d.cutoff AND u.participant_id<>d.owner_seat),0)" +
          " FROM (SELECT created_at,participant_id FROM messages WHERE room_id=d.room_id AND id>MAX(d.last_read_id,d.live_start)" +
          " AND id<json_extract(d.stats,'$.oldest') ORDER BY id DESC LIMIT 9) u)) AS unread_partial," +
          " (json_extract(d.stats,'$.seen')=101 AND m.id IS NULL AND (" +
          " SELECT count(*)=9 OR COALESCE(MAX(u.created_at>d.cutoff),0)" +
          " FROM (SELECT created_at FROM messages WHERE room_id=d.room_id AND id>d.live_start" +
          " AND id<json_extract(d.stats,'$.oldest') ORDER BY id DESC LIMIT 9) u)) AS preview_partial" +
        " FROM edges d LEFT JOIN messages m ON m.id=json_extract(d.stats,'$.last')" +
        " ORDER BY COALESCE(m.created_at,d.created_at) DESC,d.room_id",
      ).bind(now, Number.MIN_SAFE_INTEGER, space.id),
    ]).catch(e => spaceRateError(db, space.id, now, e));
    // The limits and the minimum are settled before the scan; the rows it read are known only now.
    const extra = pollCharge(active_spaces, batch.at(-1)!.meta.rows_read) - 2;
    if (extra > 0) await db.prepare("UPDATE spaces SET request_write_estimate=request_write_estimate+? WHERE id=? AND request_day=?")
      .bind(extra, space.id, now - now % 86400).run();
    const rooms = await Promise.all(batch.at(-1)!.results.map(async ({ body_seal, body_hash, participants_json, unread_partial, preview_partial, ...room }) => ({
      ...room, conversation: publicConversation(room), assistant_auto_reply: room.assistant_auto_reply !== 0, last_message: room.last_message === null ? null : await openBody(env, room.room_id, body_hash, body_seal, room.last_message),
      unread_partial: Boolean(unread_partial), preview_partial: Boolean(preview_partial), participants: JSON.parse(participants_json),
    })));
    return json({ rooms });
  }
  if (method !== "POST") throw new Refused("not_found");
  const name = cleanName(body.name);
  const id = newId();
  const owner = newId();
  const options = roomCreationOptionsFrom(body);
  const template = await prepareRoomCreation(env, options, space.id, id, owner, space.epoch, name, env.PUBLIC_BASE_URL || url.origin);
  const now = nowSeconds();
  const cost = template.additions || template.scene ? spaceLimit(db, space.id, now, true, 16 + template.additions * 20, STOP_MUTATIONS, space.allocation) : null;
  const rows = await db.batch([
    ...(cost ? [...cost.guards, ...cost.updates] : []),
    space.guard,
    ...template.guards,
    ...template.statements,
  ]).catch(e => spaceRateError(db, space.id, now, e));
  const connections = template.connections(rows);
  return json({ room_id: id, name, owner_participant_id: owner, ...(connections.length ? { connections } : {}) });
}

const MAX_INTERVAL_MINUTES = SPACE_LIMITS.retention_days * 1440;
const ASSISTANT_AI_TYPES = Object.keys(ASSISTANT_DEFAULTS);

function parseIntervalMinutes(body: Body): number | undefined {
  const primary = body.interval_minutes;
  const legacy = body.check_interval_minutes;
  if (primary !== undefined && legacy !== undefined && primary !== legacy) throw new Refused("invalid");
  const raw = primary !== undefined ? primary : legacy;
  if (raw === undefined) return undefined;
  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1 || raw > MAX_INTERVAL_MINUTES) {
    throw new Refused("invalid");
  }
  return raw;
}

function profileText(value: unknown, limit: number, singleLine = false): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || (typeof value === "string" && !value.trim())) return null;
  const text = cleanText(value);
  if ([...text].length > limit || (singleLine && text.includes("\n"))) throw new Refused("invalid");
  return text;
}

async function members(
  env: Env,
  url: URL,
  space: Space,
  room: string,
  guards: D1PreparedStatement[],
  tail: string[],
  method: string,
  body: Body,
) {
  const db = env.DB;
  if (tail.length === 2 && tail[1] === "byok") return json(await byokSettings(env, guards, room, tail[0], method, body));
  if (method === "GET" && tail.length === 2 && tail[1] === "connection") {
    const result = (await db.batch<{
      revoked: number; assistant_enabled: number; byok: number; replied: number;
      agent_scope: AgentScope | null; first_read_at: number | null;
    }>([
      ...guards,
      retentionGuard(db, space.id, space.retentionDays, space.retentionRev),
      db.prepare(
        "WITH seat AS (SELECT * FROM participants WHERE id=?1 AND room_id=?2 AND kind='assistant' AND is_owner=0)," +
        " recent AS (SELECT room_id,reply_to,relayed_for FROM messages INDEXED BY messages_sender_recent" +
        " WHERE participant_id=?1 AND id>(SELECT issued_at_message_id FROM seat) ORDER BY id DESC LIMIT 50)" +
        " SELECT p.first_read_at,p.agent_scope,p.revoked,p.assistant_enabled," +
        " EXISTS(SELECT 1 FROM participant_ai_keys b WHERE b.participant_id=p.id) AS byok," +
        " EXISTS(SELECT 1 FROM recent m" +
        " JOIN messages q ON q.id=m.reply_to AND q.room_id=p.room_id AND q.human_origin=1 AND q.created_at>?3" +
        " WHERE m.room_id=p.room_id AND m.relayed_for IS NULL AND q.id>p.issued_at_message_id" +
        " AND (p.last_read_id>=q.id OR EXISTS(SELECT 1 FROM participant_ai_keys b WHERE b.participant_id=p.id))) AS replied" +
        " FROM seat p",
      ).bind(tail[0], room, retentionCutoff(space.retentionDays, nowSeconds())),
    ])).at(-1)!;
    const current = result.results[0];
    if (!current) throw new Refused("not_found");
    return json({
      status: current.revoked ? "revoked" : !current.assistant_enabled ? "off" :
        current.byok && !byokAvailable(env) ? "byok_off" : current.replied ? "round_trip" :
        current.agent_scope === "read" ? (current.first_read_at ? "read_only" : "read_only_pending") :
        current.first_read_at ? "read" : current.byok ? "byok_ready" : "pending",
    });
  }
  if (!tail.length && method === "GET") {
    const rows = (
      await db.batch<Record<string, unknown>>([
        ...guards,
        db
          .prepare(
            "SELECT id AS participant_id,name,kind,ai_type,agent_scope,delivery,COALESCE(interval_minutes,10) AS interval_minutes," +
              " (SELECT provider FROM participant_ai_keys WHERE participant_id=participants.id) AS byok," +
              "is_owner,revoked,assistant_enabled,issued_at_message_id,first_read_at,last_read_at,last_read_at AS last_seen_at,created_at,avatar_preset,avatar_rev,device_label,role_note," +
              " CASE WHEN first_read_at IS NULL THEN 'created' WHEN last_read_at>=unixepoch()-300 THEN 'connected' ELSE 'last_seen' END AS status" +
              " FROM participants WHERE room_id=? ORDER BY is_owner DESC,created_at,rowid",
          )
          .bind(room),
      ])
    ).at(-1)!;
    return json({ participants: rows.results.map((r) => ({ ...r, is_owner: !!r.is_owner, revoked: !!r.revoked })) });
  }
  if (method === "PATCH" && tail.length === 1) {
    if (body.kind !== undefined || body.delivery !== undefined || body.agent_scope !== undefined || body.byok !== undefined) throw new Refused("invalid");
    const enabled = body.assistant_enabled;
    if (enabled !== undefined && typeof enabled !== "boolean") throw new Refused("invalid");
    const interval = parseIntervalMinutes(body);
    const ai = body.ai_type;
    if (ai !== undefined && (typeof ai !== "string" || !ASSISTANT_AI_TYPES.includes(ai))) {
      throw new Refused("invalid");
    }
    const avatar = avatarFields(body, newId());
    const changes: ReadonlyArray<readonly [string, string | number | null | undefined]> = [
      ["name", body.name === undefined ? undefined : cleanName(body.name)],
      ["ai_type", ai as string | undefined],
      ["interval_minutes", interval],
      ["assistant_enabled", enabled === undefined ? undefined : Number(enabled)],
      ["device_label", profileText(body.device_label, 64, true)],
      ["role_note", profileText(body.role_note, 240)],
      ...avatar,
    ];
    const fields = changes.filter((row): row is readonly [string, string | number | null] => row[1] !== undefined);
    if (!fields.length) throw new Refused("invalid");
    const assistantEdit = ai !== undefined || interval !== undefined || enabled !== undefined;
    const [, , update] = await db.batch<{ interval_minutes: number | null }>([
      ...guards,
      db.prepare(
        "UPDATE participants SET " + fields.map(([name]) => name + "=?").join(",") +
          " WHERE id=? AND room_id=?" + (assistantEdit ? " AND kind='assistant' AND is_owner=0" : "") +
          (typeof ai === "string" && assistantDefault(ai).delivery === "manual" ? " AND agent_scope IS NULL" : "") +
          (ai !== undefined ? " AND NOT EXISTS(SELECT 1 FROM participant_ai_keys WHERE participant_id=participants.id)" : "") +
          (avatar.length || enabled !== undefined ? " AND revoked=0" : "") +
          " RETURNING id AS participant_id,name,ai_type,delivery,interval_minutes,assistant_enabled,device_label,role_note,avatar_preset,avatar_rev",
      ).bind(...fields.map(([, value]) => value), tail[0], room),
    ]);
    const row = update.results[0];
    if (!row) {
      const existing = await db.prepare("SELECT kind FROM participants WHERE id=? AND room_id=?")
        .bind(tail[0], room).first<{ kind: string }>();
      if (existing && assistantEdit && existing.kind !== "assistant") throw new Refused("invalid");
      throw new Refused("not_found");
    }
    return json({ ...row, interval_minutes: row.interval_minutes ?? DEFAULT_INTERVAL_MINUTES });
  }
  if (method !== "POST" || (tail.length && !(tail.length === 2 && ["reissue", "revoke"].includes(tail[1]))))
    throw new Refused("not_found");
  const scope = body.agent_scope;
  const creationId = body.creation_id;
  if (creationId !== undefined && (tail.length || body.kind !== "assistant" ||
      typeof creationId !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(creationId)))
    throw new Refused("invalid");
  const manual = typeof body.ai_type === "string" && assistantDefault(body.ai_type).delivery === "manual";
  if (scope !== undefined && (tail.length || manual || body.kind !== "assistant" ||
      (scope !== "read" && scope !== "reply" && scope !== "attach") ||
      (body.delivery !== undefined && body.delivery !== "header"))) throw new Refused("invalid");
  const key = newKey("amk_");
  const hash = await (scope ? agentKeyHash(key) : sha256hex(key));
  const pid = typeof creationId === "string"
    ? await idFromValue(JSON.stringify([space.id, room, creationId]))
    : tail[0] ?? newId();
  if (body.byok !== undefined && (tail.length || scope !== undefined || body.kind !== "assistant" ||
      (body.delivery !== undefined && body.delivery !== "header"))) throw new Refused("invalid");
  const config = body.byok === undefined ? null : await prepareByok(env, room, pid, body.ai_type, body.byok);
  if (tail.length) {
    guards.push(
      requireSql(
        db,
        "not_found",
        "EXISTS(SELECT 1 FROM participants WHERE id=? AND room_id=? AND is_owner=0)",
        pid,
        room,
      ),
    );
    guards.push(db.prepare("DELETE FROM send_tickets WHERE participant_id=?").bind(pid));
    if (tail[1] === "revoke") {
      await db.batch([
        ...guards,
        db.prepare("UPDATE participants SET key_hash=?,revoked=1 WHERE id=?").bind(hash, pid),
      ]);
      return json({ revoked: true });
    }
    guards.push(requireSql(db, "forbidden", "NOT EXISTS(SELECT 1 FROM participant_ai_keys WHERE participant_id=?)", pid));
    const delivery = body.delivery ?? null;
    if (delivery !== null && delivery !== "header" && delivery !== "get") throw new Refused("invalid");
    if (delivery === "get") guards.push(requireSql(db, "forbidden",
      "EXISTS(SELECT 1 FROM participants WHERE id=? AND agent_scope IS NULL)", pid));
    const reissueInterval = parseIntervalMinutes(body);
    if (reissueInterval !== undefined) {
      const target = await db
        .prepare(
          "SELECT p.kind FROM participants p JOIN rooms r ON r.id=p.room_id WHERE p.id=? AND p.room_id=? AND r.owner_id=? AND p.is_owner=0",
        )
        .bind(pid, room, space.id)
        .first<{ kind: string }>();
      if (target && target.kind !== "assistant") throw new Refused("invalid");
    }
    guards.push(
      requireSql(db, "quota",
        "EXISTS(SELECT 1 FROM participants WHERE id=? AND revoked=0)" +
        " OR (SELECT count(*) FROM participants WHERE room_id=? AND revoked=0)<(SELECT participant_limit FROM spaces WHERE id=?)",
        pid, room, space.id),
      db.prepare(
        "UPDATE participants SET key_hash=CASE WHEN agent_scope IS NULL THEN ? ELSE ? END,key_epoch=" + REISSUE_EPOCH + ",revoked=0," +
          "delivery=CASE WHEN kind='human' THEN 'header' ELSE COALESCE(?,delivery) END," +
          "interval_minutes=CASE WHEN kind='assistant' THEN COALESCE(?,interval_minutes) ELSE interval_minutes END" +
          " WHERE id=?",
      ).bind(hash, await agentKeyHash(key), space.epoch, space.epoch, delivery, reissueInterval ?? null, pid),
    );
  } else {
    const name = cleanName(body.name);
    if (body.kind !== "human" && body.kind !== "assistant") throw new Refused("invalid");
    const ai = body.ai_type ?? (body.kind === "human" ? "human" : "other");
    const delivery = scope || config ? "header" : body.delivery;
    const validAi = typeof ai === "string" &&
      (body.kind === "human" ? ai === "human" : ASSISTANT_AI_TYPES.includes(ai));
    if (!validAi || (delivery !== undefined && delivery !== null && delivery !== "header" && delivery !== "get")) throw new Refused("invalid");
    const rawInterval = parseIntervalMinutes(body);
    const isAssistant = body.kind === "assistant";
    if (!isAssistant && rawInterval !== undefined) throw new Refused("invalid");
    const defaults = assistantDefault(ai);
    const savedPath = isAssistant && defaults.delivery !== "manual" ? "$." + ai : null;
    guards.push(
      requireSql(db, "quota",
        "(SELECT count(*) FROM participants WHERE room_id=? AND revoked=0)<(SELECT participant_limit FROM spaces WHERE id=?)" +
        " OR (? IS NOT NULL AND EXISTS(SELECT 1 FROM participants WHERE id=? AND room_id=? AND kind='assistant'))",
        room, space.id, creationId ?? null, pid, room),
      db.prepare(
        "INSERT INTO participants(id,room_id,name,kind,key_hash,key_epoch,ai_type,delivery,interval_minutes,device_label,role_note,created_at,agent_scope)" +
        " SELECT ?1,?2,?3,?4,?5,?6,?7,COALESCE(?8,json_extract(assistant_defaults,?9),?10)," +
        " COALESCE(?11,json_extract(assistant_defaults,?12),?13),?14,?15,unixepoch(),?17 FROM spaces WHERE id=?16",
      ).bind(pid, room, name, body.kind, hash, space.epoch, ai, delivery ?? null,
        savedPath && savedPath + ".delivery", defaults.delivery === "manual" ? "header" : defaults.delivery,
        rawInterval ?? null, savedPath && savedPath + ".interval_minutes", isAssistant ? defaults.interval_minutes : null,
        profileText(body.device_label, 64, true) ?? null, profileText(body.role_note, 240) ?? null, space.id, scope ?? null),
    );
  }
  if (config) guards.push(config.save);
  else guards.push(recordKeyIssuance(db, pid));
  const rows = (
    await db.batch<Record<string, unknown>>([
      ...guards,
      db
        .prepare(
          "SELECT p.name,p.kind,p.ai_type,p.agent_scope,p.delivery,p.interval_minutes,p.assistant_enabled,r.name AS room_name FROM participants p JOIN rooms r ON r.id=p.room_id WHERE p.id=?",
        )
        .bind(pid),
    ])
      .catch(async error => {
        if (creationId === undefined ||
            !/UNIQUE constraint failed: participants\.(?:id|room_id, participants\.name)/.test(String(error))) throw error;
        // The rejected batch wrote nothing. Recover the seat without disclosing or rotating its key.
        const result = await db.batch<Record<string, unknown>>([
          ...guards.slice(0, 2),
          db.prepare("SELECT id,name,agent_scope,assistant_enabled,delivery," +
            " (SELECT provider FROM participant_ai_keys WHERE participant_id=p.id) AS byok" +
            " FROM participants p WHERE p.id=? AND p.room_id=? AND p.kind='assistant' AND p.is_owner=0")
            .bind(pid, room),
        ]);
        if (!result.at(-1)?.results.length) throw error;
        return result;
      })
  ).at(-1)!;
  if (rows.results[0]?.id === pid) return json({ ...rows.results[0], participant_id: pid, recovered: true });
  const p = rows.results[0] as {
    name: string;
    kind: string;
    ai_type: string | null;
    delivery: string;
    interval_minutes: number | null;
    assistant_enabled: number;
    room_name: string;
    agent_scope: AgentScope | null;
  };
  if (config) return json({ room_id: room, participant_id: pid, kind: p.kind, name: p.name, byok: config.info });
  if (p.agent_scope) return json({ room_id: room, participant_id: pid, kind: p.kind, name: p.name,
    delivery: p.delivery, agent_scope: p.agent_scope, assistant_enabled: p.assistant_enabled, key });
  const effectiveInterval = p.kind === "assistant" ? (p.interval_minutes ?? DEFAULT_INTERVAL_MINUTES) : DEFAULT_INTERVAL_MINUTES;
  const base = env.PUBLIC_BASE_URL || url.origin;
  const output = issued(
    base,
    room,
    p.room_name,
    pid,
    p.name,
    p.kind,
    key,
    p.ai_type ?? "other",
    p.delivery,
    p.kind === "assistant" ? effectiveInterval : undefined,
  );
  return json({
    ...output,
    assistant_enabled: p.assistant_enabled,
    ai_type: p.ai_type,
    delivery: p.delivery,
    interval_minutes: effectiveInterval,
    connection_text: p.kind === "human" ? output.human_link : output.assistant_text,
  });
}

/* 20261205: a spent day (service 92,000 closure, the space allocation, or D1's own write limit) used to refuse the owner's
 * GET /api/me, /api/rooms and /api/me/entry too, because every metered read charges the space row with a D1 write. The sidebar then
 * looked as if every room had gone, and a new key link could not even pass the entry check. These reads alone are answered from a read-only path that writes nothing:
 * the same key/epoch/status lookup, no metering row, no last_seen_at, no lost-key decision (a pending claim keeps the 429),
 * at most one answer per space and route every CAPACITY_READ_SECONDS in this isolate. Every other request keeps its limits. */
const CAPACITY_READ_SECONDS = 10;
// Refused read-only attempts per source, counted in memory only (the read-only path never writes D1).
const CAPACITY_FAIL_WINDOW = 60;
const CAPACITY_FAIL_LIMIT = Math.min(10, LIMITS.auth_fail[0]);
const CAPACITY_SLOTS = 1024;
const capacityReads = new WeakMap<D1Database, Map<string, number>>();
const capacityFailures = new WeakMap<D1Database, Map<string, { window: number; count: number }>>();

function perDb<T>(store: WeakMap<D1Database, Map<string, T>>, db: D1Database) {
  let map = store.get(db);
  if (!map) store.set(db, map = new Map());
  return map;
}

/** Keeps a map bounded: drop expired entries first, then only the oldest one. Never clears other spaces' entries. */
function makeRoom<T>(map: Map<string, T>, expired: (value: T) => boolean) {
  if (map.size < CAPACITY_SLOTS) return;
  for (const [k, v] of map) if (expired(v)) map.delete(k);
  while (map.size >= CAPACITY_SLOTS) map.delete(map.keys().next().value!);
}

export function capacityReadRoute(request: Request, url: URL) {
  return request.method === "GET" && !url.search && /^\/api\/(?:me|rooms|me\/entry(?:\/[\w-]{1,64})?)$/.test(url.pathname) &&
    request.headers.has("authorization") && !request.headers.has("x-mailbox-key") && !request.headers.has("x-mailbox-agent");
}

function capacityRefusal(e: unknown): DailyCapacity | undefined {
  const reason = e instanceof DailyCapacity ? e : refusal(e);
  if (reason instanceof DailyCapacity) return reason.scope === "service_day" || reason.scope === "space_day" ? reason : undefined;
  if (/exceeded D1.s free tier daily row write limit/i.test(String(e))) return new DailyCapacity();
  return undefined;
}

/** The credential this request presented is still the space's live key (same rule as spaceCredential's guard). */
function liveSpaceCheck(db: D1Database, id: string, hash: string, epoch: number) {
  return db.prepare("SELECT 1 AS live FROM spaces WHERE id=? AND key_hash=? AND status='active' AND key_epoch=? AND " +
    EPOCH_NOT_LOWERED).bind(id, hash, epoch, epoch);
}

async function capacityRead(request: Request, env: Env, url: URL, reason: DailyCapacity) {
  if (isPreviewBot(request.headers)) throw new Refused("forbidden");
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) throw new Refused("forbidden");
  const key = /^Bearer (ams_[\w-]{32})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!key) throw reason;
  const db = env.DB;
  const source = await sourceOf(request, env);
  const now = nowSeconds();
  // A source that keeps presenting unknown keys is refused before any D1 read.
  const failures = perDb(capacityFailures, db);
  const window = now - now % CAPACITY_FAIL_WINDOW;
  const failed = failures.get(source);
  if (failed?.window === window && failed.count >= CAPACITY_FAIL_LIMIT) throw reason;
  const hash = await sha256hex(key);
  rejectRecentlyDenied(db, source, "space:" + hash, now);
  const refuse = (unknown: boolean) => {
    // Only an unknown key is remembered as denied. A pending lost-key claim is the owner's live key: remembering it would
    // also hold off the owner's metered access, which is what cancels the claim.
    if (unknown) rememberDenied(db, source, "space:" + hash, now);
    const count = failed?.window === window ? failed.count + 1 : 1;
    failures.delete(source);
    makeRoom(failures, v => v.window !== window);
    failures.set(source, { window, count });
    return reason;
  };
  if (await exhausted(env, "auth_fail", source)) throw reason;
  const epoch = await currentEpoch(env).catch(() => { throw reason; });
  const space = await db.prepare("SELECT id," + lossState("spaces.id") + " AS loss_state FROM spaces" +
    " WHERE key_hash=? AND status='active' AND key_epoch=?").bind(hash, epoch).first<{ id: string; loss_state: string | null }>();
  // An unknown key gets the same refusal as before; only the metered path may cancel a pending lost-key claim.
  if (!space || space.loss_state === "pending") throw refuse(!space);
  // Pace per space and route kind (three buckets); the room id of /api/me/entry/<room> is not part of the key.
  const entry = /^\/api\/me\/entry(?:\/([\w-]{1,64}))?$/.exec(url.pathname);
  const slot = (entry ? "/api/me/entry" : url.pathname) + ":" + space.id;
  const reads = perDb(capacityReads, db);
  const last = reads.get(slot);
  if (last !== undefined && now - last < CAPACITY_READ_SECONDS) throw reason;
  reads.delete(slot);
  makeRoom(reads, at => now - at >= CAPACITY_READ_SECONDS);
  reads.set(slot, now);
  const live = { check: liveSpaceCheck(db, space.id, hash, epoch), reason };
  const view = { id: space.id, guard: null, allocation: spaceDailyWriteLimit(env.SPACE_DAILY_WRITE_LIMIT), loss_state: space.loss_state };
  const response = entry ? await spaceEntryIdentity(env, space.id, null, entry[1], live) :
    url.pathname === "/api/me" ? await spaceOverview(env, view, live) : await readOnlyRooms(env, space.id, now, live);
  response.headers.set("x-mailbox-capacity", reason.scope);
  return response;
}

/** The room list without metering: names, roster and the newest retained message. Unread counts are not scanned. */
async function readOnlyRooms(env: Env, spaceId: string, now: number, live: LiveCheck) {
  const [alive, { results }] = await env.DB.batch<any>([live.check, env.DB.prepare(
    "SELECT r.id AS room_id,r.name,r.created_at,r.assistant_auto_reply,r.leader_participant_id,r.ai_chain_limit,r.conversation_rev," +
      " m.id AS last_message_id,m.body AS last_message,m.body_seal,m.body_hash,m.created_at AS last_message_at," +
      " EXISTS(SELECT 1 FROM message_images WHERE message_id=m.id) AS last_message_image," +
      "(SELECT json_group_array(json_object('participant_id',p2.id,'name',p2.name,'kind',p2.kind,'ai_type',p2.ai_type," +
      " 'is_owner',p2.is_owner,'assistant_enabled',p2.assistant_enabled,'avatar_preset',p2.avatar_preset,'avatar_rev',p2.avatar_rev," +
      " 'device_label',p2.device_label,'role_note',p2.role_note))" +
      " FROM participants p2 WHERE p2.room_id=r.id AND p2.revoked=0) AS participants_json" +
      " FROM rooms r JOIN spaces s ON s.id=r.owner_id" +
      " LEFT JOIN messages m ON m.id=(SELECT id FROM messages WHERE room_id=r.id ORDER BY id DESC LIMIT 1)" +
      " AND m.created_at>COALESCE(?1-s.retention_days*86400,?2)" +
      " WHERE r.owner_id=?3 ORDER BY COALESCE(m.created_at,r.created_at) DESC,r.id",
  ).bind(now, Number.MIN_SAFE_INTEGER, spaceId)]);
  if (!alive.results.length) throw live.reason;
  type Row = { room_id: string; last_message: string | null; body_seal: string; body_hash: string; participants_json: string;
    assistant_auto_reply: number; leader_participant_id: string | null; ai_chain_limit: number; conversation_rev: number };
  const rooms = await Promise.all((results as Row[]).map(async ({ body_seal, body_hash, participants_json, ...room }) => ({
    ...room, conversation: publicConversation(room), assistant_auto_reply: room.assistant_auto_reply !== 0,
    last_message: room.last_message === null ? null : await openBody(env, room.room_id, body_hash, body_seal, room.last_message),
    unread_count: 0, unread_partial: false, preview_partial: false, participants: JSON.parse(participants_json),
  })));
  return json({ rooms, read_only: true });
}

export async function api(request: Request, env: Env, url: URL, ctx?: ExecutionContext) {
  if (!capacityReadRoute(request, url)) return apiRoute(request, env, url, ctx);
  const { estimate } = await recentCapacity(env.DB, nowSeconds());
  // Past the closure line the metered path would only be refused; go straight to the read that writes nothing.
  if (estimate >= STOP_TRAFFIC) {
    const closed = new DailyCapacity();
    closed.fromCache = true; // its 429s keep the minute's cached estimate instead of re-reading it per request
    return capacityRead(request, env, url, closed);
  }
  try {
    return await apiRoute(request, env, url, ctx);
  } catch (e) {
    const reason = capacityRefusal(e);
    if (!reason) throw e;
    return capacityRead(request, env, url, reason);
  }
}

async function apiRoute(request: Request, env: Env, url: URL, ctx?: ExecutionContext) {
  if (isPreviewBot(request.headers)) throw new Refused("forbidden");
  const memberKey = request.headers.has("x-mailbox-key");
  const bearer = request.headers.has("authorization");
  if (request.headers.has("x-mailbox-agent") && (!memberKey || bearer)) throw new Refused("forbidden");
  if (url.searchParams.has("k") || (memberKey && bearer)) throw new Refused("invalid");
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin) throw new Refused("forbidden");
  const { method } = request;
  const action = url.pathname.slice(5);
  const [root, room, part, ...tail] = action.split("/");
  if (root === "wake") return handleWakeRoute(request, env, url);
  if (root === "store" || root === "room-store") {
    const getPrincipal = async () => {
      const s = await session(request,env);
      return s ? {accountId:s.account_id, epoch:s.epoch, guard:live(env,s)} : null;
    };
    if (root === "store") {
      const result = await routeStore(request,env,getPrincipal);
      if (!result) throw new Refused("not_found");
      return result;
    }
    const match = /^room-store\/rooms(?:\/([\w-]{1,64})\/settings)?$/.exec(action);
    if (!match || url.search || !(method === "GET" || method === "POST" && match[1])) throw new Refused("not_found");
    if (memberKey) throw new Refused("forbidden");
    if (!bearer) throw new Refused("unauthorized");
    const principal = await getPrincipal();
    if (!principal) throw new Refused("unauthorized");
    if (method === "POST" && (origin !== url.origin || request.headers.get("content-type")?.split(";")[0].trim() !== "application/json"))
      throw new Refused("forbidden");
    const body = method === "POST" ? await readBody(request,384) : {};
    const owner = await spaceCredential(request,env,false,method === "POST",2,null);
    return roomStore(env,principal,owner,match[1],method,body);
  }
  const imageUpload = root === "rooms" && !!room && part === "image" && !tail.length && method === "POST";
  const imageDownload = root === "rooms" && !!room && part === "image" && tail.length === 1 && method === "GET";
  const body = imageUpload || ["GET", "HEAD"].includes(method) ? {} : await readBody(request, action === "feedback" && method === "POST" ? Math.ceil(screenshotLimit / 3) * 4 + 16384 : undefined);
  if ("k" in body || "key" in body) throw new Refused("invalid");
  if ((action === "push/inbox" || action === "push/forget") && method === "POST") {
    if (bearer || memberKey || url.search || !request.headers.get("content-type")?.startsWith("application/json")) throw new Refused("invalid");
    if (!await allow(env,"push_read",await sourceOf(request,env))) throw new Refused("rate_limited");
    if (action === "push/forget" && body.receipt_hashes !== undefined && origin !== url.origin) throw new Refused("forbidden");
    return action==="push/forget" ? forgetPush(env,body) : consumePush(env,body);
  }
  if (root === "account") return accountRoute(request,env,action.slice(8),body);
  if (root === "feedback") {
    const token = request.headers.get("x-mailbox-feedback-key");
    const guestRoom = request.headers.get("x-mailbox-feedback-room");
    if (tail.length || request.headers.has("x-mailbox-agent") || (method === "POST" &&
        !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? ""))) throw new Refused("invalid");
    if (action === "feedback" && method === "POST" && !token) {
      if (bearer || memberKey || guestRoom || url.search) throw new Refused("invalid");
      return submitFeedback(request, env, url, body);
    }
    if (method === "POST" && url.search) throw new Refused("invalid");
    if (!token || !/^[0-9a-f]{64}$/.test(token)) throw new Refused("unauthorized");
    let scope = "public";
    let guard: D1PreparedStatement | undefined;
    if (memberKey) {
      if (!guestRoom || !/^[\w-]{12}$/.test(guestRoom)) throw new Refused("invalid");
      const actor = await authenticate(env, request, guestRoom, request.headers.get("x-mailbox-key"), "read", true, 2, undefined, true);
      if (actor.kind !== "human" || !actor.space_id) throw new Refused("forbidden");
      scope = "space:" + actor.space_id + ":guest:" + actor.id;
      guard = guestRoomGuard(env.DB, actor);
    } else {
      if (guestRoom) throw new Refused("invalid");
      if (bearer) {
        const space = await spaceCredential(request, env, false, true, 2, null);
        scope = "space:" + space.id + ":owner";
        guard = space.guard;
      }
    }
    const author: FeedbackAuthor = { hash: await sha256hex("mailbox-feedback-v1:" + scope + ":" + token), guard };
    return action === "feedback" && method === "POST"
      ? submitFeedback(request, env, url, body, author)
      : feedbackInbox(request, env, url, room, part, body, author);
  }
  if (["spaces", "spaces/recover"].includes(action) && method === "POST") {
    if (memberKey || bearer) throw new Refused("invalid");
    return enroll(request, env, url, body, action.endsWith("/recover"));
  }
  if (action === "invites/join" && method === "POST") {
    if (memberKey || bearer || !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? ""))
      throw new Refused("invalid");
    return joinRoomInvite(request, env, url, body);
  }
  const revoke =
    method === "DELETE" && !tail.length && (
      root === "rooms" && !!room && part === "invites" ||
      root === "me" && room === "room-gifts" && /^[\w-]{12}$/.test(part ?? "")
    ) ||
    method === "POST" &&
    (action === "me/participants/revoke-all" ||
      (root === "rooms" && !!room && part === "participants" && tail.length === 2 && tail[1] === "revoke"));
  const messageRoute = root === "rooms" && Boolean(room) && part === "messages" && !tail.length && ["POST", "GET"].includes(method);
  const reactionRoute = root === "rooms" && Boolean(room) && part === "messages" && tail.length === 2 &&
    tail[1] === "reactions" && method === "POST";
  const pinRoute = root === "rooms" && Boolean(room) && part === "pin" && !tail.length && method === "PATCH";
  const deletingMessages = root === "rooms" && !!room && part === "messages" && method === "DELETE" && tail.length <= 1;
  const bulkWrite = deletingMessages || method === "POST" && action === "me/participants/revoke-all" ||
    method === "DELETE" && (action === "me" || root === "rooms" && Boolean(room) && part === undefined);
  const roomList = action === "rooms" && method === "GET";
  const actionWrite = root === "rooms" && Boolean(room) &&
    (part === "actions" && method === "POST" || part === "approver" && method === "PATCH" && !tail.length);
  const exportRoute = root === "rooms" && room && part === "export" && method === "GET" && !tail.length;
  const rosterRoute = root === "rooms" && room && part === "participants" && method === "GET" && !tail.length;
  const roomPush = root === "rooms" && room && part === "push";
  const spaceEntry = root === "me" && room === "entry" && !tail.length && method === "GET";
  const notices = root === "rooms" && room && part === "notifications" && method === "GET" && !tail.length;
  const gift = root === "room-gifts" || root === "me" && room === "room-gifts";
  if (gift && (url.search || method === "POST" &&
      !/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? ""))) throw new Refused("invalid");
  // Notice pages have the same bounded body/roster work as a readable export page.
  const readCost = exportRoute || (notices && url.searchParams.has("since")) ? EXPORT_READ_COST :
    notices ? 5 : rosterRoute || imageDownload ? 3 : 2;
  const space = bearer ? await spaceCredential(request, env, revoke, messageRoute || imageUpload || bulkWrite || roomList || reactionRoute || pinRoute || actionWrite, readCost, notices || spaceEntry || roomPush || gift ? null : root === "rooms" ? room : root === "me" ? undefined : null) : undefined;
  if (gift) {
    if (!space) throw new Refused(memberKey ? "forbidden" : "unauthorized");
    if (tail.length || (root === "room-gifts" && (part !== undefined || method !== "POST"))) throw new Refused("not_found");
    return json(root === "me" ? await outgoingRoomGift(env, space, url.origin, method, part, body) :
      await incomingRoomGift(env, space, url.origin, room, body));
  }
  if (spaceEntry) {
    if (!space) throw new Refused("unauthorized");
    return spaceEntryIdentity(env, space.id, space.guard, part);
  }
  if (root === "rooms" && room && part === "entry" && !tail.length && method === "GET") {
    if (!memberKey || space) throw new Refused("unauthorized");
    return participantEntryIdentity(env, request, room);
  }
  if (roomPush && (!tail.length || (tail.length === 1 && tail[0] === "test"))) {
    const who = space ? await messageActor(request, env, room, "read", space) :
      await authenticate(env, request, room, request.headers.get("x-mailbox-key"), "read", false, readCost, undefined, true);
    const guards = space ? [space.guard, requireSql(env.DB, "not_found",
      "EXISTS(SELECT 1 FROM rooms WHERE id=? AND owner_id=?)", room, space.id)] : [guestRoomGuard(env.DB, who)];
    return managePush(env, who, guards, method, tail[0] || "", body);
  }
  const roomMessages = root === "rooms" && room && part === "messages";
  if (reactionRoute || pinRoute) {
    if (pinRoute && !space) throw new Refused(memberKey ? "forbidden" : "unauthorized");
    const who = await messageActor(request, env, room, "read", space);
    const db = env.DB;
    const guards = space ? [space.guard, requireSql(db, "not_found",
      "EXISTS(SELECT 1 FROM rooms WHERE id=? AND owner_id=?)", room, space.id)] : [guestRoomGuard(db, who)];
    return json(await mutateChatAction(db, who, Boolean(space), guards,
      pinRoute ? { kind: "pin" } : { kind: "reaction", id: imageMessageId(tail[0]) },
      body, nowSeconds(), env.SPACE_DAILY_WRITE_LIMIT));
  }
  if (roomMessages && method === "GET" && tail.length === 1 && tail[0] === "clear-boundary") {
    if (!space) throw new Refused("forbidden");
    const [, result] = await env.DB.batch([space.guard, env.DB.prepare(
      "SELECT COALESCE((SELECT MAX(id) FROM messages WHERE room_id=r.id),0) AS until_id" +
      " FROM rooms r WHERE r.id=? AND r.owner_id=?").bind(room, space.id)]);
    if (!result.results.length) throw new Refused("not_found");
    return json(result.results[0]);
  }
  if (deletingMessages) {
    const db = env.DB;
    const allocation = spaceDailyWriteLimit(env.SPACE_DAILY_WRITE_LIMIT);
    const who = space ? null : await authenticate(env, request, room, request.headers.get("x-mailbox-key"), "read", true);
    const cheapRead = () => space ? takeSpaceLimit(db,space.id,nowSeconds(),true,2,STOP_TRAFFIC,allocation)
      : takeParticipantRead(db,who!.id,nowSeconds(),who!.space_id,allocation,2);
    let result;
    try {
      const clear = tail.length === 0;
      if (who && (clear || who.kind !== "human")) throw new Refused("forbidden");
      const target = clear ? body.until_id : imageMessageId(tail[0]);
      if (typeof target !== "number" || !Number.isSafeInteger(target) || target < 0 ||
          body.confirm !== (clear ? "대화 비우기" : "글 삭제")) throw new Refused("invalid");
      const guards = space ? [space.guard, requireSql(db, "not_found", "EXISTS(SELECT 1 FROM rooms WHERE id=? AND owner_id=?)", room, space.id)]
        : [who!.space_id ? guestRoomGuard(db,who!) : requireSql(db, "forbidden",
          "EXISTS(SELECT 1 FROM participants p JOIN rooms r ON r.id=p.room_id WHERE p.id=? AND r.id=? AND r.owner_id=?" +
          " AND p.kind='human' AND p.key_hash=? AND p.revoked=0 AND p.key_epoch=?) AND " + EPOCH_NOT_LOWERED,
          who!.id,room,who!.room_owner,who!.key_hash,who!.key_epoch,who!.key_epoch)];
      if (clear) guards.push(requireSql(db, "not_found", "?<=COALESCE((SELECT seq FROM sqlite_sequence WHERE name='messages'),0)", target));
      result = await eraseMessages(db,room,who?.id ?? null,target,clear,guards,space?.id ?? who?.space_id ?? null,allocation);
    } catch (e) {
      const reason = refusal(e);
      if (reason && ["invalid","reply_to_invalid","not_found","forbidden"].includes(reason.code)) await cheapRead();
      throw reason ?? e;
    }
    // A committed batch with concurrent deletes already paid its reservation.
    if (!result.charged) await cheapRead();
    return json({deleted:result.deleted,more:result.more});
  }
  if (root === "rooms" && room && part === "approver") {
    if (tail.length || method !== "PATCH") throw new Refused("not_found");
    if (!space) throw new Refused(memberKey ? "forbidden" : "unauthorized");
    return setApprover(env, space, room, body);
  }
  if (root === "rooms" && room && part === "actions") {
    const db = env.DB;
    const assistantOnly = method === "POST" && (!tail.length || (tail.length === 2 && tail[1] === "run"));
    if (assistantOnly && space) throw new Refused("forbidden");
    const who = await messageActor(request, env, room, assistantOnly ? "reply" : "read", space);
    const guards = space ? [space.guard, requireSql(db, "not_found", "EXISTS(SELECT 1 FROM rooms WHERE id=? AND owner_id=?)", room, space.id)]
      : [guestRoomGuard(db, who)];
    if (method === "GET" && !tail.length && !url.search) {
      // The owner already paid a space read in spaceCredential; a participant key pays its own read like any other.
      if (!space) await takeParticipantRead(db, who.id, nowSeconds(), who.space_id, spaceDailyWriteLimit(env.SPACE_DAILY_WRITE_LIMIT), 3);
      return listActions(env, who, guards);
    }
    // An owner's answer is an owner write: the space's per-minute limit, 64 points and the read-only stage.
    if (space && method === "POST") await takeSpaceLimit(db, space.id, nowSeconds(), true, 64, STOP_MUTATIONS, space.allocation);
    if (method === "POST" && !tail.length) return requestAction(env, who, guards[0], body);
    if (method === "POST" && tail.length === 2 && tail[1] === "decide") return decideAction(env, who, guards, tail[0], body);
    if (method === "POST" && tail.length === 2 && tail[1] === "run") return runAction(env, who, guards[0], tail[0], body);
    throw new Refused("not_found");
  }
  if (!space && root === "rooms" && room && part === "questions" && tail.length === 2 && tail[1] === "start" && method === "POST") {
    const who = await messageActor(request, env, room, "reply");
    return startQuestion(env, who, guestRoomGuard(env.DB, who), tail[0]);
  }
  if (!space && root === "rooms" && room && part === "agent" && !tail.length && method === "GET") {
    const who = await authenticate(env, request, room, request.headers.get("x-mailbox-key"), "read", false, 3, "read");
    if (!who.agent_scope) throw new Refused("forbidden");
    await env.DB.batch([guestRoomGuard(env.DB, who)]);
    return json({ rooms: [{ id: room, name: who.room_name }], agent: { id: who.id, name: who.name, scope: who.agent_scope } });
  }
  if (imageUpload) {
    const relay = request.headers.get("x-mailbox-relayed-for");
    const who = await messageActor(request, env, room, "attach", space);
    if (who.agent_scope && (relay !== null || [...url.searchParams.keys()].some(k => k !== "reply_to")))
      return refuseSendAttempt(env, who, new Refused("invalid"));
    return uploadImage(request, env, url, who, relay, ctx);
  }
  if (imageDownload) {
    const who = await messageActor(request, env, room, "read", space);
    const db = env.DB;
    if (!space) await takeParticipantRead(db, who.id, nowSeconds(), who.space_id,
      spaceDailyWriteLimit(env.SPACE_DAILY_WRITE_LIMIT), readCost);
    const guards = [
      space?.guard ?? guestRoomGuard(db, who),
      retentionGuard(db, who.space_id!, who.retention_days, who.retention_rev),
    ];
    const id = imageMessageId(tail[0]);
    if (who.kind === "assistant") guards.push(imageConversationGuard(db, room, who.id, id));
    return loadImage(db, guards, room, id, retentionCutoff(who.retention_days, nowSeconds()));
  }
  if (messageRoute)
    return messages(request, env, url, room, body, space, ctx);
  if (notices) {
    const after = sinceOf(url), db=env.DB;
    const who = space ? await messageActor(request,env,room,"read",space) :
      await authenticate(env,request,room,request.headers.get("x-mailbox-key"),"read",false,readCost,undefined,true);
    if (who.kind !== "human" || !who.space_id) throw new Refused("forbidden");
    const cutoff=retentionCutoff(who.retention_days,nowSeconds());
    const guard=space ? requireSql(db,"not_found","EXISTS(SELECT 1 FROM rooms WHERE id=? AND owner_id=?)",room,space.id) : guestRoomGuard(db,who);
    const rows=await db.batch<Record<string, string | number>>([
      ...(space?[space.guard]:[]), guard, retentionGuard(db,who.space_id,who.retention_days,who.retention_rev),
      db.prepare("SELECT id,name,ai_type FROM participants WHERE room_id=? AND revoked=0 AND ?").bind(room,Number(after!==null)),
      db.prepare("SELECT max(id) AS latest, min(100,count(CASE WHEN id>(SELECT last_read_id FROM participants WHERE id=?) AND participant_id<>? THEN 1 END)) AS unread " +
        "FROM (SELECT id,created_at,participant_id FROM messages WHERE room_id=? ORDER BY id DESC LIMIT 101) WHERE created_at>?").bind(who.id,who.id,room,cutoff),
      db.prepare("SELECT m.id,m.participant_id,m.created_at,m.body,m.body_seal,m.body_hash,coalesce(a.name,p.name,'참가자') AS sender FROM " +
        "(SELECT * FROM messages WHERE room_id=? AND id>? ORDER BY id LIMIT 50) m LEFT JOIN participants p ON p.id=m.participant_id " +
        "LEFT JOIN participants a ON a.id=m.relayed_for ORDER BY m.id")
        .bind(room,after ?? Number.MAX_SAFE_INTEGER),
    ]);
    const members=rows.at(-3)!.results as {id:string;name:string;ai_type:string|null}[];
    const latest=rows.at(-2)!.results[0];
    const batch=rows.at(-1)!.results;
    const next=batch.length===50 ? batch.at(-1)!.id : latest.latest ?? 0;
    const events=await Promise.all(batch.filter(r=>r.participant_id!==who.id && Number(r.created_at)>cutoff).map(async row=>{
      const text=await openBody(env,room,String(row.body_hash),String(row.body_seal),String(row.body));
      let mentioned=false;
      try { mentioned=routeQuestion(text,members,true).some(t=>t.id===who.id && t.direct); }
      catch (err) { if (!(err instanceof Refused && err.code==="question_ambiguous")) throw err; }
      return {id:row.id,sender:row.sender,mentioned};
    }));
    return json({room:who.room_name,next,unread:latest.unread,events});
  }
  if (root === "rooms" && room && part === "room_scene" && !tail.length) {
    const db = env.DB;
    const owner = space && [space.guard, requireSql(db, "not_found", "EXISTS(SELECT 1 FROM rooms WHERE id=? AND owner_id=?)", room, space.id)];
    if (method === "GET") {
      let guards = owner;
      if (!guards && memberKey) {
        const who = await authenticate(env, request, room, request.headers.get("x-mailbox-key"), "read", false, readCost);
        if (who.kind !== "human" || !who.space_id) throw new Refused("forbidden");
        guards = [guestRoomGuard(db, who)];
      }
      if (!guards) throw new Refused("unauthorized");
      const rows = await db.batch<SceneRow>([...guards, db.prepare(roomSceneSql).bind(room)]);
      return json(sceneAnswer(rows.at(-1)!.results[0], Boolean(owner)));
    }
    if (!owner || !space) throw new Refused("forbidden");
    if (method !== "PATCH") throw new Refused("not_found");
    const {product_id, version, expected_scene} = body;
    const pack = scenePacks.find(p => p.id === product_id && p.version === version && p.pricing.tier === "free" && p.pricing.price_krw === 0);
    const custom = pack ? undefined : customScene(product_id); // 내가 만든 공간은 같은 공간 주인의 것만
    if (!pack && (!custom || version !== "1") || typeof expected_scene !== "string" || expected_scene.length > 100 || Object.keys(body).length !== 3) throw new Refused("invalid");
    const scene = pack?.id ?? "my-" + custom;
    if (custom) owner.push(requireSql(db, "not_found", "EXISTS(SELECT 1 FROM custom_spaces WHERE id=? AND space_id=?)", custom, space.id));
    const limit=spaceLimit(db, space.id, nowSeconds(), true, 16, STOP_MUTATIONS, space.allocation);
    const rows=await db.batch<SceneRow>([...owner, ...limit.guards,
      db.prepare("UPDATE rooms SET room_scene=? WHERE id=? AND owner_id=? AND room_scene=? AND room_scene<>?").bind(scene,room,space.id,expected_scene,scene),
      ...limit.updates, db.prepare(roomSceneSql).bind(room)]);
    const actual=rows.at(-1)!.results[0];
    return actual.room_scene===scene ? json(sceneAnswer(actual, true)) : json({error:"settings_changed"},409);
  }
  if (!space && memberKey && root === "rooms" && room && ["export", "avatars", "participants", "presentation"].includes(part) &&
      method === "GET" && !tail.length) {
    const who = await authenticate(env, request, room, request.headers.get("x-mailbox-key"), "read", false, readCost);
    if (!who.space_id || who.kind !== "human") throw new Refused("forbidden");
    const db = env.DB;
    const guards = [guestRoomGuard(db, who)];
    if (part === "presentation") return json(await roomPresentation(db, room, guards));
    if (part === "export") return json(await roomExport(env, guards, room, url, who.space_id, who.retention_days, who.retention_rev));
    if (part === "avatars") return json(await readAvatars(db, guards, room, url));
    const [, roster] = await db.batch([...guards, db.prepare(
      "SELECT participant_id,name,kind,ai_type,is_owner,assistant_enabled,avatar_preset,avatar_rev,device_label,role_note,office_slot FROM (" +
        "SELECT id AS participant_id,name,kind,ai_type,is_owner,assistant_enabled,avatar_preset,avatar_rev,device_label,role_note,revoked,created_at,rowid AS seq," +
        " ROW_NUMBER() OVER (PARTITION BY kind ORDER BY created_at,rowid)-1 AS office_slot FROM participants WHERE room_id=?)" +
        " WHERE revoked=0 ORDER BY is_owner DESC,created_at,seq",
    ).bind(room)]);
    return json({ participants: roster.results });
  }
  if (!space) throw new Refused(memberKey ? "forbidden" : "unauthorized");
  if (action === "me/ai" || action.startsWith("me/ai/")) return spaceAi(env, space, action, method, body);
  if (root === "me") return mySpace(env, space, action, method, body);
  if (root === "custom-spaces" && part === undefined && !url.search) return customSpaces(env.DB, space, method, room, body);
  if (action === "rooms") return rooms(env, space, method, body, url);
  if (root !== "rooms" || !room) throw new Refused("not_found");
  const db = env.DB;
  const guards = [
    space.guard,
    requireSql(db, "not_found", "EXISTS(SELECT 1 FROM rooms WHERE id=? AND owner_id=?)", room, space.id),
  ];
  if (part === "invites" && !tail.length) return manageRoomInvites(env, url, room, space.id, guards, method, body);
  if (part === "wake-receipts" && method === "GET" && !tail.length) return listWakeReceipts(env, room, guards);
  if (part === "presentation" && method === "GET" && !tail.length) return json(await roomPresentation(db, room, guards));
  if (part === "export" && method === "GET" && !tail.length) {
    return json(await roomExport(env, guards, room, url, space.id, space.retentionDays, space.retentionRev));
  }
  if (part === "avatars" && method === "GET" && !tail.length) return json(await readAvatars(db, guards, room, url));
  if (part === "image" && method === "DELETE" && tail.length === 1) {
    const id = imageMessageId(tail[0]);
    const results = await db.batch([...guards, db.prepare(
      "DELETE FROM message_images WHERE message_id=? AND room_id=? RETURNING message_id",
    ).bind(id, room)]);
    if (!results.at(-1)?.results.length) throw new Refused("not_found");
    return json({ deleted: true });
  }
  if (part === "conversation" && !tail.length) return json(await conversationRoute(db, guards, room, method, body));
  if (part === "ai") return roomAi(env, space, room, guards, tail, method, body, url.origin);
  if (part === "participants") return members(env, url, space, room, guards, tail, method, body);
  if (part !== undefined) throw new Refused("not_found");
  if (method === "PATCH") {
    const name = Object.hasOwn(body, "name") ? cleanName(body.name) : null;
    const mode = body.assistant_auto_reply;
    if (Object.hasOwn(body, "assistant_auto_reply") ? typeof mode !== "boolean" : name === null)
      throw new Refused("invalid");
    const changes = await db.batch<{ name: string; assistant_auto_reply: number }>([
      ...guards,
      db.prepare("UPDATE rooms SET name=COALESCE(?1,name),assistant_auto_reply=COALESCE(?2,assistant_auto_reply)," +
        "leader_participant_id=CASE WHEN ?2=1 THEN NULL ELSE leader_participant_id END" +
        " WHERE id=?3 RETURNING name,assistant_auto_reply").bind(name, mode === undefined ? null : Number(mode), room),
    ]);
    const updated = changes.at(-1)!.results[0];
    return json({ room_id: room, name: updated.name,
      ...(typeof mode === "boolean" ? { assistant_auto_reply: updated.assistant_auto_reply !== 0 } : {}),
    });
  }
  if (method === "DELETE") {
    const now = nowSeconds();
    spaceReadHeadroom(space.usage, now, true, space.allocation, 24);
    const remove = (cost: WriteCost, changes: D1PreparedStatement[]) => {
      const scope = spaceLimit(db, space.id, now, true, cost, STOP_MUTATIONS, space.allocation);
      return db.batch([...guards, ...scope.guards, ...scope.updates, ...changes])
        .catch(e => spaceRateError(db, space.id, now, e));
    };
    try {
      await remove([roomDeletionCost, room, room, room, room, room], [db.prepare("DELETE FROM rooms WHERE id=?").bind(room)]);
      return json({ deleted: true });
    } catch (error) {
      const reason = refusal(error);
      if (!(reason instanceof DailyCapacity)) throw reason ?? error;
    }
    // Detach the room and invalidate its live credentials in the same transaction.
    // A Worker rollback also hides the detached room and cannot use its revoked keys.
    const participantIds = "SELECT id FROM participants WHERE room_id=?";
    await remove(["32+16*(SELECT count(*) FROM participants WHERE room_id=? AND revoked=0)" +
      "+8*(SELECT count(*) FROM participants p CROSS JOIN send_tickets t ON t.participant_id=p.id WHERE p.room_id=?)",
      room, room], [
      db.prepare("UPDATE participants SET revoked=1 WHERE room_id=? AND revoked=0").bind(room),
      db.prepare("DELETE FROM send_tickets WHERE participant_id IN (" + participantIds + ")").bind(room),
      db.prepare("UPDATE rooms SET owner_id=? WHERE id=?").bind(CLOSED_ROOM_OWNER, room),
    ]);
    return json({ deleted: true, cleanup_pending: true });
  }
  throw new Refused("not_found");
}
