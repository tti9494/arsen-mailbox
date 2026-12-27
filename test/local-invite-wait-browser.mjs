// Feed to ego-browser nodejs after declaring fixtureFile and optionally spaceId (test/local-ui-server.mjs only).
// 열쇠가 든 연결 문구(state.pendingInvites)가 각 경로에서 메모리에서 지워지는지 힙의 Map 을 세어 확인한다.
const assert = (await import("node:assert/strict")).default;
const { readFile } = await import("node:fs/promises");
const { base, invite } = JSON.parse(await readFile(fixtureFile, "utf8"));
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const task = await taskSpace(typeof spaceId === "undefined" ? "Mailbox invite wait " + Date.now() : spaceId);
const page = task.page("p1");

async function api(path, method = "GET", key, body) {
  const headers = { "content-type": "application/json" };
  if (key?.startsWith("amk_")) headers["x-mailbox-key"] = key;
  else if (key) headers.authorization = "Bearer " + key;
  const response = await fetch(base + path, { method, headers, body: body && JSON.stringify(body) });
  assert.equal(response.status, 200, method + " " + path);
  return response.json();
}
const space = await api("/api/spaces", "POST", null, { invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX" });

// 화면에 안 보이는 모듈 상태라 CDP 로 센다.
async function held() {
  const { result: proto } = await page.cdp("Runtime.evaluate", { expression: "Map.prototype" });
  const { objects } = await page.cdp("Runtime.queryObjects", { prototypeObjectId: proto.objectId });
  await page.cdp("HeapProfiler.collectGarbage");
  const { result } = await page.cdp("Runtime.callFunctionOn", {
    objectId: objects.objectId, returnByValue: true,
    functionDeclaration: "function () { return this.reduce((n, map) => n + [...map.values()].filter((v) => v && v.copiedAt && v.text).length, 0); }",
  });
  return result.value;
}
const until = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 180000 });
const press = async (name) => {
  const find = (name) => [...document.querySelectorAll("button")].find((b) =>
    b.textContent.trim().endsWith(name) && !b.disabled && b.getClientRects().length);
  await until(`(${find})(${JSON.stringify(name)})`);
  await page.evaluate(`(${find})(${JSON.stringify(name)}).click()`);
};
const signedIn = () => until(() => document.querySelector("#composer-textarea"), undefined);

// 글 없는 방 하나에서 비서 연결 문구를 복사한 상태까지 간다. 방은 지운 뒤에만 새로 만든다(공간당 5개 제한).
let seq = 0;
let room_id;
async function copyInvite() {
  // 공간당 1분 60요청 제한에 걸리지 않게 경로마다 다음 1분 창에서 시작한다.
  if (seq) await new Promise((r) => setTimeout(r, 61_000 - (Date.now() % 60_000)));
  seq += 1;
  room_id ??= (await api("/api/rooms", "POST", space.key, { name: "방" + seq })).room_id;
  await page.goto(base + "/help.html");
  await page.goto(`${base}/app/${room_id}/#k=${space.key}`);
  await until(() => document.querySelector("#composer-textarea") ||
    [...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "제 방으로 들어가기" && !b.disabled), undefined);
  if (!(await page.evaluate(() => !!document.querySelector("#composer-textarea")))) await press("제 방으로 들어가기");
  await signedIn();
  // 사용자 클립보드는 건드리지 않는다.
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => {} } }));
  await press("내 AI 데려오기");
  await until(() => document.querySelector('[data-kind-option="claude"]'), undefined);
  await page.click('[data-kind-option="claude"]');
  await page.fill("#add-member-name", "비서" + seq);
  await until(() => !document.querySelector("#sheet-root").innerText.includes("연결 방식을 불러오는 중"), undefined);
  await press("연결 문구 만들기");
  await press("연결 문구 복사");
  await page.click(`#sheet-root .sheet-header button[aria-label="창 닫기"]`);
  await until(() => !document.querySelector('[aria-modal="true"]'), undefined);
  assert.equal(await held(), 1, "복사한 문구를 들고 있다");
  const [seat] = (await api(`/api/rooms/${room_id}/participants`, "GET", space.key)).participants.filter((p) => p.name === "비서" + seq);
  return { room_id, seat };
}
const gone = async (label) => {
  for (let i = 0; i < 40 && (await held()) !== 0; i += 1) await new Promise((r) => setTimeout(r, 500));
  assert.equal(await held(), 0, label);
  console.log("PASS", label);
};
const openSeat = async (seat) => {
  if (!(await page.evaluate(() => !!document.querySelector(".sidebar-members")?.open))) await page.click(".sidebar-members summary");
  await page.click(`#desktop-members-box [data-member-id="${seat.participant_id}"]`);
};

await page.cdp("Network.enable");
await page.cdp("Network.setBlockedURLs", { urls: ["https://*"] });
await page.cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
await page.goto(base + "/help.html");
await page.evaluate(async () => {
  const ids = (await (await fetch("/whats-new.json")).json()).map((entry) => entry.id);
  localStorage.setItem("arsen-mailbox-whats-new", JSON.stringify({ seen: ids, mutedOn: "" }));
  localStorage.setItem("arsen-mailbox-room-guide", "guide");
});

// 1. 기기 비우기 이벤트
await copyInvite();
await page.evaluate(() => window.dispatchEvent(new Event("mailbox-device-clear")));
await gone("기기 비우기");

// 2. 참가자 끊기
const revoked = await copyInvite();
await openSeat(revoked.seat);
await press("끊기 (열쇠 폐기)");
await press("한 번 더 누르면 즉시 끊기");
await gone("참가자 끊기");

// 3. 비서 접근 끄기: 안내도 뜨지 않아야 한다.
const off = await copyInvite();
await openSeat(off.seat);
await page.click('loc=role:switch[name="이 방에서 비서 접근"]');
await gone("비서 접근 끄기");
await page.evaluate(() => {
  const real = Date.now.bind(Date);
  Date.now = () => real() + 4 * 60_000;
  document.dispatchEvent(new Event("visibilitychange"));
});
assert.equal(await page.evaluate(() => document.querySelectorAll(".invite-wait").length), 0);
console.log("PASS 접근 꺼진 비서는 안내 없음");

// 4. 방 삭제
await copyInvite();
await page.evaluate(() => document.querySelector('[title="방 설정"]').click()); // 방 도구 안에 접혀 있을 수 있다
await press("이 방 삭제하기");
await press("한 번 더 누르면 방을 바로 닫고 대화를 삭제합니다");
await gone("방 삭제");
room_id = undefined;

// 5~7. 뒤로가기 뒤 다른 공간으로 넘어가는 입력 경로
const toHome = async () => {
  await page.evaluate(() => { history.pushState(null, "", "/"); dispatchEvent(new PopStateEvent("popstate")); });
  await until(() => document.querySelector("#hero-heading"), undefined);
};
const turnstile = () => page.click('loc=role:checkbox[name="사람 확인 (로컬 테스트)"]');

// 열쇠만 없어지고 문구는 남은 상태를 만들어, 열쇠를 다시 넣는 화면들의 경로를 본다.
const toLocked = async () => {
  await page.evaluate(async () => (await import("/js/keystore.js?v=2.3.0&entry=3")).clearSpaceKey());
  await toHome();
  await press("공간 열쇠로 열기");
  await until(() => document.querySelector("#app-unlock-input"), undefined);
};
const toRecover = async () => {
  await toLocked();
  await press("복구 코드 사용");
  await until(() => document.querySelector("#paste-key-link"), undefined);
};

await copyInvite();
await toLocked();
await page.fill("#app-unlock-input", `${base}/app#k=${space.key}`);
await press("내 공간 열기");
await gone("잠금 화면 열쇠 입력");

await copyInvite();
await toRecover();
await page.fill("#paste-key-link", `${base}/app#k=${space.key}`);
await page.press("#paste-key-link", "Enter");
await gone("열쇠 붙여넣기 전환");

await copyInvite();
await toHome();
await press("내 공간 만들기");
await page.fill("#signup-invite-code", invite);
await turnstile();
await press("내 공간 만들기");
await gone("새 공간 생성");

await copyInvite();
await toRecover();
await page.fill("#recover-code-input", space.recovery_codes[0]);
await turnstile();
await press("복구 코드로 새 열쇠 발급");
await gone("복구 코드 재발급");
console.log("PASS invite text is dropped on every listed path");
