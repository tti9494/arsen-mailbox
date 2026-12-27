// 새 디자인: 테마 가·나·다의 이름, 비서가 지금 무엇을 하는지, 누가 읽었는지, 방마다 붙는 공간 그림.
// 모두 방이 이미 받는 자료로만 만든다. 서버에 새로 묻는 것은 공간 그림 목록 하나뿐이다.
import { apiRequest } from "./api.js?v=2.3.0";
import { nowSeconds } from "./dom.js?v=2.3.0";
import { assistantStates } from "../space/office-feed.js";

export const LOOKS = Object.freeze([
  { id: "ga", label: "가 · 따뜻한", desc: "살구빛과 둥근 말풍선" },
  { id: "na", label: "나 · 또렷한", desc: "파란 단추와 진한 글씨" },
  { id: "da", label: "다 · 단정한", desc: "흰 바탕과 가벼운 글씨" },
]);

export function elapsed(seconds) {
  const s = Math.max(0, Math.floor(seconds)), m = Math.floor(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : m ? `${m}분 ${s % 60}초` : `${s}초`;
}

/** 비서마다 { tone, text, since }. tone: busy 일하는 중, ask 사람의 답을 기다림, called, done, fail, rest. */
export function assistantMoods(people, questions, actions, now = Date.now()) {
  const states = assistantStates({ people: people.map((p) => ({ id: p.participant_id, on: true })), questions, studio: null, now, actions,
    checks: new Map(people.map((p) => [p.participant_id, p.last_read_at])) });
  return new Map(people.map((p) => {
    const { state, since } = states.get(p.participant_id);
    return [p.participant_id, state === "working" ? { tone: "busy", text: "답하는 중", since: since / 1000 }
      : state === "approval" ? { tone: "ask", text: "답을 기다려요" }
      : state === "called" ? { tone: "called", text: "불렀어요" }
      : state === "done" ? { tone: "done", text: "답했어요" }
      : state === "failed" ? { tone: "fail", text: "답하지 못했어요" }
      : { tone: "rest", text: p.last_read_at || p.byok ? "쉬는 중" : "아직 안 들어왔어요" }];
  }));
}

/** 같은 얼굴이 둘 이상이면 두 번째부터 번호를 준다. 사진을 따로 고른 비서는 사진이 다르므로 세지 않는다. */
export function faceNumbers(people) {
  const seen = new Map(), numbers = new Map();
  for (const p of people) {
    if (p.kind !== "assistant" || p.is_owner || p.revoked || p.avatar_rev) continue;
    const face = p.avatar_preset ?? p.ai_type, n = (seen.get(face) ?? 0) + 1;
    seen.set(face, n);
    if (n > 1) numbers.set(p.participant_id, n);
  }
  return numbers;
}

/** 내 글을 읽은 사람과 비서. 글보다 늦게 들어왔거나 끊긴 자리, 방을 스스로 읽지 않는 자리는 세지 않는다. */
export function readMark(message, members, manual = () => false, knows = () => false) {
  const others = members.filter((p) => p.participant_id !== message.participant_id && !p.revoked && !p.byok && !manual(p) &&
    p.assistant_enabled !== 0 && p.assistant_enabled !== false && !(p.created_at > message.created_at));
  const readers = others.filter((p) => p.last_read_at > message.created_at || knows(p));
  if (!others.length) return null;
  return { text: !readers.length ? "아직 안 읽음" : readers.length === others.length ? "모두 읽음" : `${readers.length}명 읽음`,
    title: readers.length ? `읽음: ${readers.map((p) => p.displayName ?? p.name).join(", ")}` : "" };
}

/** 일하는 시간은 화면에서 1초마다 센다. 화면 읽기 도구에는 읽어 주지 않는다. */
export function tick(root = document) {
  for (const node of root.querySelectorAll("[data-since]")) node.textContent = elapsed(nowSeconds() - Number(node.dataset.since));
}
if (typeof window !== "undefined") window.setInterval?.(() => { if (!document.hidden) tick(); }, 1000);

/** 방마다 쓰는 공간의 그림 주소. 못 읽으면 빈 목록이고, 방 목록은 그림 없이 그대로 보인다. */
export async function roomPictures(auth) {
  const [{ catalog, ownProduct }, { pictureOf }, mine] = await Promise.all([
    import("../space/themes.js"), import("./my-space.js?v=1"), apiRequest("/api/custom-spaces", auth)]);
  const products = [...await catalog(), ...mine.spaces.map(ownProduct)];
  return new Map(mine.rooms.map((row) => [row.room_id, pictureOf(products.find((p) => p.id === row.room_scene) ?? products[0])]));
}
