import { expect, it } from "vitest";
import { createNav, createSim, officeSpots } from "../public/space/office-sim.js";

const seeded = seed => () => {
  seed = seed + 0x6D2B79F5 | 0;
  let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
};
const people = Array.from({ length: 20 }, (_, slot) => ({ id: "a" + slot, slot }));
function office(props, seed = 7) {
  const sim = createSim({ props, random: seeded(seed) });
  sim.sync(people);
  for (const person of people) sim.setStatus(person.id, { on: true, state: "waiting" });
  return sim;
}
function run(sim, seconds, each) {
  for (let t = 0; t < seconds; t += .05) { sim.update(.05); each?.(); }
}
// A straight stretch may clip the corner of a blocked cell by a few centimetres; further off the floor is a fault.
function offFloor(sim, actor) {
  const [x, z] = sim.nav.nearest(actor.x, actor.z);
  return Math.hypot(x - actor.x, z - actor.z);
}

it("joins every desk and rest spot by a walkable route in each room theme", () => {
  for (const props of ["library", "blossom", "neon", "blocks", "grove", undefined]) {
    const sim = createSim({ props }), nav = sim.nav;
    expect(sim.spots.length).toBe(officeSpots().length);
    for (const spot of sim.spots) {
      expect(spot.door, props + " " + spot.id).toBeTruthy();
      expect(nav.free(...spot.door), props + " " + spot.id).toBe(true);
      expect(Math.hypot(spot.door[0] - spot.x, spot.door[1] - spot.z), props + " " + spot.id).toBeLessThan(1.1);
    }
    const starts = [sim.spots[0], sim.spots[19], sim.spots[12]];
    for (const from of starts) {
      for (const to of sim.spots) {
        const route = nav.path(...from.door, ...to.door);
        expect(route, props + " " + from.id + "→" + to.id).toBeTruthy();
        for (let i = 1; i < route.length; i++) expect(nav.clear(...route[i - 1], ...route[i])).toBe(true);
      }
    }
  }
});

it("keeps one assistant per seat and keeps walkers on open floor while waiting assistants take breaks", () => {
  const sim = office("library");
  let away = 0, most = 0;
  run(sim, 240, () => {
    const held = new Set();
    let out = 0;
    for (const actor of sim.actors.values()) {
      if (actor.phase === "walk") expect(offFloor(sim, actor)).toBeLessThan(.12);
      if (actor.at) { expect(held.has(actor.at.id)).toBe(false); held.add(actor.at.id); }
      if (actor.target !== actor.home || actor.at !== actor.home) out++;
    }
    away += out; most = Math.max(most, out);
  });
  expect(away).toBeGreaterThan(0);
  expect(most).toBeLessThanOrEqual(5);
  expect([...sim.actors.values()].some(a => a.at && a.at !== a.home || a.phase === "walk")).toBe(true);
});

it("brings a called or answering assistant back to its own desk, seated, and leaves a switched-off one there", () => {
  const sim = office("library", 11);
  run(sim, 60);
  expect([...sim.actors.values()].some(a => a.target !== a.home)).toBe(true);
  for (const person of people) sim.setStatus(person.id, { on: true, state: person.slot % 2 ? "working" : "called" });
  run(sim, 45);
  for (const actor of sim.actors.values()) {
    expect(actor.phase, actor.id).toBe("seated");
    expect(actor.at, actor.id).toBe(actor.home);
    expect([actor.x, actor.z]).toEqual([actor.home.x, actor.home.z]);
    expect(sim.place(actor.id)).toBe("자리 " + (actor.home.slot + 1));
  }
  for (const person of people) sim.setStatus(person.id, { on: person.slot > 3, state: "waiting" });
  run(sim, 200);
  for (const person of people.slice(0, 4)) expect(sim.actors.get(person.id).at).toBe(sim.actors.get(person.id).home);
  expect([...sim.actors.values()].filter(a => a.target !== a.home).length).toBeGreaterThan(0);
});

it("follows a roster or theme change without losing an assistant's seat", () => {
  const sim = office("library", 3);
  run(sim, 30);
  sim.setProps("blocks");
  run(sim, 2);
  run(sim, 30, () => {
    for (const actor of sim.actors.values()) if (actor.phase === "walk") expect(offFloor(sim, actor)).toBeLessThan(.12);
  });
  sim.sync(people.slice(0, 5).concat({ id: "new", slot: 9 }));
  expect(sim.actors.size).toBe(6);
  expect(sim.actors.get("new").at.id).toBe("desk-9");
  expect(sim.spots.filter(s => s.holder).every(s => sim.actors.has(s.holder))).toBe(true);
  expect(createNav("blocks").free(2.2, 2.8)).toBe(true);
});

it("turns at the meeting chair before lowering, works at home, then rises for the next visit", () => {
  const sim=createSim({random:()=>.6}), id="fox";
  sim.sync([{id,slot:17}]);sim.setStatus(id,{on:true,state:"waiting"});
  const actor=sim.actors.get(id);
  expect(sim.visit(id,"meet-9")).toBe(true);
  const until=check=>{for(let i=0;i<2000&&!check();i++)sim.update(.025);expect(check()).toBe(true);};
  until(()=>actor.phase==="sit");
  const start=actor.yaw;run(sim,.16);
  expect(actor.sit).toBe(0);
  expect(actor.yaw).not.toBe(start);
  until(()=>actor.at?.id==="meet-9");
  sim.setStatus(id,{on:true,state:"working"});
  until(()=>actor.at===actor.home && actor.phase==="seated");
  expect(actor.sit).toBe(1);
  sim.setStatus(id,{on:true,state:"waiting"});
  expect(sim.visit(id,"meet-9")).toBe(true);
  expect(actor.phase).toBe("rise");
});
