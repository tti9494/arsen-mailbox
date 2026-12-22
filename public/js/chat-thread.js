import { el } from "./dom.js?v=2.3.0";

// Only fold replies into a parent that the current room's visible history contains.
export function threadIndex(messages, questions) {
  const roots = new Map(), groups = new Map(), accepted = new Map();
  for (const [question, targets] of questions) {
    for (const target of targets.values()) {
      if (target.reply_id) accepted.set(target.reply_id, question);
    }
  }
  for (const m of messages) {
    const parent = accepted.get(m.id) ?? m.reply_to;
    const root = roots.get(parent) ?? m.id;
    roots.set(m.id, root);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(m);
  }
  return { roots, groups };
}

export function threadPane(scrollBox, replyTo, timeLabel, onClose) {
  let root, trigger, watcher, signature;
  const heading = el("h2", { text: "스레드", tabindex: "-1" });
  const list = el("div", { className: "thread-posts", tabindex: "0", "aria-label": "스레드 글" });
  const back = el("button", { type: "button", className: "btn btn-sm", onClick: () => close(true) }, "대화로");
  // 스레드가 열려 있는 동안 아래 입력창은 이 스레드에 답한다. 보낸 뒤에도 패널은 열어 둔다.
  const reply = el("button", { type: "button", className: "btn btn-primary thread-reply-btn", onClick: () => {
    if (root) replyTo(root, true);
  } }, "이 스레드에 답장");
  const panel = el("aside", { className: "thread-panel", hidden: true, "aria-label": "스레드",
    onKeyDown: e => { if (e.key === "Escape") { e.preventDefault(); close(true); } } },
    el("header", {}, heading, back), list, reply);
  const container = el("div", { className: "chat-columns" }, scrollBox, panel);
  function close(restore = false) {
    const wasOpen = !panel.hidden;
    if (wasOpen) onClose?.();
    watcher?.destroy(); watcher = null;
    root = null;
    signature = null;
    panel.hidden = true;
    list.replaceChildren();
    if (wasOpen && restore && trigger) (scrollBox.querySelector('[data-message-action="thread-' + trigger + '"]') ?? scrollBox).focus({ preventScroll: true });
  }
  function update(index) {
    if (!root) return;
    const rows = index.groups.get(index.roots.get(root.id));
    if (!rows?.length) return close(panel.contains(document.activeElement));
    if (root.id !== rows[0].id) replyTo(rows[0], false);
    root = rows[0];
    const value = JSON.stringify(rows.map(m => [m.id, m.sender, m.text, !!m.image, m.relay_label]));
    if (value === signature) return;
    signature = value;
    list.replaceChildren(...rows.map((m, i) => el("article", {},
      el("header", {}, el("strong", { text: m.sender }), el("time", { text: timeLabel(m.created_at) })),
      m.relay_label ? el("small", { text: "사용자가 대신 올림" }) : null,
      m.image ? el("small", { text: "이미지 첨부" }) : null,
      el("p", { text: m.text }), i === 0 && rows.length === 1 ? el("small", { text: "첫 답장을 남겨 보세요." }) : null)));
  }
  function open(id, index) {
    close();
    root = index.groups.get(index.roots.get(id))?.[0];
    if (!root) return;
    trigger = id;
    panel.hidden = false;
    update(index);
    replyTo(root, false);
    list.scrollTop = 0;
    heading.focus({ preventScroll: true });
    if (window.CloseWatcher) {
      watcher = new CloseWatcher();
      watcher.addEventListener("close", () => close(true));
    }
  }
  // 다른 글에 답장을 보낸 뒤에도 패널이 열려 있으면 입력창을 다시 이 스레드에 맞춘다.
  const retarget = () => { if (root) replyTo(root, false); };
  // 답장 중에는 같은 스레드의 "이 스레드에 답장" 단추를 숨긴다. 취소하면 다시 나온다.
  const syncReplying = (on) => { reply.hidden = Boolean(on); };
  return { container, open, update, close, retarget, syncReplying };
}
