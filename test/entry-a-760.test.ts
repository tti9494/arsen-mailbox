// 760: the entry screen now puts the space key first and hides login buttons for a signed-in browser.
// The security structure must stay the same: an account session alone never opens a space,
// /api/service/me reveals only a boolean, and the key-only exit lands on the key input (/app).
import { env } from "cloudflare:test";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import worker, { sha256hex, type Env } from "../src/app";
import { exchange } from "../src/home-sso";
import { accountToken } from "../src/account-session";
const home = "http://127.0.0.1:18257", box = "http://mailbox.localhost:18159";
const db = env.DB;
const cfg: Env = {
  ...env, ACCOUNT_ORIGIN: home, MAILBOX_ORIGIN: box, SSO_LOCAL: "on", KEY_EPOCH: "0",
  SOURCE_HASH_KEY: "test", SIGNUP_OPEN: "invite", TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
  SSO_EXCHANGE: { fetch: (url: string, init: RequestInit) => exchange(new Request(url, init), cfg) } as unknown as Fetcher,
};
const visit = (url: string, jar = "") => worker.fetch(new Request(url, { headers: { cookie: jar } }), cfg);
const cookieOf = (r: Response, name: string) => r.headers.getSetCookie().find((x) => x.startsWith(name + "="))!.split(";")[0];
let homeCookie: string;
beforeEach(async () => {
  await db.batch([db.prepare("DELETE FROM accounts WHERE id='entry760'"), db.prepare("DELETE FROM rate_hits")]);
  const credential = accountToken();
  await db.batch([
    db.prepare("INSERT INTO accounts VALUES('entry760','e760@example.test')"),
    db.prepare("INSERT INTO account_sessions(digest,account_id,expires,epoch) VALUES(?,'entry760',unixepoch()+3600,0)").bind(await sha256hex(credential)),
  ]);
  homeCookie = "arsen_home_session=" + credential;
  vi.stubGlobal("fetch", async () => Response.json({ success: true }));
});
afterEach(() => vi.unstubAllGlobals());

async function signedInMailbox() {
  const start = await visit(box + "/api/sso/start?destination=rooms");
  const browser = cookieOf(start, "arsen_sso_browser");
  const authorize = start.headers.get("location")!;
  const callback = (await visit(authorize, homeCookie)).headers.get("location")!;
  const done = await visit(callback, browser);
  expect(done.status).toBe(303);
  expect(done.headers.get("location")).toBe(box + "/my-rooms");
  return cookieOf(done, "arsen_mailbox_session");
}

it("the key-only exit lands on the key input page and clears the pending SSO cookie", async () => {
  const exit = await visit(home + "/api/account/key-only");
  expect(exit.status).toBe(303);
  expect(exit.headers.get("location")).toBe(box + "/app");
  expect(exit.headers.get("set-cookie")).toContain("Max-Age=0");
});

it("a signed-in browser learns only a boolean, and the account session alone opens no space", async () => {
  const service = await signedInMailbox();
  const me = await visit(box + "/api/service/me", service);
  expect(me.status).toBe(200);
  expect(await me.json()).toEqual({ signed_in: true });
  const anonymous = await visit(box + "/api/service/me");
  expect(anonymous.status).toBe(401);
  expect(await anonymous.json()).toEqual({ signed_in: false });
  for (const path of ["/api/me", "/api/rooms", "/api/room-store/rooms", "/api/rooms/test/messages"])
    expect([401, 403]).toContain((await visit(box + path, service)).status);
});

it("a space made while signed in is linked to the account but still opens only with its key, stored as a hash", async () => {
  const service = await signedInMailbox();
  const invite = "ami_" + accountToken();
  await db.prepare("INSERT INTO invite_codes(code_hash,created_at,max_uses,expires_at) VALUES(?,unixepoch(),1,unixepoch()+60)")
    .bind(await sha256hex(invite)).run();
  const made = await worker.fetch(new Request(box + "/api/spaces", {
    method: "POST",
    headers: { cookie: service, "content-type": "application/json", origin: box },
    body: JSON.stringify({ invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX", nickname: "입구 760" }),
  }), cfg);
  expect(made.status).toBe(200);
  const { key, space_id } = await made.json<{ key: string; space_id: string }>();
  expect(key).toMatch(/^ams_/);
  const row = await db.prepare("SELECT * FROM spaces WHERE id=?").bind(space_id).first<Record<string, unknown>>();
  expect(row!.key_hash).toBe(await sha256hex(key));
  expect(Object.values(row!).some((v) => typeof v === "string" && v.includes(key))).toBe(false);
  expect(await db.prepare("SELECT count(*) AS n FROM account_spaces WHERE account_id='entry760' AND space_id=?").bind(space_id).first("n")).toBe(1);
  // account session alone: refused; the key alone: allowed
  expect([401, 403]).toContain((await visit(box + "/api/me", service)).status);
  const withKey = await worker.fetch(new Request(box + "/api/me", { headers: { authorization: "Bearer " + key } }), cfg);
  expect(withKey.status).toBe(200);
});
