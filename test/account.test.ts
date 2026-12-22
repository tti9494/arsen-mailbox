import { env } from "cloudflare:test";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import worker, { sha256hex, type Env } from "../src/app";
import { setCookie } from "../src/account-session";

const origin = "http://127.0.0.1:18157",
  db = env.DB,
  email = "owner@example.test";
const local: Env = {
  ...env,
  ACCOUNT_ORIGIN: origin,
  ACCOUNT_KDF: env.ACCOUNT_KDF,
  KEY_EPOCH: "0",
  SOURCE_HASH_KEY: "fixture",
  TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
  GOOGLE_LOGIN_ENABLED: "on",
  KAKAO_LOGIN_ENABLED: "on",
  GOOGLE_CLIENT_ID: "preview",
  GOOGLE_CLIENT_SECRET: "fixture",
  KAKAO_REST_API_KEY: "preview",
  KAKAO_CLIENT_SECRET: "fixture",
};
const password = "synthetic-passphrase-" + crypto.randomUUID(),
  turnstile = "synthetic-human";
function call(
  path: string,
  body?: Record<string, unknown>,
  headers: Record<string, string> = {},
  settings: Env = local,
) {
  return worker.fetch(
    new Request(origin + "/api/account/" + path, {
      method: body ? "POST" : "GET",
      headers: { origin, "content-type": "application/json", ...headers },
      body: body ? JSON.stringify(body) : undefined,
    }),
    settings,
  );
}
beforeEach(async () => {
  await db.exec("DELETE FROM rate_hits");
  vi.stubGlobal("fetch", async () => Response.json({ success: true }));
});
afterEach(() => vi.unstubAllGlobals());
it("verifies the emailed invitation before setting an Argon2id password and matches unknown/wrong login responses", async () => {
  let link = "";
  const settings = {
    ...local,
    ACCOUNT_MAIL: {
      fetch: async (_u: string, init: RequestInit) => {
        link = JSON.parse(String(init.body)).link;
        return new Response(null, { status: 204 });
      },
    } as unknown as Fetcher,
  };
  expect((await call("email/start", { purpose: "signup", email, turnstile }, {}, settings)).status).toBe(200);
  expect(await db.prepare("SELECT id FROM accounts WHERE email=?").bind(email).first()).toBeNull();
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get("confirm")!;
  const challenge = await db
    .prepare("SELECT digest FROM account_challenges WHERE email=?")
    .bind(email)
    .first<string>("digest");
  expect(challenge === (await sha256hex(token))).toBe(true);
  expect((await call("email/confirm", { token, password })).status).toBe(200);
  const hash = await db
    .prepare("SELECT password_hash FROM account_methods WHERE subject=?")
    .bind(email)
    .first<string>("password_hash");
  expect(hash?.startsWith("$argon2id$v=19$m=19456,t=2,p=1$")).toBe(true);
  expect(hash?.includes(password)).toBe(false);
  const wrong = await call("email/login", { email, password: password + "bad", turnstile });
  const missing = await call("email/login", { email: "absent@example.test", password, turnstile });
  expect(wrong.status).toBe(403);
  expect(missing.status).toBe(403);
  expect(await wrong.text()).toBe(await missing.text());
  const login = await call("email/login", { email, password, turnstile });
  expect(login.status).toBe(200);
  const cookie = login.headers.get("set-cookie")!.split(";")[0],
    raw = cookie.split("=")[1];
  const session = await db
    .prepare("SELECT digest FROM account_sessions WHERE digest=?")
    .bind(await sha256hex(raw))
    .first();
  expect(!!session).toBe(true);
  expect(await db.prepare("SELECT digest FROM account_sessions WHERE digest=?").bind(raw).first()).toBeNull();
  expect((await call("logout", {}, { cookie, origin: "https://example.test" })).status).toBe(403);
  expect((await call("logout", {}, { cookie })).status).toBe(200);
  expect(
    (await (await call("me", undefined, { cookie })).json<{ account_id: string | null }>()).account_id,
  ).toBeNull();
}, 15_000);
it("enforces Turnstile and the account-specific attempt limit", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ success: false }));
  for (let i = 0; i < 8; i++)
    expect((await call("email/login", { email, password, turnstile })).status).toBe(403);
  expect((await call("email/login", { email, password, turnstile })).status).toBe(429);
});
it("rejects expired links and links from a previous restore epoch", async () => {
  for (const [expires, epoch] of [
    [0, 0],
    [Math.floor(Date.now() / 1000) + 300, 1],
  ]) {
    const raw = crypto.randomUUID();
    await db
      .prepare("INSERT INTO account_challenges VALUES(?,'signup',?,?,NULL,NULL,?)")
      .bind(await sha256hex(raw), email, expires, epoch)
      .run();
    expect((await call("email/confirm", { token: raw, password })).status).toBe(403);
  }
});
it("pins redirect destinations, browser state and provider, with no identity granted on an invalid response", async () => {
  expect((await call("oauth/google/start", { intent: "login", next: "https://example.test" })).status).toBe(
    400,
  );
  const start = await call("oauth/google/start", { intent: "login" });
  const url = new URL((await start.json<{ url: string }>()).url),
    cookie = start.headers.get("set-cookie")!.split(";")[0];
  expect(url.searchParams.get("redirect_uri")).toBe(origin + "/api/account/oauth/google/callback");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect((await call("oauth/google/callback?state=other&code=fixture", undefined, { cookie })).status).toBe(
    403,
  );
  const state = url.searchParams.get("state");
  expect(
    (await call("oauth/kakao/callback?state=" + state + "&code=fixture", undefined, { cookie })).status,
  ).toBe(403);
  expect(
    (await call("oauth/google/callback?state=" + state + "&code=fixture", undefined, { cookie })).status,
  ).toBe(403);
  expect(
    await db.prepare("SELECT account_id FROM account_methods WHERE provider='google'").first(),
  ).toBeNull();
});
it("uses host-only secure cookies on HTTPS and refuses unrelated hosts and participant keys", async () => {
  const response = new Response(null);
  setCookie(response, new Request("https://mail.example.test"), "account", "fixture", 300);
  expect(response.headers.get("set-cookie")).toBe(
    "__Host-arsen_session=fixture; Max-Age=300; Path=/; HttpOnly; SameSite=Lax; Secure",
  );
  expect((await call("me", undefined, { "x-mailbox-key": "fixture" })).status).toBe(403);
  expect(
    (await call("me", undefined, {}, { ...local, ACCOUNT_ORIGIN: "https://different.example.test" })).status,
  ).toBe(403);
});

it("fails closed on absent, failed or malformed KDF with no secrets in logs, errors, sessions or account writes", async () => {
  const token = crypto.randomUUID();
  await db
    .prepare("INSERT INTO account_challenges VALUES(?,'signup',?,?,NULL,NULL,0)")
    .bind(await sha256hex(token), email, Math.floor(Date.now() / 1000) + 300)
    .run();
  const counts=async()=>db.batch([db.prepare("SELECT count(*) AS n FROM accounts"),db.prepare("SELECT count(*) AS n FROM account_sessions")]).then(rows=>rows.map(row=>row.results[0]));
  const before=await counts();
  const spies = (["log", "info", "error", "debug", "warn"] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
  try {
    for (const binding of [
      undefined,
      {
        fetch: async () => {
          throw Error(password + token);
        },
      },
      { fetch: async () => new Response(null, { status: 502 }) },
      { fetch: async () => new Response("bad") },
    ]) {
      const service = { ...local, ACCOUNT_KDF: binding as unknown as Fetcher };
      for (const [route, body] of [
        ["email/confirm", { token, password }],
        ["email/login", { email, password, turnstile }],
      ] as const) {
        const r = await call(route, body, {}, service);
        expect(r.status).toBe(503);
        expect(r.headers.get("set-cookie")).toBeNull();
        expect(await r.json()).toEqual({ error: "account_unavailable" });
      }
    }
    expect(await counts()).toEqual(before);
    expect(
      await db
        .prepare("SELECT 1 FROM account_challenges WHERE digest=?")
        .bind(await sha256hex(token))
        .first(),
    ).toBeTruthy();
    expect(spies.every((s) => s.mock.calls.length === 0)).toBe(true);
  } finally {
    spies.forEach((s) => s.mockRestore());
  }
});
it("applies the limit before the expensive private KDF", async () => {
  let calls = 0;
  const limited = {
    ...local,
    ACCOUNT_KDF: {
      fetch: async () => {
        calls++;
        return new Response("A".repeat(43));
      },
    } as unknown as Fetcher,
  };
  for (let i = 0; i < 8; i++)
    expect((await call("email/login", { email, password, turnstile }, {}, limited)).status).toBe(403);
  expect(calls).toBe(8);
  expect((await call("email/login", { email, password, turnstile }, {}, limited)).status).toBe(429);
  expect(calls).toBe(8);
});

it.each(["missing","refused","disconnected"])("retains no challenge or session after %s mail binding",async(mode)=>{
 const mail=mode==="missing"?undefined:{fetch:async()=>{if(mode==="disconnected")throw Error();return new Response(null,{status:503});}} as unknown as Fetcher;
 const unique=mode+"@example.test";
 const previous=await db.prepare("SELECT COUNT(*) AS n FROM account_sessions").first("n");
 const r=await call("email/start",{purpose:"signup",email:unique,turnstile},{},{...local,ACCOUNT_MAIL:mail});
 expect(r.status).toBe(403);
 expect(r.headers.has("set-cookie")).toBe(false);
 expect(await db.prepare("SELECT COUNT(*) AS n FROM account_challenges WHERE email=?").bind(unique).first("n")).toBe(0);
 expect(await db.prepare("SELECT COUNT(*) AS n FROM account_sessions").first("n")).toBe(previous);
});

it("keeps social providers available with password and mail routes disabled", async () => {
  const settings: Env = { ...local, ACCOUNT_EMAIL_MODE: "closed" };
  const response = await call("me", undefined, {}, settings);
  expect(await response.json()).toMatchObject({
    password_login: false, email_actions: false, mail_reauth: false, oauth_providers: ["kakao", "google"],
  });
  for (const path of ["email/login", "email/start", "email/confirm"]) {
    expect((await call(path, {}, {}, settings)).status).toBe(404);
  }
});

it("restricts test-only providers at discovery, start and callback until the grant expires", async () => {
  const proof = "g".repeat(43);
  const hash = await sha256hex(proof);
  const expires = Math.floor(Date.now() / 1000) + 900;
  const settings: Env = { ...local, GOOGLE_LOGIN_ENABLED: "test", KAKAO_LOGIN_ENABLED: "off",
    OAUTH_TEST_GRANT: expires + ":" + hash };
  const discover = async (cfg: Env, headers = {}) =>
    (await (await call("me", undefined, headers, cfg)).json<{ oauth_providers: string[] }>()).oauth_providers;
  expect(await discover(settings)).toEqual([]);
  expect((await call("oauth/google/start", {intent:"login"}, {}, settings)).status).toBe(404);
  expect((await call("oauth/google/callback", undefined, {}, settings)).status).toBe(404);
  expect((await call("oauth-trial", {proof:"x".repeat(43)}, {}, settings)).status).toBe(404);
  expect((await call("oauth-trial", {proof}, {origin:"https://other.example"}, settings)).status).toBe(403);
  const granted = await call("oauth-trial", {proof}, {}, settings);
  expect(granted.status).toBe(200);
  const setCookie = granted.headers.get("set-cookie")!;
  expect(setCookie).toContain("HttpOnly");
  const headers = {cookie:setCookie.split(";")[0]};
  expect(await discover(settings, headers)).toEqual(["google"]);
  expect((await call("oauth/google/start", {intent:"login"}, headers, settings)).status).toBe(200);
  expect((await call("oauth/kakao/start", {intent:"login"}, headers, settings)).status).toBe(404);
  const expired = {...settings, OAUTH_TEST_GRANT:"1000000000:" + hash};
  expect(await discover(expired, headers)).toEqual([]);
  expect((await call("oauth/google/callback", undefined, headers, expired)).status).toBe(404);
  expect(await discover({...settings, OAUTH_TEST_GRANT:undefined}, headers)).toEqual([]);
});
