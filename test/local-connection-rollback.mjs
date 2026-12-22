// Run against the exact previous and candidate Wrangler bundles, both with the same migration set.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

const [before, candidate] = await Promise.all(process.argv.slice(2, 4).map(p => readFile(p, "utf8")));
assert.ok(before && candidate && before !== candidate);
const persist = await mkdtemp(join(tmpdir(), "mailbox-connection-rollback-"));
const sha = value => createHash("sha256").update(value).digest("hex");
const seal = randomBytes(32);
const space = "ams_" + randomBytes(24).toString("base64url");
const options = script => convertV4MiniflareOptions({
  modules: true, script, d1Persist: persist, compatibilityDate: "2026-08-01", host: "127.0.0.1", port: 0,
  unsafeRegisterWorker: false, d1Databases: ["DB"], bindings: {
    KEY_EPOCH: "0", SOURCE_HASH_KEY: "rollback-connection-fixture",
    BODY_KEYRING: JSON.stringify({ active: sha(seal), keys: [seal.toString("base64")] }),
  },
});
const runtime = new Miniflare(options(before));
async function api(path, method = "GET", body, key = space) {
  const headers = { "content-type": "application/json", ...(key === space
    ? { authorization: "Bearer " + key }
    : { "x-mailbox-key": key, "x-mailbox-agent": "1" }) };
  const response = await runtime.dispatchFetch((await runtime.ready).origin + path, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert.equal(response.status, 200, method + " " + path.replace(/\/rooms\/[^/]+/, "/rooms/:id"));
  return response.json();
}

try {
  const db = await runtime.getD1Database("DB");
  for (const file of (await readdir("migrations")).filter(f => f.endsWith(".sql")).sort()) {
    const sql = await readFile(join("migrations", file), "utf8");
    await db.batch(unstable_splitSqlQuery(sql).map(statement => db.prepare(statement)));
  }
  await db.prepare("INSERT INTO spaces(id,key_hash,key_epoch,created_at,last_seen_at) VALUES('rollback',?,0,unixepoch(),unixepoch())")
    .bind(sha(space)).run();
  const { room_id: room } = await api("/api/rooms", "POST", { name: "원복 검증 방" });
  const path = "/api/rooms/" + room;
  const prior = await api(path + "/messages", "POST", { text: "직전판에서 쓴 합성 글" });
  await runtime.setOptions(options(candidate));
  assert.equal((await api("/api/me/assistant-connections")).byok_available, false);
  const agent = await api(path + "/participants", "POST",
    { kind: "assistant", name: "검증 비서", agent_scope: "reply", creation_id: crypto.randomUUID() });
  const ask = await api(path + "/messages", "POST", { text: `@{${agent.participant_id}} 연결을 확인합니다.` });
  const messages = await api(path + "/messages?since=0", "GET", undefined, agent.key);
  assert.ok(messages.messages.some(message => message.id === ask.id));
  const answer = await api(path + "/messages", "POST", { text: "왕복 확인 합성 답변", reply_to: ask.id }, agent.key);
  const status = path + "/participants/" + agent.participant_id + "/connection";
  assert.deepEqual(await api(status), { status: "round_trip" });
  await runtime.setOptions(options(before));
  assert.equal((await api(path + "/agent", "GET", undefined, agent.key)).agent.scope, "reply");
  assert.deepEqual((await api(path + "/messages?since=0")).messages.map(message => message.id), [prior.id, ask.id, answer.id]);
  await runtime.setOptions(options(candidate));
  assert.deepEqual(await api(status), { status: "round_trip" });
  console.log("PASS previous → candidate → previous → candidate: same D1, scoped key, original history, new reply, BYOK OFF");
} finally {
  await runtime.dispose();
  await rm(persist, { recursive: true, force: true });
}
