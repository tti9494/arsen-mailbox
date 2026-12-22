// 539 (가): the room's work in four stages — 접수, 실행 중, 승인 대기, 완료·실패 — as one strip with a short list.
// It only shows what workItems() derived from the room's own records; it never asks the server for anything.
import { el } from "../js/dom.js?v=2.3.0";
import { stageOf, stages, stateLabels } from "./office-feed.js";

const shownPerStage = 6;
const clock = at => new Date(at).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });

// Moves the chat to a message when it is on the page; the room's own list keeps the rows it has loaded.
function revealMessage(id) {
  const row = document.querySelector(`#messages-scroll-box [data-message-id="${id}"]`);
  if (!row) return false;
  row.scrollIntoView({ block: "center", behavior: "instant" });
  row.focus?.({ preventScroll: true });
  return true;
}

export function createStages({ names = () => new Map(), onReveal = revealMessage } = {}) {
  let open = null, last = [];
  const tabs = new Map(), counts = new Map();
  const list = el("ol", { className: "work-stage-list" });
  const note = el("p", { className: "work-stage-note", role: "status" });
  const panel = el("div", { className: "work-stage-panel", hidden: true }, list, note);
  const row = el("div", { className: "work-stage-row", role: "group", "aria-label": "작업 현황" });
  for (const stage of stages) {
    const count = el("span", { className: "work-stage-count", text: "0" });
    const tab = el("button", { type: "button", className: "work-stage", dataset: { stage: stage.id }, "aria-expanded": "false",
      onClick: () => { open = open === stage.id ? null : stage.id; paint(); } }, el("span", { className: "work-stage-name", text: stage.label }), count);
    tabs.set(stage.id, tab); counts.set(stage.id, count); row.append(tab);
  }
  const element = el("section", { className: "work-stages", "aria-label": "작업 현황 4단계" }, row, panel);

  function line(item) {
    const who = names().get(item.who) || "비서";
    const parts = [who, stateLabels[item.state] || item.state];
    const link = (id, text) => el("button", { type: "button", className: "work-stage-link", text,
      onClick: () => { note.textContent = onReveal(id) ? "" : text + "은 지금 대화 목록에 없습니다."; } });
    const body = el("span", { className: "work-stage-what" });
    if (item.question) body.append(link(item.question, "글 #" + item.question));
    if (item.reply) body.append(" → ", link(item.reply, "답글 #" + item.reply));
    if (item.summary) body.append(" " + item.summary);
    // 완료 기록: 걸린 시간 · 출처 · 답한 비서.
    const detail = item.detail && item.origin && item.detail.startsWith(item.origin) ? item.detail.slice(item.origin.length).trim() : item.detail;
    const record = [item.seconds != null ? item.seconds + "초" : clock(item.at), item.origin, detail].filter(Boolean).join(" · ");
    return el("li", { dataset: { state: item.state } },
      el("span", { className: "work-stage-who", text: parts.join(" · ") }), body, el("span", { className: "work-stage-record", text: record }),
      ...(item.actions ? [item.actions] : []));
  }

  function paint() {
    const grouped = new Map(stages.map(s => [s.id, []]));
    for (const item of last) grouped.get(stageOf(item.state))?.push(item);
    for (const stage of stages) {
      const items = grouped.get(stage.id), tab = tabs.get(stage.id);
      const failed = stage.id === "finished" ? items.filter(i => i.state === "failed").length : 0;
      counts.get(stage.id).textContent = failed ? (items.length - failed) + "·" + failed : String(items.length);
      tab.dataset.count = String(items.length);
      tab.dataset.failed = String(failed);
      tab.setAttribute("aria-expanded", String(open === stage.id));
      tab.setAttribute("aria-label", stage.label + " " + (failed ? "완료 " + (items.length - failed) + "건, 실패 " + failed + "건" : items.length + "건"));
    }
    panel.hidden = open === null;
    if (open === null) return;
    const items = grouped.get(open);
    list.replaceChildren(...items.slice(0, shownPerStage).map(line));
    if (!items.length) list.append(el("li", { className: "work-stage-empty", text: open === "approval" ? "승인을 기다리는 동작이 없습니다." : "없습니다." }));
    else if (items.length > shownPerStage) list.append(el("li", { className: "work-stage-empty", text: "외 " + (items.length - shownPerStage) + "건" }));
  }

  return {
    element,
    render(items) {
      // A redraw with the same items keeps the open list and its focus.
      const key = JSON.stringify(items.map(i => [i.key, i.state, i.reply, i.detail, i.seconds]));
      if (key === element.dataset.key) return;
      element.dataset.key = key; last = items; paint();
    },
  };
}
