import { forgetOldSides } from "./look-move.js";
import { clearAllPushDevice, isPushDeviceClearing } from "./push-device.js";

// Only mailbox credentials and per-space drafts/layouts belong to this wipe.
const generation = "arsen.mailbox.v2.device-clear";
const seen = generation + ".seen";
function purge(storage, prefixes) {
  for (const name of Object.keys(storage)) {
    if (prefixes.some(prefix => name.startsWith(prefix))) storage.removeItem(name);
  }
}
function clearStorage() {
  try {
    for (const k of ["space_key", "remember_space"]) localStorage.removeItem("arsen.mailbox.v2." + k);
    purge(localStorage, ["arsen.mailbox.v2.room_key.", "arsen.mailbox.v2.workspace.", "arsen.mailbox.v2.link_ok."]);
    forgetOldSides();
  } catch { /* storage may be disabled */ }
  try { purge(sessionStorage, ["arsen.mailbox.v2.room-views."]); } catch { /* storage may be disabled */ }
  window.dispatchEvent(new Event("mailbox-device-clear"));
}
let channel;
try { channel = new BroadcastChannel(generation); } catch { /* storage events also notify peers */ }
let clearing = false;
export function isClearingDevice() { return clearing; }
function leave() {
  if (clearing) return;
  clearing = true;
  clearStorage();
  const main = document.createElement("main");
  const status = document.createElement("p");
  const retry = document.createElement("button");
  status.setAttribute("role", "status");
  retry.type = "button";
  retry.textContent = "알림 정리 다시 시도";
  retry.hidden = true;
  main.append(status, retry);
  document.body?.replaceChildren(main);
  let running = false;
  const finish = async () => {
    if (running) return;
    running = true;
    retry.hidden = true;
    status.textContent = "이 기기의 알림을 정리하고 있습니다.";
    try {
      await clearAllPushDevice();
      try { sessionStorage.setItem(seen, localStorage.getItem(generation) || ""); } catch { /* private mode */ }
      location.replace("/");
    } catch {
      running = false;
      status.textContent = "이 기기의 알림을 정리하려면 연결을 확인해 주세요.";
      retry.hidden = false;
    }
  };
  retry.onclick = finish;
  window.addEventListener("online", finish);
  void finish();
}
export function forgetDevice() {
  const stamp = crypto.randomUUID();
  try { localStorage.setItem(generation, stamp); } catch { /* memory-only tab */ }
  channel?.postMessage(stamp);
  leave();
}
if (channel) channel.onmessage = leave;
window.addEventListener("storage", e => { if (e.key === generation && e.newValue) leave(); });
function checkGeneration() {
  try {
    const stamp = localStorage.getItem(generation);
    if (stamp && sessionStorage.getItem(seen) !== stamp) {
      purge(sessionStorage, ["arsen.mailbox.v2.room-views."]);
      sessionStorage.setItem(seen, stamp);
      return true;
    }
  } catch { /* memory-only tab */ }
  return false;
}
function resumePushClear() {
  void isPushDeviceClearing().then(pending => { if (pending) leave(); }).catch(() => {});
}
checkGeneration();
resumePushClear();
window.addEventListener("mailbox-push-clear-pending", leave);
window.addEventListener("pageshow", e => {
  if (!e.persisted) return;
  if (checkGeneration()) leave();
  else resumePushClear();
});
