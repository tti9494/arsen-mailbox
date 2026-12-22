import source from "../public/space/room-gait-cb69c4b5.js?raw";
import { chatCut } from "../public/space/room-gait-cb69c4b5.js";
import { expect, it } from "vitest";

// 758-d: 공간을 연 채 대화 목록이 64px 이상이면 위쪽을 흐리게만 해서, 그 띠에 걸린 글 줄이 옅게 잘린 채 공간 패널 아래로 비쳤다(3D·2D 같음).
// 걸린 줄은 통째로 가린다. chatCut(목록 위 가장자리, [위,아래] 줄·작은 그림들, [위,아래,칸 안 마지막 것의 위] 칸들) → [가림 끝, 다음 줄의 위] (가장자리 기준 px).

const edge = 600;

it("hides nothing when no line crosses the top edge and fades only up to the first line", () => {
  expect(chatCut(edge, [[560, 580], [606, 624], [628, 646]], [])).toEqual([0, 6]);
  // 보이는 것이 하나도 없으면 다음 줄이 없다(스타일은 기본 흐림 길이를 쓴다).
  expect(chatCut(edge, [], [])).toEqual([0, Infinity]);
});

it("hides a line that crosses the top edge down to its bottom, rounded up to a whole pixel", () => {
  expect(chatCut(edge, [[590.4, 608.4], [612.9, 630.9]], [])).toEqual([9, 12]);
  // 가장자리가 소수 좌표여도 가림 끝은 화면 픽셀 줄에 맞는다.
  const [cut, next] = chatCut(613.40625, [[603.4, 621.5], [625.9, 643.9]], []);
  expect(613.40625 + cut).toBe(622);
  expect(613.40625 + next).toBe(625);
});

it("keeps hiding while another line or small picture crosses the new cut", () => {
  // 이름 줄(걸림) → 그 끝에 걸린 아바타 → 아바타 끝에 걸린 본문 첫 줄 → 둘째 줄부터 보인다.
  const atoms = [[595, 610], [604, 640], [632, 650], [654, 672]];
  expect(chatCut(edge, atoms, [])).toEqual([50, 54]);
});

it("hides the rest of a box when nothing in it stays visible and at most 24px is left", () => {
  // 말풍선(위 570, 아래 618)의 마지막 줄이 걸리면 아랫변 10px 만 남는다 → 말풍선 끝까지 가린다.
  expect(chatCut(edge, [[590, 608], [630, 648]], [[570, 618, 590]])).toEqual([18, 30]);
  // 마지막 줄이 가장자리 바로 위에서 끝나 걸린 줄이 없어도, 남은 아랫변은 가린다.
  expect(chatCut(edge, [[578, 598], [630, 648]], [[560, 610, 578]])).toEqual([10, 30]);
  // 칸에 보일 줄이 남아 있으면 칸은 그대로 둔다.
  expect(chatCut(edge, [[590, 608], [612, 630]], [[570, 640, 612]])).toEqual([8, 12]);
  // 줄이 가려져도 남은 높이가 24px 을 넘으면(큰 그림이 이어지는 말풍선) 칸 끝까지 가리지 않는다.
  expect(chatCut(edge, [[590, 608]], [[570, 800, 590]])).toEqual([8, Infinity]);
});

it("never ends the fade above the cut", () => {
  // 다음 줄이 가림 끝과 1px 안쪽으로 맞닿아 있으면 흐림 없이 바로 보인다.
  const [cut, next] = chatCut(edge, [[590, 608.4], [608.6, 626]], []);
  expect(cut).toBe(9);
  expect(next).toBe(9);
});

it("recomputes on scroll, resize and edits, and clears the values on close", () => {
  expect(source).toMatch(/timeline\.addEventListener\("scroll",trimChat/);
  expect(source).toMatch(/new ResizeObserver\(\(\)=>\{[^\n]*trimChat\(\);\}\)/);
  expect(source).toMatch(/new MutationObserver\(trimChat\)/);
  expect(source).toContain('timeline.style.setProperty("--chat-cut",cut+"px")');
  const close = source.slice(source.lastIndexOf("close() {"));
  for (const part of ["chatEdits.disconnect()", 'timeline.removeEventListener("scroll",trimChat)', "cancelAnimationFrame(trimFrame)", 'timeline.style.removeProperty("--chat-cut")', 'timeline.style.removeProperty("--chat-next")']) expect(close).toContain(part);
  // 스타일시트 주소가 바뀌어야 새 스크립트가 새 규칙(--chat-cut 을 읽는 mask)을 받는다.
  expect(source).toContain("space-535.css?v=2&hierarchy=1&panel=758d&cast=a758");
});
