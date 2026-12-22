import { expect, it, vi } from "vitest";
import mail from "../src/private-invite-mail";

it("sends an account link only through the installed binding to the configured verified test recipient", async () => {
  const env = { VERIFIED_TEST_RECIPIENT: "one@example.test", VERIFIED_SENDER: "sender@example.test",
    EMAIL: { send: vi.fn(async () => {}) } };
  const link = "https://account.arsen-ai.com/account#confirm=" + "a".repeat(64);
  const req = (email: string, value = link) => new Request("https://mail.internal/verification", {
    method: "POST", body: JSON.stringify({email, link:value}),
  });
  expect((await mail.fetch(req(env.VERIFIED_TEST_RECIPIENT), {})).status).toBe(503);
  expect((await mail.fetch(req("two@example.test"), env)).status).toBe(403);
  expect((await mail.fetch(req(env.VERIFIED_TEST_RECIPIENT, "https://example.test"), env)).status).toBe(400);
  expect(env.EMAIL.send).not.toHaveBeenCalled();
  expect((await mail.fetch(req(env.VERIFIED_TEST_RECIPIENT), env)).status).toBe(204);
  expect(env.EMAIL.send).toHaveBeenCalledTimes(1);
  expect((await mail.fetch(new Request("https://public.example.test/verification",{method:"POST"}), env)).status).toBe(404);
  env.EMAIL.send.mockRejectedValueOnce(new Error("fixture"));
  const unavailable = await mail.fetch(req(env.VERIFIED_TEST_RECIPIENT), env);
  expect(unavailable.status).toBe(503);
  expect(await unavailable.text()).toBe("");
});
