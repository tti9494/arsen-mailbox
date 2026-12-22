// Turns the room's own records into each assistant's state and the activity log.
// Inputs are what the room already polls: question targets, messages and the roster.
export const stateLabels = { off: "꺼짐", waiting: "대기", called: "호명됨", working: "답변 중", approval: "승인 대기", done: "완료",
  failed: "실패", unknown: "알 수 없음" };

// 539: the four stages a room shows for work it asked of its assistants. Several states share a stage; states that
// say nothing about such work (off, waiting, unknown) have none. Unknown is never counted as a failure.
export const stages = [
  { id: "accepted", label: "접수", states: ["called"] },
  { id: "running", label: "실행 중", states: ["working"] },
  { id: "approval", label: "승인 대기", states: ["approval"] },
  { id: "finished", label: "완료·실패", states: ["done", "failed"] },
];
export const stageOf = state => stages.find(s => s.states.includes(state))?.id ?? null;
// The mark a person carries on the maps: its stage, except that a failure is told apart from a completion.
export const stageMark = state => state === "failed" ? "failed" : stageOf(state) ?? "";

// The local preview registers its runtime connection here (public/js/air-studio-entry.js). Nothing else sets it,
// so a deployed room has no runtime: it never asks for one and shows assistant settings read-only.
export const local = { runtime: null };

const doneHold = 30_000, openLimit = 86_400, readLimit = 600, staleJob = 300_000;
// An assistant's own "started" mark counts for ten minutes; a server BYOK call that has not settled in five is stale.
const startLimit = 600, attemptLimit = 300;
// What the room records say about one open target beyond asked and read. Exported for the task list and tests.
export function openWork(target, now) {
  if (target.attempt === "failed") return { state: "failed", detail: "내 AI 키 호출 실패" };
  if (target.awaiting_previous === 1) return null;
  if (Number.isFinite(target.started_at) && now / 1000 - target.started_at < startLimit)
    return { state: "working", detail: "시작함", since: target.started_at * 1000 };
  if (target.attempt === "pending" && now / 1000 - target.asked_at < attemptLimit)
    return { state: "working", detail: "내 AI 키 호출 중", since: target.asked_at * 1000 };
  if (Number.isFinite(target.started_at)) return { state: "called", detail: "시작 후 10분 넘게 답 없음" };
  return null;
}
const clip = (text, length) => {
  const letters = Array.from(String(text || "").replace(/\s+/g, " ").trim());
  return letters.length > length ? letters.slice(0, length).join("").trimEnd() + "…" : letters.join("");
};
const source = id => id ? "글 #" + id : "예약 실행";
// Within one second a question comes before the call it causes, and the call before the reading and the work.
const steps = { ask: 0, called: 1, schedule: 1, read: 2, working: 2, done: 3, unknown: 3, say: 4, toggle: 5, config: 5 };

// The second each assistant was first seen to have read each question: "assistant:question" → second.
// The ten minutes an unanswered question stays 호명됨 after being read run from this moment, and the log's 확인함
// entry carries the same moment. A later read of the room is not a new reading of that question, so it never moves it.
// Both times are whole seconds. A read in the same second as the question may have finished before the question
// existed, so only a read in a later second is taken as a reading of it.
// Kept for the life of the page; a caller may pass its own Map as `reads` (the room passes one from roomReads below).
const firstReads = new Map();
function firstRead(reads, who, question, asked, read) {
  const key = who + ":" + question;
  if (!reads.has(key) && Number.isFinite(read) && read > asked) {
    reads.set(key, read);
    if (reads.size > 4000) reads.delete(reads.keys().next().value);
  }
  return reads.get(key);
}

// One room's first-read times as one viewer has seen them, kept in the tab's session storage so that reloading the
// page does not forget when a question was first read. Each room and each viewer has its own entry. Only assistant id,
// question number and second are stored, never text or keys, and a time is dropped a day after it was noted.
export function roomReads(store, room, viewer, now = Date.now()) {
  const key = "arsen.mailbox.v2.office-reads." + room + "." + viewer, reads = new Map();
  let saved = "";
  try {
    saved = store.getItem(key) || "";
    for (const [mark, at] of Object.entries(JSON.parse(saved || "{}"))) {
      if (typeof at === "number" && now / 1000 - at < openLimit) reads.set(mark, at);
    }
  } catch { /* Storage that is unavailable or unreadable: this page starts with no memory. */ }
  return {
    reads,
    keep(now = Date.now()) {
      for (const [mark, at] of reads) if (now / 1000 - at >= openLimit) reads.delete(mark);
      const next = reads.size ? JSON.stringify(Object.fromEntries(reads)) : "";
      if (next === saved) return;
      try {
        if (next) store.setItem(key, next); else store.removeItem(key);
        saved = next;
      } catch { /* Keeps working from memory. */ }
    },
  };
}

function targetsOf(questions, id) {
  const list = [];
  for (const rows of questions?.values() ?? []) {
    const target = rows.get(id);
    if (target) list.push(target);
  }
  return list;
}

// people: [{id, on}]. checks: Map(id → the second the assistant last read the room). now: milliseconds.
// studio: the local runtime's bindings and jobs, or null where there is no runtime.
// 539 (나): what approval cards say about their requesting assistant. Pending → 승인 대기; approved or running →
// 답변 중 (the work goes on); a recent end shows for as long as a reply would.
const actionKind = { read: "읽기", save: "저장", send: "발송", publish: "게시", pay: "결제", delete: "삭제", share: "공유", synthetic: "합성 동작" };
const actionEnd = { denied: "거절됨", failed: "실행기 없음", expired: "시간 만료" };
export function actionState(card) {
  return card.state === "pending" ? "approval" : card.state === "approved" || card.state === "executing" ? "working"
    : card.state === "succeeded" ? "done" : "failed";
}
export function actionItems(actions = [], now = Date.now()) {
  return actions.filter(a => now / 1000 - a.updated_at < openLimit || ["pending", "approved", "executing"].includes(a.state)).map(a => ({
    key: "act:" + a.id, who: a.requester_id, state: actionState(a), question: a.question_id, reply: null,
    at: a.updated_at * 1000, seconds: a.decided_at && a.state !== "pending" ? Math.max(0, a.decided_at - a.created_at) : null,
    origin: a.kind === "read" ? "읽기 · 자동" : "승인 · " + (actionKind[a.kind] || a.kind),
    summary: a.summary, detail: a.state === "failed" && a.failure_code === "no_executor" ? actionEnd.failed : actionEnd[a.state] ?? "",
  }));
}

export function assistantStates({ people, questions, checks, studio, now, reads = firstReads, actions = [] }) {
  const states = new Map();
  for (const person of people) {
    const bound = !!studio?.bindings.some(b => b.person === person.id);
    const job = studio?.jobs.find(j => j.person === person.id);
    const set = (state, detail = "", since = null) => states.set(person.id, { state, label: stateLabels[state], detail, since, bound, job: job?.id });
    if (!person.on) { set("off", "비서 접근이 꺼져 있습니다."); continue; }
    const cards = actions.filter(a => a.requester_id === person.id && a.kind !== "read");
    const waiting = cards.find(a => a.state === "pending");
    if (waiting) { set("approval", "카드 #" + waiting.id + " · " + (actionKind[waiting.kind] || waiting.kind), waiting.created_at * 1000); continue; }
    const going = cards.find(a => a.state === "approved" || a.state === "executing");
    if (going) { set("working", "카드 #" + going.id + " · 승인됨", (going.decided_at ?? going.updated_at) * 1000); continue; }
    // "답변 중" needs proof that an answer has started. A running job is the only such proof.
    if (job && job.ended == null && job.state === "working") { set("working", source(job.source), job.started); continue; }
    if (job && job.ended == null && job.state === "waiting") { set("called", source(job.source), job.queued); continue; }
    // An assistant run by the local runtime is described by its jobs. One that reads the room on its own schedule is
    // described by its question targets: asked, then read, then answered. Reading a question is not answering it,
    // so a read question still counts as called.
    const targets = bound ? [] : targetsOf(questions, person.id);
    const open = targets.filter(t => !Number.isFinite(t.answered_at) && now / 1000 - t.asked_at < openLimit)
      .sort((a, b) => b.asked_at - a.asked_at)[0];
    if (open) {
      const work = openWork(open, now);
      if (work) { set(work.state, source(open.question_id) + " · " + work.detail, work.since ?? open.asked_at * 1000); continue; }
      const first = firstRead(reads, person.id, open.question_id, open.asked_at, checks?.get(person.id));
      if (open.awaiting_previous === 1) { set("called", source(open.question_id) + " · 앞 답변 대기", open.asked_at * 1000); continue; }
      if (first === undefined) { set("called", source(open.question_id) + " · 확인 대기", open.asked_at * 1000); continue; }
      if (now / 1000 - first < readLimit) { set("called", source(open.question_id) + " · 확인함 · 답변 대기", open.asked_at * 1000); continue; }
    }
    if (job?.state === "done" && now - job.ended < doneHold) { set("done", source(job.source) + (job.reply ? " · 답글 #" + job.reply : ""), job.ended); continue; }
    const answered = targets.filter(t => Number.isFinite(t.answered_at)).sort((a, b) => b.answered_at - a.answered_at)[0];
    if (answered && now - answered.answered_at * 1000 < doneHold) {
      set("done", source(answered.question_id) + (answered.reply_id ? " · 답글 #" + answered.reply_id : ""), answered.answered_at * 1000);
      continue;
    }
    if (job?.state === "unknown" && now - (job.ended ?? job.queued) < (job.ended == null ? staleJob : doneHold)) {
      set("unknown", source(job.source) + " · 실행 결과를 알 수 없습니다.", job.ended ?? job.queued);
      continue;
    }
    set("waiting");
  }
  return states;
}

// 539: the work the room asked of the shown assistants, newest first, each item in one state of `stages`.
// A runtime-bound assistant is described by its jobs, any other by its question targets, as in assistantStates.
// Questions older than a day without an answer are left out rather than called failed. `extra` carries items
// that come from elsewhere (approval cards) in the same shape.
export function workItems({ people, questions, studio, now, extra = [] }) {
  const items = [], staff = new Set(people.map(p => p.id));
  const bound = new Set(studio?.bindings.map(b => b.person));
  for (const job of studio?.jobs ?? []) {
    if (!staff.has(job.person)) continue;
    const state = job.ended == null ? (job.state === "working" ? "working" : job.state === "waiting" ? "called" : null)
      : job.state === "done" ? "done" : null;
    if (!state || (state === "done" && now - job.ended >= openLimit * 1000)) continue;
    items.push({ key: "job:" + job.id, who: job.person, state, question: job.source || null, reply: job.reply || null,
      at: job.ended ?? job.started ?? job.queued, origin: job.source ? "로컬 실행" : "예약 실행",
      seconds: job.ended ? Math.max(0, Math.round((job.ended - job.queued) / 1000)) : null });
  }
  for (const [id, rows] of questions ?? []) {
    for (const t of rows.values()) {
      const who = t.participant_id;
      if (!staff.has(who) || bound.has(who)) continue;
      const origin = t.attempt ? "내 AI 키" : Number.isFinite(t.started_at) ? "연결 비서" : t.direct ? "직접 호명" : "함께 호출";
      const base = { key: "q:" + id + ":" + who, who, question: id, origin };
      if (Number.isFinite(t.answered_at)) {
        if (now / 1000 - t.answered_at < openLimit) items.push({ ...base, state: "done", reply: t.reply_id, at: t.answered_at * 1000,
          seconds: Math.max(0, t.answered_at - t.asked_at) });
        continue;
      }
      if (now / 1000 - t.asked_at >= openLimit) continue;
      const work = openWork(t, now);
      items.push({ ...base, state: work?.state ?? "called", reply: null, at: work?.since ?? t.asked_at * 1000, seconds: null,
        detail: work?.detail ?? (t.awaiting_previous === 1 ? "앞 답변 대기" : "") });
    }
  }
  for (const item of extra) if (staff.has(item.who) || item.who == null) items.push(item);
  return items.sort((a, b) => b.at - a.at);
}

export function createFeed(limit = 150) {
  const seen = new Set();
  let entries = [], last = null, serial = 0;
  return {
    // Returns the log, oldest first. The same record is logged once however often the room is polled.
    observe({ people, names, questions, messages, checks, studio, now, reads = firstReads }) {
      const fresh = [];
      const add = (key, at, who, kind, text, ref = null, name = names?.get(who) || "") => {
        if (seen.has(key) || !Number.isFinite(at)) return;
        seen.add(key);
        fresh.push({ key, at, who, name, kind, text, ref, order: serial++ });
      };
      const staff = new Set(people.map(p => p.id));
      // A runtime-bound assistant is logged from its jobs; its question targets would repeat or contradict them.
      const bound = new Set(studio?.bindings.map(b => b.person));
      const mode = id => studio?.labels?.modes?.[id] || id, model = id => studio?.labels?.models?.[id] || id;
      for (const job of [...(studio?.jobs ?? [])].reverse()) {
        if (!staff.has(job.person)) continue;
        const ref = job.source || null, tag = job.person + ":" + (ref ?? "job" + job.id);
        if (ref) add("called:" + tag, job.queued, job.person, "called", "실행 요청 · " + source(ref) + " · " + mode(job.mode) + " · " + model(job.model), ref);
        else add("called:" + tag, job.queued, job.person, "schedule", "예약 실행 · " + model(job.model));
        if (job.started) add("working:" + tag, job.started, job.person, "working", "답변 중 · " + source(ref), ref);
        if (job.ended && job.state === "done") {
          add("done:" + job.person + ":" + (job.reply ?? "job" + job.id), job.ended, job.person, "done",
            "완료 · " + (job.reply ? "답글 #" + job.reply : source(ref)) + " · " + Math.max(0, Math.round((job.ended - job.queued) / 1000)) + "초", job.reply);
        } else if (job.state === "unknown") add("unknown:" + job.id, job.ended ?? job.queued, job.person, "unknown", "실행 결과 알 수 없음 · " + source(ref), ref);
      }
      for (const [id, rows] of questions ?? []) {
        for (const target of rows.values()) {
          const who = target.participant_id;
          if (!staff.has(who) || bound.has(who)) continue;
          add("called:" + who + ":" + id, target.asked_at * 1000, who, "called", "호명됨 · 글 #" + id + (target.awaiting_previous === 1 ? " · 앞 답변 대기" : ""), id);
          const first = firstRead(reads, who, id, target.asked_at, checks?.get(who));
          if (Number.isFinite(target.answered_at)) {
            add("done:" + who + ":" + (target.reply_id ?? "q" + id), target.answered_at * 1000, who, "done",
              "완료 · " + (target.reply_id ? "답글 #" + target.reply_id : "글 #" + id) + " · " + Math.max(0, target.answered_at - target.asked_at) + "초", target.reply_id);
          } else if (first !== undefined) {
            add("read:" + who + ":" + id, first * 1000, who, "read", "확인함 · 글 #" + id, id);
          }
        }
      }
      for (const m of (messages ?? []).slice(-40)) {
        const who = m.relayed_for || m.participant_id;
        if (!m.text) continue;
        if (staff.has(who)) add("say:" + m.id, m.created_at * 1000, who, "say", "글 #" + m.id + " “" + clip(m.text, 40) + "”", m.id);
        else if (m.human_origin || m.sender_kind === "human") {
          add("ask:" + m.id, m.created_at * 1000, who || null, "ask", "글 #" + m.id + " “" + clip(m.text, 40) + "”", m.id,
            names?.get(who) || m.sender || "사람");
        }
      }
      if (last) {
        for (const person of people) {
          const before = last.on.get(person.id);
          if (before !== undefined && before !== person.on) add("toggle:" + person.id + ":" + serial, now, person.id, "toggle", "비서 접근 " + (person.on ? "ON" : "OFF"));
        }
        for (const binding of studio?.bindings ?? []) {
          const before = last.revs.get(binding.person);
          if (before !== undefined && before !== binding.rev && staff.has(binding.person)) {
            add("config:" + binding.person + ":" + binding.rev, now, binding.person, "config", "설정 변경 · " + mode(binding.mode) + " · " + model(binding.model));
          }
        }
      }
      last = { on: new Map(people.map(p => [p.id, p.on])),
        revs: studio ? new Map(studio.bindings.map(b => [b.person, b.rev])) : last?.revs ?? new Map() };
      if (fresh.length) {
        entries = [...entries, ...fresh].sort((a, b) => a.at - b.at || steps[a.kind] - steps[b.kind] || a.order - b.order).slice(-limit);
      }
      return entries;
    },
    get entries() { return entries; },
  };
}
