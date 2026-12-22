// 화면 테마 제어기 (비민감 UI 설정만 localStorage 보관)

const THEME_STORAGE_KEY = "arsen.mailbox.v2.theme";
const VALID_MODES = ["system", "light", "paper", "dark"];

let currentMode = "system";
const listeners = new Set();

function readStoredMode() {
  try {
    const v = window.localStorage.getItem(THEME_STORAGE_KEY);
    return VALID_MODES.includes(v) ? v : "system";
  } catch {
    return "system";
  }
}

function effectiveDark(mode) {
  if (mode === "dark") return true;
  if (mode === "light" || mode === "paper") return false;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function syncMetaThemeColor(mode) {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    const cs = getComputedStyle(document.documentElement);
    const accent = cs.getPropertyValue("--accent").trim() || "#2F5D62";
    const bg = cs.getPropertyValue("--bg").trim() || "#15171A";
    const lightColor = mode === "paper" ? (cs.getPropertyValue("--bg").trim() || "#F6F4EF") : accent;
    meta.setAttribute("content", effectiveDark(mode) ? bg : lightColor);
  }
}

export function applyTheme(mode, persist = true) {
  const next = VALID_MODES.includes(mode) ? mode : "system";
  currentMode = next;
  const root = document.documentElement;
  root.toggleAttribute("data-paper", next === "paper");
  if (next !== "system") {
    root.setAttribute("data-theme", next === "paper" ? "light" : next);
  } else {
    root.removeAttribute("data-theme");
  }
  syncMetaThemeColor(next);
  if (persist) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      /* ignore */
    }
  }
  for (const fn of listeners) fn(next);
}

export function getThemeMode() {
  return currentMode;
}

export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function initTheme() {
  applyTheme(readStoredMode(), false);
  if (window.matchMedia) {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener?.("change", () => {
      if (currentMode === "system") syncMetaThemeColor("system");
    });
  }
}
