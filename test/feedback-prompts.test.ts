import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/app";

// Synthetic regression for the prompt library entry. It only uses the test D1 created by apply-migrations.
const local = { ...env, KEY_EPOCH: "0", SOURCE_HASH_KEY: "source-hash-test-fixture", TURNSTILE_SECRET: "1x0000000000000000000000000000000AA" };
const token = "XXXX.DUMMY.TOKEN.XXXX";
const author = "ab".repeat(32);
const send = (body: Record<string, unknown>) => worker.fetch(new Request("http://127.0.0.1/api/feedback", {
  method: "POST",
  headers: { "content-type": "application/json", "x-mailbox-feedback-key": author, origin: "http://127.0.0.1" },
  body: JSON.stringify({ submission_id: crypto.randomUUID(), type: "suggestion", content: "고정 ID: morning\n비서: 합성\n결과 요약: 합성", turnstile: token, ...body }),
}), local);

beforeEach(async () => {
  await env.DB.batch(["DELETE FROM feedback", "DELETE FROM rate_hits"].map((sql) => env.DB.prepare(sql)));
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) =>
    Response.json({ success: (init.body as URLSearchParams).get("response") === token })));
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("prompt library feedback entry", () => {
  it("stores the prompts screen for an owned report and still folds unknown names into other", async () => {
    const first = await send({ screen: "prompts" });
    expect(first.status).toBe(202);
    const { id } = await first.json<{ id: number }>();
    expect(await env.DB.prepare("SELECT screen FROM feedback_context WHERE feedback_id=?").bind(id).first("screen")).toBe("prompts");
    const second = await send({ screen: "prompts-unknown" });
    const other = (await second.json<{ id: number }>()).id;
    expect(await env.DB.prepare("SELECT screen FROM feedback_context WHERE feedback_id=?").bind(other).first("screen")).toBe("other");
  });
  it("keeps rejecting fields that the server does not own", async () => {
    for (const extra of [{ prompt_id: "morning" }, { assistant: "x" }, { result_summary: "x" }]) expect((await send(extra)).status).toBe(400);
  });
});
