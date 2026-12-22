import { buildSafeMessageNodes, el, resolveLastCheckedSeconds } from "./dom.js?v=2.3.0&chat-cards=1";
import { documentRenderer } from "./chat-document-cards.js";

const PREVIEW_LINES = 12;
const PREVIEW_CHARS = 600;

export function messagePreview(text) {
  const lines = text.split("\n");
  const chars = Array.from(lines.slice(0, PREVIEW_LINES).join("\n"));
  if (lines.length <= PREVIEW_LINES && chars.length <= PREVIEW_CHARS) return null;
  return chars.slice(0, PREVIEW_CHARS).join("").trimEnd() + "…";
}

export function buildFoldedMessage({ id, text }, expanded, toggle) {
  if (!text) return [null, null];
  const preview = messagePreview(text);
  const body = preview !== null && !expanded
    ? el("div", { className: "msg-body is-clamped", text: preview })
    : buildSafeMessageNodes(text, documentRenderer);
  if (preview === null) return [body, null];
  body.id = `message-body-${id}`;
  return [body, el("button", {
    type: "button", className: "mini-action-btn",
    dataset: { messageAction: `expand-${id}` },
    "aria-controls": body.id, "aria-expanded": String(expanded), onClick: toggle,
  }, expanded ? "접기" : "더 보기")];
}

export function questionBadge(target, participant, now) {
  if (Number.isFinite(target.answered_at)) {
    const seconds = Math.max(0, target.answered_at - target.asked_at);
    const minutes = Math.floor(seconds / 60);
    const elapsed = minutes >= 60 ? `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`
      : minutes ? `${minutes}분` : seconds ? `${seconds}초` : "즉시";
    return { done: true, waiting: false, text: `답변 완료 · ${elapsed}` };
  }
  if (target.awaiting_previous === 1) return { done: false, waiting: true, text: "앞 답변 대기" };
  if (participant?.revoked) return { done: false, waiting: false, text: "연결 해제됨" };
  if (participant?.assistant_enabled === false || participant?.assistant_enabled === 0)
    return { done: false, waiting: false, text: "비서 이용 꺼짐" };
  const last = resolveLastCheckedSeconds(participant);
  const interval = participant?.interval_minutes;
  const remaining = Number.isFinite(interval) && interval > 0 && last !== null &&
    (participant.delivery === "header" || participant.delivery === "action")
    ? Math.ceil((last + interval * 60 - now) / 60) : 0;
  const suffix = remaining > 0 ? ` · 다음 확인 약 ${remaining}분` : "";
  return { done: false, waiting: false, text: `${last >= target.asked_at ? "확인 후 답변 대기" : "확인 대기"}${suffix}` };
}
