import { expect, it } from "vitest";
import { call, db, local, response, space } from "./assistant-fixture";
import worker from "../src/app";

async function roomFixture() {
  const owner = await space();
  const room = await response(call("/api/rooms", owner.key, "POST", { name: "팀장 검증" }));
  const path = "/api/rooms/" + room.room_id;
  const add = (name: string, agent_scope?: string) => response(call(path + "/participants", owner.key, "POST",
    { name, kind: "assistant", agent_scope }));
  const rule = (mode: string, leader_participant_id: string | null, chain: boolean, revision = 0, status = 200) =>
    response(call(path + "/conversation", owner.key, "PATCH", { mode, leader_participant_id, chain, revision }), status);
  const post = (key: string, text: string, reply_to?: number, status = 200) =>
    response(call(path + "/messages", key, "POST", { text, reply_to }), status);
  return { owner, path, add, post, rule };
}

it("lets only the leader read ambient posts, passes one call and preserves pause and role boundaries", async () => {
  const { owner, path, add, post, rule } = await roomFixture();
  const leader = await add("팀장비서"), follower = await add("검토비서"), scoped = await add("연결비서", "reply");
  expect((await rule("leader", scoped.participant_id, false, 0, 404)).error).toBe("not_found");
  const guest = await response(call(path + "/participants", owner.key, "POST", { kind: "human", name: "손님" }));
  await response(call(path + "/conversation", guest.key, "GET"), 403);
  const current = await rule("leader", leader.participant_id, false);
  expect(current).toMatchObject({ mode: "leader", context_isolation: true, revision: 1 });
  expect((await rule("ambient", null, false, 0, 409)).error).toBe("policy_changed");
  const question = await post(guest.key, "팀장에게만 읽히는 질문");
  const firstRead = await response(call(path + "/messages?since=0", follower.key));
  expect(firstRead.messages).toEqual([]);
  expect(await response(call(path + "/messages?since=0", leader.key))).toMatchObject({
    messages: [expect.objectContaining({ id: question.id })], questions: [expect.objectContaining({ participant_id: leader.participant_id })],
  });
  expect((await post(follower.key, "직접 답", question.id, 409)).error).toBe("assistant_reply_required");
  const handedOff = await post(leader.key, "@검토비서 자료 확인", question.id);
  expect((await response(call(path + "/messages?since=0", follower.key))).messages)
    .toEqual([expect.objectContaining({ id: handedOff.id })]);
  await post(follower.key, "검토 결과", handedOff.id);
  await response(call(path + "/participants/" + leader.participant_id, owner.key, "PATCH", { assistant_enabled: false }));
  await post(guest.key, "정지 중 새 질문");
  expect((await response(call(path + "/messages", owner.key))).questions).toHaveLength(2);
});

it("enforces two calls per seat and eight calls per root in D1 across a chain", async () => {
  const { owner, path, add, post, rule } = await roomFixture();
  const a = await add("A"), b = await add("B"), c = await add("C"), d = await add("D"), e = await add("E");
  await rule("mentioned", null, true);
  const ask = await post(owner.key, "@A 시작");
  const p1 = await post(a.key, "@B 첫 번째", ask.id);
  const p2 = await post(b.key, "@A 다시", p1.id);
  const p3 = await post(a.key, "@B 두 번째", p2.id);
  const p4 = await post(b.key, "@A 두 번째 복귀", p3.id);
  expect((await post(a.key, "@B 세 번째", p4.id, 409)).error).toBe("assistant_chain_limit");
  const p5 = await post(a.key, "@C 다음", p4.id);
  const p6 = await post(c.key, "@D 다음", p5.id);
  const p7 = await post(d.key, "@E 다음", p6.id);
  const p8 = await post(e.key, "@C 다음", p7.id);
  expect((await post(c.key, "@D 여기서 한도", p8.id, 409)).error).toBe("assistant_chain_limit");
  await post(c.key, "검토를 마칩니다.", p8.id);
  expect(await db.prepare("SELECT sum(requests) AS n FROM assistant_chain_spend WHERE root_id=?").bind(ask.id).first("n")).toBe(8);
  await response(call(path + "/conversation", owner.key));
});

it("restricts image reads for a non-leader with either participant transport", async () => {
  const { owner, path, add, rule } = await roomFixture();
  const leader = await add("팀장"), follower = await add("검토");
  await rule("leader", leader.participant_id, false);
  const png = atob("iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAAHElEQVR42mOUbGr6zwAFTAwMDAzP6+oYGRgYGAA+KgQEG4yYOQAAAABJRU5ErkJggg==");
  const uploaded = await response(worker.fetch(new Request("http://127.0.0.1" + path + "/image", {
    method: "POST",
    headers: { authorization: "Bearer " + owner.key, "content-type": "image/png" },
    body: Uint8Array.from(png, c => c.charCodeAt(0)),
  }), { ...local, IMAGE_UPLOADS: "on" }));
  for (const route of [path, path.replace("/api/rooms/", "/r/")]) {
    const asset = route + "/image/" + uploaded.id;
    expect((await call(asset, leader.key)).status).toBe(200);
    expect((await call(asset, follower.key)).status).toBe(404);
  }
});

it("keeps a scoped MCP seat OFF even after a credential reissue", async () => {
  const { owner, path, add } = await roomFixture();
  const seat = await add("MCP", "reply");
  const participant = path + "/participants/" + seat.participant_id;
  const agent = (key: string, status = 200) =>
    response(call(path + "/agent", key, "GET", undefined, undefined, undefined, true), status);
  await agent(seat.key);
  await response(call(participant, owner.key, "PATCH", { assistant_enabled: false }));
  await agent(seat.key, 403);
  const renewed = await response(call(participant + "/reissue", owner.key, "POST", { delivery: "header" }));
  expect(renewed).toMatchObject({ assistant_enabled: 0, agent_scope: "reply" });
  await agent(renewed.key, 403);
  await response(call(participant, owner.key, "PATCH", { assistant_enabled: true }));
  await agent(seat.key, 403);
  await agent(renewed.key);
});
