import { env } from "cloudflare:test";
import { beforeEach, it, expect, vi, afterEach } from "vitest";
import worker, { sha256hex, type Env } from "../src/app";
import { exchange } from "../src/home-sso";
import { accountToken, revokeSessions } from "../src/account-session";
const home = "http://127.0.0.1:18257",
  box = "http://mailbox.localhost:18159";
const db = env.DB;
const cfg: Env = {
  ...env,
  ACCOUNT_ORIGIN: home,
  MAILBOX_ORIGIN: box,
  SSO_LOCAL: "on",
  KEY_EPOCH: "0",
  SOURCE_HASH_KEY: "test",
  SIGNUP_OPEN: "invite",
  TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
  SSO_EXCHANGE: {
    fetch: (url: string, init: RequestInit) =>
      exchange(new Request(url, init), cfg),
  } as unknown as Fetcher,
};
const visit = (url: string, jar = "", method = "GET", body?: object) =>
  worker.fetch(
    new Request(url, {
      method,
      headers: {
        cookie: jar,
        ...(body
          ? { "content-type": "application/json", origin: new URL(url).origin }
          : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    }),
    cfg,
  );
const entry = (r: Response, name: string) =>
  r.headers
    .getSetCookie()
    .find((x) => x.startsWith(name + "="))!
    .split(";")[0];
const location = (r: Response) => {
  expect(r.status).toBe(303);
  return r.headers.get("location")!;
};
let homeCookie: string;
beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM accounts WHERE id='alice'"),
    db.prepare("DELETE FROM rate_hits"),
  ]);
  const credential = accountToken();
  await db.batch([
    db.prepare("INSERT INTO accounts VALUES('alice','a@example.test')"),
    db
      .prepare(
        "INSERT INTO account_sessions(digest,account_id,expires,epoch) VALUES(?,'alice',unixepoch()+3600,0)",
      )
      .bind(await sha256hex(credential)),
  ]);
  homeCookie = "arsen_home_session=" + credential;
  vi.stubGlobal("fetch", async () => Response.json({ success: true }));
});
afterEach(() => vi.unstubAllGlobals());
async function start() {
  const r = await visit(box + "/api/sso/start");
  const authorize = location(r),
    browser = entry(r, "arsen_sso_browser");
  const cb = location(await visit(authorize, homeCookie));
  return { authorize, browser, cb };
}
it("binds both hosts, single-use PKCE and the browser transaction, and revokes all sessions on logout", async () => {
  const { browser, cb } = await start();
  expect((await visit(cb)).status).toBe(403);
  const results = await Promise.all([visit(cb, browser), visit(cb, browser)]);
  expect(results.map((r) => r.status).sort()).toEqual([303, 403]);
  const success = results.find((r) => r.status === 303)!;
  expect(location(success)).toBe(box + "/app");
  const service = entry(success, "arsen_mailbox_session");
  expect(
    success.headers
      .getSetCookie()
      .every((c) => !c.toLowerCase().includes("domain=")),
  ).toBe(true);
  expect((await visit(box + "/api/service/me", service)).status).toBe(200);
  expect(
    (
      await visit(
        box + "/api/service/me",
        homeCookie.replace("home_session", "mailbox_session"),
      )
    ).status,
  ).toBe(401);
  expect(
    (
      await (
        await visit(
          home + "/api/account/me",
          service.replace("mailbox_session", "home_session"),
        )
      ).json<{ account_id: string | null }>()
    ).account_id,
  ).toBe(null);
  for (const path of [
    "/api/rooms",
    "/api/rooms/test/messages",
    "/api/rooms/test/export",
    "/api/rooms/test/image/1",
  ])
    expect([401, 403]).toContain((await visit(box + path, service)).status);
  expect(
    (await visit(home + "/api/account/logout", homeCookie, "POST", {})).status,
  ).toBe(200);
  expect((await visit(box + "/api/service/me", service)).status).toBe(401);
});
it("accepts only registered service, callback, PKCE challenge and generation", async () => {
  const { authorize, browser, cb } = await start();
  expect((await visit(authorize, homeCookie)).status).toBe(403);
  for (const [key, value] of [
    ["redirect_uri", home + "/wrong"],
    ["client_id", "other"],
    ["code_challenge", "other"],
    ["code_challenge_method", "plain"],
  ]) {
    const u = new URL(authorize);
    u.searchParams.set(key, value);
    expect((await visit(u.href, homeCookie)).status).toBe(403);
  }
  expect((await visit(home + "/go/mailbox?return_to=elsewhere")).status).toBe(
    400,
  );
  const q = new URL(cb).searchParams;
  expect(
    (
      await exchange(
        new Request("https://sso.internal/exchange", {
          method: "POST",
          body: JSON.stringify({
            state: q.get("state"),
            code: q.get("code"),
            verifier: accountToken(),
            client: "mailbox",
            callback: box + "/api/sso/callback",
            digest: accountToken(),
            prior: accountToken(),
          }),
        }),
        cfg,
      )
    ).status,
  ).toBe(403);
  await db.batch(revokeSessions(db, "alice"));
  expect((await visit(cb, browser)).status).toBe(403);
});
it("refuses the removed admin destination", async () => {
  expect((await visit(box + "/api/sso/start?destination=admin")).status).toBe(400);
  expect((await visit(home + "/go/mailbox?destination=admin")).status).toBe(400);
});
it("resumes a logged-out browser at its registered destination, bounds time and refuses expired codes", async () => {
  const begun = await visit(
    box + "/api/sso/start?destination=apply&product=gureumsongi-study",
  );
  const auth = location(begun),
    browser = entry(begun, "arsen_sso_browser");
  const pending = await visit(auth);
  expect(location(pending)).toBe(home + "/account");
  const resume = await visit(
    home + "/api/sso/resume",
    entry(pending, "arsen_sso_pending") + "; " + homeCookie,
  );
  const callback = location(resume),
    q = new URL(callback).searchParams;
  expect([...q.keys()].sort()).toEqual(["code", "state"]);
  const row = await db
    .prepare(
      "SELECT digest,expires-unixepoch() AS ttl FROM sso_codes WHERE state=?",
    )
    .bind(q.get("state"))
    .first<{ ttl: number; digest: string }>();
  expect(row!.ttl).toBeGreaterThan(0);
  expect(row!.ttl).toBeLessThanOrEqual(60);
  expect(row!.digest === (await sha256hex(q.get("code")!))).toBe(true);
  await db.prepare("UPDATE sso_codes SET expires=unixepoch()").run();
  expect((await visit(callback, browser)).status).toBe(403);
});
it.each(["expired", "revoked"])(
  "clears a %s mailbox session without consuming the invite; explicit retry creates one space",
  async (cause) => {
    const { browser, cb } = await start();
    const service = entry(await visit(cb, browser), "arsen_mailbox_session");
    if (cause === "expired")
      await db
        .prepare(
          "UPDATE account_sessions SET expires=unixepoch() WHERE audience='mailbox'",
        )
        .run();
    else await db.batch(revokeSessions(db, "alice"));
    const invite = "ami_" + accountToken();
    await db
      .prepare(
        "INSERT INTO invite_codes(code_hash,created_at,max_uses,expires_at) VALUES(?,unixepoch(),1,unixepoch()+60)",
      )
      .bind(await sha256hex(invite))
      .run();
    const input = {
      invite,
      turnstile: "XXXX.DUMMY.TOKEN.XXXX",
      nickname: "초대 재개 " + cause,
    };
    const r = await visit(box + "/api/spaces", service, "POST", input);
    expect(r.status).toBe(401);
    expect(r.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await r.json<{ error: string }>()).error).toBe(
      "expired_account_session",
    );
    expect((await visit(box + "/api/spaces", "", "POST", input)).status).toBe(
      200,
    );
    expect(
      (
        await db
          .prepare("SELECT count(*) AS n FROM spaces WHERE nickname=?")
          .bind(input.nickname)
          .first()
      )?.n,
    ).toBe(1);
  },
);

it.each(["missing","refused","disconnected"])("issues no service cookie or session when private exchange is %s",async(mode)=>{
 const {browser,cb}=await start();
 const binding=mode==="missing"?undefined:{fetch:async()=>{if(mode==="disconnected") throw Error();return new Response(null,{status:503});}} as unknown as Fetcher;
 const r=await worker.fetch(new Request(cb,{headers:{cookie:browser}}),{...cfg,SSO_EXCHANGE:binding});
 expect(r.status).toBeGreaterThanOrEqual(400);
 expect(r.headers.has("set-cookie")).toBe(false);
 expect(await db.prepare("SELECT COUNT(*) AS n FROM account_sessions WHERE audience='mailbox'").first("n")).toBe(0);
});
