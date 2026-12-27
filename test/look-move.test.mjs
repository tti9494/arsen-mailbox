// 새 디자인으로 한 번 옮기기: 옛 값은 남기고, 두 번 옮기지 않고, 직접 고른 것은 덮지 않는다.
import { expect, test } from "vitest";
import { forgetOldSides, moveToNewLook, oldLook, takeLookNotice } from "../public/js/look-move.js";
const P = "arsen.mailbox.v2.chat_prefs", T = "arsen.mailbox.v2.theme", L = "arsen.mailbox.v2.workspace.";
const box = (init = {}) => { const m = new Map(Object.entries(init)); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, String(v)), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; }, json: (k) => JSON.parse(m.get(k)) }; };

test("옛 모양, 강조색, 밝기, 접은 목록을 한 번에 옮기고 다른 설정은 그대로 둔다", () => {
  const s = box({ [P]: JSON.stringify({ skin: "kakao", accent: "plum", fontSize: 19, sendKey: "ctrl_enter" }), [T]: "paper", [L + "a"]: JSON.stringify({ sidebarOpen: false, active: "r" }), [L + "b"]: JSON.stringify({ sidebar: "open" }) });
  moveToNewLook(s);
  expect(s.json(P)).toEqual({ skin: "arsen", accent: "teal", look: "ga", fontSize: 19, sendKey: "ctrl_enter" });
  expect([s.getItem(T), s.json(L + "a").sidebar, s.json(L + "a").active, s.json(L + "b").sidebar]).toEqual(["dark", "open", "r", "open"]);
  expect(oldLook(s)).toEqual({ skin: "kakao", accent: "plum", theme: "paper", sides: { a: "rail" } });
  expect([takeLookNotice(s), takeLookNotice(s)]).toEqual([true, false]);
  expect(oldLook(s).skin).toBe("kakao");
});
test("옮긴 뒤 직접 고른 것은 다시 덮지 않는다", () => {
  const s = box({ [T]: "light" });
  moveToNewLook(s); s.setItem(T, "light"); s.setItem(P, JSON.stringify({ look: "ga", skin: "sky" })); moveToNewLook(s);
  expect([s.getItem(T), s.json(P).skin]).toEqual(["light", "sky"]);
});
test("새 기기와 이미 나·다를 고른 기기는 바꾸지 않고 안내도 없다", () => {
  for (const init of [{}, { [T]: "dark" }, { [P]: JSON.stringify({ look: "da", skin: "arsen" }), [T]: "light" }]) {
    const s = box(init); moveToNewLook(s);
    expect([s.getItem(P), s.getItem(T), oldLook(s), takeLookNotice(s)]).toEqual([init[P] ?? null, init[T] ?? null, null, false]);
  }
});
test("저장이 막히면 옛 값을 잃지 않는다", () => {
  const s = box({ [T]: "light" }); s.setItem = () => { throw Error("가득 참"); };
  expect(() => moveToNewLook(s)).toThrow(); expect(s.getItem(T)).toBe("light");
});
test("이 기기 지우기: 공간 번호가 든 옛 옆 목록만 비우고 다시 옮기지 않는다", () => {
  const s = box({ [T]: "light", [L + "a"]: JSON.stringify({ sidebar: "rail" }) });
  moveToNewLook(s); forgetOldSides(s); s.setItem(T, "light"); moveToNewLook(s);
  expect(oldLook(s)).toEqual({ skin: "arsen", accent: "teal", theme: "light", sides: {} });
  expect(s.getItem(T)).toBe("light");
});
