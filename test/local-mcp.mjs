// Real stdio adapter, in-memory D1 and Worker. Siteverify is stubbed by the existing local fixture.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { verifyFinding } from "../scripts/synthetic-patrol.mjs";

const dir = await mkdtemp(join(tmpdir(), "mailbox-mcp-"));
const fixture = join(dir, "fixture.json");
const server = spawn(process.execPath, ["test/local-ui-server.mjs", fixture, "--images"], {
  stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
});
const children = [];
const png = "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAAHElEQVR42mOUbGr6zwAFTAwMDAzP6+oYGRgYGAA+KgQEG4yYOQAAAABJRU5ErkJggg==";

try {
  const ready = createInterface({ input: server.stdout });
  let started = false;
  for await (const line of ready) if (line.includes("isolated D1 ready")) { started = true; break; }
  assert.ok(started, "local worker failed to start");
  const { base, invite } = JSON.parse(await readFile(fixture, "utf8"));
  async function api(path, key, body, status = 200, asAgent = false) {
    const headers = { "content-type": "application/json" };
    if (key?.startsWith("ams_")) headers.authorization = "Bearer " + key;
    else if (key) headers["x-mailbox-key"] = key;
    if (asAgent) headers["x-mailbox-agent"] = "1";
    const res = await fetch(base + path, { headers, method: body === undefined ? "GET" : "POST", body: JSON.stringify(body) });
    assert.equal(res.status, status, path);
    return res.json();
  }
  const owner = await api("/api/spaces", null, { invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX" });
  const room = (await api("/api/rooms", owner.key, { name: "Synthetic A" })).room_id;
  const other = (await api("/api/rooms", owner.key, { name: "Synthetic B" })).room_id;
  const path = "/api/rooms/" + room;
  const member = (name, scope) => api(path + "/participants", owner.key, { kind: "assistant", name, agent_scope: scope });
  const agent = await member("AssistantA", "attach");
  const observer = await member("Reader", "read");
  const writer = await member("Writer", "reply");
  const guest = await api(path + "/participants", owner.key, { kind: "human", name: "Guest" });
  const post = async text => (await api(path + "/messages", owner.key, { text })).id;
  const ask = await post("@AssistantA, answer this");
  const stray = await post("AssistantA is referenced without a call");
  const foreign = (await api("/api/rooms/" + other + "/messages", owner.key, { text: "Other room" })).id;
  const alternate = await post("@Writer, reply");
  const inspect = await fetch(base + path + "/image?reply_to=" + alternate, { method: "POST",
    headers: { "x-mailbox-key": writer.key, "x-mailbox-agent": "1", "content-type": "image/png" }, body: Buffer.from(png, "base64") });
  assert.equal(inspect.status, 403);
  await api(path + "/messages", observer.key, { reply_to: ask, text: "read-only" }, 403, true);
  await api("/api/rooms/" + other + "/messages", agent.key, undefined, 403, true);
  await api(path + "/messages", writer.key, { reply_to: alternate, text: "wrong", name: "Guest" }, 400, true);
  await api(path + "/messages", writer.key, { reply_to: alternate, text: "wrong", relayed_for: guest.participant_id }, 400, true);
  await api(path + "/messages", writer.key, { reply_to: foreign, text: "wrong room" }, 409, true);
  await api(path + "/messages", agent.key, undefined, 403);
  await api("/r/" + room + "/messages", agent.key, undefined, 403);
  await api(path + "/agent", guest.key, undefined, 403, true);
  await api(path + "/agent", owner.key, undefined, 403, true);
  await api(path + "/participants", agent.key, undefined, 403, true);
  await api(path + "/participants", owner.key, { name: "Invalid", kind: "human", agent_scope: "reply" }, 400);

  async function client(extraEnv = {}) {
    const proc = spawn(process.execPath, ["scripts/mailbox-mcp.mjs"], { stdio: ["pipe", "pipe", "inherit"],
      env: { MAILBOX_ORIGIN: base, MAILBOX_ROOM: room, MAILBOX_AGENT_KEY: agent.key, ...extraEnv } });
    children.push(proc);
    const lines = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
    let id = 0;
    async function rpc(method, params) {
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
      const line = await lines.next();
      assert.ok(!line.done);
      const reply = JSON.parse(line.value);
      assert.equal(reply.id, id);
      return reply;
    }
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "demo", version: "1" } });
    assert.equal(init.result.protocolVersion, "2025-06-18");
    proc.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
    return { rpc, call: async (name, args = {}) => (await rpc("tools/call", { name, arguments: args })).result };
  }
  const mcp = await client();
  const data = r => JSON.parse(r.content[0].text);
  assert.deepEqual((await mcp.rpc("tools/list")).result.tools.map(t => t.name), ["list_rooms", "read_messages", "reply",
    "attach_image", "get_image", "start_question", "request_action", "list_actions", "run_action"]);
  assert.equal((await mcp.rpc("tools/call", { name: "inspect_synthetic_demo" })).error.code, -32602);
  assert.deepEqual(data(await mcp.call("list_rooms")).rooms, [{ name: "Synthetic A", id: room }]);
  assert.equal((await mcp.rpc("tools/call", { name: "reply", arguments: { reply_to: ask, text: "no", author: "Guest" } })).error.code, -32602);
  assert.equal(data(await mcp.call("read_messages", { since: 0 })).messages.length, 3);
  assert.equal(data(await mcp.call("read_messages", { since: 0 })).status, 429);
  assert.equal(data(await mcp.call("reply", { reply_to: stray, text: "Unasked" })).status, 409);
  const sent = data(await mcp.call("reply", { reply_to: ask, text: "Recorded answer" }));
  assert.ok(sent.ok);
  assert.equal(data(await mcp.call("reply", { reply_to: ask, text: "Second attempt" })).status, 409);
  const picture = await post("@AssistantA, attach an image");
  assert.equal(data(await mcp.call("attach_image", { reply_to: picture, mime: "image/png", data: Buffer.alloc(60000).toString("base64") })).status, 413);
  const uploaded = data(await mcp.call("attach_image", { reply_to: picture, mime: "image/png", data: png, text: "Synthetic image" }));
  assert.ok(uploaded.ok, JSON.stringify(uploaded));
  const image = (await mcp.call("get_image", { message_id: uploaded.id })).content[0];
  assert.equal(image.mimeType, "image/png");
  assert.equal(image.data, png);
  const messages = (await api(path + "/messages?since=0", owner.key)).messages;
  const answer = messages.find(m => m.id === sent.id);
  assert.deepEqual([answer.participant_id, answer.sender, answer.reply_to, answer.relayed_for],
    [agent.participant_id, "AssistantA", ask, null]);
  assert.equal(messages.find(m => m.id === uploaded.id).reply_to, picture);
  assert.equal((await api(path + "/participants", owner.key)).participants.find(p => p.participant_id === agent.participant_id).status, "connected");
  const rotation = await api(path + "/participants/" + agent.participant_id + "/reissue", owner.key, {});
  assert.equal(rotation.agent_scope, "attach");
  assert.equal(data(await mcp.call("list_rooms")).status, 403);
  await api(path + "/agent", rotation.key, undefined, 200, true);
  await api(path + "/participants/" + agent.participant_id + "/revoke", owner.key, {});
  await api(path + "/agent", rotation.key, undefined, 403, true);
  const demo = await client({ MAILBOX_SYNTHETIC_PATROL: "1", MAILBOX_MODEL: "mock" });
  const report = data(await demo.call("inspect_synthetic_demo"));
  assert.deepEqual(report.summary, { errors: 1, contradictions: 1 });
  assert.ok(!JSON.stringify(report).includes("password"));
  assert.deepEqual(data(await demo.call("inspect_synthetic_demo")).findings, []);
  assert.equal(verifyFinding({ kind: "contradiction", evidence: [1, 2] }, [{ id: 1, check: "x", state: "ok" }]), false);
  console.log("PASS: room/read/reply/image, scopes/roles, explicit mentions, sender audit, revocation/rotation, limits and mock patrol.");
} finally {
  for (const proc of children) proc.stdin.end();
  if (server.exitCode === null && server.signalCode === null) {
    const closed = once(server, "exit");
    server.kill("SIGTERM");
    await closed;
  }
  await rm(dir, { recursive: true, force: true });
}
