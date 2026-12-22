import { el, icon, installModalFocusTrap } from "./dom.js?v=2.3.0";

const PREFERENCE = "arsen-mailbox-room-guide";
const STEPS = [
  {
    target: ['[data-room-guide-anchor="add"]', '[data-room-guide-anchor="participants"]'],
    icon: "users",
    title: "함께 쓸 사람과 비서 넣기",
    text: "참가자에서 ‘참가자 넣기’를 선택하세요. 사람에게는 그 사람의 초대 링크를, 비서에게는 해당 비서의 연결 문구를 전달하세요.",
  },
  {
    target: [".quick-prompts"],
    icon: "mail",
    title: "글에서 비서 이름 부르기",
    text: "비서를 넣으면 입력칸 위에 @이름 버튼이 생겨요. 버튼을 눌러 글에 이름을 넣고 질문을 적어 보내세요.",
  },
  {
    target: [".room-space-entry > button"],
    icon: "panel",
    title: "공간에서 비서 자리 보기",
    text: "공간을 열면 3D와 2D에서 비서 자리를 볼 수 있어요. 공간 주인은 자리를 골라 그 비서의 접근을 켜거나 끌 수 있어요.",
  },
  {
    target: ['[data-room-guide-anchor="keys"]'],
    icon: "shield",
    title: "열쇠와 복구 코드 따로 보관하기",
    text: "공간 열쇠는 비밀번호 관리자 같은 안전한 곳에, 일회용 복구 코드는 별도의 안전한 곳에 보관하세요. 관리는 설정의 ‘공간 열쇠·복구’에서 할 수 있어요.",
  },
];

function visibleBox(node) {
  if (!node?.getClientRects().length) return null;
  const { left, top, right, bottom } = node.getBoundingClientRect();
  if (right <= 0 || bottom <= 0 || left >= innerWidth || top >= innerHeight) return null;
  return { left: Math.max(0, left), top: Math.max(0, top),
    right: Math.min(innerWidth, right), bottom: Math.min(innerHeight, bottom) };
}

export function createRoomGuide(root) {
  let shownAutomatically = false;
  let active = null;

  function open({ automatic = false, trigger = document.activeElement } = {}) {
    if (active || !root.querySelector("#composer-textarea") || document.querySelector("dialog[open]")) return;
    if (automatic) {
      if (shownAutomatically || document.hidden || document.getElementById("sheet-root")?.childElementCount ||
          trigger?.matches("input, select, textarea, [contenteditable]") ||
          root.querySelector("#composer-textarea").value) return;
      try { if (localStorage.getItem(PREFERENCE)) return; } catch { /* In-memory fallback. */ }
      shownAutomatically = true;
      try { localStorage.setItem(PREFERENCE, "started"); } catch { /* In-memory fallback. */ }
    }

    let index = 0;
    let frame = 0;
    const heading = el("h2", { id: "room-guide-heading", tabindex: "-1", onKeyDown: e => {
      if (e.key === "Tab" && e.shiftKey) {
        e.preventDefault();
        next.focus();
      }
    } });
    const detail = el("p", { id: "room-guide-detail", className: "room-guide-detail" });
    const count = el("p", { className: "room-guide-count" });
    const glyph = el("span", { className: "room-guide-icon", "aria-hidden": "true" });
    const ring = el("div", { className: "room-guide-ring", "aria-hidden": "true", hidden: true });
    const previous = el("button", { type: "button", className: "btn", onClick: () => show(index - 1) }, "이전");
    const skip = el("button", { type: "button", className: "btn btn-ghost", onClick: () => close("skipped") }, "건너뛰기");
    const next = el("button", { type: "button", className: "btn btn-primary", onClick: () => {
      if (index === STEPS.length - 1) close("completed");
      else show(index + 1);
    } });
    const card = el("div", { className: "room-guide-card" },
      el("header", { className: "room-guide-header" }, glyph, count), heading, detail,
      el("div", { className: "room-guide-actions" }, skip, previous, next));
    const dialog = el("dialog", { className: "room-guide", "aria-labelledby": heading.id, "aria-describedby": detail.id,
      onCancel: e => { e.preventDefault(); close("skipped"); } }, ring, card);
    const removeTrap = installModalFocusTrap(card);
    const observer = new ResizeObserver(schedulePosition);

    function updatePosition() {
      const anchor = STEPS[index].target.flatMap(selector => [...root.querySelectorAll(selector)])
        .map(visibleBox).find(Boolean);
      const timeline = visibleBox(root.querySelector("#messages-scroll-box"));
      const pad = 12;
      const width = card.offsetWidth;
      const height = card.scrollHeight + 2;
      const center = timeline ? (timeline.left + timeline.right) / 2 : innerWidth / 2;
      const left = Math.max(pad, Math.min(center - width / 2, innerWidth - width - pad));
      const preferred = timeline ? Math.max(pad, (timeline.top + timeline.bottom - height) / 2) : pad;
      const obstacles = [anchor, ...[".office-stage", ".composer-row"].map(selector => visibleBox(root.querySelector(selector)))]
        .filter(box => box && box.left < left + width + 8 && box.right > left - 8)
        .sort((a, b) => a.top - b.top);
      const bands = [];
      let start = pad;
      for (const box of [...obstacles, { top: innerHeight - pad + 8, bottom: innerHeight }]) {
        const end = box.top - 8;
        if (end > start) {
          const available = Math.min(height, end - start);
          const top = Math.max(start, Math.min(preferred, end - available));
          bands.push({ available, top });
        }
        start = Math.max(start, box.bottom + 8);
      }
      const placement = bands.sort((a, b) => b.available - a.available ||
        Math.abs(a.top - preferred) - Math.abs(b.top - preferred))[0];
      card.style.setProperty("--guide-left", left + "px");
      card.style.setProperty("--guide-top", (placement?.top ?? pad) + "px");
      card.style.setProperty("--guide-max-height", (placement?.available ?? innerHeight - 2 * pad) + "px");
      ring.hidden = !anchor;
      if (anchor) {
        ring.style.setProperty("--guide-left", anchor.left + "px");
        ring.style.setProperty("--guide-top", anchor.top + "px");
        ring.style.setProperty("--guide-width", (anchor.right - anchor.left) + "px");
        ring.style.setProperty("--guide-height", (anchor.bottom - anchor.top) + "px");
      }
    }

    function schedulePosition() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updatePosition);
    }

    function show(step) {
      index = step;
      const item = STEPS[index];
      glyph.replaceChildren(icon(item.icon, "icon-sm"));
      count.textContent = `방 사용 안내 ${index + 1} / ${STEPS.length}`;
      heading.textContent = item.title;
      detail.textContent = item.text;
      previous.disabled = index === 0;
      next.textContent = index === STEPS.length - 1 ? "안내 마치기" : "다음";
      heading.setAttribute("aria-label", `${count.textContent}. ${item.title}`);
      if (dialog.open) {
        card.scrollTop = 0;
        updatePosition();
        heading.focus({ preventScroll: true });
      }
    }

    function close(result, restoreFocus = true) {
      if (!active) return;
      active = null;
      if (result) {
        shownAutomatically = true;
        try { localStorage.setItem(PREFERENCE, result); } catch { /* In-memory fallback. */ }
      }
      removeTrap();
      observer.disconnect();
      window.removeEventListener("resize", schedulePosition);
      window.removeEventListener("scroll", schedulePosition, true);
      cancelAnimationFrame(frame);
      dialog.close();
      dialog.remove();
      if (restoreFocus) {
        const target = trigger?.getClientRects().length ? trigger : root.querySelector("#main-focus");
        target?.focus({ preventScroll: true });
      }
    }

    show(0);
    root.append(dialog);
    dialog.showModal();
    active = close;
    observer.observe(card);
    for (const selector of ["#messages-scroll-box", ".room-space-entry", ".composer-wrap"]) {
      const node = root.querySelector(selector);
      if (node) observer.observe(node);
    }
    window.addEventListener("resize", schedulePosition);
    window.addEventListener("scroll", schedulePosition, true);
    updatePosition();
    heading.focus({ preventScroll: true });
  }

  return { open, dismiss: () => active?.(null, false) };
}
