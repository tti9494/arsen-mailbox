/* Run via Ego Lite on test/local-ui-server.mjs with synthetic loopback data.
 * Caller declares fixtureFile, captureDir and optional spaceId.
 */
const assert = (await import("node:assert/strict")).default;
const { readFile, writeFile } = await import("node:fs/promises");
const { base, invite } = JSON.parse(await readFile(fixtureFile, "utf8"));
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const task = await taskSpace(typeof spaceId === "undefined" ? "우편함 F17 격리 검수" : spaceId);
const page = task.page("p1");
console.log({ spaceId: task.spaceId });
const prefs = "arsen-mailbox-room-guide";
const btn = name => `loc=role:button[name='${name}']`;
const click = name => page.click(btn(name));
const wait = selector => page.waitForSelector(selector, { state: "visible", timeout: 45000 });
const text = selector => page.evaluate(s => document.querySelector(s).textContent, selector);
const focused = selector => page.evaluate(s => document.activeElement.matches(s), selector);
const presses = key => page.keyboard.press(key);
const noGuide = () => page.evaluate(() => !document.querySelector(".room-guide, dialog.guide-dialog[open]"));
// 안내는 화면 곳곳을 가리키는 작은 팝업이 아니라 전체 안내 창의 '처음 사용' 탭으로 열린다.
async function guideOpen() {
  await wait("dialog.guide-dialog[open]");
  assert.equal(await text('dialog.guide-dialog [role="tab"][aria-selected="true"]'), "처음 사용");
  assert.ok(await focused("#guide-dialog-title"));
  assert.ok(await page.evaluate(() => !document.querySelector(".room-guide")), "no coach-mark popup");
}
const footer = ["[aria-label='설정 열기']", "[aria-label='채팅 설정'].mobile-only"];
const triggerSelector = width => width === 360 ? ".workspace-bottom .mailbox-faq-trigger" : ".workspace-rail .mailbox-faq-trigger";
const metrics = (width, height) => page.cdp("Emulation.setDeviceMetricsOverride", {
  width, height, deviceScaleFactor: 1, mobile: false,
});

// 열쇠 저장 화면은 3단계다. 복사 없이 넘어가면 한 번 더 묻는다.
const walkSaveSteps = async () => {
  const shown = (name) => page.evaluate((name) => [...document.querySelectorAll("button")]
    .some((b) => b.textContent.trim() === name && b.getClientRects().length), name);
  while (await shown("다음 단계")) {
    await page.click("loc=role:button[name='다음 단계']");
    if (await shown("저장했으니 계속")) await page.click("loc=role:button[name='저장했으니 계속']");
  }
};
async function api(path, method = "GET", key = null, body = undefined, expected = 200) {
  const headers = { "content-type": "application/json" };
  if (key?.startsWith("amk_")) headers["x-mailbox-key"] = key;
  else if (key) headers.authorization = "Bearer " + key;
  const response = await fetch(base + path, { method, headers, redirect: "error",
    body: body === undefined ? undefined : JSON.stringify(body) });
  assert.equal(response.status, expected, method + " " + path.replace(/\/rooms\/[^/]+/, "/rooms/:id"));
  return response.json();
}

async function snapshot(name, width, panel, height = width === 360 ? 800 : 900) {
  await page.waitForFunction(() => {
    const stage = document.querySelector(".office-stage");
    return !stage || getComputedStyle(stage).position === "relative";
  });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const boxes = await page.evaluate(selector => {
    const rect = node => {
      if (!node?.getClientRects().length) return null;
      const b = node.getBoundingClientRect();
      return [b.left, b.top, b.right, b.bottom].map(v => Math.round(v));
    };
    const get = selector => rect(document.querySelector(selector));
    return { width: innerWidth, height: innerHeight, overflow: document.documentElement.scrollWidth - innerWidth,
      panel: get(selector), stage: get(".office-stage"), input: get("#composer-textarea"),
      send: get('.composer-wrap [aria-label="보내기"]'), ring: get(".room-guide-ring:not([hidden])") };
  }, panel);
  const overlaps = (a, b) => a && b && a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
  assert.equal(boxes.width, width);
  assert.equal(boxes.height, height);
  assert.equal(boxes.overflow, 0);
  assert.ok(boxes.panel && boxes.panel[0] >= 0 && boxes.panel[1] >= 0 &&
    boxes.panel[2] <= width && boxes.panel[3] <= height, JSON.stringify(boxes));
  // 안내 창은 화면을 덮는 창이라 아래 입력란과 겹쳐도 된다. 방 안에 끼워 넣는 패널만 겹침을 본다.
  if (!panel.startsWith("dialog")) for (const name of ["input", "send", "stage", "ring"]) {
    assert.ok(!overlaps(boxes.panel, boxes[name]), name + " overlaps " + JSON.stringify(boxes));
  }
  for (const name of ["input", "send", "stage"]) if (boxes[name]) {
    assert.ok(boxes[name][1] >= 0 && boxes[name][3] <= height, name + " outside viewport");
  }
  const { data } = await page.cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(`${captureDir}/${name}.png`, Buffer.from(data, "base64"));
  return boxes;
}

// 새 열쇠 링크로 들어오면 입장 확인('제 방으로 들어가기')을 한 번 거친다. 이미 들어와 있으면 그대로 둔다.
async function enterRoom() {
  await page.waitForFunction(() => document.querySelector("#composer-textarea") ||
    [...document.querySelectorAll("button")].some(b => b.textContent.trim() === "제 방으로 들어가기" && !b.disabled));
  if (!(await page.evaluate(() => !!document.querySelector("#composer-textarea")))) await click("제 방으로 들어가기");
  await wait("#composer-textarea");
}

async function dismissNews() {
  if (await page.evaluate(() => !!document.querySelector(".whats-new-actions .btn-primary"))) {
    await page.click(".whats-new-actions .btn-primary");
  }
}

async function createRoom(width, name) {
  if (width === 360) await click("방 목록으로");
  await click("새 방");
  await page.fill("#new-room-name", name);
  await click("방 만들기");
  await page.waitForFunction(n => document.querySelector("#owner-room-heading")?.textContent === n, name);
}

// 폰에서는 채팅 설정이 방 머리의 '더보기'(방 도구) 창 안에 있다. 이미 열려 있으면 다시 누르지 않는다(누르면 닫힌다).
const shown = selector => page.evaluate(s => [...document.querySelectorAll(s)].some(node => node.getClientRects().length), selector);
async function openTools() { if (!(await shown("#room-tools"))) await click("전체 메뉴"); }
async function closeTools() { if (await shown("#room-tools")) await click("대화로"); }

async function restart(width) {
  const opener = footer[width === 360 ? 1 : 0];
  if (width === 360) await openTools();
  await page.click(opener);
  await wait(btn("처음 사용 안내 다시 보기"));
  await click("처음 사용 안내 다시 보기");
  await guideOpen();
  // 휴대폰에서는 연 단추가 접힌 메뉴 안이라 닫으면 대화 화면(본문)으로 초점이 간다.
  return width === 360 ? "#main-focus" : opener;
}

async function assertGuide(width) {
  const shot = await snapshot(`guide-${width}`, width, "dialog.guide-dialog[open]");
  await presses("Escape");
  assert.ok(await noGuide());
  return shot;
}

async function checkFaq(width, trigger = triggerSelector(width), prefix = "faq") {
  // 휴대폰에서는 단추가 접힌 '전체 메뉴' 안이라, 닫은 뒤 초점은 본문으로 간다.
  const folded = !(await shown(trigger));
  if (folded) await click("전체 메뉴");
  await page.click(trigger);
  // 안내는 방 안의 작은 패널이 아니라 창(dialog)으로 열린다. 질문 모음은 그 안의 한 탭이다.
  await wait("dialog.guide-dialog[open]");
  assert.ok(await focused("#guide-dialog-title"));
  await page.click("#guide-tab-faq");
  await page.waitForFunction(() => document.querySelectorAll(".mailbox-faq-results details").length === 12);
  const lookup = "복구 코드";
  await page.fill("#guide-faq-search", lookup);
  assert.equal(await text(".mailbox-faq-status"), "질문 2개");
  await click("방 설정");
  assert.match(await text(".mailbox-faq-status"), /찾은 질문이 없어요/);
  await click("전체");
  await page.fill("#guide-faq-search", "3d 세로");
  assert.equal(await text(".mailbox-faq-status"), "질문 1개");
  await page.click(".mailbox-faq-results summary");
  assert.match(await text(".mailbox-faq-results details[open]"), /평면도/);
  const shot = await snapshot(`${prefix}-${width}`, width, "dialog.guide-dialog[open]");
  const entries = await page.evaluate(() => performance.getEntriesByType("resource").map(entry => {
    const url = new URL(entry.name);
    return { local: url.origin === location.origin, path: url.pathname, hasSearch: url.searchParams.size > 1 };
  }));
  assert.ok(entries.some(item => item.path === "/js/help-faq.json" && item.local && !item.hasSearch));
  assert.ok(entries.every(item => item.local || item.path === "blank"));
  await presses("Escape");
  assert.ok(await focused(folded ? "#main-focus" : trigger));
  assert.ok(await page.evaluate(() => !document.querySelector("dialog.guide-dialog[open]") && !document.getElementById("guide-faq-search")));
  assert.equal(await page.evaluate(s => document.querySelector(s).getAttribute("aria-expanded"), trigger), "false");
  return shot;
}

await page.cdp("Network.enable");
await page.cdp("Network.setBlockedURLs", { urls: ["https://*"] });
const checks = {};
await metrics(360, 800);
await page.goto(base);
await wait("#hero-heading");
await click("내 공간 만들기");
await page.fill("#signup-invite-code", invite);
await page.click('loc=role:checkbox[name="사람 확인 (로컬 테스트)"]');
await click("내 공간 만들기");
await wait(".key-box");
assert.equal(await page.evaluate(() => document.querySelectorAll(".recovery-item").length), 10);
await page.click('loc=role:checkbox[name*="이 기기 브라우저에 열쇠 기억하기"]');
await walkSaveSteps();
await page.click('loc=role:checkbox[name*="저장했어요"]');
await click("내 공간으로 들어가기");
await wait("#owner-room-heading");
assert.ok(await noGuide(), "no guide before room creation");
const owner = await page.evaluate(async () => (await import("/js/keystore.js?v=2.3.0")).getSpaceKey());
await createRoom(360, "안내 검증 방");
assert.ok(await noGuide(), "방을 만들어도 안내 창은 저절로 열리지 않는다");
const { rooms: [{ room_id: id }] } = await api("/api/rooms", "GET", owner);
await page.reload();
await wait("#composer-textarea");
await dismissNews();
assert.ok(await noGuide(), "no guide after reload");
const assistant = await api(`/api/rooms/${id}/participants`, "POST", owner, {
  name: "안내 검증 비서", kind: "assistant", ai_type: "claude", interval_minutes: 10,
});
const guest = await api(`/api/rooms/${id}/participants`, "POST", owner, { name: "안내 검증 손님", kind: "human" });
assert.ok(assistant.participant_id);
await page.reload();
await page.click(".composer-extra > summary"); // 빠른 문구는 '작성 도구' 안에 있다
await wait(".quick-prompts button[aria-label^='@안내 검증 비서']");
await dismissNews();
await page.click(".quick-prompts button[aria-label^='@안내 검증 비서']");
assert.match(await page.evaluate(() => document.querySelector("#composer-textarea").value), /^@안내 검증 비서/);
await page.fill("#composer-textarea", "작성 중인 문장 🍃");
const opener = await restart(360);
await presses("Escape");
assert.ok(await noGuide() && await focused(opener));
await restart(360);
checks.guide360 = await assertGuide(360);
assert.ok(await focused(opener));
assert.equal(await page.evaluate(() => document.querySelector("#composer-textarea").value), "작성 중인 문장 🍃");
// 공간을 연 상태에서도 안내와 질문 모음이 열린다. 더보기 창이 열려 있으면 공간이 가려지므로 먼저 닫는다.
await closeTools();
await openTools(); // 공간 보기도 휴대폰에서는 전체 메뉴 안에 있다
await click("공간 보기");
await restart(360);
checks.guideSpace360 = await assertGuide(360);
checks.faq360 = await checkFaq(360);
await closeTools();
await page.click('.composer-wrap [aria-label="보내기"]');
await page.waitForFunction(() => document.querySelector("#messages-scroll-box").textContent.includes("작성 중인 문장 🍃"));
await createRoom(360, "두 번째 안내 검증 방");
await wait("#composer-textarea");
assert.ok(await noGuide(), "no guide when creating another room");
const second = (await api("/api/rooms", "GET", owner)).rooms.find(room => room.room_id !== id);
await api(`/api/rooms/${second.room_id}/participants`, "GET", guest.key, undefined, 403);
await page.goto(base + "/app/" + id + "/");
await wait("#composer-textarea");
assert.ok(await noGuide());
await metrics(1440, 900);
await page.evaluate(async () => (await import("/js/theme.js?v=2.3.0")).applyTheme("light", false));
await dismissNews();
const desktopOpener = await restart(1440);
checks.guide1440 = await assertGuide(1440);
assert.ok(await focused(desktopOpener));
checks.faq1440 = await checkFaq(1440);
// 현황판 탭은 없다(같은 '사용량과 한도'가 설정에 있다). 탐색은 대화·설정·안내만 둔다.
assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(".workspace-rail .room-nav-item")]
  .filter(node => node.getClientRects().length).map(node => node.textContent.trim())), ["대화", "설정", "안내"]);
assert.ok(await noGuide());
await metrics(360, 800);
await page.goto(base + "/r/" + id + "/#k=" + guest.key);
await enterRoom();
await dismissNews();
assert.ok(await noGuide());
assert.equal(await page.evaluate(() => document.querySelectorAll("[data-room-guide-anchor]").length), 0);
await openTools();
await click("채팅 설정");
await wait(".chat-settings-root");
assert.ok(await page.evaluate(() => !document.querySelector(".chat-settings-root").textContent.includes("처음 사용 안내 다시 보기")));
await click("창 닫기");
checks.guestFaq360 = await checkFaq(360, ".guest-shell .mailbox-faq-trigger", "guest-faq");
await api(`/api/rooms/${id}/room_scene`, "PATCH", guest.key, { product_id: "dark-office" }, 403);
const existing = await api("/api/spaces", "POST", null, { invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX" });
const priorRoom = await api("/api/rooms", "POST", existing.key, { name: "기존 사용자의 방" });
await page.evaluate(k => localStorage.removeItem(k), prefs);
await page.goto(base + "/app/" + priorRoom.room_id + "/#k=" + existing.key);
await enterRoom();
assert.ok(await noGuide(), "existing room on a fresh guide preference");
await dismissNews();
await createRoom(360, "기존 사용자의 새 방");
await wait("#composer-textarea");
await page.waitForFunction(() => !document.querySelector(".sheet-panel"));
assert.ok(await noGuide(), "existing owner is not interrupted when adding a room");
assert.equal(await page.evaluate(k => localStorage.getItem(k), prefs), null);
await writeFile(`${captureDir}/ui-metrics.json`, JSON.stringify(checks, null, 2));
console.log("PASS F17 guide and FAQ, 360/1440, keyboard, existing flows and role boundaries");
