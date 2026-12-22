import { afterEach, expect, it, vi } from "vitest";
import { floorPlan } from "../public/space/plan.js";

function mountPlan() {
  let writes = 0, now = 0, nextFrame = 0, resized;
  const pending = new Map();
  class Element {
    children = [];
    dataset = {};
    isConnected = true;
    clientWidth = 500;
    clientHeight = 600;
    style = new Proxy({}, { set(target, property, value) {
      writes++;
      return Reflect.set(target, property, value);
    } });
    addEventListener() {}
    getAttribute(key) { return this[key]; }
    setAttribute(key, value) { this[key] = value; }
    contains() { return false; }
    append(...nodes) { this.children.push(...nodes); }
    appendChild(node) { this.append(node); }
    replaceChildren(...nodes) { this.children = nodes; }
  }
  const document = Object.assign(new EventTarget(), {
    hidden: false, head: new Element(), querySelector: () => null, createElement: () => new Element(),
  });
  vi.stubGlobal("document", document);
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  vi.stubGlobal("Node", Element);
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("fetch", async () => ({ ok: false }));
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback) { resized = callback; }
    observe() {}
    disconnect() { resized = undefined; }
  });
  vi.stubGlobal("requestAnimationFrame", callback => { pending.set(++nextFrame, callback); return nextFrame; });
  vi.stubGlobal("cancelAnimationFrame", frame => pending.delete(frame));
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(Math, "random").mockReturnValue(.25);
  const root = new Element(), plan = floorPlan(root, () => {});
  const [map] = root.children, [mascot] = map.children[2].children;
  return {
    document, root, map, mascot, pending,
    writes: () => writes,
    resize: () => resized?.(),
    render: (view = "map") => plan.render({ view, page: 0, people: [], speakers: [] }),
    dispose: plan.dispose,
    advance(frames = 1) {
      for (let i = 0; i < frames; i++) {
        now += 1000 / 60;
        const callbacks = [...pending.values()];
        pending.clear();
        callbacks.forEach(callback => callback(now));
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("stops the mascot immediately on entering a meeting and keeps its position for a minute", () => {
  const qa = mountPlan();
  const standing = () => qa.mascot.children[0].style.backgroundPosition.endsWith(" 100%");
  try {
    qa.render();
    qa.advance(210);
    expect(standing()).toBe(false);
    qa.render("meeting");
    const position = qa.mascot.style.transform;
    expect(standing()).toBe(true);
    qa.advance(3600);
    expect(qa.mascot.style.transform).toBe(position);
    expect(standing()).toBe(true);
    qa.render();
    qa.advance();
    expect(standing()).toBe(false);
  } finally { qa.dispose(); }
});

it("pauses a CSS-hidden 2D map and a background tab, then starts exactly one loop on return", () => {
  const qa = mountPlan();
  const visibility = hidden => {
    qa.document.hidden = hidden;
    qa.document.dispatchEvent(new Event("visibilitychange"));
  };
  try {
    qa.render();
    expect(qa.pending.size).toBe(1);
    // The live 3D fullscreen CSS gives the map no layout box, without setting root.hidden.
    qa.map.clientWidth = qa.map.clientHeight = 0;
    expect(qa.root.hidden).toBeUndefined();
    qa.resize();
    const hiddenWrites = qa.writes();
    qa.render("meeting");
    qa.advance(120);
    expect(qa.pending.size).toBe(0);
    expect(qa.writes()).toBe(hiddenWrites);
    qa.map.clientWidth = 500;
    qa.map.clientHeight = 600;
    qa.resize();
    qa.resize();
    qa.render();
    expect(qa.pending.size).toBe(1);
    qa.advance(120);
    expect(qa.pending.size).toBe(1);
    expect(qa.writes()).toBeGreaterThan(hiddenWrites);
    visibility(true);
    const backgroundWrites = qa.writes();
    qa.resize();
    qa.advance(120);
    expect(qa.pending.size).toBe(0);
    expect(qa.writes()).toBe(backgroundWrites);
    visibility(false);
    qa.resize();
    expect(qa.pending.size).toBe(1);
  } finally { qa.dispose(); }
  qa.resize();
  visibility(false);
  qa.render();
  expect(qa.pending.size).toBe(0);
});
