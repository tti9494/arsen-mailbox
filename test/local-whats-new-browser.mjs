// Feed to ego-browser nodejs with fixtureFile from test/local-ui-server.mjs, and optionally captureDir and spaceId.
const assert = (await import("node:assert/strict")).default;
const { readFile } = await import("node:fs/promises");
const { base, invite } = JSON.parse(await readFile(fixtureFile, "utf8"));
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const task = await taskSpace(typeof spaceId === "undefined" ? "Mailbox what's new local QA" : spaceId);
const page = task.page("p1");
console.log({ spaceId: task.spaceId });
await page.cdp("Network.enable");
await page.cdp("Network.setBlockedURLs", { urls: ["https://*"] });
const pressButton = (label) => page.click(`loc=role:button[name="${label}"]`);
const wait = (selector) => page.waitForSelector(selector, { state: "visible", timeout: 8000 });
const sheet = '[aria-modal="true"]';
const list = '.whats-new-list';
const checkFocusTrap = async () => {
  const active = () => page.evaluate(() => {
    const node = document.activeElement;
    return node.closest(".sheet-panel") ? node.getAttribute("aria-label") || node.textContent : null;
  });
  await page.focus(`${list} a`);
  await page.keyboard.press("Tab");
  assert.equal(await active(), "창 닫기");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await active(), "변경 기록 전체 보기");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await active(), "오늘 하루 안 보기");
  await page.keyboard.press("Tab");
  assert.equal(await active(), "변경 기록 전체 보기");
};
const ready = () => page.waitForFunction(() => document.querySelector(".whats-new-trigger:not([hidden])") !== null, undefined, { timeout: 8000 });
const closed = () => page.waitForFunction(() => !document.querySelector(".whats-new-list"));
const activeTrigger = () => page.evaluate(() => document.activeElement?.matches(".whats-new-trigger"));
const clickNews = async () => {
  const selector = await page.evaluate(() => {
    const visible = [...document.querySelectorAll(".whats-new-trigger")].filter((n) => n.getClientRects().length);
    if (visible.length !== 1) return null;
    if (visible[0].closest(".guest-shell")) return ".guest-shell .whats-new-trigger";
    return visible[0].matches(".mobile-only") ? ".chat-pane .whats-new-trigger" : ".rooms-pane .whats-new-trigger";
  });
  assert.ok(selector, "there is exactly one visible 새 소식 entry point");
  await page.click(selector);
};
const shot = (width, theme, name) => typeof captureDir === "undefined" ? undefined :
  page.screenshot({ path: `${captureDir}/${width}-${theme}-${name}.png` });

async function api(path, body, key) {
  const headers = { "content-type": "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;
  const response = await fetch(base + path, { method: "POST", headers, body: JSON.stringify(body) });
  assert.equal(response.status, 200, path);
  return response.json();
}
async function createRoom(key) {
  const { room_id: room } = await api("/api/rooms", { name: "새 소식 검증방" }, key);
  const { human_link } = await api(`/api/rooms/${room}/participants`, { name: "손님", kind: "human" }, key);
  return { ownerPath: `${base}/app/${room}/`, guestLink: new URL(human_link) };
}
let { key } = await api("/api/spaces", { invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX" });
let { ownerPath, guestLink } = await createRoom(key);
// The operations feed lists shipped releases only. Each one must be rendered exactly as served.
const feed = await (await fetch(base + "/whats-new.json")).json();
assert.deepEqual(feed.map(({ version }) => version), ["v2.12.1", "v2.12.0", "v2.11.1", "v2.11.0", "v2.10.2"]);
assert.match(await (await fetch(base + "/community")).text(), /<h2 id="releases-title">/);
const entries = () => page.evaluate(() => [...document.querySelectorAll(".whats-new-entry")].map((entry) => ({
  label: entry.querySelector(".field-hint").textContent,
  title: entry.querySelector("h3").textContent,
  lines: [...entry.querySelectorAll("li")].map((line) => line.textContent),
})));
const go = (scenario = "", guestMode = false, theme = "", hash = guestMode ? guestLink.hash : `#k=${key}`) => page.goto(
  `${guestMode ? guestLink.origin + guestLink.pathname : ownerPath}` +
  `?news-case=${scenario}&news-theme=${theme}${hash}`);

const { identifier } = await page.cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(${() => {
  const params = new URLSearchParams(location.search);
  const scenario = params.get("news-case");
  const theme = params.get("news-theme");
  const storageKey = "arsen-mailbox-whats-new";
  if (theme) {
    document.addEventListener("DOMContentLoaded", () => { document.documentElement.dataset.theme = theme; });
  }
  if (["reset", "busy", "typing", "guest-key", "owner-key", "urgent-first", "many"].includes(scenario)) localStorage.removeItem(storageKey);
  if (scenario === "yesterday" || scenario === "urgent") {
    const date = new Date();
    if (scenario === "yesterday") date.setDate(date.getDate() - 1);
    const stamp = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
    localStorage.setItem(storageKey, JSON.stringify({ seen: [], mutedOn: stamp }));
  }
  if (scenario === "no-storage") {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = function(key) {
      if (key === storageKey) throw new Error("blocked");
      return original.call(this, key);
    };
  }
  if (scenario === "read-only") {
    localStorage.removeItem(storageKey);
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function(key, value) {
      if (key === storageKey) throw new Error("blocked");
      return original.call(this, key, value);
    };
  }
  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const path = new URL(input, location.origin).pathname;
    const gate = scenario === "guest-key" && /^\/api\/rooms\/[^/]+\/messages$/.test(path) ||
      scenario === "owner-key" && path === "/api/me";
    if (gate && !window.releaseAuth) await new Promise((resolve) => { window.releaseAuth = resolve; });
    if (path !== "/whats-new.json") return realFetch(input, init);
    window.newsRequested = true;
    if (scenario === "busy" || scenario === "typing") await new Promise((resolve) => { window.releaseNews = resolve; });
    if (scenario === "absent") return new Response(null, { status: 404 });
    if (scenario === "invalid") return Response.json([{ title: "bad" }]);
    if (scenario === "many") {
      return Response.json(Array.from({ length: 6 }, (_, index) => ({ id: `cap-${index}`, date: `2026-11-1${index}`,
        version: `v9.${index}`, title: `상한 ${index}`, lines: ["첫 줄", "둘째 줄"] })));
    }
    const urgent = scenario.startsWith("urgent");
    if (urgent || ["later", "yesterday", "no-storage", "read-only"].includes(scenario)) {
      return Response.json([{ id: scenario === "urgent-new" ? "new-urgent" : urgent ? "urgent" : "later", date: "2026-11-23",
        title: "<b>새 소식</b>", lines: ["<em>첫 줄</em>", "둘째 줄"],
        ...(urgent ? { urgent: true } : { version: "v2.4.1" }) }]);
    }
    return realFetch(input, init);
  };
}})()` });

async function metrics(width) {
  const result = await page.evaluate(() => {
    const visible = (n) => !!n.getClientRects().length;
    const target = [...document.querySelectorAll(".whats-new-trigger")].find(visible);
    const box = target.getBoundingClientRect();
    const header = target.closest(".pane-topbar").getBoundingClientRect();
    const controls = [...target.closest(".pane-topbar").querySelectorAll("button, a, input")].filter(visible);
    const overlap = controls.filter((node) => node !== target).some((node) => {
      const other = node.getBoundingClientRect();
      return Math.min(box.right, other.right) - Math.max(box.left, other.left) > 1 &&
        Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > 1;
    });
    // The operations header also carries the feedback link: nothing may leave the screen or squeeze out the room name.
    const title = target.closest(".pane-topbar").querySelector(".pane-title");
    const content = document.querySelector(".whats-new-list");
    const sheet = content?.closest(".sheet-panel");
    return { width: innerWidth, headerFits: box.left >= header.left && box.right <= header.right && box.left >= 0 && box.right <= innerWidth,
      touch: box.height >= 44 && box.width >= 44, label: visible(target.querySelector(".whats-new-label")), overlap,
      controlsFit: controls.every((node) => node.getBoundingClientRect().left >= 0 && node.getBoundingClientRect().right <= innerWidth),
      titleShown: Math.ceil(title.getBoundingClientRect().width) >= Math.min(title.scrollWidth, 96),
      sheetTouch: !sheet || [...sheet.querySelectorAll("button, a[href]")].every((node) =>
        node.getBoundingClientRect().height >= 44 && node.getBoundingClientRect().width >= 44),
      sheetFits: !sheet || sheet.scrollWidth <= sheet.clientWidth + 1 && sheet.getBoundingClientRect().right <= innerWidth,
      pageFits: document.documentElement.scrollWidth <= innerWidth };
  });
  assert.deepEqual(result, { width, headerFits: true, touch: true, label: width !== 360, overlap: false, controlsFit: true, titleShown: true,
    sheetTouch: true, sheetFits: true, pageFits: true });
}

try {
  for (const width of [360, 1440]) {
    await page.cdp("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
    for (const theme of ["light", "dark"]) {
      await go("reset", false, theme);
      await wait(list);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), theme);
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), "확인");
      assert.deepEqual(await entries(), feed.map(({ version, date, title, lines }) => ({ label: `${version} · ${date}`, title, lines })));
      assert.deepEqual((await entries()).slice(0, 2).map(entry => entry.title),
        ["참가자와 멘션 보기 개선", "참가자 목록 높이 개선"]);
      await metrics(width);
      await shot(width, theme, "auto");
      await pressButton("오늘 하루 안 보기");
      await closed();
      assert.equal(await activeTrigger(), true);
      assert.equal(await page.evaluate(() => [...document.querySelectorAll(".whats-new-trigger")].find((n) => n.getClientRects().length).dataset.unseen), "true");
      await shot(width, theme, "button");
      await clickNews();
      await wait(list);
      await shot(width, theme, "sheet");
      await page.press(`${list} button.btn-primary`, "Escape");
      await closed();
      assert.equal(await activeTrigger(), true);
      for (const guestMode of [false, true]) {
        await go("", guestMode, theme);
        await ready();
        assert.equal(await page.evaluate(() => !!document.querySelector(".whats-new-list")), false);
        await clickNews();
        await checkFocusTrap();
        for (const skin of ["arsen", "sunlit", "sky", "workspace", "forest", "lilac"]) {
          await page.evaluate((value) => { document.documentElement.dataset.chatSkin = value; }, skin);
          await metrics(width);
        }
        assert.equal(await page.evaluate(() => document.querySelector(".whats-new-list a").getAttribute("href")),
          "/community#releases-title");
        await pressButton("확인");
        await closed();
      }
      await go("", false, theme);
      await ready();
      assert.equal(await page.evaluate(() => document.querySelector(".whats-new-trigger:not([hidden])").dataset.unseen), "false");
    }
    console.log(`PASS ${width}px: both brightness modes and six skins, owner and guest, focus and seen persistence`);
  }
  await page.goto(base);
  await pressButton("공간 열쇠로 열기");
  await pressButton("복구 코드 사용"); // 760
  await wait("#recover-code-input");
  assert.equal(await page.evaluate(() => !!window.newsRequested || !!document.querySelector(".whats-new-trigger")), false);
  await pressButton("첫 화면");
  await pressButton("내 공간 만들기");
  await page.fill("#signup-invite-code", invite);
  await page.click('loc=role:checkbox[name="사람 확인 (로컬 테스트)"]');
  await pressButton("내 공간 만들기");
  await wait("#save-key-heading");
  assert.equal(await page.evaluate(() => !!window.newsRequested || !!document.querySelector(".whats-new-trigger")), false);
  // Use the newly enrolled space for the functional cases to stay within the normal request limits.
  key = new URL(await page.evaluate(() => document.querySelector(".key-box").textContent)).hash.slice(3);
  ({ ownerPath, guestLink } = await createRoom(key));

  // Phones report a coarse pointer, which widens the icon buttons. Wherever the header changes between one and two rows,
  // the room name must be shown in full or at least 96px wide, with every control still on screen.
  await page.cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
  for (const guestMode of [false, true]) {
    await page.cdp("Emulation.setDeviceMetricsOverride", { width: 360, height: 900, deviceScaleFactor: 1, mobile: true });
    await go("", guestMode);
    await ready();
    for (const width of [320, 360, 480, 481, 508, 509, 600, 601, 768]) {
      await page.cdp("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: true });
      await page.waitForFunction((value) => innerWidth === value, width, { timeout: 5000 });
      const header = await page.evaluate(() => {
        const visible = (n) => !!n.getClientRects().length;
        const bar = [...document.querySelectorAll(".whats-new-trigger")].find(visible).closest(".pane-topbar");
        const boxes = [...bar.querySelectorAll("button, a, input")].filter(visible).map((node) => node.getBoundingClientRect());
        const title = bar.querySelector(".pane-title");
        return { coarse: matchMedia("(pointer: coarse)").matches, controls: boxes.length,
          controlsFit: boxes.every((box) => box.left >= 0 && box.right <= innerWidth),
          overlap: boxes.some((box, index) => boxes.slice(index + 1).some((other) =>
            Math.min(box.right, other.right) - Math.max(box.left, other.left) > 1 &&
            Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > 1)),
          titleShown: Math.ceil(title.getBoundingClientRect().width) >= Math.min(title.scrollWidth, 96),
          pageFits: document.documentElement.scrollWidth <= innerWidth };
      });
      assert.deepEqual(header, { coarse: true, controls: 6, controlsFit: true, overlap: false, titleShown: true, pageFits: true },
        `${guestMode ? "guest" : "owner"} header at ${width}px with a coarse pointer`);
    }
  }
  await page.cdp("Emulation.setTouchEmulationEnabled", { enabled: false });
  await page.cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  console.log("PASS coarse pointer headers from 320px to 768px, owner and guest");

  for (const mode of ["absent", "invalid"]) {
    await go(mode);
    await page.waitForFunction(() => window.newsRequested);
    assert.equal(await page.evaluate(() => !!document.querySelector(".whats-new-trigger:not([hidden]), .whats-new-list")), false);
  }
  await go("later");
  await ready();
  assert.equal(await page.evaluate(() => !!document.querySelector(".whats-new-list")), false);
  for (const mode of ["yesterday", "urgent", "no-storage", "read-only"]) {
    await go(mode, mode === "yesterday");
    await ready();
    if (mode === "no-storage" || mode === "read-only") {
      assert.equal(await page.evaluate(() => !!document.querySelector(".whats-new-list")), false);
      await clickNews();
    }
    await wait(list);
    assert.equal(await page.evaluate(() => document.querySelector(".whats-new-entry h3").textContent), "<b>새 소식</b>");
    assert.equal(await page.evaluate(() => !!document.querySelector(".whats-new-entry b, .whats-new-entry em")), false);
  }
  await go("urgent-first", true);
  await wait(list);
  await pressButton("오늘 하루 안 보기");
  await closed();
  await go("urgent-repeat", true);
  await ready();
  assert.equal(await page.evaluate(() => !!document.querySelector(".whats-new-list")), false);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll(".whats-new-trigger")]
    .find((node) => node.getClientRects().length).dataset.unseen), "true");
  await go("urgent-new", true);
  await wait(list);
  await page.keyboard.press("Escape");
  await closed();
  await go("urgent-new", true);
  await ready();
  assert.equal(await page.evaluate(() => !!document.querySelector(".whats-new-list")), false);

  await go("many");
  await wait(list);
  assert.deepEqual((await entries()).map(({ title }) => title), ["상한 5", "상한 4", "상한 3", "상한 2", "상한 1"]);
  await pressButton("확인");
  await closed();

  for (const width of [360, 1440]) {
    await page.cdp("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
    for (const guestMode of [false, true]) {
      const scenario = guestMode ? "guest-key" : "owner-key";
      await go(scenario, guestMode, "", `#k=${guestMode ? "amk" : "ams"}_${"A".repeat(43)}`);
      await page.waitForFunction(() => typeof window.releaseAuth === "function");
      assert.equal(await page.evaluate(() => !!window.newsRequested || !!document.querySelector(".whats-new-trigger, .whats-new-list")), false);
      await page.evaluate(() => window.releaseAuth());
      const keyField = guestMode ? "#guest-key-input" : "#app-unlock-input";
      await wait(keyField);
      assert.equal(await page.evaluate(() => !!window.newsRequested || !!document.querySelector(".whats-new-trigger, .whats-new-list") ||
        localStorage.getItem("arsen-mailbox-whats-new") !== null), false);
      await page.fill(keyField, guestMode ? guestLink.href : key);
      await pressButton(guestMode ? "방 들어가기" : "내 공간 열기");
      await wait(list);
      assert.equal((await entries()).length, feed.length);
      await page.keyboard.press("Escape");
      await closed();
    }
  }
  await page.cdp("Emulation.setDeviceMetricsOverride", { width: 360, height: 900, deviceScaleFactor: 1, mobile: false });

  for (const mode of ["busy", "typing"]) {
    await go(mode);
    await page.waitForFunction(() => typeof window.releaseNews === "function");
    if (mode === "busy") await pressButton("채팅 설정");
    else await page.fill("#composer-textarea", "작성 중인 글");
    if (mode === "busy") await wait(`${sheet} .chat-settings-root`);
    await page.evaluate(() => window.releaseNews());
    await ready();
    assert.equal(await page.evaluate(() => !!document.querySelector(".whats-new-list")), false);
    if (mode === "busy") await wait(`${sheet} .chat-settings-root`);
    else assert.equal(await page.evaluate(() => document.querySelector("#composer-textarea").value), "작성 중인 글");
  }
  console.log("PASS missing/invalid feed, five-item cap, later update suppression, next day/single urgent bypass, rejected and corrected owner/guest keys at both widths, plain text, storage denial, busy sheet, typing, enrollment and recovery");
} finally {
  await page.cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier });
}
