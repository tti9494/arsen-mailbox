import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker, { sha256hex, type Env } from "../src/app";
import { DEFAULT_RETURN, safeReturn } from "../src/account-cross-site";
import { accountToken } from "../src/account-session";

const home = "http://127.0.0.1:18257",
  box = "http://mailbox.localhost:18159";
const db = env.DB;
const cfg: Env = { ...env, ACCOUNT_ORIGIN: home, MAILBOX_ORIGIN: box, SSO_LOCAL: "on", KEY_EPOCH: "0", SOURCE_HASH_KEY: "test" };
const call = (url: string, headers: Record<string, string> = {}, method = "GET", body?: string) =>
  worker.fetch(new Request(url, { method, headers, body }), cfg);

describe("safeReturn", () => {
  const allowed: [string, string][] = [
    ["https://arsen-ai.com", "https://arsen-ai.com/"],
    ["https://arsen-ai.com/", "https://arsen-ai.com/"],
    ["https://www.arsen-ai.com/about", "https://www.arsen-ai.com/about"],
    ["https://www.arsen-ai.com/s/abc?x=1#top", "https://www.arsen-ai.com/s/abc?x=1#top"],
    ["https://account.arsen-ai.com/account", "https://account.arsen-ai.com/account"],
    ["https://www.arsen-ai.com/a%20b", "https://www.arsen-ai.com/a%20b"],
  ];
  it.each(allowed)("allows %s", (raw, out) => expect(safeReturn(raw)).toBe(out));

  const refused = [
    null,
    "",
    "/account",
    "//evil.example",
    "https://evil.example/",
    "http://arsen-ai.com/",
    "HTTPS://arsen-ai.com/",
    "https://ARSEN-AI.com/",
    "https://arsen-ai.com.evil.example/",
    "https://arsen-ai.comevil.example/",
    "https://evil.arsen-ai.com/",
    "https://mailbox.arsen-ai.com/app",
    "https://evilarsen-ai.com/",
    "https://arsen-ai.com@evil.example/",
    "https://user:pw@arsen-ai.com/",
    "https://arsen-ai.com//evil.example",
    "https://arsen-ai.com/\\evil.example",
    "https://arsen-ai.com\\@evil.example",
    "https:\\\\evil.example",
    "https:/evil.example",
    "https:evil.example",
    "https://arsen-ai.com:8443/",
    "https://arsen-ai.com./",
    "https://arsen-ai.com/%2F%2Fevil.example",
    "https://arsen-ai.com/%5Cevil.example",
    "https://arsen-ai.com/%40evil.example",
    "https://arsen-ai.com/\t/evil.example",
    "https://arsen-ai.com/\n",
    " https://arsen-ai.com/",
    "javascript:alert(1)",
    "data:text/html,x",
    "https://evil.example/?https://arsen-ai.com/",
    "https://evil.example/#https://arsen-ai.com/",
    "https://xn--arsen-ai-.com/",
    "https://arsen-ai.com/" + "a".repeat(600),
    "https://arsen-ai.com/한글",
    "https://arsen-ai.com/..//evil.example",
    "https://arsen-ai.com/.//x",
    "https://www.arsen-ai.com/a/..//x",
    "https://arsen-ai.com/%2e%2e//x",
  ];
  it.each(refused.map((r) => [r]))("refuses %j", (raw) => expect(safeReturn(raw)).toBe(DEFAULT_RETURN));
  it("has at least 15 bypass cases", () => expect(refused.length).toBeGreaterThanOrEqual(15));
  it("accepts the configured account origin only as an extra exact origin", () => {
    expect(safeReturn(home + "/account", home)).toBe(home + "/account");
    expect(safeReturn(home + "//x", home)).toBe(DEFAULT_RETURN);
    expect(safeReturn("http://127.0.0.1:18258/", home)).toBe(DEFAULT_RETURN);
  });
});

let credential: string;
beforeEach(async () => {
  await db.batch([db.prepare("DELETE FROM accounts WHERE id='alice'"), db.prepare("DELETE FROM rate_hits")]);
  credential = accountToken();
  await db.batch([
    db.prepare("INSERT INTO accounts VALUES('alice','a@example.test')"),
    db
      .prepare("INSERT INTO account_sessions(digest,account_id,expires,epoch) VALUES(?,'alice',unixepoch()+3600,0)")
      .bind(await sha256hex(credential)),
  ]);
});
const jar = () => "arsen_home_session=" + credential;
const liveCount = async () =>
  (await db.prepare("SELECT count(*) AS n FROM account_sessions WHERE account_id='alice'").first<number>("n"))!;

describe("GET /logout", () => {
  const page = async (r: Response) => {
    const html = await r.text();
    return {
      ret: /data-return="([^"]*)"/.exec(html)![1].replace(/&amp;/g, "&"),
      auto: /data-auto="([01])"/.exec(html)![1],
      html,
    };
  };
  it("changes nothing on GET and passes an allowed return through", async () => {
    const r = await call(home + "/logout?return=" + encodeURIComponent("https://www.arsen-ai.com/s/x?a=1&b=2"), {
      cookie: jar(),
      "sec-fetch-site": "same-site",
      "sec-fetch-dest": "document",
    });
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(r.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.getSetCookie()).toEqual([]);
    const p = await page(r);
    expect(p.ret).toBe("https://www.arsen-ai.com/s/x?a=1&b=2");
    expect(p.auto).toBe("1");
    expect(p.html).toContain('src="/js/account-logout.js"');
    expect(await liveCount()).toBe(1);
  });
  it("needs one click when the navigation is cross-site, an image load, or has no fetch metadata", async () => {
    for (const h of <Record<string, string>[]>[
      { "sec-fetch-site": "cross-site", "sec-fetch-dest": "document" },
      { "sec-fetch-site": "same-site", "sec-fetch-dest": "image" },
      { "sec-fetch-site": "same-site", "sec-fetch-dest": "iframe" },
      {},
    ]) expect((await page(await call(home + "/logout", { cookie: jar(), ...h }))).auto).toBe("0");
    expect(await liveCount()).toBe(1);
  });
  it("falls back for refused, missing, repeated or extra parameters and escapes the attribute", async () => {
    for (const q of [
      "",
      "?return=https%3A%2F%2Fevil.example%2F",
      "?return=https://arsen-ai.com/a&return=https://www.arsen-ai.com/",
      "?return=https://arsen-ai.com/&next=https://evil.example/",
    ])
      expect((await page(await call(home + "/logout" + q))).ret).toBe(DEFAULT_RETURN);
    const tag = await (await call(home + '/logout?return=https://arsen-ai.com/"><script>')).text();
    expect(tag).not.toContain('"><script>');
    expect((await page(await call(home + '/logout?return=https://arsen-ai.com/"><script>'))).ret).toBe("https://arsen-ai.com/%22%3E%3Cscript%3E");
    const quoted = await (await call(home + "/logout?return=" + encodeURIComponent("https://arsen-ai.com/?q='x'"))).text();
    expect(quoted).not.toContain("'x'");
  });
  it("is refused for other methods and on the mailbox host", async () => {
    expect((await call(home + "/logout", {}, "POST", "{}")).status).toBe(404);
    expect((await call(box + "/logout")).status).toBe(404);
  });
});

describe("logout POST used by the page", () => {
  it("rejects a cross-site or form POST and accepts the page's same-origin JSON POST", async () => {
    const url = home + "/api/account/logout-device";
    expect((await call(url, { cookie: jar(), origin: "https://evil.example", "content-type": "application/json" }, "POST", "{}")).status).toBe(403);
    expect((await call(url, { cookie: jar(), origin: home, "content-type": "application/x-www-form-urlencoded" }, "POST", "a=1")).status).toBe(403);
    expect((await call(url, { cookie: jar(), "content-type": "application/json" }, "POST", "{}")).status).toBe(403);
    expect(await liveCount()).toBe(1);
    const ok = await call(url, { cookie: jar(), origin: home, "content-type": "application/json" }, "POST", "{}");
    expect(ok.status).toBe(200);
    expect(ok.headers.getSetCookie().some((c) => c.startsWith("arsen_home_session=;") && c.includes("Max-Age=0"))).toBe(true);
    expect(await liveCount()).toBe(0);
    // Already logged out: 401, and the page still returns.
    expect((await call(url, { cookie: jar(), origin: home, "content-type": "application/json" }, "POST", "{}")).status).toBe(401);
  });
  it("ends the mailbox child session of this browser too", async () => {
    const parent = await sha256hex(credential), child = await sha256hex(accountToken());
    await db.batch([
      db.prepare("INSERT INTO account_sessions(digest,account_id,expires,epoch,audience,generation,parent_digest) VALUES(?,'alice',unixepoch()+3600,0,'mailbox',0,?)").bind(child, parent),
    ]);
    expect(await liveCount()).toBe(2);
    const ok = await call(home + "/api/account/logout-device", { cookie: jar(), origin: home, "content-type": "application/json" }, "POST", "{}");
    expect(ok.status).toBe(200);
    expect(await liveCount()).toBe(0);
  });
});

describe("GET /api/session/status", () => {
  const status = (origin: string | null, cookie = jar(), path = "/api/session/status") =>
    call(home + path, { ...(origin ? { origin } : {}), ...(cookie ? { cookie } : {}) });
  it.each(["https://arsen-ai.com", "https://www.arsen-ai.com"])(
    "echoes allowed origin %s with credentials",
    async (origin) => {
      const r = await status(origin);
      expect(r.status).toBe(200);
      expect(r.headers.get("access-control-allow-origin")).toBe(origin);
      expect(r.headers.get("access-control-allow-credentials")).toBe("true");
      expect(r.headers.get("vary")).toBe("Origin");
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(await r.json()).toEqual({ logged_in: true, display_name: null });
    },
  );
  it.each([
    "https://evil.example",
    "https://mailbox.arsen-ai.com",
    "https://account.arsen-ai.com",
    "http://arsen-ai.com",
    "https://arsen-ai.com.evil.example",
    "https://evil.arsen-ai.com",
    "https://ARSEN-AI.com",
    "https://arsen-ai.com/",
    "https://arsen-ai.com:443",
    "null",
  ])("adds no CORS headers for %s", async (origin) => {
    const r = await status(origin);
    expect(r.headers.get("access-control-allow-origin")).toBe(null);
    expect(r.headers.get("access-control-allow-credentials")).toBe(null);
    expect(r.headers.get("vary")).toBe("Origin");
    expect(r.headers.get("cache-control")).toBe("no-store");
  });
  it("reports logged out without a session and exposes no ids, email or token", async () => {
    expect(await (await status("https://arsen-ai.com", "")).json()).toEqual({ logged_in: false });
    const body = await (await status("https://arsen-ai.com")).text();
    expect(body).not.toContain("alice");
    expect(body).not.toContain("example.test");
    expect(body).not.toContain(credential);
  });
  it("returns the profile nickname as display_name", async () => {
    const c = { ...cfg, LOGIN_PROFILE_SCOPES: "google" } as Env;
    await db.prepare("INSERT OR REPLACE INTO account_profiles(account_id,provider,nickname,picture,updated_at) VALUES('alice','google','앨리스',NULL,unixepoch())").run();
    const r = await worker.fetch(new Request(home + "/api/session/status", { headers: { cookie: jar(), origin: "https://arsen-ai.com" } }), c);
    expect(await r.json()).toEqual({ logged_in: true, display_name: "앨리스" });
  });
  it("refuses query strings, other methods and the mailbox host", async () => {
    expect((await status("https://arsen-ai.com", jar(), "/api/session/status?x=1")).status).toBe(404);
    expect((await call(home + "/api/session/status", { origin: "https://arsen-ai.com" }, "POST", "{}")).status).toBe(404);
    expect((await call(box + "/api/session/status", { origin: "https://arsen-ai.com", cookie: jar() })).status).not.toBe(200);
  });
});
