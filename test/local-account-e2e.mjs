import {spawnSync} from "node:child_process";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
const fixture = process.argv[2],
  { base, invite } = JSON.parse(await readFile(fixture));
assert.equal(base, "http://127.0.0.1:18157");
const human = "XXXX.DUMMY.TOKEN.XXXX",
  password = randomBytes(18).toString("hex");
const email = "demo@example.test";
function device() {
  const jar = new Map();
  async function req(path, body, headers = {}) {
    const res = await fetch(base + path, {
      method: body ? "POST" : "GET",
      redirect: "manual",
      headers: {
        cookie: [...jar].map(([k, v]) => k + "=" + v).join("; "),
        ...(body ? { origin: base, "content-type": "application/json" } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [key, val] = c.split(";")[0].split("=");
      if (val) jar.set(key, val);
      else jar.delete(key);
    }
    return res;
  }
  async function call(path, body, status = 200, headers = {}) {
    const r = await req(path, body, headers);
    assert.equal(r.status, status, path + " -> " + r.status);
    return r.json();
  }
  return { req, call, jar };
}
const a = device(),
  b = device(),
  g = device(),
  k = device(),
  anon = device();
const prefix = "/api/account/",
  auth = (key) => ({ authorization: "Bearer " + key });
const me = async (d) => d.call(prefix + "me");
async function mail(d, purpose, em = email, add = {}) {
  await d.call(prefix + "email/start", { purpose, email: em, turnstile: human, ...add });
  const file = createHash("sha256").update(em).digest("base64url") + ".json";
  const m = JSON.parse(await readFile(fixture + ".inbox/" + file));
  assert.equal(m.purpose, purpose);
  const link = new URL(m.link);
  assert.equal((await fetch(link.origin + link.pathname)).status, 200);
  return new URLSearchParams(link.hash.slice(1)).get("confirm");
}
const confirm = (d, token, add = {}, status) => d.call(prefix + "email/confirm", { token, ...add }, status);
const login = (d, pw = password, em = email, status) =>
  d.call(prefix + "email/login", { email: em, password: pw, turnstile: human }, status);
async function social(d, p, intent = "login", person = "demo", expected = 303) {
  const { url } = await d.call(prefix + "oauth/" + p + "/start", { intent, consent: intent === "link" });
  const authorize = new URL(url);
  assert.equal(authorize.origin, "http://localhost:18158");
  const html = await (await fetch(url)).text();
  const ticket = /name="ticket" value="([^"]+)"/.exec(html)?.[1];
  assert.ok(ticket, "provider form");
  const response = await fetch(authorize.origin + authorize.pathname, {
    method: "POST",
    headers: { origin: authorize.origin },
    body: new URLSearchParams({ ticket, person }),
    redirect: "manual",
  });
  const dest = new URL(response.headers.get("location"));
  const path = dest.pathname + dest.search;
  const r = await d.req(path);
  assert.equal(r.status, expected, p + " callback (" + r.status + ")");
  assert.equal((await d.req(path)).status, 403);
  return me(d);
}
const token = await mail(a, "signup");
assert.equal((await me(a)).account_id, null);
assert.deepEqual(
  (
    await Promise.all([
      a.req(prefix + "email/confirm", { token, password }),
      a.req(prefix + "email/confirm", { token, password }),
    ])
  )
    .map((r) => r.status)
    .sort(),
  [200, 403],
);
await login(a);
await login(b);
const native = (await me(a)).account_id;
assert.ok(native);
// A verified provider e-mail equal to the account e-mail joins it; a different e-mail stays a different account.
// (Unverified provider e-mail never joining: test/account-email-link.test.ts.)
assert.equal((await social(k, "kakao")).account_id, native);
const separate = (await social(g, "google", "login", "third")).account_id;
assert.ok(separate && separate !== native);
console.log("PASS three logins, equal verified email joins, another email stays separate, one-time verification and callbacks");
const newSpace = await a.call("/api/spaces", { invite, turnstile: human });
const oldSpace = await anon.call("/api/spaces", { invite, turnstile: human });
assert.deepEqual(
  (await me(a)).spaces.map((s) => s.id),
  [newSpace.space_id],
);
await a.call(prefix + "spaces/link", {}, 401);
await a.call(prefix + "spaces/link", {}, 200, auth(oldSpace.key));
await g.call(prefix + "spaces/link", {}, 409, auth(oldSpace.key));
await g.call(prefix + "email/start", { purpose: "rotate:" + newSpace.space_id, turnstile: human }, 403);
const { room_id: room } = await a.call("/api/rooms", { name: "검증 방" }, 200, auth(newSpace.key));
const { room_id: other } = await a.call("/api/rooms", { name: "다른 방" }, 200, auth(oldSpace.key));
const assistant = await a.call(
  "/api/rooms/" + room + "/participants",
  { name: "검증 비서", kind: "assistant", ai_type: "chatgpt" },
  200,
  auth(newSpace.key),
);
for (const path of [
  "/api/rooms",
  "/api/rooms/" + room + "/messages",
  "/api/rooms/" + room + "/export",
  "/api/rooms/" + room + "/image/1",
])
  assert.ok([401, 403].includes((await a.req(path)).status), path);
const member = { "x-mailbox-key": assistant.key };
assert.equal((await a.req(prefix + "me", undefined, member)).status, 403);
assert.ok([401, 403].includes((await a.req("/api/rooms/" + other + "/messages", undefined, member)).status));
await a.call(
  "/api/rooms/" + room + "/participants/" + assistant.participant_id + "/revoke",
  {},
  200,
  auth(newSpace.key),
);
assert.ok([401, 403].includes((await a.req("/api/rooms/" + room + "/messages", undefined, member)).status));
await a.call(prefix + "spaces/rotate", { space_id: newSpace.space_id }, 403);
const proof = await mail(a, "rotate:" + newSpace.space_id);
await confirm(a, proof);
const results = await Promise.all([
  a.req(prefix + "spaces/rotate", { space_id: newSpace.space_id }),
  a.req(prefix + "spaces/rotate", { space_id: newSpace.space_id }),
]);
assert.equal(results.filter((r) => r.status === 200).length, 1);
const replacement = await results.find((r) => r.status === 200).json();
assert.ok(replacement.key && replacement.active_participants === 0);
assert.equal((await me(b)).account_id, null);
assert.equal((await a.req("/api/rooms", undefined, auth(newSpace.key))).status, 403);
await a.call("/api/rooms", undefined, 200, auth(replacement.key));
await login(a);
assert.equal((await me(a)).notices[0].space_id, newSpace.space_id);
const noticeName = createHash("sha256").update(email).digest("base64url") + "-notice.json";
assert.equal(JSON.parse(await readFile(fixture + ".inbox/" + noticeName)).kind, "space_key_replaced");
console.log(
  "PASS invite ownership, legacy key proof, room/assistant boundaries, concurrent rotation, revocation and local notice",
);
await a.call(prefix + "oauth/google/start", { intent: "link", consent: true }, 403);
const before = a.jar.get("arsen_session");
await confirm(a, await mail(a, "link:google"));
assert.notEqual(a.jar.get("arsen_session"), before);
await a.call(prefix + "oauth/google/start", { intent: "link", consent: false }, 403);
await social(a, "google", "link", "third", 403);
await social(a, "google", "link", "second");
await a.call(prefix + "logout", {});
assert.equal((await social(a, "google", "login", "second")).account_id, native);
console.log("PASS protected existing provider identity, explicit consent and reauthenticated linking");
const reset = await mail(b, "reset");
const next = randomBytes(18).toString("hex");
await confirm(b, reset, { password: next });
await confirm(b, reset, { password: next }, 403);
assert.equal((await me(a)).account_id, null);
await login(b, next);
assert.equal((await me(b)).account_id, native);
console.log("PASS password reset invalidates sessions, and rejects replay");

const credentials=[password,next,token,reset,proof,before,b.jar.get("arsen_session"),
  newSpace.key,oldSpace.key,replacement.key,assistant.key,...newSpace.recovery_codes,...oldSpace.recovery_codes];
const restore=spawnSync("python3",["test/local-account-restore.py",fixture,"--check-credentials"],{
  input:JSON.stringify(credentials),encoding:"utf8"
});
assert.equal(restore.status,0,"isolated D1 restore and secret-storage verification");
process.stdout.write(restore.stdout);
