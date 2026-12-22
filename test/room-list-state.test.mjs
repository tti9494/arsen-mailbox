// 20261205: 방 목록 실패(429·5xx·연결)와 정상 빈 목록을 나눠, 실패 때는 '첫 방 만들기'를 띄우지 않는다.
import { expect, it } from "vitest";
import { ApiError } from "../public/js/api.js";
import { ROOM_LIST_FAILURE_TEXT, roomListEmpty, roomListFailure } from "../public/js/room-list-state.js";

const el = (tag, props = {}, ...children) => ({ tag, props, children: children.filter(c => c !== null && c !== undefined) });
const icon = name => ({ tag: "icon", props: { name }, children: [] });
const text = node => typeof node === "string" ? node : [node.props?.text ?? "", ...node.children.map(text)].join("");
const buttons = node => typeof node === "string" ? [] :
  [...(node.tag === "button" ? [text(node)] : []), ...node.children.flatMap(buttons)];
const render = failure => roomListEmpty(el, icon, { failure, onCreate() {}, onRetry() {} });

it("429 day limit: calm notice and retry, no first-room button", () => {
  const failure = roomListFailure(new ApiError("service_day_quota", 429, 3600));
  expect(failure).toBe("limited_day");
  const node = render(failure);
  expect(text(node)).toContain("오전 9시 이후 다시 시도해 주세요");
  expect(buttons(node)).toEqual(["다시 시도"]);
  expect(text(node)).not.toContain("첫 방");
  expect(roomListFailure(new ApiError("space_day_quota", 429))).toBe("limited_day");
});

it("other 429 is a short wait, not the 9 a.m. notice", () => {
  const failure = roomListFailure(new ApiError("rate_limited", 429, 30));
  expect(failure).toBe("limited");
  expect(text(render(failure))).toBe(ROOM_LIST_FAILURE_TEXT.limited + "다시 시도");
});

it("500 and network errors: load failure notice, no first-room button", () => {
  for (const err of [new ApiError("internal", 500), new ApiError("invalid", 502), new ApiError("network", 0), undefined]) {
    const failure = roomListFailure(err);
    expect(failure).toBe("failed");
    const node = render(failure);
    expect(text(node)).toContain("방 목록을 불러오지 못했어요");
    expect(buttons(node)).toEqual(["다시 시도"]);
  }
});

it("200 with an empty list keeps the first-room onboarding", () => {
  const node = render(null);
  expect(text(node)).toContain("아직 만든 방이 없어요");
  expect(buttons(node)).toEqual(["첫 방 만들기"]);
});
