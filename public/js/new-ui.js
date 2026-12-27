// 새 화면이 함께 쓰는 작은 도우미. 네트워크 요청과 저장은 하지 않는다.
import { kindMeta } from "./constants.js?v=2.3.0";
import { el, icon } from "./dom.js?v=2.3.0";

/** 받침에 맞는 조사: josa("피클", "이", "가") → "피클이" */
export function josa(word, withFinal, without) {
  const code = String(word).charCodeAt(String(word).length - 1);
  return word + (code >= 0xac00 && code <= 0xd7a3 && (code - 0xac00) % 28 ? withFinal : without);
}

/** 복사. 사파리처럼 막히는 곳에서는 옛 방식까지 해 보고, 그래도 안 되면 false. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch { /* 아래 옛 방식 */ }
  const box = el("textarea", { className: "copy-fallback", readonly: true, "aria-hidden": "true", tabindex: "-1" });
  const back = document.activeElement;
  box.value = text;
  document.body.append(box);
  box.select();
  box.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { /* 손으로 복사하게 한다 */ }
  box.value = "";
  box.remove();
  back?.focus?.({ preventScroll: true });
  return ok;
}

/** 두 번째 피클은 "피클 2". 같은 종류가 없고 이름도 비어 있으면 그대로 쓴다. */
export function suggestName(label, members, sameKind) {
  const used = new Set(members.filter((p) => !p.revoked).map((p) => p.name.normalize("NFC").toLowerCase()));
  if (!sameKind.length && !used.has(label.toLowerCase())) return label;
  for (let n = 2; ; n++) if (!used.has(`${label} ${n}`.toLowerCase())) return `${label} ${n}`;
}

const PARTICLE = "(?:님(?:에게|한테|께)?|에게|한테|께|아|야|이랑|하고|와|과|랑|도)?(?![\\p{L}\\p{N}_])";
const quote = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const fold = (text) => text.normalize("NFC").toLowerCase();

/** 서버가 "누구인지 모르겠다"고 한 글에서, 골라야 하는 부름 하나와 고를 수 있는 비서들. */
export function unclearCall(text, assistants) {
  const names = new Map();
  const add = (label, p) => {
    if (!label) return;
    const key = fold(label);
    if (!names.has(key)) names.set(key, new Set());
    names.get(key).add(p);
  };
  for (const p of assistants) add(p.name, p);
  const exact = new Set(names.keys());
  for (const p of assistants) for (const label of [p.ai_type, kindMeta(p).label]) if (!exact.has(fold(label ?? ""))) add(label, p);
  const labels = [...names.keys(), "전체", "모두", "다들", "전원", "비서들"].sort((a, b) => b.length - a.length).map(quote).join("|");
  const known = new RegExp(`^@(${labels})${PARTICLE}`, "iu");
  for (const { index } of text.matchAll(/(?<![\p{L}\p{N}_])@(?!\{)/gu)) {
    const hit = known.exec(text.slice(index));
    if (hit) {
      const choices = [...(names.get(fold(hit[1])) ?? [])];
      if (choices.length > 1) return { start: index, end: index + 1 + hit[1].length, label: hit[1], choices };
    } else if (!text.slice(0, index).trim()) {
      const word = /^@[^\s,，:：→]*/u.exec(text.slice(index))[0];
      return { start: index, end: index + word.length, label: word.slice(1), choices: [...assistants] };
    }
  }
  return null;
}

export const kindFace = (id, size = "avatar-lg") => {
  const { avatarSrc } = kindMeta({ kind: "assistant", ai_type: id });
  return el("span", { className: `avatar ${avatarSrc ? "has-art " : ""}${size}`, "aria-hidden": "true" },
    avatarSrc ? el("img", { className: "avatar-img", src: avatarSrc, alt: "" }) : icon("botOther", "avatar-icon"));
};

export function linkRow({ face, title, sub, onClick, ...attrs }) {
  return el("button", { type: "button", className: "ui-row", onClick, ...attrs }, face,
    el("span", { className: "ui-row-text" }, el("strong", { text: title }), sub ? el("small", { text: sub }) : null),
    icon("chevronDown", "icon-sm ui-go"));
}

export function switchRow({ title, sub, on, onClick, ...attrs }) {
  return el("button", { type: "button", className: "ui-switch", role: "switch", "aria-checked": String(on), onClick, ...attrs },
    el("span", { className: "ui-row-text" }, el("strong", { text: title }), sub ? el("small", { text: sub }) : null),
    el("span", { className: "ui-track", "aria-hidden": "true" }));
}

export function chips(label, items, current, pick) {
  const group = el("div", { className: "ui-chips", role: "group", "aria-label": label });
  group.append(...items.map(([value, text]) => el("button", {
    type: "button", className: "ui-chip", "aria-pressed": String(value === current),
    onClick: (event) => {
      for (const node of group.children) node.setAttribute("aria-pressed", String(node === event.currentTarget));
      pick(value);
    },
  }, text)));
  return group;
}

export const foldBox = (title, ...body) => el("details", { className: "ui-fold" },
  el("summary", {}, icon("chevronDown", "icon-sm ui-go"), title), ...body);

export const caution = (text) => el("p", { className: "ui-caution" }, icon("alert", "icon-sm"), el("span", { text }));
