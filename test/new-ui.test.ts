import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker, { newId, newKey, sha256hex, type Env } from "../src/app";
import { onOwnerPostCreated, pickleCalled } from "../src/wake";
import { call, db, local, response, space } from "./assistant-fixture";
// @ts-expect-error The helper is plain JavaScript for the owner's computer.
import { peek } from "../scripts/mailbox-peek.mjs";

const origin = "http://127.0.0.1";
async function room(name = "확인 방") {
  const owner = await space();
  const { room_id } = await response(call("/api/rooms", owner.key, "POST", { name }));
  return { ...owner, room: room_id as string };
}
async function add(r: { room: string; key: string }, name = "피클", more = {}) {
  return response(call(`/api/rooms/${r.room}/participants`, r.key, "POST", { kind: "assistant", name, ai_type: "pickle", ...more }));
}
const say = (r: { room: string; key: string }, text: string, more = {}) =>
  response(call(`/api/rooms/${r.room}/messages`, r.key, "POST", { text, ...more }));
const look = (roomId: string, key: string | null, query = "", bindings: Env = local) =>
  worker.fetch(new Request(`${origin}/r/${roomId}/new${query}`, { headers: key ? { "x-mailbox-key": key } : {} }), bindings);
const seat = (id: string) => db.prepare("SELECT last_read_id,scan_next_id,first_read_at,last_read_at,read_guard_at,cooldown_armed" +
  " FROM participants WHERE id=?").bind(id).first();

describe("new-post check", () => {
  it("answers yes/no only and never moves the read position, arrival or last-seen marks", async () => {
    const r = await room(), p = await add(r);
    expect(await response(look(r.room, p.key))).toEqual({ new: false });
    await say(r, "@피클 비밀스러운 부탁");
    const before = await seat(p.participant_id);
    const answer = await look(r.room, p.key);
    expect(await answer.json()).toEqual({ new: true });
    expect(await response(look(r.room, p.key))).toEqual({ new: true });
    expect(await seat(p.participant_id)).toEqual(before);
    expect(before).toMatchObject({ first_read_at: null, last_read_at: null, last_read_id: 0 });
    const status = await response(call(`/api/rooms/${r.room}/participants/${p.participant_id}/connection`, r.key));
    expect(status.status).toBe("pending");
    // The ordinary read still delivers everything, after which the check says no.
    const read = await response(worker.fetch(new Request(`${origin}/r/${r.room}/messages`, { headers: { "x-mailbox-key": p.key } }), local));
    expect(read.messages.map((m: { text: string }) => m.text)).toContain("@피클 비밀스러운 부탁");
    expect(await response(look(r.room, p.key))).toEqual({ new: false });
  });
  it("does not count the assistant's own post", async () => {
    const r = await room(), p = await add(r);
    await response(worker.fetch(new Request(`${origin}/r/${r.room}/send`, { method: "POST",
      headers: { "x-mailbox-key": p.key, "content-type": "application/json" }, body: JSON.stringify({ text: "안녕하세요" }) }), local));
    expect(await response(look(r.room, p.key))).toEqual({ new: false });
  });
  it("refuses wrong, revoked, replaced, switched-off, other-room and address-borne keys alike", async () => {
    const r = await room(), other = await room("다른 방");
    const wrong = await look(r.room, newKey("amk_"));
    const refusal = await wrong.text();
    expect(wrong.status).toBe(403);
    const revoked = await add(r, "끊긴 비서"), replaced = await add(r, "바뀐 비서"), off = await add(r, "꺼진 비서"), away = await add(other);
    await response(call(`/api/rooms/${r.room}/participants/${revoked.participant_id}/revoke`, r.key, "POST", {}));
    await response(call(`/api/rooms/${r.room}/participants/${replaced.participant_id}/reissue`, r.key, "POST", {}));
    await response(call(`/api/rooms/${r.room}/participants/${off.participant_id}`, r.key, "PATCH", { assistant_enabled: false }));
    const live = await add(r, "켜진 비서");
    for (const [key, query] of [[revoked.key, ""], [replaced.key, ""], [off.key, ""], [away.key, ""], [live.key, "?k=" + live.key], [null, "?k=" + live.key]] as const) {
      const result = await look(r.room, key, query);
      expect(result.status).toBe(403);
      expect(await result.text()).toBe(refusal);
    }
    expect((await look(r.room, null)).status).toBeGreaterThanOrEqual(400);
    const post = await worker.fetch(new Request(`${origin}/r/${r.room}/new`, { method: "POST", headers: { "x-mailbox-key": live.key } }), local);
    expect(post.status).toBe(405);
  });
  it("shares the per-minute read allowance", async () => {
    const r = await room(), p = await add(r);
    const codes = [];
    for (let i = 0; i < 22; i++) codes.push((await look(r.room, p.key)).status);
    expect(codes).toContain(429);
  });
  it("ignores posts past the retention period and posts a leader room hides", async () => {
    const r = await room(), p = await add(r);
    await say(r, "오래된 글");
    await db.prepare("UPDATE messages SET created_at=created_at-40*86400 WHERE room_id=?").bind(r.room).run();
    expect(await response(look(r.room, p.key))).toEqual({ new: false });
    const leader = await add(r, "팀장");
    await db.prepare("UPDATE rooms SET leader_participant_id=? WHERE id=?").bind(leader.participant_id, r.room).run();
    await say(r, "@팀장 이것만 봐 주세요");
    expect(await response(look(r.room, p.key))).toEqual({ new: false });
    expect(await response(look(r.room, leader.key))).toEqual({ new: true });
    // Review 3: a pile of hidden posts must not read as "something new", and a visible one behind it must.
    const pile = (n: number) => db.prepare("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?1) INSERT INTO messages(" + copied + ")" +
      " SELECT " + copied + " FROM n,(SELECT * FROM messages WHERE room_id=?2 ORDER BY id DESC LIMIT 1)").bind(n, r.room).run();
    const copied = (await db.prepare("SELECT name FROM pragma_table_info('messages') WHERE name<>'id'").all<{ name: string }>()).results.map((c) => c.name).join(",");
    await pile(150);
    expect(await response(look(r.room, p.key))).toEqual({ new: false });
    await say(r, "안녕하세요");
    const shown = await db.prepare("SELECT max(id) AS id FROM messages WHERE room_id=?").bind(r.room).first<number>("id");
    await db.prepare("INSERT INTO question_targets(question_id,participant_id) VALUES(?,?)").bind(shown, p.participant_id).run();
    expect(await response(look(r.room, p.key))).toEqual({ new: true });
  });
});

describe("helper program", () => {
  const good = { MAILBOX_ORIGIN: "https://mailbox.example", MAILBOX_ROOM: "room", MAILBOX_KEY: newKey("amk_") };
  const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });
  it("maps answers to exit codes and sends the key only in the header", async () => {
    let seen: Request | undefined;
    const result = await peek(good, async (url: string, init: RequestInit) => { seen = new Request(url, { headers: init.headers }); return new Response('{"new":true}'); });
    expect(result).toEqual({ code: 10 });
    expect(seen!.url).not.toContain(good.MAILBOX_KEY);
    expect(seen!.headers.get("x-mailbox-key")).toBe(good.MAILBOX_KEY);
    expect(await peek(good, reply(200, { new: false }))).toEqual({ code: 0 });
    expect(await peek(good, reply(403, {}))).toEqual({ code: 3 });
    expect(await peek(good, reply(429, {}))).toEqual({ code: 4 });
    expect(await peek(good, reply(200, { new: "yes" }))).toEqual({ code: 4 });
    for (const bad of [{ MAILBOX_ORIGIN: "http://mailbox.example" }, { MAILBOX_KEY: "x" }, { MAILBOX_ROOM: "../x" }])
      expect(await peek({ ...good, ...bad }, reply(200, { new: true }))).toEqual({ code: 2 });
  });
});

describe("connection text", () => {
  it("ties the key to one name, stops on refusal and bounds quick re-checks", async () => {
    const r = await room(), p = await add(r, "피클 2");
    const text = p.connection_text as string;
    expect(text).toContain("당신은 '확인 방' 방의 참가자 '피클 2'입니다");
    expect(text).toContain("이 열쇠는 '피클 2' 이름으로만 씁니다");
    expect(text).toContain("35초 간격으로 다섯 번까지만");
    expect(text).toContain("예약해 둔 확인을 멈추고");
    expect(text).toContain("/new (같은 X-Mailbox-Key 헤더)");
  });
  it("offers a text with no key in it for header and address delivery", async () => {
    const r = await room();
    for (const delivery of ["header", "get"]) {
      const p = await add(r, "비서 " + delivery, { ai_type: "muse", delivery });
      expect(p.connection_text).toContain(p.key);
      expect(p.text_without_key).not.toContain(p.key);
      expect(p.text_without_key).not.toContain("amk_");
      expect(p.text_without_key).toContain("비밀 입력 칸");
    }
    const hark = await add(r, "하크", { ai_type: "hark" });
    expect(hark.text_without_key).toBeUndefined();
    const person = await response(call(`/api/rooms/${r.room}/participants`, r.key, "POST", { kind: "human", name: "민수" }));
    expect(person.text_without_key).toBeUndefined();
  });
});

describe("two Pickles", () => {
  it("wakes the phone only for the Pickle it belongs to", async () => {
    const both = ["방장", "피클", "피클 2"];
    expect(pickleCalled("@피클 2 확인해 줘", both)).toBe(null);
    expect(pickleCalled("@피클 2에게 부탁", both)).toBe(null);
    expect(pickleCalled("@피클 확인해 줘", both)).toBe("피클");
    expect(pickleCalled("@피클 20분 뒤에 알려 줘", both)).toBe("피클");
    expect(pickleCalled("@피클 2 → @피클 이어서", both)).toBe("피클");
    expect(pickleCalled("@피클 확인", ["피클 1", "피클 2"])).toBe(null);
    expect(pickleCalled("@피클-노트20 확인", ["피클-노트20", "피클 2"])).toBe("피클-노트20");
    expect(pickleCalled("@피클 확인", [])).toBe("피클");
    const phones = ["피클-노트20", "피클-예비1", "피클-예비2"];
    expect(pickleCalled("@피클 확인", phones)).toBe("피클");
    expect(pickleCalled("@피클-노트20 확인", phones)).toBe("피클-노트20");
    for (const text of ["@피클-예비1 확인", "@피클-예비2 확인"]) expect(pickleCalled(text, phones), text).toBe(null);
    // Review 4: another spelling or a double space is still the second Pickle.
    for (const text of ["@pickle 2 확인", "@Pickle  2 확인", "@피클  2 확인", "@피클\u30002 확인"]) expect(pickleCalled(text, both), text).toBe(null);
    expect(pickleCalled("@피클 2 확인", ["피클", "Pickle 2"])).toBe(null);
    expect(pickleCalled("@피클 확인", ["방장", "피클 폰"])).toBe(null);
    expect(pickleCalled("@pickle 확인", both)).toBe("피클");
    expect(pickleCalled("@피클 확인", ["pickle", "피클 폰"])).toBe("피클");
    const r = await room(), id = newId(), wake = { ...local, WAKE_ENABLED: "1", WAKE_BRIDGE_SECRET: "x".repeat(40), WAKE_ALLOWED_ROOM_IDS: r.room };
    await add(r, "피클"); await add(r, "피클 2");
    const post = (body: string) => onOwnerPostCreated(wake, { roomId: r.room, postId: 1, body, isOwner: true });
    expect(await post("@피클 2 확인해 줘")).toEqual({ action: "ignored" });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM wake_jobs WHERE room_id=?").bind(r.room).first("n")).toBe(0);
    expect((await post("@피클 확인해 줘")).action).toBe("enqueued");
    expect(id).toBeTruthy();
  });
  it("routes each name to exactly one seat, and both when both are named", async () => {
    const r = await room(), one = await add(r, "피클"), two = await add(r, "피클 2");
    const targets = async (text: string) => {
      const { id } = await say(r, text);
      return (await db.prepare("SELECT participant_id AS p FROM question_targets WHERE question_id=? ORDER BY step,rowid").bind(id).all<{ p: string }>()).results.map((x) => x.p);
    };
    expect(await targets("@피클 하나만")).toEqual([one.participant_id]);
    expect(await targets("@피클 2 하나만")).toEqual([two.participant_id]);
    expect((await targets(`@{${one.participant_id}} @{${two.participant_id}} 둘 다`)).sort()).toEqual([one.participant_id, two.participant_id].sort());
    const numbered = await room("번호 방"); await add(numbered, "피클 1"); await add(numbered, "피클 2");
    const refused = await call(`/api/rooms/${numbered.room}/messages`, numbered.key, "POST", { text: "@피클 누구?" });
    expect(await refused.json()).toMatchObject({ error: "question_ambiguous" });
  });
  it("does not let one Pickle's key read or answer as the other", async () => {
    const r = await room(), one = await add(r, "피클"), two = await add(r, "피클 2");
    const sent = await response(worker.fetch(new Request(`${origin}/r/${r.room}/send`, { method: "POST",
      headers: { "x-mailbox-key": two.key, "content-type": "application/json" }, body: JSON.stringify({ text: "두 번째입니다" }) }), local));
    expect(await db.prepare("SELECT participant_id FROM messages WHERE id=?").bind(sent.id).first("participant_id")).toBe(two.participant_id);
    expect(await db.prepare("SELECT id FROM participants WHERE key_hash=?").bind(await sha256hex(one.key)).first("id")).toBe(one.participant_id);
  });
});
