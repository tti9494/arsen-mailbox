// Run from the repository root: node test/local-assistant-api.mjs [--serve <private fixture file>] [--sdk <path to the openai package>]
// The HTTP server is the real Worker and an isolated D1 under workerd on loopback. Only the provider hosts are
// replaced, by stand-ins that check the credential they are sent. No real provider and no real key is used.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_readConfig, unstable_splitSqlQuery } from "wrangler";

const option = (name) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1]; };
const serve = option("--serve"), sdk = option("--sdk");
const synthetic = { groq: "local-groq-credential-0001", gemini: "local-gemini-credential-0002" };
const token = (bytes) => randomBytes(bytes).toString("base64url");
const sha = (value) => createHash("sha256").update(value).digest("hex");
// The rollout list names one space. The second space stands for a customer: it must stay closed.
const operator = { id: token(9), key: "ams_" + token(24) }, customer = { id: token(9), key: "ams_" + token(24) };

const egress = [];
const mode = { groq: "ok" };
const { vars, assets, compatibility_date } = unstable_readConfig({ config: "src/wrangler.local.jsonc" });
const bundle = await build({ entryPoints: ["src/index.ts"], bundle: true, format: "esm", write: false });
const fixtureKey = randomBytes(32);
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: true, script: bundle.outputFiles[0].text, compatibilityDate: compatibility_date,
  host: "127.0.0.1", port: 0, logRequests: false, unsafeRegisterWorker: false,
  bindings: { ...vars, ASSISTANT_API_SPACES: operator.id,
    BODY_KEYRING: JSON.stringify({ active: sha(fixtureKey), keys: [fixtureKey.toString("base64")] }) },
  d1Databases: ["DB"],
  assets: { directory: resolve("src", assets.directory), binding: assets.binding, run_worker_first: assets.run_worker_first,
    routerConfig: { has_user_worker: true }, assetConfig: { html_handling: assets.html_handling } },
  outboundService: async (request) => {
    const url = new URL(request.url);
    egress.push(url.host);
    const body = await request.json().catch(() => ({}));
    if (url.href === "https://api.groq.com/openai/v1/chat/completions") {
      if (request.headers.get("authorization") !== "Bearer " + synthetic.groq) return new Response("{}", { status: 401 });
      if (mode.groq === "limit") return new Response("{}", { status: 429, headers: { "retry-after": "90" } });
      if (mode.groq === "filter") return Response.json({ choices: [{ message: { content: "" }, finish_reason: "content_filter" }],
        usage: { prompt_tokens: 400, completion_tokens: 200 } });
      const asked = body.messages?.at(-1)?.content ?? "";
      return Response.json({ choices: [{ message: { content: "합성 Groq 답: " + asked }, finish_reason: "stop" }],
        usage: { prompt_tokens: 40, completion_tokens: 12 } });
    }
    if (url.host === "generativelanguage.googleapis.com" && url.pathname.endsWith(":generateContent")) {
      if (request.headers.get("x-goog-api-key") !== synthetic.gemini) return new Response("{}", { status: 403 });
      return Response.json({ candidates: [{ content: { parts: [{ text: "합성 Gemini 답" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 40, candidatesTokenCount: 9 } });
    }
    return new Response(null, { status: 502 });
  },
}));

let published = false;
try {
  const db = await runtime.getD1Database("DB");
  for (const file of (await readdir("migrations")).filter((name) => name.endsWith(".sql")).sort()) {
    const sql = await readFile(resolve("migrations", file), "utf8");
    await db.batch(unstable_splitSqlQuery(sql).map((statement) => db.prepare(statement)));
  }
  for (const space of [operator, customer])
    await db.prepare("INSERT INTO spaces(id,key_hash,key_epoch,created_at,last_seen_at) VALUES(?,?,0,unixepoch(),unixepoch())")
      .bind(space.id, sha(space.key)).run();
  const base = (await runtime.ready).origin;
  const http = async (path, { key, method = "GET", body, headers = {} } = {}) => {
    const response = await fetch(base + path, { method, redirect: "error",
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(key ? { authorization: "Bearer " + key } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, headers: response.headers, data: await response.json().catch(() => null) };
  };
  const ok = async (path, options) => { const result = await http(path, options); assert.equal(result.status, 200, path); return result.data; };

  const room = await ok("/api/rooms", { key: operator.key, method: "POST", body: { name: "API 확인 방" } });
  const ai = "/api/rooms/" + room.room_id + "/ai";
  const report = [];
  const pass = (line) => { report.push(line); console.log("PASS " + line); };

  // Rollout: the customer space sees the feature as off and cannot configure it.
  assert.deepEqual(await ok("/api/me/ai", { key: customer.key }), { enabled: false });
  assert.equal((await http("/api/me/ai/connections", { key: customer.key, method: "POST",
    body: { provider: "groq", tier: "free", api_key: synthetic.groq, consent: "provider-egress-v1" } })).status, 404);
  pass("rollout: a space outside the list reports enabled=false and cannot add a connection (404)");

  const connect = (provider, extra = {}) => http("/api/me/ai/connections", { key: operator.key, method: "POST",
    body: { provider, tier: "free", api_key: synthetic[provider], consent: "provider-egress-v1", ...extra } });
  const groq = await connect("groq");
  assert.equal(groq.status, 200);
  assert.ok(!JSON.stringify(groq.data).includes(synthetic.groq));
  const again = await connect("groq", { api_key: "local-groq-credential-other" });
  assert.equal(again.status, 409);
  assert.equal(again.data.error, "provider_taken");
  pass("second key for the same provider: 409 provider_taken");

  const assistant = await ok(ai + "/assistants", { key: operator.key, method: "POST",
    body: { name: "회의록 비서", slug: "meeting-notes", role_prompt: "회의 글을 읽고 결정과 할 일을 세 줄로 정리합니다." } });
  const issued = await ok(ai + "/keys", { key: operator.key, method: "POST", body: { label: "로컬 확인" } });
  assert.match(issued.key, /^ama_[\w-]{32}$/);
  assert.equal(issued.base_url, base + "/v1");
  const chat = (content, extra = {}, key = issued.key) => http("/v1/chat/completions", { key, method: "POST",
    body: { model: "meeting-notes", messages: [{ role: "user", content }], ...extra } });

  const models = await ok("/v1/models", { key: issued.key });
  assert.deepEqual(models.data.map((m) => m.id), ["meeting-notes"]);
  const first = await chat("오늘 회의 요점");
  assert.equal(first.status, 200);
  assert.equal(first.data.object, "chat.completion");
  assert.equal(first.data.choices[0].message.content, "합성 Groq 답: 오늘 회의 요점");
  assert.equal(first.headers.get("x-mailbox-provider"), "groq");
  assert.deepEqual(first.data.usage, { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 });
  pass("HTTP: GET /v1/models and POST /v1/chat/completions answer in the OpenAI shape through Groq");

  // The same call from the curl binary, with the key in the header only.
  const curl = await promisify(execFile)("curl", ["-sS", "--fail-with-body", base + "/v1/chat/completions",
    "-H", "Authorization: Bearer " + issued.key, "-H", "Content-Type: application/json",
    "-d", JSON.stringify({ model: "meeting-notes", messages: [{ role: "user", content: "curl 확인" }] })]);
  assert.equal(JSON.parse(curl.stdout).choices[0].message.content, "합성 Groq 답: curl 확인");
  pass("curl: chat completion returned through the loopback HTTP server");

  if (sdk) {
    const { default: OpenAI } = await import(pathToFileURL(resolve(sdk, "index.mjs")).href);
    const client = new OpenAI({ apiKey: issued.key, baseURL: issued.base_url, maxRetries: 0 });
    const listed = await client.models.list();
    assert.deepEqual(listed.data.map((m) => m.id), ["meeting-notes"]);
    const answer = await client.chat.completions.create({ model: "meeting-notes", messages: [{ role: "user", content: "SDK 확인" }] });
    assert.equal(answer.choices[0].message.content, "합성 Groq 답: SDK 확인");
    const version = JSON.parse(await readFile(resolve(sdk, "package.json"), "utf8")).version;
    pass("OpenAI SDK " + version + ": models.list and chat.completions.create work with only baseURL and apiKey changed");
  }

  // 429 moves to the next provider, but only into a provider this room has agreed to.
  await connect("gemini").then((r) => assert.equal(r.status, 200));
  mode.groq = "limit";
  egress.length = 0;
  const stopped = await chat("한도 확인");
  assert.equal(stopped.status, 503);
  assert.equal(stopped.data.error.code, "providers_unavailable");
  assert.ok(Number(stopped.headers.get("retry-after")) > 0);
  assert.deepEqual(egress, ["api.groq.com"]);
  await ok(ai, { key: operator.key, method: "PATCH", body: { free_review_consent: true } });
  egress.length = 0;
  const moved = await chat("한도 확인 2");
  assert.equal(moved.status, 200);
  assert.equal(moved.headers.get("x-mailbox-provider"), "gemini");
  assert.equal(moved.data.choices[0].message.content, "합성 Gemini 답");
  assert.deepEqual(egress, ["generativelanguage.googleapis.com"]);
  pass("429 from Groq: stops while the room has not agreed to Gemini's free tier; after consent Gemini answers and Groq rests");
  await db.prepare("UPDATE ai_provider_cooldowns SET until=unixepoch()-1").run();
  egress.length = 0;
  const fallen = await chat("한도 확인 3");
  assert.equal(fallen.status, 200);
  assert.equal(fallen.headers.get("x-mailbox-fallback"), "1");
  assert.deepEqual(egress, ["api.groq.com", "generativelanguage.googleapis.com"]);
  pass("after the rest: Groq is tried first, answers 429, and the same request falls to Gemini (x-mailbox-fallback: 1)");
  mode.groq = "ok";
  await db.prepare("UPDATE ai_provider_cooldowns SET until=unixepoch()-1").run();

  // A refusal the provider billed stays on the day's count, and no other provider is tried.
  const groqTokens = () => db.prepare("SELECT tokens FROM ai_provider_days WHERE space_id=? AND provider='groq'").bind(operator.id).first("tokens");
  const beforeRefusal = await groqTokens();
  mode.groq = "filter";
  egress.length = 0;
  const declined = await chat("거절 확인");
  assert.equal(declined.status, 400);
  assert.equal(declined.data.error.code, "content_policy");
  assert.deepEqual(egress, ["api.groq.com"]);
  assert.equal(await groqTokens() - beforeRefusal, 600);
  pass("billed refusal: 400 content_policy, the provider's 600 tokens stay counted, no fallback");
  mode.groq = "ok";

  // Daily ceiling: a reached connection is not contacted.
  await db.prepare("UPDATE ai_connections SET daily_token_cap=1000 WHERE space_id=?").bind(operator.id).run();
  await db.prepare("UPDATE ai_provider_days SET tokens=990 WHERE space_id=?").bind(operator.id).run();
  egress.length = 0;
  const capped = await chat("상한 확인");
  assert.equal(capped.status, 503);
  assert.ok(Number(capped.headers.get("retry-after")) > 0);
  assert.deepEqual(egress, []);
  const overview = await ok("/api/me/ai", { key: operator.key });
  assert.ok(overview.connections.every((c) => c.alert && c.tokens_today === 990));
  pass("daily token ceiling: 503 with Retry-After, no provider contacted, owner view shows the 80% alert");
  await db.prepare("UPDATE ai_connections SET daily_token_cap=200000 WHERE space_id=?").bind(operator.id).run();

  // Key handling.
  assert.equal((await http("/v1/models?key=" + issued.key)).status, 400);
  assert.equal((await http("/v1/models")).status, 401);
  assert.equal((await http("/v1/models", { key: customer.key })).status, 401);
  assert.equal((await chat("스트리밍", { stream: true })).status, 400);
  await ok(ai + "/keys/" + issued.id, { key: operator.key, method: "DELETE" });
  assert.equal((await chat("폐기 뒤")).status, 401);
  pass("keys: refused in the address (400), missing or foreign (401), revoked (401); stream=true is refused (400)");

  const stored = JSON.stringify(await db.batch(["ai_connections", "api_keys", "room_assistants", "ai_usage", "ai_provider_days", "messages"]
    .map((table) => db.prepare("SELECT * FROM " + table))));
  for (const hidden of [synthetic.groq, synthetic.gemini, issued.key, "회의 글을 읽고", "오늘 회의 요점", "합성 Groq 답"])
    assert.ok(!stored.includes(hidden), "stored rows must not contain: " + hidden.slice(0, 6));
  pass("stored rows hold no provider key, API key, role text, prompt or answer");
  console.log("RESULT " + report.length + " checks passed");

  if (serve) {
    const key = await ok(ai + "/keys", { key: operator.key, method: "POST", body: { label: "화면 확인" } });
    await writeFile(serve, JSON.stringify({ base, operator, customer, room: room.room_id, assistant: assistant.id, api_key: key.key }), { mode: 0o600, flag: "wx" });
    published = true;
    console.log("Local Worker ready for the browser check");
    await Promise.race([once(process, "SIGINT"), once(process, "SIGTERM")]);
  }
} finally {
  await runtime.dispose();
  if (published) await unlink(serve);
}
