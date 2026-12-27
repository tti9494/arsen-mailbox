// 내 공간(모아보기, 3D 크게 보기, 꾸미기, 코드 주고받기)을 진짜 Worker와 D1(로컬)에서 눌러 본다. 1분 안팎.
// 사용: node test/local-my-space-browser.mjs [그림 저장 폴더]
import assert from "node:assert/strict";
import { mkdirSync, readdirSync } from "node:fs";
import { openChrome, sleep, startServer } from "./chrome-local.mjs";

const out = process.argv[2], q = JSON.stringify;
if (out) mkdirSync(out, { recursive: true });
const server = await startServer("--images", "--fast"), c = await openChrome();
await c.dark(false);
await c.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.copied=[];try{localStorage.setItem("arsen-mailbox-whats-new",JSON.stringify({seen:[],mutedOn:new Date(Date.now()+324e5).toISOString().slice(0,10),urgentShown:[]}));}catch{}if (navigator.clipboard) navigator.clipboard.writeText =async(t)=>{window.copied.push(t)};` });
const ask = async (path, key, method = "GET", body, status = 200) => {
  const r = await fetch(server.base + path, { method, headers: { "content-type": "application/json", ...(key ? key.startsWith("ams_") ? { authorization: "Bearer " + key } : { "x-mailbox-key": key } : {}) }, body: body && q(body) });
  assert.equal(r.status, status, `${method} ${path.split("/").slice(0, 3).join("/")}`);
  return r.json();
};
const newSpace = () => ask("/api/spaces", null, "POST", { invite: server.invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX" });
const mine = await newSpace(), other = await newSpace();
const room = (await ask("/api/rooms", mine.key, "POST", { name: "글쓰기 방" })).room_id;
const second = (await ask("/api/rooms", mine.key, "POST", { name: "가게 방" })).room_id;
const theirs = (await ask("/api/rooms", other.key, "POST", { name: "남의 방" })).room_id;
for (const [name, ai_type] of [["피클", "pickle"], ["뮤즈", "muse"], ["클로드", "claude"]]) await ask(`/api/rooms/${room}/participants`, mine.key, "POST", { name, kind: "assistant", ai_type });
const guest = await ask(`/api/rooms/${room}/participants`, mine.key, "POST", { name: "손님", kind: "human" });
const scene = (id, key) => ask(`/api/rooms/${id}/room_scene`, key);

const click = async (s) => { await c.until(`!!document.querySelector(${q(s)})`); await c.js(`document.querySelector(${q(s)}).click()`); };
const press = async (text, scope = "#sheet-root") => {
  const find = `[...document.querySelectorAll(${q(scope)})].flatMap(n=>[...n.querySelectorAll("button,a,summary")]).find(n=>n.textContent.trim().startsWith(${q(text)})&&n.getClientRects().length)`;
  await c.until(`!!${find}`);
  await c.js(`${find}.click()`);
};
const title = (text) => c.until(`document.querySelector("#sheet-root h1")?.innerText===${q(text)}`);
const open = async (id, key, path = "app") => {
  await c.send("Page.navigate", { url: "about:blank" });
  await sleep(100);
  await c.js("1");
  await c.go(`${server.base}/${path}/${id}/#k=${key}`);
  await c.until(`!!document.querySelector("#composer-textarea") || [...document.querySelectorAll("button")].some(n=>/들어가기$/.test(n.textContent.trim()))`);
  await c.until(`(()=>{if(document.querySelector("[data-open-spaces]"))return true;const n=[...document.querySelectorAll("button")].find(n=>!n.disabled&&/들어가기$/.test(n.textContent.trim()));n?.click();return Boolean(n)})()`);
  await c.until(`!!document.querySelector("[data-open-spaces]") && !!document.querySelector(".face-stack .avatar")`);
};
const shot = async (name) => { if (out) { await sleep(350); await c.shot(`${out}/${name}.png`); } };
const chatOnly = `!document.querySelector("#sheet-root").childElementCount && !document.querySelector(".office-stage") && !!document.querySelector("#composer-textarea")?.getClientRects().length`;
const live = `(()=>{const n=document.querySelector(".room-space-entry.studio-expanded canvas[data-live]");try{return JSON.parse(n.dataset.live).ready===true}catch{return false}})()`;
const results = [];
async function check(name, work) {
  const from = Date.now();
  try { await work(); results.push(true); console.log(`됨    ${name} (${((Date.now() - from) / 1000).toFixed(1)}초)`); }
  catch (error) { results.push(false); console.log(`안 됨 ${name}: ${error.message.replace(/am[a-z]_[\w-]+/g, "(열쇠)").slice(0, 400)}`); if (out) await c.shot(`${out}/오류-${results.length}.png`).catch(() => {}); }
}
const themes = readdirSync("public/space/themes").filter((name) => name.endsWith(".json")).length;

for (const [label, w, h] of [["PC", 1280, 800], ["폰", 390, 844], ["360", 360, 740]]) await check(`${label}: 한 번에 모아보기, 한 번 더 3D 전체 화면, Esc와 닫기로 대화에`, async () => {
  await c.size(w, h);
  if (w < 700) await c.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await open(room, mine.key);
  assert.equal(await c.js(`[...document.querySelectorAll(".space-button")].filter(n=>getComputedStyle(n).display!=="none").every(n=>{const r=n.getBoundingClientRect();return r.width>=43.5&&r.height>=43.5&&r.right<=innerWidth})`), true);
  assert.match(await c.js(`document.querySelector(".empty-state").innerText`), /^첫 부탁을 해 보세요/);
  assert.equal(await c.js(`document.querySelector(".empty-state").innerText.includes("null")||document.body.innerText.includes("아직 비서가 없어요")`), false);
  await shot(`${label}-1대화방`);
  await click("[data-open-spaces]");
  await title("내 공간");
  assert.equal(await c.js(`document.querySelectorAll("[data-spaces=rooms] .space-card").length`), 1, "보고 있는 방은 큰 그림에, 나머지 한 곳은 아래에");
  assert.match(await c.js(`document.querySelector(".space-now").innerText`), /이 방에서 쓰는 중/);
  assert.equal(await c.js(`document.querySelectorAll(".space-strip .space-pick").length`), themes, "만들어 둔 테마 개수");
  assert.ok(await c.js(`document.documentElement.scrollWidth<=innerWidth`));
  await c.until(`[...document.querySelectorAll("#sheet-root img")].every(n=>n.complete&&n.naturalWidth)`);
  await shot(`${label}-2모아보기`);
  await press("들어가기");
  await c.until(live, 25000);
  await sleep(700);
  await shot(`${label}-3크게보기`);
  await c.key("Escape", "Escape", 27);
  await c.until(chatOnly);
  await click("[data-full-space]");
  await c.until(live, 25000);
  await press("닫기", ".room-space-entry").catch(() => press("전체화면 닫기", ".room-space-entry"));
  await c.until(chatOnly);
  await c.send("Emulation.setTouchEmulationEnabled", { enabled: false });
});
await check("안내 띠: 폰에서 두 줄, 접으면 기억하고 메뉴에서 다시 보기", async () => {
  const top = `document.querySelector(".chat-pane > .trust-strip")`, inMenu = `document.querySelector(".workspace-bottom .trust-strip")`;
  for (const [w, h] of [[360, 740], [1280, 800]]) {
    await c.size(w, h);
    await c.js(`localStorage.removeItem("arsen-mailbox-trust-notice")`);
    await open(room, mine.key);
    assert.ok(await c.js(`(()=>{const n=${top}.querySelector("span:not(.chip):not([hidden])"),r=document.createRange();r.selectNodeContents(n);return new Set([...r.getClientRects()].map(x=>Math.round(x.top))).size})()`) <= 2, "안내가 두 줄을 넘음");
    if (w === 360) await shot("360-1안내띠");
    await c.js(`${top}.querySelector("button").click()`);
    await c.until(`!${top} && !!${inMenu}`);
    await open(room, mine.key);
    await c.until(`!${top} && !!${inMenu}`);
    await shot(`${w === 360 ? "360" : "PC"}-1안내접은뒤`);
    await click(".workspace-menu-toggle");
    await c.js(`${inMenu}.querySelector("button").click()`);
    assert.ok(await c.js(`${inMenu}.getClientRects().length>0&&${inMenu}.innerText.includes("참가자가 제공한 자료")`), "메뉴에서 다시 보이지 않음");
  }
  await c.size(360, 740);
});
await check("다른 방 공간을 크게 보고 닫으면 보던 방으로", async () => {
  await c.size(1280, 800);
  await open(room, mine.key);
  await click("[data-open-spaces]");
  await click(`[data-spaces=rooms] .space-card .space-full`);
  await c.until(live, 25000);
  assert.ok((await c.js("location.pathname")).includes(second));
  await c.key("Escape", "Escape", 27);
  await c.until(`location.pathname.includes(${q(room)}) && ${chatOnly}`);
});
let code;
await check("복사해서 꾸미고 저장, 새로 고침 뒤 유지, 되돌리기", async () => {
  await click("[data-open-spaces]");
  await press("내 비서방 만들기");
  await title("어떻게 시작할까요?");
  await shot("PC-4만들기");
  await click("[data-make=copy]");
  await click("[data-copy=pink-pastel]");
  await title("미리 보기");
  await c.until(`!document.querySelector(".space-canvas").hidden`);
  await shot("PC-5꾸미기");
  await press("네온 벽");
  await c.js(`(()=>{const n=document.querySelector(".space-swatch input");n.value="#224466";n.dispatchEvent(new Event("input",{bubbles:true}))})()`);
  await c.js(`(()=>{const n=document.querySelector("#space-name");n.value="밤 작업실";n.dispatchEvent(new Event("input",{bubbles:true}))})()`);
  await sleep(300);
  await shot("PC-6꾸민뒤");
  await press("저장");
  await c.until(`document.querySelector("#sheet-root").innerText.includes("내 공간에 저장했습니다")`);
  let { spaces } = await ask("/api/custom-spaces", mine.key);
  assert.deepEqual([spaces.length, spaces[0].name, spaces[0].code.props, spaces[0].code.floor.oak], [1, "밤 작업실", "neon", "#224466"]);
  await open(room, mine.key);
  await click("[data-open-spaces]");
  await c.until(`document.querySelector(".space-strip")?.innerText.includes("밤 작업실")`);
  await press("밤 작업실", ".space-strip");
  await press("다른 방에 쓰기");
  await title("밤 작업실");
  await click('[aria-label="글쓰기 방 방에 쓰기"]');
  await c.until(`document.querySelector("#sheet-root").innerText.includes("공간을 적용했습니다")`);
  assert.equal((await scene(room, mine.key)).custom.name, "밤 작업실");
  await c.until(`(()=>{const p=[...document.querySelectorAll("#sheet-root img.space-picture")];return p.length&&p.every(i=>i.naturalWidth>0)})()`);
  await shot("PC-7공간하나");
  await press("꾸미기");
  await title("꾸미기");
  await press("나무숲");
  await press("저장");
  await c.until(`document.querySelector("#sheet-root").innerText.includes("내 공간에 저장했습니다")`);
  await press("앞에 저장한 모습으로");
  await c.until(`document.querySelector("#sheet-root").innerText.includes("되돌렸습니다")`);
  assert.equal((await scene(room, mine.key)).custom.code.props, "neon");
  await press("블록");
  await c.key("Escape", "Escape", 27);
  await c.until(`document.querySelector("#sheet-root").innerText.includes("한 번 더 뒤로")`);
  await c.key("Escape", "Escape", 27);
  await title("밤 작업실");
  await press("공간 코드 복사");
  await c.until("window.copied.length>0");
  code = await c.js("window.copied.at(-1)");
  assert.ok(!/글쓰기|피클|am[skr]_|밤 작업실/.test(code), "코드에 이름이나 열쇠가 들어감");
});
await check("방에서 꾸민 공간이 3D 전체 화면에 나옴", async () => {
  await open(room, mine.key);
  await click("[data-full-space]");
  await c.until(`${live} && JSON.parse(document.querySelector("canvas[data-live]").dataset.live).scene==="neon"`, 25000);
  await sleep(700);
  await shot("PC-8내공간크게");
  await c.key("Escape", "Escape", 27);
  await c.until(chatOnly);
});
await check("AI 부탁 문구", async () => {
  await click("[data-open-spaces]");
  await press("내 비서방 만들기");
  await click("[data-make=ask]");
  await c.js(`document.querySelector("#space-wish").value="비 오는 밤 서재"`);
  await click("[data-copy-request]");
  await c.until("window.copied.length>0");
  const text = await c.js("window.copied.at(-1)");
  assert.match(text, /비 오는 밤 서재/);
  assert.match(text, /"format": "arsen-space"/);
  assert.ok(!/글쓰기 방|am[skr]_/.test(text));
  await shot("PC-9부탁");
});
await check("남의 계정: 나쁜 코드는 거절, 좋은 코드는 같은 모습", async () => {
  await c.size(390, 844);
  await c.js("sessionStorage.clear();localStorage.clear()");
  await open(theirs, other.key);
  await click("[data-open-spaces]");
  await press("내 비서방 만들기");
  await shot("폰-4만들기");
  await click("[data-make=paste]");
  const good = JSON.parse(code);
  const put = async (text) => { await c.js(`document.querySelector("#space-code").value=${q(text)}`); await press("확인하고"); };
  for (const [bad, where] of [["<script>window.hacked=1</script>", "보이지 않습니다"], [q({ ...good, script: "window.hacked=1" }), "script"], [q({ ...good, back: "url(https://example.com/x.png)" }), "back"],
    [q({ ...good, light: [1, 1, 99999] }), "light"], [q({ ...good, palette: undefined }), "palette"], [q({ ...good, version: 9 }), "version"]]) {
    await put(bad);
    await c.until(`document.querySelector("#sheet-root [role=alert]").innerText.includes(${q(where)})`);
  }
  await shot("폰-5나쁜코드");
  assert.equal(await c.js("window.hacked"), undefined);
  assert.equal((await ask("/api/custom-spaces", other.key)).spaces.length, 0);
  assert.equal((await scene(theirs, other.key)).room_scene, "gureumsongi-study");
  await put("여기 있습니다!\n```json\n" + code + "\n```");
  await title("미리 보기");
  await shot("폰-6미리보기");
  await press("저장");
  await c.until(`document.querySelector("#sheet-root").innerText.includes("내 공간에 저장했습니다")`);
  assert.deepEqual((await ask("/api/custom-spaces", other.key)).spaces[0].code, good);
});
await check("손님은 보기만, 서버도 거절", async () => {
  await c.js("sessionStorage.clear();localStorage.clear()");
  await open(room, guest.key, "r");
  await click("[data-open-spaces]");
  await title("내 공간");
  const text = await c.js(`document.querySelector("#sheet-root").innerText`);
  assert.ok(!/꾸미기$|내 비서방 만들기|밤 작업실|null/m.test(text), "손님에게 고치기나 이름이 보임");
  await c.until(`(()=>{const p=[...document.querySelectorAll("#sheet-root img.space-picture")];return p.length&&p.every(i=>i.naturalWidth>0)})()`);
  await shot("폰-7손님");
  const own = (await ask("/api/custom-spaces", mine.key)).spaces[0];
  for (const [path, method, body] of [["/api/custom-spaces", "GET"], ["/api/custom-spaces", "POST", { name: "x", code: JSON.parse(code) }], [`/api/custom-spaces/${own.id}`, "PATCH", { undo: true, revision: own.revision }],
    [`/api/rooms/${room}/room_scene`, "PATCH", { product_id: "pink-pastel", version: "1.0.0", expected_scene: "my-" + own.id }]]) {
    const r = await fetch(server.base + path, { method, headers: { "x-mailbox-key": guest.key, "content-type": "application/json" }, body: body && q(body) });
    assert.ok([401, 403].includes(r.status), `${method} ${r.status}`);
  }
  assert.equal((await scene(room, mine.key)).room_scene, "my-" + own.id);
});
if (c.errors.length) console.log("화면 오류:\n" + c.errors.join("\n").slice(0, 1500));
await c.close();
await server.stop();
console.log(`끝: 됨 ${results.filter(Boolean).length} / ${results.length}`);
process.exitCode = results.every(Boolean) && !c.errors.length ? 0 : 1;
