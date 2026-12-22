import { expect, it } from "vitest";
import { createMascot, invitationAvatars, mascotWalkRow } from "../public/space/mascot.js";
import { createSim } from "../public/space/office-sim.js";
import { facing } from "../public/space/sprites.js";

const steps = [[0,1],[1,1],[1,0],[1,-1],[0,-1],[-1,-1],[-1,0],[-1,1]];

it("allows each invited character and preserves the classic mascot for earlier room settings", () => {
  const mascot = createMascot("old-id");
  expect(mascot.avatar).toBe("");
  expect(mascot.move(null, 1, 0)).toBe(false);
  for (const [id] of invitationAvatars) {
    mascot.choose(id);
    expect(mascot.avatar).toBe(id);
  }
  mascot.choose("../invalid");
  expect(mascot.avatar).toBe(invitationAvatars.at(-1)[0]);
  mascot.choose("");
  expect([mascot.avatar, mascot.x, mascot.z]).toEqual(["", -8.1, 6.9]);
});

it("starts in a walkable area for all eight directions and stops on the projected ground", () => {
  for (const props of ["library", "blossom", "neon", "blocks", "grove"]) {
    const { nav } = createSim({ props });
    for (const [column, [dx, dz]] of steps.entries()) {
      const mascot = createMascot("apple"), from = [mascot.x, mascot.z];
      expect(mascot.move(nav, dx, dz)).toBe(true);
      const beats = new Set();
      for (let i = 0; i < 18; i++) { mascot.advance(nav, .05); beats.add(mascotWalkRow(mascot)); }
      expect([...beats]).toEqual([0, 1, 2, 3]);
      expect(facing(mascot.dx, mascot.dz)).toBe(column);
      expect(Math.hypot(mascot.x - from[0], mascot.z - from[1])).toBeCloseTo(1.15, 5);
      mascot.advance(nav, .05);
      expect(mascot.walking).toBe(false);
      expect(mascotWalkRow(mascot)).toBe(4);
      expect(nav.free(mascot.x, mascot.z)).toBe(true);
    }
  }
  const mascot = createMascot("apple");
  expect(mascot.move({ free: () => true, clear: () => false }, 1, 0)).toBe(false);
  expect(mascot.walking).toBe(false);
  const { nav } = createSim();
  expect(mascot.move(nav, -1, 0, true)).toBe(true);
  expect(facing(mascot.dx, mascot.dz)).toBe(6);
  expect(mascotWalkRow(mascot)).toBe(4);
});
