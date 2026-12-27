import { apiRequest } from "./api.js?v=2.3.0";
import { el } from "./dom.js?v=2.3.0";

// '제 방으로 들어가기'를 누른 기기는 같은 링크로 다시 묻지 않는다. 열쇠 원문이 아니라 SHA-256 값만 남긴다.
const LINK_OK = "arsen.mailbox.v2.link_ok.";
const linkSlot = (entry) => LINK_OK + (entry.type === "participant" ? entry.roomId : "space");
async function linkDigest(key) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("arsen.mailbox.link_ok.v1:" + key)); // 서버의 key_hash와 다른 값이 되게
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function isLinkConfirmed(entry) {
  try {
    const saved = localStorage.getItem(linkSlot(entry));
    return Boolean(saved) && saved === await linkDigest(entry.key);
  } catch { return false; } // 저장소를 못 쓰면 매번 묻는다
}
async function markLinkConfirmed(entry) {
  try { localStorage.setItem(linkSlot(entry), await linkDigest(entry.key)); } catch { /* 매번 묻는다 */ }
}

export function mountEntryGate(root, { entry, onConfirm, onCreate, onCancel }) {
  const main = el("main", { id: "main-focus", tabindex: "-1" });
  const info = el("p", { role: "status", className: "field-hint", text: "링크를 확인하는 중입니다." });
  const heading = el("h1", { id: "entry-heading", className: "keep-words", text: "링크를 확인하고 있어요" });
  // 입장 화면에서 바로 들어간다(예전의 '입장 전 마지막 확인' 시트를 없애 누르는 횟수를 줄임).
  const accept = el("button", {
    type: "button", className: "btn btn-primary btn-block ui-main", disabled: true, text: "제 방으로 들어가기",
    onClick: async () => { await markLinkConfirmed(entry); onConfirm(); },
  });
  main.append(el("section", { className: "ui-page ui-stack", "aria-labelledby": "entry-heading" },
    heading,
    info,
    accept,
    el("div", { className: "ui-links" },
      el("button", { type: "button", className: "ui-link", text: "내 방 새로 만들기", onClick: onCreate }),
      el("button", { type: "button", className: "ui-link", text: "닫기", onClick: onCancel }),
    ),
  ));
  root.replaceChildren(el("div", { className: "public-page" }, main));
  main.focus();
  // 전부 대문자로 바뀐 열쇠는 되살릴 수 없어 서버 확인 전에 알린다.
  // 주소에서 읽을 때 앞머리는 소문자로 맞춰지므로, 뒤쪽 글자가 모두 대문자인지 본다.
  const keyLetters = String(entry.key || "").slice(4).replace(/[^A-Za-z]/g, "");
  if (/^(ams|amk)_/i.test(entry.key || "") && keyLetters.length > 4 &&
      keyLetters === keyLetters.toUpperCase()) {
    accept.remove();
    heading.textContent = "이 링크로는 입장할 수 없습니다";
    info.textContent = "열쇠가 모두 대문자로 바뀌어 있습니다. 원래 열쇠를 다시 복사해 붙여 넣어 주세요.";
    return;
  }
  const room = entry.roomId && encodeURIComponent(entry.roomId);
  const path = entry.type === "participant" ? `/api/rooms/${room}/entry` : `/api/me/entry${room ? "/" + room : ""}`;
  apiRequest(path, entry.type === "participant" ? { participantKey: entry.key } : { spaceKey: entry.key })
    .then(async (value) => {
      const confirmed = await isLinkConfirmed(entry);
      if (!main.isConnected) return;
      if (confirmed) return onConfirm();
      // 별명을 정하지 않은 공간은 서버가 '공간 주인'을 돌려준다.
      heading.textContent = value.name === "공간 주인" ? "공간 주인의 링크예요" : `${value.name} 님의 링크예요`;
      info.textContent = "본인이 맞을 때만 들어가세요."; // 초대 화면에는 방 이름을 보이지 않는다
      accept.disabled = false;
    }).catch((error) => {
      if (!main.isConnected) return;
      // 실패하면 입장 단추를 없애 문구와 어긋나지 않게 하고, 열쇠 붙여넣기 길로 안내한다.
      accept.remove();
      heading.textContent = "이 링크로는 입장할 수 없습니다";
      info.textContent = error.status === 404
        ? "링크 확인 주소를 찾지 못했습니다. 닫은 뒤 첫 화면에서 공간 열쇠를 직접 붙여 넣어 열어 주세요. 그래도 안 되면 새 링크를 요청해 주세요."
        : [401, 403].includes(error.status)
          ? "열쇠가 맞지 않거나 만료됐습니다. 새 링크를 요청하거나, 닫은 뒤 첫 화면에서 공간 열쇠를 직접 붙여 넣어 주세요. 열쇠는 대소문자를 구분합니다."
          : "링크를 확인하지 못했습니다. 링크를 다시 열거나, 닫은 뒤 첫 화면에서 공간 열쇠를 직접 붙여 넣어 주세요.";
    });
}
