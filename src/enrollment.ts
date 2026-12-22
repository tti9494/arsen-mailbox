import { directHumanAllowed, frameParents } from "./human-frame";
import {
  allow,
  exhausted,
  authFailureDelay,
  currentEpoch,
  EPOCH_NOT_LOWERED,
  json,
  newId,
  newKey,
  nowSeconds,
  RAISE_FLOOR,
  sha256hex,
  sourceOf,
  type Env,
} from "./app";
import {cookie,setCookie,sessionName,live,sameOrigin,session,type Session} from "./account-session";
import { cancelPending, spaceNickname } from "./lost-key";
import { SPACE_LIMITS } from "./brand";
import { addWriteEstimate, budgetGuard, dayStart, requireCapacity, SIGNUP_WRITE_WEIGHT, spaceDailyWriteLimit, STOP_MUTATIONS, STOP_TRAFFIC } from "./budget";
import { Refused } from "./policy";
import { requireSql, refusal } from "./transaction";
import { spaceLimit, spaceRateError } from "./traffic";

export async function newRecoveryCodes(db: D1Database, id: string, epoch: number, now: number) {
  const codes = Array.from({ length: 10 }, () => newKey("amr_"));
  const hashes = await Promise.all(codes.map(sha256hex));
  const inserts = hashes.map((hash) =>
    db.prepare("INSERT INTO recovery_codes(space_id,code_hash,created_at,key_epoch) VALUES(?,?,?,?)")
      .bind(id, hash, now, epoch),
  );
  return { codes, inserts };
}

export async function verifyHuman(env: Env, url: URL, token: unknown) {
  if (typeof token !== "string" || !token || token.length > 2048) throw new Refused("invalid");
  const framed = env.HUMAN_ORIGIN !== undefined;
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  const fixtureHost = env.SSO_LOCAL === "on" && (
    (url.hostname === "home.localhost" && env.ACCOUNT_ORIGIN === url.origin) ||
    (url.hostname === "mailbox.localhost" && (env.MAILBOX_ORIGIN === url.origin || frameParents(env).includes(url.origin)))
  );
  const secret = env.TURNSTILE_SECRET;
  const dummy = /^(?:1|2|3)x0+AA$/.test(secret ?? "");
  if (!secret || (dummy && !loopback && !fixtureHost)) throw new Refused("forbidden");
  if (framed ? !frameParents(env).includes(url.origin) :
      !directHumanAllowed(env, url) && !(dummy && (loopback || fixtureHost))) throw new Refused("forbidden");
  let verified = false;
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      body: new URLSearchParams({ secret, response: token }),
    });
    if (r.ok) {
      const result = await r.json<{ success: boolean; hostname?: string; action?: string }>();
      verified = result.success === true && (framed
        ? result.hostname === new URL(env.HUMAN_ORIGIN!).hostname && result.action === "mailbox_human"
        : dummy || result.hostname === new URL(env.PUBLIC_BASE_URL || url.origin).hostname);
    }
  } catch {
    /* Siteverify unavailability closes enrollment and recovery. */
  }
  if (!verified) throw new Refused("forbidden");
}

export async function enroll(request: Request, env: Env, url: URL, body: Record<string, unknown>, recover: boolean) {
  if (!env.SOURCE_HASH_KEY?.trim()) throw new Refused("forbidden");
  const source = await sourceOf(request, env);
  if (await exhausted(env, "auth_fail", source))
    throw new Refused("rate_limited", recover ? await authFailureDelay(env, source) : undefined);
  try {
    let owner: Session|null = null;
    if (!recover && cookie(request,sessionName(request,env)) && env.ACCOUNT_ORIGIN) {
      sameOrigin(request,env); owner=await session(request,env);
      if (!owner) {
        const result=json({error:"expired_account_session"},401);
        setCookie(result,request,sessionName(request,env),"",0);
        return result;
      }
    }
    return await enrollChecked(env, url, body, recover, source,owner);
  } catch (e) {
    const reason = refusal(e);
    if ((reason?.code === "forbidden" || reason?.code === "nickname_taken") && !(await allow(env, "auth_fail", source)))
      throw new Refused("rate_limited", recover ? await authFailureDelay(env, source) : undefined);
    throw reason ?? e;
  }
}

async function enrollChecked(env: Env, url: URL, body: Record<string, unknown>, recover: boolean, ipHash: string, owner: Session|null) {
  const db = env.DB;
  const epoch = await currentEpoch(env);
  const now = nowSeconds();
  const day = dayStart();
  if (!recover) {
    if (!["on", "invite"].includes(env.SIGNUP_OPEN ?? "")) throw new Refused("signup_closed");
    await requireCapacity(db, STOP_MUTATIONS, SIGNUP_WRITE_WEIGHT);
  }
  const value = recover ? body.code : body.invite;
  if (typeof value !== "string" || !value || value.length > 256) throw new Refused("invalid");
  await verifyHuman(env, url, body.turnstile);
  const hash = await sha256hex(value);
  const key = newKey("ams_");
  const keyHash = await sha256hex(key);
  const guard = requireSql(db, "key_epoch_invalid", EPOCH_NOT_LOWERED, epoch);
  if (recover) {
    const holder = await db.prepare("SELECT space_id FROM recovery_codes WHERE code_hash=? AND used_at IS NULL")
      .bind(hash).first<string>("space_id");
    if (!holder) throw new Refused("forbidden");
    // Recovery returns the count across up to 30 rooms × 50 seats, including when only its 100-point reserve remains.
    const scope = spaceLimit(db, holder, now, false, 96, STOP_TRAFFIC, spaceDailyWriteLimit(env.SPACE_DAILY_WRITE_LIMIT), "recover");
    const results = await db.batch<{ id: string; active_participants: number }>([
      guard,
      requireSql(
        db,
        "forbidden",
        "EXISTS(SELECT 1 FROM recovery_codes c JOIN spaces s ON s.id=c.space_id" +
          " WHERE c.code_hash=? AND c.space_id=? AND c.used_at IS NULL AND c.key_epoch=? AND s.key_epoch=? AND s.status='active')",
        hash, holder,
        epoch,
        epoch,
      ),
      ...scope.guards, ...scope.updates,
      cancelPending(db, holder, "recovery"),
      db
        .prepare(
          "UPDATE spaces SET key_hash=?,last_seen_at=? WHERE id=(SELECT space_id FROM recovery_codes WHERE code_hash=?) RETURNING id",
        )
        .bind(keyHash, now, hash),
      db.prepare("UPDATE recovery_codes SET used_at=? WHERE code_hash=?").bind(now, hash),
      db
        .prepare(
          "SELECT count(*) AS active_participants FROM rooms r CROSS JOIN participants p ON p.room_id=r.id" +
            " WHERE r.owner_id=(SELECT space_id FROM recovery_codes WHERE code_hash=?) AND p.is_owner=0 AND p.revoked=0 AND p.key_epoch=?",
        )
        .bind(hash, epoch),
    ]).catch(e => spaceRateError(db, holder, now, e, "recover"));
    const [cancelled, space, , participants] = results.slice(-4);
    return json({ space_id: space.results[0].id, key, active_participants: participants.results[0].active_participants,
      loss_cancelled: cancelled.meta.changes === 1 });
  }

  const nickname = spaceNickname(body.nickname);
  const id = newId();
  const { codes, inserts } = await newRecoveryCodes(db, id, epoch, now);
  await db.batch([
    guard,
    budgetGuard(db, day, STOP_MUTATIONS, SIGNUP_WRITE_WEIGHT),
    requireSql(
      db,
      "rate_limited",
      "(SELECT count(*) FROM spaces WHERE created_ip_hash=? AND created_at>=?)<?",
      ipHash,
      day,
      SPACE_LIMITS.signups_per_ip_day,
    ),
    requireSql(
      db,
      "forbidden",
      "EXISTS(SELECT 1 FROM invite_codes WHERE code_hash=? AND expires_at>? AND used<max_uses)",
      hash,
      now,
    ),
    db.prepare("UPDATE invite_codes SET used=used+1 WHERE code_hash=?").bind(hash),
    db
      .prepare("INSERT INTO spaces(id,key_hash,key_epoch,created_at,created_ip_hash,last_seen_at,nickname) VALUES(?,?,?,?,?,?,?)")
      .bind(id, keyHash, epoch, now, ipHash, now, nickname),
    ...(owner ? [live(env,owner),db.prepare("INSERT INTO account_spaces VALUES(?,?)").bind(id,owner.account_id)] : []),
    ...inserts,
    db.prepare(RAISE_FLOOR).bind(epoch),
    addWriteEstimate(db, day, SIGNUP_WRITE_WEIGHT),
  ]);
  return json({ space_id: id, key, recovery_codes: codes });
}
