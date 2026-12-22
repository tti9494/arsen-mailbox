import { el } from "./dom.js?v=2.3.0";
import { apiRequest } from "./api.js";
import { getSpaceKey, isValidSpaceKey, setSpaceKey } from "./keystore.js?v=2.3.0&entry=3";
import { forgetDevice } from "./device-storage.js";

export function renderSyncedRooms(root, navigate) {
  let proof = getSpaceKey() || "", revision = 0;
  const status = el("p", { role:"status" }), list = el("ul");
  const key = el("input", {type:"password", autocomplete:"off", autocapitalize:"none", autocorrect:"off", spellcheck:"false"});
  const account = el("a", {className:"btn", href:"/api/sso/start?destination=rooms", text:"계정 로그인(구매·공간 목록용, 열쇠 별도)"});
  let signedIn = false; // 760: 로그인 상태면 로그인 버튼을 숨긴다(표시만, 열쇠 확인은 그대로)
  const form = el("form", null, el("label", {className:"field"}, "이 기기의 공간 열쇠", key),
    el("button", {className:"btn btn-primary", type:"submit", text:"방 목록 새로고침"}));
  const page = el("section", {className:"flow-card settings-card"}, el("h1",{text:"내 방 목록"}),
    el("p",{text:"계정에 연결한 공간의 공간 열쇠를 이 기기에서 확인하면 현재 방 목록을 불러옵니다. 로그인이나 구매만으로 방이 열리지는 않습니다."}),
    account, form, status, list,
    el("p",{text:"참가자 열쇠는 초대받은 한 방에서만 쓸 수 있습니다. 다른 기기로 열쇠를 전송하지 않습니다."}),
    el("div",{className:"action-row"},
      el("button",{className:"btn",type:"button",text:"열쇠만으로 계속",onClick:()=>navigate("/app")}),
      el("button",{className:"btn",type:"button",text:"이 브라우저 열쇠·초안 모두 비우기",onClick:forgetDevice})));
  root.replaceChildren(el("div", {className:"public-page"}, el("main", {id:"main-focus", tabindex:"-1"}, page)));
  function hide() { ++revision; list.replaceChildren(); status.textContent = ""; }
  async function refresh(openRoom) {
    hide(); const sequence = revision;
    if (!isValidSpaceKey(proof)) { status.textContent = "공간을 연결한 계정과 공간 열쇠가 필요합니다."; return; }
    try {
      const data = await apiRequest("/api/room-store/rooms",{spaceKey:proof});
      if (sequence !== revision || !page.isConnected) return;
      if (openRoom && data.rooms.some(room => room.id === openRoom)) {
        setSpaceKey(proof);
        navigate("/app/" + encodeURIComponent(openRoom));
        return;
      }
      account.hidden = true;
      status.textContent = "관리하는 방 " + data.rooms.length + "개 · 이 기기에서 확인됨";
      for (const room of data.rooms) list.append(el("li",null,el("button",{type:"button",className:"btn",text:room.name,
        onClick:()=>refresh(room.id)})));
    } catch {
      if (sequence !== revision || !page.isConnected) return;
      proof = ""; account.hidden = signedIn;
      status.textContent = "이 계정과 열쇠로 확인된 방이 없습니다. 로그인과 공간 연결 상태를 확인하세요.";
    }
  }
  form.onsubmit = e => { e.preventDefault(); proof = key.value.trim() || proof || getSpaceKey() || ""; key.value = ""; refresh(); };
  function visibility() { if (document.hidden) hide(); else refresh(); }
  document.addEventListener("visibilitychange", visibility);
  window.addEventListener("pagehide", hide);
  function restore(e) { if (e.persisted) refresh(); }
  window.addEventListener("pageshow", restore);
  refresh();
  fetch("/api/service/me", {credentials:"same-origin", cache:"no-store"})
    .then(r => r.ok ? r.json() : null).then(me => { if (me?.signed_in === true) account.hidden = signedIn = true; }).catch(() => {});
  return () => { hide(); proof = ""; key.value = ""; document.removeEventListener("visibilitychange",visibility);
    window.removeEventListener("pagehide",hide); window.removeEventListener("pageshow",restore); };
}
