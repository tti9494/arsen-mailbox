import * as oauth from "oauth4webapi";
import { currentEpoch, json, newId, newKey, nowSeconds, SECURITY_HEADERS, sha256hex, type Env } from "./app";
import { accountOrigin, address, cookie, issue, live, session, setCookie, throttle } from "./account-session";
import { Refused } from "./policy";
import { loginActivity } from "./account-activity";
import { joinSameEmail, sameEmailAccount } from "./account-link";
import { requireSql } from "./transaction";
import { googleProfile, kakaoProfile, profileScope, profileWrite, scopeFor, type Profile } from "./account-profile";

type Provider = "google" | "kakao";
async function testGrantTtl(env: Env, proof: unknown): Promise<number> {
  if (typeof proof !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(proof)) return 0;
  const parsed = /^(\d{10}):([a-f0-9]{64})$/.exec(env.OAUTH_TEST_GRANT || "");
  if (!parsed) return 0;
  const ttl = Number(parsed[1]) - nowSeconds();
  if (ttl <= 0 || ttl > 8 * 3600 || await sha256hex(proof) !== parsed[2]) return 0;
  return ttl;
}
export async function openTestWindow(req: Request, env: Env, proof: unknown) {
  if (![env.GOOGLE_LOGIN_ENABLED, env.KAKAO_LOGIN_ENABLED].includes("test"))
    throw new Refused("not_found");
  const ttl = await testGrantTtl(env, proof);
  if (!ttl) throw new Refused("not_found");
  const result = json({ ok: true });
  setCookie(result, req, "oauth_trial", String(proof), ttl);
  return result;
}
export async function enabledProviders(req: Request, env: Env): Promise<Provider[]> {
  const trial = await testGrantTtl(env, cookie(req, "oauth_trial"));
  const enabled = (mode: string | undefined) => mode === "on" || (mode === "test" && trial > 0);
  return (["kakao", "google"] as const).filter(p => p === "google"
    ? enabled(env.GOOGLE_LOGIN_ENABLED) && !!env.GOOGLE_CLIENT_ID && !!env.GOOGLE_CLIENT_SECRET
    : enabled(env.KAKAO_LOGIN_ENABLED) && !!env.KAKAO_REST_API_KEY && !!env.KAKAO_CLIENT_SECRET);
}
function settings(env: Env, p: Provider) {
  const google = p === "google";
  const client_id = google ? env.GOOGLE_CLIENT_ID : env.KAKAO_REST_API_KEY;
  const secret = google ? env.GOOGLE_CLIENT_SECRET : env.KAKAO_CLIENT_SECRET;
  if (!client_id || !secret) throw new Refused("forbidden");
  const server: oauth.AuthorizationServer = google
    ? {
        issuer: "https://accounts.google.com",
        authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
        token_endpoint: "https://oauth2.googleapis.com/token",
        jwks_uri: "https://www.googleapis.com/oauth2/v3/certs",
      }
    : {
        issuer: "https://kauth.kakao.com",
        authorization_endpoint: "https://kauth.kakao.com/oauth/authorize",
        token_endpoint: "https://kauth.kakao.com/oauth/token",
        jwks_uri: "https://kauth.kakao.com/.well-known/jwks.json",
      };
  return { server, client: { client_id, id_token_signed_response_alg: "RS256" }, secret };
}
export async function oauthRoute(
  req: Request,
  env: Env,
  provider: Provider,
  callback: boolean,
  body: Record<string, unknown>,
) {
  if (!(await enabledProviders(req, env)).includes(provider)) throw new Refused("not_found");
  const origin = accountOrigin(req, env),
    redirect = origin + "/api/account/oauth/" + provider + "/callback";
  const { server, client, secret } = settings(env, provider);
  const s = await session(req, env);
  if (!callback) {
    if (req.method !== "POST") throw new Refused("invalid");
    const linking = body.intent === "link";
    if ((linking && (!s || body.consent !== true)) || (!linking && (s || body.intent !== "login")))
      throw new Refused("forbidden");
    await throttle(req, env);
    const verifier = oauth.generateRandomCodeVerifier(),
      state = oauth.generateRandomState(),
      nonce = oauth.generateRandomNonce(),
      binding = newKey("");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: client.client_id,
      redirect_uri: redirect,
      scope: scopeFor(env, provider),
      state,
      nonce,
    });
    if (provider === "google") {
      query.set("code_challenge", await oauth.calculatePKCECodeChallenge(verifier));
      query.set("code_challenge_method", "S256");
      query.set("prompt", "select_account");
    } else {
      query.set("prompt", "login");
    }
    await env.DB.batch([
      ...(linking && s ? [live(env, s, "link:" + provider)] : []),
      env.DB.prepare("INSERT INTO account_flows VALUES(?,?,?,?,?,?,?,?,?)").bind(
        await sha256hex(binding),
        state,
        verifier,
        nonce,
        nowSeconds() + 300,
        linking ? s!.digest : null,
        provider,
        Number(linking),
        await currentEpoch(env),
      ),
    ]);
    const fixture = env.ACCOUNT_FIXTURE_IDP === "on" && (origin === "http://127.0.0.1:18157" || (env.SSO_LOCAL==="on" && ["http://127.0.0.1:18257","http://127.0.0.1:18657","http://127.0.0.1:18757","http://127.0.0.1:18857","http://127.0.0.1:18967","http://127.0.0.1:19157","https://home.localhost:19257"].includes(origin)));
    const authorization = fixture
      ? ("http://localhost:" + (Number(new URL(origin).port)+1) + "/") + provider + "/authorize"
      : server.authorization_endpoint!;
    const result = json({ url: authorization + "?" + query });
    setCookie(result, req, "flow", binding, 300);
    return result;
  }
  // Only this closed vocabulary reaches diagnostics. Do not inspect callback values or exceptions for logging.
  let outcome: "flow"|"response"|"exchange"|"token"|"signature"|"identity"|"session" = "flow";
  let matchedFlow=false;
  const count=(stage:typeof outcome|"issued")=>env.DB.prepare("INSERT INTO oauth_outcomes VALUES(?,1) ON CONFLICT(outcome) DO UPDATE SET total=total+1").bind(stage);
  const success=env.OAUTH_DIAGNOSTICS==="aggregate" ? [count("issued")] : [];
  try {
    if (req.method !== "GET") throw new Refused("invalid");
    const url = new URL(req.url);
    const flow = await env.DB.prepare(
      "DELETE FROM account_flows WHERE digest=? AND state=? AND provider=? AND expires>unixepoch() AND epoch=? RETURNING *",
    )
      .bind(
        await sha256hex(cookie(req, "flow")),
        url.searchParams.get("state") || "",
        provider,
        await currentEpoch(env),
      )
      .first<{
        state: string;
        nonce: string;
        verifier: string;
        prior_session: string | null;
        linking: number;
      }>();
    matchedFlow=!!flow;
    if (!flow || (flow.linking ? !s || s.digest !== flow.prior_session : !!s)) throw new Refused("forbidden");
    let subject: string, email: string, profile: Profile | null = null;
    try {
      outcome="response";
      const params = oauth.validateAuthResponse(server, client, url, flow.state);
      outcome="exchange";
      const token = await oauth.authorizationCodeGrantRequest(
        server,
        client,
        oauth.ClientSecretPost(secret),
        params,
        redirect,
        provider === "google" ? flow.verifier : oauth.nopkce,
        { signal: AbortSignal.timeout(7000) },
      );
      outcome="token";
      const tokens = await oauth.processAuthorizationCodeResponse(server, client, token, {
        expectedNonce: flow.nonce,
        requireIdToken: true,
      });
      outcome="signature";
      await oauth.validateApplicationLevelSignature(server, token, { signal: AbortSignal.timeout(7000) });
      outcome="identity";
      const claims = oauth.getValidatedIdTokenClaims(tokens)!;
      subject = claims.sub;
      if (provider === "google") {
        if (claims.email_verified !== true) throw new Error();
        email = address(claims.email);
        if (profileScope(env, provider)) profile = googleProfile(claims);
      } else {
        const response = await fetch("https://kapi.kakao.com/v2/user/me", {
          headers: { Authorization: "Bearer " + tokens.access_token },
          redirect: "manual",
          signal: AbortSignal.timeout(7000),
        });
        if (!response.ok) throw new Error();
        const user = await response.json<{
          id: number;
          kakao_account?: { is_email_valid: boolean; is_email_verified: boolean; email: string;
            profile?: { nickname?: unknown; profile_image_url?: unknown; is_default_image?: unknown } };
        }>();
        if (
          !Number.isSafeInteger(user.id) ||
          String(user.id) !== subject ||
          user.kakao_account?.is_email_valid !== true ||
          user.kakao_account.is_email_verified !== true
        )
          throw new Error();
        email = address(user.kakao_account.email);
        if (profileScope(env, provider)) profile = kakaoProfile(user.kakao_account);
      }
    } catch {
      throw new Refused("forbidden");
    }
    outcome="session";
    const result = new Response(null, { status: 303, headers: { ...SECURITY_HEADERS, location: "/account" } });
    setCookie(result, req, "flow", "", 0);
    const db = env.DB;
    const existing = await db
      .prepare("SELECT account_id FROM account_methods WHERE provider=? AND subject=?")
      .bind(provider, subject)
      .first<string>("account_id");
    if (flow.linking && s) {
      return await issue(
        req,
        env,
        s.account_id,
        [
          ...success,
          live(env, s, "link:" + provider),
          requireSql(
            db,
            "forbidden",
            "NOT EXISTS(SELECT 1 FROM account_methods WHERE provider=? AND (subject=? OR account_id=?))",
            provider,
            subject,
            s.account_id,
          ),
          db
            .prepare("INSERT INTO account_methods(provider,subject,account_id) VALUES(?,?,?)")
            .bind(provider, subject, s.account_id),
          db
            .prepare("UPDATE account_sessions SET fresh_until=0,fresh_action=NULL WHERE digest=?")
            .bind(s.digest),
          ...profileWrite(env, s.account_id, provider, profile),
        ],
        result,
      );
    }
    const joined = existing ? null : await sameEmailAccount(db, provider, email);
    const id = existing || joined || newId();
    return await issue(
      req,
      env,
      id,
      existing
        ? [...success, loginActivity(db, id, false), ...profileWrite(env, id, provider, profile)]
        : joined
        ? [...success, ...joinSameEmail(db, provider, subject, email, id), loginActivity(db, id, false), ...profileWrite(env, id, provider, profile)]
        : [
            ...success,
            db.prepare("INSERT INTO accounts VALUES(?,?)").bind(id, email),
            db
              .prepare("INSERT INTO account_methods(provider,subject,account_id) VALUES(?,?,?)")
              .bind(provider, subject, id),
            loginActivity(db, id, true),
            ...profileWrite(env, id, provider, profile),
          ],
      result,
    );
  } catch (cause) {
    if(matchedFlow && env.OAUTH_DIAGNOSTICS==="aggregate") {
      try { await count(outcome).run(); } catch { /* Telemetry cannot authorize or reveal a failed exchange. */ }
    }
    throw cause;
  }
}
