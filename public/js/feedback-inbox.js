import { reportImage, screenNames } from "./feedback-context.js?v=feedback-2";
import { apiRequest } from "./api.js?v=feedback-1";
import { errorMessage } from "./constants.js?v=2.3.0";
import { el, icon } from "./dom.js?v=2.3.0";

export const feedbackTypes = { bug: "버그", suggestion: "제안" };
export const feedbackStatuses = { received: "접수", in_progress: "확인 중", done: "완료" };
export const feedbackTime = new Intl.DateTimeFormat("ko-KR", { dateStyle: "short", timeStyle: "short" });
const toHex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
const storageError = () => new Error("제보 소유 정보를 저장할 수 없습니다. 이 브라우저의 사이트 저장소를 허용해 주세요.");

function feedbackStorage(key, mode, create, expected) {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(storageError()); return; }
    const opening = indexedDB.open("mailbox-feedback-v1", 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore("entries");
    opening.onerror = opening.onblocked = () => reject(storageError());
    opening.onsuccess = () => {
      const db = opening.result;
      let transaction;
      try { transaction = db.transaction("entries", mode); }
      catch { db.close(); reject(storageError()); return; }
      const entries = transaction.objectStore("entries");
      const read = entries.get(key);
      let value;
      read.onsuccess = () => {
        value = read.result;
        if (expected !== undefined && value === expected) entries.delete(key);
        if (value === undefined && create) {
          value = create();
          entries.add(value, key);
        }
      };
      transaction.onabort = () => { db.close(); reject(storageError()); };
      transaction.oncomplete = () => { db.close(); resolve(value); };
    };
  });
}

const browserKey = create => feedbackStorage("author", create ? "readwrite" : "readonly",
  create ? () => toHex(crypto.getRandomValues(new Uint8Array(32))) : undefined);

export async function feedbackRequest(auth, suffix, options = {}, create = false) {
  const feedbackKey = await browserKey(create);
  if (!feedbackKey) return null;
  return apiRequest("/api/feedback" + suffix, { ...options, ...auth, feedbackKey });
}

export async function feedbackWrite(scope, fields, run) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([scope, fields])));
  const slot = "pending:" + toHex(new Uint8Array(digest));
  const requestId = await feedbackStorage(slot, "readwrite", () => crypto.randomUUID());
  const result = await run(requestId);
  await feedbackStorage(slot, "readwrite", undefined, requestId).catch(() => {});
  return result;
}

function feedbackError(error) {
  return error.code ? ({
    text_missing: "내용을 입력해 주세요.",
    text_invalid: "입력에 사용할 수 없는 문자가 있습니다.",
    text_too_long: "2,000자 이내로 입력해 주세요.",
    text_sensitive: "열쇠나 인증 정보처럼 보이는 부분을 지우고 보내 주세요.",
  }[error.code] ?? errorMessage(error)) : error.message;
}

const statusLine = () => el("p", { className: "field-hint", role: "status" });
const control = (text, onClick) => el("button", { type: "button", className: "btn btn-sm", text, onClick });
const before = cursor => cursor === null ? "" : "?before=" + cursor;

export function feedbackThread({ id, request, onRead = () => {}, scope }) {
  const channel = "/" + id + "/replies";
  const lines = el("div", { className: "doc-list" });
  const info = statusLine();
  const content = el("textarea", { id: "feedback-reply-" + id, className: "input", rows: 3,
    required: true, maxlength: 4000 });
  const send = el("button", { type: "submit", className: "btn btn-primary btn-sm", text: "후속 답글 보내기" });
  const older = control("이전 답변 보기", () => void load(cursor));
  const refresh = control("답변 새로고침", () => void load(null));
  const mark = control("표시된 새 답변 읽음 처리", async () => {
    mark.disabled = true;
    try {
      const ids = [...unread];
      for (let offset = 0; offset < ids.length; offset += 50) {
        await request("/" + id + "/read", { method: "POST", body: { ids: ids.slice(offset, offset + 50) } });
      }
      await load(null);
      onRead();
    } catch (error) {
      info.textContent = feedbackError(error);
      mark.disabled = false;
    }
  });
  const form = el("form", { className: "doc-list", onSubmit: async event => {
    event.preventDefault();
    if (send.disabled) return;
    const text = content.value;
    send.disabled = content.disabled = true;
    try {
      await feedbackWrite([scope, channel], text, request_id =>
        request(channel, { method: "POST", body: { request_id, content: text } }));
      content.value = "";
      await load(null);
    } catch (error) {
      info.textContent = feedbackError(error);
    } finally {
      send.disabled = content.disabled = false;
    }
  } }, el("label", { for: content.id, className: "field-label", text: "작성자 후속 답글" }), content, send);
  const panel = el("div", { className: "doc-list" }, el("div", { className: "action-row" }, refresh, older, mark), info, lines, form);
  let cursor = null, busy = false;
  const unread = new Set();
  older.hidden = true;
  mark.hidden = true;

  async function load(cursorValue) {
    if (busy) { await busy; if (cursorValue !== null) return; }
    const operation = (async () => {
      refresh.disabled = older.disabled = true;
      mark.disabled = true;
      try {
        const data = await request(channel + before(cursorValue));
        if (!data || !panel.isConnected) return;
        if (cursorValue === null) { lines.replaceChildren(); unread.clear(); }
        if (cursorValue === null) info.textContent = data.replies.length ? "" : "아직 답변이 없습니다.";
        for (const reply of data.replies) {
          if (reply.actor === "operator" && !reply.read_at) unread.add(reply.id);
          const status = reply.actor === "operator" ? reply.read_at ? "읽음" : "새 답변" : "";
          lines.appendChild(el("article", { className: "settings-card doc-list" },
            el("p", { className: "field-hint", text: [reply.actor === "operator" ? "운영자" : "작성자",
              feedbackTime.format(new Date(reply.created_at * 1000)), status].filter(Boolean).join(" · ") }),
            el("p", { className: "feedback-text", text: reply.content })));
        }
        cursor = data.next;
        older.hidden = cursor === null;
        mark.hidden = !unread.size;
      } catch (error) {
        info.textContent = feedbackError(error);
      } finally {
        refresh.disabled = older.disabled = false;
        mark.disabled = false;
      }
    })();
    busy = operation;
    await operation;
    if (busy === operation) busy = false;
  }
  return { panel, load: () => load(null) };
}

export function feedbackInboxPanel(auth, notify) {
  const list = el("div", { className: "doc-list" });
  const info = statusLine();
  const reload = control("내 제보 새로고침", () => void load(null));
  const older = control("이전 제보 보기", () => void load(cursor));
  const section = el("section", { className: "doc-list", "aria-label": "내 제보", id:"feedback-inbox", tabindex:"-1" },
    el("h2", { text: "내 제보" }), el("div", { className: "action-row" }, reload, older), info, list);
  const request = (suffix, options) => feedbackRequest(auth, suffix, options);
  let cursor = null, busy = false;
  older.hidden = true;
  async function load(cursorValue) {
    if (busy) return;
    busy = reload.disabled = older.disabled = true;
    try {
      const data = await request(before(cursorValue)) ?? { reports: [], next: null };
      if (!section.isConnected) return;
      if (cursorValue === null) list.replaceChildren();
      info.textContent = list.childElementCount || data.reports.length ? "" : "이 브라우저에서 보낸 제보가 없습니다.";
      for (const report of data.reports) {
        const badge = el("span", { className: "field-hint", text: " · 새 답변", hidden: !report.unread });
        const thread = feedbackThread({ id: report.id, request, scope: "author", onRead: async () => {
          try {
            // A newer reply may have arrived after this thread was displayed.
            const page = await request("");
            const firstPage = page.reports.find(item => item.id === report.id);
            if (firstPage) badge.hidden = !firstPage.unread;
          } catch { /* Refresh keeps the last confirmed marker. */ }
          notify?.();
        } });
        const details = el("details", { className: "settings-card doc-list", onToggle: () => {
          if (details.open) void thread.load();
        } },
        el("summary", {}, "#" + report.id + " · " + feedbackTypes[report.type] + " · " + feedbackStatuses[report.status], badge),
        el("p", { className: "feedback-text", text: report.content }), report.screen ? el("p", {text:screenNames.get(report.screen)}) : null, reportImage(report, request), thread.panel);
        list.appendChild(details);
      }
      cursor = data.next;
      older.hidden = cursor === null;
    } catch (error) {
      info.textContent = feedbackError(error);
    } finally {
      busy = reload.disabled = older.disabled = false;
    }
  }
  queueMicrotask(() => void load(null));
  return { section, refresh: () => load(null) };
}

let activeBadge;
export function clearFeedbackBadge() { activeBadge = undefined; }
export function feedbackButton(auth, onOpen) {
  const context = auth.spaceKey ?? auth.participantKey;
  if (!activeBadge || activeBadge.context !== context) activeBadge = { context, unread: false, last: 0 };
  const state = activeBadge;
  const label = el("span", { text: state.unread ? "버그·제안 · 새 답변" : "버그·제안" });
  const button = el("button", { type: "button", className: "btn btn-nowrap", onClick: event =>
    onOpen(event.currentTarget, () => state.refresh(true)) }, icon("alert", "icon-sm"), label);
  state.refresh = async force => {
    if (state !== activeBadge || !button.isConnected || (!force && Date.now() - state.last < 60_000)) return;
    state.last = Date.now();
    try {
      const result = await feedbackRequest(auth, "/unread");
      state.unread = result?.unread === true;
      if (state === activeBadge) state.label.textContent = state.unread ? "버그·제안 · 새 답변" : "버그·제안";
    } catch { /* The inbox can display an actionable error when opened. */ }
  };
  state.label = label;
  queueMicrotask(() => void state.refresh(false));
  return button;
}

window.addEventListener("focus", () => void activeBadge?.refresh(false));
window.setInterval(() => {
  if (!document.hidden && document.hasFocus()) void activeBadge?.refresh(false);
}, 60_000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void activeBadge?.refresh(false);
});
