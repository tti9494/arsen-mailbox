import { el, icon } from "./dom.js?v=2.3.0";
import { REACTIONS } from "./chat-reactions.js";

export function bindMessageMenu(bubble, open) {
  const interactive = (event) => event.target.closest("a, button, video, input");
  let touch;
  const cancel = () => { clearTimeout(touch?.timer); touch = null; };
  bubble.addEventListener("contextmenu", (event) => {
    if (interactive(event) || window.getSelection()?.toString()) return;
    event.preventDefault();
    open();
  });
  bubble.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch" || !event.isPrimary || interactive(event)) return;
    cancel();
    touch = { x: event.clientX, y: event.clientY, timer: setTimeout(() => { cancel(); open(); }, 550) };
  });
  bubble.addEventListener("pointermove", (event) => {
    if (touch && Math.hypot(event.clientX - touch.x, event.clientY - touch.y) > 12) cancel();
  });
  for (const type of ["pointerup", "pointercancel", "pointerleave"]) bubble.addEventListener(type, cancel);
}

export function buildReactionChips(items) {
  if (!items?.length) return null;
  return el("div", { className: "chat-reaction-chips", "aria-label": "글 반응" },
    ...items.map(({ key, count, mine }) => {
      const [emoji, label] = REACTIONS[key];
      return el("span", { className: `chip${mine ? " chip-connected" : ""}`, title: label,
        "aria-label": `${label} ${count}명${mine ? " · 내 반응 포함" : ""}`, text: `${emoji} ${count}` });
    }));
}

export function buildPinnedBanner(pin, jump, ready) {
  if (!pin) return null;
  const preview = String(pin.text || "").replace(/\s+/g, " ").trim();
  return el("details", { className: "chat-pin" },
    el("summary", null,
      el("span", { className: "chat-pin-head", text: `공지 #${pin.id} · ${pin.sender}` }),
      preview ? el("span", { className: "chat-pin-preview", text: preview }) : null),
    el("p", { className: "chat-pin-text", text: pin.text || "본문 없는 글" }),
    el("button", { type: "button", className: "btn btn-sm", disabled: !ready,
      text: "대화에서 보기", onClick: () => jump(pin.id) }));
}

export function createChatActions() {
  const reactions = new Map();
  let pin = null;
  let active = null;

  function close(restoreFocus = false) {
    if (!active) return;
    const { dialog, restore } = active;
    active = null;
    dialog.close();
    dialog.remove();
    if (restoreFocus) restore();
  }

  function open({ message, isCurrent, restore, reply, remove, react, pinMessage, onError, thread }) {
    if (!isCurrent() || active?.id === message.id) return;
    close();
    let busy = false;
    const feedback = el("p", { role: "status", className: "field-hint" });
    const reactionButtons = new Map();
    const button = (label, onClick) => el("button", { className: "btn btn-sm", type: "button", text: label, onClick });
    const controls = el("div", { className: "chat-action-buttons", role: "group", "aria-label": "이모지 반응" },
      ...(react ? Object.entries(REACTIONS).map(([key, [emoji, label]]) => {
        const control = button(emoji, async () => {
          if (busy || !isCurrent()) return;
          busy = true;
          try { await react(key, control.getAttribute("aria-pressed") !== "true"); }
          catch (err) { feedback.textContent = onError(err); }
          finally { busy = false; }
        });
        control.setAttribute("aria-label", label);
        control.setAttribute("title", label);
        reactionButtons.set(key, control);
        return control;
      }) : []));
    const actions = el("div", { className: "chat-action-buttons" },
      message.text ? button("본문 복사", async () => {
        if (!isCurrent()) return;
        try {
          await navigator.clipboard.writeText(message.text);
          feedback.textContent = "본문을 복사했습니다.";
        } catch { feedback.textContent = "클립보드에 복사하지 못했습니다."; }
      }) : null,
      button("답장", () => { close(); if (isCurrent()) reply(); }),
      thread ? button("스레드", () => { close(); if (isCurrent()) thread(); }) : null,
      pinMessage ? button(pin?.id === message.id ? "공지 내리기" : "공지로 올리기", async () => {
        if (busy || !isCurrent()) return;
        busy = true;
        try {
          await pinMessage(pin?.id === message.id ? null : message.id);
          if (active?.dialog === dialog) close(true);
        }
        catch (err) { feedback.textContent = onError(err); }
        finally { busy = false; }
      }) : null,
      remove ? button("글 삭제", () => { close(true); if (isCurrent()) void remove(); }) : null);
    const dialog = el("dialog", { className: "chat-action-dialog", "aria-labelledby": "chat-action-heading" },
      el("header", { className: "sheet-header" },
        el("h2", { className: "pane-title", id: "chat-action-heading", text: `글 #${message.id}` }),
        el("button", { type: "button", className: "icon-btn", "aria-label": "창 닫기", onClick: () => close(true) }, icon("close"))),
      el("div", { className: "sheet-body" }, react ? controls : null, actions, feedback));
    const refresh = () => {
      const current = reactions.get(message.id) ?? [];
      for (const [key, control] of reactionButtons)
        control.setAttribute("aria-pressed", String(current.some((r) => r.key === key && r.mine)));
    };
    dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(true); });
    active = { id: message.id, dialog, restore, refresh };
    refresh();
    document.body.append(dialog);
    dialog.showModal();
    (reactionButtons.values().next().value ?? actions.firstElementChild)?.focus();
  }

  return {
    open, close,
    items: (id) => reactions.get(id),
    pinned: () => pin,
    setPin: (next) => { pin = next; },
    setReactions({ id, items }) {
      if (items.length) reactions.set(id, items);
      else reactions.delete(id);
      if (active?.id === id) active.refresh();
    },
    merge(data) {
      if (!data) return;
      for (const id of data.checked_ids) reactions.delete(id);
      for (const { id, items } of data.reactions) if (items.length) reactions.set(id, items);
      pin = data.pin;
      active?.refresh();
    },
    keep(ids, cutoff) {
      for (const id of reactions.keys()) if (!ids.has(id)) reactions.delete(id);
      if (active && !ids.has(active.id)) close(true);
      if (pin?.created_at <= cutoff) { pin = null; return true; }
      return false;
    },
    reset() {
      close();
      reactions.clear();
      pin = null;
    },
  };
}
