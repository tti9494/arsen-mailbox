// 758 캐릭터 통일(시안 A): 공간 비서는 종류마다 정해진 스티커 걷기 시트를 쓴다.
// 이전에는 초상 칸 번호 % 4 로 구름 가족 시트를 빌려 하크·부이·아르센이 같은 비송이로 겹쳤다.
import { expect, it } from "vitest";
import { PARTICIPANT_KINDS } from "../public/js/constants.js";
import { types } from "../public/space/layout.js";
import { invitationAsset, invitationAvatars } from "../public/space/mascot-gait-cb69c4b5.js";
import { avatars, sheetAsset, sheetFor } from "../public/space/sprites-gait-cb69c4b5.js";

const sticker = { pickle: "beret", vooy: "apple", keyring: "keyring", hark: "hark", claude: "claude", instinct: "instinct" };
const person = (type, name = "시험 비서") => ({ id: type, name, type, slot: 0, on: true });

it("gives each of the six sticker kinds its own fixed sheet, whatever the name or seat", () => {
  for (const [type, id] of Object.entries(sticker)) {
    expect(sheetFor(person(type))).toEqual({ id, illustrated: true });
    expect(sheetFor({ ...person(type, "다른 이름"), slot: 7 })).toEqual({ id, illustrated: true });
  }
  expect(new Set(Object.keys(sticker).map(type => sheetFor(person(type)).id)).size).toBe(6);
  // 이름으로 종류를 읽는 세 비서도 같은 시트를 받는다.
  expect(sheetFor(person("other", "하크")).id).toBe("hark");
  expect(sheetFor(person("other", "부이")).id).toBe("apple");
  expect(sheetFor(person("other", "피클")).id).toBe("beret");
});

it("keeps the cloud family sheet for kinds that have no sticker sheet yet", () => {
  const family = avatars.map(([id]) => id);
  for (const type of ["chatgpt", "gemini", "cue", "muse", "other"]) {
    const sheet = sheetFor(person(type));
    expect(sheet.illustrated).toBe(false);
    expect(family).toContain(sheet.id);
  }
  expect(types.filter(type => !sticker[type]).sort()).toEqual(["chatgpt", "cue", "gemini", "muse"]);
});

it("serves the three new sheets from their own folder and leaves the six 'my character' choices as they were", () => {
  expect(invitationAvatars.map(([id]) => id)).toEqual(["antenna", "beret", "keyring", "apple", "starcat", "headset"]);
  const mine = new Set(invitationAvatars.map(([id]) => id));
  for (const id of ["hark", "claude", "instinct"]) {
    expect(mine.has(id)).toBe(false);
    expect(sheetAsset(id)).toMatch(/^\/space\/assistants\/sticker-[0-9a-f]{8}\/[a-z]+\.webp$/);
  }
  for (const id of ["beret", "apple", "keyring"]) expect(sheetAsset(id)).toBe(invitationAsset(id));
});

it("draws the list avatar of the six sticker kinds from the same sticker set", () => {
  for (const kind of PARTICIPANT_KINDS) {
    if (sticker[kind.id]) expect(kind.avatarSrc).toMatch(new RegExp("^/assets/assistants/sticker-[0-9a-f]{8}/" + kind.id + "\\.webp$"));
    else if (kind.avatarSrc) expect(kind.avatarSrc).toBe("/assets/assistants/" + kind.id + ".webp");
  }
});

// 한 모듈을 서로 다른 주소(?v=)로 가져오면 브라우저가 두 벌을 싣고, 배포 직후에는 옛 판과 새 판이 섞인다.
// 방 공간(room-gait)에서 닿는 모듈은 모두 한 주소로만 가져온다. 모듈을 고치면 그것을 가져오는 곳의 ?v= 를 함께 올린다.
it("reaches every module of the room space by a single address", () => {
  const sources = import.meta.glob("../public/space/*.js", { query: "?raw", import: "default", eager: true });
  const wanted = new Map(), queue = ["room-gait-cb69c4b5.js"], read = new Set();
  while (queue.length) {
    const file = queue.pop();
    if (read.has(file)) continue;
    read.add(file);
    const text = sources["../public/space/" + file];
    expect(typeof text, file).toBe("string");
    for (const [, name, query = ""] of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*)["']\.\/([\w.-]+\.js)(\?[^"']*)?["']/g)) {
      wanted.set(name, (wanted.get(name) ?? new Set()).add(query));
      queue.push(name);
    }
  }
  expect(read.size).toBeGreaterThan(10);
  expect([...wanted].filter(([, queries]) => queries.size > 1).map(([name, queries]) => name + " " + [...queries].join(" | "))).toEqual([]);
});
