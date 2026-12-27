import assert from "node:assert/strict";
import { test } from "vitest";
import { josa, suggestName, unclearCall } from "../public/js/new-ui.js";
import { losslessWebp } from "../public/js/webp-lossless.js";
import { QUIET_CONFIRMED } from "../public/js/connect-flow.js";
import { avatarFields } from "../src/avatars.ts";
import connectFlow from "../public/js/connect-flow.js?raw";
import gate from "../public/js/entry-gate.js?raw";
import app from "../public/js/app-room-519.js?raw";
import sheets from "../public/js/sheets.js?raw";

const bot = (participant_id, name, ai_type = "pickle") => ({ participant_id, name, displayName: name, kind: "assistant", ai_type });

test("Korean particles follow the final consonant", () => {
  assert.equal(josa("피클", "이", "가"), "피클이");
  assert.equal(josa("큐", "을", "를"), "큐를");
  assert.equal(josa("피클 2", "이", "가"), "피클 2가");
});
test("a second assistant of the same kind gets the next free number", () => {
  assert.equal(suggestName("피클", [], []), "피클");
  assert.equal(suggestName("피클", [bot("a", "피클")], [bot("a", "피클")]), "피클 2");
  const two = [bot("a", "피클"), bot("b", "피클 2")];
  assert.equal(suggestName("피클", two, two), "피클 3");
  assert.equal(suggestName("피클", [{ ...two[0], revoked: true }], []), "피클");
  assert.equal(suggestName("피클", [bot("a", "글쓰기 도우미")], [bot("a", "글쓰기 도우미")]), "피클 2");
});
test("only an unclear call asks who, and it keeps the exact range to replace", () => {
  const two = [bot("a", "피클 1"), bot("b", "피클 2"), bot("c", "뮤즈", "muse")];
  const text = "@피클에게 물어볼게";
  const call = unclearCall(text, two);
  assert.deepEqual(call.choices.map((p) => p.participant_id), ["a", "b"]);
  assert.equal(text.slice(call.start, call.end), "@피클");
  assert.equal(unclearCall("@피클 1 부탁해", two), null);
  assert.equal(unclearCall("@뮤즈 부탁해", two), null);
  assert.equal(unclearCall("@전체 부탁해", two), null);
  assert.equal(unclearCall("메일은 a@b.com 으로", two), null);
  assert.equal(unclearCall("@피클 부탁해", [bot("a", "피클"), bot("b", "피클 2")]), null);
  assert.equal(unclearCall("@없는이름 부탁해", two).choices.length, 3);
});
test("the Safari encoder makes a still image the server accepts, with nothing but pixels in it", async () => {
  const side = 96, rgba = new Uint8ClampedArray(side * side * 4);
  for (let i = 0; i < side * side; i++) rgba.set([i % 251, (i * 7) % 253, (i >> 5) % 255, 255], i * 4);
  const bytes = losslessWebp(rgba, side, side, 8192);
  assert.ok(bytes.length <= 8192);
  const names = String.fromCharCode(...bytes);
  assert.ok(!/EXIF|XMP |ICCP|ANIM/.test(names));
  const stored = avatarFields({ avatar_webp: btoa(names) }, "r");
  assert.ok(stored);
});
test("nothing claims to run without AI until an assistant was checked for real", () => {
  assert.deepEqual(QUIET_CONFIRMED, []);
});
test("invited people never see the room name before they enter, and keys are not written anywhere", () => {
  assert.doesNotMatch(gate, /room_name/);
  assert.doesNotMatch(connectFlow, /localStorage|sessionStorage|console\./);
  assert.match(connectFlow, /onDispose: \(\) => \{ disposed = true; stop\(\); issued = null; trail = \[\]; \}/);
});
test("features of the old screen are still reachable", () => {
  for (const word of ["채팅 설정", "홈 화면 추가", "광장", "비서 자동 답변", "대화 비우기", "사람 초대하기", "비서 부르기", "차례대로 부르기", "서식", "상태 정리", "공간 열쇠로 열기"])
    assert.ok(app.includes(word), word);
  assert.ok(sheets.includes("개발자용 연결 설정"));
});
