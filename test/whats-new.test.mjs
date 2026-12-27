import { expect, it } from "vitest";
import { hasUnseenNews, loadNews, localDay, readNewsPreference, saveNewsPreference, validateNews } from "../public/js/whats-new.js";
import status from "../public/community-data.json";
import feed from "../public/whats-new.json";

const item = (id, date = "2026-11-22") => ({ id, date, version: "v2.4.0", title: "안내", lines: ["첫 줄", "둘째 줄"] });

it("ignores absent, inaccessible and invalid news without authenticating the request", async () => {
  expect(await loadNews(async (url, options) => {
    expect(url).toBe("/whats-new.json");
    expect(options).toMatchObject({ mode: "same-origin", redirect: "error", credentials: "omit" });
    return new Response(null, { status: 404 });
  })).toEqual([]);
  expect(await loadNews(async () => { throw new Error("offline"); })).toEqual([]);
  expect(await loadNews(async () => new Response("{"))).toEqual([]);
  for (const entry of [{ ...item("new"), date: "2026-02-30" }, { ...item("new"), lines: ["한 줄"] },
    { ...item("new"), urgent: true }, { ...item("new"), title: "" }]) {
    expect(validateNews([item("other"), entry])).toEqual([]);
  }
  expect(validateNews([item("same"), item("same")])).toEqual([]);
});

it("keeps newest five items in feed order for ties and preserves text literally", () => {
  const literal = { ...item("markup"), title: '<img src=x onerror="failure">', lines: ["<b>한 줄</b>", "둘째 줄"] };
  expect(validateNews([item("old", "2026-11-21"), literal, item("later"), item("three"), item("four"), item("five")]))
    .toEqual([literal, item("later"), item("three"), item("four"), item("five")]);
});

it("remembers confirmed ids and hides regular announcements only until local midnight", () => {
  let persisted;
  const storage = { getItem: () => persisted, setItem: (_key, value) => { persisted = value; } };
  const first = item("first"), later = item("later");
  const seen = saveNewsPreference(storage, readNewsPreference(storage), [first], "confirm");
  expect(hasUnseenNews([first], readNewsPreference(storage))).toBe(false);
  const today = localDay(new Date(2026, 10, 22, 23, 59));
  const tomorrow = localDay(new Date(2026, 10, 23, 0, 0));
  const muted = saveNewsPreference(storage, seen, [later], "mute", today);
  expect(readNewsPreference(storage)).toEqual(muted);
  expect(hasUnseenNews([first, later], muted)).toBe(true);
  expect(hasUnseenNews([later], muted, muted.mutedOn === today)).toBe(false);
  expect(hasUnseenNews([later], muted, muted.mutedOn === tomorrow)).toBe(true);
  const { version, ...notice } = item("notice");
  expect(hasUnseenNews(validateNews([notice]), muted, true)).toBe(false);
  expect(hasUnseenNews(validateNews([{ ...notice, urgent: true }]), muted, true)).toBe(true);
});

it("keeps muted urgent notices unread and allows each new urgent notice through once that day", () => {
  let persisted;
  const storage = { getItem: () => persisted, setItem: (_key, value) => { persisted = value; } };
  const { version, ...notice } = item("first-urgent");
  const first = { ...notice, urgent: true };
  const second = { ...first, id: "second-urgent" };
  const today = "2026-11-22";
  saveNewsPreference(storage, readNewsPreference(storage), [first, item("regular")], "mute", today);
  const muted = readNewsPreference(storage);
  expect(hasUnseenNews([first], muted, true)).toBe(false);
  expect(hasUnseenNews([first], muted)).toBe(true);
  expect(hasUnseenNews([second], muted, true)).toBe(true);
  saveNewsPreference(storage, muted, [second], "mute", today);
  expect(hasUnseenNews([first, second], readNewsPreference(storage), true)).toBe(false);
  saveNewsPreference(storage, readNewsPreference(storage), [second], "mute", "2026-11-23");
  expect(hasUnseenNews([first], readNewsPreference(storage), true)).toBe(true);
});

it("handles denied and unwritable local storage", () => {
  const denied = { getItem: () => { throw new Error("denied"); } };
  expect(readNewsPreference(denied)).toBeNull();
  expect(saveNewsPreference(denied, { seen: [], mutedOn: "" }, [item("new")], "confirm").seen).toEqual(["new"]);
});

it("ships a valid feed in display order that lists only releases published on the status page", () => {
  // The page shows the newest five; the file may keep up to twenty.
  expect(validateNews(feed)).toEqual(feed.slice(0, 5));
  for (const { version, date } of feed.filter((entry) => entry.version)) {
    expect(status.releases).toContainEqual(expect.objectContaining({ version, date }));
  }
});
