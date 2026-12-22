import { expect, it, vi } from "vitest";
import { applyTheme, getThemeMode, initTheme } from "../public/js/theme.js";

it("keeps paper light on a dark system and preserves subsequent dark and system choices", () => {
  const attributes = new Map();
  const storage = new Map([["arsen.mailbox.v2.theme", "paper"]]);
  const root = {
    toggleAttribute: (k, show) => show ? attributes.set(k, "") : attributes.delete(k),
    setAttribute: (k, v) => attributes.set(k, v),
    removeAttribute: k => attributes.delete(k),
  };
  const meta = { setAttribute: vi.fn() };
  vi.stubGlobal("document", { documentElement: root, querySelector: () => meta });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => "" }));
  vi.stubGlobal("window", { localStorage: { getItem: k => storage.get(k), setItem: (k,v) => storage.set(k,v) },
    matchMedia: () => ({ matches: true, addEventListener() {} }) });
  try {
    initTheme();
    expect(getThemeMode()).toBe("paper");
    expect(attributes.get("data-theme")).toBe("light");
    expect(attributes.has("data-paper")).toBe(true);
    expect(meta.setAttribute).toHaveBeenLastCalledWith("content", "#F6F4EF");
    applyTheme("dark");
    initTheme();
    expect(getThemeMode()).toBe("dark");
    expect(attributes.has("data-paper")).toBe(false);
    expect(attributes.get("data-theme")).toBe("dark");
    applyTheme("system");
    expect(attributes.has("data-theme")).toBe(false);
    expect(meta.setAttribute).toHaveBeenLastCalledWith("content", "#15171A");
  } finally { vi.unstubAllGlobals(); }
});
