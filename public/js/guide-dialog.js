// 우편함 안내: 첫 화면의 ‘도움말·안내’와 방 안의 ‘안내’가 같은 창을 연다.
// 내용은 /help.html 의 각 절과 미리 정리한 질문(help-faq.json)이다. 새 문서를 따로 두지 않는다.
import { buildPwaIllustration, el, icon } from "./dom.js?v=2.3.0";
import { communityLinks } from "./community-links.js?v=519";
import { filterFaq } from "./help-faq.js?v=3&community=1";

const FAQ_URL = "/js/help-faq.json?v=2";
const HELP_URL = "/help.html";
// 도움말 문서의 절 → 탭. faq 탭만 문서 밖 자료(질문 모음)다.
const TOPICS = [
  ["guide", "처음 사용"],
  ["faq", "자주 묻는 질문"],
  ["lost-keys", "열쇠·복구"],
  ["pwa", "홈 화면에 추가"],
  ["privacy", "개인정보·보관"],
  ["delete-guide", "폐기·삭제"],
];
const known = new Set(TOPICS.map(([id]) => id));
const fetchOptions = { credentials: "omit", mode: "same-origin", redirect: "error", referrerPolicy: "no-referrer" };

let shared;
let faqRequest;
let helpRequest;

async function loadFaq() {
  const response = await fetch(FAQ_URL, fetchOptions);
  if (!response.ok) throw new Error("FAQ unavailable");
  const entries = await response.json();
  if (!Array.isArray(entries) || !entries.length || !entries.every(entry => entry &&
    [entry.category, entry.question, entry.answer].every(value => typeof value === "string" && value.trim()) &&
    Array.isArray(entry.keywords) && entry.keywords.every(value => typeof value === "string"))) {
    throw new Error("Invalid FAQ");
  }
  return entries;
}

async function loadHelp() {
  const response = await fetch(HELP_URL, fetchOptions);
  if (!response.ok) throw new Error("help unavailable");
  const parsed = new DOMParser().parseFromString(await response.text(), "text/html");
  const sections = new Map();
  for (const section of parsed.querySelectorAll("main .doc-section[id]")) {
    if (!known.has(section.id)) continue;
    for (const node of section.querySelectorAll("script, style, link, iframe, object, embed")) node.remove();
    sections.set(section.id, section);
  }
  if (!sections.size) throw new Error("help empty");
  return sections;
}

function buildGuide() {
  const title = el("h2", { id: "guide-dialog-title", tabindex: "-1", text: "우편함 안내" });
  const closeButton = el("button", { type: "button", className: "icon-btn guide-close", "aria-label": "창 닫기",
    onClick: () => close() }, icon("close"));
  const tabs = el("div", { className: "guide-tabs", role: "tablist", "aria-label": "안내 주제", "aria-orientation": "vertical" });
  const body = el("div", { id: "guide-dialog-body", className: "guide-body", role: "tabpanel", tabindex: "0" });
  const shell = el("div", { className: "guide-shell" },
    el("header", { className: "guide-head" }, title, closeButton), tabs, body);
  const dialog = el("dialog", { className: "guide-dialog", "aria-labelledby": title.id,
    onCancel: event => { event.preventDefault(); close(); },
    // 창 바깥(어두운 바탕)을 누르면 닫는다. 안쪽 여백은 shell 이 받는다.
    onClick: event => { if (event.target === dialog) close(); },
  }, shell);
  let opener = null;
  let current = "";
  let turn = 0;

  const buttons = new Map(TOPICS.map(([id, label]) => {
    const tab = el("button", { type: "button", role: "tab", id: "guide-tab-" + id, className: "guide-tab",
      "aria-controls": body.id, "aria-selected": "false", tabindex: "-1", text: label, onClick: () => show(id) });
    tab.dataset.topic = id;
    return [id, tab];
  }));
  tabs.append(...buttons.values());
  tabs.addEventListener("keydown", event => {
    const order = [...buttons.keys()], at = order.indexOf(current);
    const next = { ArrowDown: at + 1, ArrowRight: at + 1, ArrowUp: at - 1, ArrowLeft: at - 1, Home: 0, End: order.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const id = order[(next + order.length) % order.length];
    show(id);
    buttons.get(id).focus();
  });
  // 문서 안의 #절 링크는 탭을 바꾸고, 다른 화면으로 가는 링크는 새 창으로 연다(열어 둔 방을 떠나지 않는다).
  body.addEventListener("click", event => {
    const link = event.target.closest?.("a[href]");
    if (!link) return;
    const href = link.getAttribute("href");
    const hash = href.startsWith("#") ? href.slice(1) : href.startsWith(HELP_URL + "#") ? href.slice(HELP_URL.length + 1) : "";
    if (hash && known.has(hash)) { event.preventDefault(); show(hash); buttons.get(hash).focus(); }
  });

  function message(text) {
    return el("div", { className: "guide-state" }, el("p", { role: "status", text }),
      el("a", { className: "link-nav", href: HELP_URL + "#" + (current === "faq" ? "guide" : current), target: "_blank",
        rel: "noopener", text: "전체 이용 안내를 새 창으로 열기" }));
  }

  function buildFaq(entries) {
    let category = "";
    const search = el("input", { id: "guide-faq-search", className: "input", type: "search", maxlength: 100,
      placeholder: "예: 복구 코드, 사진", autocomplete: "off", spellcheck: "false", onInput: render });
    const filters = el("div", { className: "mailbox-faq-filters", role: "group", "aria-label": "질문 주제" });
    const status = el("p", { className: "mailbox-faq-status", role: "status" });
    const results = el("div", { className: "mailbox-faq-results" });
    function render() {
      const matches = filterFaq(entries, category, search.value);
      status.textContent = matches.length ? `질문 ${matches.length}개` : "찾은 질문이 없어요. 다른 검색어를 입력하거나 ‘전체’를 선택하세요.";
      results.replaceChildren(...matches.map(entry => el("details", null,
        el("summary", { text: entry.question }), el("p", { text: entry.answer }))));
    }
    filters.replaceChildren(...["", ...new Set(entries.map(entry => entry.category))].map(label =>
      el("button", { type: "button", className: "btn btn-sm", "aria-pressed": String(category === label),
        onClick: event => {
          category = label;
          filters.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
          event.currentTarget.setAttribute("aria-pressed", "true");
          render();
        } }, label || "전체")));
    render();
    return el("section", { className: "guide-section guide-faq", "aria-labelledby": "guide-faq-heading" },
      el("h3", { id: "guide-faq-heading", text: "자주 묻는 질문" }),
      el("label", { for: search.id, className: "sr-only", text: "질문 검색" }), search, filters, status, results,
      el("h4", { text: "소식·함께하기" }), communityLinks());
  }

  function buildSection(source) {
    const section = document.importNode(source, true);
    section.className = "guide-section";
    section.removeAttribute("id");
    section.removeAttribute("aria-labelledby");
    for (const node of section.querySelectorAll("[id]")) {
      if (node.id === "help-pwa-ios") node.replaceChildren(buildPwaIllustration("ios"));
      else if (node.id === "help-pwa-android") node.replaceChildren(buildPwaIllustration("android"));
      node.removeAttribute("id");
    }
    // 문서의 첫 제목은 창 제목 아래의 절 제목이 된다.
    const heading = section.querySelector("h1");
    if (heading) {
      const replaced = el("h3", { text: heading.textContent });
      heading.replaceWith(replaced);
    }
    for (const link of section.querySelectorAll("a[href]")) {
      const href = link.getAttribute("href");
      if (href.startsWith("#") || href.startsWith(HELP_URL + "#")) continue;
      link.target = "_blank";
      link.rel = "noopener";
    }
    return section;
  }

  async function show(id) {
    if (!known.has(id)) id = TOPICS[0][0];
    current = id;
    const mine = ++turn;
    for (const [topic, tab] of buttons) {
      const active = topic === id;
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    }
    body.setAttribute("aria-labelledby", "guide-tab-" + id);
    body.replaceChildren(el("p", { className: "guide-state", role: "status", text: "안내를 불러오는 중입니다." }));
    body.scrollTop = 0;
    try {
      let content;
      if (id === "faq") {
        const request = faqRequest ??= loadFaq();
        try { content = buildFaq(await request); }
        catch (error) { if (faqRequest === request) faqRequest = undefined; throw error; }
      } else {
        const request = helpRequest ??= loadHelp();
        let sections;
        try { sections = await request; }
        catch (error) { if (helpRequest === request) helpRequest = undefined; throw error; }
        const source = sections.get(id);
        if (!source) throw new Error("missing section");
        content = buildSection(source);
      }
      if (mine !== turn || !dialog.open) return;
      body.replaceChildren(content);
      body.scrollTop = 0;
    } catch {
      if (mine === turn && dialog.open) body.replaceChildren(message("안내를 불러오지 못했어요."));
    }
  }

  function open(trigger, topic) {
    if (!dialog.isConnected) document.body.append(dialog);
    if (dialog.open) {
      if (topic) void show(topic);
      return;
    }
    opener = trigger ?? null;
    opener?.setAttribute?.("aria-expanded", "true");
    dialog.showModal();
    void show(topic || TOPICS[0][0]);
    title.focus({ preventScroll: true });
  }

  function close(restoreFocus = true) {
    if (!dialog.open) return;
    turn++;
    dialog.close();
    // 닫으면 내용을 비운다(검색어가 남지 않게). 다시 열 때 새로 그린다.
    body.replaceChildren();
    const trigger = opener;
    opener = null;
    if (trigger?.hasAttribute?.("aria-expanded")) trigger.setAttribute("aria-expanded", "false");
    if (!restoreFocus) return;
    // 다시 그려져 사라진 버튼 대신 같은 자리의 새 버튼이나 본문으로 돌아간다.
    const target = trigger?.getClientRects().length ? trigger
      : [...document.querySelectorAll(".mailbox-faq-trigger")].find(node => node.getClientRects().length) ?? document.getElementById("main-focus");
    target?.focus({ preventScroll: true });
  }

  return { dialog, open, close, isOpen: () => dialog.open };
}

function guide() {
  return shared ??= buildGuide();
}

// 주소가 /help.html(#절)인 같은 출처 링크를 보통 클릭으로 누르면 이동 대신 안내 창을 연다.
// 새 탭 열기(보조 키, 가운데 버튼)와 target 이 있는 링크는 그대로 둔다.
export function installGuideLinks(root = document) {
  root.addEventListener("click", event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.("a[href]");
    if (!link || link.target || link.closest(".guide-dialog")) return;
    let url;
    try { url = new URL(link.href, location.href); } catch { return; }
    if (url.origin !== location.origin || url.pathname !== HELP_URL) return;
    event.preventDefault();
    guide().open(link, url.hash.slice(1));
  });
}

// createMailboxFaq 와 같은 모양(panel, button, close)을 돌려준다. panel 은 예전 자리표시용 빈 노드다.
export function createMailboxGuide() {
  const panel = el("span", { className: "mailbox-guide-anchor", hidden: true });
  function button(className = "btn btn-sm") {
    return el("button", { type: "button", className: `mailbox-faq-trigger ${className}`, "aria-haspopup": "dialog",
      "aria-expanded": "false", onClick: event => guide().open(event.currentTarget) }, icon("shield", "icon-sm"), "안내");
  }
  return { panel, button, close: (restoreFocus = true) => shared?.close(restoreFocus), open: (trigger, topic) => guide().open(trigger, topic) };
}
