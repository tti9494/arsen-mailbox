import {sessionName,revokeSessions} from "./account-session";
import { currentEpoch, json, newKey, nowSeconds, sha256hex, type Env } from "./app";
import { accountOrigin, cookie, live, owned, sameOrigin, session, setCookie } from "./account-session";
import { emailRoute } from "./account-email";
import { enabledProviders, oauthRoute, openTestWindow } from "./account-oauth";
import { cancelPending } from "./lost-key";
import { Refused } from "./policy";
import { requireSql } from "./transaction";
import { ownProfile } from "./account-profile";
import { spaceCredential } from "./v2";

export async function accountRoute(req: Request, env: Env, path: string, body: Record<string, unknown>) {
  const url = new URL(req.url),
    db = env.DB;
  accountOrigin(req, env);
  if (req.headers.has("x-mailbox-key") || (req.headers.has("authorization") && path !== "spaces/link"))
    throw new Refused("forbidden");
  if (req.method !== "GET") sameOrigin(req, env);
  const oauth = /^oauth\/(kakao|google)\/(start|callback)$/.exec(path);
  if ((url.search && oauth?.[2] !== "callback") || url.searchParams.has("next") || "next" in body)
    throw new Refused("invalid");
  if (path === "key-only" && req.method === "GET") {
    const result = new Response(null, { status: 303, headers: { location: (env.MAILBOX_ORIGIN || url.origin) + "/app", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
    setCookie(result, req, "sso_pending", "", 0);
    return result;
  }
  if (path === "oauth-trial" && req.method === "POST") return openTestWindow(req, env, body.proof);
  if (oauth) return oauthRoute(req, env, oauth[1] as "kakao" | "google", oauth[2] === "callback", body);
  if (path === "email/start" && (body.purpose === "link:google" || body.purpose === "link:kakao")
    && !(await enabledProviders(req, env)).some(p => body.purpose === "link:" + p)) throw new Refused("not_found");
  if (path.startsWith("email/") && req.method === "POST") {
    if (env.ACCOUNT_EMAIL_MODE === "closed") throw new Refused("not_found");
    return emailRoute(req, env, path.slice(6), body);
  }
  const s = await session(req, env);
  if (path === "me" && req.method === "GET") {
    const emailOpen = env.ACCOUNT_EMAIL_MODE !== "closed" && !!env.TURNSTILE_SECRET;
    const methodsReady = {
      password_login: emailOpen && !!env.ACCOUNT_KDF,
      email_actions: emailOpen && !!env.ACCOUNT_MAIL && !!env.ACCOUNT_KDF,
      mail_reauth: emailOpen && !!env.ACCOUNT_MAIL,
    };
    if (!s) {
      const result = json({ account_id: null, spaces: [], oauth_providers: await enabledProviders(req, env), ...methodsReady });
      if (cookie(req,sessionName(req,env))) setCookie(result, req, sessionName(req,env), "", 0);
      return result;
    }
    const [spaces, methods, notices] = await db.batch([
      db
        .prepare(
          "SELECT p.id,p.nickname FROM account_spaces a JOIN spaces p ON p.id=a.space_id WHERE a.account_id=? AND p.status='active' AND p.key_epoch=? ORDER BY p.created_at DESC",
        )
        .bind(s.account_id, s.epoch),
      db
        .prepare("SELECT provider FROM account_methods WHERE account_id=? ORDER BY provider")
        .bind(s.account_id),
      db
        .prepare("SELECT kind,space_id,at FROM account_notices WHERE account_id=? ORDER BY id DESC LIMIT 10")
        .bind(s.account_id),
    ]);
    return json({
      account_id: s.account_id,
      ...methodsReady,
      oauth_providers: await enabledProviders(req, env),
      email: s.email,
      profile: await ownProfile(env, s.account_id),
      sso_pending: !!env.MAILBOX_ORIGIN && !!cookie(req,"sso_pending"),
      spaces: spaces.results,
      methods: methods.results,
      notices: notices.results,
      fresh_action: s.fresh_until > nowSeconds() ? s.fresh_action : null,
    });
  }
  if (!s) throw new Refused("unauthorized");
  if (req.method !== "POST") throw new Refused("not_found");
  if (path === "logout" || path === "logout-device") {
    if (path === "logout") await db.batch([live(env,s),...revokeSessions(db,s.account_id)]);
    else await db.batch([live(env,s),db.prepare("DELETE FROM account_sessions WHERE digest=? AND account_id=?").bind(s.digest,s.account_id)]);
    const result = json({ ok: true, device_exit: env.MAILBOX_ORIGIN ? env.MAILBOX_ORIGIN + "/device/logout" : null });
    setCookie(result, req, "sso_pending", "", 0);
    setCookie(result, req, sessionName(req,env), "", 0);
    return result;
  }
  if (path === "spaces/link") {
    const p = await spaceCredential(req, env, false, false, 2, null);
    const other = await db
      .prepare("SELECT account_id FROM account_spaces WHERE space_id=?")
      .bind(p.id)
      .first<string>("account_id");
    if (other && other !== s.account_id) return json({ error: "space_already_linked" }, 409);
    const result = await db.batch([
      live(env, s),
      p.guard,
      requireSql(
        db,
        "forbidden",
        "NOT EXISTS(SELECT 1 FROM account_spaces WHERE space_id=? AND account_id<>?)",
        p.id,
        s.account_id,
      ),
      db.prepare("INSERT OR IGNORE INTO account_spaces VALUES(?,?)").bind(p.id, s.account_id),
      cancelPending(db, p.id, "credential"),
    ]);
    return json({ space_id: p.id, loss_cancelled: result.at(-1)!.meta.changes === 1 });
  }
  if (path === "spaces/rotate") {
    const id = body.space_id;
    if (typeof id !== "string" || !(await owned(env, s, id))) throw new Refused("forbidden");
    const key = newKey("ams_"),
      epoch = await currentEpoch(env);
    const results = await db.batch([
      live(env, s, "rotate:" + id),
      requireSql(
        db,
        "forbidden",
        "EXISTS(SELECT 1 FROM account_spaces a JOIN spaces p ON p.id=a.space_id WHERE a.account_id=? AND p.id=? AND p.status='active' AND p.key_epoch=?)",
        s.account_id,
        id,
        epoch,
      ),
      cancelPending(db, id, "recovery"),
      db
        .prepare("UPDATE spaces SET key_hash=?,last_seen_at=unixepoch() WHERE id=?")
        .bind(await sha256hex(key), id),
      db
        .prepare(
          "INSERT INTO account_notices(account_id,space_id,at,kind) VALUES(?,?,unixepoch(),'space_key_replaced')",
        )
        .bind(s.account_id, id),
      ...revokeSessions(db,s.account_id),
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM participants p JOIN rooms r ON r.id=p.room_id WHERE r.owner_id=? AND p.revoked=0 AND p.is_owner=0 AND p.key_epoch=?",
        )
        .bind(id, epoch),
    ]);
    // The durable account inbox and rotation commit together. A transient mail failure still leaves the notice there.
    if (env.ACCOUNT_MAIL) {
      try {
        await env.ACCOUNT_MAIL.fetch("https://mail.internal/notice", {
          method: "POST",
          body: JSON.stringify({
            email: s.email,
            kind: "space_key_replaced",
            space_id: id,
            at: nowSeconds(),
          }),
        });
      } catch {
        /* The recipient can read the committed notice on next sign-in. */
      }
    }
    const result = json({
      space_id: id,
      key,
      active_participants: (results.at(-1)!.results[0] as { n: number }).n,
    });
    setCookie(result, req, sessionName(req,env), "", 0);
    return result;
  }
  throw new Refused("not_found");
}
