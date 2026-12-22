import { expect, it } from "vitest";
import { assistantStates, createFeed, local, roomReads } from "../public/space/office-feed.js";

const now = 1_800_000_000_000, sec = now / 1000;
const person = (id, on = true) => ({ id, on, name: id });
const asked = (question, who, extra = {}) => [question, new Map([[who, { question_id: question, participant_id: who, asked_at: sec - 40,
  answered_at: null, reply_id: null, awaiting_previous: 0, ...extra }]])];
// Each call here starts with no memory of earlier reads unless the test passes its own `reads`.
const state = (input, id = "a") => assistantStates({ people: [person("a")], now, reads: new Map(), ...input }).get(id);
const labels = { modes: { mention: "호명", auto: "자동", schedule: "예약 · 5분" }, models: { "desk-summary": "요약 · 로컬 모델", "desk-outline": "진행안 · 로컬 모델" } };
const kinds = input => createFeed().observe({ people: [person("a")], names: new Map([["a", "뮤즈"]]), messages: [], now, reads: new Map(), ...input }).map(e => [e.kind, e.text]);

it("keeps a question that was only read at 호명됨: reading the room is not answering it", () => {
  const questions = new Map([asked(5, "a")]), checks = new Map([["a", sec - 20]]);
  expect(state({ questions, checks })).toMatchObject({ state: "called", label: "호명됨", detail: "글 #5 · 확인함 · 답변 대기" });
  expect(kinds({ questions, checks })).toEqual([["called", "호명됨 · 글 #5"], ["read", "확인함 · 글 #5"]]);
  expect(state({ questions: new Map([asked(5, "a", { asked_at: sec - 4000 })]), checks: new Map([["a", sec - 3000]]) }).state).toBe("waiting");
});

it("keeps a question nobody has been seen reading at 호명됨 · 확인 대기", () => {
  const questions = new Map([asked(5, "a")]);
  for (const checks of [undefined, new Map(), new Map([["a", null]]), new Map([["a", sec - 50]])]) {
    expect(state({ questions, checks })).toMatchObject({ state: "called", detail: "글 #5 · 확인 대기" });
    expect(kinds({ questions, checks })).toEqual([["called", "호명됨 · 글 #5"]]);
  }
  expect(state({ questions: new Map([asked(5, "a", { awaiting_previous: 1 })]) }).detail).toContain("앞 답변 대기");
  expect(state({ questions: new Map([asked(5, "a", { asked_at: sec - 90_000 })]) }).state).toBe("waiting");
});

it("shows 완료 only for an actual reply, and never 답변 중 from question records alone", () => {
  const replied = new Map([asked(5, "a", { answered_at: sec - 10, reply_id: 6 })]), checks = new Map([["a", sec - 20]]);
  expect(state({ questions: replied, checks })).toMatchObject({ state: "done", detail: "글 #5 · 답글 #6" });
  expect(kinds({ questions: replied, checks })).toEqual([["called", "호명됨 · 글 #5"], ["done", "완료 · 답글 #6 · 30초"]]);
  expect(state({ questions: new Map([asked(5, "a", { answered_at: sec - 31, reply_id: 6 })]) }).state).toBe("waiting");
  expect(state({}).state).toBe("waiting");
  expect(assistantStates({ people: [person("a", false)], questions: replied, now, reads: new Map() }).get("a").state).toBe("off");
  const every = [undefined, new Map([["a", sec - 20]]), new Map([["a", sec]])].flatMap(seen =>
    [asked(5, "a"), asked(5, "a", { awaiting_previous: 1 }), asked(5, "a", { answered_at: sec - 1, reply_id: 6 })]
      .map(row => state({ questions: new Map([row]), checks: seen }).state));
  expect(every).not.toContain("working");
});

it("lets a running job of the local runtime be the proof of 답변 중, with scheduled runs and lost results", () => {
  const studio = jobs => ({ bindings: [{ person: "a", model: "desk-summary", mode: "mention", rev: 1 }], jobs });
  const job = extra => ({ id: 3, person: "a", source: 9, reply: null, model: "desk-summary", mode: "mention", queued: now - 5000, started: null, ended: null, state: "waiting", ...extra });
  expect(state({ studio: studio([]), questions: new Map([asked(5, "a")]) })).toMatchObject({ state: "waiting", bound: true });
  expect(state({ studio: studio([job()]) })).toMatchObject({ state: "called", detail: "글 #9" });
  expect(state({ studio: studio([job({ state: "working", started: now - 3000 })]) })).toMatchObject({ state: "working", since: now - 3000, job: 3 });
  expect(state({ studio: studio([job({ state: "working", started: now - 3000, source: null })]) }).detail).toBe("예약 실행");
  expect(state({ studio: studio([job({ state: "done", started: now - 9000, ended: now - 2000, reply: 10 })]) })).toMatchObject({ state: "done", detail: "글 #9 · 답글 #10" });
  expect(state({ studio: studio([job({ state: "done", ended: now - 31_000, reply: 10 })]) }).state).toBe("waiting");
  expect(state({ studio: studio([job({ state: "unknown", ended: now - 1000 })]) }).state).toBe("unknown");
  expect(state({ studio: studio([job({ state: "unknown", queued: now - 70_000 })]) }).state).toBe("unknown");
  expect(state({ studio: studio([job({ state: "unknown", queued: now - 400_000 })]) }).state).toBe("waiting");
  expect(assistantStates({ people: [person("a", false)], studio: studio([job({ state: "working", started: now })]), now }).get("a").state).toBe("off");
  expect(local.runtime).toBeNull();
});

it("logs each room record once, in time order, with access and setting changes", () => {
  const feed = createFeed(), names = new Map([["a", "하크"], ["h", "공간 주인"]]);
  const messages = [
    { id: 9, participant_id: "h", text: "@하크 원목 배치 확인", created_at: sec - 9, human_origin: 1, sender_kind: "human" },
    { id: 10, participant_id: "a", text: "요약 · 원목 배치 확인", created_at: sec - 2, sender_kind: "assistant", reply_to: 9 },
    { id: 11, participant_id: "a", text: "덧붙이는 글 👋", created_at: sec - 1, sender_kind: "assistant" },
  ];
  const questions = new Map([asked(9, "a", { asked_at: sec - 9, answered_at: sec - 2, reply_id: 10 })]);
  const studio = { labels, bindings: [{ person: "a", model: "desk-summary", mode: "mention", rev: 1 }],
    jobs: [{ id: 3, person: "a", source: 9, reply: 10, model: "desk-summary", mode: "mention", queued: now - 8900, started: now - 8000, ended: now - 2000, state: "done" }] };
  const input = { people: [person("a")], names, questions, messages, studio, now };
  const first = feed.observe(input);
  expect(first.map(e => e.kind)).toEqual(["ask", "called", "working", "done", "say", "say"]);
  expect(first[0]).toMatchObject({ name: "공간 주인", text: "글 #9 “@하크 원목 배치 확인”" });
  expect(first[1].text).toBe("실행 요청 · 글 #9 · 호명 · 요약 · 로컬 모델");
  expect(first[3].text).toBe("완료 · 답글 #10 · 7초");
  expect(first[4].text).toBe("글 #10 “요약 · 원목 배치 확인”");
  expect(first[5].text).toBe("글 #11 “덧붙이는 글 👋”");
  expect(feed.observe(input)).toBe(first);

  const later = feed.observe({ ...input, now: now + 5000, people: [person("a", false)],
    studio: { ...studio, bindings: [{ person: "a", model: "desk-outline", mode: "schedule", rev: 2 }],
      jobs: [{ id: 4, person: "a", source: null, reply: null, model: "desk-outline", mode: "schedule", queued: now + 4000, started: null, ended: null, state: "waiting" }, ...studio.jobs] } });
  expect(later.slice(6).map(e => [e.kind, e.text])).toEqual([
    ["schedule", "예약 실행 · 진행안 · 로컬 모델"], ["toggle", "비서 접근 OFF"], ["config", "설정 변경 · 예약 · 5분 · 진행안 · 로컬 모델"],
  ]);
  expect(new Set(later.map(e => e.key)).size).toBe(later.length);
});

it("logs an assistant that reads the room on its own schedule, and keeps the log bounded", () => {
  const feed = createFeed(4), names = new Map([["a", "뮤즈"]]);
  const entries = feed.observe({ people: [person("a")], names, now, checks: new Map([["a", sec - 20]]), reads: new Map(),
    questions: new Map([asked(5, "a"), asked(6, "x")]), messages: [] });
  expect(entries.map(e => [e.kind, e.name, e.text])).toEqual([["called", "뮤즈", "호명됨 · 글 #5"], ["read", "뮤즈", "확인함 · 글 #5"]]);
  const many = Array.from({ length: 9 }, (_, i) => ({ id: 20 + i, participant_id: "a", text: "글 " + i, created_at: sec + i, sender_kind: "assistant" }));
  expect(feed.observe({ people: [person("a")], names, now, messages: many }).map(e => e.ref)).toEqual([25, 26, 27, 28]);
});

// The ten minutes run from the first time the assistant is seen to have read that question.
// `at` is seconds after that first read; `latest` is when the assistant last read the room, on the same scale.
function timeline(question = 9, who = "a") {
  const seen = sec + 10, reads = new Map(), feed = createFeed();
  const rows = (extra = {}) => new Map([asked(question, who, { asked_at: sec, ...extra })]);
  return { reads, seen, rows, at(after, latest, questions = rows()) {
    const input = { people: [person(who)], names: new Map(), messages: [], questions, checks: new Map([[who, seen + latest]]), now: (seen + after) * 1000, reads };
    const logged = feed.observe(input).filter(e => e.kind === "read").map(e => e.at / 1000 - seen);
    return [assistantStates(input).get(who).state, ...logged];
  } };
}

it("returns a read, unanswered question to 대기 exactly ten minutes after its first read", () => {
  const { at } = timeline();
  expect(at(0, 0)).toEqual(["called", 0]);
  expect(at(599.999, 0)).toEqual(["called", 0]);
  expect(at(600, 0)).toEqual(["waiting", 0]);
  expect(at(601, 0)).toEqual(["waiting", 0]);
});

it("does not let later reads of the room extend the ten minutes, and logs the first read only", () => {
  const { at } = timeline();
  expect(at(0, 0)).toEqual(["called", 0]);
  expect(at(590, 590)).toEqual(["called", 0]);
  expect(at(599.999, 599)).toEqual(["called", 0]);
  expect(at(600, 590)).toEqual(["waiting", 0]);
  expect(at(600, 600)).toEqual(["waiting", 0]);
  expect(at(1200, 1190)).toEqual(["waiting", 0]);
  expect(at(590, 590)).toEqual(["called", 0]);
});

it("shows 완료 when the actual reply arrives after the ten minutes have passed", () => {
  const { at, rows, seen } = timeline();
  expect(at(0, 0)).toEqual(["called", 0]);
  expect(at(900, 890)).toEqual(["waiting", 0]);
  const replied = rows({ answered_at: seen + 950, reply_id: 12 });
  expect(at(955, 950, replied)).toEqual(["done", 0]);
  expect(at(990, 950, replied)).toEqual(["waiting", 0]);
});

it("counts a new question on its own: the earlier question's reading is not a reading of the new one", () => {
  const { at, rows, seen, reads } = timeline();
  expect(at(0, 0)).toEqual(["called", 0]);
  expect(at(700, 690)).toEqual(["waiting", 0]);
  const both = new Map([...rows(), asked(21, "a", { asked_at: seen + 800 })]);
  expect(at(805, 690, both)).toEqual(["called", 0]);
  expect(assistantStates({ people: [person("a")], questions: both, checks: new Map([["a", seen + 690]]), now: (seen + 805) * 1000, reads }).get("a").detail).toBe("글 #21 · 확인 대기");
  expect(at(820, 810, both)).toEqual(["called", 0, 810]);
  expect(at(1409.999, 1400, both)).toEqual(["called", 0, 810]);
  expect(at(1410, 1400, both)).toEqual(["waiting", 0, 810]);
  expect([...reads]).toEqual([["a:9", seen], ["a:21", seen + 810]]);
});

it("keeps the first read for the life of the page when no memory is passed in", () => {
  const who = "page-memory", seen = sec + 10;
  const input = (after, latest) => ({ people: [person(who)], names: new Map(), messages: [], now: (seen + after) * 1000,
    questions: new Map([asked(77, who, { asked_at: sec })]), checks: new Map([[who, seen + latest]]) });
  const feed = createFeed();
  expect(assistantStates(input(0, 0)).get(who).state).toBe("called");
  expect(assistantStates(input(600, 590)).get(who).state).toBe("waiting");
  expect(assistantStates(input(1200, 1190)).get(who).state).toBe("waiting");
  expect(feed.observe(input(1200, 1190)).filter(e => e.kind === "read").map(e => e.at / 1000 - seen)).toEqual([0]);
});

it("does not take a read in the same second as the question for a reading of it", () => {
  const reads = new Map(), feed = createFeed();
  const look = (read, after = 0) => {
    const input = { people: [person("a")], names: new Map(), messages: [], questions: new Map([asked(9, "a", { asked_at: sec })]),
      checks: new Map([["a", read]]), now: (sec + after) * 1000, reads };
    return [assistantStates(input).get("a").detail, ...feed.observe(input).map(e => e.kind)];
  };
  expect(look(sec)).toEqual(["글 #9 · 확인 대기", "called"]);
  expect(look(sec, 900)).toEqual(["글 #9 · 확인 대기", "called"]);
  expect([...reads]).toEqual([]);
  expect(look(sec + 1, 300)).toEqual(["글 #9 · 확인함 · 답변 대기", "called", "read"]);
  expect(look(sec + 1, 600.999)).toEqual(["글 #9 · 확인함 · 답변 대기", "called", "read"]);
  expect(assistantStates({ people: [person("a")], questions: new Map([asked(9, "a", { asked_at: sec })]), checks: new Map([["a", sec + 1]]),
    now: (sec + 601) * 1000, reads }).get("a").state).toBe("waiting");
  expect([...reads]).toEqual([["a:9", sec + 1]]);
});

// A tab's session storage, and the same room's records looked at before and after the page is reloaded.
function tabStore() {
  const data = new Map();
  return { data, getItem: key => data.has(key) ? data.get(key) : null, setItem: (key, value) => data.set(key, String(value)), removeItem: key => data.delete(key) };
}
function page(store, room, viewer, clock) {
  const ledger = roomReads(store, room, viewer, clock * 1000), feed = createFeed();
  return (now, latest, questions) => {
    const input = { people: [person("a")], names: new Map(), messages: [], questions, checks: new Map([["a", latest]]), now: now * 1000, reads: ledger.reads };
    const view = [assistantStates(input).get("a").state, ...feed.observe(input).filter(e => e.kind === "read").map(e => e.at / 1000)];
    ledger.keep(now * 1000);
    return view;
  };
}

it("keeps an expired call at 대기 after the same tab is reloaded, with the same first-read time in the log", () => {
  const store = tabStore(), seen = sec + 10, questions = new Map([asked(9, "a", { asked_at: sec })]);
  const before = page(store, "room-1", "owner-seat", seen);
  expect(before(seen, seen, questions)).toEqual(["called", seen]);
  expect(before(seen + 590, seen + 590, questions)).toEqual(["called", seen]);
  expect(before(seen + 610, seen + 590, questions)).toEqual(["waiting", seen]);
  const reloaded = page(store, "room-1", "owner-seat", seen + 610);
  expect(reloaded(seen + 610, seen + 590, questions)).toEqual(["waiting", seen]);
  expect(reloaded(seen + 1300, seen + 1290, questions)).toEqual(["waiting", seen]);
  expect(page(tabStore(), "room-1", "owner-seat", seen + 610)(seen + 610, seen + 590, questions)).toEqual(["called", seen + 590]);
});

it("keeps what one room and one viewer saw apart from every other room and viewer, and stores no text or keys", () => {
  const store = tabStore(), seen = sec + 10, questions = new Map([asked(9, "a", { asked_at: sec })]);
  page(store, "room-1", "owner-seat", seen)(seen, seen, questions);
  expect([...store.data]).toEqual([["arsen.mailbox.v2.office-reads.room-1.owner-seat", JSON.stringify({ "a:9": seen })]]);
  expect(roomReads(store, "room-2", "owner-seat", seen * 1000).reads.size).toBe(0);
  expect(roomReads(store, "room-1", "guest-seat", seen * 1000).reads.size).toBe(0);
  expect(page(store, "room-1", "guest-seat", seen + 610)(seen + 610, undefined, questions)).toEqual(["called"]);
  expect(page(store, "room-2", "owner-seat", seen + 610)(seen + 610, seen + 590, new Map([asked(9, "a", { asked_at: sec })]))).toEqual(["called", seen + 590]);
  expect([...roomReads(store, "room-1", "owner-seat", (seen + 610) * 1000).reads]).toEqual([["a:9", seen]]);
});

it("drops a first-read time a day after it was noted and survives storage that fails", () => {
  const store = tabStore(), seen = sec + 10, questions = new Map([asked(9, "a", { asked_at: sec })]);
  page(store, "room-1", "owner-seat", seen)(seen, seen, questions);
  expect(roomReads(store, "room-1", "owner-seat", (seen + 86_399) * 1000).reads.size).toBe(1);
  const late = roomReads(store, "room-1", "owner-seat", (seen + 86_400) * 1000);
  expect(late.reads.size).toBe(0);
  late.keep((seen + 86_400) * 1000);
  expect(store.data.size).toBe(0);
  store.data.set("arsen.mailbox.v2.office-reads.room-1.owner-seat", "{not json");
  expect(roomReads(store, "room-1", "owner-seat", seen * 1000).reads.size).toBe(0);
  store.data.set("arsen.mailbox.v2.office-reads.room-1.owner-seat", JSON.stringify({ "a:9": "text", "a:10": seen }));
  expect([...roomReads(store, "room-1", "owner-seat", seen * 1000).reads]).toEqual([["a:10", seen]]);
  const broken = { getItem() { throw Error("blocked"); }, setItem() { throw Error("blocked"); }, removeItem() { throw Error("blocked"); } };
  for (const none of [broken, null]) {
    const memory = roomReads(none, "room-1", "owner-seat", seen * 1000);
    memory.reads.set("a:9", seen);
    expect(() => memory.keep(seen * 1000)).not.toThrow();
    expect(memory.reads.get("a:9")).toBe(seen);
  }
});
