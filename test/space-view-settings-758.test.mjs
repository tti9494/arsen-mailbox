import source from "../public/space/room-gait-cb69c4b5.js?raw";
import { expect, it } from "vitest";

// 758: 공간을 열고 닫을 때마다 '보기 설정'이 쌓여 틀 없이 흩어졌다.
// 공간 칸(entry)은 같은 방에서 다시 쓰이므로 mountSpace 가 붙인 것은 close() 에서 모두 떼야 한다.

it("appends the space parts through one list and removes that whole list on close", () => {
  const list = source.match(/const mounted=\[([^\n]*)\];\n\s*entry\.append\(\.\.\.mounted\);/);
  expect(list).toBeTruthy();
  for (const part of ["bar", "workStages.element", "viewSettings", "themeRow", "stage", "motion", "status"]) expect(list[1]).toContain(part);
  // entry 에 직접 붙이는 곳은 이 한 곳뿐이어야 한다(다른 곳에서 붙이면 목록에서 빠진다).
  expect(source.match(/\bentry\.append\(/g)).toHaveLength(1);
  const close = source.slice(source.lastIndexOf("close() {"));
  expect(close).toMatch(/for\s*\(const part of mounted\)\s*part\.remove\(\)/);
  expect(close).toMatch(/\bviewSettings\.remove\(\)/);
});

it("builds view settings as one panel: title, close button, one caption per control row", () => {
  const block = source.slice(source.indexOf("const viewSettings=el("), source.indexOf("function resetViewSettings"));
  expect(block).toContain("space-view-settings-head");
  expect(block).toContain('"보기 설정"');
  expect(block).toMatch(/viewClose/);
  const rows = [...block.matchAll(/settingRow\("([^"]+)"/g)].map(m => m[1]);
  expect(rows).toEqual(["이름표", "공간 테마", "자리·시점"]);
  expect(source).toContain('settingRow("화면 배치",layouts)');
  // 패널 모양(CSS)은 workerd 풀에서 ?raw 로 읽히지 않으므로 브라우저 반복 시험(보고서 qa/cycle.mjs)이 본다.
});
