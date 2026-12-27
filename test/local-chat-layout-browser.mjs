// Use ego-browser nodejs with fixtureFile, captureDir, spaceId and imageFile.
// Start test/local-ui-server.mjs with the chat-layout fixture mode.
const assert = (await import("node:assert/strict")).default;
const { readFile, writeFile } = await import("node:fs/promises");
const { base, chatLayout: { key, archive, retention } } = JSON.parse(await readFile(fixtureFile, "utf8"));
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const task = await taskSpace(spaceId);
const page = task.page("p1");
const btn = (name) => `loc=role:button[name="${name}"]`;
const wait = (selector) => page.waitForSelector(selector, { state: "visible", timeout: 10000 });
const press = (key) => page.keyboard.press(key);
const text = (selector) => page.evaluate((sel) => document.querySelector(sel).textContent, selector);
const focused = (selector) => page.evaluate((sel) => document.activeElement.matches(sel), selector);
const size = (width, height = 900) => page.cdp("Emulation.setDeviceMetricsOverride", {
  width, height, deviceScaleFactor: 1, mobile: false,
});
const type = (selector, value) => page.fill(selector, value);
const check = async (condition, argument) => {
  try {
    await page.waitForFunction(condition, argument, { timeout: 12000 });
  } catch (cause) {
    const view = await page.evaluate(() => ({
      heading: document.querySelector("#owner-room-heading, #guest-room-heading")?.textContent,
      summary: document.querySelector("#room-summary")?.title,
      status: document.querySelector("#chat-status-slot")?.textContent,
    }));
    throw new Error(`${condition} ${JSON.stringify(view)}`, { cause });
  }
};
const capture = async (name) => {
  const { data } = await page.cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(`${captureDir}/${name}.png`, Buffer.from(data, "base64"));
};

async function api(path, body, auth = key, status = 200, method = body ? "POST" : "GET") {
  const headers = { "content-type": "application/json" };
  if (auth.startsWith("amk_")) headers["x-mailbox-key"] = auth;
  else headers.authorization = "Bearer " + auth;
  const response = await fetch(base + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(response.status, status, path);
  return response.json();
}

const { room_id: room } = await api("/api/rooms", { name: "제품 검토 방" });
const { room_id: notes } = await api("/api/rooms", { name: "다음 작업 메모" });
const path = "/api/rooms/" + room;
const add = (scope, name, kind, extra = {}) => api(scope + "/participants", { name, kind, ...extra });
const ai = await add(path, "다온", "assistant", { ai_type: "claude", role_note: "검토 요약" });
const otherAi = await add(path, "새봄", "assistant", { ai_type: "gemini", role_note: "자료 확인" });
const guest = await add(path, "마루", "human");
const unread = await add("/api/rooms/" + notes, "다람", "human");
const post = (scope, text, auth, extra = {}) => api(scope + "/messages", { text, ...extra }, auth);
await post("/api/rooms/" + notes, "다음 회의 안건을 남겨 두었습니다.", unread.key);
await post("/api/rooms/" + notes, "자료 목록을 갱신했습니다.", unread.key);
await post(path, "이번 주 검토 자료를 이 방에 모아 주세요.");
const question = await post(path, "@다온 @새봄 자료 접수 상태를 알려 주세요.");
await post(path, "검토할 자료 세 건을 확인했습니다. 첫 두 건은 묶어서 볼 수 있습니다.", ai.key, { reply_to: question.id });
await post(path, "모바일에서도 첨부가 잘 보이는지 확인하고, 긴 글은 다음 회의 전에 한 번 더 살펴보겠습니다.", otherAi.key, { reply_to: question.id });
const own = await post(path, "회의록에 검토 순서를 적어 두었습니다.", guest.key);
const long = await post(path, "공유할 작업 메모입니다.\n\n" + "검토 결과와 다음 순서를 항목별로 기록했습니다.\n".repeat(22)
  + "https://example.invalid/" + "a".repeat(90), guest.key);

await page.cdp("Network.enable");
await page.cdp("Network.setBlockedURLs", { urls: ["https://*"] });
const feed = await (await fetch(base + "/whats-new.json")).json();
const preferences = JSON.stringify({ skin: "imessage", fontSize: 15, sendKey: "enter", chime: false });
const seen = JSON.stringify({ seen: feed.map((entry) => entry.id), mutedOn: "" });
const { identifier } = await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
  if (location.origin === ${JSON.stringify(base)}) {
    localStorage.setItem("arsen-mailbox-whats-new", ${JSON.stringify(seen)});
    localStorage.setItem("arsen.mailbox.v2.chat_prefs", ${JSON.stringify(preferences)});
    localStorage.setItem("arsen.mailbox.v2.theme", "light");
    localStorage.setItem("arsen.mailbox.v2.look_moved","{}");
  }
` });

await size(1440);
await page.goto(base + "/app/" + room + "/#k=" + key);
await page.cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier });
await wait(".msg-row");
assert.equal(await text("#owner-room-heading"), "제품 검토 방");
assert.equal(await page.evaluate(() => document.querySelector("#room-summary").title), "글 6개 · 참가자 4명 (AI 2명)");
assert.ok(await page.evaluate(() => !location.hash && document.documentElement.dataset.chatSkin === "sky"));
assert.equal(await text(`[data-room-id="${notes}"] .unread-badge`), "2");
assert.equal(await page.evaluate(() => [...document.querySelectorAll(".msg-row")].every((row) =>
  row.querySelector(".avatar")?.getClientRects().length && row.querySelector(".sender-name") && row.querySelector("time"))), true);
assert.equal(await page.evaluate(() => document.querySelectorAll(".msg-reply-ref").length), 2);
await page.click(`[data-message-action="expand-${long.id}"]`);
assert.ok(await focused(`[data-message-action="expand-${long.id}"]`));
await press("Enter");
assert.ok(await page.evaluate((id) =>
  document.querySelector(`[data-message-action="expand-${id}"]`).getAttribute("aria-expanded") === "false", long.id));
await page.click(".sidebar-members summary");
assert.equal(await page.evaluate(() => document.querySelector(".sidebar-members").open), false);
await press("Enter");
await wait("#desktop-members-box .member-row");
assert.ok((await text("#desktop-members-box")).includes("검토 요약"));
console.log("PASS room membership, real unread badge, row attribution, expandable timeline and sidebar");

const composer = "#composer-textarea";
await page.click(`[data-message-action="reply-${own.id}"]`);
assert.ok(await focused(composer));
await type(composer, "앞 선택 뒤");
await page.evaluate(() => document.querySelector("#composer-textarea").setSelectionRange(2, 4));
await page.evaluate(() => document.querySelector(".quick-prompt[title]").focus());
await press("Enter");
assert.equal(await page.evaluate(() => document.querySelector("#composer-textarea").value), "앞 @전체 뒤");
assert.ok(await focused(composer));
await page.evaluate(() => document.querySelector("#composer-textarea").dispatchEvent(
  new KeyboardEvent("keydown", { key: "Enter", repeat: true, cancelable: true })));
for (let tab = 0; tab < 3 && !(await focused(".quick-prompt:last-child")); tab++) {
  await press("Shift+Tab");
}
assert.ok(await focused(".quick-prompt:last-child"));
await press("Space");
assert.equal(await page.evaluate(() => document.querySelector("#composer-textarea").value),
  "앞 @전체 현재 상태와 다음 할 일을 정리해 주세요. 뒤");
const draft = await page.evaluate(() => {
  const input = document.querySelector("#composer-textarea");
  input.setSelectionRange(2, 5, "backward");
  return [input.value, input.selectionStart, input.selectionEnd, input.selectionDirection];
});
await page.setInputFiles(".composer-wrap input[type=file]", [imageFile]);
await wait(".image-draft img");
await page.evaluate(() => document.querySelector("#composer-textarea").focus());
await page.click('.workspace-rail [data-mailbox-view="dashboard"]');
await wait(".room-dashboard .usage-grid");
await capture("workspace-1440-dashboard");
assert.ok(await focused("#dashboard-heading"));
assert.equal(await page.evaluate(() => document.querySelector(".room-dashboard .usage-stat-val").innerText.split(" / ")[0]), "3");
await page.click('.workspace-rail [data-mailbox-view="chat"]');
assert.ok(await focused(composer));
assert.deepEqual(await page.evaluate(() => {
  const input = document.querySelector("#composer-textarea");
  return [input.value, input.selectionStart, input.selectionEnd, input.selectionDirection];
}), draft);
await wait(".image-draft img");
assert.ok((await text("#composer-reply-bar")).includes("답장 중"));
assert.equal((await api(path + "/messages?since=0", undefined, guest.key)).messages.length, 6);
console.log("PASS keyboard quick prompts, message count unchanged, dashboard focus, draft/selection/reply/image retained");

await page.click(btn("붙인 이미지 지우기"));
await page.click(btn("취소"));
await type(composer, "");
const opensSettings = (width) => width > 960 ? ".rooms-pane [aria-label='설정 열기']" : ".chat-pane [aria-label='채팅 설정']";
const theme = async (width, mode, accent) => {
  await page.click(opensSettings(width));
  await page.evaluate(({ mode, accent }) => {
    document.querySelector(`[data-brightness-option="${mode}"]`).click();
    document.querySelector(`[data-accent="${accent}"]`).click();
  }, { mode, accent });
  assert.equal(await page.evaluate(() => document.querySelector(".accent-option[aria-pressed=true]").dataset.accent), accent);
  await press("Escape");
  assert.ok(await focused(opensSettings(width)));
};

await size(360);
const opener = "#rooms-drawer-toggle";
await page.click(opener);
await wait("#rooms-drawer[open]");
await capture("workspace-360-drawer");
assert.ok(await focused(".drawer-close"));
await press("Shift+Tab");
assert.ok(await focused("#rooms-drawer .rooms-pane :last-child"));
await press("Tab");
assert.ok(await focused(".drawer-close"));
await press("Escape");
assert.ok(await focused(opener));
assert.equal(await page.evaluate(() => document.querySelector("dialog").open), false);
await page.click(opener);
await page.click(btn("새 방"));
await wait("#new-room-name");
await type("#new-room-name", "새 검수 방");
await page.click(btn("방 만들기"));
await check(() => document.querySelector("#owner-room-heading").textContent === "새 검수 방" && !document.querySelector(".sheet-panel"));
await page.click(opener);
await page.click(`[data-room-id="${archive}"]`);
await check(() => document.querySelector("#room-summary").title.startsWith("불러온 글 50개"));
await page.evaluate(() => document.querySelector("[data-history-more]").focus({ preventScroll: true }));
await press("Enter");
await check(() => document.querySelector("#room-summary").title.startsWith("글 53개"));
await page.click(opener);
await page.click(`[data-room-id="${room}"]`);
await check(() => document.querySelector("#room-summary").title.startsWith("글 6개"));
await page.click(opener);
if (!(await page.evaluate(() => document.querySelector(".sidebar-members").open))) {
  await page.click(".sidebar-members summary");
}
await wait(".sidebar-members .members-toolbar");
await page.click(btn("참가자 넣기"));
await page.click(btn("비서 추가"));
await page.click('[data-kind-option="claude"]');
await wait("#add-member-name");
await press("Escape");
assert.ok(await focused(opener));
assert.equal(await page.evaluate(() => document.querySelector(".workspace-bottom").innerText.trim().split(/\s+/).join(",")), "ARSEN,우편함,대화,설정,안내");
console.log("PASS drawer Tab/Shift+Tab/Escape, new room, partial/full history and participant entry");

await size(360, 420);
await page.cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
assert.ok(await page.evaluate(() => matchMedia("(pointer: coarse)").matches));
await type(composer, "자동 발송 없이 남겨 둘 작성 문장입니다.\n두 번째 줄\n세 번째 줄");
await page.click(`.quick-prompt[title]`);
await press("Enter");
assert.ok(await page.evaluate(() => {
  const nav = document.querySelector(".workspace-bottom").getBoundingClientRect();
  const input = document.querySelector("#composer-textarea").getBoundingClientRect();
  const send = document.querySelector(".composer-wrap button[type=submit]").getBoundingClientRect();
  return input.bottom <= nav.top && send.bottom <= nav.top && input.top >= 0 && nav.bottom <= innerHeight;
}));
assert.equal((await api(path + "/messages?since=0", undefined, guest.key)).messages.length, 6);
await type(composer, "");
await page.cdp("Emulation.setTouchEmulationEnabled", { enabled: false });
console.log("PASS reduced keyboard-height viewport, composer and send clear of navigation");

const captures = [];
for (const width of [360, 768, 1440]) {
  await size(width);
  for (const mode of ["light", "dark"]) {
    const accent = mode === "light" ? "teal" : "blue";
    await theme(width, mode, accent);
    const metrics = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const transitions = document.getAnimations().filter((animation) =>
        animation.effect?.getComputedTiming().iterations !== Infinity);
      await Promise.allSettled(transitions.map((animation) => animation.finished));
      document.querySelector("#main-focus").focus({ preventScroll: true });
      const panel = document.querySelector(".chat-pane");
      const visibleActive = [...document.querySelectorAll(".room-nav-item[aria-current='page']")].find((node) => node.getClientRects().length);
      const colors = getComputedStyle(visibleActive);
      return {
        width: innerWidth,
        documentOverflow: document.documentElement.scrollWidth - innerWidth,
        panelOverflow: panel.scrollWidth - panel.clientWidth,
        mode: document.documentElement.dataset.theme,
        activeText: colors.color, activeBackground: colors.backgroundColor,
      };
    });
    assert.equal(metrics.width, width);
    assert.equal(metrics.documentOverflow, 0);
    assert.equal(metrics.panelOverflow, 0);
    assert.equal(metrics.mode, mode);
    await capture(`workspace-${width}-${mode}`);
    captures.push(metrics);
  }
}
await theme(1440, "system", "plum");
for (const mode of ["light", "dark"]) {
  await page.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: mode }] });
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme), mode);
}
// Continue on a fresh space for actual sends. The first space has exercised
// enough navigation to hit the normal one-minute owner request ceiling.
await page.goto(base + "/app/" + retention.room + "/#k=" + retention.key);
await wait(".msg-row");
assert.ok(await page.evaluate(() => !document.documentElement.hasAttribute("data-theme") &&
  document.documentElement.dataset.chatAccent === "plum" && document.documentElement.dataset.chatSkin === "sky"));
console.log("PASS six viewport/theme captures, system brightness, and old skin plus accent persistence", captures);

const retentionPath = "/api/rooms/" + retention.room;
await page.click(btn("참가자 넣기"));
await page.click(btn("비서 추가"));
await page.click('[data-kind-option="claude"]');
await type("#add-member-name", "채움");
await page.click(btn("연결 문구 만들기"));
await page.click(btn("연결 확인"));
await page.click(btn("완료"));
await wait(btn("@채움"));
const member = (await api(retentionPath + "/participants", undefined, retention.key)).participants
  .find((p) => p.name === "채움" && p.kind === "assistant");
assert.ok(member);

await page.click(btn("@채움"));
await page.keyboard.type("첨부 검수 답변");
await page.setInputFiles(".composer-wrap input[type=file]", [imageFile]);
await wait(".image-draft img");
await page.click(btn("보내기"));
await check(() => [...document.querySelectorAll(".msg-body")].some((node) => node.innerText.includes("첨부 검수")));
const result = await api(retentionPath + "/messages?since=0", undefined, retention.guestKey);
assert.equal(result.messages.length, 3);
assert.equal(result.messages.at(-1).text, "@채움 첨부 검수 답변");
assert.ok(result.messages.at(-1).image);
assert.deepEqual(result.questions.filter((q) => q.question_id === result.messages.at(-1).id).map((q) => q.participant_id),
  [member.participant_id]);
await page.waitForSelector(".message-image img", { state: "attached", timeout: 10000 });

await size(360);
await page.goto(guest.human_link);
await wait("#guest-room-heading");
await check(() => document.querySelector("#guest-room-heading").textContent === "제품 검토 방");
assert.ok(await page.evaluate(() => !document.querySelector(".workspace-rail, .workspace-bottom, #rooms-drawer")));

assert.ok(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth));
await page.click(btn("참가자 시트 열기"));
await wait(".sheet-panel");
assert.equal(await page.evaluate(() => document.querySelectorAll(".sheet-panel button.member-row").length), 0);
await press("Escape");
assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "참가자 시트 열기");
await page.click(btn("채팅 설정"));
await wait(".chat-settings-root");
assert.equal(await page.evaluate(() => !!document.querySelector("#chat-owner-name-input, #space-retention")), false);
await press("Escape");
await api(`/api/rooms/${notes}/messages?since=0`, undefined, guest.key, 403);
await page.goto(retention.guestLink);
await check(() => document.querySelector("#room-summary").title.startsWith("글 3개"));
await api("/api/me", { retention_days: 7, confirm: "보관 기간 단축" }, retention.guestKey, 403, "PATCH");
assert.equal((await api("/api/me", undefined, retention.key)).retention_days, 30);
await api("/api/me", { retention_days: 7 }, retention.key, 400, "PATCH");
assert.equal((await api("/api/me", { retention_days: 7, confirm: "보관 기간 단축" }, retention.key, 200, "PATCH")).retention_days, 7);
await check(() => document.querySelector("#room-summary").title.startsWith("글 2개"));
assert.equal(await page.evaluate(() => document.getElementById("messages-scroll-box").innerText.includes("보관 기간 경계 글")), false);
await page.goto(base + "/app/" + retention.room + "/#k=" + retention.key);
await check(() => document.querySelector("#room-summary").title.startsWith("글 2개"));
assert.ok((await text("#messages-scroll-box")).includes("최근 보관 글"));
await page.evaluate(() => document.querySelector(".msg-reply-btn").focus({ preventScroll: true }));
await page.click('.workspace-bottom [data-mailbox-view="dashboard"]');
await page.click('.workspace-bottom [data-mailbox-view="chat"]');
assert.ok(await focused(".msg-reply-btn"));
console.log("PASS attachment and named routing, guest roster and cross-room bounds, owner retention confirmation and expired history filters");
