import {
  allow,
  currentEpoch,
  EPOCH_NOT_LOWERED,
  nowSeconds,
  sha256hex,
  sourceOf,
  type Env,
} from "./app";
import { Refused } from "./policy";
import { requireSql } from "./transaction";

export function accountOrigin(request: Request, env: Env) {
  const url = new URL(request.url);
  if (
    !env.ACCOUNT_ORIGIN ||
    url.origin !== env.ACCOUNT_ORIGIN ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && url.hostname === "127.0.0.1"))
  )
    throw new Refused("forbidden");
  return url.origin;
}

export function audience(request: Request, env: Env): "home" | "mailbox" {
  if (!env.MAILBOX_ORIGIN) {
    accountOrigin(request, env);
    return "home";
  }
  const home = new URL(env.ACCOUNT_ORIGIN || "https://invalid.invalid"),
    box = new URL(env.MAILBOX_ORIGIN);
  const local =
    env.SSO_LOCAL === "on" &&
    ((home.hostname==="127.0.0.1" && home.protocol==="http:") || (home.hostname==="home.localhost" && home.protocol==="https:")) &&
    box.hostname === "mailbox.localhost" &&
    box.protocol === home.protocol;
  if (
    !local &&
    (!["https://arsen-ai.com", "https://account.arsen-ai.com"].includes(home.origin) ||
      box.origin !== "https://mailbox.arsen-ai.com")
  )
    throw new Refused("forbidden");
  const origin = new URL(request.url).origin;
  if (origin === env.ACCOUNT_ORIGIN && home.origin === env.ACCOUNT_ORIGIN)
    return "home";
  if (origin === env.MAILBOX_ORIGIN && box.origin === env.MAILBOX_ORIGIN)
    return "mailbox";
  throw new Refused("forbidden");
}
export function sessionName(request: Request, env: Env) {
  return env.MAILBOX_ORIGIN ? audience(request, env) + "_session" : "account";
}
export const generationSQL =
  "COALESCE((SELECT g.generation FROM account_generations g WHERE g.account_id=account_sessions.account_id),0)";
export function revokeSessions(db: D1Database, id: string) {
  return [
    db
      .prepare(
        "INSERT INTO account_generations VALUES(?,1) ON CONFLICT(account_id) DO UPDATE SET generation=generation+1",
      )
      .bind(id),
    db.prepare("DELETE FROM account_sessions WHERE account_id=?").bind(id),
  ];
}
export function sameOrigin(request: Request, env: Env) {
  if (
    request.headers.get("origin") !== new URL(request.url).origin ||
    !/^application\/json(?:;|$)/i.test(
      request.headers.get("content-type") || "",
    )
  )
    throw new Refused("forbidden");
}

function cookieName(request: Request, name: string) {
  const url = new URL(request.url);
  const previewPort =
    url.protocol === "http:" &&
    ["18657", "18659", "18757", "18759", "19157", "19159", "18967", "18969"].includes(url.port)
      ? url.port + "_"
      : "";
  return (
    (url.protocol === "https:" ? "__Host-" : "") +
    "arsen_" +
    previewPort +
    (name === "account" ? "session" : name)
  );
}
export function cookie(request: Request, name: string) {
  const matches = (request.headers.get("cookie") || "")
    .split(/;\s*/)
    .filter((c) => c.startsWith(cookieName(request, name) + "="));
  if (matches.length !== 1) return "";
  return matches[0].split("=")[1] || "";
}
export function setCookie(
  response: Response,
  request: Request,
  name: string,
  value: string,
  ttl: number,
) {
  response.headers.append(
    "set-cookie",
    cookieName(request, name) +
      "=" +
      value +
      "; Max-Age=" +
      ttl +
      "; Path=/; HttpOnly; SameSite=Lax" +
      (new URL(request.url).protocol === "https:" ? "; Secure" : ""),
  );
}

export type Session = {
  digest: string;
  account_id: string;
  email: string;
  fresh_action: string | null;
  fresh_until: number;
  epoch: number;
  generation: number;
  audience: "home" | "mailbox";
};
export async function session(request: Request, env: Env) {
  const name = sessionName(request, env);
  const token = cookie(request, name);
  if (!token || !env.ACCOUNT_ORIGIN) return null;
  const scope = audience(request, env);
  const epoch = await currentEpoch(env);
  return env.DB.prepare(
    "SELECT s.*,a.email FROM account_sessions s JOIN accounts a ON a.id=s.account_id WHERE s.digest=? AND s.expires>unixepoch() AND s.epoch=? AND s.audience=? AND s.generation=COALESCE((SELECT generation FROM account_generations WHERE account_id=s.account_id),0)",
  )
    .bind(await sha256hex(token), epoch, scope)
    .first<Session>();
}
export function live(env: Env, s: Session, action?: string) {
  return requireSql(
    env.DB,
    "forbidden",
    "EXISTS(SELECT 1 FROM account_sessions WHERE digest=? AND account_id=? AND expires>unixepoch() AND epoch=? AND audience=? AND generation=? AND generation=" +
      generationSQL +
      (action ? " AND fresh_until>unixepoch() AND fresh_action=?" : "") +
      ") AND " +
      EPOCH_NOT_LOWERED,
    s.digest,
    s.account_id,
    s.epoch,
    s.audience,
    s.generation,
    ...(action ? [action] : []),
    s.epoch,
  );
}
export const accountToken = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
export async function issue(
  request: Request,
  env: Env,
  id: string,
  guards: D1PreparedStatement[],
  response: Response,
  action?: string,
) {
  const key = accountToken(),
    epoch = await currentEpoch(env);
  await env.DB.batch([
    ...guards,
    requireSql(env.DB, "key_epoch_invalid", EPOCH_NOT_LOWERED, epoch),
    env.DB.prepare("DELETE FROM account_sessions WHERE digest=?").bind(
      await sha256hex(cookie(request, sessionName(request, env))),
    ),
    env.DB.prepare(
      "INSERT INTO account_sessions(digest,account_id,expires,epoch,fresh_until,fresh_action,generation) VALUES(?,?,?,?,?,?,COALESCE((SELECT generation FROM account_generations WHERE account_id=?),0))",
    ).bind(
      await sha256hex(key),
      id,
      nowSeconds() + 43200,
      epoch,
      action ? nowSeconds() + 300 : 0,
      action || null,
      id,
    ),
  ]);
  setCookie(response, request, sessionName(request, env), key, 43200);
  return response;
}
export async function throttle(req: Request, env: Env, subject?: string) {
  if (!env.SOURCE_HASH_KEY) throw new Refused("forbidden");
  if (
    !(await allow(env, "account_ip", await sourceOf(req, env))) ||
    (subject &&
      !(await allow(env, "account_subject", await sha256hex(subject))))
  )
    throw new Refused("rate_limited", 600);
}
export function address(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 254 ||
    !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)
  )
    throw new Refused("invalid");
  return value.toLowerCase();
}
export async function owned(env: Env, s: Session, space: string) {
  return !!(await env.DB.prepare(
    "SELECT 1 FROM account_spaces a JOIN spaces p ON p.id=a.space_id JOIN account_sessions s ON s.account_id=a.account_id WHERE a.space_id=? AND s.digest=? AND s.expires>unixepoch() AND p.status='active' AND p.key_epoch=? AND s.epoch=?",
  )
    .bind(space, s.digest, s.epoch, s.epoch)
    .first());
}
