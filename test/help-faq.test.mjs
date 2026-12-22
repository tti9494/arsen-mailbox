import assert from "node:assert/strict";
import { test } from "vitest";
import { filterFaq } from "../public/js/help-faq.js";
import entries from "../public/js/help-faq.json";

test("FAQ categories and Korean search find only matching static answers", () => {
  assert.equal(new Set(entries.map(entry => entry.category)).size, 5);
  assert.equal(filterFaq(entries, "", "").length, entries.length);
  assert.equal(filterFaq(entries, "시작", "  복구 코드 ").length, 2);
  assert.match(filterFaq(entries, "방 설정", "３Ｄ 세로")[0].question, /3D/);
  assert.match(filterFaq(entries, "비서 호출", "자동 연결")[0].answer, /자동 왕복 확인/);
  assert.deepEqual(filterFaq(entries, "참가자", "복구코드"), []);
  assert.deepEqual(filterFaq(entries, "", "<script>alert(1)</script>"), []);
});
