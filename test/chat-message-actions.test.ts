import { env } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import worker, { newKey, sha256hex } from "../src/app";
import { REACTION_FLAGS } from "../src/chat-actions";
import { REACTIONS } from "../public/js/chat-reactions.js";

it("keeps the browser palette in sync with the server allowlist", () => {
  expect(Object.keys(REACTION_FLAGS).sort()).toEqual(Object.keys(REACTIONS).sort());
});

it("limits reactions and pins to human credentials, the current room and retained posts without posting to AI", async () => {
  const db = env.DB;
  const owner = newKey("ams_");
  await db.prepare("INSERT INTO spaces(id,key_hash,key_epoch,created_at,last_seen_at) VALUES('space-actions',?,0,unixepoch(),unixepoch())")
    .bind(await sha256hex(owner)).run();
  const bindings = { ...env, KEY_EPOCH: "0" };
  const call = (path: string, key: string, method = "GET", body?: unknown) => worker.fetch(
    new Request("https://mailbox.example.test/api/" + path, {
      method,
      headers: { "content-type": "application/json", ...(key.startsWith("ams_")
        ? { authorization: "Bearer " + key } : { "x-mailbox-key": key }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    bindings,
  );
  const ok = async (response: Promise<Response>) => {
    const result = await response;
    expect(result.status, await result.clone().text()).toBe(200);
    return result.json<Record<string, any>>();
  };
  const { room_id: a } = await ok(call("rooms", owner, "POST", { name: "반응 시험" }));
  const { room_id: b } = await ok(call("rooms", owner, "POST", { name: "다른 방" }));
  const A = "rooms/" + a, B = "rooms/" + b;
  const { key: guest, participant_id: guestId } = await ok(call(A + "/participants", owner, "POST", { name: "손님", kind: "human" }));
  const { key: bot } = await ok(call(A + "/participants", owner, "POST", { name: "비서", kind: "assistant", delivery: "header" }));
  const { id } = await ok(call(A + "/messages", owner, "POST", { text: "@비서 업무 확인" }));
  const { id: other } = await ok(call(B + "/messages", owner, "POST", { text: "다른 방 기록" }));
  const qCount = async () => (await db.prepare("SELECT count(*) AS n FROM question_targets").first("n"));
  const mCount = async () => (await db.prepare("SELECT count(*) AS n FROM messages").first("n"));
  const reads = () => db.prepare("SELECT last_read_id FROM participants WHERE id=?").bind(guestId).first("last_read_id");
  const count = await qCount(), msgs = await mCount(), cursor = await reads();
  expect(count).toBe(1);
  const react = (who: string, enabled: boolean, messageId = id, reaction = "useful") =>
    call(A + `/messages/${messageId}/reactions`, who, "POST", { reaction, enabled });
  const pin = (who: string, message_id: unknown) => call(A + "/pin", who, "PATCH", { message_id });
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  try {
    const first = await ok(react(guest, true));
    expect(first).toEqual({ id, items: [{ key: "useful", mine: true, count: 1 }] });
    expect(await ok(react(guest, true))).toEqual(first);
    expect(await ok(react(guest, true, id, "idea"))).toEqual({ id,
      items: [{ key: "useful", mine: true, count: 1 }, { key: "idea", mine: true, count: 1 }] });
    expect(await ok(react(guest, false, id, "idea"))).toEqual(first);
    expect(await ok(react(owner, true))).toEqual({ id, items: [{ key: "useful", mine: true, count: 2 }] });
    expect(await ok(react(guest, false))).toEqual({ id, items: [{ key: "useful", mine: false, count: 1 }] });
    expect(await reads()).toBe(cursor);
    expect((await react(bot, true)).status).toBe(403);
    expect((await react(guest, true, other)).status).toBe(404);
    expect((await react(guest, true, id, "unknown")).status).toBe(400);
    expect((await pin(guest, id)).status).toBe(403);
    expect((await pin(owner, other)).status).toBe(404);
    await ok(pin(owner, id));
    expect(await mCount()).toBe(msgs);
    expect(await qCount()).toBe(count);
    const result = await ok(call(A + `/messages?since=${id}&reactions_for=${id},${other}`, guest));
    expect(result.me.search_after_id).toBe(0);
    expect(result.messages).toEqual([]);
    expect(result.chat_actions).toMatchObject({
      reactions: [{ id, items: [{ key: "useful", mine: false, count: 1 }] }],
      pin: { id, text: "@비서 업무 확인" },
    });
    expect(await db.prepare("SELECT body FROM messages WHERE id=?").bind(id).first("body")).not.toContain("업무 확인");
    await ok(pin(owner, null));
    expect((await ok(call(A + "/messages?reactions_for=", owner))).chat_actions.pin).toBeNull();
    await ok(pin(owner, id));

    await db.prepare("UPDATE messages SET created_at=unixepoch()-40*86400 WHERE id=?").bind(id).run();
    expect((await react(owner, true)).status).toBe(404);
    expect((await pin(owner, id)).status).toBe(404);
    const aged = await ok(call(A + `/messages?latest=1&reactions_for=${id}`, owner));
    expect(aged.chat_actions).toMatchObject({ reactions: [], pin: null });
    await db.prepare("UPDATE messages SET created_at=unixepoch() WHERE id=?").bind(id).run();
    await ok(call(A + `/messages/${id}`, owner, "DELETE", { confirm: "글 삭제" }));
    expect(await db.prepare("SELECT COUNT(*) AS n FROM room_pinned_message").first("n")).toBe(0);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM message_reactions").first("n")).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
