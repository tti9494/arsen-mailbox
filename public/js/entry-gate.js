import { apiRequest } from "./api.js?v=2.3.0";
import { el } from "./dom.js?v=2.3.0";

export function mountEntryGate(root, { entry, onConfirm, onCreate, onCancel }) {
  const main = el("main", { id: "main-focus", tabindex: "-1" });
  const info = el("p", { role: "status", className: "field-hint", text: "링크를 확인하는 중입니다." });
  const heading = el("h1", { id: "entry-heading", text: "입장할 이름을 확인하세요" });
  // 입장 화면에서 바로 들어간다(예전의 '입장 전 마지막 확인' 시트를 없애 누르는 횟수를 줄임).
  const accept = el("button", {
    type: "button", className: "btn btn-primary", disabled: true, text: "이 이름으로 입장",
    onClick: () => onConfirm(),
  });
  let identity;
  main.append(el("section", { className: "flow-card", "aria-labelledby": "entry-heading" },
    heading,
    info,
    el("div", { className: "action-row" },
      accept,
      el("button", { type: "button", className: "btn", text: "내 공간 만들기", onClick: onCreate }),
      el("button", { type: "button", className: "btn", text: "닫기", onClick: onCancel }),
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
    .then((value) => {
      if (!main.isConnected) return;
      identity = value;
      info.textContent = value.room_name
        ? `${value.room_name} · 입장 이름 ${value.name}`
        : `입장 이름 ${value.name}`;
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
