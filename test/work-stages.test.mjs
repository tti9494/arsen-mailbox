import { expect, it } from "vitest";
import { assistantStates, openWork, stageMark, stageOf, stages, workItems } from "../public/space/office-feed.js";

const now = 1_800_000_000_000, sec = now / 1000;
const person = (id, on = true) => ({ id, on, name: id });
const target = (question, who, extra = {}) => ({ question_id: question, participant_id: who, asked_at: sec - 40,
  answered_at: null, reply_id: null, awaiting_previous: 0, direct: 1, started_at: null, attempt: null, ...extra });
const questions = (...rows) => {
  const map = new Map();
  for (const row of rows) map.set(row.question_id, (map.get(row.question_id) ?? new Map()).set(row.participant_id, row));
  return map;
};
const state = (rows, id = "a") => assistantStates({ people: [person("a"), person("b")], questions: questions(...rows), now, reads: new Map() }).get(id);
const items = (rows, extra) => workItems({ people: [person("a"), person("b")], questions: questions(...rows), now, extra });

it("maps every state to one of the four stages, and leaves idle, off and unknown out", () => {
  expect(stages.map(s => s.label)).toEqual(["접수", "실행 중", "승인 대기", "완료·실패"]);
  expect(["called", "working", "approval", "done", "failed"].map(stageOf)).toEqual(["accepted", "running", "approval", "finished", "finished"]);
  expect(["waiting", "off", "unknown", undefined].map(stageOf)).toEqual([null, null, null, null]);
  expect(stageMark("failed")).toBe("failed");
  expect(stageMark("done")).toBe("finished");
  expect(stageMark("unknown")).toBe("");
});

it("shows 답변 중 only from a started mark or the server's own pending call, and stops trusting either", () => {
  expect(state([target(5, "a", { started_at: sec - 30 })])).toMatchObject({ state: "working", detail: "글 #5 · 시작함", since: (sec - 30) * 1000 });
  expect(state([target(5, "a", { attempt: "pending" })])).toMatchObject({ state: "working", detail: "글 #5 · 내 AI 키 호출 중" });
  // A mark older than ten minutes without an answer falls back to 호명됨 and says why.
  expect(state([target(5, "a", { asked_at: sec - 900, started_at: sec - 700 })])).toMatchObject({ state: "called", detail: "글 #5 · 시작 후 10분 넘게 답 없음" });
  // A pending call that never settled is not work in progress.
  expect(state([target(5, "a", { asked_at: sec - 400, attempt: "pending" })]).state).toBe("called");
  // A later step still waits for the earlier answer even if marked.
  expect(state([target(5, "a", { awaiting_previous: 1, started_at: sec - 5 })]).detail).toContain("앞 답변 대기");
  expect(openWork(target(5, "a"), now)).toBeNull();
});

it("tells a failed server call apart from completion, and never calls a stale question failed", () => {
  expect(state([target(5, "a", { attempt: "failed" })])).toMatchObject({ state: "failed", label: "실패" });
  expect(state([target(5, "a", { asked_at: sec - 90_000 })]).state).toBe("waiting");
  expect(items([target(5, "a", { asked_at: sec - 90_000 })])).toEqual([]);
});

it("lists each piece of work once with its record: time taken, origin and who answered", () => {
  const list = items([
    target(5, "a", { answered_at: sec - 10, reply_id: 6, asked_at: sec - 22 }),
    target(7, "a", { started_at: sec - 3, direct: 1 }),
    target(8, "b", { attempt: "failed" }),
    target(9, "b", { direct: 0 }),
    target(10, "c"),
  ]);
  expect(list.map(i => [i.question, i.who, i.state, stageOf(i.state)])).toEqual([
    [7, "a", "working", "running"], [5, "a", "done", "finished"], [8, "b", "failed", "finished"], [9, "b", "called", "accepted"],
  ]);
  expect(list.find(i => i.question === 5)).toMatchObject({ reply: 6, seconds: 12, origin: "직접 호명" });
  expect(list.find(i => i.question === 7)).toMatchObject({ origin: "연결 비서", detail: "시작함" });
  expect(list.find(i => i.question === 8)).toMatchObject({ origin: "내 AI 키" });
  expect(list.find(i => i.question === 9)).toMatchObject({ origin: "함께 호출" });
});

it("keeps 2D, in-room 3D and full-screen 3D on one answer: the stage of each person equals its listed work", () => {
  const rows = [target(7, "a", { started_at: sec - 3 }), target(8, "b", { attempt: "failed" })];
  const states = assistantStates({ people: [person("a"), person("b")], questions: questions(...rows), now, reads: new Map() });
  const listed = items(rows);
  for (const id of ["a", "b"]) expect(stageMark(states.get(id).state)).toBe(stageMark(listed.find(i => i.who === id).state));
});

it("adds approval items given from elsewhere and drops those of people not shown", () => {
  const extra = [{ key: "act:1", who: "a", state: "approval", at: now - 1 }, { key: "act:2", who: "z", state: "approval", at: now }];
  expect(items([], extra).map(i => i.key)).toEqual(["act:1"]);
});
