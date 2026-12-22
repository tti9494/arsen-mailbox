// 20261205 (543 후속): 폰 8방향 이동 패드 회귀 테스트.
// - 첫 단추 누름(짧은 탭·길게 누름) 즉시 이동(>0)
// - 8방향(상/하/좌/우/4대각) 모두 기대 시점 벡터와 일치
// - setPointerCapture / releasePointerCapture 미지원·NotFoundError 환경에서 예외 0건
import { afterEach, expect, it, vi } from "vitest";
import {
  createMascot,
  mascotPad,
  PAD_MIN_STEP_MS,
  padToWorld,
  safeReleasePointerCapture,
  safeSetPointerCapture,
} from "../public/space/mascot-gait-cb69c4b5.js";
import { createSim } from "../public/space/office-sim.js";

const saved = {};
function stub(name, value) {
  if (!(name in saved)) saved[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
afterEach(() => {
  for (const [name, d] of Object.entries(saved)) {
    if (d) Object.defineProperty(globalThis, name, d);
    else delete globalThis[name];
    delete saved[name];
  }
  vi.useRealTimers();
});

function createFakeDom(captureMode = "throw") {
  class FakeNode {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.children = [];
      this.attrs = {};
      this.dataset = {};
      this.className = "";
      this.textContent = "";
      this.listeners = new Map();
      this._captured = new Set();
    }
    setAttribute(k, v) { this.attrs[k] = v; }
    getAttribute(k) { return this.attrs[k] ?? null; }
    appendChild(child) { this.children.push(child); return child; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
    dispatch(type, event = {}) {
      const e = { type, button: 0, pointerId: 1, detail: 1, preventDefault() {}, ...event };
      for (const fn of [...(this.listeners.get(type) || [])]) fn(e);
      return e;
    }
  }
  if (captureMode === "throw") {
    FakeNode.prototype.setPointerCapture = () => {
      const err = new Error("Failed to execute 'setPointerCapture' on 'Element': No active pointer with the given id is found.");
      err.name = "NotFoundError";
      throw err;
    };
    FakeNode.prototype.releasePointerCapture = () => {
      const err = new Error("Failed to execute 'releasePointerCapture' on 'Element': No active pointer with the given id is found.");
      err.name = "NotFoundError";
      throw err;
    };
    FakeNode.prototype.hasPointerCapture = () => true;
  } else if (captureMode === "ok") {
    FakeNode.prototype.setPointerCapture = function (id) { this._captured.add(id); };
    FakeNode.prototype.releasePointerCapture = function (id) { this._captured.delete(id); };
    FakeNode.prototype.hasPointerCapture = function (id) { return this._captured.has(id); };
  }
  // captureMode === "missing": setPointerCapture / releasePointerCapture omitted
  const winListeners = new Map();
  const win = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { winListeners.get(type)?.delete(fn); },
    dispatch(type, event = {}) {
      const e = { type, pointerId: 1, ...event };
      for (const fn of [...(winListeners.get(type) || [])]) fn(e);
    },
  };
  stub("Node", FakeNode);
  stub("document", {
    createElement: tag => new FakeNode(tag),
    createTextNode: text => { const n = new FakeNode("#text"); n.textContent = text; return n; },
  });
  stub("window", win);
  return { win };
}

const EXPECTED_8 = [
  ["왼쪽 위 방향으로 걷기", -1, -1],
  ["위 방향으로 걷기", 0, -1],
  ["오른쪽 위 방향으로 걷기", 1, -1],
  ["왼쪽 방향으로 걷기", -1, 0],
  ["오른쪽 방향으로 걷기", 1, 0],
  ["왼쪽 아래 방향으로 걷기", -1, 1],
  ["아래 방향으로 걷기", 0, 1],
  ["오른쪽 아래 방향으로 걷기", 1, 1],
];

it("first pad button moves > 0 on a short tap and survives NotFoundError without throwing", () => {
  vi.useFakeTimers({ now: 1000 });
  const { win } = createFakeDom("throw");
  const { nav } = createSim({ props: "library" });
  const yaw = -13 * Math.PI / 180;
  const mascot = createMascot("antenna");
  let held = null;
  const calls = [];
  const pad = mascotPad((dx, dy) => {
    calls.push([dx, dy]);
    held = dx || dy ? [dx, dy] : null;
  });
  const buttons = pad.children.filter(c => c.tagName === "BUTTON");
  expect(buttons).toHaveLength(8);

  // First button (왼쪽 위) quick tap (10ms) with throwing setPointerCapture
  const first = buttons[0];
  expect(first.getAttribute("aria-label")).toBe("왼쪽 위 방향으로 걷기");
  const from = [mascot.x, mascot.z];
  expect(() => first.dispatch("pointerdown", { pointerId: 7 })).not.toThrow();
  expect(calls.at(-1)).toEqual([-1, -1]);

  vi.advanceTimersByTime(10);
  expect(() => first.dispatch("pointerup", { pointerId: 7 })).not.toThrow();
  // Quick tap must remain active until PAD_MIN_STEP_MS so the character takes a visible step
  expect(held).toEqual([-1, -1]);
  const [wx, wz] = padToWorld(held[0], held[1], yaw);
  for (let i = 0; i < 4; i++) mascot.drive(nav, wx, wz, 0.05);
  expect(Math.hypot(mascot.x - from[0], mascot.z - from[1])).toBeGreaterThan(0.3);

  vi.advanceTimersByTime(PAD_MIN_STEP_MS);
  expect(held).toBeNull();
  expect(calls.at(-1)).toEqual([0, 0]);
  // Window blur after release does not throw
  expect(() => win.dispatch("blur")).not.toThrow();
});

it("all 8 pad buttons match expected screen-projected world vectors and move > 0", () => {
  vi.useFakeTimers({ now: 5000 });
  createFakeDom("missing");
  const { nav } = createSim({ props: "library" });
  const yaw = -13 * Math.PI / 180;
  const right = [Math.cos(yaw), -Math.sin(yaw)];
  const down = [Math.sin(yaw), Math.cos(yaw)];

  let held = null;
  const pad = mascotPad((dx, dy) => { held = dx || dy ? [dx, dy] : null; });
  const buttons = pad.children.filter(c => c.tagName === "BUTTON");
  expect(buttons.map(b => b.getAttribute("aria-label"))).toEqual(EXPECTED_8.map(([l]) => l));

  for (const [i, [label, ex, ey]] of EXPECTED_8.entries()) {
    const mascot = createMascot("antenna");
    const from = [mascot.x, mascot.z];
    expect(() => buttons[i].dispatch("pointerdown", { pointerId: i + 1 })).not.toThrow();
    expect(held, label).toEqual([ex, ey]);
    const [wx, wz] = padToWorld(held[0], held[1], yaw);
    const expectedX = ex * right[0] + ey * down[0];
    const expectedZ = ex * right[1] + ey * down[1];
    expect(wx).toBeCloseTo(expectedX, 6);
    expect(wz).toBeCloseTo(expectedZ, 6);

    for (let f = 0; f < 6; f++) mascot.drive(nav, wx, wz, 0.05);
    const dx = mascot.x - from[0], dz = mascot.z - from[1];
    const dist = Math.hypot(dx, dz);
    expect(dist, label).toBeGreaterThan(0.5);
    const expLen = Math.hypot(expectedX, expectedZ);
    const cosine = (dx * expectedX + dz * expectedZ) / (dist * expLen);
    expect(cosine, label).toBeGreaterThan(0.99);

    vi.advanceTimersByTime(PAD_MIN_STEP_MS + 50);
    buttons[i].dispatch("pointerup", { pointerId: i + 1 });
    expect(held, label).toBeNull();
  }
});

it("safe capture guards swallow NotFoundError and window pointerup/blur releases cleanly", () => {
  vi.useFakeTimers({ now: 2000 });
  const { win } = createFakeDom("throw");
  let held = null;
  const pad = mascotPad((dx, dy) => { held = dx || dy ? [dx, dy] : null; });
  const buttons = pad.children.filter(c => c.tagName === "BUTTON");

  expect(safeSetPointerCapture(buttons[0], 1)).toBe(false);
  expect(safeReleasePointerCapture(buttons[0], 1)).toBe(false);
  expect(safeSetPointerCapture(null, 1)).toBe(false);
  expect(safeSetPointerCapture(buttons[0], NaN)).toBe(false);

  // Press button 1, then release via window pointerup (simulating release outside button when capture failed)
  buttons[1].dispatch("pointerdown", { pointerId: 9 });
  expect(held).toEqual([0, -1]);
  vi.advanceTimersByTime(300);
  win.dispatch("pointerup", { pointerId: 9 });
  expect(held).toBeNull();

  // Press button 2 briefly, switch immediately to button 4 before tap timer expires — button 4 stays active
  buttons[2].dispatch("pointerdown", { pointerId: 10 });
  vi.advanceTimersByTime(20);
  buttons[2].dispatch("pointerup", { pointerId: 10 });
  buttons[4].dispatch("pointerdown", { pointerId: 11 });
  expect(held).toEqual([1, 0]);
  vi.advanceTimersByTime(PAD_MIN_STEP_MS + 50);
  expect(held).toEqual([1, 0]);
  win.dispatch("blur");
  expect(held).toBeNull();
});

it("long pointer hold (>500ms) followed by click does not double-step, while keyboard and synthetic clicks still step", () => {
  vi.useFakeTimers({ now: 10000 });
  createFakeDom("ok");
  const calls = [];
  const pad = mascotPad((dx, dy) => calls.push([dx, dy]));
  const buttons = pad.children.filter(c => c.tagName === "BUTTON");
  const up = buttons[1]; // [0, -1]

  // B1 regression: pointerdown(t=0) -> pointerup(t=900) -> click{detail:1}(t=900) must NOT trigger a second step.
  up.dispatch("pointerdown", { pointerId: 3 });
  expect(calls).toEqual([[0, -1]]);
  vi.advanceTimersByTime(900);
  up.dispatch("pointerup", { pointerId: 3 });
  expect(calls).toEqual([[0, -1], [0, 0]]);
  up.dispatch("click", { detail: 1 });
  expect(calls).toEqual([[0, -1], [0, 0]]);
  vi.advanceTimersByTime(PAD_MIN_STEP_MS + 50);
  expect(calls).toEqual([[0, -1], [0, 0]]);

  // Keyboard click (Enter/Space, detail: 0) still steps once and stops after PAD_MIN_STEP_MS.
  calls.length = 0;
  up.dispatch("click", { detail: 0 });
  expect(calls).toEqual([[0, -1]]);
  vi.advanceTimersByTime(PAD_MIN_STEP_MS);
  expect(calls).toEqual([[0, -1], [0, 0]]);

  // Synthetic click (detail: 1) with no preceding pointerdown still steps once and stops after PAD_MIN_STEP_MS.
  calls.length = 0;
  up.dispatch("click", { detail: 1 });
  expect(calls).toEqual([[0, -1]]);
  vi.advanceTimersByTime(PAD_MIN_STEP_MS);
  expect(calls).toEqual([[0, -1], [0, 0]]);
});
