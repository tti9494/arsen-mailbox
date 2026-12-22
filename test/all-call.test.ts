import { expect, it } from "vitest";
import { call, response, space } from "./assistant-fixture";

// A person's post goes through sendMessage → routeQuestion over the assistants that are switched on.
// These checks pin who an all-call reaches on that path; nothing in the server is changed for them.
async function room(mode: "ambient" | "mentioned") {
  const owner = await space();
  const made = await response(call("/api/rooms", owner.key, "POST", { name: "전체 호명 검증" }));
  const path = "/api/rooms/" + made.room_id;
  const add = (name: string, agent_scope?: string) =>
    response(call(path + "/participants", owner.key, "POST", { name, kind: "assistant", agent_scope }));
  const one = await add("하나"), two = await add("둘"), linked = await add("연결", "reply"), off = await add("꺼짐");
  await response(call(path + "/participants/" + off.participant_id, owner.key, "PATCH", { assistant_enabled: false }));
  const rule = await response(call(path + "/conversation", owner.key, "GET"));
  if (rule.mode !== mode) {
    await response(call(path + "/conversation", owner.key, "PATCH",
      { mode, leader_participant_id: null, chain: false, revision: rule.revision }));
  }
  const ask = async (text: string) => {
    const sent = await response(call(path + "/messages", owner.key, "POST", { text }));
    const view = await response(call(path + "/messages?since=0", owner.key));
    const targets: [string, number][] = view.questions.filter((q: { question_id: number }) => q.question_id === sent.id)
      .map((q: { participant_id: string; direct: number }) => [q.participant_id, q.direct]);
    return { id: sent.id as number, targets: targets.sort() };
  };
  const all = (...seats: Record<string, any>[]) => seats.map(seat => [seat.participant_id, 0]).sort();
  return { path, one, two, linked, off, ask, all };
}

it("delivers a person's explicit @전체 to every switched-on assistant of a call-only room, and to nobody otherwise", async () => {
  const { path, one, two, linked, ask, all } = await room("mentioned");
  const called = await ask("@전체 원목 책상 배치를 점검해 주세요");
  expect(called.targets).toEqual(all(one, two, linked));
  // Each called assistant then finds the question on its own read. A connected seat reads as an agent.
  for (const seat of [one, linked]) {
    const seen = await response(call(path + "/messages", seat.key, "GET", undefined, undefined, undefined, seat === linked));
    expect(seen.messages.map((m: { id: number }) => m.id)).toContain(called.id);
    expect(seen.questions).toContainEqual(expect.objectContaining({ question_id: called.id, participant_id: seat.participant_id }));
  }
  expect((await ask("전체 원목 책상 배치를 점검해 주세요")).targets).toEqual([]);
  expect((await ask("오늘 회의를 정리했습니다")).targets).toEqual([]);
  expect((await ask("@하나 조명을 확인해 주세요")).targets).toEqual([[one.participant_id, 1]]);
});

it("keeps a connected assistant out of an all-call unless the person wrote it with @, in a room where everyone reads", async () => {
  const { one, two, linked, ask, all } = await room("ambient");
  expect((await ask("@전체 원목 책상 배치를 점검해 주세요")).targets).toEqual(all(one, two, linked));
  expect((await ask("다들 조명을 확인해 주세요")).targets).toEqual(all(one, two));
  expect((await ask("오늘 회의를 정리했습니다")).targets).toEqual([]);
  expect((await ask("@연결 조명을 확인해 주세요")).targets).toEqual([[linked.participant_id, 1]]);
});
