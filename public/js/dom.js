// 안전한 DOM·SVG·메시지 렌더 유틸리티
// - innerHTML / outerHTML / insertAdjacentHTML 사용 0건(오직 createElement·createElementNS·textContent)
// - 인라인 style 속성 사용 0건(엄격 CSP default-src 'self' 호환)

import {
  RETENTION_SECONDS,
  kindMeta,
  resolveIntervalMinutes,
} from "./constants.js?v=2.3.0";
import { applyTheme, getThemeMode, onThemeChange } from "./theme.js?v=2.3.0";

const SVG_NS = "http://www.w3.org/2000/svg";

export function el(tag, attrs = null, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "className") {
        node.className = v;
      } else if (k === "text") {
        node.textContent = String(v);
      } else if (k === "dataset" && typeof v === "object") {
        for (const [dk, dv] of Object.entries(v)) {
          if (dv !== null && dv !== undefined) node.dataset[dk] = String(dv);
        }
      } else if (k.startsWith("on") && typeof v === "function") {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (v === true) {
        node.setAttribute(k, "");
      } else {
        node.setAttribute(k, String(v));
      }
    }
  }
  appendChildren(node, children);
  return node;
}

function appendChildren(parent, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) {
      appendChildren(parent, child);
    } else if (child instanceof Node) {
      parent.appendChild(child);
    } else {
      parent.appendChild(document.createTextNode(String(child)));
    }
  }
}

export function appendNodes(parent, ...children) {
  appendChildren(parent, children);
  return parent;
}

export function clearNode(node) {
  node.replaceChildren();
  return node;
}

export function installModalFocusTrap(panel) {
  if (!panel || typeof document === "undefined") return () => {};
  const selector = [
    "button:not([disabled]):not([hidden])",
    "input:not([disabled]):not([hidden])",
    "select:not([disabled]):not([hidden])",
    "textarea:not([disabled]):not([hidden])",
    "a[href]:not([hidden])",
    '[tabindex]:not([tabindex="-1"]):not([hidden])',
  ].join(", ");

  const onKeyDown = (e) => {
    if (e.key !== "Tab") return;
    const focusables = [...panel.querySelectorAll(selector)].filter(
      (node) => node.offsetParent !== null || node === document.activeElement,
    );
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  panel.addEventListener("keydown", onKeyDown);
  return () => panel.removeEventListener("keydown", onKeyDown);
}

function svgEl(tag, attrs = {}, ...children) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== null && v !== undefined) node.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c instanceof Node) node.appendChild(c);
    else if (c !== null && c !== undefined) node.appendChild(document.createTextNode(String(c)));
  }
  return node;
}

const ICON_PATHS = {
  conversation: [
    ["path", { d: "M20.5 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.7-3.4A8.5 8.5 0 1 1 20.5 11.5Z" }],
    ["path", { d: "M8.5 11.5H15.5" }],
  ],
  camera: [
    ["rect", { x: 3.5, y: 3.5, width: 17, height: 17, rx: 4 }],
    ["circle", { cx: 12, cy: 12, r: 3.4 }],
    ["circle", { cx: 17, cy: 7, r: 0.75, fill: "currentColor" }],
  ],
  home: [
    ["path", { d: "M3 11L12 4L21 11M5.5 9.5V20H18.5V9.5M10 20V14H14V20" }],
  ],
  video: [
    ["rect", { x: 3, y: 5.5, width: 18, height: 13, rx: 3 }],
    ["path", { d: "M10 9L15 12L10 15Z" }],
  ],
  menu: [
    ["path", { d: "M4 7H20M4 12H20M4 17H20" }],
  ],
  mail: [
    ["rect", { x: 3, y: 5, width: 18, height: 14, rx: 3 }],
    ["path", { d: "M4 7.5L12 13L20 7.5" }],
  ],
  plus: [
    ["path", { d: "M12 5V19" }],
    ["path", { d: "M5 12H19" }],
  ],
  attach: [
    ["path", { d: "M8 13l6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l8-8m-3 9a1.5 1.5 0 0 0 2 2l6-6" }],
  ],
  search: [
    ["circle", { cx: 10.5, cy: 10.5, r: 6 }],
    ["path", { d: "m15 15 5 5" }],
  ],
  // 해 모양 대신 조절 슬라이더: 테마 전환 버튼으로 오해되지 않게 한다.
  settings: [
    ["path", { d: "M4 7H7M11 7H20M4 12H13M17 12H20M4 17H6M10 17H20" }],
    ["circle", { cx: 9, cy: 7, r: 2 }],
    ["circle", { cx: 15, cy: 12, r: 2 }],
    ["circle", { cx: 8, cy: 17, r: 2 }],
  ],
  users: [
    ["circle", { cx: 9, cy: 8.5, r: 3 }],
    ["path", { d: "M3.5 19C3.8 15.8 6.1 14 9 14C11.9 14 14.2 15.8 14.5 19" }],
    ["circle", { cx: 16.5, cy: 9.5, r: 2.3 }],
    ["path", { d: "M15.5 14.3C17.8 14.6 19.6 16.2 20 19" }],
  ],
  arrowLeft: [
    ["path", { d: "M19 12H5" }],
    ["path", { d: "M11 6L5 12L11 18" }],
  ],
  send: [
    ["path", { d: "M21 3L10 14" }],
    ["path", { d: "M21 3L14 21L10 14L3 10L21 3Z" }],
  ],
  arrowUp: [
    ["path", { d: "M12 19V5M5 12L12 5L19 12" }],
  ],
  relay: [
    ["path", { d: "M4 8H18L14.5 4.5" }],
    ["path", { d: "M20 16H6L9.5 19.5" }],
  ],
  reply: [
    ["path", { d: "M9 14L4 9L9 4" }],
    ["path", { d: "M20 20V13C20 11.3 18.7 10 17 10H4" }],
  ],
  copy: [
    ["rect", { x: 9, y: 9, width: 11, height: 11, rx: 2 }],
    ["path", { d: "M5 15H4C3.4 15 3 14.6 3 14V5C3 4.4 3.4 4 4 4H13C13.6 4 14 4.4 14 5V6" }],
  ],
  download: [
    ["path", { d: "M12 4V15" }],
    ["path", { d: "M7.5 10.5L12 15L16.5 10.5" }],
    ["path", { d: "M4 19H20" }],
  ],
  check: [
    ["path", { d: "M5 12.5L9.5 17L19 7.5" }],
  ],
  close: [
    ["path", { d: "M6 6L18 18" }],
    ["path", { d: "M18 6L6 18" }],
  ],
  // 새 디자인에서 직접 그린 세 가지: 공간, 크게 보기, 소식.
  cube: [
    ["path", { d: "M12 3L20 7.5V16.5L12 21L4 16.5V7.5Z" }],
    ["path", { d: "M4 7.5L12 12L20 7.5M12 12V21" }],
  ],
  expand: [
    ["path", { d: "M14 4H20V10M10 20H4V14M20 4L14 10M4 20L10 14" }],
  ],
  megaphone: [
    ["path", { d: "M4 10V14H7L17 18.5V5.5L7 10Z" }],
    ["path", { d: "M8 14.5L9.5 19.5H12M20 10V14" }],
  ],
  panel: [
    ["rect", { x: 3, y: 4, width: 18, height: 16, rx: 2.5 }],
    ["path", { d: "M15 4V20" }],
  ],
  refresh: [
    ["path", { d: "M20 11A8 8 0 0 0 6.3 6.3L4 8.5" }],
    ["path", { d: "M4 4.5V8.5H8" }],
    ["path", { d: "M4 13A8 8 0 0 0 17.7 17.7L20 15.5" }],
    ["path", { d: "M20 19.5V15.5H16" }],
  ],
  trash: [
    ["path", { d: "M4 7H20" }],
    ["path", { d: "M9 7V4.5C9 4.2 9.2 4 9.5 4H14.5C14.8 4 15 4.2 15 4.5V7" }],
    ["path", { d: "M6.5 7L7.3 19.2C7.4 19.7 7.8 20 8.3 20H15.7C16.2 20 16.6 19.7 16.7 19.2L17.5 7" }],
  ],
  shield: [
    ["path", { d: "M12 3L19 6V11.5C19 16 15.9 19.4 12 21C8.1 19.4 5 16 5 11.5V6L12 3Z" }],
    ["path", { d: "M9.5 12L11.2 13.7L14.8 10.1" }],
  ],
  alert: [
    ["circle", { cx: 12, cy: 12, r: 9 }],
    ["path", { d: "M12 8V12.5" }],
    ["circle", { cx: 12, cy: 16, r: 0.6, fill: "currentColor" }],
  ],
  edit: [
    ["path", { d: "M15.5 4.5L19.5 8.5L8.5 19.5H4.5V15.5L15.5 4.5Z" }],
  ],
  chevronDown: [
    ["path", { d: "M6 9L12 15L18 9" }],
  ],
  chevronUp: [
    ["path", { d: "M6 15L12 9L18 15" }],
  ],
  person: [
    ["circle", { cx: 12, cy: 8.2, r: 3.4 }],
    ["path", { d: "M5.5 19.5C6 15.8 8.6 13.8 12 13.8C15.4 13.8 18 15.8 18.5 19.5" }],
  ],
  botOther: [
    ["rect", { x: 5, y: 7.5, width: 14, height: 11, rx: 3.5 }],
    ["path", { d: "M12 4.2V7.5" }],
    ["circle", { cx: 12, cy: 3.5, r: 0.9, fill: "currentColor" }],
    ["circle", { cx: 9.5, cy: 12.5, r: 0.9, fill: "currentColor" }],
    ["circle", { cx: 14.5, cy: 12.5, r: 0.9, fill: "currentColor" }],
    ["path", { d: "M9.5 15.5C10.5 16.3 13.5 16.3 14.5 15.5" }],
  ],
};

export function icon(name, extraClass = "") {
  const shapes = ICON_PATHS[name] || ICON_PATHS.mail;
  const cls = extraClass ? `icon ${extraClass}` : "icon";
  return svgEl(
    "svg",
    { viewBox: "0 0 24 24", class: cls, "aria-hidden": "true" },
    ...shapes.map(([tag, attrs]) => svgEl(tag, attrs)),
  );
}

/** 화면 1 소개 그림: 방 안의 말풍선과 AI 아이콘 3개 */
export function buildHeroIllustration() {
  // Stageshow(MIT, Benji Taylor) 규칙으로 다시 그린 첫 화면 그림: 판(접시) 위에 떠 있는 상자 대신
  // 실제 방 화면의 일부를 오른쪽·아래로 잘라 보이게 하고, 이야기의 주인공(내 글과 AI의 답)만 실제 글자로 둔다.
  const row = (kind, name, bubble) =>
    el(
      "div",
      { className: "hs-row" },
      buildAvatar(name, kind),
      el(
        "div",
        { className: "hs-col" },
        el("span", { className: "sender-name", dataset: { kind }, text: name }),
        bubble,
      ),
    );
  const filler = el(
    "div",
    { className: "msg-bubble hs-filler" },
    el("span", { className: "hs-bar hs-bar-a" }),
    el("span", { className: "hs-bar hs-bar-b" }),
  );
  return el(
    "div",
    { className: "hs-stage", role: "img", "aria-label": "한 방에서 내가 쓴 글에 비서가 답하는 화면 그림" },
    el(
      "div",
      { className: "hs-window", "aria-hidden": "true" },
      el(
        "div",
        { className: "hs-head" },
        el("span", { className: "hs-room", text: "우리 집" }),
        el("span", { className: "hs-count", text: "사람 1 · AI 3" }),
      ),
      el(
        "div",
        { className: "hs-body" },
        el(
          "div",
          { className: "hs-row hs-mine" },
          el("div", { className: "msg-bubble", text: "이번 주 장보기, 나눠서 적어 줄래?" }),
        ),
        row("claude", "클로드", el("div", { className: "msg-bubble", text: "채소와 과일은 제가 맡을게요." })),
        row("chatgpt", "챗GPT", el("div", { className: "msg-bubble", text: "생필품은 이어서 적었어요." })),
        el(
          "div",
          { className: "hs-row hs-row-filler" },
          buildAvatar("제미나이", "gemini"),
          el("div", { className: "hs-col" }, el("span", { className: "hs-bar hs-bar-name" }), filler),
        ),
      ),
    ),
  );
}

/** 화면 2 & 8 홈 화면 추가 안내 그림 (iOS / Android) */
export function buildPwaIllustration(platform) {
  if (platform === "ios") {
    return svgEl(
      "svg",
      { viewBox: "0 0 220 92", role: "img", "aria-label": "iOS Safari 하단 공유 버튼을 눌러 홈 화면에 추가하는 순서 그림" },
      svgEl("rect", { x: 4, y: 6, width: 92, height: 80, rx: 10, fill: "var(--surface)", stroke: "var(--line-strong)", "stroke-width": "1.75" }),
      svgEl("rect", { x: 34, y: 30, width: 32, height: 32, rx: 8, fill: "var(--accent-soft)", stroke: "var(--accent)", "stroke-width": "1.75" }),
      svgEl("path", { d: "M50 48V35M45 40L50 35L55 40", stroke: "var(--accent)", "stroke-width": "1.75", "stroke-linecap": "round", "stroke-linejoin": "round", fill: "none" }),
      svgEl("path", { d: "M44 46V54H56V46", stroke: "var(--accent)", "stroke-width": "1.75", "stroke-linecap": "round", "stroke-linejoin": "round", fill: "none" }),
      svgEl("path", { d: "M104 46H118M113 41L118 46L113 51", stroke: "var(--muted)", "stroke-width": "1.75", "stroke-linecap": "round", "stroke-linejoin": "round", fill: "none" }),
      svgEl("rect", { x: 124, y: 6, width: 92, height: 80, rx: 10, fill: "var(--surface)", stroke: "var(--line-strong)", "stroke-width": "1.75" }),
      svgEl("rect", { x: 154, y: 26, width: 32, height: 32, rx: 8, fill: "var(--accent)", stroke: "var(--accent)", "stroke-width": "1.75" }),
      svgEl("path", { d: "M170 35V49M163 42H177", stroke: "var(--accent-ink)", "stroke-width": "2", "stroke-linecap": "round", fill: "none" }),
      svgEl("text", { x: 170, y: 74, "text-anchor": "middle", fill: "var(--text)", "font-size": "11", "font-weight": "600" }, "홈 화면 추가"),
    );
  }
  return svgEl(
    "svg",
    { viewBox: "0 0 220 92", role: "img", "aria-label": "Android Chrome 우측 상단 메뉴를 눌러 홈 화면에 추가하는 순서 그림" },
    svgEl("rect", { x: 4, y: 6, width: 92, height: 80, rx: 10, fill: "var(--surface)", stroke: "var(--line-strong)", "stroke-width": "1.75" }),
    svgEl("rect", { x: 34, y: 28, width: 32, height: 36, rx: 8, fill: "var(--accent-soft)", stroke: "var(--accent)", "stroke-width": "1.75" }),
    svgEl("circle", { cx: 50, cy: 38, r: 2, fill: "var(--accent)" }),
    svgEl("circle", { cx: 50, cy: 46, r: 2, fill: "var(--accent)" }),
    svgEl("circle", { cx: 50, cy: 54, r: 2, fill: "var(--accent)" }),
    svgEl("path", { d: "M104 46H118M113 41L118 46L113 51", stroke: "var(--muted)", "stroke-width": "1.75", "stroke-linecap": "round", "stroke-linejoin": "round", fill: "none" }),
    svgEl("rect", { x: 124, y: 6, width: 92, height: 80, rx: 10, fill: "var(--surface)", stroke: "var(--line-strong)", "stroke-width": "1.75" }),
    svgEl("rect", { x: 154, y: 26, width: 32, height: 32, rx: 8, fill: "var(--accent)", stroke: "var(--accent)", "stroke-width": "1.75" }),
    svgEl("path", { d: "M170 35V47M165 43L170 48L175 43", stroke: "var(--accent-ink)", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", fill: "none" }),
    svgEl("text", { x: 170, y: 74, "text-anchor": "middle", fill: "var(--text)", "font-size": "11", "font-weight": "600" }, "앱 설치·추가"),
  );
}

/** 화면 테마 선택 */
export function buildThemeSelector(labelPrefix = "테마 선택") {
  const options = [
    { mode: "system", label: "시스템" },
    { mode: "light", label: "밝게" },
    { mode: "paper", label: "종이" },
    { mode: "dark", label: "어둡게" },
  ];
  const group = el("div", { className: "seg-group", role: "group", "aria-label": labelPrefix });
  const buttons = options.map((opt) => {
    const b = el(
      "button",
      {
        type: "button",
        className: "seg-btn",
        "aria-pressed": String(getThemeMode() === opt.mode),
        onClick: () => applyTheme(opt.mode, true),
      },
      opt.label,
    );
    b.dataset.themeOpt = opt.mode;
    return b;
  });
  group.append(...buttons);
  onThemeChange((next) => {
    for (const b of buttons) {
      b.setAttribute("aria-pressed", String(b.dataset.themeOpt === next));
    }
  });
  return group;
}

/* 695 시안: 상단 테마 아이콘 메뉴 (시스템·밝게·종이·어둡게). 첫 화면은 모든 폭, 다른 화면 상단은 좁은 폭에서만 쓴다. */
export function headerGlyph(kind) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const shapes = kind === "help"
    ? [["circle", { cx: 12, cy: 12, r: 9 }], ["path", { d: "M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.4" }], ["path", { d: "M12 17h.01" }]]
    : [["circle", { cx: 12, cy: 12, r: 8 }], ["path", { d: "M12 4a8 8 0 0 1 0 16z", fill: "currentColor" }]];
  for (const [tag, attrs] of shapes) {
    const n = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    svg.appendChild(n);
  }
  return svg;
}

export function buildThemeMenu(idBase = "theme-menu", extraClass = "") {
  const modes = [["system", "시스템"], ["light", "밝게"], ["paper", "종이"], ["dark", "어둡게"]];
  const wrap = el("div", { className: extraClass ? "theme-menu " + extraClass : "theme-menu" });
  const trigger = el("button", {
    type: "button", className: "btn btn-icon public-header-icon", id: idBase + "-button",
    "aria-haspopup": "menu", "aria-expanded": "false", "aria-controls": idBase + "-list", "aria-label": "테마 모드", title: "테마 모드",
  }, headerGlyph("theme"));
  const items = modes.map(([mode, label]) => el("button", {
    type: "button", role: "menuitemradio", className: "theme-menu-item", tabindex: "-1", dataset: { themeOpt: mode },
    onClick: () => { applyTheme(mode, true); close(true); },
  }, label));
  const list = el("div", { className: "theme-menu-list", id: idBase + "-list", role: "menu", "aria-labelledby": idBase + "-button", hidden: true }, ...items);
  const sync = () => items.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.themeOpt === getThemeMode())));
  const outside = (e) => { if (!wrap.contains(e.target)) close(false); };
  function open(focusIndex) {
    sync();
    list.hidden = false;
    // 아이콘이 줄 왼쪽에 있으면(도움말 화면 좁은 폭) 오른쪽 정렬 메뉴가 화면 밖으로 나가므로 왼쪽에 맞춘다.
    list.style.left = list.style.right = "";
    if (list.getBoundingClientRect().left < 8) { list.style.left = "0"; list.style.right = "auto"; }
    trigger.setAttribute("aria-expanded", "true");
    const current = Math.max(0, items.findIndex((b) => b.getAttribute("aria-checked") === "true"));
    items[focusIndex ?? current].focus();
    document.addEventListener("pointerdown", outside, true);
  }
  function close(returnFocus) {
    if (list.hidden) return;
    list.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", outside, true);
    if (returnFocus) trigger.focus();
  }
  trigger.addEventListener("click", () => (list.hidden ? open() : close(true)));
  trigger.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); open(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); open(items.length - 1); }
  });
  list.addEventListener("keydown", (e) => {
    const i = items.indexOf(document.activeElement);
    const move = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (move) { e.preventDefault(); items[(i + move + items.length) % items.length].focus(); }
    else if (e.key === "Home") { e.preventDefault(); items[0].focus(); }
    else if (e.key === "End") { e.preventDefault(); items[items.length - 1].focus(); }
    else if (e.key === "Escape") { e.preventDefault(); close(true); }
    else if (e.key === "Tab") close(false);
  });
  wrap.append(trigger, list);
  return wrap;
}


let compactThemeMenus = 0;
/** 화면 상단용: 넓은 폭은 네 글자 버튼, 좁은 폭(480px 이하)은 아이콘 메뉴 하나 (styles.css) */
export function buildHeaderThemeSwitch(labelPrefix = "테마") {
  const frag = document.createDocumentFragment();
  frag.append(buildThemeSelector(labelPrefix), buildThemeMenu("theme-menu-compact-" + ++compactThemeMenus, "theme-menu--compact"));
  return frag;
}

/** 아바타 원: 비서 종류 그림(스티커 시트가 있는 종류는 그 시트의 정면 서기 칸, 나머지는 동화풍 초상) + 사람/기타 전용 SVG 아이콘 */
// 사진이 없는 사람: 이름 첫 글자와, 이름마다 정해지는 색 번호(여섯 가지). 테마 가에서만 보인다.
const personLook = (name) => {
  const letters = [...String(name ?? "").trim()];
  return letters.length ? { initial: letters[0], person: String(letters.reduce((sum, ch) => (sum * 31 + ch.codePointAt(0)) % 9973, 7) % 6) } : {};
};

export function buildAvatar(name, kindKey = "other", sizeClass = "", profile = null) {
  const meta = kindMeta({
    kind: kindKey === "human" ? "human" : "assistant",
    ai_type: kindKey,
  });
  const resolvedKind = meta?.id || "other";

  // 고른 사진이 없으면 얼굴만 크게 그린 그림(css의 data-portrait)을 쓴다. 전신 그림은 그 css가 없는 화면에서만 보인다.
  const portrait = profile?.avatarUrl ? undefined : profile?.avatar_preset || resolvedKind;
  const source = profile?.avatarUrl || (profile?.avatar_preset
    ? kindMeta({ kind: "assistant", ai_type: profile.avatar_preset }).avatarSrc
    : meta?.avatarSrc);
  if (source) {
    const cls = sizeClass ? `avatar has-art ${sizeClass}` : "avatar has-art";
    const wrap = el("span", {
      className: cls,
      "aria-hidden": "true",
      dataset: { kind: resolvedKind, portrait },
    });
    const img = el("img", {
      className: "avatar-img",
      src: source,
      alt: "",
      decoding: "async",
    });
    img.addEventListener("error", () => {
      wrap.classList.remove("has-art");
      wrap.replaceChildren(icon("botOther", "avatar-icon"));
    });
    wrap.appendChild(img);
    return wrap;
  }

  const iconKey = meta?.iconName || (resolvedKind === "human" ? "person" : "botOther");
  const cls = sizeClass ? `avatar ${sizeClass}` : "avatar";
  return el(
    "span",
    { className: cls, "aria-hidden": "true", dataset: { kind: resolvedKind, ...(resolvedKind === "human" ? personLook(name) : {}) } },
    icon(iconKey, "avatar-icon"),
  );
}

// 시각·날짜 포맷 (Asia/Seoul 기준)
const TIME_FMT = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const DATE_FMT = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  month: "long",
  day: "numeric",
  weekday: "short",
});

const DATE_KEY_FMT = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

export function formatTime(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return "";
  return TIME_FMT.format(new Date(sec * 1000));
}

export function formatDateLabel(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return "";
  return DATE_FMT.format(new Date(sec * 1000));
}

export function dateKeyOf(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return "";
  return DATE_KEY_FMT.format(new Date(sec * 1000));
}

export function formatAgo(sec, now = nowSeconds()) {
  if (!Number.isFinite(sec) || sec <= 0) return "기록 없음";
  const diffMin = Math.max(0, Math.floor((now - sec) / 60));
  if (diffMin < 1) return "방금";
  if (diffMin < 60) return `${diffMin}분 전`;
  const hours = Math.floor(diffMin / 60);
  if (hours < 48) return `${hours}시간 전`;
  return `${Math.floor(hours / 24)}일 전`;
}

/** 서버가 준 UTC ISO 문자열 또는 Unix 초 숫자를 안전하게 Unix 초(number | null)로 변환 */
export function parseServerTimestampSeconds(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return raw > 1e11 ? Math.floor(raw / 1000) : Math.floor(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+$/.test(trimmed)) {
      const n = Number(trimmed);
      if (!Number.isFinite(n) || n <= 0) return null;
      return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
    }
    const isoCandidate = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
      ? `${trimmed.replace(" ", "T")}Z`
      : trimmed;
    const ms = Date.parse(isoCandidate);
    if (Number.isFinite(ms) && ms > 0) {
      return Math.floor(ms / 1000);
    }
  }
  return null;
}

/** 서버 관측 실제 읽기 시각 우선순위: last_read_at → last_seen_at → last_checked_at */
export function resolveLastCheckedSeconds(p) {
  if (!p) return null;
  for (const candidate of [p.last_read_at, p.last_seen_at, p.last_checked_at]) {
    const parsed = parseServerTimestampSeconds(candidate);
    if (parsed !== null) return parsed;
  }
  return null;
}

function computeScheduleStrings(intervalMin, lastSec, manualRelayOnly, now = nowSeconds()) {
  const safeMin = Number.isFinite(intervalMin) && intervalMin >= 1 ? Math.floor(intervalMin) : 10;
  const intervalLabel = `${safeMin}분`;
  if (manualRelayOnly) return { intervalLabel, lastText: "자동 연결 미지원", nextText: "미지원", inlineText: "자동 연결 미지원" };

  if (!Number.isFinite(lastSec) || lastSec <= 0) {
    return {
      intervalLabel,
      lastText: "아직 확인 전",
      nextText: "첫 확인 대기",
      inlineText: `주기 ${safeMin}분 · 최근 아직 확인 전 · 다음 첫 확인 대기`,
    };
  }

  const agoText = formatAgo(lastSec, now);
  const clockText = formatTime(lastSec);
  const lastText = clockText ? `${agoText}(${clockText})` : agoText;

  const nextDueSec = lastSec + safeMin * 60;
  const remainSec = nextDueSec - now;
  let nextText;
  let nextShort;
  if (remainSec > 45) {
    const remainMin = Math.max(1, Math.ceil(remainSec / 60));
    nextText = `약 ${remainMin}분 남음`;
    nextShort = `약 ${remainMin}분 남음`;
  } else if (remainSec >= -30) {
    nextText = "곧 확인 예정";
    nextShort = "곧 예정";
  } else {
    const overdueMin = Math.max(1, Math.floor(Math.abs(remainSec) / 60));
    nextText = `확인 예정 지남 · 주기 초과 의심 (${overdueMin}분 경과)`;
    nextShort = "주기 초과 의심";
  }

  return {
    intervalLabel,
    lastText,
    nextText,
    inlineText: `주기 ${safeMin}분 · 최근 ${lastText} · 다음 ${nextShort}`,
  };
}

/** 비서 참가자의 설정 주기 · 최근 서버 확인 · 다음 예정 확인 문구 생성 */
export function describeAssistantSchedule(p, now = nowSeconds()) {
  const meta = kindMeta(p);
  const intervalMin = resolveIntervalMinutes(p);
  const lastSec = resolveLastCheckedSeconds(p);
  const manualRelayOnly = Boolean(meta?.manualRelayOnly);
  return {
    intervalMin,
    lastSec,
    manualRelayOnly,
    ...computeScheduleStrings(intervalMin, lastSec, manualRelayOnly, now),
  };
}

/** 추가 API 요청 없이 타이머로만 경과·남은 분을 갱신하는 DOM 노드 생성 */
export function buildLiveScheduleNode(p, mode = "inline", className = "member-schedule-line", tag = "span") {
  const info = describeAssistantSchedule(p);
  const initialText =
    mode === "last"
      ? info.lastText
      : mode === "next"
        ? info.nextText
        : info.inlineText;
  return el(tag, {
    className,
    text: initialText,
    dataset: {
      liveSchedule: mode,
      intervalMin: info.intervalMin,
      lastSec: info.lastSec ?? "",
      manualRelay: info.manualRelayOnly ? "1" : "0",
    },
  });
}

/** 화면에 열려 있는 모든 경과·남은 분 노드를 재조회 없이 즉시 갱신 */
export function refreshLiveCheckNodes(root = document, now = nowSeconds()) {
  const nodes = root.querySelectorAll("[data-live-schedule]");
  for (const node of nodes) {
    const mode = node.dataset.liveSchedule || "inline";
    const intervalMin = Number(node.dataset.intervalMin) || 10;
    const rawLast = node.dataset.lastSec;
    const lastSec = rawLast ? Number(rawLast) : null;
    const manualRelayOnly = node.dataset.manualRelay === "1";
    const computed = computeScheduleStrings(intervalMin, lastSec, manualRelayOnly, now);
    if (mode === "last") {
      node.textContent = computed.lastText;
    } else if (mode === "next") {
      node.textContent = computed.nextText;
    } else if (mode === "chip") {
      node.textContent = Number.isFinite(lastSec) && lastSec > 0
        ? `최근 확인 ${formatAgo(lastSec, now)}`
        : "최근 확인 기록 있음";
    } else {
      node.textContent = computed.inlineText;
    }
  }
}

/** 30일 보관 만료 필터 (client_mailbox.js fresh 규칙 계승) */
export function filterFreshMessages(messages, now = nowSeconds(), retentionDays = RETENTION_SECONDS / 86400) {
  if (!Array.isArray(messages)) return [];
  const cutoff = retentionDays === null ? -Infinity : now - retentionDays * 86400;
  return messages.filter((m) => Number.isFinite(m?.created_at) && m.created_at > cutoff);
}

/** 긴 글 접힘 기준: 8줄 초과 또는 360자 초과 */
export function isLongMessage(text) {
  if (typeof text !== "string") return false;
  const lines = text.split("\n").length;
  return lines > 8 || [...text].length > 360;
}

const URL_SPLIT = /(https?:\/\/[^\s<>()]+)/g;

function appendLinkedLine(container, plainSegment, cards) {
  const card = cards?.line(plainSegment);
  if (card) { container.appendChild(card); return; }
  let lastIdx = 0;
  for (const match of plainSegment.matchAll(URL_SPLIT)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) {
      container.appendChild(document.createTextNode(plainSegment.slice(lastIdx, idx)));
    }
    let rawUrl = match[0];
    let trailing = "";
    while (rawUrl.length > 8 && /[.,;:!?'"`]$/.test(rawUrl)) {
      trailing = rawUrl.slice(-1) + trailing;
      rawUrl = rawUrl.slice(0, -1);
    }
    let safeHref = null;
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        safeHref = parsed.href;
      }
    } catch {
      safeHref = null;
    }
    if (safeHref) {
      container.appendChild(
        cards?.link(rawUrl) || el(
          "a",
          { href: safeHref, target: "_blank", rel: "noopener noreferrer", text: rawUrl },
        ),
      );
    } else {
      container.appendChild(document.createTextNode(rawUrl));
    }
    if (trailing) container.appendChild(document.createTextNode(trailing));
    lastIdx = idx + match[0].length;
  }
  if (lastIdx < plainSegment.length) {
    container.appendChild(document.createTextNode(plainSegment.slice(lastIdx)));
  }
}

function appendLinkedText(container, text, cards) {
  for (const line of text.split(/(\n)/)) appendLinkedLine(container, line, cards);
}

/**
 * 본문을 코드 블록(``` ... ```)과 일반 텍스트(자동 링크 포함)로 안전하게 분리해 DOM 생성
 */
export function buildSafeMessageNodes(rawText, cards) {
  const text = String(rawText ?? "");
  const wrapper = el("div", { className: "msg-body" });
  const fenceRegex = /```(?:[^\n`]*)\n?([\s\S]*?)```/g;
  let cursor = 0;

  for (const match of text.matchAll(fenceRegex)) {
    const idx = match.index ?? 0;
    if (idx > cursor) {
      const before = text.slice(cursor, idx);
      const span = el("div");
      appendLinkedText(span, before, cards);
      wrapper.appendChild(span);
    }
    const codeBody = match[1].replace(/\n$/, "");
    wrapper.appendChild(el("pre", { className: "msg-code" }, el("code", { text: codeBody })));
    cursor = idx + match[0].length;
  }

  if (cursor < text.length) {
    const rest = text.slice(cursor);
    if (cursor === 0) {
      appendLinkedText(wrapper, rest, cards);
    } else {
      const span = el("div");
      appendLinkedText(span, rest, cards);
      wrapper.appendChild(span);
    }
  }
  return wrapper;
}
