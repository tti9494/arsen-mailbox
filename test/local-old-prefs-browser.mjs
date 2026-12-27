// 예전에 우편함을 쓰던 기기를 흉내 내어, 다시 열었을 때 새 디자인(가, 어둡게)으로 보이는지 본다.
// 사용: node test/local-old-prefs-browser.mjs [그림 폴더] [옛 판 저장소 폴더]   옛 판 폴더를 주면 옛 파일이 남은 브라우저도 본다.
import { mkdirSync } from "node:fs";
import { createServer, request } from "node:http";
import { openChrome, sleep, startServer } from "./chrome-local.mjs";
import { enter, seed } from "./look-seed.mjs";

const out = process.argv[2] || "", oldDir = process.argv[3], q = JSON.stringify;
if (out) mkdirSync(out, { recursive: true });
const PREFS = "arsen.mailbox.v2.chat_prefs", THEME = "arsen.mailbox.v2.theme", LAYOUT = "arsen.mailbox.v2.workspace.";
const KEEP = { fontSize: 17, lineHeight: "relaxed", compact: true, sendKey: "ctrl_enter", chime: false, browserNotify: true };
const old = (change = {}) => ({ [PREFS]: q({ skin: "arsen", accent: "teal", ...KEEP, ...change }) });
const cases = [
  ...["kakao", "imessage", "sunlit", "sky", "workspace", "forest", "lilac"].map((skin) => ["모양 " + skin, old({ skin })]),
  ...["blue", "plum"].map((accent) => ["강조색 " + accent, old({ accent })]),
  ...["system", "light", "paper"].map((theme) => ["밝기 " + theme, { [THEME]: theme }]),
  ["다 섞임", { ...old({ skin: "kakao", accent: "plum" }), [THEME]: "paper" }],
  ["옆 목록 접힘", { ...old(), sidebar: "old" }], ["새 판에서 이어진 접힘", { ...old({ look: "ga", skin: "sky" }), sidebar: "rail" }],
];
const results = [], server = await startServer("--images", "--fast"), chromes = await Promise.all([1, 2, 3, 4].map(() => openChrome())), c = chromes[0];
const check = (name, ok, more = "") => { results.push(ok); console.log(ok ? "됨   " : "안 됨", name, more); };
const seen = (c) => c.js(`(()=>{const d=document.documentElement,s=document.querySelector(".app-shell,[data-sidebar]");return JSON.stringify({look:d.dataset.look,skin:d.dataset.chatSkin,accent:d.dataset.chatAccent,theme:d.dataset.theme??"기기",paper:d.hasAttribute("data-paper"),bg:getComputedStyle(document.body).backgroundColor,side:document.querySelector("[data-sidebar]")?.dataset.sidebar})})()`).then(JSON.parse);
const isGa = (v) => v.look === "ga" && v.skin === "arsen" && v.accent === "teal" && v.theme === "dark" && !v.paper && [undefined, "open"].includes(v.side);
try {
  const s = await seed(server), url = `${server.base}/app/${s.room}/#k=${s.key}`;
  const open = async (c) => { await c.go(server.base + "/help.html").catch(() => {}); await c.go(url); await enter(c); await c.until(`document.querySelectorAll(".msg-row").length>0`); await sleep(500); };
  await Promise.all(chromes.map(async (one) => { await one.dark(false); await one.size(1280, 800); })); await open(c);
  const layout = await c.js(`Object.keys(localStorage).find(k=>k.startsWith(${q(LAYOUT)}))`) ?? "";
  const quiet = { "arsen-mailbox-whats-new": q({ seen: [], mutedOn: new Date(Date.now() + 324e5).toISOString().slice(0, 10), urgentShown: [] }), "arsen-mailbox-trust-notice": "seen" };
  const todo = [...cases]; // 네 브라우저가 나눠 본다
  await Promise.all(chromes.map(async (c) => { for (let one; one = todo.shift();) {
    const [name, set] = one;
    const { sidebar, ...values } = set;
    if (sidebar) values[layout || LAYOUT + "?"] = q(sidebar === "old" ? { sidebarOpen: false } : { sidebar });
    await c.go(server.base + "/help.html").catch(() => {});
    await c.js(`(()=>{localStorage.clear();for(const [k,v] of Object.entries(${q({ ...quiet, ...values })}))localStorage.setItem(k,v)})()`);
    await open(c);
    const v = await seen(c); check(name, isGa(v), q(v));
    if (out) await c.shot(`${out}/${name.replace(/ /g, "-")}.png`);
    if (!["모양 kakao", "강조색 blue", "밝기 light", "밝기 paper", "다 섞임", "옆 목록 접힘"].includes(name)) continue;
    const notice = () => c.js(`document.querySelectorAll(".look-notice").length`);
    const kept = async () => { const p = JSON.parse(await c.js(`localStorage.getItem(${q(PREFS)})`) ?? "{}"); return !values[PREFS] || Object.entries(KEEP).every(([k, x]) => p[k] === x); };
    check(name + ": 안내 한 줄, 글자·보내기·알림 설정 그대로", await notice() === 1 && await kept());
    await c.js(`[...document.querySelectorAll(".look-notice button")][0].click()`); await sleep(400);
    const back = await seen(c), want = JSON.parse(values[PREFS] ?? "{}"), light = ["light", "paper"].includes(values[THEME]);
    const isOld = (v) => v.skin === ({ kakao: "sunlit" }[want.skin] ?? want.skin ?? "arsen") && v.accent === (want.accent ?? "teal") && (v.theme === "light") === light && v.paper === (values[THEME] === "paper") && (v.side === "rail") === !!sidebar;
    check(name + ": 예전 모습으로", isOld(back) && await kept() && await notice() === 0, q(back));
    if (out) await c.shot(`${out}/${name.replace(/ /g, "-")}-예전모습으로.png`);
    await open(c); check(name + ": 다시 열어도 예전 모습 그대로, 안내 없음", isOld(await seen(c)) && await notice() === 0);
    await c.js(`document.querySelector('.rooms-pane [aria-label="설정 열기"]').click()`); await c.until(`!!document.querySelector("#sheet-root [data-look-option=da]")`);
    await c.js(`document.querySelector("#sheet-root [data-look-option=da]").click()`); await sleep(200);
    await open(c); const picked = await seen(c); check(name + ": 직접 고른 다를 덮지 않음", picked.look === "da" && picked.skin === "arsen", q(picked));
    await c.js(`document.querySelector('.rooms-pane [aria-label="설정 열기"]').click()`); await c.until(`!!document.querySelector("#sheet-root .look-back")`);
    if (out && name === "다 섞임") await c.shot(`${out}/설정.png`);
    await c.js(`document.querySelector("#sheet-root .look-back").click()`); await sleep(300); check(name + ": 설정의 예전 모습으로", isOld(await seen(c)));
  } }));
  if (oldDir) { // 같은 주소에서 옛 판을 먼저 열고, 서버만 새 판으로 바꾼다.
    const cwd = process.cwd(); process.chdir(oldDir); const before = await startServer("--images", "--fast"); process.chdir(cwd);
    let target = before.base;
    const proxy = createServer((req, res) => { const u = new URL(target); req.pipe(request({ host: u.hostname, port: u.port, path: req.url, method: req.method, headers: { ...req.headers, host: u.host } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); })); });
    await new Promise((done) => proxy.listen(0, "127.0.0.1", done)); const base = "http://127.0.0.1:" + proxy.address().port;
    const probe = `JSON.stringify([!!document.querySelector('link[href*="look"]'),document.documentElement.dataset.look??"없음",getComputedStyle(document.body).backgroundColor])`;
    await c.go(base + "/"); await sleep(800); const a = await c.js(probe); if (out) await c.shot(`${out}/캐시-옛판.png`);
    target = server.base; await c.go(base + "/app"); await sleep(400); await c.go(base + "/"); await sleep(800); const b = await c.js(probe); if (out) await c.shot(`${out}/캐시-새판.png`);
    check("옛 파일이 남은 브라우저", JSON.parse(a)[1] === "없음" && JSON.parse(b)[0] && JSON.parse(b)[1] === "ga", a + " → " + b);
    proxy.close(); await before.stop();
  }
} finally { await Promise.all(chromes.map((one) => one.close())); await server.stop(); }
console.log(`끝: 됨 ${results.filter(Boolean).length} / ${results.length}`);
