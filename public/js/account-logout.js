// 802: GET /logout?return=… page. The server already reduced `return` to an allowed address.
// Logging out is the existing same-origin POST, so only this page's own script can do it.
const main = document.getElementById("logout");
const status = document.getElementById("logout-status");
const confirm = document.getElementById("logout-confirm");
const target = main.dataset.return;
let busy = false;

async function logout() {
  if (busy) return;
  busy = true;
  confirm.disabled = true;
  status.textContent = "로그아웃하는 중입니다.";
  try {
    const res = await fetch("/api/account/logout-device", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    // 401: already logged out here. Either way the browser goes back.
    if (res.ok || res.status === 401) {
      location.replace(target);
      return;
    }
    status.textContent = "로그아웃하지 못했습니다. 잠시 뒤 다시 눌러 주세요.";
  } catch {
    status.textContent = "연결이 끊겼습니다. 잠시 뒤 다시 눌러 주세요.";
  }
  busy = false;
  confirm.disabled = false;
  confirm.hidden = false;
}

confirm.addEventListener("click", logout);
if (main.dataset.auto === "1") logout();
