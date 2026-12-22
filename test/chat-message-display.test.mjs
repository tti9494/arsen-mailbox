import { expect, it } from "vitest";
import { messagePreview, questionBadge } from "../public/js/chat-message-display.js";

it("folds long Unicode or multiline bodies without splitting an emoji surrogate pair", () => {
  expect(messagePreview("")).toBeNull();
  expect(messagePreview("👋".repeat(600))).toBeNull();
  expect(messagePreview("👋".repeat(601))).toBe("👋".repeat(600) + "…");
  expect(messagePreview("A\n".repeat(12) + "tail")).not.toContain("tail");
});

it("reports measured response times, ordered waits, and only supported scheduling estimates", () => {
  const target = { asked_at: 100, answered_at: null };
  expect(questionBadge({ ...target, answered_at: 401 }).text).toBe("답변 완료 · 5분");
  expect(questionBadge({ ...target, answered_at: 100 }).text).toBe("답변 완료 · 즉시");
  expect(questionBadge({ ...target, awaiting_previous: 1 })).toMatchObject({ waiting: true, text: "앞 답변 대기" });
  expect(questionBadge(target, { last_read_at: 160, interval_minutes: 5, delivery: "header" }, 220).text)
    .toBe("확인 후 답변 대기 · 다음 확인 약 4분");
  expect(questionBadge(target, { interval_minutes: 5 }, 220).text).toBe("확인 대기");
});
