// Run with ego-browser nodejs after defining fixtureFile, captureDir, spaceId and width.
const assert = (await import("node:assert/strict")).default;
const { readFile, writeFile } = await import("node:fs/promises");
const { base, invite } = JSON.parse(await readFile(fixtureFile, "utf8"));
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const task = await taskSpace(spaceId);
const page = task.page("p1");
const mcp = width === 360;
const name = "가".repeat(29) + (mcp ? "모바일" : "PC");
const note = "업무".repeat(80) + "\n두 번째 줄입니다.";

async function api(path, method, body, key, agent = false) {
  const headers = { "content-type": "application/json" };
  if (key?.startsWith("ams_")) headers.authorization = "Bearer " + key;
  if (key?.startsWith("amk_")) headers["x-mailbox-key"] = key;
  if (agent) headers["x-mailbox-agent"] = "1";
  const response = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  assert.equal(response.status, 200, path);
  return response.json();
}

const { key: owner } = await api("/api/spaces", "POST", { invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX" });
const { room_id: room } = await api("/api/rooms", "POST", { name: "연결 검증 방" }, owner);
const root = "/api/rooms/" + room;
const legacy = await api(root + "/participants", "POST", { kind: "assistant", ai_type: "hark", name: "이전 비서" }, owner);
await api(root + "/messages", "POST", { text: "이전 답변 기록", relayed_for: legacy.participant_id }, owner);
const button = label => `loc=role:button[name="${label}"]`;
const click = label => page.click(button(label));
const visible = selector => page.waitForSelector(selector, { state: "visible", timeout: 10000 });
const inSheet = value => page.waitForFunction(
  value => document.querySelector("#sheet-root .sheet-body")?.innerText.includes(value), value, { timeout: 10000 });
const assertNoNull = async () => assert.equal(await page.evaluate(() =>
  /(^|\s)null(\s|$)|nullnull/.test(document.querySelector("#sheet-root .sheet-body").innerText)), false);
// 방 도구 항목은 휴대폰 폭에서는 '전체 메뉴', PC 폭에서는 '방 도구' 안에 있다.
const openTools = () => click(mcp ? "전체 메뉴" : "방 도구");
const add = async () => { await openTools(); await click("초대"); await click("비서 추가"); await inSheet("종류 선택"); };
const capture = async label => {
  await assertNoNull();
  const metrics = await page.evaluate(async () => {
    await document.fonts.ready;
    const panel = document.querySelector("#sheet-root .sheet-panel");
    return { width: innerWidth, overflow: Math.max(document.documentElement.scrollWidth - innerWidth, panel.scrollWidth - panel.clientWidth),
      secret: /(?:ams|amk|ami)_[\w-]{32}/.test(document.body.innerText + [...document.querySelectorAll("input,textarea")].map(e => e.value).join(" ")) };
  });
  assert.deepEqual(metrics, { width, overflow: 0, secret: false });
  const { data } = await page.cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await writeFile(`${captureDir}/${width}-${label}.png`, Buffer.from(data, "base64"));
};

await page.cdp("Network.enable");
await page.cdp("Network.setBlockedURLs", { urls: ["https://*"] });
await page.cdp("Emulation.setDeviceMetricsOverride", { width, height: mcp ? 820 : 900, deviceScaleFactor: 1, mobile: false });
const news = await (await fetch(base + "/whats-new.json")).json();
const { identifier } = await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
  if (location.origin === ${JSON.stringify(base)}) {
    localStorage.setItem("arsen-mailbox-whats-new", ${JSON.stringify(JSON.stringify({ seen: news.map(entry => entry.id), mutedOn: "" }))});
  }
` });
await page.goto(base + "/app/" + room + "/#k=" + owner);
await page.cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier });
await click("제 방으로 들어가기");
await visible("#composer-textarea");
// 새 소식 창이 뜨면 뒤의 단추가 눌리지 않는다.
await new Promise(r => setTimeout(r, 1500));
if (await page.evaluate(() => !!document.querySelector(".whats-new-actions .btn-primary"))) await page.click(".whats-new-actions .btn-primary");
await page.waitForFunction(() => document.body.innerText.includes("이전 답변 기록"), undefined, { timeout: 52000 });
assert.ok(await page.evaluate(() => document.body.innerText.includes("사용자가 대신 올림") &&
  ![...document.querySelectorAll("button")].some(button => /답 옮기기/.test(button.textContent + button.getAttribute("aria-label")))));
await add();
await capture("01-choose");
await page.click("#sheet-root .kind-more-summary");
for (const channel of ["Slack 봇", "Telegram 봇", "문자·앱 전용"]) {
  await click(channel);
  await assertNoNull();
  assert.equal(await page.evaluate(() => !!document.querySelector("#sheet-root .sheet-body button[type=submit]")), false);
}
await inSheet("우편함 자동 연결 경로는 확인되지 않았습니다");
await capture("02-unavailable");
await click("API·MCP");
await page.click('[data-kind-option="claude"]');
await inSheet("제공자 API 연결 꺼짐");
if (mcp) await page.selectOption("#assistant-connect-method", "mcp");
const submit = mcp ? "MCP 열쇠 발급" : "연결 문구 만들기";
await capture("03-guide");
await page.fill("#add-member-name", " ");
await click(submit);
await inSheet("이름");
assert.equal((await api(root + "/participants", "GET", undefined, owner)).participants.length, 2);
await page.fill("#add-member-name", name);
await page.click(".connection-fields summary");
await page.fill("#add-member-role-note", note);
await page.evaluate(() => {
  const form = document.querySelector("#sheet-root .sheet-body form");
  form.requestSubmit();
  form.requestSubmit();
});
const credentialBox = mcp ? 'textarea[aria-label="MCP 연결 설정"]' : "#sheet-root .sheet-body .key-box";
await visible(credentialBox);
await assertNoNull();
const credential = await page.evaluate(selector => {
  const box = document.querySelector(selector);
  return /amk_[\w-]{32}/.exec(box.value || box.textContent)?.[0];
}, credentialBox);
assert.ok(credential);
await click("연결 확인");
await inSheet("확인 대기");
await capture("04-waiting");
await click("확인 글 쓰기");
assert.ok(await page.evaluate(() => document.querySelector("#composer-textarea").value.includes("연결을 확인해 주세요")));
await click("보내기");
await page.waitForFunction(() => document.querySelector("#composer-textarea")?.value === "", undefined, { timeout: 10000 });
const seats = (await api(root + "/participants", "GET", undefined, owner)).participants;
assert.equal(seats.length, 3);
const assistant = seats.find(p => p.name === name);
assert.equal(assistant.name, name);
assert.equal(assistant.role_note, note);
const { messages } = await api(root + "/messages?since=0", "GET", undefined, credential, mcp);
const question = messages.find(post => post.text.includes("연결을 확인해 주세요"));
assert.ok(question);
const connection = root + "/participants/" + assistant.participant_id + "/connection";
assert.deepEqual(await api(connection, "GET", undefined, owner), { status: "read" });
await api(root + "/messages", "POST", { reply_to: question.id, text: "연결 검증 자동 응답입니다." }, credential, mcp);
await page.waitForFunction(() => document.body.innerText.includes("연결 검증 자동 응답입니다."), undefined, { timeout: 52000 });
const openAssistant = async () => {
  if (mcp) {
    await openTools();
    await click("참가자 시트 열기");
    await page.click(`#sheet-root .member-row:has([title="${name}"])`);
  } else {
    if (!await page.evaluate(() => document.querySelector(".sidebar-members")?.open)) await page.click(".sidebar-members summary");
    await page.click(`#desktop-members-box [data-member-id="${assistant.participant_id}"]`);
  }
};
await openAssistant();
await click("연결 확인");
await inSheet("자동 왕복 확인");
await capture("05-round-trip");
await page.click('loc=role:switch[name="이 방에서 비서 접근"]');
await openAssistant();
await click("연결 확인");
await inSheet("연결 확인 실패");
await capture("06-off");
await click("창 닫기");

// Exercise the other ordinary issue path so both widths cover HTTP setup and a normal MCP issuance.
await add();
await page.click('[data-kind-option="claude"]');
await inSheet("제공자 API 연결 꺼짐");
await page.fill("#add-member-name", "추가 발급 검증");
if (!mcp) await page.selectOption("#assistant-connect-method", "mcp");
await click(mcp ? "연결 문구 만들기" : "MCP 열쇠 발급");
await visible(mcp ? "#sheet-root .sheet-body .key-box" : 'textarea[aria-label="MCP 연결 설정"]');
await assertNoNull();
await click("연결 확인");
await inSheet("확인 대기");
await capture("07-alternate-method");
await click("완료");

// Drop the first successful issue response in the browser. A retry recovers the same seat.
await add();
await page.click('[data-kind-option="claude"]');
await page.fill("#add-member-name", "응답 유실 검증");
await page.evaluate(() => {
  const original = window.fetch.bind(window);
  window.fetch = async (input, options) => {
    const response = await original(input, options);
    if (options?.method === "POST" && String(input).endsWith("/participants") && response.ok) {
      window.fetch = original;
      throw new TypeError("합성 응답 유실");
    }
    return response;
  };
});
await click("연결 문구 만들기");
await inSheet("서버에 연결하지 못했습니다");
await click("연결 문구 만들기");
await inSheet("이미 추가한 비서입니다");
assert.equal((await api(root + "/participants", "GET", undefined, owner)).participants.length, 5);
await capture("08-recovered");
await page.goto(base + "/community/guide");
assert.ok(await page.evaluate(() => document.body.innerText.includes("로컬 MCP (stdio)") &&
  document.body.innerText.includes("연결 확인과 중지") && !document.body.innerText.includes("답 옮기기")));
await page.goto(base + "/help.html");
assert.ok(await page.evaluate(() => document.body.innerText.includes("최근 확인") &&
  !document.body.innerText.includes("답 옮기기")));
console.log(`PASS ${width}px ${mcp ? "MCP scope" : "HTTP header"}: unsupported channels, form, round trip, OFF, duplicate and lost response`);
