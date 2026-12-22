// 827: the addresses the Worker hands out (member links, assistant connection text, invite links) must be https.
// They are built from PUBLIC_BASE_URL, never from the protocol of the request that asked for them, and a plain-http
// request to the public host is turned away before any address is made. These checks pin both properties.
import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import worker, { newKey, sha256hex, type Env } from "../src/app";

const OFFICIAL = "https://mailbox.example.test";
const bindings = { ...env, PUBLIC_BASE_URL: OFFICIAL, KEY_EPOCH: "0", SOURCE_HASH_KEY: "https-links-test-fixture" } as Env;

function call(origin: string, path: string, method = "GET", key?: string, body?: object) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key) headers.authorization = "Bearer " + key;
  return worker.fetch(new Request(origin + path, { method, headers, body: body ? JSON.stringify(body) : undefined }), bindings);
}
async function text(response: Promise<Response>) {
  const res = await response;
  expect(res.status).toBe(200);
  return res.text();
}

it("hands out https addresses even when the request itself arrived over plain http on another host name", async () => {
  // A request that reaches the Worker as http://… under a host name that is not the public one (a proxy, a health
  // check, a mistyped route): nothing below may copy that protocol or host into an address.
  const via = "http://internal-proxy.example";
  const owner = newKey("ams_");
  await env.DB.prepare("INSERT INTO spaces(id,key_hash,key_epoch,participant_limit,created_at,last_seen_at) VALUES(?,?,0,15,unixepoch(),unixepoch())")
    .bind(newKey("fixture_"), await sha256hex(owner)).run();
  const created = await text(call(via, "/api/rooms", "POST", owner, { name: "주소 확인 방" }));
  const room = JSON.parse(created).room_id as string;
  const replies = [
    created,
    await text(call(via, `/api/rooms/${room}/participants`, "POST", owner, { kind: "human", name: "손님" })),
    await text(call(via, `/api/rooms/${room}/participants`, "POST", owner, { kind: "assistant", name: "비서", ai_type: "claude" })),
    await text(call(via, `/api/rooms/${room}/invites`, "POST", owner, { max_uses: 3 })),
  ];
  for (const reply of replies) {
    expect(reply).not.toContain("http://");
    expect(reply).not.toContain("internal-proxy.example");
  }
  const guest = JSON.parse(replies[1]), assistant = JSON.parse(replies[2]), invite = JSON.parse(replies[3]);
  expect(guest.human_link.startsWith(OFFICIAL + "/r/" + room + "/#k=")).toBe(true);
  expect(assistant.assistant_text).toContain(OFFICIAL + "/r/" + room + "/");
  expect(invite.link.startsWith(OFFICIAL + "/r/" + room + "/")).toBe(true);
});

it("turns a plain-http request to the public host away before any address is made", async () => {
  const plain = OFFICIAL.replace("https://", "http://");
  const page = await call(plain, "/app?k=secret");
  expect(page.status).toBe(308);
  expect(page.headers.get("location")).toBe(OFFICIAL + "/app");   // the https address, without the query
  const write = await call(plain, "/api/rooms", "POST", newKey("ams_"), { name: "x" });
  expect(write.status).toBe(403);
  expect(await write.text()).toContain("https_required");
  const secure = await call(OFFICIAL, "/app");
  expect(secure.headers.get("strict-transport-security")).toBe("max-age=15552000");
});
