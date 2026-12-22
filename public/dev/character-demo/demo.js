// Browser-only fixture. Messages, activity and settings live for this page load.
import { mountSpace } from "/space/room.js";
import { local } from "/space/office-feed.js";
const names = [
  "솔비",
  "부이",
  "구름송이",
  "피클",
  "뮤즈",
  "큐",
  "인디",
  "토리",
  "초록이",
  "서윤",
  "하람",
  "누리",
  "나래",
  "윤슬",
  "미루",
  "은솔",
  "다온",
  "하크",
  "보리",
  "해나",
];
const types = [
  "other",
  "vooy",
  "other",
  "pickle",
  "muse",
  "cue",
  "gemini",
  "instinct",
  "pickle",
  "claude",
  "chatgpt",
  "keyring",
  "muse",
  "cue",
  "claude",
  "gemini",
  "instinct",
  "hark",
  "chatgpt",
  "vooy",
];
let members = names.map((name, i) => ({
  name,
  participant_id: "demo-" + i,
  kind: "assistant",
  ai_type: types[i],
  office_slot: i,
  assistant_enabled: 1,
}));
const hero = members[17].participant_id,
  guest = "visitor";
let messages = [],
  room,
  director,
  stop = false,
  draft = "";
const add = (id, text) => {
  messages = [
    ...messages,
    {
      id: messages.length + 1,
      participant_id: id,
      created_at: Math.floor(Date.now() / 1000),
      human_origin: id === guest,
      text,
    },
  ];
  room.refresh();
};
const jobs = members.map((m, i) => ({
  id: i + 1,
  person: m.participant_id,
  model: "시험",
  mode: "mention",
  state: "working",
  source: 0,
  queued: null,
  started: null,
}));
const studio = { bindings: [], jobs, labels: {}, policy: {}, editable: false };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function tour(office) {
  const actor = office.sim.actors.get(hero);
  const waiting = async (check) => {
    while (!check()) {
      if (stop || office !== director || !document.querySelector(".live-canvas")) throw Error("closed");
      await pause(70);
    }
  };
  const delay = async (seconds) => {
    const end = office.sim.time + seconds;
    await waiting(() => office.sim.time >= end);
  };
  const phase = (value) => (document.body.dataset.tour = value);
  const release = () => {
    studio.jobs = studio.jobs.filter((j) => j.person !== hero);
    room.refresh();
  };
  director = office;
  studio.jobs = jobs.filter((_, i) => [0, 4, 10, 13, 17].includes(i));
  room.refresh();
  await delay(1.1);
  office.focus(hero, true, 8.8);
  phase("회의실로 이동");
  release();
  const meeting = office.sim.spots.find((s) => s.id.startsWith("meet-") && !s.holder);
  if (!meeting || !office.sim.visit(hero, meeting.id)) return;
  await waiting(() => actor.at === meeting && actor.phase === "seated");
  phase("회의실 착석");
  await delay(2.4);
  add(guest, "@하크 회의에서 정한 내용을 정리해 주세요.");
  studio.jobs.push({ ...jobs[17], source: messages.length, state: "waiting", started: null, queued: Date.now() });
  room.refresh();
  phase("자리로 이동");
  await waiting(() => actor.at === actor.home && actor.phase === "seated");
  Object.assign(studio.jobs.at(-1), { state: "working", started: Date.now() });
  room.refresh();
  phase("타자");
  await delay(3);
  add(hero, "네, 회의 메모를 정리하고 있어요.");
  phase("말풍선");
  await delay(4.5);
  release();
  const next =
    office.sim.spots.find((s) => s.kind === "chair" && s.place === "대회의실" && !s.holder) ||
    office.sim.spots.find((s) => s.sit && s.kind !== "desk" && !s.holder);
  if (!next || !office.sim.visit(hero, next.id)) return;
  phase("일어나 이동");
  await waiting(() => actor.at === next && actor.phase === "seated");
  phase(next.place + " 재착석");
  await delay(3.5);
  office.overview();
  phase("전체 보기");
}
let roomScene = "gureumsongi-study";
local.runtime = () => ({
  roomThemes: {
    read: async () => ({ room_scene: roomScene }),
    apply: async (product) => ({ room_scene: (roomScene = product.id) }),
  },
  panel: document.createElement("div"),
  select() {},
  start() {},
  close() {
    stop = true;
  },
  snapshot: () => studio,
  status: () => ({ message: "", pending: false }),
  officeOpened(office) {
    tour(office).catch((e) => {
      if (e.message !== "closed") console.error(e);
    });
  },
});
const entry = document.querySelector(".room-space-entry");
room = mountSpace(entry, {
  title: () => "비서들의 작업실 · 동작 시연",
  roomId: "character-demo",
  guest: false,
  themeAuth: () => ({}),
  failure: (e) => e.message,
  members: () => members,
  messages: () => messages,
  more: () => false,
  imageUploads: () => false,
  calling: () => "mentioned",
  post: (text) => add(guest, text),
  toggle(id, on) {
    members = members.map((p) => (p.participant_id === id ? { ...p, assistant_enabled: Number(on) } : p));
    room.refresh();
  },
  draft: {
    read: () => draft,
    write: (text) => {
      draft = text;
    },
    sent: (text) => {
      if (draft.trim() === text) draft = "";
    },
  },
});
if (matchMedia("(min-width:900px) and (min-height:520px)").matches) entry.querySelector(".office-bar button").click();
