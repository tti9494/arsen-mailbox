import { expect, it } from "vitest";
import { findConversation, summaryPrompt, visibleConversation } from "../public/js/chat-room-search.js";

it("searches only readable recent data and matches Unicode text and names", () => {
  const now = 200000;
  const messages = [
    { id: 2, created_at: now, text: "비공개" },
    { id: 3, created_at: now - 86400, text: "만료" },
    { id: 4, created_at: now, text: "ＦＯＯ 헌장", sender: "다현" },
    { id: 5, created_at: now, text: "foo 계획", sender: "해준" },
  ];
  const visible = visibleConversation(messages, { now, retentionDays: 1, floor: 2 });
  expect(visible.map((m) => m.id)).toEqual([4, 5]);
  expect(findConversation(visible, "foo", "다현").map((m) => m.id)).toEqual([4]);
  expect(findConversation(visible, "해준", "").map((m) => m.id)).toEqual([5]);
  expect(visibleConversation(messages, { now, retentionDays: 1, floor: null })).toEqual([]);
});

it("bounds the manual summary transcript and masks suspected secrets", () => {
  const items = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, sender: "작성자", text: "업무 메모" }));
  items.at(-1).text = "ams_" + "a".repeat(32);
  const prompt = summaryPrompt(items);
  expect(prompt).not.toContain("#10 ");
  expect(prompt).toContain("#11 ");
  expect(prompt).toContain("[민감 의심 내용 생략]");
  expect(prompt).not.toContain("ams_");
});
