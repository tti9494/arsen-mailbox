// 20261205: 방 목록을 받지 못한 것(429 한도·5xx·연결 오류)과 받았는데 0개인 것을 나눈다.
// 받지 못했을 때 '첫 방 만들기'를 띄우면 방이 사라진 것처럼 보이므로, 그때는 이유와 다시 시도만 보인다.

const DAY_LIMITS = new Set(["service_day_quota", "space_day_quota"]);

export const ROOM_LIST_FAILURE_TEXT = {
  limited_day: "오늘 사용량 한도로 방 목록을 잠시 볼 수 없어요. 한국 시각 오전 9시 이후 다시 시도해 주세요.",
  limited: "요청이 많아 잠시 이용이 제한됐어요. 잠시 후 다시 시도해 주세요.",
  failed: "방 목록을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.",
};

/** 방 목록 요청이 실패한 이유: 하루 한도 / 그 밖의 429 / 5xx·연결 오류. */
export function roomListFailure(err) {
  if (DAY_LIMITS.has(err?.code)) return "limited_day";
  if (err?.status === 429 || err?.code === "rate_limited") return "limited";
  return "failed";
}

/** 방이 0개일 때 목록 자리에 들어갈 내용. 실패면 안내와 다시 시도, 정상 빈 목록이면 첫 방 만들기. */
export function roomListEmpty(el, icon, { failure, onCreate, onRetry }) {
  if (failure) {
    return el("div", { className: "empty-state room-list-error", role: "status", dataset: { roomListFailure: failure } },
      el("p", { text: ROOM_LIST_FAILURE_TEXT[failure] ?? ROOM_LIST_FAILURE_TEXT.failed }),
      el("button", { type: "button", className: "btn", onClick: onRetry }, icon("refresh", "icon-sm"), "다시 시도"));
  }
  return el("div", { className: "empty-state" },
    el("p", { text: "아직 만든 방이 없어요. 첫 방(예: 내 비서들)을 만들어 보세요." }),
    el("button", { type: "button", className: "btn btn-primary", onClick: onCreate }, icon("plus", "icon-sm"), "첫 방 만들기"));
}
