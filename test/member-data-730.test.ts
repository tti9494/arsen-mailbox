import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/app";
import { cleanNickname, cleanPicture, googleProfile, kakaoProfile, scopeFor } from "../src/account-profile";

// 730: the optional social display profile.
const db = env.DB;

beforeEach(async () => {
  await db.batch(["rate_hits", "account_profiles"].map(t => db.prepare("DELETE FROM " + t)));
});

describe("social display profile", () => {
  it("asks for the profile scopes only for providers named in LOGIN_PROFILE_SCOPES", () => {
    expect(scopeFor({} as typeof env, "google")).toBe("openid email");
    expect(scopeFor({} as typeof env, "kakao")).toBe("openid account_email");
    const both = { ...env, LOGIN_PROFILE_SCOPES: "google, kakao" };
    expect(scopeFor(both, "google")).toBe("openid email profile");
    expect(scopeFor(both, "kakao")).toBe("openid account_email profile_nickname profile_image");
    expect(scopeFor({ ...env, LOGIN_PROFILE_SCOPES: "google" }, "kakao")).toBe("openid account_email");
  });

  it("keeps only a short clean nickname and a picture from the provider image hosts", () => {
    expect(cleanNickname("  아르센‮\u0007 ")).toBe("아르센");
    expect(cleanNickname("가".repeat(50))).toHaveLength(40);
    expect(cleanNickname("   ")).toBeNull();
    expect(cleanPicture("https://k.kakaocdn.net/dn/abc/img_640x640.jpg")).toBe("https://k.kakaocdn.net/dn/abc/img_640x640.jpg");
    expect(cleanPicture("https://lh3.googleusercontent.com/a/xyz=s96-c")).toBe("https://lh3.googleusercontent.com/a/xyz=s96-c");
    for (const bad of ["http://k.kakaocdn.net/a.jpg", "https://evil.test/a.jpg", "https://kakaocdn.net.evil.test/a.jpg",
      "javascript:alert(1)", "https://u:p@k.kakaocdn.net/a.jpg", "https://k.kakaocdn.net:8443/a.jpg"])
      expect(cleanPicture(bad), bad).toBeNull();
    expect(kakaoProfile(undefined)).toBeNull();
    expect(kakaoProfile({ profile: { nickname: "닉", profile_image_url: "https://k.kakaocdn.net/a.jpg", is_default_image: true } }))
      .toEqual({ nickname: "닉", picture: null });
    expect(googleProfile({ email: "x@example.test" })).toBeNull();
  });
});

describe("social sign-in with the profile scope", () => {
  const origin = "http://127.0.0.1:18157";
  const base = {
    ...env, ACCOUNT_ORIGIN: origin, KEY_EPOCH: "0", SOURCE_HASH_KEY: "local",
    GOOGLE_LOGIN_ENABLED: "on", KAKAO_LOGIN_ENABLED: "on",
    GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "fixture", KAKAO_REST_API_KEY: "client", KAKAO_CLIENT_SECRET: "fixture",
  };
  const b64 = (data: Uint8Array) => btoa(String.fromCharCode(...data)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  const enc = (v: unknown) => b64(new TextEncoder().encode(JSON.stringify(v)));
  let pair: CryptoKeyPair;
  beforeEach(async () => {
    pair = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]) }, true, ["sign", "verify"])) as CryptoKeyPair;
    await db.prepare("DELETE FROM account_methods WHERE subject LIKE '730%'").run();
  });
  afterEach(() => vi.unstubAllGlobals());

  async function signIn(provider: "google" | "kakao", bindings: object, subject: string, profile: Record<string, unknown> | null) {
    const prefix = origin + "/api/account/oauth/" + provider + "/";
    const start = await worker.fetch(new Request(prefix + "start", { method: "POST",
      headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ intent: "login" }) }), bindings as typeof env);
    expect(start.status).toBe(200);
    const authorize = new URL((await start.json<{ url: string }>()).url);
    const now = Math.floor(Date.now() / 1000);
    const unsigned = enc({ alg: "RS256", kid: "fixture" }) + "." + enc({
      iss: provider === "google" ? "https://accounts.google.com" : "https://kauth.kakao.com",
      sub: subject, aud: "client", iat: now - 10, exp: now + 60, nonce: authorize.searchParams.get("nonce"),
      email: subject + "@example.test", email_verified: true, ...(provider === "google" && profile ? profile : {}),
    });
    const jwt = unsigned + "." + b64(new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(unsigned))));
    const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "fixture", alg: "RS256" };
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const dest = String(input instanceof Request ? input.url : input);
      if (dest.includes("/certs") || dest.endsWith("jwks.json")) return Response.json({ keys: [jwk] });
      if (dest.endsWith("/v2/user/me")) return Response.json({ id: Number(subject), kakao_account: {
        email: subject + "@example.test", is_email_verified: true, is_email_valid: true, ...(profile ? { profile } : {}) } });
      if (dest.endsWith("/token")) return Response.json({ access_token: "sample", token_type: "Bearer", id_token: jwt });
      throw Error("unexpected endpoint");
    });
    const cb = await worker.fetch(new Request(prefix + "callback?" + new URLSearchParams({ state: authorize.searchParams.get("state")!, code: "fixture" }),
      { headers: { cookie: start.headers.get("set-cookie")!.split(";")[0] } }), bindings as typeof env);
    expect(cb.status).toBe(303);
    vi.unstubAllGlobals();
    const account = await db.prepare("SELECT account_id FROM account_methods WHERE provider=? AND subject=?").bind(provider, subject).first<string>("account_id");
    return { scope: authorize.searchParams.get("scope"), account: account!, cookie: cb.headers.getSetCookie().map(c => c.split(";")[0]).find(c => !c.startsWith("flow=") && !c.endsWith("="))! };
  }
  const stored = (id: string) => db.prepare("SELECT provider,nickname,picture FROM account_profiles WHERE account_id=?").bind(id).first();

  it("stores the agreed nickname and photo, and signs in unchanged when the member declines", async () => {
    const on = { ...base, LOGIN_PROFILE_SCOPES: "google,kakao" };
    const kakao = await signIn("kakao", on, "7301001",
      { nickname: "카카오 닉", profile_image_url: "https://k.kakaocdn.net/dn/a/img.jpg", is_default_image: false });
    expect(kakao.scope).toBe("openid account_email profile_nickname profile_image");
    expect(await stored(kakao.account)).toEqual({ provider: "kakao", nickname: "카카오 닉", picture: "https://k.kakaocdn.net/dn/a/img.jpg" });
    const me = await worker.fetch(new Request(origin + "/api/account/me", { headers: { cookie: kakao.cookie } }), on as typeof env);
    expect((await me.json<{ profile: unknown }>()).profile).toEqual({ nickname: "카카오 닉", picture: "https://k.kakaocdn.net/dn/a/img.jpg" });
    // Withdrawn on Kakao: the next sign-in still works and the row is removed.
    await signIn("kakao", on, "7301001", null);
    expect(await stored(kakao.account)).toBeNull();

    const google = await signIn("google", on, "7302001", { name: "구글 이름", picture: "https://evil.test/p.png" });
    expect(google.scope).toBe("openid email profile");
    expect(await stored(google.account)).toEqual({ provider: "google", nickname: "구글 이름", picture: null });
    const declined = await signIn("google", on, "7302002", null);
    expect(await stored(declined.account)).toBeNull();
  });

  it("requests and stores nothing extra while the setting is off, even if the provider sends a profile", async () => {
    const kakao = await signIn("kakao", base, "7303001", { nickname: "보내도 저장 안 함" });
    expect(kakao.scope).toBe("openid account_email");
    expect(await stored(kakao.account)).toBeNull();
    const me = await worker.fetch(new Request(origin + "/api/account/me", { headers: { cookie: kakao.cookie } }), base as typeof env);
    expect((await me.json<{ profile: unknown }>()).profile).toBeNull();
  });
});

describe("account page", () => {
  it("lets the page load provider photos only while a profile scope is on", async () => {
    const page = (bindings: object) => worker.fetch(new Request("http://127.0.0.1:18157/account"), bindings as typeof env);
    const off = (await page({ ...env, ACCOUNT_ORIGIN: "http://127.0.0.1:18157" })).headers.get("content-security-policy")!;
    expect(off).toContain("img-src 'self' blob:;");
    const on = (await page({ ...env, ACCOUNT_ORIGIN: "http://127.0.0.1:18157", LOGIN_PROFILE_SCOPES: "kakao" })).headers.get("content-security-policy")!;
    expect(on).toContain("img-src 'self' blob: https://*.kakaocdn.net https://*.googleusercontent.com;");
    expect(on).toContain("script-src 'self'");
  });
});
