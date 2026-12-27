// 새 디자인: 걸린 시간, 같은 얼굴 번호, 읽음 표시의 셈.
import { expect, test, vi } from "vitest";
vi.stubGlobal("document", { hidden: true, documentElement: {}, querySelectorAll: () => [], addEventListener() {} });
const { elapsed, faceNumbers, readMark } = await import("../public/js/look.js");

test("걸린 시간은 초, 분, 시간으로 읽힌다", () => {
  expect([-3, 0, 59, 60, 143, 3600].map(elapsed)).toEqual(["0초", "0초", "59초", "1분 0초", "2분 23초", "1시간 0분"]);
});
test("같은 피클이 둘이면 두 번째에만 번호가 붙고, 사진을 고른 비서는 세지 않는다", () => {
  const bot = (participant_id, more = {}) => ({ participant_id, kind: "assistant", ai_type: "pickle", ...more });
  expect([...faceNumbers([bot("a"), bot("b"), bot("c", { avatar_rev: "x" }), bot("d", { revoked: 1 }), bot("e", { avatar_preset: "muse" })])]).toEqual([["b", 2]]);
});
test("읽음은 글이 있을 때 있던 사람만 세고, 스스로 읽지 않는 자리는 뺀다", () => {
  const message = { participant_id: "me", created_at: 100 };
  const who = (participant_id, last_read_at, more = {}) => ({ participant_id, name: participant_id, created_at: 1, last_read_at, ...more });
  expect(readMark(message, [who("me", 200)])).toBe(null);
  expect(readMark(message, [who("a", 100), who("b", null)]).text).toBe("아직 안 읽음");
  expect(readMark(message, [who("a", 101), who("b", 50)]).text).toBe("1명 읽음");
  expect(readMark(message, [who("a", 101), who("late", null, { created_at: 150 }), who("key", null, { byok: {} })]).text).toBe("모두 읽음");
});
