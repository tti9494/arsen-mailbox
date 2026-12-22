import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { sha256hex } from "../src/app";
import { loginActivity, signupActivity } from "../src/account-activity";

// 716 (owner-approved): a first Google/Kakao sign-in joins the one existing account with the same
// provider-verified e-mail. Unverified e-mail never joins, split accounts are never merged, and an account
// never gets a second method of the same provider. Harness follows account-provider.test.ts.
const origin = "http://127.0.0.1:18157";
const local = {
  ...env, ACCOUNT_ORIGIN: origin, KEY_EPOCH: "0", SOURCE_HASH_KEY: "local",
  GOOGLE_LOGIN_ENABLED: "on", KAKAO_LOGIN_ENABLED: "on", GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "fixture",
  KAKAO_REST_API_KEY: "client", KAKAO_CLIENT_SECRET: "fixture",
};
const db = env.DB;
const pair = (await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
  true, ["sign", "verify"])) as CryptoKeyPair;
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "fixture", alg: "RS256" };
const b64 = (d: Uint8Array) => btoa(String.fromCharCode(...d)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
const enc = (v: unknown) => b64(new TextEncoder().encode(JSON.stringify(v)));

type Login = { sub: string; email: string; verified?: boolean; valid?: boolean };
async function login(provider: "google" | "kakao", who: Login) {
  const prefix = origin + "/api/account/oauth/" + provider + "/";
  const start = await worker.fetch(new Request(prefix + "start", {
    method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ intent: "login" }),
  }), local);
  expect(start.status).toBe(200);
  const authorize = new URL((await start.json<{ url: string }>()).url);
  const now = Math.floor(Date.now() / 1000);
  const unsigned = enc({ alg: "RS256", kid: "fixture" }) + "." + enc({
    iss: provider === "google" ? "https://accounts.google.com" : "https://kauth.kakao.com",
    sub: who.sub, aud: "client", iat: now - 60, exp: now + 60, nonce: authorize.searchParams.get("nonce"),
    email: who.email, email_verified: who.verified !== false,
  });
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(unsigned)));
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const dest = String(input instanceof Request ? input.url : input);
    if (dest.includes("/certs") || dest.endsWith("jwks.json")) return Response.json({ keys: [jwk] });
    if (dest.endsWith("/v2/user/me")) return Response.json({ id: Number(who.sub), kakao_account: {
      email: who.email, is_email_verified: who.verified !== false, is_email_valid: who.valid !== false } });
    if (dest.endsWith("/token")) return Response.json({ access_token: "sample", token_type: "Bearer", id_token: unsigned + "." + b64(sig) });
    throw Error("unexpected endpoint");
  });
  const cb = await worker.fetch(new Request(prefix + "callback?" + new URLSearchParams({
    state: authorize.searchParams.get("state")!, code: "fixture" }), {
    headers: { cookie: start.headers.get("set-cookie")!.split(";")[0] },
  }), local);
  vi.unstubAllGlobals();
  const token = /arsen_session=([^;]+)/.exec(cb.headers.get("set-cookie") ?? "")?.[1];
  const account = token
    ? await db.prepare("SELECT account_id FROM account_sessions WHERE digest=?").bind(await sha256hex(token)).first<string>("account_id")
    : null;
  return { status: cb.status, account };
}
const methods = async (id: string) => (await db.prepare(
  "SELECT provider, subject FROM account_methods WHERE account_id=? ORDER BY provider").bind(id).all()).results;
const accountsWith = async (email: string) =>
  (await db.prepare("SELECT count(*) n FROM accounts WHERE email=?").bind(email).first<number>("n"));

beforeEach(async () => {
  for (const t of ["rate_hits", "account_sessions", "account_methods", "account_activity", "accounts"]) await db.exec("DELETE FROM " + t);
});
afterEach(() => vi.unstubAllGlobals());

describe("same verified e-mail sign-in", () => {
  it("joins Kakao to the Google account with the same verified e-mail, and keeps signing into it", async () => {
    const google = await login("google", { sub: "g-1", email: "Same@Example.test" });
    expect(google.status).toBe(303);
    expect(google.account).toMatch(/^[\w-]{8,}$/);
    const kakao = await login("kakao", { sub: "2001", email: "same@example.test" });
    expect(kakao).toEqual({ status: 303, account: google.account });
    expect(await methods(google.account!)).toEqual([{ provider: "google", subject: "g-1" }, { provider: "kakao", subject: "2001" }]);
    expect(await accountsWith("same@example.test")).toBe(1);
    expect(await login("kakao", { sub: "2001", email: "same@example.test" })).toEqual({ status: 303, account: google.account });
    expect(await login("google", { sub: "g-1", email: "same@example.test" })).toEqual({ status: 303, account: google.account });
    const activity = await db.prepare("SELECT created_at IS NOT NULL c, last_login_at IS NOT NULL l FROM account_activity WHERE account_id=?")
      .bind(google.account).first();
    expect(activity).toEqual({ c: 1, l: 1 });
  });

  it("joins an e-mail/password account (confirmed address) on the first Google sign-in", async () => {
    await db.batch([
      db.prepare("INSERT INTO accounts VALUES('mail-1','owner@example.test')"),
      db.prepare("INSERT INTO account_methods(provider,subject,account_id,password_hash) VALUES('email','owner@example.test','mail-1','x')"),
    ]);
    expect(await login("google", { sub: "g-2", email: "owner@example.test" })).toEqual({ status: 303, account: "mail-1" });
    expect((await methods("mail-1")).map(m => m.provider)).toEqual(["email", "google"]);
  });

  it("never joins or signs in with an unverified or invalid provider e-mail", async () => {
    const victim = await login("google", { sub: "g-3", email: "victim@example.test" });
    expect(victim.account).toBeTruthy();
    expect((await login("kakao", { sub: "2003", email: "victim@example.test", verified: false })).account).toBeNull();
    expect((await login("kakao", { sub: "2004", email: "victim@example.test", valid: false })).account).toBeNull();
    expect((await login("google", { sub: "g-4", email: "victim@example.test", verified: false })).account).toBeNull();
    expect(await methods(victim.account!)).toEqual([{ provider: "google", subject: "g-3" }]);
    expect(await db.prepare("SELECT count(*) n FROM account_methods WHERE subject IN ('2003','2004','g-4')").first("n")).toBe(0);
  });

  it("does not merge accounts that already share an e-mail and creates a separate account as before", async () => {
    await db.batch([
      db.prepare("INSERT INTO accounts VALUES('split-a','split@example.test')"),
      db.prepare("INSERT INTO accounts VALUES('split-b','split@example.test')"),
      db.prepare("INSERT INTO account_methods(provider,subject,account_id) VALUES('google','g-a','split-a')"),
      db.prepare("INSERT INTO account_methods(provider,subject,account_id) VALUES('kakao','3001','split-b')"),
    ]);
    const kakao = await login("kakao", { sub: "3002", email: "split@example.test" });
    expect(kakao.status).toBe(303);
    expect(["split-a", "split-b"]).not.toContain(kakao.account);
    expect(await methods("split-a")).toEqual([{ provider: "google", subject: "g-a" }]);
    expect(await methods("split-b")).toEqual([{ provider: "kakao", subject: "3001" }]);
  });

  it("never gives one account two methods of the same provider", async () => {
    const first = await login("kakao", { sub: "4001", email: "one@example.test" });
    const second = await login("kakao", { sub: "4002", email: "one@example.test" });
    expect(second.status).toBe(303);
    expect(second.account).not.toBe(first.account);
    expect(await methods(first.account!)).toEqual([{ provider: "kakao", subject: "4001" }]);
    // The schema itself refuses a second method of a provider on one account.
    await expect(db.prepare("INSERT INTO account_methods(provider,subject,account_id) VALUES('kakao','4003',?)")
      .bind(first.account).run()).rejects.toThrow();
  });

  it("keeps a different e-mail a different account", async () => {
    const a = await login("google", { sub: "g-5", email: "a@example.test" });
    const b = await login("kakao", { sub: "5001", email: "b@example.test" });
    expect(b.account).not.toBe(a.account);
  });
});

describe("sign-in bookkeeping", () => {
  it("records sign-up and sign-in times without inventing a sign-up date for older accounts", async () => {
    await db.batch([
      db.prepare("INSERT INTO accounts VALUES('old-acct','old@example.test')"),
      db.prepare("INSERT INTO accounts VALUES('new-acct','new@example.test')"),
      db.prepare("INSERT INTO accounts VALUES('mail-acct','mail@example.test')"),
    ]);
    await db.batch([loginActivity(db, "old-acct", false), loginActivity(db, "new-acct", true), signupActivity(db, "mail-acct")]);
    await db.prepare("UPDATE account_activity SET last_login_at=1 WHERE account_id='new-acct'").run();
    await loginActivity(db, "new-acct", false).run();
    await loginActivity(db, "mail-acct", false).run();
    const rows = await db.prepare("SELECT account_id, created_at IS NOT NULL AS created, last_login_at>1 AS recent FROM account_activity ORDER BY account_id").all();
    expect(rows.results).toEqual([
      { account_id: "mail-acct", created: 1, recent: 1 },
      { account_id: "new-acct", created: 1, recent: 1 },
      { account_id: "old-acct", created: 0, recent: 1 },
    ]);
    await db.prepare("DELETE FROM accounts WHERE id='old-acct'").run();
    expect(await db.prepare("SELECT count(*) n FROM account_activity WHERE account_id='old-acct'").first("n")).toBe(0);
  });
});
