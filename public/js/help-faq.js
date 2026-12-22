import { el, icon } from "./dom.js?v=2.3.0";
import { communityLinks } from "./community-links.js?v=1";

const FAQ_URL = "/js/help-faq.json?v=2";
let loading;

function normalize(value) {
  return value.normalize("NFKC").toLocaleLowerCase("ko").replace(/[\p{White_Space}\p{P}]/gu, "");
}

export function filterFaq(entries, category, query) {
  const words = query.trim().split(/\s+/u).map(normalize).filter(Boolean);
  return entries.filter(entry => {
    if (category && entry.category !== category) return false;
    const fields = [entry.category, entry.question, entry.answer, ...entry.keywords].map(normalize);
    return words.every(word => fields.some(field => field.includes(word)));
  });
}

async function loadFaq() {
  const response = await fetch(FAQ_URL, { credentials: "omit", mode: "same-origin", redirect: "error", referrerPolicy: "no-referrer" });
  if (!response.ok) throw new Error("FAQ unavailable");
  const entries = await response.json();
  if (!Array.isArray(entries) || !entries.length || !entries.every(entry => entry &&
    [entry.category, entry.question, entry.answer].every(value => typeof value === "string" && value.trim()) &&
    Array.isArray(entry.keywords) && entry.keywords.every(value => typeof value === "string"))) {
    throw new Error("Invalid FAQ");
  }
  return entries;
}

export function createMailboxFaq() {
  const heading = el("h2", { id: "mailbox-faq-title", text: "우편함 도움말", tabindex: "-1" });
  const search = el("input", { id: "mailbox-faq-search", className: "input", type: "search", maxlength: 100,
    placeholder: "예: 복구 코드, 사진", autocomplete: "off", spellcheck: "false", onInput: render });
  const filters = el("div", { className: "mailbox-faq-filters", role: "group", "aria-label": "도움말 주제" });
  const status = el("p", { className: "mailbox-faq-status", role: "status" });
  const results = el("div", { className: "mailbox-faq-results" });
  const closeButton = el("button", { className: "icon-btn", type: "button", "aria-label": "창 닫기",
    onClick: () => close() }, icon("close"));
  const body = el("div", { className: "mailbox-faq-body" },
    el("p", { className: "mailbox-faq-note", text: "미리 정리한 사용법을 이 화면에서 찾아볼 수 있어요." }),
    el("label", { for: search.id, className: "sr-only", text: "도움말 검색" }), search, filters,
    communityLinks(), status, results,
    el("a", { className: "link-nav", href: "/help.html#guide", text: "전체 이용 안내" }));
  const panel = el("section", { id: "mailbox-faq", className: "mailbox-faq", hidden: true, "aria-labelledby": heading.id,
    onKeyDown: e => {
      if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      close();
    } },
    el("header", { className: "mailbox-faq-header" }, heading, closeButton), body);
  let entries = [];
  let category = "";
  let opener;

  function render() {
    if (!entries.length) return;
    const matches = filterFaq(entries, category, search.value);
    status.textContent = matches.length ? `질문 ${matches.length}개` : "찾은 질문이 없어요. 다른 검색어를 입력하거나 ‘전체’를 선택하세요.";
    results.replaceChildren(...matches.map(entry => el("details", null,
      el("summary", { text: entry.question }), el("p", { text: entry.answer }))));
  }

  function close(restoreFocus = true) {
    if (panel.hidden) return;
    panel.hidden = true;
    opener?.setAttribute("aria-expanded", "false");
    search.value = "";
    category = "";
    if (restoreFocus && opener?.getClientRects().length) opener.focus({ preventScroll: true });
    opener = null;
  }

  async function toggle(trigger) {
    if (!panel.hidden) return close();
    opener = trigger;
    opener.setAttribute("aria-expanded", "true");
    panel.hidden = false;
    body.scrollTop = 0;
    heading.focus({ preventScroll: true });
    status.textContent = "도움말을 불러오는 중입니다.";
    const request = loading ??= loadFaq();
    try {
      const loaded = await request;
      if (panel.hidden || !panel.isConnected) return;
      entries = loaded;
    } catch {
      if (loading === request) loading = undefined;
      if (!panel.hidden) status.textContent = "도움말을 불러오지 못했어요. 아래 전체 이용 안내를 이용해 주세요.";
      return;
    }
    filters.replaceChildren(...["", ...new Set(entries.map(entry => entry.category))].map(label =>
      el("button", { type: "button", className: "btn btn-sm", "aria-pressed": String(category === label),
        onClick: e => {
          category = label;
          filters.querySelector('[aria-pressed="true"]').setAttribute("aria-pressed", "false");
          e.currentTarget.setAttribute("aria-pressed", "true");
          render();
        } }, label || "전체")));
    render();
  }

  function button(className = "btn btn-sm") {
    return el("button", { type: "button", className: `mailbox-faq-trigger ${className}`, "aria-controls": panel.id,
      "aria-expanded": "false", onClick: e => { void toggle(e.currentTarget); } }, icon("shield", "icon-sm"), "안내");
  }

  return { panel, button, close };
}
