import { expect, it } from "vitest";
import { avatarFor, avatars, createWalker, directions, facing, spriteSize } from "../public/space/sprites.js";

const turn = degrees => [Math.sin(degrees * Math.PI / 180), Math.cos(degrees * Math.PI / 180)];

it("maps a screen heading to the sheet column of that direction", () => {
  expect(directions).toEqual(["down", "downRight", "right", "upRight", "up", "upLeft", "left", "downLeft"]);
  for (let column = 0; column < 8; column++) expect(facing(...turn(column * 45))).toBe(column);
  expect(facing(0, 1)).toBe(0);
  expect(facing(1, 0)).toBe(2);
  expect(facing(0, -1)).toBe(4);
  expect(facing(-1, 0)).toBe(6);
  expect(facing(...turn(-10))).toBe(0);
});

it("keeps the column along a sector edge and changes once the heading is clearly in the next sector", () => {
  expect(facing(...turn(24), 0)).toBe(0);
  expect(facing(...turn(29), 0)).toBe(0);
  expect(facing(...turn(31), 0)).toBe(1);
  expect(facing(...turn(16), 1)).toBe(1);
  expect(facing(...turn(13), 1)).toBe(0);
  expect(facing(...turn(-28), 0)).toBe(0);
  expect(facing(...turn(-32), 0)).toBe(7);
  expect(facing(...turn(332), 7)).toBe(7);
});

it("draws the 64px cell at whole multiples of 32px", () => {
  expect([12.8, 21, 22, 37, 38.5, 53, 54, 90].map(spriteSize)).toEqual([32, 32, 64, 64, 96, 96, 128, 128]);
});

it("walks the mascot portrait as itself and gives the others a steady cloud-family avatar", () => {
  expect(avatarFor({ name: "구름송이", type: "other" })).toBe("gureumsongi");
  expect(avatarFor({ name: "새 비서", type: "other" })).toBe("gureumsongi");
  const family = avatars.slice(1).map(([id]) => id);
  for (const type of ["chatgpt", "hark", "pickle", "muse", "cue", "claude", "gemini", "keyring", "instinct", "vooy"]) {
    const person = { name: "시험", type };
    expect(family).toContain(avatarFor(person));
    expect(avatarFor(person)).toBe(avatarFor(person));
  }
  expect(new Set(["chatgpt", "hark", "pickle", "muse"].map(type => avatarFor({ name: "시험", type }))).size).toBe(4);
});

it("keeps the walking direction through a one-frame snap and stands facing it", () => {
  class FakeNode { style = {}; dataset = {}; setAttribute() {} addEventListener() {} append() {} appendChild() {} }
  const saved = [globalThis.document, globalThis.Node];
  globalThis.Node = FakeNode;
  globalThis.document = { createElement: () => new FakeNode(), createTextNode: () => new FakeNode() };
  try {
    const walker = createWalker(false);
    walker.step([1, 0], .1);
    expect(walker.column).toBe(2);
    walker.step([-1, 1], .05);          // one frame back toward lower left, then stop
    expect(walker.column).toBe(2);
    walker.step(null, 0);
    expect(walker.column).toBe(2);
    walker.step([-1, 1], .1);           // starting again turns at once
    expect(walker.column).toBe(7);
    walker.step([1, 0], .1);            // a real reversal turns on its second frame
    expect(walker.column).toBe(7);
    walker.step([1, 0], .1);
    expect(walker.column).toBe(2);
    walker.step([1, 1], .1);            // an ordinary turn is immediate
    expect(walker.column).toBe(1);
    walker.step([1, 0], .03);
    expect(walker.column).toBe(2);
    walker.step([1, 0], .2);
    walker.step([1, -1], .02);          // a last 45° nudge shorter than one beat, then stop: it stands facing right
    expect(walker.column).toBe(3);
    walker.step(null, 0);
    expect(walker.column).toBe(2);
    walker.step([1, 0], .2);
    walker.step([1, -1], .12);          // a turn walked for a beat or more is where it stands
    walker.step(null, 0);
    expect(walker.column).toBe(3);
  } finally {
    [globalThis.document, globalThis.Node] = saved;
  }
});
