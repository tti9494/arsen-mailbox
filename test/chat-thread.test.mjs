import { expect, it } from "vitest";
import { threadIndex } from "../public/js/chat-thread.js";

it("groups loaded nested and accepted replies without resolving unavailable parents", () => {
  const messages = [{ id: 2, reply_to: 1 }, { id: 3 }, { id: 4, reply_to: 3 }, { id: 5, reply_to: 4 }];
  const questions = new Map([[2, new Map([["assistant", { reply_id: 3 }]])]]);
  const { roots, groups } = threadIndex(messages, questions);
  expect([...roots.values()]).toEqual([2, 2, 2, 2]);
  expect(groups.get(2)).toEqual(messages);
  expect(threadIndex(messages.slice(2), questions).groups.get(4)).toEqual(messages.slice(2));
});
