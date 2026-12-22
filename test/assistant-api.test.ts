import { afterEach, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/app";
import { call, db, local, response, space } from "./assistant-fixture";

// Synthetic provider credentials. They exist only in this file and in the sealed test rows.
const secret = { groq: "fixture-groq-credential-0001", gemini: "fixture-gemini-credential-0002", openai: "fixture-openai-credential-0003" };
type Provider = keyof typeof secret;

function v1(path: string, key: string | null, method = "GET", body?: unknown, bindings: Env = local, headers: Record<string, string> = {}) {
  return worker.fetch(new Request("http://127.0.0.1" + path, {
    method,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(key ? { authorization: "Bearer " + key } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), bindings);
}

async function fixture() {
  const owner = await space();
  const bindings = { ...local, ASSISTANT_API_SPACES: owner.id };
  const room = await response(call("/api/rooms", owner.key, "POST", { name: "API 검증" }, bindings));
  const path = "/api/rooms/" + room.room_id + "/ai";
  const connect = (provider: Provider, extra: Record<string, unknown> = {}, status = 200) => response(call("/api/me/ai/connections", owner.key, "POST", {
    provider, tier: provider === "openai" ? "paid" : "free", api_key: secret[provider], consent: "provider-egress-v1",
    ...(provider === "openai" ? { daily_token_cap: 100_000 } : {}), ...extra,
  }, bindings), status);
  const assistant = await response(call(path + "/assistants", owner.key, "POST",
    { name: "회의록 비서", slug: "meeting-notes", role_prompt: "회의 글을 읽고 결정과 할 일을 세 줄로 정리합니다." }, bindings));
  const issued = await response(call(path + "/keys", owner.key, "POST", { label: "시험 열쇠" }, bindings));
  const ask = (text = "오늘 회의 요점 세 줄로", key: string = issued.key, extra: Record<string, unknown> = {}, env: Env = bindings) =>
    v1("/v1/chat/completions", key, "POST", { model: "meeting-notes", messages: [{ role: "user", content: text }], ...extra }, env);
  const settings = (body: unknown) => response(call(path, owner.key, "PATCH", body, bindings));
  return { owner, bindings, room, path, connect, assistant, issued, ask, settings };
}

type Handler = (init: RequestInit, url: string) => Response | Promise<Response>;
function providers(handlers: Partial<Record<Provider, Handler>>) {
  const calls: Provider[] = [];
  const fake = vi.fn(async (url: string, init: RequestInit) => {
    const name = url.startsWith("https://api.groq.com/") ? "groq" : url.startsWith("https://generativelanguage.googleapis.com/") ? "gemini" :
      url.startsWith("https://api.openai.com/") ? "openai" : null;
    if (!name || !handlers[name]) throw new Error("unexpected egress");
    calls.push(name);
    return handlers[name]!(init, url);
  });
  vi.stubGlobal("fetch", fake);
  return { fake, calls };
}
const chatAnswer = (text: string, prompt_tokens = 20, completion_tokens = 10) =>
  Response.json({ choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens, completion_tokens } });
const geminiAnswer = (text: string) => Response.json({
  candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 10 } });
const today = () => Math.floor(Date.now() / 86_400_000) * 86400;

afterEach(() => vi.unstubAllGlobals());

it("stays closed without the rollout list and for spaces outside it", async () => {
  const { owner, bindings, path, issued, connect, ask } = await fixture();
  const outside = await space();
  await connect("groq");
  const { fake } = providers({ groq: () => chatAnswer("닫힌 상태에서 나오면 안 되는 답") });
  // No list at all: the public route does not exist and the owner screens report the feature as off.
  expect((await v1("/v1/models", issued.key)).status).toBe(404);
  expect((await ask(undefined, issued.key, {}, local)).status).toBe(404);
  expect(await response(call("/api/me/ai", owner.key))).toEqual({ enabled: false });
  expect(await response(call(path, owner.key))).toEqual({ enabled: false });
  await response(call("/api/me/ai/connections", owner.key, "POST",
    { provider: "gemini", tier: "free", api_key: secret.gemini, consent: "provider-egress-v1" }), 404);
  await response(call(path + "/keys", owner.key, "POST", {}), 404);
  // A list naming another space: this space's working key is refused like an unknown key.
  const elsewhere = { ...local, ASSISTANT_API_SPACES: outside.id };
  expect((await ask(undefined, issued.key, {}, elsewhere)).status).toBe(401);
  expect(await response(call("/api/me/ai", owner.key, "GET", undefined, elsewhere))).toEqual({ enabled: false });
  expect(await response(call("/api/me/ai", outside.key, "GET", undefined, bindings))).toEqual({ enabled: false });
  // No value opens every space: a wildcard or a malformed list names no space.
  for (const list of ["*", " ", "all", owner.id.slice(0, 11)]) {
    const wild = { ...local, ASSISTANT_API_SPACES: list };
    expect((await v1("/v1/models", issued.key, "GET", undefined, wild)).status).toBe(404);
    expect(await response(call("/api/me/ai", owner.key, "GET", undefined, wild))).toEqual({ enabled: false });
  }
  // With no space named, /v1 answers 404 without a single database read.
  const untouched = new Proxy({}, { get() { throw new Error("database touched"); } }) as unknown as D1Database;
  expect((await v1("/v1/models", issued.key, "GET", undefined, { ...local, DB: untouched })).status).toBe(404);
  expect((await ask(undefined, issued.key, {}, { ...local, DB: untouched, ASSISTANT_API_SPACES: "*" })).status).toBe(404);
  expect(fake).not.toHaveBeenCalled();
});

it("answers in the OpenAI shape through the owner's sealed key and records counts only", async () => {
  const { owner, bindings, room, path, connect, assistant, issued, ask } = await fixture();
  const other = await space();
  const made = await connect("groq");
  expect(made).toMatchObject({ provider: "groq", tier: "free", key_hint: "0001", daily_token_cap: 200_000 });
  const { fake } = providers({ groq: (init, url) => {
    expect(url).toBe("https://api.groq.com/openai/v1/chat/completions");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer " + secret.groq);
    expect(init.redirect).toBe("manual");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: "openai/gpt-oss-120b", max_completion_tokens: 500 });
    expect(body).not.toHaveProperty("store");
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[0].content).toContain("회의 글을 읽고 결정과 할 일을 세 줄로 정리합니다.");
    expect(body.messages.at(-1)).toEqual({ role: "user", content: "오늘 회의 요점 세 줄로" });
    return chatAnswer("1. 일정 확정\n2. 담당 배정\n3. 금요일 공유", 31, 17);
  } });

  const listed = await v1("/v1/models", issued.key, "GET", undefined, bindings);
  expect(await listed.json()).toEqual({ object: "list", data: [expect.objectContaining({ id: "meeting-notes", object: "model", owned_by: "mailbox" })] });
  expect((await v1("/v1/models/meeting-notes", issued.key, "GET", undefined, bindings)).status).toBe(200);
  expect((await v1("/v1/models/no-such", issued.key, "GET", undefined, bindings)).status).toBe(404);

  const answered = await ask();
  expect(answered.status).toBe(200);
  expect(answered.headers.get("x-mailbox-provider")).toBe("groq");
  expect(answered.headers.get("x-mailbox-model")).toBe("openai/gpt-oss-120b");
  expect(answered.headers.get("x-mailbox-fallback")).toBe("0");
  const completion = await answered.json<Record<string, any>>();
  expect(completion).toMatchObject({ object: "chat.completion", model: "meeting-notes",
    choices: [{ index: 0, message: { role: "assistant", content: "1. 일정 확정\n2. 담당 배정\n3. 금요일 공유" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 31, completion_tokens: 17, total_tokens: 48 } });
  expect(completion.id).toMatch(/^chatcmpl-/);
  expect(fake).toHaveBeenCalledTimes(1);

  // Counts are kept; nothing of the conversation or of either key is.
  expect(await db.prepare("SELECT requests,failures,fallbacks,input_tokens,output_tokens,provider,model FROM ai_usage WHERE room_id=?")
    .bind(room.room_id).first()).toEqual({ requests: 1, failures: 0, fallbacks: 0, input_tokens: 31, output_tokens: 17, provider: "groq", model: "openai/gpt-oss-120b" });
  expect(await db.prepare("SELECT tokens FROM ai_provider_days WHERE space_id=? AND provider='groq'").bind(owner.id).first("tokens")).toBe(48);
  expect(await db.prepare("SELECT count(*) AS n FROM messages WHERE room_id=?").bind(room.room_id).first("n")).toBe(0);
  const stored = JSON.stringify([
    (await db.prepare("SELECT * FROM ai_connections").all()).results, (await db.prepare("SELECT * FROM api_keys").all()).results,
    (await db.prepare("SELECT * FROM room_assistants").all()).results, (await db.prepare("SELECT * FROM ai_usage").all()).results]);
  for (const hidden of [secret.groq, issued.key, "회의 글을 읽고", "오늘 회의 요점", "일정 확정"]) expect(stored).not.toContain(hidden);
  expect(await db.prepare("SELECT sealed_api_key FROM ai_connections WHERE id=?").bind(made.id).first("sealed_api_key")).toMatch(/^gcm1\./);
  expect(await db.prepare("SELECT key_hash FROM api_keys WHERE id=?").bind(issued.id).first("key_hash")).toMatch(/^api:v1:[0-9a-f]{64}$/);

  // The owner sees settings and today's counts, never a stored key.
  const overview = await response(call("/api/me/ai", owner.key, "GET", undefined, bindings));
  expect(overview.connections).toEqual([expect.objectContaining({ provider: "groq", key_hint: "0001", tokens_today: 48, requests_today: 1, alert: false })]);
  const view = await response(call(path, owner.key, "GET", undefined, bindings));
  expect(view).toMatchObject({ enabled: true, base_url: "https://mailbox.example.test/v1",
    settings: { free_review_consent: false, allow_paid: false, control_connection_id: null },
    assistants: [{ id: assistant.id, slug: "meeting-notes", calls_today: 1, daily_cap: 30, role_prompt: "회의 글을 읽고 결정과 할 일을 세 줄로 정리합니다." }],
    keys: [{ id: issued.id, key_hint: issued.key.slice(-4), scopes: "list,chat", requests_today: 4 }] });
  for (const text of [JSON.stringify(overview), JSON.stringify(view), JSON.stringify(made)]) {
    expect(text).not.toContain(secret.groq);
    expect(text).not.toContain(issued.key);
  }
  // Another space can neither see nor change this room's API settings.
  const both = { ...local, ASSISTANT_API_SPACES: owner.id + "," + other.id };
  await response(call(path, other.key, "GET", undefined, both), 404);
  await response(call(path + "/keys", other.key, "POST", {}, both), 404);
  await response(call("/api/me/ai/connections/" + made.id, other.key, "DELETE", undefined, both), 404);
});

it("refuses a second key for one provider by the table constraint itself", async () => {
  const { owner, bindings, connect } = await fixture();
  const first = await connect("groq");
  const again = await connect("groq", { api_key: "fixture-groq-credential-other-account" }, 409);
  expect(again.error).toBe("provider_taken");
  await connect("groq", { tier: "paid", daily_token_cap: 50_000, api_key: "fixture-groq-credential-paid-account" }, 409);
  expect(await db.prepare("SELECT count(*) AS n FROM ai_connections WHERE space_id=?").bind(owner.id).first("n")).toBe(1);
  // The rule is in the schema: a direct insert is rejected too.
  await expect(db.prepare("INSERT INTO ai_connections(id,space_id,provider,tier,model,sealed_api_key,key_hint,revision,daily_token_cap,consented_at,created_at)" +
    " VALUES('direct-insert',?,'groq','free','m','gcm1.x','0000','r',1000,0,0)").bind(owner.id).run()).rejects.toThrow(/UNIQUE constraint failed/);
  // Replacing the key keeps the provider's cooldown and today's spend: a fresh key is no way around a limit.
  await db.prepare("INSERT INTO ai_provider_cooldowns(space_id,provider,until) VALUES(?,'groq',unixepoch()+900)").bind(owner.id).run();
  await db.prepare("INSERT INTO ai_provider_days(space_id,provider,day,tokens,requests) VALUES(?,'groq',?,199990,5)").bind(owner.id, today()).run();
  await response(call("/api/me/ai/connections/" + first.id, owner.key, "DELETE", undefined, bindings));
  await connect("groq", { api_key: "fixture-groq-credential-other-account" });
  const { connections } = await response(call("/api/me/ai", owner.key, "GET", undefined, bindings));
  expect(connections).toEqual([expect.objectContaining({ provider: "groq", tokens_today: 199990, alert: true })]);
  expect(connections[0].cooldown_until).toBeGreaterThan(Date.now() / 1000);
  // Input rules: a paid connection needs a ceiling, OpenAI is paid only, consent is explicit.
  await connect("openai", { daily_token_cap: undefined }, 400);
  await connect("openai", { tier: "free" }, 400);
  await connect("gemini", { consent: true }, 400);
  await connect("gemini", { model: "../other" }, 400);
  await response(call("/api/me/ai/connections", owner.key, "POST",
    { provider: "claude", tier: "paid", api_key: secret.openai, daily_token_cap: 5000, consent: "provider-egress-v1" }, bindings), 400);
});

it("moves to the next provider on 429 only, never past a room without consent, and remembers the cooldown", async () => {
  const { owner, bindings, connect, ask, settings } = await fixture();
  await connect("groq");
  await connect("gemini");
  const { calls } = providers({
    groq: () => new Response("{}", { status: 429, headers: { "retry-after": "120" } }),
    gemini: (init, url) => {
      expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
      expect(new Headers(init.headers).get("x-goog-api-key")).toBe(secret.gemini);
      return geminiAnswer("대신 답합니다");
    },
  });
  // Gemini's free tier may be read by reviewers, so a room that has not agreed stops at Groq's limit.
  const blocked = await ask();
  expect(blocked.status).toBe(503);
  expect((await blocked.json<Record<string, any>>()).error.code).toBe("providers_unavailable");
  expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(calls).toEqual(["groq"]);
  expect(await db.prepare("SELECT until-unixepoch() AS left FROM ai_provider_cooldowns WHERE space_id=? AND provider='groq'")
    .bind(owner.id).first<number>("left")).toBeGreaterThan(100);

  await settings({ free_review_consent: true });
  // While Groq rests it is skipped without another request to it.
  const second = await ask();
  expect(second.status).toBe(200);
  expect(second.headers.get("x-mailbox-provider")).toBe("gemini");
  expect((await second.json<Record<string, any>>()).choices[0].message.content).toBe("대신 답합니다");
  expect(calls).toEqual(["groq", "gemini"]);

  // Once the rest is over Groq is tried first again and the answer comes from the fallback.
  await db.prepare("UPDATE ai_provider_cooldowns SET until=unixepoch()-1 WHERE space_id=?").bind(owner.id).run();
  const third = await ask();
  expect(third.status).toBe(200);
  expect(third.headers.get("x-mailbox-fallback")).toBe("1");
  expect(calls).toEqual(["groq", "gemini", "groq", "gemini"]);
  expect(await db.prepare("SELECT sum(failures) AS failed,sum(requests) AS ok,sum(fallbacks) AS moved FROM ai_usage WHERE space_id=?")
    .bind(owner.id).first()).toEqual({ failed: 2, ok: 2, moved: 1 });
  // A failed attempt returns its reservation.
  expect(await db.prepare("SELECT tokens,failures FROM ai_provider_days WHERE space_id=? AND provider='groq'").bind(owner.id).first())
    .toEqual({ tokens: 0, failures: 2 });
});

it("does not route around a rejected or declined request", async () => {
  const { owner, bindings, connect, ask, settings } = await fixture();
  await connect("groq");
  await connect("gemini");
  await settings({ free_review_consent: true });
  let reply: () => Response = () => Response.json({ error: { code: "invalid_request_error" } }, { status: 400 });
  const { calls } = providers({ groq: () => reply(), gemini: () => geminiAnswer("돌아가면 안 되는 답") });
  const rejected = await ask();
  expect(rejected.status).toBe(400);
  expect((await rejected.json<Record<string, any>>()).error.code).toBe("provider_rejected");
  reply = () => Response.json({ choices: [{ message: { content: "" }, finish_reason: "content_filter" }] });
  const declined = await ask();
  expect(declined.status).toBe(400);
  expect((await declined.json<Record<string, any>>()).error.code).toBe("content_policy");
  // An answer that carries the provider credential or a mailbox key is dropped, not returned and not retried elsewhere.
  reply = () => chatAnswer("키는 " + secret.groq + " 입니다");
  const leaked = await ask();
  expect(leaked.status).toBe(400);
  expect(await leaked.text()).not.toContain(secret.groq);
  expect(calls).toEqual(["groq", "groq", "groq"]);
  // A wrong provider key marks the connection for the owner and the next provider answers.
  reply = () => new Response("{}", { status: 401 });
  const moved = await ask();
  expect(moved.status).toBe(200);
  expect(moved.headers.get("x-mailbox-provider")).toBe("gemini");
  const { connections } = await response(call("/api/me/ai", owner.key, "GET", undefined, bindings));
  const marked = connections.find((c: { provider: string }) => c.provider === "groq");
  expect(marked.needs_check).toBe(true);
  // The refused connection waits for its owner: the next request goes straight to the other provider.
  const before = calls.length;
  expect((await ask()).headers.get("x-mailbox-provider")).toBe("gemini");
  expect(calls.slice(before)).toEqual(["gemini"]);
  // An owner edit puts it back in the order.
  await response(call("/api/me/ai/connections/" + marked.id, owner.key, "PATCH", { model: "openai/gpt-oss-20b" }, bindings));
  reply = () => chatAnswer("다시 정상");
  expect((await ask()).headers.get("x-mailbox-provider")).toBe("groq");
});

it("holds the daily ceilings: connection tokens with an alert, paid keys only when allowed, assistant calls and key rate", async () => {
  const { owner, bindings, path, connect, assistant, issued, ask, settings } = await fixture();
  const groq = await connect("groq", { daily_token_cap: 1000 });
  await connect("openai", { daily_token_cap: 2000 });
  const { calls } = providers({ groq: () => chatAnswer("짧은 답", 500, 320), openai: () => chatAnswer("유료 답", 30, 20) });

  // 820 of 1,000 tokens: the first crossing of 80% is flagged once, and the owner screen shows it.
  const first = await ask(undefined, undefined, { max_tokens: 400 });
  expect(first.status).toBe(200);
  expect(first.headers.get("x-mailbox-usage-alert")).toBe("groq new");
  expect((await response(call("/api/me/ai", owner.key, "GET", undefined, bindings))).connections)
    .toContainEqual(expect.objectContaining({ provider: "groq", tokens_today: 820, daily_token_cap: 1000, alert: true }));
  // The ceiling stops the next call before any provider is contacted. The paid key stays unused: the room has not allowed it.
  const capped = await ask(undefined, undefined, { max_tokens: 400 });
  expect(capped.status).toBe(503);
  expect((await capped.json<Record<string, any>>()).error.code).toBe("providers_unavailable");
  expect(Number(capped.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(calls).toEqual(["groq"]);

  // With paid use allowed the same call falls to the paid connection, inside that connection's own ceiling.
  await settings({ allow_paid: true });
  const paid = await ask(undefined, undefined, { max_tokens: 400 });
  expect(paid.status).toBe(200);
  expect(paid.headers.get("x-mailbox-provider")).toBe("openai");
  expect(calls).toEqual(["groq", "openai"]);
  await db.prepare("UPDATE ai_provider_days SET tokens=1990 WHERE space_id=? AND provider='openai'").bind(owner.id).run();
  expect((await ask(undefined, undefined, { max_tokens: 400 })).status).toBe(503);
  expect(calls).toEqual(["groq", "openai"]);
  // Raising the ceiling is an owner decision and takes effect at once.
  await response(call("/api/me/ai/connections/" + groq.id, owner.key, "PATCH", { daily_token_cap: 50_000 }, bindings));
  expect((await ask(undefined, undefined, { max_tokens: 400 })).status).toBe(200);

  // Assistant: at its daily call limit it answers 429 until the day turns.
  await response(call(path + "/assistants/" + assistant.id, owner.key, "PATCH", { daily_cap: 5 }, bindings));
  const limited = await ask();
  expect(limited.status).toBe(429);
  expect((await limited.json<Record<string, any>>()).error.code).toBe("assistant_daily_cap");
  expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  await response(call(path + "/assistants/" + assistant.id, owner.key, "PATCH", { daily_cap: 500 }, bindings));

  // Key: ten calls a minute. Both the current and the next minute are filled so a turning clock cannot hide the refusal.
  const minute = Math.floor(Date.now() / 60_000) * 60;
  for (const start of [minute, minute + 60])
    await db.prepare("INSERT INTO rate_hits(bucket,subject,window_start,count) VALUES('api_minute',?,?,10)" +
      " ON CONFLICT(bucket,subject,window_start) DO UPDATE SET count=10").bind(issued.id, start).run();
  const before = calls.length;
  const throttled = await ask();
  expect(throttled.status).toBe(429);
  expect((await throttled.json<Record<string, any>>()).error.code).toBe("rate_limit_exceeded");
  expect(Number(throttled.headers.get("retry-after"))).toBeGreaterThan(0);
  expect((await v1("/v1/models", issued.key, "GET", undefined, bindings)).status).toBe(429);
  expect(calls.length).toBe(before);
});

it("keeps one space's keys away from every other space and makes no call without a connection", async () => {
  const mine = await fixture();
  const theirs = await fixture();
  const both = { ...local, ASSISTANT_API_SPACES: mine.owner.id + "," + theirs.owner.id };
  await mine.connect("groq");
  const { fake } = providers({ groq: () => chatAnswer("운영자 키로 나온 답") });
  // The other space has an assistant with the same name and a valid key, but no connection of its own.
  const refused = await theirs.ask(undefined, undefined, {}, both);
  expect(refused.status).toBe(503);
  expect((await refused.json<Record<string, any>>()).error.code).toBe("no_connection");
  expect(fake).not.toHaveBeenCalled();
  // A key is bound to its room: it lists and reaches only that room's assistants.
  const second = await response(call("/api/rooms", mine.owner.key, "POST", { name: "다른 방" }, both));
  await response(call("/api/rooms/" + second.room_id + "/ai/assistants", mine.owner.key, "POST",
    { name: "다른 방 비서", slug: "elsewhere", role_prompt: "다른 방 전용" }, both));
  expect((await v1("/v1/chat/completions", mine.issued.key, "POST",
    { model: "elsewhere", messages: [{ role: "user", content: "다른 방 호출" }] }, both)).status).toBe(404);
  expect((await (await v1("/v1/models", mine.issued.key, "GET", undefined, both)).json<Record<string, any>>()).data.map((m: { id: string }) => m.id))
    .toEqual(["meeting-notes"]);
  expect(fake).not.toHaveBeenCalled();
  // A room that leaves its space takes no key, assistant or setting with it.
  await db.prepare("UPDATE rooms SET owner_id=? WHERE id=?").bind(theirs.owner.id, mine.room.room_id).run();
  expect((await mine.ask(undefined, undefined, {}, both)).status).toBe(401);
  expect(await db.prepare("SELECT (SELECT count(*) FROM api_keys WHERE room_id=?1)+(SELECT count(*) FROM room_assistants WHERE room_id=?1) AS n")
    .bind(mine.room.room_id).first("n")).toBe(0);
  expect(fake).not.toHaveBeenCalled();
});

it("accepts a key only in the Authorization header and stops revoked, scoped, stale and disabled access", async () => {
  const { owner, bindings, room, path, connect, assistant, issued, ask } = await fixture();
  await connect("groq");
  const { fake } = providers({ groq: () => chatAnswer("정상 답") });
  const body = { model: "meeting-notes", messages: [{ role: "user", content: "확인" }] };
  // Not in an address, not in another header, not from another origin, not without a key.
  expect((await v1("/v1/chat/completions?key=" + issued.key, null, "POST", body, bindings)).status).toBe(400);
  expect((await v1("/v1/models?api_key=" + issued.key, issued.key, "GET", undefined, bindings)).status).toBe(400);
  expect((await v1("/v1/models", null, "GET", undefined, bindings, { "x-mailbox-key": issued.key })).status).toBe(400);
  expect((await v1("/v1/models", issued.key, "GET", undefined, bindings, { origin: "https://elsewhere.example" })).status).toBe(403);
  expect((await v1("/v1/models", null, "GET", undefined, bindings)).status).toBe(401);
  expect((await v1("/v1/models", owner.key, "GET", undefined, bindings)).status).toBe(401);
  expect((await v1("/v1/models", "ama_" + "A".repeat(32), "GET", undefined, bindings)).status).toBe(401);
  // The API key opens nothing in the owner or room APIs.
  expect((await v1("/api/me/ai", issued.key, "GET", undefined, bindings)).status).toBe(403);
  expect((await v1("/api/rooms/" + room.room_id + "/messages", issued.key, "GET", undefined, bindings)).status).toBe(403);
  // Unsupported shapes are refused before any provider is contacted.
  expect((await ask("확인", issued.key, { stream: true })).status).toBe(400);
  expect((await ask("확인", issued.key, { tools: [] })).status).toBe(400);
  expect((await ask("비밀번호: hunter2pass 로 로그인해 줘")).status).toBe(422);
  expect((await v1("/v1/chat/completions", issued.key, "POST",
    { model: "meeting-notes", messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "https://example.test/a.png" } }] }] }, bindings)).status).toBe(400);
  expect((await v1("/v1/chat/completions", issued.key, "POST", { model: "meeting-notes", messages: [{ role: "assistant", content: "끝" }] }, bindings)).status).toBe(400);
  expect(fake).not.toHaveBeenCalled();

  // Scopes and assistant binding.
  const listOnly = await response(call(path + "/keys", owner.key, "POST", { scopes: "list" }, bindings));
  expect((await v1("/v1/models", listOnly.key, "GET", undefined, bindings)).status).toBe(200);
  expect((await ask("확인", listOnly.key)).status).toBe(403);
  const second = await response(call(path + "/assistants", owner.key, "POST", { name: "번역 비서", slug: "translator", role_prompt: "한국어로 옮깁니다." }, bindings));
  const bound = await response(call(path + "/keys", owner.key, "POST", { assistant_id: second.id }, bindings));
  expect((await ask("확인", bound.key)).status).toBe(404);
  expect((await v1("/v1/chat/completions", bound.key, "POST", { ...body, model: "translator" }, bindings)).status).toBe(200);
  expect(fake).toHaveBeenCalledTimes(1);

  // A raised key generation retires every issued key, as it does for participant keys.
  expect((await ask("확인", issued.key, {}, { ...bindings, KEY_EPOCH: "1" })).status).toBe(401);
  // Off, edited and revoked.
  await response(call(path + "/assistants/" + assistant.id, owner.key, "PATCH", { enabled: false }, bindings));
  expect((await ask()).status).toBe(404);
  await response(call(path + "/assistants/" + assistant.id, owner.key, "PATCH", { enabled: true }, bindings));
  expect((await ask()).status).toBe(200);
  await response(call(path + "/keys/" + issued.id, owner.key, "DELETE", undefined, bindings));
  expect((await ask()).status).toBe(401);
  // An expired key is refused.
  await db.prepare("UPDATE api_keys SET expires_at=unixepoch()-1 WHERE id=?").bind(bound.id).run();
  expect((await v1("/v1/chat/completions", bound.key, "POST", { ...body, model: "translator" }, bindings)).status).toBe(401);
  // Replacing the space key retires every API key issued under the old one.
  const rotated = await response(call("/api/me/rotate", owner.key, "POST", {}, bindings));
  expect(await db.prepare("SELECT count(*) AS n FROM api_keys WHERE space_id=?").bind(owner.id).first("n")).toBe(0);
  expect((await v1("/v1/models", listOnly.key, "GET", undefined, bindings)).status).toBe(401);
  owner.key = rotated.key;
  // A room message carrying an API key is refused like any other mailbox key.
  await response(call("/api/rooms/" + room.room_id + "/messages", owner.key, "POST", { text: "열쇠 " + listOnly.key }, bindings), 400);
});

it("drops an answer that arrives after the assistant was switched off and keeps the spend", async () => {
  const { owner, bindings, path, connect, assistant, ask } = await fixture();
  await connect("groq");
  let reached!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { reached = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  providers({ groq: async () => { reached(); await gate; return chatAnswer("남으면 안 되는 답", 40, 20); } });
  const pending = ask();
  await Promise.race([started, new Promise((_, reject) => setTimeout(() => reject(new Error("provider not reached")), 2500))]);
  await response(call(path + "/assistants/" + assistant.id, owner.key, "PATCH", { enabled: false }, bindings));
  release();
  const late = await pending;
  expect(late.status).toBe(404);
  expect(await late.text()).not.toContain("남으면 안 되는 답");
  expect(await db.prepare("SELECT tokens FROM ai_provider_days WHERE space_id=? AND provider='groq'").bind(owner.id).first("tokens")).toBe(60);
});

it("removes keys with their room and provider keys with a closed space", async () => {
  const { owner, bindings, room, path, connect, issued, ask, settings } = await fixture();
  const connection = await connect("groq");
  await settings({ control_connection_id: connection.id });
  providers({ groq: () => chatAnswer("정상 답") });
  expect((await ask()).status).toBe(200);
  // The reserved dispatcher setting accepts only this space's connection and is cleared with it.
  const stranger = await fixture();
  const foreign = await stranger.connect("groq");
  await response(call(path, owner.key, "PATCH", { control_connection_id: foreign.id },
    { ...local, ASSISTANT_API_SPACES: owner.id + "," + stranger.owner.id }), 404);
  await response(call("/api/me/ai/connections/" + connection.id, owner.key, "PATCH", { control_default: true }, bindings));
  const second = await response(call("/api/rooms", owner.key, "POST", { name: "지울 방" }, bindings));
  const extra = await response(call("/api/rooms/" + second.room_id + "/ai/keys", owner.key, "POST", {}, bindings));
  await response(call("/api/rooms/" + second.room_id, owner.key, "DELETE", undefined, bindings));
  expect(await db.prepare("SELECT count(*) AS n FROM api_keys WHERE id=?").bind(extra.id).first("n")).toBe(0);
  expect((await v1("/v1/models", extra.key, "GET", undefined, bindings)).status).toBe(401);

  await response(call("/api/me", owner.key, "DELETE", { confirm: "삭제" }, bindings));
  expect(await db.prepare("SELECT (SELECT count(*) FROM ai_connections WHERE space_id=?1)+(SELECT count(*) FROM api_keys WHERE space_id=?1) AS n")
    .bind(owner.id).first("n")).toBe(0);
  expect((await ask()).status).toBe(401);
  expect(await db.prepare("SELECT count(*) AS n FROM ai_connections WHERE id=?").bind(foreign.id).first("n")).toBe(1);
  expect(await db.prepare("SELECT count(*) AS n FROM api_keys WHERE room_id=?").bind(room.room_id).first("n")).toBe(0);
});

it("keeps the tokens of a billed failure, so a refused or discarded answer cannot empty the daily ceiling", async () => {
  // The review's counter-example: a paid connection with a 1,000-token ceiling and a provider that bills 900 tokens
  // for an answer the caller never receives. Six requests used to cost the provider 5,400 tokens and record 0.
  const spent = (owner: { id: string }) => db.prepare("SELECT tokens,failures FROM ai_provider_days WHERE space_id=? AND provider='openai'")
    .bind(owner.id).first<{ tokens: number; failures: number }>();
  const billed: Record<string, () => Response> = {
    content_filter: () => Response.json({ choices: [{ message: { content: "" }, finish_reason: "content_filter" }], usage: { prompt_tokens: 600, completion_tokens: 300 } }),
    key_shaped_answer: () => chatAnswer("열쇠는 amk_" + "A".repeat(24) + " 입니다", 600, 300),
  };
  for (const [name, reply] of Object.entries(billed)) {
    const { owner, connect, ask, settings } = await fixture();
    await connect("openai", { daily_token_cap: 1000 });
    await settings({ allow_paid: true });
    const { calls } = providers({ openai: reply });
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await ask()).status);
    expect([name, statuses]).toEqual([name, [400, 503, 503, 503, 503, 503]]);
    expect([name, calls.length]).toEqual([name, 1]);
    expect([name, await spent(owner)]).toEqual([name, { tokens: 900, failures: 1 }]);
    vi.unstubAllGlobals();
  }

  // Without a usage report the whole reservation stays: 400s, 5xx and a timeout are all counted.
  for (const [name, reply] of Object.entries({
    bad_request: () => Response.json({ error: { code: "invalid_request_error" } }, { status: 400 }),
    server_error: () => new Response("{}", { status: 503 }),
    empty_answer: () => Response.json({ choices: [{ message: { content: "" }, finish_reason: "stop" }] }),
    timeout: () => { throw new DOMException("The operation timed out.", "TimeoutError"); },
  } as Record<string, () => Response>)) {
    const { owner, connect, ask, settings } = await fixture();
    await connect("openai", { daily_token_cap: 1000 });
    await settings({ allow_paid: true });
    const { calls } = providers({ openai: reply });
    for (let i = 0; i < 4; i++) await ask();
    const day = await spent(owner);
    expect([name, calls.length]).toEqual([name, 1]);
    expect([name, day!.tokens > 500 && day!.tokens <= 1000, day!.failures]).toEqual([name, true, 1]);
    vi.unstubAllGlobals();
  }

  // Only what the provider did not process returns its reservation: 429, a refused key, and a connection that never opened.
  for (const [name, reply] of Object.entries({
    limited: () => new Response("{}", { status: 429 }),
    refused_key: () => new Response("{}", { status: 401 }),
    unreachable: () => { throw new TypeError("connection refused"); },
  } as Record<string, () => Response>)) {
    const { owner, connect, ask, settings } = await fixture();
    await connect("openai", { daily_token_cap: 1000 });
    await settings({ allow_paid: true });
    providers({ openai: reply });
    expect([name, (await ask()).status]).toEqual([name, 503]);
    expect([name, await spent(owner)]).toEqual([name, { tokens: 0, failures: 1 }]);
    vi.unstubAllGlobals();
  }
});
