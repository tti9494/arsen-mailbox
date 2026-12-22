import {revokeSessions} from "./account-session";
import { loginActivity, signupActivity } from "./account-activity";
import { currentEpoch, json, newId, nowSeconds, sha256hex, type Env } from "./app";
import {
  accountToken,
  address,
  issue,
  live,
  owned,
  session,
  throttle,
  type Session,
} from "./account-session";
import { verifyHuman } from "./enrollment";
import { Refused } from "./policy";
import { requireSql } from "./transaction";

type Body = Record<string, unknown>;
const prefix = "$argon2id$v=19$m=19456,t=2,p=1$";
const encode = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/=+$/, "");
async function passwordHash(env: Env, password: unknown, salt: string) {
  if (typeof password !== "string" || password.length < 12 || password.length > 128)
    throw new Refused("invalid");
  if (!env.ACCOUNT_KDF) throw new Refused("account_unavailable");
  try {
    const response = await env.ACCOUNT_KDF.fetch("https://kdf.internal/argon2id", {
      method: "POST",
      body: JSON.stringify({ password, salt }),
      signal: AbortSignal.timeout(8000),
    });
    if (response.ok) {
      const digest = await response.text();
      if (/^[A-Za-z0-9+/]{43}$/.test(digest)) return prefix + salt + "$" + digest;
    }
  } catch {
    /* Provider errors may contain submitted values. Expose only a fixed code. */
  }
  throw new Refused("account_unavailable");
}
function matches(a: string, b: string) {
  if (a.length !== b.length) return false;
  const encoder = new TextEncoder();
  return crypto.subtle.timingSafeEqual(encoder.encode(a), encoder.encode(b));
}
async function emailStart(req: Request, env: Env, body: Body, s: Session | null) {
  const db = env.DB,
    purpose = body.purpose;
  const step =
    typeof purpose === "string" && /^(link:(email|kakao|google)|rotate:[\w-]{1,64})$/.test(purpose);
  const linking = purpose === "add-email";
  if ((!step && !linking && purpose !== "signup" && purpose !== "reset") || ((step || linking) && !s))
    throw new Refused("invalid");
  if (
    linking &&
    (body.consent !== true || s!.fresh_action !== "link:email" || s!.fresh_until <= nowSeconds())
  )
    throw new Refused("forbidden");
  if (step && purpose.startsWith("rotate:") && !(await owned(env, s!, purpose.slice(7))))
    throw new Refused("forbidden");
  const email = step ? s!.email : address(body.email);
  await throttle(req, env, email);
  await verifyHuman(env, new URL(req.url), body.turnstile);
  const method = await db
    .prepare("SELECT account_id FROM account_methods WHERE provider='email' AND subject=?")
    .bind(email)
    .first<string>("account_id");
  const response = json({ accepted: true });
  if ((purpose === "reset" && !method) || ((purpose === "signup" || linking) && method)) return response;
  if (!env.ACCOUNT_MAIL) throw new Refused("forbidden");
  const raw = accountToken(),
    hash = await sha256hex(raw);
  await db.batch([
    ...(s && (step || linking) ? [live(env, s, linking ? "link:email" : undefined)] : []),
    db
      .prepare("INSERT INTO account_challenges VALUES(?,?,?,?,?,?,?)")
      .bind(
        hash,
        purpose,
        email,
        nowSeconds() + 300,
        step || linking ? s!.account_id : method,
        step || linking ? s!.digest : null,
        await currentEpoch(env),
      ),
  ]);
  let delivered = false;
  try {
    const delivery = await env.ACCOUNT_MAIL.fetch("https://mail.internal/verification", {
      method: "POST",
      body: JSON.stringify({ email, purpose, link: env.ACCOUNT_ORIGIN + "/account#confirm=" + raw }),
    });
    delivered = delivery.ok;
  } catch {
    delivered = false;
  } finally {
    if (!delivered) await db.prepare("DELETE FROM account_challenges WHERE digest=?").bind(hash).run();
  }
  if (!delivered) throw new Refused("forbidden");
  return response;
}
export async function emailRoute(req: Request, env: Env, path: string, body: Body) {
  const db = env.DB,
    s = await session(req, env);
  if (path === "start") return emailStart(req, env, body, s);
  if (path === "login") {
    const email = address(body.email);
    await throttle(req, env, email);
    await verifyHuman(env, new URL(req.url), body.turnstile);
    const row = await db
      .prepare("SELECT account_id,password_hash FROM account_methods WHERE provider='email' AND subject=?")
      .bind(email)
      .first<{ account_id: string; password_hash: string }>();
    const salt = row?.password_hash.split("$")[4] || "AAAAAAAAAAAAAAAAAAAAAA";
    const hash = await passwordHash(env, body.password, salt);
    if (!row || !matches(row.password_hash, hash)) throw new Refused("forbidden");
    return issue(
      req,
      env,
      row.account_id,
      [
        requireSql(
          db,
          "forbidden",
          "EXISTS(SELECT 1 FROM account_methods WHERE provider='email' AND subject=? AND account_id=? AND password_hash=?)",
          email,
          row.account_id,
          hash,
        ),
        loginActivity(db, row.account_id, false),
      ],
      json({ ok: true }),
    );
  }
  if (path !== "confirm" || typeof body.token !== "string" || body.token.length > 100)
    throw new Refused("invalid");
  await throttle(req, env);
  const digest = await sha256hex(body.token);
  const c = await db
    .prepare("SELECT * FROM account_challenges WHERE digest=? AND expires>unixepoch() AND epoch=?")
    .bind(digest, await currentEpoch(env))
    .first<{ purpose: string; email: string; account_id: string | null; session_digest: string | null }>();
  if (!c || (c.session_digest && (!s || c.session_digest !== s.digest))) throw new Refused("forbidden");
  const statements = [
    requireSql(
      db,
      "forbidden",
      "EXISTS(SELECT 1 FROM account_challenges WHERE digest=? AND expires>unixepoch() AND epoch=?)",
      digest,
      await currentEpoch(env),
    ),
    db.prepare("DELETE FROM account_challenges WHERE digest=?").bind(digest),
  ];
  if (c.session_digest && s)
    statements.push(live(env, s, c.purpose === "add-email" ? "link:email" : undefined));
  if (c.purpose.startsWith("link:") || c.purpose.startsWith("rotate:")) {
    if (!s) throw new Refused("forbidden");
    return issue(req, env, s.account_id, statements, json({ verified: c.purpose }), c.purpose);
  }
  const hash = await passwordHash(env, body.password, encode(crypto.getRandomValues(new Uint8Array(16))));
  const id = c.account_id || newId();
  if (c.purpose === "reset") {
    statements.push(
      requireSql(
        db,
        "forbidden",
        "EXISTS(SELECT 1 FROM account_methods WHERE account_id=? AND provider='email' AND subject=?)",
        id,
        c.email,
      ),
      db
        .prepare("UPDATE account_methods SET password_hash=? WHERE provider='email' AND subject=?")
        .bind(hash, c.email),
      ...revokeSessions(db,id),
      db.prepare("DELETE FROM account_challenges WHERE account_id=?").bind(id),
    );
  } else {
    statements.push(
      requireSql(
        db,
        "forbidden",
        "NOT EXISTS(SELECT 1 FROM account_methods WHERE provider='email' AND (subject=? OR account_id=?))",
        c.email,
        id,
      ),
    );
    if (c.purpose === "signup")
      statements.push(db.prepare("INSERT INTO accounts VALUES(?,?)").bind(id, c.email), signupActivity(db, id));
    statements.push(
      db
        .prepare(
          "INSERT INTO account_methods(provider,subject,account_id,password_hash) VALUES('email',?,?,?)",
        )
        .bind(c.email, id, hash),
    );
  }
  if (c.purpose === "add-email") return issue(req, env, id, statements, json({ ok: true }));
  await db.batch(statements);
  return json({ ok: true });
}
