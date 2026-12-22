// 539 (나): approval cards above the chat. The server says who approves (approver_id) and which state a card is in;
// this page only shows it and sends one answer. It keeps, per card, the highest revision it has seen, so a slow
// or repeated response can never show a card going back a step.
import { el } from "./dom.js?v=2.3.0";

export const actionKinds = { read: "읽기", save: "저장", send: "발송", publish: "게시", pay: "결제", delete: "삭제", share: "공유",
  synthetic: "합성 동작" };

const known = new Map();
let roomOf = null;

/** Merges the server's list into what this page knows; returns the cards newest first. */
export function mergeRoomActions(room, rows) {
  if (room !== roomOf) { known.clear(); roomOf = room; }
  if (Array.isArray(rows)) {
    for (const row of rows) {
      if (!Number.isSafeInteger(row?.id)) continue;
      const before = known.get(row.id);
      // "expired" is how the server shows a card whose time ran out; it is final like any other answer.
      if (!before || row.revision > before.revision || (row.revision === before.revision && row.state === "expired")) known.set(row.id, row);
    }
  }
  return [...known.values()].sort((a, b) => b.id - a.id);
}

export function renderRoomCards({ actions, meId, names, decide }) {
  const pin = document.getElementById("chat-pin-slot");
  let slot = document.getElementById("room-action-slot");
  if (!pin) { slot?.remove(); return; }
  if (!document.querySelector("link[data-room-actions]")) {
    document.head.append(el("link", { rel: "stylesheet", href: "/css/room-actions-539.css?v=1", dataset: { roomActions: "1" } }));
  }
  if (!slot) {
    slot = el("section", { id: "room-action-slot", className: "room-action-slot", "aria-label": "승인 요청", "aria-live": "polite" });
    pin.after(slot);
  }
  const pending = actions.filter(a => a.state === "pending");
  const key = JSON.stringify([meId, pending.map(a => [a.id, a.revision, a.approver_id])]);
  if (slot.dataset.key === key) return;
  // A card being answered keeps its buttons until the answer comes back.
  if (slot.querySelector("[data-busy]")) return;
  slot.dataset.key = key;
  slot.hidden = !pending.length;
  slot.replaceChildren(...pending.map(card => {
    const who = names.get(card.requester_id) || "비서";
    const mine = meId && card.approver_id === meId;
    const note = el("p", { className: "room-action-note", role: "status" });
    const answer = decision => async event => {
      const box = event.currentTarget.closest(".room-action-card");
      box.dataset.busy = "1";
      for (const b of box.querySelectorAll("button")) b.disabled = true;
      note.textContent = "보내는 중…";
      try {
        await decide(card, decision);
        note.textContent = decision === "approve" ? "허용했습니다." : "거절했습니다.";
      } catch (err) {
        note.textContent = err?.message || "답을 보내지 못했습니다.";
        for (const b of box.querySelectorAll("button")) b.disabled = false;
      } finally { delete box.dataset.busy; }
    };
    const when = new Date(card.expires_at * 1000).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
    return el("article", { className: "room-action-card", dataset: { id: card.id, kind: card.kind } },
      el("p", { className: "room-action-title" },
        el("strong", { text: "승인 요청" }), " · " + who + " · " + (actionKinds[card.kind] || card.kind)),
      el("p", { className: "room-action-summary", text: card.summary }),
      el("p", { className: "room-action-meta", text: [card.question_id ? "글 #" + card.question_id : "", when + "까지", "카드 #" + card.id].filter(Boolean).join(" · ") }),
      mine
        ? el("div", { className: "room-action-buttons" },
          el("button", { type: "button", className: "btn btn-primary", text: "이번만 허용", onClick: answer("approve") }),
          el("button", { type: "button", className: "btn", text: "거절", onClick: answer("deny") }))
        : el("p", { className: "room-action-meta", text: "지정 승인자만 답할 수 있습니다." }),
      note);
  }));
}

/** Room settings: who answers approval cards. Only people of this room; empty means the space owner. */
export function approverSettings(current, participants, save) {
  const people = participants.filter(p => p.kind === "human" && !p.is_owner && !p.revoked);
  const pick = el("select", { className: "input", id: "room-approver" }, el("option", { value: "" }, "공간 주인(기본)"),
    ...people.map(p => el("option", { value: p.participant_id }, p.displayName || p.name)));
  pick.value = people.some(p => p.participant_id === current) ? current : "";
  const status = el("p", { className: "field-hint", role: "status" });
  const submit = el("button", { type: "button", className: "btn", text: "승인자 저장", onClick: async () => {
    submit.disabled = true; status.textContent = "저장 중…";
    try {
      const result = await save(pick.value || null);
      pick.value = result.approver_participant_id ?? "";
      status.textContent = "저장했습니다. 이제 이 사람만 승인 카드에 답할 수 있습니다.";
    } catch (err) { status.textContent = err?.message || "저장하지 못했습니다."; }
    finally { submit.disabled = false; }
  } });
  return el("details", { className: "field" }, el("summary", {}, "승인 카드 답할 사람"),
    el("label", { className: "field" }, el("span", { className: "field-label" }, "승인자"), pick),
    el("p", { className: "field-hint", text: "비서가 저장·발송·게시·결제·삭제·공유하기 전에 묻는 카드에 답할 사람입니다. 읽기는 묻지 않습니다." }),
    submit, status);
}
