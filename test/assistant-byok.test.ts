import { afterEach, expect, it, vi } from "vitest";
import { call, createExecutionContext, db, local, response, space, waitOnExecutionContext } from "./assistant-fixture";
import { dispatchByok } from "../src/assistant-byok";

const bindings = { ...local, BYOK_ENABLED: "on" };
const synthetic = "fixture_secret_only_here_001";

async function fixture(provider: "openai" | "gemini" = "openai", daily_cap = 1) {
  const owner = await space();
  const other = await space();
  const room = await response(call("/api/rooms", owner.key, "POST", { name: "연결 검증" }));
  const path = "/api/rooms/" + room.room_id;
  const config = { provider, api_key: synthetic, daily_cap, consent: "room-message-v1" };
  const provision = { kind: "assistant", name: "전용비서", ai_type: provider === "openai" ? "chatgpt" : "gemini", byok: config };
  const guest = await response(call(path + "/participants", owner.key, "POST", { kind: "human", name: "손님" }));
  const add = (request: unknown = provision, status = 200) => response(call(path + "/participants", owner.key, "POST", request, bindings), status);
  const settle = async (text: string, byok_send?: string[], sender = guest.key) => {
    const ctx = createExecutionContext();
    const post = await response(call(path + "/messages", sender, "POST", { text, byok_send }, bindings, ctx));
    await waitOnExecutionContext(ctx);
    return post;
  };
  return { owner, other, room, path, config, provision, guest, add, settle };
}

afterEach(() => vi.unstubAllGlobals());

it("seals provider keys and egresses only one consented, directed human message per allowance", async () => {
  const { owner, other, room, path, config, provision, guest, add, settle } = await fixture();
  const provider = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer " + synthetic);
    expect(init.redirect).toBe("manual");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({ model: "gpt-4.1-mini", store: false, max_completion_tokens: 500 });
    expect(body.messages.at(-1).content).toBe("@전용비서, 이 글만 확인");
    expect(JSON.stringify(body)).not.toContain("별개 맥락");
    return Response.json({ choices: [{ message: { content: "합성 답변" } }] });
  });
  vi.stubGlobal("fetch", provider);
  await response(call(path + "/participants", owner.key, "POST", provision), 503);
  await add({ ...provision, byok: { ...config, consent: false } }, 400);
  const added = await add();
  const pid = added.participant_id;
  const byok = path + "/participants/" + pid + "/byok";
  expect(added).not.toHaveProperty("key");
  expect(JSON.stringify(added)).not.toContain(synthetic);
  expect(await db.prepare("SELECT sealed_api_key FROM participant_ai_keys WHERE participant_id=?").bind(pid).first("sealed_api_key"))
    .toMatch(/^gcm1\./);
  expect(JSON.stringify(await response(call(byok, owner.key, "GET", undefined, bindings)))).not.toContain(synthetic);
  await response(call(byok, guest.key, "GET", undefined, bindings), 403);
  await response(call(byok, other.key, "GET", undefined, bindings), 404);
  await response(call(path + "/participants/" + pid + "/reissue", owner.key, "POST", {}, bindings), 403);
  await settle("별개 맥락");
  await settle("@전용비서, 동의 없음");
  await settle("전용비서, 직접 표식 없음", ["openai"]);
  await settle("@전체 모두", ["openai"]);
  await settle("@전용비서, 다른 제공자만", ["gemini"]);
  expect(provider).not.toHaveBeenCalled();
  const sent = await settle("@전용비서, 이 글만 확인", ["openai"]);
  await dispatchByok(bindings, room.room_id, sent.id, ["openai"]);
  await settle("@전용비서, 오늘 상한", ["openai"], owner.key);
  expect(provider).toHaveBeenCalledTimes(1);
  const chat = await response(call(path + "/messages", owner.key, "GET", undefined, bindings));
  expect(chat.messages).toContainEqual(expect.objectContaining({ text: "합성 답변", reply_to: sent.id, participant_id: pid }));
  expect(await db.prepare("SELECT state FROM participant_ai_attempts WHERE message_id=?").bind(sent.id).first("state")).toBe("sent");
  const newRoom = await response(call("/api/rooms", owner.key, "POST",
    { name: "업무 설정만 복사", clone_assistants: [pid] }, bindings));
  expect(await db.prepare("SELECT count(*) AS n FROM participant_ai_keys WHERE participant_id=?")
    .bind(newRoom.connections[0].participant_id).first("n")).toBe(0);
  await response(call(byok, owner.key, "DELETE", undefined, bindings));
  await settle("@전용비서, 연결 해제 이후", ["openai"], owner.key);
  expect(provider).toHaveBeenCalledTimes(1);
});

it("uses the Gemini header and drops an in-flight response when the seat is turned off", async () => {
  const { owner, guest, path, add, settle } = await fixture("gemini", 3);
  const pid = (await add()).participant_id;
  let received!: () => void;
  const started = new Promise<void>(resolve => { received = resolve; });
  let release!: () => void;
  const gated = new Promise<void>(resolve => { release = resolve; });
  const provider = vi.fn(async (url: string, init: RequestInit) => {
    received();
    await gated;
    expect(url).toBe("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
    expect(new Headers(init.headers).get("x-goog-api-key")).toBe(synthetic);
    expect(JSON.parse(String(init.body)).generationConfig.maxOutputTokens).toBe(500);
    return Response.json({ candidates: [{ content: { parts: [{ text: "남으면 안 되는 답변" }] } }] });
  });
  vi.stubGlobal("fetch", provider);
  const ctx = createExecutionContext();
  const sent = await response(call(path + "/messages", guest.key, "POST",
    { text: "@전용비서, 응답 대기", byok_send: ["gemini"] }, bindings, ctx));
  await Promise.race([started, new Promise((_, reject) => setTimeout(() => reject(new Error("synthetic transport not reached")), 2500))]);
  await response(call(path + "/participants/" + pid, owner.key, "PATCH", { assistant_enabled: false }, bindings));
  release();
  await waitOnExecutionContext(ctx);
  await settle("@전용비서, 꺼진 다음", ["gemini"]);
  expect(provider).toHaveBeenCalledTimes(1);
  expect(await db.prepare("SELECT id FROM messages WHERE participant_id=?").bind(pid).first()).toBeNull();
  expect(await db.prepare("SELECT state FROM participant_ai_attempts WHERE message_id=?").bind(sent.id).first("state")).toBe("failed");
});
