import { el, icon, installModalFocusTrap } from "./dom.js?v=2.3.0";

const NEWS_PATH = "/whats-new.json";
const CHANGELOG = "/community#releases-title";
const STORAGE_KEY = "arsen-mailbox-whats-new";
const EMPTY_PREFERENCE = { seen: [], mutedOn: "", urgentShown: [] };
const isLine = (line, max) => typeof line === "string" && line.trim().length > 0 &&
  line.length <= max && !/[\r\n]/u.test(line);
const isId = (id) => typeof id === "string" && /^[a-z0-9][a-z0-9.-]{0,63}$/.test(id);

export function validateNews(value) {
  if (!Array.isArray(value) || !value.length || value.length > 20) return [];
  const ids = new Set();
  for (const item of value) {
    if (!item || !isId(item.id) || ids.has(item.id) || !isLine(item.title, 100) ||
        typeof item.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(item.date) ||
        !Array.isArray(item.lines) || item.lines.length < 2 || item.lines.length > 4 ||
        !item.lines.every((line) => isLine(line, 240))) return [];
    const date = new Date(`${item.date}T00:00:00Z`);
    if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== item.date) return [];
    if (item.version !== undefined && (typeof item.version !== "string" || !/^v\d+(?:\.\d+){1,2}$/.test(item.version))) return [];
    if (item.urgent !== undefined && (typeof item.urgent !== "boolean" || item.version !== undefined)) return [];
    ids.add(item.id);
  }
  return [...value].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
}

export async function loadNews(fetcher = fetch) {
  try {
    const response = await fetcher(NEWS_PATH, { cache: "no-store", credentials: "omit", mode: "same-origin", redirect: "error" });
    return response.ok ? validateNews(await response.json()) : [];
  } catch {
    return [];
  }
}

export function localDay(now = new Date()) {
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}

export function readNewsPreference(storage) {
  try {
    const value = JSON.parse(storage.getItem(STORAGE_KEY) ?? "null");
    return { seen: Array.isArray(value?.seen) ? value.seen.filter(isId).slice(0, 20) : [],
      mutedOn: typeof value?.mutedOn === "string" ? value.mutedOn : "",
      urgentShown: Array.isArray(value?.urgentShown) ? value.urgentShown.filter(isId).slice(0, 20) : [] };
  } catch {
    return null;
  }
}

function writeNewsPreference(storage, preference) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(preference));
    return true;
  } catch {
    return false;
  }
}

function muteNews(preference, items, today) {
  const previous = preference.mutedOn === today ? preference.urgentShown : [];
  const displayed = items.filter((item) => item.urgent === true).map(({ id }) => id);
  return { ...preference, mutedOn: today, urgentShown: [...new Set([...displayed, ...previous])].slice(0, 20) };
}

export function saveNewsPreference(storage, preference, items, action, today = localDay()) {
  const next = action === "confirm"
    ? { ...preference, seen: [...new Set([...items.map(({ id }) => id), ...preference.seen])].slice(0, 20) }
    : muteNews(preference, items, today);
  writeNewsPreference(storage, next);
  return next;
}

export function hasUnseenNews(items, preference, muted = false) {
  return items.some((item) => !preference.seen.includes(item.id) &&
    (!muted || item.urgent === true && !preference.urgentShown.includes(item.id)));
}

function newsEntry(item) {
  const label = item.version ?? (item.urgent ? "긴급 공지" : "공지");
  return el("article", { className: "whats-new-entry" },
    el("p", { className: "field-hint", text: `${label} · ${item.date}` }),
    el("h3", { text: item.title }),
    el("ul", null, ...item.lines.map((line) => el("li", { text: line }))),
  );
}

export function createWhatsNew(sheets, sheetRoot) {
  let storage;
  try { storage = window.localStorage; } catch { /* Storage is optional. */ }
  let preference = EMPTY_PREFERENCE;
  let loading;
  let opened = false;

  function updateButton(button, items) {
    const unseen = hasUnseenNews(items, preference);
    button.dataset.unseen = String(unseen);
    button.setAttribute("aria-label", unseen ? "새 소식 (읽지 않은 항목 있음)" : "새 소식");
  }

  function open(items, trigger) {
    opened = true;
    let removeFocusTrap;
    sheets.openSheet({
      title: "새 소식",
      trigger,
      onDispose() {
        removeFocusTrap?.();
        if (trigger.getClientRects().length) return;
        // The room bootstrap can replace its header while the sheet is open.
        queueMicrotask(() => {
          if (!sheetRoot.childElementCount) {
            [...document.querySelectorAll(".whats-new-trigger")].find((button) => button.getClientRects().length)?.focus();
          }
        });
      },
      buildBody(body, close) {
        removeFocusTrap = installModalFocusTrap(body.closest(".sheet-panel"));
        const action = (choice) => {
          preference = saveNewsPreference(storage, readNewsPreference(storage) ?? preference, items, choice);
          document.querySelectorAll(".whats-new-trigger").forEach((button) => updateButton(button, items));
          close();
        };
        body.append(el("div", { className: "doc-list whats-new-list" },
          ...items.map(newsEntry),
          el("a", { className: "link-nav", href: CHANGELOG, target: "_blank", rel: "noopener noreferrer" }, "변경 기록 전체 보기"),
          // 닫는 단추는 목록 맨 아래에 붙여 둔다(스크롤해도 보인다).
          el("div", { className: "action-row whats-new-actions" },
            el("button", { type: "button", className: "btn btn-primary", onClick: () => action("confirm") }, "확인"),
            el("button", { type: "button", className: "btn", onClick: () => action("mute") }, "오늘 하루 안 보기"),
          ),
        ));
      },
    });
  }

  return function buildButton({ className = "", auto = true } = {}) {
    const button = el("button", { type: "button", className: `icon-btn whats-new-trigger ${className}`, hidden: true,
      title: "새 소식", "aria-label": "새 소식", "aria-haspopup": "dialog" },
    icon("mail", "icon-sm"), el("span", { className: "whats-new-label", text: "새 소식" }));
    loading ??= loadNews();
    loading.then((items) => {
      if (!items.length || !button.isConnected) return;
      const stored = readNewsPreference(storage);
      if (stored) preference = stored;
      updateButton(button, items);
      button.hidden = false;
      button.addEventListener("click", () => open(items, button));
      const focus = document.activeElement;
      const today = localDay();
      const muted = preference.mutedOn === today;
      if (!auto || opened || !stored || document.hidden || !button.getClientRects().length ||
          sheetRoot.childElementCount || document.querySelector("dialog[open]") ||
          focus?.closest("input, textarea, select, [contenteditable=true]") || document.getElementById("composer-textarea")?.value ||
          !hasUnseenNews(items, preference, muted)) return;
      // Record the one-time bypass before opening, including when dismissed with Esc.
      const next = muted ? muteNews(preference, items, today) : preference;
      if (!writeNewsPreference(storage, next)) return;
      preference = next;
      open(items, focus && focus !== document.body ? focus : button);
    });
    return button;
  };
}
