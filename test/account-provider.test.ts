import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import worker from "../src/app";

const origin = "http://127.0.0.1:18157";
const local = {
  ...env,
  ACCOUNT_ORIGIN: origin,
  OAUTH_DIAGNOSTICS: "aggregate",
  KEY_EPOCH: "0",
  SOURCE_HASH_KEY: "local",
  GOOGLE_LOGIN_ENABLED: "on",
  KAKAO_LOGIN_ENABLED: "on",
  GOOGLE_CLIENT_ID: "client",
  GOOGLE_CLIENT_SECRET: "fixture",
  KAKAO_REST_API_KEY: "client",
  KAKAO_CLIENT_SECRET: "fixture",
};
const pair = (await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    hash: "SHA-256",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
  },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "fixture", alg: "RS256" };
const b64 = (data: Uint8Array) =>
  btoa(String.fromCharCode(...data))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const json = (value: unknown) => b64(new TextEncoder().encode(JSON.stringify(value)));
beforeEach(async () => {
  await env.DB.exec("DELETE FROM rate_hits");
  await env.DB.exec("DELETE FROM oauth_outcomes");
});
afterEach(() => vi.unstubAllGlobals());
it.each([
  ["google", "exchange"],
  ["google", "signature"],
  ["google", "audience"],
  ["google", "nonce"],
  ["google", "expired"],
  ["google", "unverified"],
  ["kakao", "unverified"],
  ["kakao", "invalid_email"],
  ["kakao", "different_subject"],
  ["google", "response"],
  ["google", "session"],
  ["google", "issued"],
])("classifies the %s callback outcome for %s with its session result", async (provider, condition) => {
  const prefix = origin + "/api/account/oauth/" + provider + "/";
  const start = await worker.fetch(
    new Request(prefix + "start", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ intent: "login" }),
    }),
    local,
  );
  expect(start.status).toBe(200);
  const authorize = new URL((await start.json<{ url: string }>()).url);
  const now = Math.floor(Date.now() / 1000);
  const unsigned =
    json({ alg: "RS256", kid: "fixture" }) +
    "." +
    json({
      iss: provider === "google" ? "https://accounts.google.com" : "https://kauth.kakao.com",
      sub: "1001",
      aud: condition === "audience" ? "other" : "client",
      iat: now - 120,
      exp: condition === "expired" ? now - 90 : now + 60,
      nonce: condition === "nonce" ? "other" : authorize.searchParams.get("nonce"),
      email: "verified@example.test",
      email_verified: condition !== "unverified",
    });
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    pair.privateKey,
    new TextEncoder().encode(unsigned),
  );
  const jwt =
    unsigned + "." + b64(condition === "signature" ? new Uint8Array(256) : new Uint8Array(signature));
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const dest = String(input instanceof Request ? input.url : input);
    if (dest.includes("/certs") || dest.endsWith("jwks.json")) return Response.json({ keys: [jwk] });
    if (dest.endsWith("/v2/user/me"))
      return Response.json({
        id: condition === "different_subject" ? 1002 : 1001,
        kakao_account: {
          email: "verified@example.test",
          is_email_verified: condition !== "unverified",
          is_email_valid: condition !== "invalid_email",
        },
      });
    if(condition==="exchange")throw Error();
    if (dest.endsWith("/token"))
      return Response.json({ access_token: "sample", token_type: "Bearer", id_token: jwt });
    throw Error("unexpected endpoint");
  });
  if(condition==="session")await env.DB.prepare("CREATE TRIGGER fixture_session_unavailable BEFORE INSERT ON account_sessions BEGIN SELECT RAISE(ABORT,'unavailable'); END").run();
  const cb = await worker.fetch(
    new Request(
      prefix +
        "callback?" +
        new URLSearchParams({ state: authorize.searchParams.get("state")!, ...(condition==="response"?{error:"access_denied"}:{code:"fixture"}) }),
      {
        headers: { cookie: start.headers.get("set-cookie")!.split(";")[0] },
      },
    ),
    local,
  );
  if(condition==="session")await env.DB.prepare("DROP TRIGGER fixture_session_unavailable").run();
  if(condition==="issued"){
    expect(cb.status).toBe(303);expect(cb.headers.has("set-cookie")).toBe(true);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM account_sessions").first("n")).toBe(1);
    expect((await env.DB.prepare("SELECT outcome,total FROM oauth_outcomes").all()).results).toEqual([{outcome:"issued",total:1}]);return;
  }
  expect(cb.status).toBeGreaterThanOrEqual(400);
  expect(cb.headers.get("set-cookie")).toBeNull();
  const stage=["response","exchange","signature","session"].includes(condition)?condition:["nonce","expired","audience"].includes(condition)?"token":"identity";
  expect((await env.DB.prepare("SELECT outcome,total FROM oauth_outcomes").all()).results).toEqual([{outcome:stage,total:1}]);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM account_sessions").first("n")).toBe(0);
  expect(
    await env.DB.prepare("SELECT 1 FROM account_methods WHERE provider=?").bind(provider).first(),
  ).toBeNull();
});

it.each(["google", "kakao"])("keeps %s closed even when credentials are present", async provider => {
  const closed = { ...local, GOOGLE_LOGIN_ENABLED: "off", KAKAO_LOGIN_ENABLED: "off" };
  const request = (path: string, body?: object) => worker.fetch(new Request(origin + "/api/account/" + path, body ? {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
  } : {}), closed);
  expect((await (await request("me")).json<{oauth_providers:string[]}>()).oauth_providers).toEqual([]);
  for (const res of [
    await request("oauth/" + provider + "/start", { intent: "login" }),
    await request("oauth/" + provider + "/callback"),
    await request("email/start", { purpose: "link:" + provider }),
  ]) {
    expect(res.status).toBe(404);
    expect(res.headers.has("set-cookie")).toBe(false);
  }
});
