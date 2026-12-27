// 새 화면 시험판. 이 컴퓨터(127.0.0.1)에서만 열리고, 진짜 비서 앱이나 바깥 서버에는 연결하지 않는다.
// 켜기: node test/local-trial.mjs start   끄기: node test/local-trial.mjs stop   (자료까지 지우기: stop --clean)
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const PORT = 18346, BOT_PORT = 18347, INVITE = "sihum";
const home = join(homedir(), ".mailbox-trial");
const pidFile = join(home, "pid"), fixture = join(home, "fixture.json"), self = fileURLToPath(import.meta.url);
const command = process.argv[2];
const running = () => { try { const pid = Number(readFileSync(pidFile, "utf8")); process.kill(pid, 0); return pid; } catch { return 0; } };
const up = async () => { try { return existsSync(fixture) && (await fetch(`http://127.0.0.1:${PORT}/`)).ok && (await fetch(`http://127.0.0.1:${BOT_PORT}/`)).ok; } catch { return false; } };

if (command === "start") {
  if (!running()) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    rmSync(fixture, { force: true });
    const log = openSync(join(home, "log.txt"), "w", 0o600);
    const child = spawn(process.execPath, [self, "run"], { cwd: join(dirname(self), ".."), detached: true, stdio: ["ignore", log, log] });
    writeFileSync(pidFile, String(child.pid), { mode: 0o600 });
    child.unref();
  }
  for (let i = 0; i < 120 && !await up(); i++) await new Promise((done) => setTimeout(done, 250));
  if (!await up()) { console.error("시험판을 켜지 못했습니다. " + join(home, "log.txt") + " 를 봐 주세요."); process.exit(1); }
  console.log(`우편함 시험판  http://127.0.0.1:${PORT}/   (초대 코드: ${INVITE})`);
  console.log(`가짜 비서      http://127.0.0.1:${BOT_PORT}/   (연결 문구를 여기에 붙여 넣으면 비서가 들어와 답합니다)`);
} else if (command === "stop") {
  const pid = running();
  if (pid) process.kill(pid, "SIGTERM");
  for (let i = 0; i < 40 && running(); i++) await new Promise((done) => setTimeout(done, 250));
  rmSync(pidFile, { force: true });
  if (process.argv.includes("--clean")) rmSync(home, { recursive: true, force: true });
  console.log("시험판을 껐습니다.");
} else if (command === "run") {
  const server = spawn(process.execPath, ["test/local-ui-server.mjs", fixture, "--images", "--synthetic-byok",
    `--port=${PORT}`, `--state=${join(home, "data")}`, `--invite=${INVITE}`], { stdio: "inherit" });
  const bots = new Map();
  const answer = (text) => /세 가지|할 일/.test(text) ? "세 가지로 정리했습니다.\n1. 미뤄 둔 답장 보내기\n2. 다음 글 초안 쓰기\n3. 금요일 일정 확인하기"
    : /제목/.test(text) ? "제목 다섯 개를 뽑았습니다.\n1. 처음 쓰는 AI 비서\n2. 비서 셋과 일하는 하루\n3. 메일 대신 방 하나\n4. 부르면 오는 도우미\n5. 오늘 줄인 일 세 가지"
    : "네, 확인했습니다. (시험판의 가짜 비서가 정해 둔 답을 보냅니다)";
  async function tick(bot) {
    const at = `http://127.0.0.1:${PORT}/r/${bot.room}`, headers = { "x-mailbox-key": bot.key, "content-type": "application/json" };
    try {
      const response = await fetch(`${at}/messages`, { headers });
      if (response.status === 403) { bot.state = "열쇠가 바뀌었거나 끊겼습니다. 새 문구를 붙여 넣어 주세요."; clearInterval(bot.timer); return; }
      const { messages = [] } = await response.json();
      bot.state = "방에 들어와 있습니다";
      for (const m of messages) {
        if (m.id <= bot.last) continue;
        bot.last = m.id;
        if (!m.question && !m.reply_needed && !m.text?.includes("@")) continue;
        if (!m.text?.includes("@" + bot.name) && !/@(전체|모두|다들|전원|비서들)/.test(m.text ?? "") && !m.reply_needed) continue;
        await fetch(`${at}/send`, { method: "POST", headers, body: JSON.stringify({ text: answer(m.text), reply_to: m.id }) });
      }
    } catch { bot.state = "잠시 뒤 다시 확인합니다"; }
  }
  const page = createServer((request, response) => {
    if (request.headers.host !== `127.0.0.1:${BOT_PORT}`) { response.writeHead(403).end(); return; }
    const send = (body, type = "text/html; charset=utf-8") => response.writeHead(200, { "content-type": type, "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'none'" }).end(body);
    if (request.method === "GET" && request.url === "/state") return send(JSON.stringify([...bots.values()].map(({ name, state }) => ({ name, state }))), "application/json");
    if (request.method === "POST" && request.url === "/paste" && request.headers.origin === `http://127.0.0.1:${BOT_PORT}`) {
      let text = "";
      request.on("data", (part) => { text += part; if (text.length > 40_000) request.destroy(); });
      request.on("end", () => {
        const key = /amk_[\w-]{20,}/.exec(text)?.[0], waiting = [...bots.values()].find((b) => !b.key);
        const room = /\/r\/([\w-]+)/.exec(text)?.[1], name = /참가자 '([^\n]{1,32})'입니다/.exec(text)?.[1] ?? "비서";
        if (key && room) {
          const old = bots.get(room + name);
          clearInterval(old?.timer);
          const bot = { key, room, name, last: 0, state: "들어가는 중" };
          bot.timer = setInterval(() => void tick(bot), 3000);
          bots.set(room + name, bot);
          void tick(bot);
          return send(JSON.stringify({ say: `${name}: 네, 방에 들어가겠습니다.` }), "application/json");
        }
        if (room) { bots.set(room + name, { room, name, last: 0, state: "비밀 입력 칸에서 열쇠를 기다립니다" }); return send(JSON.stringify({ say: `${name}: 열쇠를 비밀 입력 칸에 넣어 주세요.`, secret: true }), "application/json"); }
        if (key && waiting) { waiting.key = key; waiting.timer = setInterval(() => void tick(waiting), 3000); void tick(waiting); return send(JSON.stringify({ say: `${waiting.name}: 열쇠를 받았습니다. 방에 들어가겠습니다.` }), "application/json"); }
        send(JSON.stringify({ say: "연결 문구가 아닙니다. 우편함에서 ‘연결 문구 복사’를 누른 뒤 붙여 넣어 주세요." }), "application/json");
      });
      return;
    }
    if (request.method !== "GET" || request.url !== "/") { response.writeHead(404).end(); return; }
    send(`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>가짜 비서</title>
<style>body{max-width:560px;margin:40px auto;padding:0 22px;font:16px/1.65 -apple-system,"Apple SD Gothic Neo",sans-serif;background:#FBF9F4;color:#23221F}textarea{width:100%;box-sizing:border-box;height:140px;padding:12px;font:inherit;border:1px solid #8F877A;border-radius:12px;background:#fff}button{margin-top:10px;min-height:50px;padding:0 24px;font:600 1rem inherit;border:0;border-radius:12px;background:#2F5D62;color:#fff}li{padding:4px 0}</style>
<h1>가짜 비서 채팅창</h1><p>진짜 피클이나 뮤즈 대신 쓰는 시험용입니다. 우편함에서 복사한 연결 문구를 붙여 넣고 보내세요. 열쇠를 따로 받으라고 하면 열쇠도 여기에 넣습니다.</p>
<textarea id="t" aria-label="비서에게 보낼 글"></textarea><button id="b">보내기</button><p id="s" role="status"></p><ul id="l"></ul>
<script>const t=document.getElementById("t"),s=document.getElementById("s"),l=document.getElementById("l");document.getElementById("b").onclick=async()=>{const r=await(await fetch("/paste",{method:"POST",body:t.value})).json();t.value="";s.textContent=r.say};
setInterval(async()=>{const a=await(await fetch("/state")).json();l.replaceChildren(...a.map(b=>{const n=document.createElement("li");n.textContent=b.name+" · "+b.state;return n}))},2000)</script></html>`);
  });
  page.listen(BOT_PORT, "127.0.0.1");
  const stop = () => { page.close(); for (const b of bots.values()) clearInterval(b.timer); server.kill("SIGTERM"); };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  server.on("exit", () => process.exit(0));
} else {
  console.error("사용: node test/local-trial.mjs start | stop [--clean]");
  process.exit(2);
}
