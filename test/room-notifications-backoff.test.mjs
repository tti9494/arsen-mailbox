// 20261205: 보지 않는 방의 알림 확인이 하루 종일 30초마다 돌아 공간 사용량을 채우던 문제. 변화가 없으면 간격을 늘린다.
import { afterEach, expect, it, vi } from "vitest";
import { noticeDelay, NOTICE_CURSOR_MS, roomNotifications } from "../public/js/room-notifications.js";

it("doubles the wait while nothing changes, with a lower ceiling when alerts are delivered", () => {
  expect([0, 1, 2, 3, 4, 9].map(q => noticeDelay(q, false))).toEqual([30000, 60000, 120000, 240000, 300000, 300000]);
  expect([0, 1, 2, 3].map(q => noticeDelay(q, true))).toEqual([30000, 60000, 120000, 120000]);
  expect(NOTICE_CURSOR_MS).toBeGreaterThan(noticeDelay(99, false));
});

const saved = {};
function stub(name, value) {
  saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
afterEach(() => {
  for (const [name, d] of Object.entries(saved)) d ? Object.defineProperty(globalThis, name, d) : delete globalThis[name];
  vi.useRealTimers();
});

async function background(alerts) {
  vi.useFakeTimers({ now: 1_800_000_000_000 });
  let tick;
  const store = new Map(alerts ? [["arsen.mailbox.v2.notices.r1.me.mode", "all"]] : []);
  stub("window", { setInterval: fn => { tick = fn; }, addEventListener() {},
    Notification: alerts ? { permission: "granted" } : undefined });
  stub("document", { title: "우편함", hidden: true, hasFocus: () => false, addEventListener() {} });
  stub("navigator", { onLine: true });
  stub("localStorage", { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
  const reads = [];
  let next = 10;
  const context = { room: "r1", me: "me", chat: true, others: 0, latest: 10,
    read: async since => { reads.push({ at: Date.now(), since }); return { room: "방", next, unread: 0, events: [] }; },
    denied() {}, readOther() {} };
  roomNotifications(() => context);
  const run = async minutes => {
    for (let t = 0; t < minutes * 2; t++) { await vi.advanceTimersByTimeAsync(30000); await tick(); }
  };
  return { reads, run, bump: () => { next += 1; } };
}

it("a quiet background room is checked about 12 times an hour instead of 120", async () => {
  const { reads, run } = await background(false);
  await run(60);
  expect(reads.length).toBeLessThanOrEqual(16);
  expect(reads.length).toBeGreaterThanOrEqual(10);
  const gaps = reads.slice(1).map((r, i) => r.at - reads[i].at);
  expect(Math.max(...gaps)).toBeLessThanOrEqual(300000);
});

it("a new message brings the room back to 30 s checks, and alerts keep their cursor across the longest wait", async () => {
  const { reads, run, bump } = await background(true);
  await run(10);
  const before = reads.length;
  expect(before).toBeLessThan(10);
  bump();
  await run(4);
  const after = reads.slice(before);
  // The first check after the backed-off wait sees the change; the next one follows 30 s later, not 2 min.
  expect(after[0].at - reads[before - 1].at).toBeLessThanOrEqual(120000);
  expect(after[1].at - after[0].at).toBe(30000);
  // Every check after the first carries the cursor, so arrivals during a long wait are still delivered.
  expect(reads.slice(1).every(r => r.since !== null)).toBe(true);
});
