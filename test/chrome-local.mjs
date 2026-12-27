// 로컬 시험용 헤드리스 Chrome(새 임시 프로필). 바깥 주소는 모두 막고 127.0.0.1만 연다.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

export async function startServer(...args) {
  const dir = mkdtempSync(join(tmpdir(), "mailbox-ui-")), fixture = join(dir, "fixture.json");
  const child = spawn(process.execPath, ["test/local-ui-server.mjs", fixture, ...args], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((done, fail) => {
    child.stdout.on("data", (text) => String(text).includes("ready") && done());
    child.on("exit", (code) => fail(new Error(`local server exit ${code}`)));
  });
  const { readFileSync } = await import("node:fs");
  return { ...JSON.parse(readFileSync(fixture, "utf8")), stop: async () => {
    const gone = new Promise((done) => child.on("exit", done));
    child.kill("SIGTERM");
    await gone;
    rmSync(dir, { recursive: true, force: true });
  } };
}

export async function openChrome() {
  const dir = mkdtempSync(join(tmpdir(), "mailbox-chrome-")), port = 9300 + Math.floor(Math.random() * 600);
  const chrome = spawn(process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, "--no-first-run", "--hide-scrollbars",
      "--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "about:blank"], { stdio: "ignore" });
  let page;
  for (let i = 0; i < 100 && !page; i++) {
    await sleep(200);
    try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page"); } catch { /* 아직 */ }
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((done) => { ws.onopen = done; });
  let id = 0;
  const waiting = new Map(), errors = [], logs = [];
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.method === "Runtime.exceptionThrown") errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === "Runtime.consoleAPICalled") logs.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  };
  const send = (method, params = {}) => new Promise((done) => { waiting.set(++id, done); ws.send(JSON.stringify({ id, method, params })); });
  await send("Runtime.enable");
  await send("Page.enable");
  const js = async (expression) => {
    const { result } = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(`${result.exceptionDetails.exception?.description}\n${expression}`);
    return result.result.value;
  };
  const until = async (expression, ms = 15000) => {
    for (const from = Date.now(); Date.now() - from < ms; await sleep(100)) { try { if (await js(expression)) return; } catch { /* 이동 중 */ } }
    throw new Error("기다리다 끝남: " + expression);
  };
  const size = (width, height, mobile = width < 700) => send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  const key = async (name, code = name, keyCode = 0, text) => {
    await send("Input.dispatchKeyEvent", { type: "keyDown", key: name, code, windowsVirtualKeyCode: keyCode, text });
    await send("Input.dispatchKeyEvent", { type: "keyUp", key: name, code, windowsVirtualKeyCode: keyCode });
  };
  // 제품은 가입에서 창 없는 브라우저를 거절한다(policy.ts). 그 거절은 따로 시험하고, 화면 시험은 보통 크롬 이름으로 한다.
  const agent = await js("navigator.userAgent");
  await send("Emulation.setUserAgentOverride", { userAgent: agent.replace("HeadlessChrome", "Chrome") });
  await send("Emulation.setFocusEmulationEnabled", { enabled: true }); // 창에 초점이 없으면 제품이 새 글 확인을 쉰다
  await size(390, 844);
  return { send, js, until, size, key, errors, logs,
    go: async (url) => { await send("Page.navigate", { url }); await until("document.readyState==='complete' && !!document.querySelector('#app-root')?.childElementCount"); },
    dark: (on) => send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: on ? "dark" : "light" }] }),
    shot: async (file) => writeFileSync(file, Buffer.from((await send("Page.captureScreenshot")).result.data, "base64")),
    close: async () => { ws.close(); chrome.kill(); await sleep(500); rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } };
}
