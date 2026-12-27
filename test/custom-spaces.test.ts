import { describe, expect, it } from "vitest";
import { call, db, response, space } from "./assistant-fixture";
import { checkSpaceCode, codeFromTheme, PALETTE, readPastedSpace, sceneFromCode, spaceRequest, spaceText } from "../public/js/space-code.js";
import pastel from "../public/space/themes/pastel.json";
import study from "../public/space/themes/study.json";

const good = codeFromTheme("pastel", pastel);
const room = async (key: string) => (await response(call("/api/rooms", key, "POST", { name: "꾸미는 방" }))).room_id as string;
const make = async (key: string, code: unknown = good, name = "살구 방") => call("/api/custom-spaces", key, "POST", { name, code });
const list = async (key: string) => response(call("/api/custom-spaces", key));
const scene = (id: string, key: string) => response(call(`/api/rooms/${id}/room_scene`, key));

describe("space code", () => {
  it("keeps every built-in theme readable as a complete code", () => {
    for (const [base, theme] of [["pastel", pastel], ["study", study]] as const) {
      const code = codeFromTheme(base, theme);
      expect(checkSpaceCode(spaceText(code))).toEqual({ code });
      expect(Object.keys(sceneFromCode(code).palette)).toEqual(Object.keys(PALETTE));
    }
  });
  it("refuses scripts, addresses, large values, missing fields and unknown versions, and says where", () => {
    const bad: [string, unknown, RegExp][] = [
      ["script", { ...good, script: "alert(1)" }, /script/],
      ["markup colour", { ...good, back: "<img src=x onerror=alert(1)>" }, /back/],
      ["css url", { ...good, palette: { ...good.palette, oak: "url(https://example.com/a)" } }, /oak/],
      ["address", { ...good, base: "https://example.com/a.json" }, /base/],
      ["inherited name", { ...good, props: "constructor" }, /props/],
      ["huge light", { ...good, light: [1, 1, 99] }, /light/],
      ["not a number", { ...good, light: [1, 1, "1"] }, /light/],
      ["missing", { ...good, floor: { oak: "#111111", slate: "#111111", tile: "#111111" } }, /walnut/],
      ["version", { ...good, version: 2 }, /version 1/],
      ["format", { ...good, format: "other" }, /arsen-space/],
      ["list", [good], /묶음/],
      ["long", JSON.stringify(good) + " ".repeat(9000), /깁니다/],
      ["not json", "function(){}", /읽지 못했습니다/],
      ["prototype", JSON.parse(`{"__proto__":{"a":1},${JSON.stringify(good).slice(1)}`), /모르는 칸/],
    ];
    for (const [label, value, where] of bad) {
      const result = checkSpaceCode(value);
      expect(result.code, label).toBeUndefined();
      expect(result.error, label).toMatch(where);
    }
    expect(readPastedSpace("네, 만들었습니다.\n```json\n" + spaceText(good) + "\n```\n마음에 드세요?")).toEqual({ code: good });
    expect(readPastedSpace("안녕하세요").error).toMatch(/보이지 않습니다/);
    expect(readPastedSpace(spaceRequest("바다", good).split("예시:")[1])).toEqual({ code: good });
  });
});
describe("own spaces", () => {
  it("saves, keeps after reading again, undoes one step, and notices another window's change", async () => {
    const { key } = await space();
    const made = await response(make(key));
    const next = { ...good, props: "grove", light: [0.8, 1, 1.2] };
    const saved = await response(call(`/api/custom-spaces/${made.id}`, key, "PATCH", { code: next, revision: 1 }));
    expect(saved).toMatchObject({ code: next, has_previous: true, revision: 2 });
    expect((await list(key)).spaces[0].code).toEqual(next);
    expect((await call(`/api/custom-spaces/${made.id}`, key, "PATCH", { code: good, revision: 1 })).status).toBe(409);
    expect((await response(call(`/api/custom-spaces/${made.id}`, key, "PATCH", { undo: true, revision: 2 }))).code).toEqual(good);
  });
  it("copies between accounts by code only and never carries names or keys", async () => {
    const a = await space(), b = await space();
    const text = spaceText((await response(make(a.key, good, "우리 집"))).code);
    expect(text).not.toMatch(/우리 집|am[skr]_/);
    expect((await response(make(b.key, readPastedSpace(text).code, "받은 공간"))).code).toEqual(good);
  });
  it("refuses a bad code on the server and leaves everything as it was", async () => {
    const { key } = await space();
    const made = await response(make(key));
    for (const code of [{ ...good, html: "<b>" }, { ...good, version: 9 }, { ...good, back: "red" }, "x", null]) {
      const refused = await call(`/api/custom-spaces/${made.id}`, key, "PATCH", { code, revision: 1 });
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ error: "invalid_space_code", detail: expect.any(String) });
    }
    expect((await make(key, { ...good, extra: 1 })).status).toBe(400);
    expect((await list(key)).spaces).toEqual([made]);
  });
  it("applies to a room; guests see it but cannot list, make, change or apply", async () => {
    const owner = await space(), id = await room(owner.key), made = await response(make(owner.key));
    const guest = await response(call(`/api/rooms/${id}/participants`, owner.key, "POST", { kind: "human", name: "손님" }));
    const put = { product_id: "my-" + made.id, version: "1", expected_scene: "gureumsongi-study" };
    expect(await response(call(`/api/rooms/${id}/room_scene`, owner.key, "PATCH", put))).toEqual({ room_scene: "my-" + made.id, custom: { name: "살구 방", code: good } });
    const seen = await scene(id, guest.key);
    expect(seen.custom.code).toEqual(good);
    expect(JSON.stringify(seen)).not.toContain("살구 방");
    for (const [path, method, body] of [["/api/custom-spaces", "GET", undefined], ["/api/custom-spaces", "POST", { name: "x", code: good }],
      [`/api/custom-spaces/${made.id}`, "PATCH", { code: good, revision: 1 }], [`/api/custom-spaces/${made.id}`, "DELETE", {}],
      [`/api/rooms/${id}/room_scene`, "PATCH", { ...put, product_id: "pink-pastel", version: "1.0.0" }]] as const)
      expect([401, 403], path + method).toContain((await call(path, guest.key, method, body)).status);
    expect((await scene(id, owner.key)).room_scene).toBe("my-" + made.id);
    expect((await call(`/api/custom-spaces/${made.id}`, owner.key, "DELETE", {})).status).toBe(409);
  });
  it("keeps another owner's design out of reach and old themes working", async () => {
    const a = await space(), b = await space(), id = await room(b.key), made = await response(make(a.key));
    expect((await call(`/api/rooms/${id}/room_scene`, b.key, "PATCH", { product_id: "my-" + made.id, version: "1", expected_scene: "gureumsongi-study" })).status).toBe(404);
    expect((await call(`/api/custom-spaces/${made.id}`, b.key, "PATCH", { code: good, revision: 1 })).status).toBe(404);
    expect(await scene(id, b.key)).toEqual({ room_scene: "gureumsongi-study" });
    expect(await response(call(`/api/rooms/${id}/room_scene`, b.key, "PATCH", { product_id: "pink-pastel", version: "1.0.0", expected_scene: "gureumsongi-study" }))).toEqual({ room_scene: "pink-pastel" });
  });
  it("stops at twelve and deletes with the owner's space", async () => {
    const { key, id: space_id } = await space();
    for (let i = 0; i < 12; i++) await response(make(key, good, `공간 ${i}`));
    expect((await make(key, good, "하나 더")).status).toBeGreaterThanOrEqual(400);
    await db.prepare("DELETE FROM spaces WHERE id=?").bind(space_id).run();
    expect(await db.prepare("SELECT count(*) FROM custom_spaces WHERE space_id=?").bind(space_id).first("count(*)")).toBe(0);
  });
});
