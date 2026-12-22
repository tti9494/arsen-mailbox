import { imageLimit, imageUsageLimits, IMAGE_WRITE_RESERVE } from "./images";
import { feedbackAttachmentsEnabled, screenshot } from "./feedback-image";
import { allow, exhausted, json, nowSeconds, sha256hex, sourceOf, type Env } from "./app";
import { addWriteEstimate, budgetGuard, dayCount, dayStart, FEEDBACK_WRITE_WEIGHT, requireCapacity, STOP_MUTATIONS } from "./budget";
import { refusal, requireSql } from "./transaction";
import { verifyHuman } from "./enrollment";
import { cleanText, LIMITS, Refused } from "./policy";

type Body = Record<string, unknown>;
const types = { bug: "버그", suggestion: "제안" } as const;
const statuses = { received: "접수", in_progress: "수정 중", done: "완료" } as const;
type Report = {
  screen: string | null; screenshot: string | null;
  id: number; created_at: number; type: keyof typeof types; content: string;
  steps: string | null; device: string | null; status: keyof typeof statuses;
};
type Omitted = "site_daily" | "site_storage" | "feedback_daily" | "feedback_storage";
const pageSize = 50;
export type FeedbackAuthor = { hash: string; guard?: D1PreparedStatement };
const validRequestId = (value: unknown): value is string => typeof value === "string" &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);

function optionalText(value: unknown, max: number) {
  if (value === undefined || (typeof value === "string" && !value.trim())) return null;
  const text = cleanText(value);
  if ([...text].length > max) throw new Refused("text_too_long");
  return text;
}

export async function submitFeedback(request: Request, env: Env, url: URL, body: Body, author?: FeedbackAuthor) {
  const { submission_id, type, content, steps, device, turnstile } = body;
  if (!validRequestId(submission_id) ||
      (type !== "bug" && type !== "suggestion") ||
      Object.keys(body).some((field) => !["submission_id", "type", "content", "steps", "device", "turnstile", "screen", "image_base64"].includes(field))) {
    throw new Refused("invalid");
  }
  const screens = ["home","ai-assistants","setup","community","mailbox","apply-join","apply-yoonbot","invites","launcher","prompts","detail","dashboard","other"];
  const screen = typeof body.screen === "string" && screens.includes(body.screen) ? body.screen : body.screen === undefined ? null : "other";
  if (body.image_base64 !== undefined && !author) throw new Refused("invalid");
  for (const field of [content, steps, device]) {
    if (typeof field === "string" && /(?:[?#&](?:k|key|token|invite|code)=)[^\s&#]+/i.test(field)) throw new Refused("text_sensitive");
  }
  const requested = body.image_base64 !== undefined;
  const disabled = requested && !feedbackAttachmentsEnabled(env);
  let attachment: string | null = null;
  const values = [cleanText(content), optionalText(steps, 1500), optionalText(device, 160)];
  const owned = author && env.DB.prepare("SELECT f.id,f.type,f.content,f.steps,f.device,c.screen,c.screenshot,c.removed_image_hash,c.image_outcome,c.discarded_at FROM feedback f LEFT JOIN feedback_context c ON c.feedback_id=f.id" +
    " JOIN feedback_authors a ON a.feedback_id=f.id WHERE f.submission_id=? AND a.author_hash=?"
  ).bind(submission_id, author.hash);
  type Saved = Pick<Report, "id" | "type" | "content" | "steps" | "device" | "screen" | "screenshot"> & { discarded_at: number | null; removed_image_hash: string | null; image_outcome: Omitted | "removed" | null };
  // 0050 permits a discard timestamp with no quota outcome or digest for a disabled upload.
  const disabledReceipt = (row: Saved) => row.discarded_at != null && !row.image_outcome && !row.screenshot;
  const accept = async (row: Saved) => {
    // While paused a replay may prove a previous canonical payload without inflating it.
    const replayImage = disabled && typeof body.image_base64 === "string" ? body.image_base64 : attachment;
    const sameImage = disabledReceipt(row) || (row.removed_image_hash
      ? replayImage !== null && await sha256hex(replayImage) === row.removed_image_hash
      : row.image_outcome ? replayImage !== null : row.screenshot === replayImage);
    if (row.type !== type || row.content !== values[0] || row.steps !== values[1] || row.device !== values[2] || row.screen !== screen || !sameImage)
      throw new Refused("invalid");
    if (disabledReceipt(row))
      return json({ received: true, id: row.id, attachment: { stored: false, reason: "disabled" } }, 202);
    if (row.image_outcome && row.image_outcome !== "removed") {
      const attachment = { stored: false, status: 429, reason: row.image_outcome };
      // Legacy clients throw away receipts on non-2xx responses.
      const status = request.headers.get("x-mailbox-feedback-receipt") === "1" ? 429 : 202;
      return json({ received: true, id: row.id, attachment }, status);
    }
    return json({ received: true, id: row.id }, 202);
  };
  const previous = owned ? (await guarded<Saved>(env.DB, owned, author?.guard ? [author.guard] : []))[0] : null;
  if (requested && !disabled && !(previous && disabledReceipt(previous))) attachment = await screenshot(body.image_base64);
  if (previous) return accept(previous);
  const cost = attachment ? FEEDBACK_WRITE_WEIGHT + IMAGE_WRITE_RESERVE : FEEDBACK_WRITE_WEIGHT;
  const source = await sourceOf(request, env);
  await requireCapacity(env.DB, STOP_MUTATIONS, cost);
  const [limit, window] = LIMITS.feedback;
  const retry = () => new Refused("rate_limited", window - nowSeconds() % window);
  if (await exhausted(env, "feedback", source)) throw retry();
  try {
    await verifyHuman(env, url, turnstile);
  } catch (e) {
    if (!await allow(env, "feedback", source)) throw retry();
    throw e;
  }
  const day = dayStart();
  const now = nowSeconds();
  const replayId = author ? submission_id : null;
  const limits = imageUsageLimits(env);
  const setImageLimits = attachment ? env.DB.prepare("UPDATE feedback_image_limits SET site_bytes=?1,site_daily=?2" +
    " WHERE id=1 AND (site_bytes<>?1 OR site_daily<>?2)")
    .bind(limits.site_image_storage_bytes, limits.site_images_per_day) : null;
  const save = (omitted: Omitted | null, hash: string | null = null) => env.DB.batch<Saved>([
    ...(author?.guard ? [author.guard] : []),
    budgetGuard(env.DB, day, STOP_MUTATIONS, cost),
    ...(setImageLimits ? [setImageLimits] : []),
    requireSql(env.DB, "rate_limited", "EXISTS(SELECT 1 FROM feedback WHERE submission_id=?) OR " + dayCount + "<?", replayId, "feedback", source, now - now % window, limit),
    requireSql(env.DB, "rate_limited", "EXISTS(SELECT 1 FROM feedback WHERE submission_id=?) OR " + dayCount + "<?",
      replayId, "feedback_minute", source, now - now % 60, 5),
    ...[["feedback", now - now % window], ["feedback_minute", now - now % 60]].map(([bucket, start]) =>
      env.DB.prepare("INSERT INTO rate_hits(bucket,subject,window_start,count) SELECT ?,?,?,1 WHERE NOT EXISTS " +
        "(SELECT 1 FROM feedback WHERE submission_id=?) ON CONFLICT(bucket,subject,window_start) DO UPDATE SET count=count+1")
        .bind(bucket, source, start, replayId)),
    env.DB.prepare(
      "INSERT INTO feedback (submission_id,created_at,type,content,steps,device) VALUES (?,unixepoch(),?,?,?,?)" +
        " ON CONFLICT(submission_id) DO NOTHING",
    ).bind(submission_id, type, ...values),
    ...(author ? [env.DB.prepare("INSERT INTO feedback_authors(feedback_id,author_hash)" +
      " SELECT id,? FROM feedback WHERE submission_id=? AND changes()=1").bind(author.hash, submission_id)] : []),
    ...(screen !== null || requested ? [env.DB.prepare(
      "INSERT INTO feedback_context(feedback_id,screen,screenshot,image_outcome,removed_image_hash,discarded_at)" +
      " SELECT id,?,?,?,?,CASE WHEN ? IS NOT NULL THEN unixepoch() END FROM feedback WHERE submission_id=? AND changes()=1"
    ).bind(screen, omitted ? null : attachment, omitted, hash, omitted ?? (disabled ? "disabled" : null), submission_id)] : []),
    addWriteEstimate(env.DB, day, cost),
    ...(owned ? [owned] : []),
  ]).catch(e => {
    const reason = refusal(e);
    throw reason?.code === "rate_limited" ? retry() : reason ?? e;
  });
  const result = await save(null).catch(e => {
    const shared = imageLimit(e)?.scope;
    const rejected = /\bfeedback_image_(daily|storage)\b/.exec(String(e));
    const reason = shared === "site_daily" || shared === "site_storage" ? shared :
      rejected?.[1] === "daily" ? "feedback_daily" : rejected?.[1] === "storage" ? "feedback_storage" : null;
    if (!attachment || !reason) throw e;
    // The failed D1 batch wrote nothing. Re-run the same guarded intake with just the receipt.
    return sha256hex(attachment).then(hash => save(reason, hash));
  });
  if (!owned) return json({ received: true }, 202);
  const row = result.at(-1)!.results[0];
  if (!row) throw new Refused("invalid");
  return accept(row);
}

const authorScope = "EXISTS(SELECT 1 FROM feedback_authors a WHERE a.feedback_id=? AND a.author_hash=?)";
const unread = "EXISTS(SELECT 1 FROM feedback_replies x WHERE x.feedback_id=f.id AND x.actor='operator' AND x.read_at IS NULL)";
const reportFields = "f.id,f.created_at,f.type,f.content,f.steps,f.device,f.status," +
  "(SELECT screen FROM feedback_context c WHERE c.feedback_id=f.id) AS screen," +
  "(SELECT CASE WHEN c.image_outcome IS NULL AND c.discarded_at IS NOT NULL THEN 'disabled' ELSE c.image_outcome END FROM feedback_context c WHERE c.feedback_id=f.id AND c.image_outcome IS NOT 'removed') AS attachment_excluded," +
  "EXISTS(SELECT 1 FROM feedback_context c WHERE c.feedback_id=f.id AND screenshot IS NOT NULL) AS has_image";
function beforeOf(url: URL) {
  const before = url.searchParams.get("before");
  if (before !== null && !/^[1-9]\d{0,14}$/.test(before)) throw new Refused("bad_request");
  return before === null ? Number.MAX_SAFE_INTEGER : Number(before);
}

function page<T extends { id: number }>(items: T[]) {
  const rows = items.slice(0, pageSize);
  return { rows, next: items.length > pageSize ? rows.at(-1)!.id : null };
}

async function guarded<T>(db: D1Database, query: D1PreparedStatement, guards: D1PreparedStatement[] = []) {
  if (!guards.length) return (await query.all<T>()).results;
  return (await db.batch<T>([...guards, query])).at(-1)!.results;
}

export async function feedbackInbox(request: Request, env: Env, url: URL, id: string | undefined,
  part: string | undefined, body: Body, author: FeedbackAuthor) {
  const { DB: db } = env;
  const { method } = request;
  if (!(await allow(env, "feedback_inbox", await sourceOf(request, env), 5))) throw new Refused("rate_limited");
  if (method === "GET" && id === "unread" && !part && !url.search) {
    const [row] = await guarded<{ unread: number }>(db, db.prepare(
      "SELECT EXISTS(SELECT 1 FROM feedback_authors a JOIN feedback f ON f.id=a.feedback_id WHERE a.author_hash=? AND " + unread + ") AS unread",
    ).bind(author.hash), author.guard ? [author.guard] : []);
    return json({ unread: row.unread === 1 });
  }
  if (method === "GET" && !id && !part && [...url.searchParams.keys()].every(key => key === "before")) {
    const results = await guarded<Report>(db, db.prepare(
      "SELECT " + reportFields + "," + unread + " AS unread FROM feedback_authors a JOIN feedback f ON f.id=a.feedback_id" +
      " WHERE a.author_hash=? AND a.feedback_id<? ORDER BY a.feedback_id DESC LIMIT ?",
    ).bind(author.hash, beforeOf(url), pageSize + 1), author.guard ? [author.guard] : []);
    const { rows, next } = page(results);
    return json({ reports: rows, next });
  }
  if (!id || !/^[1-9]\d{0,14}$/.test(id) || (part !== "replies" && part !== "read" && part !== "image")) throw new Refused("not_found");
  return feedbackThread(db, method, url, Number(id), part, body, author);
}

async function feedbackThread(db: D1Database, method: string, url: URL, id: number, part: string,
  body: Body, author: FeedbackAuthor) {
  const guards = [...(author.guard ? [author.guard] : []), requireSql(db, "not_found", authorScope, id, author.hash)];
  if (part === "image" && method === "GET" && !url.search) {
    const [row] = await guarded<{ screenshot: string | null }>(db, db.prepare("SELECT screenshot FROM feedback_context WHERE feedback_id=?").bind(id), guards);
    if (!row?.screenshot) throw new Refused("not_found");
    return json({ image_base64: row.screenshot });
  }
  if (part === "replies" && method === "GET" && [...url.searchParams.keys()].every(key => key === "before")) {
    const query = db.prepare(
      "SELECT id,actor,created_at,content,read_at FROM feedback_replies WHERE feedback_id=? AND id<? ORDER BY id DESC LIMIT ?",
    ).bind(id, beforeOf(url), pageSize + 1);
    const { rows, next } = page(await guarded<{ id: number }>(db, query, guards));
    return json({ replies: rows, next });
  }
  if (method !== "POST" || url.search) throw new Refused("not_found");
  const day = dayStart();
  if (part === "read") {
    const { ids } = body;
    if (Object.keys(body).length !== 1 || !Array.isArray(ids) || !ids.length || ids.length > pageSize ||
        ids.some(id => !Number.isSafeInteger(id) || id <= 0)) throw new Refused("invalid");
    const marks = [...new Set<number>(ids)];
    const cost = FEEDBACK_WRITE_WEIGHT + marks.length * 2;
    await db.batch([
      ...guards,
      budgetGuard(db, day, STOP_MUTATIONS, cost),
      db.prepare("UPDATE feedback_replies SET read_at=unixepoch() WHERE feedback_id=? AND actor='operator' AND read_at IS NULL" +
        " AND id IN (" + marks.map(() => "?").join(",") + ")").bind(id, ...marks),
      addWriteEstimate(db, day, cost),
    ]);
    return json({ ok: true });
  }
  if (part !== "replies") throw new Refused("not_found");
  const { request_id, content } = body;
  if (Object.keys(body).length !== 2 || !validRequestId(request_id)) throw new Refused("invalid");
  const text = cleanText(content);
  const actor = "author";
  const [reply] = await guarded<{ id: number; content: string }>(db, db.prepare(
    "SELECT id,content FROM feedback_replies WHERE feedback_id=? AND actor=? AND request_id=?",
  ).bind(id, actor, request_id), guards);
  if (reply) {
    if (reply.content !== text) throw new Refused("invalid");
    return json({ id: reply.id });
  }
  const result = await db.batch<{ id: number; content: string }>([
    ...guards,
    budgetGuard(db, day, STOP_MUTATIONS, FEEDBACK_WRITE_WEIGHT),
    db.prepare("INSERT INTO feedback_replies(feedback_id,actor,request_id,created_at,content) VALUES(?,?,?,unixepoch(),?)" +
      " ON CONFLICT(feedback_id,actor,request_id) DO NOTHING").bind(id, actor, request_id, text),
    addWriteEstimate(db, day, FEEDBACK_WRITE_WEIGHT, true),
    db.prepare("SELECT id,content FROM feedback_replies WHERE feedback_id=? AND actor=? AND request_id=?").bind(id, actor, request_id),
  ]);
  const saved = result.at(-1)!.results[0];
  if (!saved || saved.content !== text) throw new Refused("invalid");
  return json({ id: saved.id });
}
