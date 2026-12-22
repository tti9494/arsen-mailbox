#!/usr/bin/env node
/*
 * 아르센 우편함 핵심 흐름 시험 (가짜 서버 전용)
 *
 * 실행 방법:
 *   PUPPETEER_CORE_PATH=/path/to/node_modules/puppeteer-core \
 *   CHROME_PATH=/path/to/chrome-headless-shell \
 *   node public/dev/core-flows.test.mjs
 *
 * 선택 환경변수:
 *   BASE_URL   이미 떠 있는 가짜 서버 주소. 없으면 크기마다 이 파일이
 *              public/dev/server.mjs를 127.0.0.1에 새로 띄우고 끝나면 닫는다.
 *   PORT       새로 띄울 때 쓸 첫 포트(기본: 비어 있을 법한 임의 포트).
 *   VIEWPORT   "360x800" 또는 "1440x900" 하나만 돌릴 때. 기본은 둘 다.
 *   HEADLESS   "0"이면 브라우저 창을 띄운다(기본: headless).
 *
 * 규칙:
 *   - 모든 누르기는 화면 좌표로 진짜 누르고 떼는 방식만 쓴다.
 *     360x800은 터치, 1440x900은 마우스로 누른다.
 *   - evaluate는 좌표·글자·주소·상태를 읽는 데만 쓴다.
 *   - 공간 열쇠와 복구 코드 원문은 출력하지 않는다.
 *   - 콘솔 오류는 실패로 친다. 일부러 틀린 열쇠를 넣는 구간(흐름 18)과
 *     취소한 초대 링크로 입장하는 구간(흐름 23)의 401·403만 예외로 둔다.
 *   - 한 흐름이 실패해도 열린 대화상자·시트를 닫고 방으로 돌아온 뒤
 *     다음 흐름을 새로 연 화면에서 시작한다(F32). 실패 기록은 그대로 남는다.
 *   - 가짜 서버에서만 돌린다. 초대 코드는 INVALID/CLOSED가 아닌 임의 값이면 된다.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEV_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKER_DIR = path.resolve(DEV_DIR, "..", "..");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sanitize = (value) => String(value ?? "")
  .replace(/ams_[A-Za-z0-9_-]+/g, "ams_…")
  .replace(/amr_[A-Za-z0-9_-]+/g, "amr_…")
  .replace(/amk_[A-Za-z0-9_-]+/g, "amk_…")
  .slice(0, 500);

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function loadPuppeteer() {
  const configured = process.env.PUPPETEER_CORE_PATH;
  if (configured) {
    const require = createRequire(import.meta.url);
    const loaded = require(path.resolve(configured));
    return loaded.default ?? loaded;
  }
  try {
    const loaded = await import("puppeteer-core");
    return loaded.default ?? loaded;
  } catch {
    throw new Error("puppeteer-core를 찾지 못했습니다. PUPPETEER_CORE_PATH를 지정하세요.");
  }
}

function findChrome() {
  const configured = process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH;
  if (configured) return path.resolve(configured);
  const candidates = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ];
  const cache = path.join(process.env.HOME || "", ".cache", "puppeteer");
  const walk = (dir, depth) => {
    if (depth < 0 || !fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth - 1);
      else if (["chrome-headless-shell", "chrome", "chromium"].includes(entry.name)) candidates.push(full);
    }
  };
  walk(cache, 5);
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (!found) throw new Error("Chrome을 찾지 못했습니다. CHROME_PATH를 지정하세요.");
  return found;
}

async function waitForServer(base, child) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (child && child.exitCode !== null) throw new Error("가짜 서버가 시작 전에 종료됐습니다.");
    try {
      const response = await fetch(base + "/");
      if (response.ok) return;
    } catch { /* 아직 뜨는 중 */ }
    await sleep(150);
  }
  throw new Error("가짜 서버가 시간 안에 뜨지 않았습니다: " + base);
}

async function startServer(index) {
  if (process.env.BASE_URL) {
    const base = process.env.BASE_URL.replace(/\/$/, "");
    await waitForServer(base, null);
    return { base, child: null };
  }
  const port = process.env.PORT
    ? Number(process.env.PORT) + index
    : 20000 + ((process.pid + index * 101) % 20000);
  const child = spawn(process.execPath, [path.join(DEV_DIR, "server.mjs")], {
    cwd: WORKER_DIR,
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const base = `http://127.0.0.1:${port}`;
  try {
    await waitForServer(base, child);
  } catch (error) {
    child.kill("SIGTERM");
    throw new Error(error.message + (stderr ? " / " + sanitize(stderr) : ""));
  }
  return { base, child };
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  child.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    sleep(3000).then(() => child.kill("SIGKILL")),
  ]);
}

/* ---------- 좌표로 누르기 ---------- */

async function findPoint(page, query) {
  return page.evaluate((q) => {
    const norm = (value) => String(value ?? "").trim().replace(/\s+/g, " ");
    const selector = q.selector || "button, a, input, textarea, select, summary, label, [role='button']";
    const nodes = [...document.querySelectorAll(selector)];
    const matches = [];
    for (const node of nodes) {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      if (!rect.width || !rect.height || style.display === "none" || style.visibility === "hidden") continue;
      const text = norm(node.innerText || node.textContent || node.value || "");
      const aria = norm(node.getAttribute("aria-label") || node.getAttribute("title") || "");
      if (q.text && (q.exact ? text !== q.text : !text.includes(q.text))) continue;
      if (q.aria && (q.exact ? aria !== q.aria : !aria.includes(q.aria))) continue;
      if (q.withinText && !norm(node.closest(q.withinSelector || "body")?.innerText).includes(q.withinText)) continue;
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      const hit = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight
        ? document.elementFromPoint(x, y)
        : null;
      const hitOk = Boolean(hit && (hit === node || node.contains(hit) || hit.contains(node)));
      matches.push({
        x, y,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
        text: text.slice(0, 120),
        aria,
        disabled: Boolean(node.disabled),
        href: node.href || "",
        hitOk,
        viewport: { width: innerWidth, height: innerHeight },
      });
    }
    return matches.find((item) => item.hitOk) || matches[0] || null;
  }, query);
}

async function scrollToward(page, viewport, point) {
  const { width, height } = viewport;
  const x = Math.min(Math.max(point.x, 24), width - 24);
  const y = Math.min(Math.max(point.y, 80), height - 80);
  const delta = point.y - height / 2;
  if (viewport.touch) {
    // 시트 안쪽 스크롤은 휠이 더 안정적이라 먼저 굴리고, 그래도 안 되면 터치로 민다.
    await page.mouse.move(width / 2, height * 0.7).catch(() => {});
    await page.mouse.wheel({ deltaY: Math.max(-700, Math.min(700, delta)) }).catch(() => {});
    await sleep(350);
    const startY = delta > 0 ? height * 0.72 : height * 0.28;
    const endY = delta > 0 ? height * 0.28 : height * 0.72;
    const session = await page.createCDPSession();
    try {
      await session.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: width / 2, y: startY, id: 1 }],
      });
      for (let step = 1; step <= 6; step += 1) {
        await session.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: width / 2, y: startY + ((endY - startY) * step) / 6, id: 1 }],
        });
        await sleep(30);
      }
      await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } finally {
      await session.detach().catch(() => {});
    }
  } else {
    await page.mouse.move(x, y);
    await page.mouse.wheel({ deltaY: Math.max(-700, Math.min(700, delta)) });
  }
  await sleep(650);
}

async function pressPoint(page, viewport, point) {
  assert(point, "누를 자리를 찾지 못했습니다.");
  assert(point.x >= 0 && point.y >= 0 && point.x < viewport.width && point.y < viewport.height,
    `누를 자리가 화면 밖에 있습니다: ${Math.round(point.x)},${Math.round(point.y)}`);
  if (viewport.touch) {
    await page.touchscreen.tap(point.x, point.y);
  } else {
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await sleep(40);
    await page.mouse.up();
  }
  await sleep(250);
}

async function press(page, viewport, query, label) {
  const deadline = Date.now() + 8000;
  let last = null;
  while (Date.now() < deadline) {
    last = await findPoint(page, query);
    if (last && !last.disabled) {
      // 위쪽 줄·아래 링크 줄 단추는 화면 가장자리에 붙어 있어, 중심이 화면 안이고
      // 단추 전체가 보이면(위/아래 여백 2px 허용) 진짜로 누를 수 있는 자리로 본다.
      const inside = last.x >= 2 && last.y >= 2 && last.x < viewport.width - 2 && last.y < viewport.height - 2 &&
        (last.rect.height > viewport.height - 16 || (last.rect.top >= -2 && last.rect.bottom <= viewport.height + 2));
      if (inside && last.hitOk) {
        await sleep(200);
        const stable = await findPoint(page, query);
        if (!stable || Math.abs(stable.y - last.y) > 3 || Math.abs(stable.x - last.x) > 3) continue;
        if (process.env.CORE_DEBUG) console.log("press", label, Math.round(stable.x), Math.round(stable.y), stable.text || stable.aria);
        await pressPoint(page, viewport, stable);
        return stable;
      }
      await scrollToward(page, viewport, last);
      continue;
    }
    await sleep(200);
  }
  throw new Error(`${label} 단추를 누를 수 없습니다${last?.disabled ? " (비활성)" : ""}` +
    (last ? ` [자리 ${Math.round(last.rect.left)},${Math.round(last.rect.top)} ${Math.round(last.rect.width)}x${Math.round(last.rect.height)} hit=${last.hitOk}]` : " [못 찾음]") + ".");
}

// 안정 대기 없이 지금 좌표를 바로 누른다(복사 직후 단추가 밀리는지 볼 때만).
async function tapNow(page, viewport, point) {
  assert(point && point.hitOk, "바로 누를 자리가 가려져 있습니다.");
  if (viewport.touch) {
    await page.touchscreen.tap(point.x, point.y);
  } else {
    await page.mouse.move(point.x, point.y);
    await page.mouse.down();
    await page.mouse.up();
  }
}

const pressText = (page, viewport, text, selector = "button, a, summary, label, [role='button']") =>
  press(page, viewport, { selector, text, exact: true }, `「${text}」`);
const pressSelector = (page, viewport, selector, label = selector) =>
  press(page, viewport, { selector }, label);
const pressAria = (page, viewport, aria, selector = "button, a, [role='button']") =>
  press(page, viewport, { selector, aria, exact: true }, `「${aria}」`);

async function typeInto(page, viewport, query, text, label, replace = false) {
  await press(page, viewport, query, label);
  if (replace) {
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.down(mod);
    await page.keyboard.press("KeyA");
    await page.keyboard.up(mod);
    await page.keyboard.press("Backspace");
  }
  await page.keyboard.type(text);
  await sleep(200);
}

async function waitUntil(page, fn, arg, label, timeout = 10000) {
  try {
    await page.waitForFunction(fn, { timeout, polling: 120 }, arg);
  } catch {
    throw new Error(label + " 상태가 시간 안에 되지 않았습니다.");
  }
}

const waitText = (page, text, label = `「${text}」 표시`) =>
  waitUntil(page, (needle) => document.body.innerText.includes(needle), text, label);
const waitSelector = (page, selector, label = selector) =>
  waitUntil(page, (sel) => {
    const node = document.querySelector(sel);
    if (!node) return false;
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(node).display !== "none";
  }, selector, label);
const waitMessage = (page, text) =>
  waitUntil(page, (needle) => [...document.querySelectorAll(".msg-row")]
    .some((row) => (row.innerText || "").includes(needle)), text, `글 「${text.slice(0, 24)}」`);

async function read(page, fn, arg) {
  return page.evaluate(fn, arg);
}

async function messageButtonPoint(page, messageText, selector) {
  return page.evaluate(({ needle, sel }) => {
    const rows = [...document.querySelectorAll(".msg-row")]
      .filter((row) => (row.innerText || "").includes(needle));
    for (const row of rows) {
      const node = row.querySelector(sel);
      if (!node) continue;
      const rect = node.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;
      const x = rect.x + rect.width / 2;
      const y = rect.y + rect.height / 2;
      const hit = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight
        ? document.elementFromPoint(x, y) : null;
      return {
        x, y,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, top: rect.top, bottom: rect.bottom },
        hitOk: Boolean(hit && (hit === node || node.contains(hit) || hit.contains(node))),
        disabled: Boolean(node.disabled),
      };
    }
    return null;
  }, { needle: messageText, sel: selector });
}

async function pressMessageButton(page, viewport, messageText, selector, label) {
  const deadline = Date.now() + 12000;
  let hoverTries = 0;
  while (Date.now() < deadline) {
    const point = await messageButtonPoint(page, messageText, selector);
    if (point && !point.disabled) {
      const inside = point.x >= 2 && point.y >= 2 && point.x < viewport.width - 2 && point.y < viewport.height - 2 &&
        (point.rect.height > viewport.height - 16 || (point.rect.top >= -2 && point.rect.bottom <= viewport.height + 2));
      if (inside && point.hitOk) {
        if (!viewport.touch) await page.mouse.move(point.x, point.y);
        await pressPoint(page, viewport, point);
        return point;
      }
      if (inside && !viewport.touch && !point.hitOk && hoverTries < 2) {
        // 이어 쓴 글은 이름 줄이 마우스를 올릴 때만 보인다. 진짜 사용자처럼 먼저 올려 본다.
        // 올려도 안 보이면 입력 상자 등에 가려진 것이므로 아래 굴리기로 넘어간다(7차).
        hoverTries += 1;
        await page.mouse.move(point.x, point.y);
        await sleep(350);
        continue;
      }
      if (!viewport.touch) {
        // 대화 칸 가운데에서 굴려야 글 목록이 움직인다(입력칸 위 휠은 안 움직인다).
        const center = await read(page, () => {
          const box = document.getElementById("messages-scroll-box");
          const rect = box?.getBoundingClientRect();
          return rect ? { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } : null;
        });
        if (center) {
          await page.mouse.move(center.x, center.y);
          await page.mouse.wheel({
            deltaY: Math.max(-700, Math.min(700, point.y - viewport.height / 2)),
          });
          await sleep(650);
          continue;
        }
      }
      await scrollToward(page, viewport, point);
      continue;
    }
    await sleep(200);
  }
  throw new Error(label + " 단추를 누를 수 없습니다.");
}

async function openMenu(page, viewport) {
  if (!viewport.touch) return;
  const open = await read(page, () => {
    const panel = document.getElementById("workspace-menu-panel");
    return Boolean(panel && !panel.hidden && panel.getBoundingClientRect().height);
  });
  if (!open) {
    await pressSelector(page, viewport, ".workspace-menu-toggle", "메뉴");
    await waitSelector(page, "#workspace-menu-panel", "메뉴 목록");
  }
}

async function openRoomTools(page, viewport) {
  if (viewport.touch) {
    await openMenu(page, viewport);
    return;
  }
  const open = await read(page, () => {
    const panel = document.getElementById("room-tools");
    return Boolean(panel && !panel.hidden && panel.getBoundingClientRect().height);
  });
  if (!open) {
    await pressSelector(page, viewport, ".room-tools-toggle", "방 도구");
    await waitSelector(page, "#room-tools", "방 도구 목록");
  }
}

async function closeSheet(page, viewport) {
  await pressAria(page, viewport, "창 닫기");
  await waitUntil(page, () => !document.querySelector(".sheet-panel"), null, "시트 닫힘");
}

// PC에서는 공간에 처음 들어가면 "새 소식" 시트가 스스로 열린다(휴대폰은 단추가 메뉴 안이라 안 열린다).
// 진짜 사용자처럼 "확인"을 눌러 닫고 나서 다음 흐름을 진행한다.
async function dismissWhatsNew(page, viewport) {
  if (viewport.touch) return false;
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    const open = await read(page, () =>
      document.getElementById("active-sheet-title")?.textContent.trim() === "새 소식");
    if (open) {
      await pressText(page, viewport, "확인", ".sheet-panel button");
      await waitUntil(page, () => !document.querySelector(".sheet-panel"), null, "새 소식 닫힘");
      return true;
    }
    await sleep(200);
  }
  return false;
}

async function createRoom(page, viewport, name, fromList = false) {
  if (fromList && viewport.touch) {
    await pressSelector(page, viewport, "#rooms-drawer-toggle", "방 목록으로");
    await waitSelector(page, "#rooms-drawer[open] .rooms-pane", "방 목록");
  }
  await pressText(page, viewport, "새 방");
  await waitText(page, "새 방 만들기");
  await typeInto(page, viewport, { selector: "#new-room-name" }, name, "방 이름 입력칸", true);
  await pressText(page, viewport, "방 만들기");
  await waitUntil(page, (roomName) =>
    document.getElementById("owner-room-heading")?.textContent === roomName &&
    Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
  name, `방 「${name}」 열림`);
}

async function sendWithButton(page, viewport, text) {
  await typeInto(page, viewport, { selector: "#composer-textarea" }, text, "메시지 입력칸", true);
  await pressAria(page, viewport, "보내기", ".composer-wrap button");
  await waitMessage(page, text.slice(0, 60));
  await waitUntil(page, () => document.getElementById("composer-textarea")?.value === "",
    null, "보낸 뒤 입력칸 비움");
}

/* ---------- 36개 흐름 ---------- */

async function runViewport(browser, viewport, index) {
  const server = await startServer(index);
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const results = [];
  const dialogs = [];
  const pageErrors = [];
  const consoleErrors = [];
  let dialogAction = "dismiss";
  let expectAuthError = false;
  page.on("dialog", async (dialog) => {
    dialogs.push({ type: dialog.type(), message: sanitize(dialog.message()) });
    if (dialogAction === "accept") await dialog.accept().catch(() => {});
    else await dialog.dismiss().catch(() => {});
  });
  page.on("pageerror", (error) => pageErrors.push(sanitize(error.stack || error.message)));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = sanitize(message.text() + " " + (message.location()?.url || ""));
    // 일부러 틀린 열쇠 구간에서만 401·403을 예외로 둔다. 그 밖은 전부 실패다.
    if (expectAuthError && /\b(401|403)\b/.test(text)) return;
    consoleErrors.push(text);
  });

  const tag = `${viewport.width}x${viewport.height}`;
  const roomName = `핵심 흐름 방 ${viewport.width}`;
  const secondRoomName = `핵심 흐름 둘째 방 ${viewport.width}`;
  const shortText = `핵심검색어 짧은 글 ${viewport.width}`;
  const longText = `긴 글 시작 ${viewport.width} ` + "화면이 길어져도 보내기 단추로 보낼 수 있어야 합니다. ".repeat(18) + "긴 글 끝";
  const enterText = `Enter로 보낸 글 ${viewport.width}`;
  const replyText = `답장으로 보낸 글 ${viewport.width}`;
  const threadText = `스레드로 보낸 글 ${viewport.width}`;

  // F32: 실패한 흐름이 남긴 대화상자·시트·패널을 닫고, 방 화면으로 돌아온다.
  // 다음 흐름이 앞 흐름의 열린 화면 때문에 줄줄이 실패하지 않게 한다.
  const recoverAfterFailure = async () => {
    for (let round = 0; round < 4; round += 1) {
      const stateNow = await read(page, () => ({
        dialog: Boolean(document.querySelector("dialog[open]")),
        sheet: Boolean(document.querySelector(".sheet-panel")),
        thread: Boolean(document.querySelector(".thread-panel:not([hidden])")),
        heading: document.getElementById("owner-room-heading")?.textContent || "",
        composer: Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
      })).catch(() => null);
      if (!stateNow) return;
      if (!stateNow.dialog && !stateNow.sheet && !stateNow.thread &&
          stateNow.heading === roomName && stateNow.composer) return;
      let acted = false;
      for (const query of [
        { selector: "dialog[open] button", aria: "창 닫기", exact: true },
        { selector: ".sheet-panel button", aria: "창 닫기", exact: true },
        { selector: ".thread-panel button", text: "대화로", exact: true },
        { selector: "dialog[open] button", aria: "창 닫기", exact: true },
      ]) {
        const point = await findPoint(page, query).catch(() => null);
        if (point && !point.disabled &&
            point.x >= 0 && point.y >= 0 && point.x < viewport.width && point.y < viewport.height) {
          if (process.env.CORE_DEBUG) {
            console.log("recover press", query.aria || query.text,
              Math.round(point.x), Math.round(point.y), "hit", point.hitOk);
          }
          await pressPoint(page, viewport, point).catch(() => {});
          acted = true;
          break;
        }
      }
      if (process.env.CORE_DEBUG) console.log("recover", JSON.stringify(stateNow), "acted", acted);
      if (!acted) {
        await page.keyboard.press("Escape").catch(() => {});
        await sleep(400);
      }
    }
    const back = await read(page, (name) =>
      document.getElementById("owner-room-heading")?.textContent === name &&
      Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
    roomName).catch(() => false);
    if (!back) {
      // 방 화면이 아니면 새로 연 화면에서 방 카드로 다시 들어간다.
      await page.goto(server.base + "/app", { waitUntil: "domcontentloaded", timeout: 30000 }).catch(() => {});
      await sleep(1200);
      await dismissWhatsNew(page, viewport).catch(() => {});
      const card = await findPoint(page,
        { selector: ".room-card", text: roomName, exact: false }).catch(() => null);
      if (card?.hitOk) {
        await pressPoint(page, viewport, card).catch(() => {});
        await sleep(800);
      }
    }
  };

  const flow = async (number, name, fn) => {
    try {
      const detail = await fn();
      results.push({ number, name, ok: true, detail: detail || "확인" });
      console.log(`[${tag}] ${number}. ${name}: 통과${detail ? " — " + detail : ""}`);
    } catch (error) {
      let snapshot = "";
      try {
        snapshot = await read(page, () => {
          const visible = (node) => Boolean(node?.getBoundingClientRect().height);
          return JSON.stringify({
            heading: document.getElementById("owner-room-heading")?.textContent || "",
            menuHidden: document.getElementById("workspace-menu-panel")?.hidden,
            toolsHidden: document.getElementById("room-tools")?.hidden,
            sheet: document.getElementById("active-sheet-title")?.textContent || "",
            dialogs: [...document.querySelectorAll("dialog[open]")].map((node) => node.className),
            trust: document.querySelector(".trust-strip-toggle")?.textContent.trim() || "",
            composerLength: document.getElementById("composer-textarea")?.value.length ?? -1,
            composerVisible: visible(document.getElementById("composer-textarea")),
          });
        });
      } catch { /* 상태 읽기 실패는 원래 오류를 가리지 않는다 */ }
      const detail = sanitize(error.message) + (snapshot ? " / 상태 " + snapshot : "");
      results.push({ number, name, ok: false, detail });
      console.log(`[${tag}] ${number}. ${name}: 실패 — ${detail}`);
      await recoverAfterFailure().catch(() => {});
    }
  };

  try {
    await page.setViewport({
      width: viewport.width,
      height: viewport.height,
      hasTouch: viewport.touch,
      isMobile: viewport.touch,
      deviceScaleFactor: 1,
    });
    await page.goto(server.base + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
    await waitSelector(page, ".hero-create-btn", "첫 화면 내 공간 만들기");
    try {
      const session = await browser.target().createCDPSession();
      const { browserContextIds } = await session.send("Target.getBrowserContexts");
      for (const browserContextId of browserContextIds) {
        await session.send("Browser.grantPermissions", {
          origin: server.base,
          permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
          browserContextId,
        });
      }
    } catch { /* 복사 확인 문구로 대신 확인한다 */ }

    await flow(1, "공간 만들기", async () => {
      await pressSelector(page, viewport, ".hero-create-btn", "내 공간 만들기");
      await waitSelector(page, "#signup-invite-code", "초대 코드 입력칸");
      await typeInto(page, viewport, { selector: "#signup-invite-code" },
        `TEST-INVITE-${viewport.width}`, "초대 코드 입력칸");
      await press(page, viewport, { selector: "label", text: "사람 확인", exact: false }, "사람 확인");
      await waitUntil(page, () => {
        const submit = document.querySelector("form.flow-card button[type='submit']");
        return Boolean(submit && !submit.disabled);
      }, null, "공간 만들기 단추 활성화");
      await pressSelector(page, viewport, "form.flow-card button[type='submit']", "내 공간 만들기 제출");
      await waitSelector(page, ".save-key-card", "열쇠 저장 화면");
      const status = await read(page, () => document.querySelector(".save-key-status")?.textContent || "");
      assert(status.includes("1 / 3"), "열쇠 저장 1단계가 아닙니다: " + status);
      return "초대 코드와 사람 확인 뒤 열쇠 저장 1단계 열림";
    });

    await flow(2, "열쇠 저장 3단계", async () => {
      await pressText(page, viewport, "다음 단계");
      await waitSelector(page, ".save-key-skip-confirm:not([hidden])", "저장 확인 상자");
      await pressText(page, viewport, "돌아가서 저장하기");
      await waitUntil(page, () => document.querySelector(".save-key-skip-confirm")?.hidden,
        null, "저장 확인 상자 닫힘");
      await pressText(page, viewport, "공간 열쇠 복사");
      await waitText(page, "공간 열쇠를 복사했습니다");
      await press(page, viewport,
        { selector: "label", text: "이 기기 브라우저에 열쇠 기억하기", exact: false },
        "열쇠 기억하기");
      await waitUntil(page, () => [...document.querySelectorAll(".save-key-step input[type='checkbox']")]
        .some((node) => node.checked && node.getBoundingClientRect().height),
      null, "열쇠 기억하기 선택");
      const rememberBox = await read(page, () => {
        const node = [...document.querySelectorAll(".save-key-step .check-row input[type='checkbox']")]
          .find((item) => item.checked);
        const rect = node?.getBoundingClientRect();
        return rect ? { w: Math.round(rect.width), h: Math.round(rect.height) } : null;
      });
      assert(rememberBox && rememberBox.w >= 44 && rememberBox.h >= 44,
        `열쇠 기억하기 누르는 자리가 44px 미만입니다: ${JSON.stringify(rememberBox)}`);
      await pressText(page, viewport, "다음 단계");
      await waitUntil(page, () =>
        document.querySelector(".save-key-status")?.textContent.includes("2 / 3"),
      null, "열쇠 저장 2단계");
      const nextPoint = await findPoint(page, { selector: "button", text: "다음 단계", exact: true });
      assert(nextPoint && nextPoint.y >= 0 && nextPoint.y < viewport.height,
        "2단계 다음 단추가 화면 안에 없습니다.");
      await pressText(page, viewport, "다음 단계");
      await waitSelector(page, ".save-key-skip-confirm:not([hidden])", "복구 코드 저장 확인 상자");
      await pressText(page, viewport, "저장했으니 계속");
      await waitUntil(page, () =>
        document.querySelector(".save-key-status")?.textContent.includes("3 / 3"),
      null, "열쇠 저장 3단계");
      await pressText(page, viewport, "이전 단계");
      await waitUntil(page, () =>
        document.querySelector(".save-key-status")?.textContent.includes("2 / 3"),
      null, "열쇠 저장 2단계 복귀");
      let copyPoint = await findPoint(page, { selector: "button", text: "복구 코드 복사", exact: true });
      for (let i = 0; i < 6 && copyPoint && !copyPoint.hitOk; i += 1) {
        await scrollToward(page, viewport, copyPoint);
        copyPoint = await findPoint(page, { selector: "button", text: "복구 코드 복사", exact: true });
      }
      const nextBefore = await findPoint(page, { selector: "button", text: "다음 단계", exact: true });
      assert(copyPoint?.hitOk && nextBefore?.hitOk, "복구 코드 복사·다음 단계 단추를 바로 누를 수 없습니다.");
      const copyAt = Date.now();
      await tapNow(page, viewport, copyPoint);
      const nextAfter = await findPoint(page, { selector: "button", text: "다음 단계", exact: true });
      assert(nextAfter?.hitOk && Math.abs(nextAfter.y - nextBefore.y) <= 1,
        `복사 직후 다음 단계 단추가 밀렸습니다: y ${Math.round(nextBefore.y)} -> ${nextAfter ? Math.round(nextAfter.y) : "없음"}`);
      await tapNow(page, viewport, nextAfter);
      const copyToNextMs = Date.now() - copyAt;
      assert(copyToNextMs < 1000, `복사 뒤 다음 단계를 바로 누르지 못했습니다: ${copyToNextMs}ms`);
      await waitUntil(page, () =>
        document.querySelector(".save-key-status")?.textContent.includes("3 / 3"),
      null, "열쇠 저장 3단계 재진입");
      await press(page, viewport,
        { selector: "label", text: "공간 열쇠와 복구 코드를 안전한 곳에 저장했어요", exact: false },
        "저장 확인 체크");
      await waitUntil(page, () => {
        const button = [...document.querySelectorAll("button")]
          .find((node) => node.textContent.trim() === "내 공간으로 들어가기");
        return Boolean(button && !button.disabled);
      }, null, "들어가기 단추 활성화");
      await pressText(page, viewport, "내 공간으로 들어가기");
      await waitUntil(page, () => location.pathname.startsWith("/app") &&
        [...document.querySelectorAll("button")].some((node) =>
          node.textContent.trim() === "새 방" && node.getBoundingClientRect().height),
      null, "공간 안쪽 열림");
      const dismissed = await dismissWhatsNew(page, viewport);
      return `복사 없이 넘어갈 때 한 번 더 묻고, 복구 코드 복사 직후(${copyToNextMs}ms) 다음 단계를 눌러 3단계까지 진행해 공간 열림` +
        (dismissed ? " (스스로 열린 새 소식은 확인 눌러 닫음)" : "");
    });

    await flow(3, "방 만들기", async () => {
      await createRoom(page, viewport, roomName);
      return `방 「${roomName}」이 열리고 입력칸 보임`;
    });

    await flow(4, "짧은 글 보내기(버튼)", async () => {
      const before = await read(page, () => {
        const send = document.querySelector(".composer-wrap button[aria-label='보내기']");
        const utility = document.querySelector(".room-utility");
        const sendRect = send?.getBoundingClientRect();
        const utilityRect = utility?.getBoundingClientRect();
        return {
          sendY: sendRect?.y,
          utilityY: utilityRect?.y,
          utilityDisplay: utility ? getComputedStyle(utility).display : "",
        };
      });
      await typeInto(page, viewport, { selector: "#composer-textarea" }, shortText, "메시지 입력칸", true);
      const focused = await read(page, () => {
        const send = document.querySelector(".composer-wrap button[aria-label='보내기']");
        const utility = document.querySelector(".room-utility");
        const sendRect = send?.getBoundingClientRect();
        const utilityRect = utility?.getBoundingClientRect();
        return {
          sendY: sendRect?.y,
          utilityY: utilityRect?.y,
          utilityDisplay: utility ? getComputedStyle(utility).display : "",
          disabled: Boolean(send?.disabled),
          opacity: send ? getComputedStyle(send).opacity : "",
          background: send ? getComputedStyle(send).backgroundColor : "",
        };
      });
      assert(Math.abs(focused.sendY - before.sendY) <= 1,
        `입력 초점 뒤 보내기 단추가 움직였습니다: ${before.sendY} -> ${focused.sendY}`);
      assert(focused.utilityDisplay !== "none" && Math.abs(focused.utilityY - before.utilityY) <= 1,
        "입력 초점 뒤 아래 링크 줄이 숨거나 움직였습니다.");
      assert(!focused.disabled && focused.opacity === "1",
        "글을 쓴 뒤 보내기 단추가 또렷하게 활성화되지 않았습니다.");
      {
        const metrics = await read(page, () => {
          const box = document.getElementById("messages-scroll-box");
          const input = document.getElementById("composer-textarea");
          const row = document.querySelector(".composer-row");
          const wrap = document.querySelector(".composer-wrap");
          return {
            pct: box ? box.getBoundingClientRect().height / innerHeight : 0,
            inputBorder: input ? getComputedStyle(input).borderTopWidth : "",
            rowOutline: row ? getComputedStyle(row).outlineStyle : "",
            wrapBorder: wrap ? getComputedStyle(wrap).borderTopWidth : "",
            wrapShadow: wrap ? getComputedStyle(wrap).boxShadow : "",
          };
        });
        assert(metrics.inputBorder === "0px" && metrics.rowOutline === "none",
          `입력칸 테두리가 겹쳐 보입니다: 입력칸 ${metrics.inputBorder}, 줄 outline ${metrics.rowOutline}`);
        // 포커스 표시는 색 변화만이 아니라 하나의 테두리 2px(1px 테두리 + 안쪽 1px)여야 한다.
        assert(metrics.wrapBorder === "1px" && metrics.wrapShadow.includes("inset") &&
          metrics.wrapShadow.includes("0px 0px 0px 1px"),
          `입력칸 포커스 테두리가 2px 한 겹이 아닙니다: 테두리 ${metrics.wrapBorder}, 그림자 ${metrics.wrapShadow}`);
      }
      await pressAria(page, viewport, "보내기", ".composer-wrap button");
      await waitMessage(page, shortText);
      await waitUntil(page, () => document.getElementById("composer-textarea")?.value === "",
        null, "짧은 글 보낸 뒤 입력칸 비움");
      return `보내기 y ${Math.round(before.sendY)}→${Math.round(focused.sendY)}, 링크 줄 유지, 글 표시`;
    });

    await flow(5, "긴 글 보내기(버튼)", async () => {
      await sendWithButton(page, viewport, longText);
      const shown = await read(page, (needle) => [...document.querySelectorAll(".msg-row")]
        .some((row) => (row.innerText || "").includes(needle)), `긴 글 시작 ${viewport.width}`);
      assert(shown, "긴 글이 대화에 보이지 않습니다.");
      return `${longText.length}자 글을 버튼으로 보내고 대화에 표시`;
    });

    await flow(6, "Enter로 보내기", async () => {
      if (viewport.touch) {
        // 휴대폰 기본값은 Enter 줄바꿈이라, 채팅 설정에서 Ctrl+Enter 보내기로 바꾼 뒤 확인한다.
        await openRoomTools(page, viewport);
        await pressAria(page, viewport, "채팅 설정", "#room-tools button");
        await waitSelector(page, ".sheet-panel", "채팅 설정 화면");
        await pressSelector(page, viewport, "[data-sendkey-option='ctrl_enter']", "Ctrl+Enter 보내기");
        await waitUntil(page, () =>
          document.querySelector("[data-sendkey-option='ctrl_enter']")?.getAttribute("aria-pressed") === "true",
        null, "Ctrl+Enter 전송 설정");
        await closeSheet(page, viewport);
      }
      await typeInto(page, viewport, { selector: "#composer-textarea" }, enterText, "메시지 입력칸", true);
      if (viewport.touch) {
        await page.keyboard.down("Control");
        await page.keyboard.press("Enter");
        await page.keyboard.up("Control");
      } else {
        await page.keyboard.press("Enter");
      }
      await waitMessage(page, enterText);
      await waitUntil(page, () => document.getElementById("composer-textarea")?.value === "",
        null, "Enter로 보낸 뒤 입력칸 비움");
      return viewport.touch
        ? "채팅 설정에서 Ctrl+Enter 보내기로 바꿔 전송 (휴대폰 기본 Enter는 줄바꿈)"
        : "Enter 뒤 글 표시와 입력칸 비움";
    });

    await flow(7, "답장", async () => {
      const ownText = `답장 원글 ${viewport.width}`;
      await sendWithButton(page, viewport, ownText);
      if (viewport.width <= 560) {
        // 360에서는 답장 화살표가 글마다 떠 있지 않고, 글을 누르면 나온다.
        const arrowBefore = await read(page, (needle) => {
          const row = [...document.querySelectorAll(".msg-row")]
            .find((node) => (node.innerText || "").includes(needle));
          const btn = row?.querySelector(".msg-bubble-row > .msg-reply-btn");
          return btn ? getComputedStyle(btn).display : "없음";
        }, ownText);
        assert(arrowBefore === "none",
          "360에서 답장 화살표가 글마다 그대로 보입니다: " + arrowBefore);
        await pressMessageButton(page, viewport, ownText, ".msg-bubble", "글 눌러 답장 단추 열기");
        await waitUntil(page, (needle) => {
          const row = [...document.querySelectorAll(".msg-row")]
            .find((node) => (node.innerText || "").includes(needle));
          const btn = row?.querySelector(".msg-bubble-row > .msg-reply-btn");
          return Boolean(btn && btn.getBoundingClientRect().width);
        }, ownText, "글을 누른 뒤 답장 화살표 표시");
      }
      await pressMessageButton(page, viewport, ownText,
        ".msg-bubble-row > .msg-reply-btn", "답장");
      await waitSelector(page, "#composer-reply-bar:not([hidden])", "답장 중 표시");
      const bar = await read(page, () => document.getElementById("composer-reply-bar")?.innerText || "");
      assert(bar.includes("답장 중"), "답장 대상 표시가 없습니다.");
      await sendWithButton(page, viewport, replyText);
      const hasReference = await read(page, (needle) => [...document.querySelectorAll(".msg-row")]
        .some((row) => (row.innerText || "").includes(needle) &&
          Boolean(row.querySelector(".msg-reply-ref"))), replyText);
      assert(hasReference, "답장 글에 원글 표시가 없습니다.");
      return "답장 대상 표시 뒤 원글 표시가 붙은 글 전송";
    });

    await flow(8, "스레드 열고 답하기", async () => {
      const ownText = `스레드 원글 ${viewport.width}`;
      await sendWithButton(page, viewport, ownText);
      await pressMessageButton(page, viewport, ownText, ".chat-message-menu", "글 메뉴");
      await waitSelector(page, ".chat-action-dialog[open]", "글 메뉴 대화상자");
      await pressText(page, viewport, "스레드", ".chat-action-dialog button");
      await waitSelector(page, ".thread-panel:not([hidden])", "스레드 패널");
      await waitSelector(page, "#composer-reply-bar:not([hidden])", "스레드 답장 표시");
      const replyBtnHidden = await read(page, () => {
        const btn = document.querySelector(".thread-panel .thread-reply-btn");
        return Boolean(btn && btn.hidden);
      });
      assert(replyBtnHidden, "스레드에 답장하는 중에도 「이 스레드에 답장」 단추가 보입니다.");
      await pressText(page, viewport, "취소", "#composer-reply-bar button");
      await waitUntil(page, () => {
        const btn = document.querySelector(".thread-panel .thread-reply-btn");
        return Boolean(btn && !btn.hidden && btn.getBoundingClientRect().height);
      }, null, "취소 뒤 스레드 답장 단추 복귀");
      await pressText(page, viewport, "이 스레드에 답장", ".thread-panel button");
      await waitSelector(page, "#composer-reply-bar:not([hidden])", "스레드 답장 표시");
      await sendWithButton(page, viewport, threadText);
      await waitUntil(page, (needle) =>
        (document.querySelector(".thread-panel")?.innerText || "").includes(needle),
      threadText, "스레드 패널에 답글 표시");
      await pressText(page, viewport, "대화로", ".thread-panel button");
      await waitUntil(page, () => document.querySelector(".thread-panel")?.hidden,
        null, "스레드 패널 닫힘");
      return "스레드 패널에서 답글 전송 뒤 패널 닫힘";
    });

    await flow(9, "글 삭제 확인창 취소와 삭제 실행", async () => {
      const ownText = `삭제 취소 시험 글 ${viewport.width}`;
      await sendWithButton(page, viewport, ownText);
      const beforeCount = dialogs.length;
      await pressMessageButton(page, viewport, ownText, ".chat-message-menu", "글 메뉴");
      await waitSelector(page, ".chat-action-dialog[open]", "글 메뉴 대화상자");
      await pressText(page, viewport, "글 삭제", ".chat-action-dialog button");
      await waitUntil(page, (count) => count > 0, dialogs.length - beforeCount, "삭제 확인창", 5000)
        .catch(async () => {
          await sleep(500);
          assert(dialogs.length > beforeCount, "삭제 확인창이 열리지 않았습니다.");
        });
      const dialog = dialogs[dialogs.length - 1];
      assert(dialog.type === "confirm" && dialog.message.includes("삭제할까요"),
        "삭제 확인창 내용이 다릅니다.");
      await sleep(500);
      const stillThere = await read(page, (needle) => [...document.querySelectorAll(".msg-row")]
        .some((row) => (row.innerText || "").includes(needle)), ownText);
      assert(stillThere, "취소했는데 글이 사라졌습니다.");
      const deleteText = `삭제 실행 시험 글 ${viewport.width}`;
      await sendWithButton(page, viewport, deleteText);
      dialogAction = "accept";
      try {
        await pressMessageButton(page, viewport, deleteText, ".chat-message-menu", "삭제할 글 메뉴");
        await waitSelector(page, ".chat-action-dialog[open]", "글 메뉴 대화상자");
        const menuHeights = await read(page, () => [...document.querySelectorAll(".chat-action-dialog button")]
          .filter((node) => node.getBoundingClientRect().height)
          .map((node) => Math.round(node.getBoundingClientRect().height)));
        assert(menuHeights.length && menuHeights.every((h) => h >= 44),
          `글 메뉴 항목 높이가 44px 미만입니다: ${menuHeights.join(",")}`);
        await pressText(page, viewport, "글 삭제", ".chat-action-dialog button");
        await waitUntil(page, (needle) => ![...document.querySelectorAll(".msg-row")]
          .some((row) => (row.innerText || "").includes(needle)), deleteText, "삭제한 글 사라짐");
      } finally {
        dialogAction = "dismiss";
      }
      const otherRemains = await read(page, (needle) => [...document.querySelectorAll(".msg-row")]
        .some((row) => (row.innerText || "").includes(needle)), ownText);
      assert(otherRemains, "삭제 실행 뒤 다른 글까지 사라졌습니다.");
      return "확인창 취소 때는 글이 남고, 삭제 실행 뒤에는 그 글만 사라짐(글 메뉴 항목 44px 이상)";
    });

    await flow(10, "검색", async () => {
      const ownText = `검색시험어${viewport.width} 검색 대상 글`;
      await sendWithButton(page, viewport, ownText);
      await openRoomTools(page, viewport);
      await pressSelector(page, viewport, ".chat-search-trigger", "대화 검색");
      await waitSelector(page, ".chat-room-search[open]", "대화 검색 대화상자");
      await typeInto(page, viewport, { selector: "#chat-search-words" }, `검색시험어${viewport.width}`, "검색어 입력칸");
      await waitUntil(page, () =>
        (document.querySelector(".chat-room-search")?.innerText || "").includes("검색 결과 1건"),
      null, "검색 결과 1건");
      await press(page, viewport,
        { selector: ".chat-search-result", text: `검색시험어${viewport.width}`, exact: false }, "검색 결과");
      await waitUntil(page, () => !document.querySelector(".chat-room-search[open]"),
        null, "검색 대화상자 닫힘");
      const layersClosed = await read(page, () => {
        const menu = document.getElementById("workspace-menu-panel");
        const tools = document.getElementById("room-tools");
        return (!menu || menu.hidden) && (!tools || tools.hidden || Boolean(tools.closest("#workspace-menu-panel")));
      });
      assert(layersClosed, "검색 뒤 방 도구나 메뉴가 겹쳐 남았습니다.");
      return "검색 결과 1건을 눌러 대화로 돌아오고 겹친 목록 없음";
    });

    await flow(11, "안내 접기·펼치기와 새로고침 뒤 유지", async () => {
      await pressText(page, viewport, "안내 접기", ".trust-strip-toggle");
      await waitUntil(page, () =>
        document.querySelector(".trust-strip-toggle")?.textContent.trim() === "안내 펼치기" &&
        document.querySelector(".trust-strip")?.classList.contains("is-collapsed"),
      null, "안내 접힘");
      await pressText(page, viewport, "안내 펼치기", ".trust-strip-toggle");
      await waitUntil(page, () =>
        document.querySelector(".trust-strip-toggle")?.textContent.trim() === "안내 접기" &&
        !document.querySelector(".trust-strip")?.classList.contains("is-collapsed"),
      null, "안내 펼쳐짐");
      await pressText(page, viewport, "안내 접기", ".trust-strip-toggle");
      await waitUntil(page, () =>
        document.querySelector(".trust-strip-toggle")?.textContent.trim() === "안내 펼치기",
      null, "안내 다시 접힘");
      await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
      await sleep(1200);
      const roomOpen = await read(page, (name) =>
        document.getElementById("owner-room-heading")?.textContent === name &&
        Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height), roomName);
      if (!roomOpen) {
        if (viewport.touch) {
          await pressSelector(page, viewport, "#rooms-drawer-toggle", "방 목록으로");
          await sleep(500);
        }
        await press(page, viewport, { selector: ".room-card", text: roomName, exact: false }, "방 카드");
        await waitUntil(page, (name) =>
          document.getElementById("owner-room-heading")?.textContent === name,
        roomName, "새로고침 뒤 방 다시 열림");
      }
      await waitUntil(page, () =>
        document.querySelector(".trust-strip-toggle")?.textContent.trim() === "안내 펼치기" &&
        document.querySelector(".trust-strip")?.classList.contains("is-collapsed") &&
        localStorage.getItem("arsen-mailbox-trust-notice") === "seen",
      null, "새로고침 뒤 안내 접힘 유지");
      return "접기·펼치기·다시 접기 뒤 새로고침해도 접힌 상태 유지";
    });

    await flow(12, "방 바꾸기", async () => {
      await createRoom(page, viewport, secondRoomName, true);
      if (viewport.touch) {
        await pressSelector(page, viewport, "#rooms-drawer-toggle", "방 목록으로");
        await waitSelector(page, "#rooms-drawer[open] .rooms-pane", "방 목록");
      }
      await press(page, viewport, { selector: ".room-card", text: roomName, exact: false }, "첫 방 카드");
      await waitUntil(page, (name) =>
        document.getElementById("owner-room-heading")?.textContent === name &&
        Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
      roomName, "첫 방으로 전환");
      if (viewport.touch) {
        const pct = await read(page, () => {
          const box = document.getElementById("messages-scroll-box");
          return box ? box.getBoundingClientRect().height / innerHeight : 0;
        });
        assert(pct >= 0.68,
          `360x800 대화 칸이 68% 아래입니다: ${(pct * 100).toFixed(1)}%`);
      }
      return `둘째 방을 열었다가 「${roomName}」으로 돌아와 기존 글 표시`;
    });

    await flow(13, "공간 보기 열고 닫기", async () => {
      await openMenu(page, viewport);
      await pressText(page, viewport, "공간 보기", ".room-space-main-action");
      await waitUntil(page, () => {
        const button = document.querySelector(".room-space-main-action");
        const entry = document.querySelector(".room-space-entry");
        return button?.textContent.trim() === "공간 닫기" &&
          button.getAttribute("aria-expanded") === "true" &&
          Boolean(entry?.getBoundingClientRect().height);
      }, null, "공간 보기 열림", 20000);
      // 닫기는 닫기 단추로만 통과시킨다(Escape 폴백 없음).
      await openMenu(page, viewport);
      await pressText(page, viewport, "공간 닫기", ".room-space-main-action");
      await waitUntil(page, () => {
        const button = document.querySelector(".room-space-main-action");
        return button?.textContent.trim() === "공간 보기" &&
          button.getAttribute("aria-expanded") === "false" &&
          Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height);
      }, null, "공간 보기 닫힘");
      return "공간이 열리고 닫힌 뒤 대화 입력칸 복귀";
    });

    await flow(14, "설정 열고 테마 바꾸기", async () => {
      await openMenu(page, viewport);
      if (viewport.touch) {
        const menuAlign = await read(page, () => {
          const panel = document.getElementById("workspace-menu-panel");
          if (!panel) return null;
          const items = [...panel.querySelectorAll("button, a")]
            .filter((node) => node.getBoundingClientRect().width && node.getBoundingClientRect().height);
          const rows = [];
          for (const node of items) {
            const label = (node.innerText || "").trim().replace(/\s+/g, " ");
            if (!label || label === "공간 보기") continue;
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            let textNode;
            while ((textNode = walker.nextNode())) {
              const at = textNode.textContent.search(/\S/);
              if (at < 0) continue;
              const range = document.createRange();
              range.setStart(textNode, at);
              range.setEnd(textNode, at + 1);
              const rect = range.getClientRects()[0];
              if (rect) rows.push({ label, left: Math.round(rect.left),
                bg: getComputedStyle(node).backgroundColor });
              break;
            }
          }
          return rows;
        });
        assert(menuAlign && menuAlign.length >= 5, "메뉴 항목 글자 위치를 재지 못했습니다.");
        const lefts = menuAlign.map((row) => row.left);
        assert(Math.max(...lefts) - Math.min(...lefts) <= 2,
          "메뉴 글자 시작 위치가 제각각입니다: " +
            menuAlign.map((row) => `${row.label} ${row.left}`).join(", "));
        const inviteRow = menuAlign.find((row) => row.label === "초대");
        assert(inviteRow && /rgba\(0, 0, 0, 0\)|transparent/.test(inviteRow.bg),
          "초대 항목에만 배경이 깔려 있습니다: " + (inviteRow?.bg || "없음"));
      }
      await pressText(page, viewport, "설정", "button");
      await waitSelector(page, "#settings-heading", "설정 화면");
      await pressSelector(page, viewport, "[data-theme-opt='dark']", "어둡게 테마");
      await waitUntil(page, () =>
        document.documentElement.getAttribute("data-theme") === "dark" &&
        document.querySelector("[data-theme-opt='dark']")?.getAttribute("aria-pressed") === "true" &&
        localStorage.getItem("arsen.mailbox.v2.theme") === "dark",
      null, "어둡게 테마 적용");
      await pressText(page, viewport, "돌아가기", "button");
      await waitUntil(page, (name) =>
        document.getElementById("owner-room-heading")?.textContent === name,
      roomName, "설정에서 방으로 복귀");
      return "설정에서 어둡게 테마 적용 뒤 방으로 복귀";
    });

    await flow(15, "초대 링크 만들기", async () => {
      await openRoomTools(page, viewport);
      await pressText(page, viewport, "초대", "#room-tools button");
      await waitUntil(page, () =>
        document.getElementById("active-sheet-title")?.textContent.trim() === "방에 초대" &&
        (document.querySelector(".sheet-panel")?.innerText || "").includes("여러 사람에게 보낼 링크"),
      null, "초대 화면 열림");
      const layersClosed = await read(page, () => {
        const menu = document.getElementById("workspace-menu-panel");
        const tools = document.getElementById("room-tools");
        return (!menu || menu.hidden) &&
          (!tools || tools.hidden || Boolean(tools.closest("#workspace-menu-panel")));
      });
      assert(layersClosed, "초대 화면 뒤에 방 도구나 메뉴가 겹쳐 남았습니다.");
      await pressText(page, viewport, "여러 사람에게 보낼 링크", ".sheet-panel button");
      await waitUntil(page, () => {
        const text = document.querySelector(".sheet-panel")?.innerText || "";
        return text.includes("남은 자리") && !text.includes("불러오는 중") &&
          !text.includes("불러오지 못했습니다");
      }, null, "초대 현황 표시");
      await press(page, viewport,
        { selector: ".sheet-panel button", text: "공유 링크 발급", exact: false }, "공유 링크 발급");
      await waitUntil(page, () => {
        const text = document.querySelector(".sheet-panel")?.innerText || "";
        return text.includes("사용 중") && text.includes("공유 링크 복사");
      }, null, "초대 링크 발급과 복사 단추 표시");
      const copyPoint = await findPoint(page,
        { selector: ".sheet-panel button", text: "공유 링크 복사", exact: true });
      assert(copyPoint?.hitOk, "공유 링크 복사 단추를 누를 수 있는 자리에 없습니다.");
      await closeSheet(page, viewport);
      return "초대 현황을 불러와 공유 링크를 발급하고 복사 단추가 보임";
    });

    await flow(16, "아래 링크 5개 주소 확인", async () => {
      const items = await read(page, () => [...document.querySelectorAll(".room-utility a, .room-utility button")]
        .map((node) => ({
          label: node.textContent.trim(),
          href: node.href || "",
          visible: Boolean(node.getBoundingClientRect().width && node.getBoundingClientRect().height),
        })));
      const expected = new Map([
        ["카톡 공지방", "https://open.kakao.com/o/gm9tRoJh?from=mailbox"],
        ["카톡 대화방", "https://open.kakao.com/o/p5VXOZFi?from=mailbox"],
        ["Threads", "https://www.threads.com/@arsene.94?from=mailbox"],
      ]);
      assert(items.length === 5 && items.every((item) => item.visible),
        "아래 링크 줄 항목이 5개 모두 보이지 않습니다.");
      for (const [label, href] of expected) {
        const item = items.find((candidate) => candidate.label === label);
        assert(item?.href === href, `${label} 주소가 다릅니다: ${item?.href || "없음"}`);
      }
      for (const [label, type] of [["버그 신고", "bug"], ["의견 보내기", "suggestion"]]) {
        await pressText(page, viewport, label, ".room-utility button");
        await waitUntil(page, ({ title, value }) =>
          document.getElementById("active-sheet-title")?.textContent.trim() === title &&
          document.getElementById("feedback-type")?.value === value,
        { title: label, value: type }, `${label} 화면 열림`);
        if (label === "버그 신고") {
          const privacy = await read(page, () => {
            const link = document.querySelector('.sheet-panel a[href="/help.html#privacy"]');
            const rect = link?.getBoundingClientRect();
            return rect ? { w: Math.round(rect.width), h: Math.round(rect.height) } : null;
          });
          assert(privacy && privacy.h >= 44,
            `개인정보 링크 누르는 자리가 44px 미만입니다: ${JSON.stringify(privacy)}`);
        }
        await closeSheet(page, viewport);
      }
      return "카톡 공지방·카톡 대화방·Threads 주소와 버그·의견 화면 종류 확인";
    });

    await flow(17, "긴 비서 이름 잘리지 않음", async () => {
      const longName = "클로드 - 코드 검토와 긴 이름 담당";
      await openRoomTools(page, viewport);
      await pressText(page, viewport, "초대", "#room-tools button");
      await waitUntil(page, () =>
        document.getElementById("active-sheet-title")?.textContent.trim() === "방에 초대",
      null, "초대 화면 열림");
      await pressText(page, viewport, "비서 추가", ".sheet-panel button");
      await waitSelector(page, ".sheet-panel .kind-card", "비서 종류 선택");
      await pressSelector(page, viewport, ".sheet-panel .kind-card", "비서 종류");
      await waitSelector(page, "#add-member-name", "비서 이름 입력칸");
      await typeInto(page, viewport, { selector: "#add-member-name" }, longName, "비서 이름 입력칸", true);
      await press(page, viewport, { selector: ".sheet-panel button[type='submit']" }, "비서 추가 제출");
      await waitText(page, "연결 문구 복사");
      await pressText(page, viewport, "연결 확인", ".sheet-panel button");
      await pressText(page, viewport, "완료", ".sheet-panel button");
      await waitUntil(page, () => !document.querySelector(".sheet-panel"), null, "비서 추가 시트 닫힘");
      if (viewport.touch) {
        await openRoomTools(page, viewport);
        await pressText(page, viewport, "참가자", "#room-tools button");
        await waitUntil(page, (name) =>
          (document.querySelector(".sheet-panel")?.innerText || "").includes(name),
        longName, "참가자 목록에 긴 이름 표시");
      } else {
        await waitUntil(page, (name) => document.body.innerText.includes(name),
          longName, "옆 목록에 긴 이름 표시");
      }
      const nameState = await read(page, (name) => {
        const nodes = [...document.querySelectorAll("body *")]
          .filter((node) => node.children.length === 0 && node.textContent.trim() === name &&
            node.getBoundingClientRect().width && node.getBoundingClientRect().height);
        return nodes.map((node) => ({
          clientW: node.clientWidth, scrollW: node.scrollWidth,
          h: Math.round(node.getBoundingClientRect().height),
          wordBreak: getComputedStyle(node).wordBreak,
        }));
      }, longName);
      assert(nameState.length, "긴 비서 이름 칸을 찾지 못했습니다.");
      assert(nameState.every((item) => item.scrollW <= item.clientW + 1),
        "긴 비서 이름이 잘립니다: " + JSON.stringify(nameState));
      assert(nameState.some((item) => item.wordBreak === "keep-all"),
        "긴 비서 이름이 낱말 가운데에서 끊길 수 있습니다: " + JSON.stringify(nameState));
      if (viewport.touch) await closeSheet(page, viewport);
      return `긴 이름 「${longName}」이 참가자 목록에서 잘리지 않고 보임`;
    });

    await flow(18, "틀린 열쇠는 막힘(401·403만 예외)", async () => {
      const context2 = await browser.createBrowserContext();
      try {
        const page2 = await context2.newPage();
        page2.on("console", (message) => {
          if (message.type() !== "error") return;
          const text = sanitize(message.text() + " " + (message.location()?.url || ""));
          if (expectAuthError && /\b(401|403)\b/.test(text)) return;
          consoleErrors.push(text);
        });
        page2.on("pageerror", (error) => pageErrors.push(sanitize(error.stack || error.message)));
        page2.on("dialog", async (dialog) => { await dialog.dismiss().catch(() => {}); });
        await page2.setViewport({
          width: viewport.width, height: viewport.height,
          hasTouch: viewport.touch, isMobile: viewport.touch, deviceScaleFactor: 1,
        });
        await page2.goto(server.base + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
        await waitSelector(page2, ".hero-create-btn", "첫 화면");
        await pressText(page2, viewport, "공간 열쇠로 열기");
        await waitSelector(page2, "#app-unlock-input", "열쇠 입력칸");
        expectAuthError = true;
        try {
          await typeInto(page2, viewport, { selector: "#app-unlock-input" },
            "ams_" + "A".repeat(32), "틀린 열쇠 입력칸", true);
          await press(page2, viewport,
            { selector: "form.flow-card button[type='submit'], button", text: "내 공간 열기", exact: false },
            "내 공간 열기");
          await sleep(1500);
        } finally {
          expectAuthError = false;
        }
        const stillLocked = await read(page2, () =>
          !document.getElementById("owner-room-heading") &&
          Boolean(document.querySelector(".hero-create-btn, #app-unlock-input, form.flow-card")));
        assert(stillLocked, "틀린 열쇠로 공간이 열렸습니다.");
        return "형식만 맞는 틀린 열쇠로는 공간이 열리지 않음";
      } finally {
        await context2.close().catch(() => {});
      }
    });


    /* ---------- 개편 5차 흐름 19~26 ---------- */

    const grantClipboard = async () => {
      // overridePermissions는 이 환경에서 클립보드를 막아 쓰지 않는다. CDP로만 준다.
      try {
        const session = await browser.target().createCDPSession();
        const { browserContextIds } = await session.send("Target.getBrowserContexts");
        for (const browserContextId of browserContextIds) {
          await session.send("Browser.grantPermissions", {
            origin: server.base,
            permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
            browserContextId,
          }).then(() => {
            if (process.env.CORE_DEBUG) console.log("grantClipboard ok", browserContextId.slice(0, 8));
          }).catch((error) => {
            if (process.env.CORE_DEBUG) console.log("grantClipboard 실패", browserContextId.slice(0, 8), sanitize(error.message));
          });
        }
        // 세션을 분리하면 부여한 클립보드 권한이 되돌아가는 환경이 있어 분리하지 않는다.
      } catch { /* 복사 문구로 대신 확인한다 */ }
    };

    const openSharedInvite = async () => {
      await openRoomTools(page, viewport);
      await pressText(page, viewport, "초대", "#room-tools button");
      await waitUntil(page, () =>
        document.getElementById("active-sheet-title")?.textContent.trim() === "방에 초대",
      null, "초대 화면 열림");
      await pressText(page, viewport, "여러 사람에게 보낼 링크", ".sheet-panel button");
      await waitUntil(page, () => {
        const text = document.querySelector(".sheet-panel")?.innerText || "";
        return text.includes("남은 자리") && !text.includes("불러오는 중") &&
          !text.includes("불러오지 못했습니다");
      }, null, "초대 현황 표시");
    };

    const issueAndCopyInvite = async () => {
      await grantClipboard();
      await press(page, viewport,
        { selector: ".sheet-panel button", text: "발급", exact: false }, "공유 링크 발급");
      await waitUntil(page, () => {
        const text = document.querySelector(".sheet-panel")?.innerText || "";
        return text.includes("사용 중") && text.includes("공유 링크 복사");
      }, null, "초대 링크 발급");
      await pressText(page, viewport, "공유 링크 복사", ".sheet-panel button");
      await sleep(800);
      const copyState = await read(page, async () => ({
        sheet: (document.querySelector(".sheet-panel")?.innerText || "").slice(-300),
        clip: await navigator.clipboard.readText().then((v) => v.slice(0, 40)).catch((e) => "ERR " + e.message),
        focused: document.hasFocus(), origin: location.origin,
        permRead: await navigator.permissions.query({ name: "clipboard-read" })
          .then((r) => r.state).catch((e) => "ERR " + e.message),
        permWrite: await navigator.permissions.query({ name: "clipboard-write" })
          .then((r) => r.state).catch((e) => "ERR " + e.message),
      }));
      assert(copyState.sheet.includes("링크를 복사했습니다"),
        "초대 링크 복사가 되지 않았습니다: " + JSON.stringify(copyState));
      const link = await read(page, () => navigator.clipboard.readText());
      assert(/^https?:\/\//.test(link) && link.includes("#i=ami_room_"),
        "복사한 초대 링크 모양이 다릅니다.");
      return link;
    };

    const newGuestPage = async () => {
      const context2 = await browser.createBrowserContext();
      const page2 = await context2.newPage();
      page2.on("console", (message) => {
        if (message.type() !== "error") return;
        const text = sanitize(message.text() + " " + (message.location()?.url || ""));
        if (expectAuthError && /\b(401|403)\b/.test(text)) return;
        consoleErrors.push(text);
      });
      page2.on("pageerror", (error) => pageErrors.push(sanitize(error.message)));
      page2.on("dialog", async (dialog) => { await dialog.dismiss().catch(() => {}); });
      await page2.setViewport({
        width: viewport.width, height: viewport.height,
        hasTouch: viewport.touch, isMobile: viewport.touch, deviceScaleFactor: 1,
      });
      await grantClipboard();
      return { context2, page2 };
    };

    const joinWithInviteLink = async (page2, link, name) => {
      await page2.goto(link, { waitUntil: "domcontentloaded", timeout: 30000 });
      await waitSelector(page2, "#invite-join-name", "초대 입장 이름 입력칸");
      await typeInto(page2, viewport, { selector: "#invite-join-name" }, name, "입장 이름 입력칸", true);
      await press(page2, viewport, { selector: "label", text: "사람 확인", exact: false }, "사람 확인");
      await waitUntil(page2, () => {
        const submit = [...document.querySelectorAll("button")]
          .find((node) => node.textContent.trim() === "개인 입장 링크 받기");
        return Boolean(submit && !submit.disabled);
      }, null, "개인 입장 링크 받기 활성화");
      await pressText(page2, viewport, "개인 입장 링크 받기");
    };

    let joinedName = "";
    let guestLink = "";

    await flow(19, "반응 켜기와 끄기", async () => {
      const ownText = `반응 시험 글 ${viewport.width}`;
      await sendWithButton(page, viewport, ownText);
      await pressMessageButton(page, viewport, ownText, ".chat-message-menu", "글 메뉴");
      await waitSelector(page, ".chat-action-dialog[open]", "글 메뉴 대화상자");
      await pressAria(page, viewport, "좋아요", ".chat-action-dialog button");
      await waitUntil(page, () =>
        document.querySelector('.chat-action-dialog button[aria-label="좋아요"]')
          ?.getAttribute("aria-pressed") === "true" &&
        [...document.querySelectorAll(".chat-reaction-chips .chip")]
          .some((node) => node.textContent.includes("👍")),
      null, "반응 켜짐과 칩 표시");
      await pressAria(page, viewport, "좋아요", ".chat-action-dialog button");
      await waitUntil(page, () =>
        document.querySelector('.chat-action-dialog button[aria-label="좋아요"]')
          ?.getAttribute("aria-pressed") === "false" &&
        ![...document.querySelectorAll(".chat-reaction-chips .chip")]
          .some((node) => node.textContent.includes("👍")),
      null, "반응 꺼짐");
      await pressAria(page, viewport, "창 닫기", ".chat-action-dialog button");
      await waitUntil(page, () => !document.querySelector(".chat-action-dialog[open]"),
        null, "글 메뉴 닫힘");
      return "반응을 켜면 칩이 붙고, 다시 누르면 꺼짐";
    });

    await flow(20, "공지 올리기와 내리기", async () => {
      const ownText = `공지 시험 글 ${viewport.width}`;
      await sendWithButton(page, viewport, ownText);
      await pressMessageButton(page, viewport, ownText, ".chat-message-menu", "글 메뉴");
      await waitSelector(page, ".chat-action-dialog[open]", "글 메뉴 대화상자");
      await pressText(page, viewport, "공지로 올리기", ".chat-action-dialog button");
      await waitUntil(page, () =>
        Boolean(document.querySelector("#chat-pin-slot .chat-pin")) &&
        !document.querySelector(".chat-action-dialog[open]"),
      null, "공지 배너 표시");
      await pressMessageButton(page, viewport, ownText, ".chat-message-menu", "글 메뉴");
      await waitSelector(page, ".chat-action-dialog[open]", "글 메뉴 대화상자");
      await pressText(page, viewport, "공지 내리기", ".chat-action-dialog button");
      await waitUntil(page, () =>
        !document.querySelector("#chat-pin-slot .chat-pin") &&
        !document.querySelector(".chat-action-dialog[open]"),
      null, "공지 배너 사라짐");
      return "공지로 올리면 배너가 뜨고, 내리면 사라짐";
    });

    await flow(21, "초대 링크 복사 뒤 그 링크로 입장", async () => {
      const ownText = `초대 손님 확인 글 ${viewport.width}`;
      await sendWithButton(page, viewport, ownText);
      await openSharedInvite();
      const link = await issueAndCopyInvite();
      await closeSheet(page, viewport);
      joinedName = `초대손님${viewport.width}`;
      const { context2, page2 } = await newGuestPage();
      try {
        await joinWithInviteLink(page2, link, joinedName);
        await waitUntil(page2, () =>
          [...document.querySelectorAll("button")]
            .some((node) => node.textContent.trim() === "방 열기"),
        null, "입장 링크 준비");
        await pressText(page2, viewport, "내 링크 복사");
        await waitText(page2, "링크를 복사했습니다");
        guestLink = await read(page2, () => navigator.clipboard.readText());
        assert(guestLink.includes("#k=amk_"), "개인 입장 링크 모양이 다릅니다.");
        await pressText(page2, viewport, "방 열기");
        await sleep(2000);
        const guestState = await read(page2, () => ({
          heading: document.getElementById("guest-room-heading")?.textContent || "",
          composer: Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
          text: document.body.innerText.slice(0, 300),
        }));
        assert(guestState.heading === roomName && guestState.composer,
          "초대 링크로 방에 입장하지 못했습니다: " + JSON.stringify(guestState));
        await waitMessage(page2, ownText);
        return "복사한 초대 링크로 새 사람이 입장해 기존 글을 봄";
      } finally {
        await context2.close().catch(() => {});
      }
    });

    await flow(22, "승인 카드에 답할 사람 바꾸기", async () => {
      assert(joinedName, "입장한 사람이 없어 승인자를 바꿀 수 없습니다.");
      const openRoomSettings = async () => {
        await openRoomTools(page, viewport);
        await press(page, viewport,
          { selector: "#room-tools button", aria: "방 설정", exact: false }, "방 설정");
        await waitUntil(page, () =>
          document.getElementById("active-sheet-title")?.textContent.trim() === "방 설정",
        null, "방 설정 열림");
        await pressText(page, viewport, "승인 카드 답할 사람", ".sheet-panel summary");
        await waitSelector(page, "#room-approver", "승인자 고르기");
      };
      // 참가자 목록을 먼저 새로 불러와 방금 입장한 사람이 목록에 들어오게 한다.
      // 방을 바꿨다 돌아오면 참가자 목록을 다시 불러온다.
      if (viewport.touch) {
        await pressSelector(page, viewport, "#rooms-drawer-toggle", "방 목록으로");
        await waitSelector(page, "#rooms-drawer[open] .rooms-pane", "방 목록");
      }
      await press(page, viewport, { selector: ".room-card", text: secondRoomName, exact: false }, "둘째 방 카드");
      await waitUntil(page, (name) =>
        document.getElementById("owner-room-heading")?.textContent === name,
      secondRoomName, "둘째 방으로 전환");
      if (viewport.touch) {
        await pressSelector(page, viewport, "#rooms-drawer-toggle", "방 목록으로");
        await waitSelector(page, "#rooms-drawer[open] .rooms-pane", "방 목록");
      }
      await press(page, viewport, { selector: ".room-card", text: roomName, exact: false }, "첫 방 카드");
      await waitUntil(page, (name) =>
        document.getElementById("owner-room-heading")?.textContent === name,
      roomName, "첫 방으로 복귀");
      await sleep(1500);
      await openRoomSettings();
      const switchColor = await read(page, () => {
        const track = document.querySelector(".assistant-auto-track");
        return track ? getComputedStyle(track).backgroundColor : "";
      });
      assert(switchColor !== "rgb(101, 67, 149)",
        "비서 자동 답변 스위치가 아직 보라색입니다: " + switchColor);
      const options = await read(page, () =>
        [...document.querySelectorAll("#room-approver option")].map((node) => node.textContent.trim()));
      assert(options.includes(joinedName),
        "승인자 목록에 입장한 사람이 없습니다: " + options.join(", "));
      await pressSelector(page, viewport, "#room-approver", "승인자 고르기");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await sleep(300);
      if (process.platform === "darwin" && !viewport.touch) {
        const cur = await read(page, () => document.getElementById("room-approver")?.selectedOptions?.[0]?.textContent.trim() || "");
        if (cur !== joinedName) {
          const targetVal = await read(page, (name) => {
            const opt = [...document.querySelectorAll("#room-approver option")].find((n) => n.textContent.trim() === name);
            return opt ? opt.value : "";
          }, joinedName);
          if (targetVal) await page.select("#room-approver", targetVal);
          await sleep(200);
        }
      }
      const picked = await read(page, () => {
        const pick = document.getElementById("room-approver");
        return pick?.selectedOptions?.[0]?.textContent.trim() || "";
      });
      assert(picked === joinedName, `승인자로 ${joinedName}을 고르지 못했습니다: ${picked}`);
      await pressText(page, viewport, "승인자 저장", ".sheet-panel button");
      await waitText(page, "저장했습니다. 이제 이 사람만 승인 카드에 답할 수 있습니다.");
      await closeSheet(page, viewport);
      await openRoomSettings();
      const kept = await read(page, () => {
        const pick = document.getElementById("room-approver");
        return pick?.selectedOptions?.[0]?.textContent.trim() || "";
      });
      assert(kept === joinedName, `다시 열었을 때 승인자가 유지되지 않습니다: ${kept}`);
      await closeSheet(page, viewport);
      return `승인자를 ${joinedName}으로 바꾸고 다시 열어도 유지됨`;
    });

    await flow(23, "취소한 링크로는 입장 안 됨", async () => {
      await openSharedInvite();
      const link = await issueAndCopyInvite();
      await pressText(page, viewport, "공유 링크 취소", ".sheet-panel button");
      await waitText(page, "공유 링크를 취소했습니다.");
      await closeSheet(page, viewport);
      const { context2, page2 } = await newGuestPage();
      try {
        expectAuthError = true;
        try {
          await joinWithInviteLink(page2, link, `취소손님${viewport.width}`);
          await waitText(page2, "이 공유 링크로는 참여할 수 없습니다");
        } finally {
          expectAuthError = false;
        }
        const entered = await read(page2, () =>
          Boolean(document.getElementById("guest-room-heading")));
        assert(!entered, "취소한 링크로 방에 입장됐습니다.");
        return "취소한 초대 링크는 입장 안내에서 막힘";
      } finally {
        await context2.close().catch(() => {});
      }
    });

    await flow(24, "자리가 찬 방의 초대 안내", async () => {
      // 방당 인원 상한을 현재 인원까지 낮춰 자리를 0으로 만든 뒤 안내를 본다.
      const setParticipantLimit = async (value) => {
        await openMenu(page, viewport);
        await pressText(page, viewport, "설정", "button");
        await waitSelector(page, "#settings-heading", "설정 화면");
        if (viewport.touch) {
          const toc = await read(page, () => {
            const nav = document.querySelector(".settings-toc");
            return nav ? { scrollW: nav.scrollWidth, clientW: nav.clientWidth } : null;
          });
          assert(toc && toc.scrollW <= toc.clientW + 1,
            `설정 탭이 옆으로 잘립니다: ${JSON.stringify(toc)}`);
          const crossRef = await read(page, () => document.body.innerText.includes("채팅 설정"));
          assert(crossRef, "설정 화면에 채팅 설정 위치 안내가 없습니다.");
        }
        await pressText(page, viewport, "상한·보관", ".settings-toc-item");
        await typeInto(page, viewport, { selector: "#space-participant-limit" },
          String(value), "방당 인원 상한", true);
        await pressText(page, viewport, "공간 정책 저장", "button");
        await waitText(page, "공간 정책을 저장했습니다.");
        await pressText(page, viewport, "돌아가기", "button");
        await waitUntil(page, (name) =>
          document.getElementById("owner-room-heading")?.textContent === name,
        roomName, "설정에서 방으로 복귀");
      };
      // 현재 방 인원: 방장 + 긴 이름 비서 + 초대손님 = 3명
      await setParticipantLimit(3);
      try {
        await openSharedInvite();
        const stateNow = await read(page, () => {
          const panel = document.querySelector(".sheet-panel");
          const byLabel = (label) => [...panel.querySelectorAll("button")]
            .find((node) => node.textContent.trim().includes(label));
          return {
            text: panel.innerText,
            issueDisabled: Boolean(byLabel("발급")?.disabled),
            revokeDisabled: Boolean(byLabel("공유 링크 취소")?.disabled),
          };
        });
        assert(stateNow.text.includes("남은 자리 0개라 초대 링크를 만들 수 없습니다"),
          "자리 찬 방에서 왜 안 되는지 안내가 없습니다.");
        assert(stateNow.text.includes("안 쓰는 참가자를 먼저 빼거나"),
          "자리 찬 방에서 다음에 할 일 안내가 없습니다.");
        assert(stateNow.issueDisabled, "자리가 0개인데 발급 단추가 눌립니다.");
        assert(stateNow.revokeDisabled, "링크가 없는데 취소 단추가 눌립니다.");
        await closeSheet(page, viewport);
      } finally {
        await setParticipantLimit(8);
      }
      return "자리 0개에서 이유와 다음 행동을 보여 주고 발급·취소가 꺼짐";
    });

    await flow(25, "앞머리만 바뀐 열쇠로 입장", async () => {
      const spaceKey = await read(page, () =>
        localStorage.getItem("arsen.mailbox.v2.space_key") || "");
      assert(/^ams_/.test(spaceKey), "기억한 공간 열쇠를 찾지 못했습니다.");
      const changed = "AMS_" + spaceKey.slice(4);
      const { context2, page2 } = await newGuestPage();
      try {
        await page2.goto(server.base + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
        await waitSelector(page2, ".hero-create-btn", "첫 화면");
        await pressText(page2, viewport, "공간 열쇠로 열기");
        await waitSelector(page2, "#app-unlock-input", "열쇠 입력칸");
        await typeInto(page2, viewport, { selector: "#app-unlock-input" }, changed, "열쇠 입력칸", true);
        const typed = await read(page2, () => {
          const value = document.getElementById("app-unlock-input")?.value || "";
          return { prefix: value.slice(0, 4), length: value.length };
        });
        assert(typed.prefix === "AMS_" && typed.length === changed.length,
          `열쇠 입력이 그대로 들어가지 않았습니다: ${JSON.stringify(typed)}`);
        await pressText(page2, viewport, "내 공간 열기", "button");
        await sleep(1500);
        const unlockState = await read(page2, () => ({
          url: location.pathname,
          text: document.body.innerText.slice(0, 300),
        }));
        assert(unlockState.url.startsWith("/app") &&
          (unlockState.text.includes("새 방") || unlockState.text.includes("메뉴")),
          "앞머리만 바뀐 열쇠로 공간이 열리지 않았습니다: " + JSON.stringify(unlockState));
        return "AMS_처럼 앞머리만 바뀐 열쇠를 붙여 넣어도 공간이 열림";
      } finally {
        await context2.close().catch(() => {});
      }
    });

    await flow(26, "열쇠 링크로 입장", async () => {
      const spaceKey = await read(page, () =>
        localStorage.getItem("arsen.mailbox.v2.space_key") || "");
      assert(/^ams_/.test(spaceKey), "기억한 공간 열쇠를 찾지 못했습니다.");
      assert(guestLink.includes("#k=amk_"), "개인 입장 링크가 없어 참가자 열쇠 링크를 시험할 수 없습니다.");
      const { context2, page2 } = await newGuestPage();
      try {
        await page2.goto(server.base + "/app#k=" + encodeURIComponent(spaceKey),
          { waitUntil: "domcontentloaded", timeout: 30000 });
        await waitText(page2, "이 이름으로 입장");
        await pressText(page2, viewport, "이 이름으로 입장");
        await waitUntil(page2, () => location.pathname.startsWith("/app") &&
          Boolean(document.getElementById("owner-room-heading") ||
            document.getElementById("composer-textarea")),
        null, "열쇠 링크로 공간 열림");
        await dismissWhatsNew(page2, viewport).catch(() => {});
        // 참가자 열쇠 링크도 앞머리(Amk_)만 바뀌어도 열린다.
        const guestChanged = guestLink.replace("#k=amk_", "#k=Amk_");
        await page2.goto(guestChanged, { waitUntil: "domcontentloaded", timeout: 30000 });
        await waitText(page2, "이 이름으로 입장");
        await pressText(page2, viewport, "이 이름으로 입장");
        await waitUntil(page2, (name) =>
          document.getElementById("guest-room-heading")?.textContent === name &&
          Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
        roomName, "참가자 열쇠 링크로 방 입장");
        return "공간 열쇠 링크와 Amk_ 참가자 열쇠 링크로 입장";
      } finally {
        await context2.close().catch(() => {});
      }
    });


    /* ---------- 개편 6차 흐름 27~33 ---------- */

    const reopenRoomAfterReload = async () => {
      await page.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
      await sleep(1500);
      const roomOpen = await read(page, (name) =>
        document.getElementById("owner-room-heading")?.textContent === name &&
        Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height), roomName);
      if (!roomOpen) {
        if (viewport.touch) {
          await pressSelector(page, viewport, "#rooms-drawer-toggle", "방 목록으로");
          await sleep(500);
        }
        await press(page, viewport, { selector: ".room-card", text: roomName, exact: false }, "방 카드");
        await waitUntil(page, (name) =>
          document.getElementById("owner-room-heading")?.textContent === name &&
          Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
        roomName, "새로고침 뒤 방 다시 열림");
      }
      await sleep(800);
    };

    await flow(27, "공지 배너 높이·미리보기와 대화 칸", async () => {
      const ownText = `배너 미리보기 시험 글 ${viewport.width} 첫 부분이 한 줄로 보여야 합니다`;
      await sendWithButton(page, viewport, ownText);
      await pressMessageButton(page, viewport, ownText, ".chat-message-menu", "글 메뉴");
      await waitSelector(page, ".chat-action-dialog[open]", "글 메뉴 대화상자");
      await pressText(page, viewport, "공지로 올리기", ".chat-action-dialog button");
      await waitUntil(page, () =>
        Boolean(document.querySelector("#chat-pin-slot .chat-pin")) &&
        !document.querySelector(".chat-action-dialog[open]"),
      null, "공지 배너 표시");
      const measurePin = () => read(page, () => {
        const pin = document.querySelector("#chat-pin-slot .chat-pin");
        const summary = pin?.querySelector("summary");
        const preview = pin?.querySelector(".chat-pin-preview");
        const box = document.getElementById("messages-scroll-box");
        const trust = document.querySelector(".trust-strip");
        return {
          summaryH: summary ? Math.round(summary.getBoundingClientRect().height) : 0,
          preview: preview?.textContent || "",
          previewH: preview ? Math.round(preview.getBoundingClientRect().height) : 0,
          previewWhiteSpace: preview ? getComputedStyle(preview).whiteSpace : "",
          previewOverflow: preview ? getComputedStyle(preview).overflow : "",
          previewScrollW: preview?.scrollWidth || 0,
          previewClientW: preview?.clientWidth || 0,
          pct: box ? box.getBoundingClientRect().height / innerHeight : 0,
          trustCollapsed: Boolean(trust?.classList.contains("is-collapsed")),
        };
      });
      const first = await measurePin();
      assert(first.summaryH >= 44, `공지 배너 누르는 높이가 44px 미만입니다: ${first.summaryH}px`);
      assert(first.preview.includes(`배너 미리보기 시험 글 ${viewport.width}`),
        "공지 배너에 글 첫 부분 미리보기가 없습니다: " + first.preview);
      assert(first.previewWhiteSpace === "nowrap" && first.previewOverflow === "hidden" &&
        first.previewClientW > 0,
        `공지 미리보기가 한 줄 말줄임이 아닙니다: ${JSON.stringify(first)}`);
      // 안내문을 펼친 상태와 접은 상태를 따로 잰다(처음부터 접어 두지 않는다).
      const toggleTrust = async (label) => {
        await pressText(page, viewport, label, ".trust-strip-toggle");
        await sleep(400);
      };
      if (first.trustCollapsed) await toggleTrust("안내 펼치기");
      const expanded = await measurePin();
      assert(!expanded.trustCollapsed, "안내문이 펼쳐지지 않았습니다.");
      await toggleTrust("안내 접기");
      const collapsed = await measurePin();
      assert(collapsed.trustCollapsed, "안내문이 접히지 않았습니다.");
      if (viewport.touch) {
        assert(expanded.pct >= 0.65,
          `공지 배너·안내문 펼침에서 대화 칸이 65% 아래입니다: ${(expanded.pct * 100).toFixed(1)}%`);
        assert(collapsed.pct >= 0.65,
          `공지 배너·안내문 접힘에서 대화 칸이 65% 아래입니다: ${(collapsed.pct * 100).toFixed(1)}%`);
      }
      await pressMessageButton(page, viewport, ownText, ".chat-message-menu", "글 메뉴");
      await waitSelector(page, ".chat-action-dialog[open]", "글 메뉴 대화상자");
      await pressText(page, viewport, "공지 내리기", ".chat-action-dialog button");
      await waitUntil(page, () =>
        !document.querySelector("#chat-pin-slot .chat-pin") &&
        !document.querySelector(".chat-action-dialog[open]"),
      null, "공지 배너 사라짐");
      return `배너 누르는 높이 ${first.summaryH}px, 미리보기 한 줄, 대화 칸 안내 펼침 ${(expanded.pct * 100).toFixed(1)}%·접힘 ${(collapsed.pct * 100).toFixed(1)}%`;
    });

    await flow(28, "반응이 새로고침 뒤에도 남음", async () => {
      const ownText = `반응 새로고침 시험 글 ${viewport.width}`;
      await sendWithButton(page, viewport, ownText);
      await pressMessageButton(page, viewport, ownText, ".chat-message-menu", "글 메뉴");
      await waitSelector(page, ".chat-action-dialog[open]", "글 메뉴 대화상자");
      await pressAria(page, viewport, "좋아요", ".chat-action-dialog button");
      await waitUntil(page, (needle) => {
        const row = [...document.querySelectorAll(".msg-row")]
          .find((node) => (node.innerText || "").includes(needle));
        return Boolean(row && [...row.querySelectorAll(".chat-reaction-chips .chip")]
          .some((node) => node.textContent.includes("👍")));
      }, ownText, "반응 칩 표시");
      await pressAria(page, viewport, "창 닫기", ".chat-action-dialog button");
      await waitUntil(page, () => !document.querySelector(".chat-action-dialog[open]"),
        null, "글 메뉴 닫힘");
      await reopenRoomAfterReload();
      await waitUntil(page, (needle) => {
        const row = [...document.querySelectorAll(".msg-row")]
          .find((node) => (node.innerText || "").includes(needle));
        return Boolean(row && [...row.querySelectorAll(".chat-reaction-chips .chip")]
          .some((node) => node.textContent.includes("👍")));
      }, ownText, "새로고침 뒤 반응 칩 유지");
      return "반응을 켠 뒤 새로고침해도 칩이 남음";
    });

    await flow(29, "승인자가 새로고침 뒤에도 보임", async () => {
      assert(joinedName, "입장한 사람이 없어 승인자를 시험할 수 없습니다.");
      const openRoomSettings = async () => {
        await openRoomTools(page, viewport);
        await press(page, viewport,
          { selector: "#room-tools button", aria: "방 설정", exact: false }, "방 설정");
        await waitUntil(page, () =>
          document.getElementById("active-sheet-title")?.textContent.trim() === "방 설정",
        null, "방 설정 열림");
        await pressText(page, viewport, "승인 카드 답할 사람", ".sheet-panel summary");
        await waitSelector(page, "#room-approver", "승인자 고르기");
      };
      await openRoomSettings();
      const before = await read(page, () => {
        const pick = document.getElementById("room-approver");
        return {
          options: [...pick.querySelectorAll("option")].map((node) => node.textContent.trim()),
          selected: pick.selectedOptions?.[0]?.textContent.trim() || "",
        };
      });
      assert(before.options.includes(joinedName),
        "승인자 목록에 입장한 사람이 없습니다: " + before.options.join(", "));
      if (before.selected !== joinedName) {
        await pressSelector(page, viewport, "#room-approver", "승인자 고르기");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("Enter");
        await sleep(300);
        if (process.platform === "darwin" && !viewport.touch) {
          const cur = await read(page, () => document.getElementById("room-approver")?.selectedOptions?.[0]?.textContent.trim() || "");
          if (cur !== joinedName) {
            const targetVal = await read(page, (name) => {
              const opt = [...document.querySelectorAll("#room-approver option")].find((n) => n.textContent.trim() === name);
              return opt ? opt.value : "";
            }, joinedName);
            if (targetVal) await page.select("#room-approver", targetVal);
            await sleep(200);
          }
        }
      }
      const picked = await read(page, () =>
        document.getElementById("room-approver")?.selectedOptions?.[0]?.textContent.trim() || "");
      assert(picked === joinedName, `승인자로 ${joinedName}을 고르지 못했습니다: ${picked}`);
      await pressText(page, viewport, "승인자 저장", ".sheet-panel button");
      await waitText(page, "저장했습니다. 이제 이 사람만 승인 카드에 답할 수 있습니다.");
      await closeSheet(page, viewport);
      await reopenRoomAfterReload();
      await sleep(1000);
      await openRoomSettings();
      const kept = await read(page, () =>
        document.getElementById("room-approver")?.selectedOptions?.[0]?.textContent.trim() || "");
      assert(kept === joinedName,
        `새로고침 뒤 승인자가 보이지 않습니다: ${kept} (기대 ${joinedName})`);
      await closeSheet(page, viewport);
      return `승인자를 ${joinedName}으로 저장하고 새로고침 뒤에도 선택 칸에 보임`;
    });

    await flow(30, "기억 끈 손님 글 보내기와 새로고침 안내", async () => {
      await openSharedInvite();
      const link = await issueAndCopyInvite();
      await closeSheet(page, viewport);
      const guestName = `끈손님${viewport.width}`;
      const { context2, page2 } = await newGuestPage();
      try {
        await joinWithInviteLink(page2, link, guestName);
        await waitUntil(page2, () =>
          [...document.querySelectorAll("button")]
            .some((node) => node.textContent.trim() === "방 열기"),
        null, "입장 링크 준비");
        const remember = await read(page2, () => {
          const box = [...document.querySelectorAll("input[type='checkbox']")]
            .find((node) => node.getBoundingClientRect().height &&
              (node.closest("label")?.innerText || "").includes("이 기기에 기억하기"));
          return box ? { checked: box.checked, h: Math.round(box.getBoundingClientRect().height) } : null;
        });
        assert(remember && remember.checked === false && remember.h >= 44,
          `기억하기 선택이 처음부터 꺼진 44px 칸이 아닙니다: ${JSON.stringify(remember)}`);
        await pressText(page2, viewport, "방 열기");
        await waitUntil(page2, (name) =>
          document.getElementById("guest-room-heading")?.textContent === name &&
          Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
        roomName, "손님 방 입장");
        const guestText = `손님이 보낸 글 ${viewport.width}`;
        await typeInto(page2, viewport, { selector: "#composer-textarea" }, guestText, "손님 메시지 입력칸", true);
        await pressAria(page2, viewport, "보내기", ".composer-wrap button");
        await waitMessage(page2, guestText);
        await page2.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
        await sleep(1500);
        const locked = await read(page2, () => ({
          composer: Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
          text: document.body.innerText,
        }));
        assert(!locked.composer, "기억을 끈 손님이 새로고침 뒤에도 방에 남아 있습니다.");
        assert(locked.text.includes("복사해 둔 내 링크를 붙여 넣"),
          "잠긴 화면에 복사해 둔 링크 안내가 없습니다.");
        assert(locked.text.includes("링크가 없으면 방장에게 새 링크를 요청"),
          "잠긴 화면에 방장에게 새 링크 요청 안내가 없습니다.");
        assert(locked.text.includes("같은 이름은 이미 쓰고 있어 다시 쓸 수 없"),
          "잠긴 화면에 같은 이름 재사용 불가 안내가 없습니다.");
        return "기억 끈 손님이 글을 보내고, 새로고침 뒤 잠긴 화면에 링크·새 링크·이름 안내 표시";
      } finally {
        await context2.close().catch(() => {});
      }
    });

    await flow(31, "기억 켠 손님 새로고침 뒤 방 다시 열림", async () => {
      await openSharedInvite();
      const link = await issueAndCopyInvite();
      await closeSheet(page, viewport);
      const guestName = `켠손님${viewport.width}`;
      const { context2, page2 } = await newGuestPage();
      try {
        await joinWithInviteLink(page2, link, guestName);
        await waitUntil(page2, () =>
          [...document.querySelectorAll("button")]
            .some((node) => node.textContent.trim() === "방 열기"),
        null, "입장 링크 준비");
        await press(page2, viewport,
          { selector: "label", text: "이 기기에 기억하기", exact: false }, "이 기기에 기억하기");
        await waitUntil(page2, () =>
          [...document.querySelectorAll("input[type='checkbox']")]
            .some((node) => node.checked &&
              (node.closest("label")?.innerText || "").includes("이 기기에 기억하기")),
        null, "기억하기 켜짐");
        await pressText(page2, viewport, "방 열기");
        await waitUntil(page2, (name) =>
          document.getElementById("guest-room-heading")?.textContent === name &&
          Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
        roomName, "손님 방 입장");
        await page2.reload({ waitUntil: "domcontentloaded", timeout: 30000 });
        await waitUntil(page2, (name) =>
          document.getElementById("guest-room-heading")?.textContent === name &&
          Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
        roomName, "기억 켠 손님 새로고침 뒤 방 다시 열림");
        return "기억하기를 켠 손님은 새로고침해도 방이 다시 열림";
      } finally {
        await context2.close().catch(() => {});
      }
    });

    await flow(32, "설정 탭 두 줄", async () => {
      await openMenu(page, viewport);
      await pressText(page, viewport, "설정", "button");
      await waitSelector(page, "#settings-heading", "설정 화면");
      const toc = await read(page, () => {
        const nav = document.querySelector(".settings-toc");
        const items = nav ? [...nav.querySelectorAll(".settings-toc-item")].map((node) => {
          const rect = node.getBoundingClientRect();
          return {
            label: node.textContent.trim(),
            aria: node.getAttribute("aria-label") || "",
            y: Math.round(rect.y), h: Math.round(rect.height),
          };
        }) : [];
        return {
          rows: [...new Set(items.map((item) => item.y))].length,
          h: nav ? Math.round(nav.getBoundingClientRect().height) : 0,
          scrollW: nav?.scrollWidth || 0, clientW: nav?.clientWidth || 0,
          items,
        };
      });
      assert(toc.items.length >= 7, "설정 탭이 부족합니다: " + JSON.stringify(toc.items));
      assert(toc.rows <= 2, `설정 탭이 두 줄을 넘습니다: ${toc.rows}줄, 높이 ${toc.h}px`);
      assert(toc.scrollW <= toc.clientW + 1,
        `설정 탭이 옆으로 잘립니다: ${toc.scrollW}/${toc.clientW}`);
      assert(toc.items.every((item) => item.h >= 44),
        "설정 탭 누르는 높이가 44px 미만입니다: " + JSON.stringify(toc.items));
      const limitTab = toc.items.find((item) => item.aria === "공간 상한과 보관 기간");
      assert(limitTab && limitTab.label === "상한·보관",
        "상한 탭 짧은 이름·전체 이름이 다릅니다: " + JSON.stringify(limitTab));
      await pressText(page, viewport, "돌아가기", "button");
      await waitUntil(page, (name) =>
        document.getElementById("owner-room-heading")?.textContent === name,
      roomName, "설정에서 방으로 복귀");
      return `설정 탭 ${toc.items.length}개가 ${toc.rows}줄(높이 ${toc.h}px), 짧은 이름과 전체 이름 함께 표시`;
    });

    await flow(33, "전부 대문자인 열쇠 안내", async () => {
      const spaceKey = await read(page, () =>
        localStorage.getItem("arsen.mailbox.v2.space_key") || "");
      assert(/^ams_/.test(spaceKey), "기억한 공간 열쇠를 찾지 못했습니다.");
      const upper = spaceKey.toUpperCase();
      const { context2, page2 } = await newGuestPage();
      try {
        await page2.goto(server.base + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
        await waitSelector(page2, ".hero-create-btn", "첫 화면");
        await pressText(page2, viewport, "공간 열쇠로 열기");
        await waitSelector(page2, "#app-unlock-input", "열쇠 입력칸");
        await typeInto(page2, viewport, { selector: "#app-unlock-input" }, upper, "열쇠 입력칸", true);
        await pressText(page2, viewport, "내 공간 열기", "button");
        await waitText(page2,
          "열쇠가 모두 대문자로 바뀌어 있습니다. 원래 열쇠를 다시 복사해 붙여 넣어 주세요");
        const entered = await read(page2, () =>
          Boolean(document.getElementById("owner-room-heading")));
        assert(!entered, "전부 대문자인 열쇠로 공간이 열렸습니다.");
        return "전부 대문자로 바뀐 열쇠는 되살리지 않고 다시 복사하라고 안내";
      } finally {
        await context2.close().catch(() => {});
      }
    });

    /* ---------- 개편 7차 흐름 34~36 ---------- */

    // F41: 상자가 아니라 실제로 눌리는 높이를 잰다. 단추 가운데 세로줄을
    // 위에서 아래까지 2px 간격으로 elementFromPoint 확인한다.
    const measureActualHeights = () => read(page, () => {
      const box = document.getElementById("messages-scroll-box");
      const boxRect = box?.getBoundingClientRect();
      const actual = (node, label) => {
        if (!node) return { label, missing: true };
        const rect = node.getBoundingClientRect();
        const x = rect.x + rect.width / 2;
        let hits = 0, points = 0, first = null, last = null;
        for (let y = rect.top + 1; y < rect.bottom; y += 2) {
          points += 1;
          const hit = document.elementFromPoint(x, y);
          if (hit && (hit === node || node.contains(hit))) {
            hits += 1;
            if (first === null) first = y;
            last = y;
          }
        }
        return {
          label,
          boxH: Math.round(rect.height),
          actualH: hits ? Math.round(last - first + 2) : 0,
          hits, points,
          top: Math.round(rect.top), bottom: Math.round(rect.bottom),
        };
      };
      const inBox = (node) => {
        const rect = node?.getBoundingClientRect();
        return Boolean(rect && boxRect && rect.top >= boxRect.top && rect.bottom <= boxRect.bottom &&
          rect.top >= 0 && rect.bottom <= innerHeight);
      };
      const rows = [...document.querySelectorAll(".msg-row:not(.is-grouped)")];
      const menuBtn = rows.map((row) => row.querySelector(".chat-message-menu")).find(inBox);
      const replyBtn = rows.map((row) => row.querySelector(".msg-reply-btn"))
        .find((node) => inBox(node) && getComputedStyle(node).display !== "none");
      return [
        actual(menuBtn, "글 ⋯ 메뉴"),
        actual(replyBtn, "답장 화살표"),
        actual(document.querySelector(".composer-wrap button[aria-label='보내기']"), "보내기"),
        actual(document.querySelector(".composer-mention"), "비서 호명"),
        actual(document.querySelector("summary.quick-prompt"), "작성 도구"),
        actual(document.querySelector(".trust-strip-toggle"), "안내 접기·펼치기"),
        actual(document.querySelector("#chat-pin-slot .chat-pin summary"), "공지 배너"),
        ...[...document.querySelectorAll(".room-utility a, .room-utility button")]
          .map((node) => actual(node, "아래 링크 " + node.textContent.trim())),
      ];
    });

    await flow(34, "실제로 눌리는 높이 44px", async () => {
      const ownText = `실제 높이 시험 글 ${viewport.width}`;
      await sendWithButton(page, viewport, ownText);
      // 답장 화살표가 보이게 글 말풍선을 먼저 누른다(휴대폰) / 올린다(PC).
      await pressMessageButton(page, viewport, ownText, ".msg-bubble", "글 눌러 답장 단추 열기")
        .catch(() => {});
      await sleep(400);
      await pressMessageButton(page, viewport, ownText, ".chat-message-menu", "글 메뉴");
      await waitSelector(page, ".chat-action-dialog[open]", "글 메뉴 대화상자");
      await pressText(page, viewport, "공지로 올리기", ".chat-action-dialog button");
      await waitUntil(page, () =>
        Boolean(document.querySelector("#chat-pin-slot .chat-pin")) &&
        !document.querySelector(".chat-action-dialog[open]"),
      null, "공지 배너 표시");
      await sleep(400);
      const measured = await measureActualHeights();
      const bad = measured.filter((item) =>
        item.missing || item.boxH < 44 || item.actualH < 44 || item.hits < item.points);
      assert(!bad.length,
        "실제로 눌리는 높이가 44px 미만인 단추가 있습니다: " + JSON.stringify(bad) +
        " / 전체 " + JSON.stringify(measured));
      await pressMessageButton(page, viewport, ownText, ".chat-message-menu", "글 메뉴");
      await waitSelector(page, ".chat-action-dialog[open]", "글 메뉴 대화상자");
      await pressText(page, viewport, "공지 내리기", ".chat-action-dialog button");
      await waitUntil(page, () =>
        !document.querySelector("#chat-pin-slot .chat-pin") &&
        !document.querySelector(".chat-action-dialog[open]"),
      null, "공지 배너 사라짐");
      return measured.map((item) => `${item.label} ${item.actualH}px`).join(", ");
    });

    await flow(35, "제목·안내 낱말 끊김 없음과 첫 화면 위계", async () => {
      const room = await read(page, () => {
        const pick = (selector) => {
          const node = document.querySelector(selector);
          return node ? {
            wordBreak: getComputedStyle(node).wordBreak,
            fontSize: parseFloat(getComputedStyle(node).fontSize),
          } : null;
        };
        return {
          title: pick("#owner-room-heading"),
          trust: pick(".trust-strip"),
          sender: pick(".msg-meta .sender-name"),
          body: pick(".msg-body"),
          overflowX: document.documentElement.scrollWidth - innerWidth,
        };
      });
      assert(room.title?.wordBreak === "keep-all",
        "방 제목이 낱말 가운데에서 끊길 수 있습니다: " + JSON.stringify(room.title));
      assert(room.trust?.wordBreak === "keep-all",
        "안내문이 낱말 가운데에서 끊길 수 있습니다: " + JSON.stringify(room.trust));
      assert(room.sender && room.sender.fontSize >= 14,
        "이름 글자가 14px 미만입니다: " + JSON.stringify(room.sender));
      assert(room.trust && room.trust.fontSize >= 14,
        "안내 글자가 14px 미만입니다: " + JSON.stringify(room.trust));
      assert(room.body && room.body.wordBreak !== "keep-all",
        "사용자 글 본문에 keep-all이 적용됐습니다: " + JSON.stringify(room.body));
      assert(room.overflowX <= 1, `가로 넘침이 있습니다: ${room.overflowX}px`);
      const { context2, page2 } = await newGuestPage();
      try {
        await page2.goto(server.base + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
        await waitSelector(page2, ".hero-create-btn", "첫 화면");
        const hero = await read(page2, () => {
          const rectOf = (selector) => {
            const node = document.querySelector(selector);
            const rect = node?.getBoundingClientRect();
            return rect ? { y: Math.round(rect.y), h: Math.round(rect.height) } : null;
          };
          const wb = (selector) => {
            const node = document.querySelector(selector);
            return node ? getComputedStyle(node).wordBreak : "";
          };
          return {
            create: rectOf(".hero-create-btn"),
            open: rectOf(".hero-open-btn"),
            account: rectOf(".hero-account"),
            logins: [...document.querySelectorAll(".hero-login-btn")]
              .map((node) => Math.round(node.getBoundingClientRect().y)),
            leadWb: wb(".hero-lead"), subWb: wb(".hero-sub"),
            overflowX: document.documentElement.scrollWidth - innerWidth,
          };
        });
        assert(hero.create && hero.open && hero.create.y < hero.open.y,
          "내 공간 만들기가 공간 열쇠로 열기보다 먼저 보이지 않습니다: " + JSON.stringify(hero));
        assert(hero.account && hero.logins.length === 3 &&
          hero.logins.every((y) => y > hero.create.y + hero.create.h),
          "계정 로그인 단추들이 만들기 아래 한 묶음에 있지 않습니다: " + JSON.stringify(hero));
        assert(hero.leadWb === "keep-all" && hero.subWb === "keep-all",
          "첫 화면 제목·안내가 낱말 가운데에서 끊길 수 있습니다: " + JSON.stringify(hero));
        assert(hero.overflowX <= 1, `첫 화면 가로 넘침이 있습니다: ${hero.overflowX}px`);
        return `제목·안내 keep-all, 이름 ${room.sender.fontSize}px·안내 ${room.trust.fontSize}px, ` +
          `만들기 y=${hero.create.y} 아래 로그인 ${hero.logins.length}개 한 묶음, 가로 넘침 없음`;
      } finally {
        await context2.close().catch(() => {});
      }
    });

    await flow(36, "새로고침 없이 승인자 목록에 새 손님 보임", async () => {
      await openSharedInvite();
      const link = await issueAndCopyInvite();
      await closeSheet(page, viewport);
      const guestName = `새손님${viewport.width}`;
      const { context2, page2 } = await newGuestPage();
      try {
        await joinWithInviteLink(page2, link, guestName);
        await waitUntil(page2, () =>
          [...document.querySelectorAll("button")]
            .some((node) => node.textContent.trim() === "방 열기"),
        null, "입장 링크 준비");
        await pressText(page2, viewport, "방 열기");
        await waitUntil(page2, (name) =>
          document.getElementById("guest-room-heading")?.textContent === name &&
          Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
        roomName, "손님 방 입장");
      } finally {
        await context2.close().catch(() => {});
      }
      // 방장 화면은 새로고침하지 않는다. 방 설정을 여는 것만으로 목록이 새로워져야 한다.
      await openRoomTools(page, viewport);
      await press(page, viewport,
        { selector: "#room-tools button", aria: "방 설정", exact: false }, "방 설정");
      await waitUntil(page, () =>
        document.getElementById("active-sheet-title")?.textContent.trim() === "방 설정",
      null, "방 설정 열림");
      await pressText(page, viewport, "승인 카드 답할 사람", ".sheet-panel summary");
      await waitSelector(page, "#room-approver", "승인자 고르기");
      const options = await read(page, () =>
        [...document.getElementById("room-approver").querySelectorAll("option")]
          .map((node) => node.textContent.trim()));
      assert(options.includes(guestName),
        "새로고침하지 않은 방장 화면 승인자 목록에 새 손님이 없습니다: " + options.join(", "));
      await closeSheet(page, viewport);
      return `새로고침 없이 연 방 설정 승인자 목록에 ${guestName} 보임`;
    });

    /* ---------- 개편 8차 흐름 37~40 (D1~D11, F44, F45, F11) ---------- */

    const assertSupportLinks = async (targetPage, width, label) => {
      const info = await read(targetPage, () => {
        const wanted = ["카톡 공지방", "카톡 대화방", "Threads", "버그 신고", "의견 보내기"];
        const all = [...document.querySelectorAll("a, button")].filter((node) => {
          const t = (node.innerText || node.textContent || "").trim();
          return wanted.includes(t);
        });
        const visible = all.filter((node) => {
          const r = node.getBoundingClientRect();
          const st = getComputedStyle(node);
          return r.width > 0 && r.height > 0 && st.display !== "none" && st.visibility !== "hidden" &&
            (typeof node.checkVisibility !== "function" || node.checkVisibility());
        }).map((node) => {
          const r = node.getBoundingClientRect();
          const st = getComputedStyle(node);
          return {
            label: (node.innerText || node.textContent || "").trim(),
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            height: r.height,
            fontSize: parseFloat(st.fontSize),
          };
        });
        return {
          visible,
          overflowX: document.documentElement.scrollWidth - innerWidth,
        };
      });
      assert(info.visible.length === 5,
        `${label}에서 아래 링크 5개가 한 벌로 보이지 않습니다(${info.visible.length}개): ${JSON.stringify(info.visible)}`);
      for (const item of info.visible) {
        assert(item.left >= -0.5 && item.right <= width + 0.5,
          `${label} 링크 「${item.label}」가 화면 가로(${width}px) 밖으로 잘렸습니다: ${Math.round(item.left)}~${Math.round(item.right)}`);
        assert(item.height >= 43.5,
          `${label} 링크 「${item.label}」 높이가 44px 미만입니다: ${item.height}`);
        assert(item.fontSize >= 12,
          `${label} 링크 「${item.label}」 글자가 12px 미만입니다: ${item.fontSize}`);
      }
      assert(info.overflowX <= 1, `${label} 가로 넘침(${info.overflowX}px)이 있습니다.`);
      return info.visible;
    };

    const newSizedPage = async (w, h) => {
      const ctx = await browser.createBrowserContext();
      const p = await ctx.newPage();
      p.on("console", (message) => {
        if (message.type() !== "error") return;
        const text = sanitize(message.text() + " " + (message.location()?.url || ""));
        if (expectAuthError && /\b(401|403)\b/.test(text)) return;
        consoleErrors.push(text);
      });
      p.on("pageerror", (error) => pageErrors.push(sanitize(error.stack || error.message)));
      p.on("dialog", async (dialog) => { await dialog.dismiss().catch(() => {}); });
      const touch = w <= 960;
      await p.setViewport({ width: w, height: h, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1 });
      return { ctx, p, vp: { width: w, height: h, touch } };
    };

    await flow(37, "모든 화면 아래 링크 5개 한 벌·잘림 없음(320·360·1440·19px)", async () => {
      // 1) 첫 화면, 가입 1~3단계, 잠긴 화면 (현재 viewport + 320x568)
      for (const [w, h] of [[viewport.width, viewport.height], [320, 568]]) {
        const { ctx, p, vp } = await newSizedPage(w, h);
        try {
          await p.goto(server.base + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
          await waitSelector(p, ".hero-create-btn", `첫 화면 ${w}`);
          const homeLinks = await assertSupportLinks(p, w, `첫 화면(${w})`);
          const overlapHome = await read(p, () => {
            const btn = document.querySelector(".hero-create-btn")?.getBoundingClientRect();
            const nav = document.querySelector("#support-mailbox")?.getBoundingClientRect();
            return btn && nav ? { btnBottom: btn.bottom, navTop: nav.top } : null;
          });
          assert(!overlapHome || overlapHome.btnBottom <= overlapHome.navTop + 1,
            `첫 화면(${w}) 만들기 단추가 링크 줄에 덮입니다: ${JSON.stringify(overlapHome)}`);

          if (w === viewport.width) {
            await pressSelector(p, vp, ".hero-create-btn", "내 공간 만들기");
            await waitSelector(p, "#signup-invite-code", "초대 코드 입력칸");
            await assertSupportLinks(p, w, `공간 만들기 입력(${w})`);
            await typeInto(p, vp, { selector: "#signup-invite-code" }, `INV-${w}`, "초대 코드 입력칸");
            await press(p, vp, { selector: "label", text: "사람 확인", exact: false }, "사람 확인");
            await waitUntil(p, () => !document.querySelector("form.flow-card button[type='submit']")?.disabled,
              null, "공간 만들기 활성화");
            await pressSelector(p, vp, "form.flow-card button[type='submit']", "공간 만들기 제출");
            await waitSelector(p, ".save-key-card", "열쇠 저장 1단계");
            await assertSupportLinks(p, w, `가입 1단계(${w})`);
            await pressText(p, vp, "공간 열쇠 복사");
            await pressText(p, vp, "다음 단계");
            await waitUntil(p, () => document.querySelector(".save-key-status")?.textContent.includes("2 / 3"),
              null, "열쇠 저장 2단계");
            await assertSupportLinks(p, w, `가입 2단계(${w})`);
            await pressText(p, vp, "복구 코드 복사");
            await pressText(p, vp, "다음 단계");
            await waitUntil(p, () => document.querySelector(".save-key-status")?.textContent.includes("3 / 3"),
              null, "열쇠 저장 3단계");
            await assertSupportLinks(p, w, `가입 3단계(${w})`);
          }

          await p.goto(server.base + "/app", { waitUntil: "domcontentloaded", timeout: 30000 });
          await waitSelector(p, "#app-unlock-input", `잠긴 화면(${w})`);
          await assertSupportLinks(p, w, `잠긴 화면(${w})`);
        } finally {
          await ctx.close().catch(() => {});
        }
      }

      // 2) 초대 입장 + 링크 준비 + 손님 방 (현재 viewport + 320x568)
      await openSharedInvite();
      const inviteLink = await issueAndCopyInvite();
      await closeSheet(page, viewport);
      for (const [w, h] of [[viewport.width, viewport.height], [320, 568]]) {
        const { ctx, p, vp } = await newSizedPage(w, h);
        try {
          await p.goto(inviteLink, { waitUntil: "domcontentloaded", timeout: 30000 });
          await waitSelector(p, "#invite-join-name", `초대 입장(${w})`);
          await assertSupportLinks(p, w, `초대 입장(${w})`);
          await typeInto(p, vp, { selector: "#invite-join-name" }, `링크확인${w}`, "입장 이름", true);
          await press(p, vp, { selector: "label", text: "사람 확인", exact: false }, "사람 확인");
          await waitUntil(p, () => ![...document.querySelectorAll("button")]
            .find((n) => n.textContent.trim() === "개인 입장 링크 받기")?.disabled,
          null, "개인 입장 링크 활성화");
          await pressText(p, vp, "개인 입장 링크 받기");
          await waitUntil(p, () => [...document.querySelectorAll("button")]
            .some((n) => n.textContent.trim() === "방 열기"), null, "링크 준비");
          await assertSupportLinks(p, w, `링크 준비(${w})`);
          await pressText(p, vp, "방 열기");
          await waitUntil(p, (name) =>
            document.getElementById("guest-room-heading")?.textContent === name &&
            Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
          roomName, `손님 방(${w})`);
          await assertSupportLinks(p, w, `손님 방(${w})`);
        } finally {
          await ctx.close().catch(() => {});
        }
      }

      // 3) 방 화면(현재 viewport, 글자 19px, 320x568) 및 설정 화면
      await assertSupportLinks(page, viewport.width, `방 화면(${viewport.width})`);
      const openChatPrefs = async () => {
        if (viewport.touch) {
          await openRoomTools(page, viewport);
          await pressAria(page, viewport, "채팅 설정", "#room-tools button");
        } else {
          await pressAria(page, viewport, "설정 열기", ".rooms-pane button");
        }
        await waitSelector(page, ".sheet-panel", "채팅 설정");
      };
      await openChatPrefs();
      await pressSelector(page, viewport, "[data-font-option='19']", "19px 아주 크게");
      await waitUntil(page, () => document.documentElement.getAttribute("data-chat-font") === "19",
        null, "19px 글자 크기 적용");
      await closeSheet(page, viewport);
      await assertSupportLinks(page, viewport.width, `방 화면 19px(${viewport.width})`);
      // 원래 15px로 복구
      await openChatPrefs();
      await pressSelector(page, viewport, "[data-font-option='15']", "15px 기본");
      await waitUntil(page, () => document.documentElement.getAttribute("data-chat-font") === "15",
        null, "15px 복구");
      await closeSheet(page, viewport);

      // 설정 화면
      await openMenu(page, viewport);
      await pressText(page, viewport, "설정", "button");
      await waitSelector(page, "#settings-heading", "설정 화면");
      await assertSupportLinks(page, viewport.width, `설정 화면(${viewport.width})`);
      await pressText(page, viewport, "돌아가기", "button");
      await waitUntil(page, (name) => document.getElementById("owner-room-heading")?.textContent === name,
        roomName, "방 복귀");

      // 320x568 주인 방 + 19px + 작성 도구 겹침 + 메뉴 1열 + 메뉴 버튼 여백
      const spaceKey = await read(page, () => localStorage.getItem("arsen.mailbox.v2.space_key") || "");
      const { ctx, p, vp } = await newSizedPage(320, 568);
      try {
        await p.goto(server.base + "/app#k=" + encodeURIComponent(spaceKey), { waitUntil: "domcontentloaded", timeout: 30000 });
        await waitText(p, "이 이름으로 입장");
        await pressText(p, vp, "이 이름으로 입장");
        await waitUntil(p, () => Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
          null, "320 방 입장");
        await dismissWhatsNew(p, vp).catch(() => {});
        await assertSupportLinks(p, 320, "방 화면(320)");
        const composerCheck = await read(p, () => {
          const notes = document.querySelector(".composer-notes")?.getBoundingClientRect();
          const prompt = document.querySelector("summary.quick-prompt")?.getBoundingClientRect();
          const toggle = document.querySelector(".workspace-menu-toggle");
          const tRect = toggle?.getBoundingClientRect();
          const padRight = toggle ? parseFloat(getComputedStyle(toggle).paddingRight) : 0;
          const overlap = Boolean(notes && prompt && notes.width > 0 && prompt.width > 0 &&
            !(notes.right <= prompt.left + 1 || notes.left >= prompt.right - 1 ||
              notes.bottom <= prompt.top + 1 || notes.top >= prompt.bottom - 1));
          return { overlap, padRight, toggleW: tRect?.width || 0 };
        });
        assert(!composerCheck.overlap, "320x568에서 입력 안내와 작성 도구가 겹칩니다.");
        assert(composerCheck.padRight >= 6, `메뉴 단추 오른쪽 여백이 부족합니다: ${composerCheck.padRight}px`);
        await openMenu(p, vp);
        const menuLayout = await read(p, () => {
          const panel = document.getElementById("workspace-menu-panel");
          const items = [...panel.querySelectorAll("button, a")].filter((n) => n.getBoundingClientRect().height > 0);
          const rects = items.map((n) => ({
            label: (n.innerText || "").trim(),
            left: Math.round(n.getBoundingClientRect().left),
            top: Math.round(n.getBoundingClientRect().top),
          }));
          const style = getComputedStyle(panel);
          return { display: style.display, flexDir: style.flexDirection, flexWrap: style.flexWrap, rects };
        });
        assert(menuLayout.rects.length >= 6, "320 메뉴 항목을 읽지 못했습니다.");
        for (let i = 1; i < menuLayout.rects.length; i += 1) {
          assert(menuLayout.rects[i].top > menuLayout.rects[i - 1].top,
            `320x568 메뉴가 세로 1열이 아닙니다: ${JSON.stringify(menuLayout.rects)}`);
        }
        await pressAria(p, vp, "채팅 설정", "#room-tools button");
        await waitSelector(p, ".sheet-panel", "320 채팅 설정");
        await p.evaluate(() => document.querySelector("[data-font-option='19']")?.scrollIntoView({ block: "center" }));
        await sleep(100);
        await pressSelector(p, vp, "[data-font-option='19']", "320 19px");
        await waitUntil(p, () => document.documentElement.getAttribute("data-chat-font") === "19",
          null, "320 19px 적용");
        await closeSheet(p, vp);
        await assertSupportLinks(p, 320, "방 화면 19px(320)");
      } finally {
        await ctx.close().catch(() => {});
      }
      return "첫 화면·가입 1~3·초대·링크 준비·방·손님 방·설정·잠긴 화면 모두 링크 5개 한 벌씩 화면 안(320·360·1440·19px)";
    });

    await flow(38, "새 방 이름 기본값 없음·빈 값 안내·쓴 그대로 생성(D9)", async () => {
      if (viewport.touch) {
        await pressSelector(page, viewport, "#rooms-drawer-toggle", "방 목록으로");
        await waitSelector(page, "#rooms-drawer[open] .rooms-pane", "방 목록");
      }
      await pressText(page, viewport, "새 방");
      await waitText(page, "새 방 만들기");
      const initial = await read(page, () => {
        const inp = document.getElementById("new-room-name");
        return { value: inp?.value ?? null, placeholder: inp?.placeholder ?? "" };
      });
      assert(initial.value === "", `새 방 이름 칸이 비어 있지 않습니다: ${JSON.stringify(initial)}`);
      assert(initial.placeholder.includes("내 비서들"), `예시 문구가 없습니다: ${JSON.stringify(initial)}`);
      await pressText(page, viewport, "방 만들기");
      await waitText(page, "이름을 입력해 주세요");
      const typedName = `그대로방 ${viewport.width}`;
      await typeInto(page, viewport, { selector: "#new-room-name" }, typedName, "방 이름 입력칸", false);
      await pressText(page, viewport, "방 만들기");
      await waitUntil(page, (name) =>
        document.getElementById("owner-room-heading")?.textContent === name &&
        Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
      typedName, "쓴 그대로 방 열림");
      // 원래 시험 방으로 복귀
      if (viewport.touch) {
        await pressSelector(page, viewport, "#rooms-drawer-toggle", "방 목록으로");
        await waitSelector(page, "#rooms-drawer[open] .rooms-pane", "방 목록");
      }
      await press(page, viewport, { selector: ".room-card", text: roomName, exact: false }, "첫 방 카드");
      await waitUntil(page, (name) => document.getElementById("owner-room-heading")?.textContent === name,
        roomName, "첫 방 복귀");
      return `기본값 비움, 빈 제출 안내, 「${typedName}」 쓴 그대로 생성`;
    });

    await flow(39, "막 만든 방·손님 방 대화 칸 비율 65% 이상(D3)", async () => {
      // 새 공간 만들어 첫 방 막 생성 직후 비율 측정 + 그 방에서 손님 초대 발급
      const { ctx, p, vp } = await newSizedPage(viewport.width, viewport.height);
      let newRoomPct = 0;
      let guestPct = 0;
      let inviteLink = "";
      try {
        await p.goto(server.base + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
        await waitSelector(p, ".hero-create-btn", "첫 화면");
        await pressSelector(p, vp, ".hero-create-btn", "내 공간 만들기");
        await waitSelector(p, "#signup-invite-code", "초대 코드");
        await typeInto(p, vp, { selector: "#signup-invite-code" }, `D3-${viewport.width}`, "초대 코드");
        await press(p, vp, { selector: "label", text: "사람 확인", exact: false }, "사람 확인");
        await waitUntil(p, () => !document.querySelector("form.flow-card button[type='submit']")?.disabled,
          null, "만들기 활성화");
        await pressSelector(p, vp, "form.flow-card button[type='submit']", "공간 만들기");
        await waitSelector(p, ".save-key-card", "1단계");
        await pressText(p, vp, "공간 열쇠 복사");
        await pressText(p, vp, "다음 단계");
        await waitUntil(p, () => document.querySelector(".save-key-status")?.textContent.includes("2 / 3"), null, "2단계");
        await pressText(p, vp, "복구 코드 복사");
        await pressText(p, vp, "다음 단계");
        await waitUntil(p, () => document.querySelector(".save-key-status")?.textContent.includes("3 / 3"), null, "3단계");
        await press(p, vp, { selector: "label", text: "안전한 곳에 저장했어요", exact: false }, "확인 체크");
        await pressText(p, vp, "내 공간으로 들어가기");
        await waitUntil(p, () => location.pathname.startsWith("/app") &&
          [...document.querySelectorAll("button")].some((n) => n.textContent.trim() === "새 방"), null, "공간 열림");
        await dismissWhatsNew(p, vp).catch(() => {});
        await pressText(p, vp, "새 방");
        await waitText(p, "새 방 만들기");
        await typeInto(p, vp, { selector: "#new-room-name" }, "첫방비율", "방 이름", true);
        await pressText(p, vp, "방 만들기");
        await waitUntil(p, () => document.getElementById("owner-room-heading")?.textContent === "첫방비율",
          null, "첫 방 열림");
        await sleep(400);
        const freshInfo = await read(p, () => {
          const box = document.getElementById("messages-scroll-box");
          const status = document.getElementById("chat-status-slot");
          return {
            pct: box ? box.getBoundingClientRect().height / innerHeight : 0,
            inBox: Boolean(box?.innerText.includes("방이 만들어졌어요")),
            inStatus: Boolean(status?.innerText.includes("방이 만들어졌어요")),
          };
        });
        newRoomPct = freshInfo.pct;
        assert(freshInfo.inBox && !freshInfo.inStatus,
          `환영 안내가 대화 칸 안에 있지 않습니다: ${JSON.stringify(freshInfo)}`);
        if (viewport.touch) {
          assert(newRoomPct >= 0.65, `막 만든 방 대화 칸 비율이 65% 미만입니다: ${(newRoomPct * 100).toFixed(1)}%`);
        }
        // 새 공간 첫 방에서 초대 링크 발급 (자리 여유 7명)
        await openRoomTools(p, vp);
        await pressText(p, vp, "초대", "#room-tools button");
        await waitUntil(p, () => document.getElementById("active-sheet-title")?.textContent.trim() === "방에 초대",
          null, "초대 화면");
        await pressText(p, vp, "여러 사람에게 보낼 링크", ".sheet-panel button");
        await waitUntil(p, () => {
          const t = document.querySelector(".sheet-panel")?.innerText || "";
          return t.includes("남은 자리") && !t.includes("불러오는 중");
        }, null, "초대 현황");
        await grantClipboard();
        await press(p, vp, { selector: ".sheet-panel button", text: "발급", exact: false }, "공유 링크 발급");
        await waitUntil(p, () => {
          const t = document.querySelector(".sheet-panel")?.innerText || "";
          return t.includes("사용 중") && t.includes("공유 링크 복사");
        }, null, "초대 발급");
        await pressText(p, vp, "공유 링크 복사", ".sheet-panel button");
        await sleep(500);
        inviteLink = await read(p, () => navigator.clipboard.readText());
      } finally {
        await ctx.close().catch(() => {});
      }

      // 손님 방 대화 칸 비율 + 부제 한 줄
      const { ctx: gCtx, p: gPage, vp: gVp } = await newSizedPage(viewport.width, viewport.height);
      try {
        await gPage.goto(inviteLink, { waitUntil: "domcontentloaded", timeout: 30000 });
        await waitSelector(gPage, "#invite-join-name", "초대 입장");
        await typeInto(gPage, gVp, { selector: "#invite-join-name" }, `비율손님${viewport.width}`, "입장 이름", true);
        await press(gPage, gVp, { selector: "label", text: "사람 확인", exact: false }, "사람 확인");
        await waitUntil(gPage, () => ![...document.querySelectorAll("button")]
          .find((n) => n.textContent.trim() === "개인 입장 링크 받기")?.disabled,
        null, "개인 입장 링크 활성화");
        await pressText(gPage, gVp, "개인 입장 링크 받기");
        await waitUntil(gPage, () => [...document.querySelectorAll("button")]
          .some((n) => n.textContent.trim() === "방 열기"), null, "링크 준비");
        await pressText(gPage, gVp, "방 열기");
        await waitUntil(gPage, () =>
          document.getElementById("guest-room-heading")?.textContent === "첫방비율" &&
          Boolean(document.getElementById("composer-textarea")?.getBoundingClientRect().height),
        null, "손님 방 입장");
        await sleep(500);
        const guestInfo = await read(gPage, () => {
          const box = document.getElementById("messages-scroll-box");
          const subs = [...document.querySelectorAll(".guest-shell .title-stack .title-sub")]
            .filter((n) => getComputedStyle(n).display !== "none" && !n.hidden && n.getBoundingClientRect().height > 0);
          const notice = document.querySelector(".guest-key-notice");
          return {
            pct: box ? box.getBoundingClientRect().height / innerHeight : 0,
            subCount: subs.length,
            subH: subs.reduce((s, n) => s + n.getBoundingClientRect().height, 0),
            noticeText: notice?.innerText || "",
            noticeH: notice ? Math.round(notice.getBoundingClientRect().height) : 0,
          };
        });
        guestPct = guestInfo.pct;
        assert(guestInfo.subCount <= 1, `손님 방 부제가 한 줄로 합쳐지지 않았습니다: ${JSON.stringify(guestInfo)}`);
        assert(guestInfo.noticeText.includes("이 링크가 열쇠예요"), "손님 열쇠 경고가 없습니다.");
        if (viewport.touch) {
          assert(guestPct >= 0.65, `손님 방 대화 칸 비율이 65% 미만입니다: ${(guestPct * 100).toFixed(1)}%`);
        }
      } finally {
        await gCtx.close().catch(() => {});
      }
      return `막 만든 방 ${(newRoomPct * 100).toFixed(1)}%, 손님 방 ${(guestPct * 100).toFixed(1)}%`;
    });

    await flow(40, "입력창·메뉴 색·움직임 줄이기·글자·검색·메타 점검(D5~D10,F45,F11)", async () => {
      // D6 입력창 배경 투명
      const composerBg = await read(page, () => getComputedStyle(document.querySelector(".composer-row")).backgroundColor);
      assert(composerBg === "rgba(0, 0, 0, 0)" || composerBg === "transparent",
        `D6 .composer-row 배경이 투명하지 않습니다: ${composerBg}`);

      // D7 모바일 메뉴 공간 보기 중립 + 글자색 통일
      if (viewport.touch) {
        await openMenu(page, viewport);
        const menuCheck = await read(page, () => {
          const spaceBtn = document.querySelector(".menu-space-slot .room-space-main-action");
          const navItems = [...document.querySelectorAll("#workspace-menu-panel .room-nav-item")]
            .filter((n) => n.getBoundingClientRect().height > 0);
          const toolBtn = document.querySelector("#workspace-menu-panel .menu-tools-slot button");
          const accentProbe = document.createElement("span");
          accentProbe.style.color = "var(--accent)";
          document.body.append(accentProbe);
          const accentCol = getComputedStyle(accentProbe).color;
          accentProbe.remove();
          return {
            spaceBg: spaceBtn ? getComputedStyle(spaceBtn).backgroundColor : "",
            accentCol,
            navColors: navItems.map((n) => getComputedStyle(n).color),
            toolColor: toolBtn ? getComputedStyle(toolBtn).color : "",
          };
        });
        assert(menuCheck.spaceBg !== menuCheck.accentCol,
          `D7 공간 보기 단추에 강조색이 채워져 있습니다: ${menuCheck.spaceBg}`);
        assert(menuCheck.navColors.every((c) => c === menuCheck.toolColor),
          `D7 메뉴 글자색이 다릅니다: nav=${JSON.stringify(menuCheck.navColors)} tool=${menuCheck.toolColor}`);
        await pressSelector(page, viewport, ".workspace-menu-toggle", "메뉴 닫기").catch(() => {});
      }

      // D10 움직임 줄이기: 안내 창 닫기 버튼
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
      await openMenu(page, viewport);
      await pressText(page, viewport, "안내", "button");
      await waitSelector(page, "dialog.guide-dialog[open]", "안내 창");
      const guideDur = await read(page, () => {
        const close = document.querySelector("dialog.guide-dialog .guide-close");
        return close ? getComputedStyle(close).transitionDuration : "";
      });
      await pressSelector(page, viewport, "dialog.guide-dialog .guide-close", "안내 닫기");
      await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "no-preference" }]);
      assert(guideDur === "0s", `D10 안내 창 닫기 단추 transitionDuration이 0s가 아닙니다: ${guideDur}`);

      // F11 공지 14px + 첫 화면 로그인 단추 14px
      const pinText = `공지 글자 확인 ${viewport.width}`;
      await sendWithButton(page, viewport, pinText);
      await pressMessageButton(page, viewport, pinText, ".chat-message-menu", "글 메뉴");
      await waitSelector(page, ".chat-action-dialog[open]", "글 메뉴");
      await pressText(page, viewport, "공지로 올리기", ".chat-action-dialog button");
      await waitUntil(page, () => Boolean(document.querySelector("#chat-pin-slot .chat-pin")), null, "공지 표시");
      const pinFont = await read(page, () => parseFloat(getComputedStyle(document.querySelector("#chat-pin-slot .chat-pin")).fontSize));
      assert(pinFont >= 14, `F11 공지 글자가 14px 미만입니다: ${pinFont}px`);
      await pressMessageButton(page, viewport, pinText, ".chat-message-menu", "글 메뉴");
      await waitSelector(page, ".chat-action-dialog[open]", "글 메뉴");
      await pressText(page, viewport, "공지 내리기", ".chat-action-dialog button");
      await waitUntil(page, () => !document.querySelector("#chat-pin-slot .chat-pin"), null, "공지 해제");

      const { ctx: hCtx, p: hPage } = await newSizedPage(viewport.width, viewport.height);
      try {
        await hPage.goto(server.base + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
        await waitSelector(hPage, ".hero-login-btn", "로그인 단추");
        const loginFont = await read(hPage, () => parseFloat(getComputedStyle(document.querySelector(".hero-login-btn")).fontSize));
        assert(loginFont >= 14, `F11 로그인 단추 글자가 14px 미만입니다: ${loginFont}px`);
      } finally {
        await hCtx.close().catch(() => {});
      }

      // D5 대화 검색 하단 복사 버튼 실효 높이 44px
      await openRoomTools(page, viewport);
      await pressSelector(page, viewport, ".chat-search-trigger", "대화 검색");
      await waitSelector(page, ".chat-room-search[open]", "대화 검색");
      await typeInto(page, viewport, { selector: "#chat-search-words" }, "글", "검색어");
      await sleep(300);
      const copyActual = await read(page, () => {
        const body = document.querySelector(".chat-room-search .sheet-body");
        if (body) body.scrollTop = body.scrollHeight;
        const dialog = document.querySelector(".chat-room-search");
        if (dialog) dialog.scrollTop = dialog.scrollHeight;
        const btn = [...document.querySelectorAll(".chat-room-search button")]
          .find((n) => n.textContent.trim().includes("24시간 대화의 요약 요청 복사"));
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        const x = r.x + r.width / 2;
        let hits = 0, points = 0, first = null, last = null;
        for (let y = r.top + 1; y < r.bottom; y += 2) {
          points += 1;
          const hit = document.elementFromPoint(x, y);
          if (hit && (hit === btn || btn.contains(hit))) {
            hits += 1;
            if (first === null) first = y;
            last = y;
          }
        }
        return { boxH: Math.round(r.height), actualH: hits ? Math.round(last - first + 2) : 0, hits, points };
      });
      await pressSelector(page, viewport, ".chat-room-search button[aria-label='창 닫기']", "검색 닫기");
      assert(copyActual && copyActual.actualH >= 44 && copyActual.hits === copyActual.points,
        `D5 대화 검색 하단 복사 단추 실제 높이가 44px 미만입니다: ${JSON.stringify(copyActual)}`);

      // D8 설정 목차 폭이 본문 카드 폭과 맞는지 확인 (1440)
      if (!viewport.touch) {
        await pressText(page, viewport, "설정", "button");
        await waitSelector(page, "#settings-heading", "설정 화면");
        const tocAlign = await read(page, () => {
          const toc = document.querySelector(".settings-toc")?.getBoundingClientRect();
          const card = [...document.querySelectorAll(".settings-card")].find((n) => n.getBoundingClientRect().width > 0)?.getBoundingClientRect();
          return toc && card ? { tocL: Math.round(toc.left), cardL: Math.round(card.left), tocR: Math.round(toc.right), cardR: Math.round(card.right) } : null;
        });
        await pressText(page, viewport, "돌아가기", "button");
        await waitUntil(page, (name) => document.getElementById("owner-room-heading")?.textContent === name,
          roomName, "방 복귀");
        assert(tocAlign && Math.abs(tocAlign.tocL - tocAlign.cardL) <= 2 && Math.abs(tocAlign.tocR - tocAlign.cardR) <= 2,
          `D8 설정 목차 폭이 카드와 맞지 않습니다: ${JSON.stringify(tocAlign)}`);
      }

      return `D6=${composerBg}, D10=${guideDur}, F11 공지=${pinFont}px, D5 복사=${copyActual.actualH}px`;
    });

    if (pageErrors.length) {
      results.push({ number: 0, name: "페이지 오류 없음", ok: false, detail: pageErrors.join(" / ") });
    }
    if (consoleErrors.length) {
      results.push({ number: 0, name: "콘솔 오류 없음", ok: false,
        detail: `콘솔 오류 ${consoleErrors.length}건: ${consoleErrors.slice(0, 3).join(" / ")}` });
    }
    return results;
  } finally {
    await context.close().catch(() => {});
    await stopServer(server.child);
  }
}

const viewportSpecs = process.env.VIEWPORT
  ? [process.env.VIEWPORT]
  : ["360x800", "1440x900"];
const viewports = viewportSpecs.map((spec) => {
  const match = /^(\d+)x(\d+)$/.exec(spec.trim());
  if (!match) throw new Error("VIEWPORT 형식이 다릅니다: " + spec);
  const width = Number(match[1]);
  const height = Number(match[2]);
  return { width, height, touch: width <= 960 };
});

const puppeteer = await loadPuppeteer();
const browser = await puppeteer.launch({
  executablePath: findChrome(),
  headless: process.env.HEADLESS === "0" ? false : true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

let failed = 0;
try {
  for (let index = 0; index < viewports.length; index += 1) {
    const viewport = viewports[index];
    const results = await runViewport(browser, viewport, index);
    for (const result of results.filter((item) => !item.ok && item.number === 0)) {
      console.log(`[${viewport.width}x${viewport.height}] ${result.name}: 실패 — ${result.detail}`);
    }
    const passed = results.filter((result) => result.ok && result.number > 0).length;
    const total = results.filter((result) => result.number > 0).length;
    failed += results.filter((result) => !result.ok).length;
    console.log(`[${viewport.width}x${viewport.height}] 핵심 흐름 ${passed}/${total} 통과`);
  }
} finally {
  await browser.close().catch(() => {});
}

if (failed) {
  console.error(`실패 ${failed}건`);
  process.exitCode = 1;
} else {
  console.log("핵심 흐름 전부 통과");
}
