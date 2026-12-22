// Feed to ego-browser nodejs with fixtureFile, captureDir and spaceId.
// The fixture must be served by test/local-ui-server.mjs on loopback.
const assert = (await import("node:assert/strict")).default;
const fs = await import("node:fs/promises");
const { base, invite } = JSON.parse(await fs.readFile(fixtureFile));
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const task = await taskSpace(spaceId);
const page = task.page("p1");
const btn = (name) => `loc=role:button[name="${name}"]`;
const wait = (selector) => page.waitForSelector(selector, { state: "visible", timeout: 10000 });
const press = (key) => page.keyboard.press(key);
const size = (width) => page.cdp("Emulation.setDeviceMetricsOverride",
  { width, height: 900, mobile: false, deviceScaleFactor: 1 });
const capture = async (name) => {
  const { data } = await page.cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  await fs.writeFile(`${captureDir}/${name}.png`, Buffer.from(data, "base64"));
};
const hit = async (path, method, data, key) => {
  const response = await fetch(base + path, { method, headers: {
    "content-type": "application/json", ...(key ? { authorization: "Bearer " + key } : {}),
  }, body: JSON.stringify(data) });
  assert.equal(response.status, 200, path);
  return response.json();
};

const { key } = await hit("/api/spaces", "POST", { invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX" });
const news = await (await fetch(base + "/whats-new.json")).json();
await page.cdp("Network.enable");
await page.cdp("Network.setBlockedURLs", { urls: ["https://*"] });
const { identifier } = await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `
  if (location.origin === ${JSON.stringify(base)}) {
    localStorage.setItem("arsen-mailbox-whats-new", ${JSON.stringify(JSON.stringify({
      seen: news.map(({ id }) => id), mutedOn: "",
    }))});
    window.addEventListener("beforeinstallprompt", (event) => {
      if (!event.isTrusted) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    });
  }
` });
try {
  await size(360);
  await page.goto(base + "/app#k=" + key);
  await wait(".chat-pane .empty-state");
  await page.click(".chat-pane .empty-state button");
  await page.fill("#new-room-name", "로컬 제보 재현 방");
  await page.click(btn("방 만들기"));
  await wait("#composer-textarea");
  const { rooms: [{ room_id: room }] } = await hit("/api/rooms", "GET", undefined, key);
  assert.ok(room);
  await page.fill("#composer-textarea", "설치 안내 왕복 초안");

  const guide = async () => {
    await page.click("#rooms-drawer-toggle");
    await page.click(btn("홈 화면 추가"));
    await wait("[data-install-controls] p");
  };
  const installText = () => page.evaluate(() => document.querySelector("[data-install-controls] p").textContent);
  await guide();
  assert.match(await installText(), /브라우저에서 계속 이용/);
  assert.ok(await page.evaluate(() => document.querySelector("[data-install-controls] button").hidden));
  await capture("install-360-manual");
  await press("Escape");
  assert.equal(await page.evaluate(() => document.activeElement.id), "rooms-drawer-toggle");
  assert.equal(await page.evaluate(() => document.querySelector("#composer-textarea").value), "설치 안내 왕복 초안");
  await guide();
  await page.evaluate(() => {
    window.testPrompts = 0;
    const simulated = new Event("beforeinstallprompt", { cancelable: true });
    simulated.prompt = async () => { window.testPrompts++; return { outcome: "dismissed" }; };
    window.dispatchEvent(simulated);
  });
  const installButton = "[data-install-controls] button";
  await wait(installButton);
  assert.equal(await page.evaluate(() => window.testPrompts), 0);
  await page.click(installButton);
  assert.equal(await page.evaluate(() => window.testPrompts), 1);
  assert.match(await installText(), /브라우저에서 계속 이용/);
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  assert.match(await installText(), /앱 설치가 확인/);
  await press("Escape");
  await guide();
  assert.match(await installText(), /앱 설치가 확인/);
  assert.ok(await page.evaluate(() => document.querySelector("[data-install-controls] button").hidden));
  await capture("install-360-installed");
  await press("Escape");
  console.log("PASS Android-width navigation, repeatable install guide, unsupported, dismissed and installed signals");

  await page.evaluate(() => {
    window.testClipboard = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async (text) => { window.testClipboard.push(text); },
    } });
  });
  await page.click(btn("참가자 시트 열기"));
  await page.click(btn("참가자 넣기"));
  await page.click(btn("비서 추가"));
  await page.click('[data-kind-option="claude"]');
  await page.fill("#add-member-name", "검증 비서");
  await page.click(btn("연결 문구 만들기"));
  const copy = btn("열쇠만 복사");
  await wait(copy);
  await page.click(copy);
  await page.click(btn("연결 문구 복사"));
  assert.ok(await page.evaluate(() => {
    const [onlyKey, guide] = window.testClipboard;
    window.testClipboard.length = 0;
    return /^amk_[\w-]+$/.test(onlyKey) && guide.includes(onlyKey) && guide.includes("[ARSEN 우편함 연결]");
  }));
  await press("Escape");
  assert.equal(await page.evaluate(() => !!document.querySelector(".sheet-panel .key-box")), false);
  await page.click(btn("참가자 시트 열기"));
  await page.click(btn("참가자 넣기"));
  assert.equal(await page.evaluate(() => [...document.querySelectorAll(".sheet-panel button")]
    .some((node) => node.textContent.trim() === "열쇠만 복사")), false);
  await press("Escape");

  const guest = await hit(`/api/rooms/${room}/participants`, "POST", { kind: "human", name: "검증 손님" }, key);
  await hit("/api/me", "PATCH", { room_limit: 1, participant_limit: 3 }, key);
  await size(1440);
  await page.click(btn("새 방"));
  await page.fill("#new-room-name", "상한에서 거절할 방");
  await page.click(btn("방 만들기"));
  await wait(".sheet-panel .composer-feedback");
  assert.match(await page.evaluate(() => document.querySelector(".sheet-panel .composer-feedback").textContent), /방 수에 도달/);
  await press("Escape");
  if (!await page.evaluate(() => document.querySelector(".sidebar-members").open)) await page.click(".sidebar-members summary");
  await page.click(btn("참가자 넣기"));
  await page.click(btn("비서 추가"));
  await page.click('[data-kind-option="claude"]');
  await page.fill("#add-member-name", "좌석 상한에서 거절할 비서");
  await page.click(btn("연결 문구 만들기"));
  await wait(".sheet-panel .composer-feedback");
  assert.match(await page.evaluate(() => document.querySelector(".sheet-panel .composer-feedback").textContent), /참가자 자리가 가득/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  await capture("participant-limit-1440");
  await press("Escape");
  await page.goto(guest.human_link);
  await wait("#guest-room-heading");
  assert.equal(await page.evaluate(() => !!document.querySelector(".rooms-pane, [data-install-controls]")), false);
  console.log("PASS one-time assistant key-only copy, close and no re-exposure, guest access and distinct capacity errors");

  await page.goto(base + "/community/guide#guide-connect");
  const heading = "Claude에서 아르센 우편함 연결하기";
  const guideHeading = `loc=role:heading[name="${heading}"]`;
  await page.waitForSelector(guideHeading, { state: "attached", timeout: 10000 });
  await page.evaluate((text) => [...document.querySelectorAll("h3")].find((h) => h.textContent === text)
    .scrollIntoView({ block: "center" }), heading);
  assert.ok(await page.evaluate(() => document.body.innerText.includes("셋톡") &&
    document.body.innerText.includes("mailbox.arsen-ai.com") && document.documentElement.scrollWidth === innerWidth));
  await capture("connection-guide-1440");
  console.log("PASS service-specific official connection guide");
} finally {
  await page.cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier });
}
