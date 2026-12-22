import {
  allow,
  sourceOf,
  currentEpoch,
  EPOCH_NOT_LOWERED,
  json,
  SECURITY_HEADERS,
  sha256hex,
  type Env,
} from "./app";
import {
  accountToken,
  audience,
  cookie,
  live,
  session,
  sessionName,
  setCookie,
} from "./account-session";
import { currentProducts } from "./store-catalog";
import { Refused } from "./policy";
import { registeredPlazaCallback } from "./plaza-registration";
import { requireSql } from "./transaction";

const identity = /^[a-f0-9]{64}$/;
const client = "mailbox";
const callbackPath = "/api/sso/callback";
const transactionTTL = 300;
function redirect(location: string) {
  return new Response(null, {
    status: 303,
    headers: { ...SECURITY_HEADERS, location },
  });
}
function exact(params: URLSearchParams, keys: string[]) {
  if (
    [...params.keys()].length !== keys.length ||
    keys.some((key) => params.getAll(key).length !== 1)
  )
    throw new Refused("invalid");
}
function fixedDestination(params: URLSearchParams) {
  if (!params.size) return "/app";
  if (params.get("destination") === "rooms") { exact(params, ["destination"]); return "/my-rooms"; }
  exact(params, ["destination", "product"]);
  const id = params.get("product");
  if (
    params.get("destination") !== "apply" ||
    !currentProducts.some((product) => product.id === id)
  )
    throw new Refused("invalid");
  return "/app/store-apply?product=" + id;
}
export async function challenge(verifier: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}
type Transaction = {
  state: string;
  verifier: string;
  challenge: string;
  client: string;
  callback: string;
  destination: string;
};
export async function routeSso(req: Request, env: Env, url: URL) {
  const role = audience(req, env),
    action = url.pathname,
    q = url.searchParams;
  if (
    req.method !== "GET" ||
    req.headers.has("authorization") ||
    req.headers.has("x-mailbox-key")
  )
    throw new Refused("forbidden");
  const home = env.ACCOUNT_ORIGIN!,
    box = env.MAILBOX_ORIGIN!,
    callback = box + callbackPath;
  if (role === "home" && action === "/go/mailbox") {
    fixedDestination(q);
    return redirect(box + "/api/sso/start" + url.search);
  }
  if (role === "mailbox" && action === "/api/service/me") {
    exact(q, []);
    const active = await session(req, env);
    return json({ signed_in: !!active }, active ? 200 : 401);
  }
  if (
    !env.SOURCE_HASH_KEY ||
    !(await allow(env, "sso", await sourceOf(req, env)))
  )
    throw new Refused("rate_limited", 60);
  if (role === "mailbox" && action === "/api/sso/start") {
    const destination = fixedDestination(q),
      state = accountToken(),
      browser = accountToken(),
      verifier = accountToken();
    const proof = await challenge(verifier);
    await env.DB.prepare(
      "INSERT INTO sso_transactions VALUES(?,?,?,?,?,?,?,unixepoch()+?)",
    )
      .bind(
        state,
        await sha256hex(browser),
        verifier,
        proof,
        client,
        callback,
        destination,
        transactionTTL,
      )
      .run();
    const query = new URLSearchParams({
      state,
      client_id: client,
      redirect_uri: callback,
      code_challenge: proof,
      code_challenge_method: "S256",
    });
    const response = redirect(home + "/api/sso/authorize?" + query);
    setCookie(response, req, "sso_browser", browser, transactionTTL);
    return response;
  }
  const resume = action === "/api/sso/resume";
  if (role === "home" && (action === "/api/sso/authorize" || resume)) {
    exact(
      q,
      resume
        ? []
        : [
            "state",
            "client_id",
            "redirect_uri",
            "code_challenge",
            "code_challenge_method",
          ],
    );
    const state = resume ? cookie(req, "sso_pending") : q.get("state")!;
    if (!identity.test(state)) throw new Refused("invalid");
    const tx = await env.DB.prepare(
      "SELECT * FROM sso_transactions WHERE state=? AND expires>unixepoch()" +
      " AND ((client=? AND callback=?) OR (client='plaza' AND callback=?))",
    )
      .bind(state, client, callback, registeredPlazaCallback(env))
      .first<Transaction>();
    if (
      !tx ||
      (!resume &&
        (q.get("redirect_uri") !== tx.callback ||
          q.get("client_id") !== tx.client ||
          q.get("code_challenge") !== tx.challenge ||
          q.get("code_challenge_method") !== "S256"))
    )
      throw new Refused("forbidden");
    const s = await session(req, env);
    if (!s) {
      const result = redirect(home + "/account");
      setCookie(result, req, "sso_pending", state, transactionTTL);
      return result;
    }
    const code = accountToken();
    await env.DB.batch([
      live(env, s),
      requireSql(
        env.DB,
        "forbidden",
        "EXISTS(SELECT 1 FROM sso_transactions WHERE state=? AND expires>unixepoch()) AND NOT EXISTS(SELECT 1 FROM sso_codes WHERE state=?)",
        state,
        state,
      ),
      env.DB.prepare(
        "INSERT INTO sso_codes(digest,state,parent,account_id,generation,epoch,expires) VALUES(?,?,?,?,?,?,unixepoch()+60)",
      ).bind(
        await sha256hex(code),
        state,
        s.digest,
        s.account_id,
        s.generation,
        s.epoch,
      ),
    ]);
    const result = redirect(
      tx.callback + "?" + new URLSearchParams({ code, state }),
    );
    setCookie(result, req, "sso_pending", "", 0);
    return result;
  }
  if (role === "mailbox" && action === callbackPath) {
    exact(q, ["state", "code"]);
    const state = q.get("state")!,
      code = q.get("code")!,
      browser = cookie(req, "sso_browser");
    if (
      ![state, code, browser].every((value) => identity.test(value)) ||
      !env.SSO_EXCHANGE
    )
      throw new Refused("forbidden");
    const tx = await env.DB.prepare(
      "SELECT * FROM sso_transactions WHERE state=? AND browser_hash=? AND client=? AND callback=? AND expires>unixepoch()",
    )
      .bind(state, await sha256hex(browser), client, callback)
      .first<Transaction>();
    if (!tx) throw new Refused("forbidden");
    const credential = accountToken();
    const exchanged = await env.SSO_EXCHANGE.fetch(
      "https://sso.internal/exchange",
      {
        method: "POST",
        body: JSON.stringify({
          state,
          code,
          verifier: tx.verifier,
          client,
          callback,
          digest: await sha256hex(credential),
          prior: await sha256hex(cookie(req, sessionName(req, env))),
        }),
      },
    );
    if (exchanged.status !== 204) throw new Refused("forbidden");
    const result = redirect(box + tx.destination);
    setCookie(result, req, "sso_browser", "", 0);
    setCookie(result, req, sessionName(req, env), credential, 43200);
    return result;
  }
  throw new Refused("not_found");
}
// Entry point for a private service binding. No public Worker route exposes this exchange.
export async function exchange(req: Request, env: Env) {
  if (req.url !== "https://sso.internal/exchange" || req.method !== "POST")
    return new Response(null, { status: 404 });
  try {
    const v = await req.json<Record<string, string>>();
    if (
      ![v.code, v.state, v.verifier, v.digest, v.prior].every(
        (x) => typeof x === "string" && identity.test(x),
      ) ||
      v.client !== client ||
      v.callback !== env.MAILBOX_ORIGIN + callbackPath
    )
      throw new Error();
    const epoch = await currentEpoch(env);
    await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM account_sessions WHERE audience='mailbox' AND digest=?",
      ).bind(v.prior),
      env.DB.prepare(
        "INSERT INTO account_sessions(digest,account_id,expires,epoch,audience,generation,parent_digest) SELECT ?,s.account_id,s.expires,s.epoch,'mailbox',s.generation,s.digest FROM sso_codes c JOIN sso_transactions t ON t.state=c.state JOIN account_sessions s ON s.digest=c.parent WHERE c.digest=? AND t.state=? AND t.challenge=? AND t.client=? AND t.callback=? AND c.expires>unixepoch() AND t.expires>unixepoch() AND s.expires>unixepoch() AND s.audience='home' AND s.account_id=c.account_id AND s.generation=c.generation AND s.generation=COALESCE((SELECT generation FROM account_generations WHERE account_id=c.account_id),0) AND c.epoch=s.epoch AND s.epoch=? AND " +
          EPOCH_NOT_LOWERED,
      ).bind(
        v.digest,
        await sha256hex(v.code),
        v.state,
        await challenge(v.verifier),
        client,
        v.callback,
        epoch,
        epoch,
      ),
      requireSql(env.DB, "forbidden", "changes()=1"),
      env.DB.prepare("DELETE FROM sso_transactions WHERE state=?").bind(
        v.state,
      ),
    ]);
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 403 });
  }
}
