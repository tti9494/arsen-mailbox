import { el, icon } from "./dom.js?v=2.3.0&chat-cards=1";
import { validateMessageInput } from "./constants.js?v=2.3.0";

export function documentLink(value) {
  if (!/^https:\/\/[^\s<>\\]+$/iu.test(value) || value.length > 1800) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.username || url.password || url.port) return null;
  const host = url.hostname;
  let provider;
  if (host === "drive.google.com" || host === "docs.google.com") provider = "Google Drive";
  else if (host === "notion.so" || host.endsWith(".notion.so") ||
           host === "notion.site" || host.endsWith(".notion.site")) provider = "Notion";
  else if (host === "github.com") provider = "GitHub";
  if (!provider || url.pathname === "/") return null;
  return { href: url.href, provider, host };
}

const NAMED_CARD = /^문서 · (https:\/\/[^\s]+)(?: \| (.{1,120}))?$/u;
const WEB_LINK = /https:\/\/[^\s<>()]+/giu;

export function namedDocumentLine(line) {
  const match = NAMED_CARD.exec(line);
  const data = match && documentLink(match[1]);
  return data ? { ...data, title: match[2] } : null;
}

export function documentCards(text) {
  const cards = new Map();
  const outsideCode = String(text ?? "").replace(/```[\s\S]*?```/gu, "");
  for (const line of outsideCode.split("\n")) {
    const named = namedDocumentLine(line.trim());
    for (const card of named ? [named] : Array.from(line.matchAll(WEB_LINK),
      ([url]) => documentLink(url.replace(/[.,;:!?'"\x60]+$/u, "")))) {
      if (card && (!cards.has(card.href) || card.title)) cards.set(card.href, card);
    }
  }
  return [...cards.values()];
}

export function buildDocumentCard({ href, provider, host, title }) {
  return el("a", { className: "chat-document-card", href, target: "_blank", rel: "noopener noreferrer", referrerpolicy: "no-referrer" },
    el("strong", { text: title || provider }), el("small", { text: title ? `${provider} · ${host}` : host }),
    el("span", { className: "sr-only", text: "새 탭에서 열기" }));
}

export const documentRenderer = {
  line(text) {
    const card = namedDocumentLine(text.trim());
    return card && buildDocumentCard(card);
  },
  link(text) {
    const card = documentLink(text);
    return card && buildDocumentCard(card);
  },
};

export function buildDocumentButton(sheets, textarea) {
  return el("button", {
    type: "button", className: "btn chat-document-button", "aria-label": "문서 링크 첨부", title: "문서 링크 첨부",
    onClick: ({ currentTarget: trigger }) => {
      sheets.openSheet({ title: "문서 링크 첨부", trigger, buildBody: (box, close) => {
        const url = el("input", { type: "url", required: true, className: "input", maxlength: "1800", autocomplete: "off", placeholder: "https://…" });
        const title = el("input", { className: "input", maxlength: "120", autocomplete: "off" });
        const error = el("p", { className: "composer-feedback", role: "alert" });
        box.append(el("form", { className: "stack", onSubmit: (event) => {
          event.preventDefault();
          const card = documentLink(url.value.trim());
          if (!card) { error.textContent = "Google Drive, Notion 또는 GitHub의 HTTPS 문서 주소를 넣어 주세요."; return; }
          const line = `문서 · ${card.href}${title.value.trim() ? " | " + title.value.trim() : ""}`;
          const next = textarea.value + (textarea.value && !textarea.value.endsWith("\n") ? "\n" : "") + line;
          const invalid = validateMessageInput(next);
          if (invalid || next.length > textarea.maxLength) {
            error.textContent = invalid || "입력창의 남은 글자 수를 확인해 주세요.";
            return;
          }
          if (!textarea.isConnected) return close();
          textarea.value = next;
          textarea.dispatchEvent(new Event("input", { bubbles: true }));
          close();
          textarea.focus({ preventScroll: true });
        } },
        el("p", { className: "field-hint", text: "이 방에는 주소가 공유돼요. 문서를 열 수 있는 사람은 원본 서비스의 공유 설정에 따릅니다." }),
        el("label", { className: "field" }, "문서 주소", url),
        el("label", { className: "field" }, "카드 제목 (선택)", title), error,
        el("button", { type: "submit", className: "btn btn-primary", text: "입력창에 추가" })));
      } });
    },
  }, icon("attach", "icon-sm"), "문서");
}
