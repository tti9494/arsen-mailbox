// 새 화면을 진짜 Worker와 D1(로컬)에서 처음부터 끝까지 눌러 본다. 비서 앱은 가짜(문구 속 열쇠로 읽고 쓰는 fetch)다.
// 사용: node test/local-new-ui-browser.mjs [그림 저장 폴더]   그림에는 열쇠가 보이는 화면을 넣지 않는다.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { openChrome, sleep, startServer } from "./chrome-local.mjs";

const out = process.argv[2];
if (out) mkdirSync(out, { recursive: true });
const mask = (text) => String(text).replace(/am[a-z]_[\w-]+/g, "(열쇠)");
const server = await startServer("--images", "--fast", "--synthetic-byok");
const c = await openChrome();
await c.dark(false);
await c.send("Page.addScriptToEvaluateOnNewDocument", { source: `
  window.copied = [];
  try{localStorage.setItem("arsen-mailbox-whats-new",JSON.stringify({seen:[],mutedOn:new Date(Date.now()+324e5).toISOString().slice(0,10),urgentShown:[]}));}catch{}
  if (navigator.clipboard) navigator.clipboard.writeText = async (t) => { if (window.copyBlocked) throw new Error("blocked"); window.copied.push(t); };
  document.execCommand = () => false;
  const real = window.fetch;
  window.fetch = async (u, o) => { const r = await real(u, o); if (!r.ok) console.log("HTTP " + r.status + " " + (o?.method || "GET") + " " + new URL(u, location).pathname + " " + (await r.clone().text()).slice(0, 80)); return r; };` });

const q = JSON.stringify;
const click = async (s) => { await c.until(`!!document.querySelector(${q(s)})`); await c.js(`document.querySelector(${q(s)}).click()`); };
const press = async (text, scope = "body") => {
  const find = `[...document.querySelectorAll(${q(scope)})].flatMap(n=>[...n.querySelectorAll("button,a,summary")]).find(n=>!n.disabled&&n.textContent.trim().startsWith(${q(text)})&&n.getClientRects().length)`;
  await c.until(`!!${find}`);
  await c.js(`${find}.click()`);
};
const type = (s, value) => c.js(`(()=>{const n=document.querySelector(${q(s)});n.focus();n.value=${q(value)};n.setSelectionRange?.(n.value.length,n.value.length);n.dispatchEvent(new Event("input",{bubbles:true}))})()`);
const has = (text) => c.until(`document.body.innerText.includes(${q(text)})`);
const heading = () => c.js(`(document.querySelector("#sheet-root h1") ?? document.querySelector("main h1"))?.innerText ?? ""`);
const issues = [];
/** 넘침, 작은 누름 자리, 이름 없는 단추. */
const AUDIT = `(()=>{const bad=[];const vw=document.documentElement.clientWidth;
  if(document.documentElement.scrollWidth>vw+1)bad.push("가로 넘침 "+document.documentElement.scrollWidth);
  const top=document.querySelector("#sheet-root .sheet-panel")??document.body;
  for(const n of top.querySelectorAll("button,a,summary,input:not([type=checkbox]):not([type=file]),textarea,select")){
    const r=n.getBoundingClientRect();if(!r.width||!r.height||getComputedStyle(n).visibility==="hidden"||n.closest(".visually-hidden,.skip-link,[data-look=ga] .assistant-nav[open]>.side-fold,.msg-row,#support-mailbox"))continue;
    if(r.height<43.5||r.width<43.5)bad.push("작음 "+Math.round(r.width)+"x"+Math.round(r.height)+" "+(n.getAttribute("aria-label")||n.textContent||n.id).trim().slice(0,20));
    if(r.right>vw+1&&!n.closest(".messages-scroll"))bad.push("오른쪽 밖 "+(n.textContent||n.id).trim().slice(0,20));
    if(n.tagName==="BUTTON"&&!(n.getAttribute("aria-label")||n.textContent.trim()))bad.push("이름 없음");}
  return bad})()`;
async function snap(name) {
  for (const [label, w, h, big] of [["폰", 390, 844], ["PC", 1280, 800], ["360", 360, 740], ["큰글자", 390, 844, true]]) {
    await c.size(w, h);
    if (big) await c.js(`document.documentElement.style.fontSize="130%"`);
    await sleep(180);
    for (const bad of await c.js(AUDIT)) issues.push(`${name} ${label}: ${bad}`);
    if (out) await c.shot(`${out}/${label}-밝게-${name}.png`);
    if (big) await c.js(`document.documentElement.style.fontSize=""`);
    if (out && (label === "폰" || label === "PC")) {
      await c.dark(true);
      await sleep(120);
      await c.shot(`${out}/${label}-어둡게-${name}.png`);
      await c.dark(false);
    }
  }
  await c.size(390, 844);
  await sleep(100);
}
const results = [];
async function check(name, work) {
  if (process.env.ONLY_UNTIL && results.some((r) => r.name === process.env.ONLY_UNTIL)) return;
  const from = Date.now();
  try { await work(); results.push({ name, ok: true }); console.log(`됨    ${name} (${((Date.now() - from) / 1000).toFixed(1)}초)`); }
  catch (error) {
    results.push({ name, ok: false });
    console.log(`안 됨 ${name}: ${mask(error.message).slice(0, 400)}`);
    if (out) await c.shot(`${out}/오류-${results.length}.png`).catch(() => {});
  }
}
const bots = new Map();
/** 복사된 문구만 보고 움직이는 가짜 비서. */
async function bot(name, text) {
  const key = /amk_[\w-]+/.exec(text)[0], room = /\/r\/([\w-]+)/.exec(text)[1];
  const headers = { "x-mailbox-key": key, "content-type": "application/json" };
  const it = {
    read: async () => (await fetch(`${server.base}/r/${room}/messages`, { headers })).json(),
    look: async () => (await fetch(`${server.base}/r/${room}/new`, { headers })).json(),
    say: async (body, more = {}) => { const r = await fetch(`${server.base}/r/${room}/send`, { method: "POST", headers, body: JSON.stringify({ text: body, ...more }) }); assert.equal(r.status, 200); return r.json(); },
    status: async () => (await fetch(`${server.base}/r/${room}/messages`, { headers })).status,
  };
  bots.set(name, it);
  return it;
}
/** 앞 시험이 남긴 화면과 상관없이 방에서 다시 시작한다. */
const room = () => patient(() => c.go(roomUrl), `!!document.querySelector("#composer-textarea") && !!document.querySelector(".face-stack .avatar")`);
/** 사람보다 훨씬 빨리 누르다 요청 간격 제한에 걸리면, 화면이 알려 준 시간만큼 쉬고 다시 한다. */
async function patient(act, done) {
  for (let i = 0; ; i++) {
    await act();
    await c.until(`(${done}) || document.body.innerText.includes("요청 간격 제한")`);
    if (await c.js(done)) return;
    assert.ok(i < 3, "요청 간격 제한이 풀리지 않음");
    const wait = Number(/약 (\d+)초/.exec(await c.js("document.body.innerText"))?.[1] ?? 5);
    await sleep((wait + 1) * 1000);
  }
}
const closeAll = async () => {
  for (let i = 0; i < 6 && await c.js(`!!document.querySelector("#sheet-root").childElementCount`); i++) { await c.key("Escape", "Escape", 27); await sleep(150); }
  assert.equal(await c.js(`document.querySelector("#sheet-root").childElementCount`), 0);
};
const lastCopied = () => c.js("window.copied.at(-1)");
const send = async (text) => { await type("#composer-textarea", text); await c.until(`!document.querySelector('.composer-row [type=submit]').disabled`); await c.js(`document.querySelector('.composer-row [type=submit]').click()`); };
let roomUrl, spaceKey;

await check("첫 화면", async () => {
  await c.go(server.base + "/");
  await has("한 방에서 답해요");
  await snap("1첫화면");
});
await check("방 만들기와 열쇠 보관", async () => {
  await press("시작하기");
  await c.until(`!!document.querySelector("#new-room-name")`);
  await snap("2방만들기");
  await press("블로그 글쓰기");
  await type("#signup-invite-code", server.invite);
  await c.js(`document.querySelector("main .check-row input").click()`);
  await press("방 만들기", ".ui-page");
  await c.until(`!!document.querySelector("#save-key-confirm")`);
  assert.equal(await c.js(`/am[skr]_/.test(document.body.innerText+location.href)`), false, "열쇠가 화면이나 주소에 보임");
  await snap("2열쇠보관");
  await click('[aria-label="공간 열쇠 복사"]');
  await sleep(50);
  spaceKey = /ams_[\w-]+/.exec(decodeURIComponent(await c.js("window.copied.at(-1)")))[0];
  await click('[aria-label^="복구 코드"]');
  await sleep(100);
  await c.js(`document.querySelector("#save-key-confirm").click()`);
  await c.js(`[...document.querySelectorAll("main .check-row input")].filter(n=>n.id!=="save-key-confirm"&&!n.checked).forEach(n=>n.click())`);
  await press("다음, 비서 부르기");
  await c.until(`!!document.querySelector("[data-place=cloud]")`);
  roomUrl = await c.js("location.origin+location.pathname");
});
await check("비서 부르기: 어디, 누구, 문구, 기다림", async () => {
  await snap("3갈림길");
  await click("[data-place=cloud]");
  await snap("4비서고르기");
  await click('[data-kind-option="피클"]');
  await snap("5문구복사");
  await patient(() => click("[data-copy-text]"), `!!document.querySelector(".ui-waiting")`);
  await snap("6기다림");
  assert.match(await lastCopied(), /이 열쇠는/);
});
await check("새 글 확인은 도착으로 치지 않고, 읽으면 도착", async () => {
  const pickle = await bot("피클", await lastCopied());
  assert.deepEqual(await pickle.look(), { new: false });
  await sleep(6500);
  assert.match(await heading(), /기다리고/);
  await pickle.read();
  await c.until(`document.querySelector("#sheet-root h1")?.innerText.includes("들어왔어요")`);
  await snap("7도착");
});
await check("첫 부탁과 첫 답", async () => {
  await click("[data-first-ask]");
  await c.until(`!document.querySelector("#sheet-root").childElementCount && document.activeElement.id==="composer-textarea"`);
  assert.match(await c.js(`document.querySelector("#composer-textarea").value`), /@피클/);
  await snap("7첫부탁");
  await send("@피클 이번 주 할 일을 세 가지로 정리해 줘");
  await c.until(`[...document.querySelectorAll(".msg-row")].some(n=>n.innerText.includes("이번 주 할 일"))`);
  const { messages } = await bots.get("피클").read();
  await bots.get("피클").say("이번 주 할 일을 세 가지로 정리했습니다.\n1. 미뤄 둔 답장 보내기\n2. 다음 글 초안 쓰기\n3. 금요일 일정 확인하기", { reply_to: messages.at(-1).id });
  await has("미뤄 둔 답장 보내기");
  await snap("8첫답");
  await c.size(1280, 800);
  assert.ok(await c.js(`[...document.querySelectorAll(".msg-row")].every(n=>{const r=n.getBoundingClientRect(),b=n.querySelector(".msg-bubble").getBoundingClientRect();return n.classList.contains("is-mine")?r.right-b.right<2:n.querySelector(".sender-name").getBoundingClientRect().left-n.querySelector(".msg-col").getBoundingClientRect().left<20})`), "내 글은 오른쪽 끝, 남의 이름은 얼굴 옆");
  await c.size(390, 844);
});
await check("뒤로 가기: 화면 한 장씩, 마지막엔 방으로", async () => {
  await room();
  await click(".workspace-menu-toggle");
  await press("비서 부르기", ".workspace-bottom");
  await click("[data-place=pc]");
  await sleep(100);
  await c.js("history.back()");
  await c.until(`!!document.querySelector("[data-place=pc]")`);
  await c.key("Escape", "Escape", 27);
  await c.until(`!document.querySelector("#sheet-root").childElementCount`);
  assert.equal(await c.js("location.origin+location.pathname"), roomUrl);
});
await check("두 번째 피클: 고르기, 이름 제안, 다른 얼굴", async () => {
  await room();
  await click(".workspace-menu-toggle");
  await snap("16menu");
  await press("비서 부르기", ".workspace-bottom");
  await click("[data-place=cloud]");
  await click('[data-kind-option="피클"]');
  await has("이미 이 방에 있어요");
  await snap("20같은비서");
  await click("[data-same=new]");
  await c.until(`document.querySelector("#add-member-name")?.value==="피클 2"`);
  await snap("20피클2");
  await patient(() => click("[data-copy-text]"), `!!document.querySelector(".ui-waiting")`);
  const text = await lastCopied();
  assert.match(text, /피클 2/);
  await (await bot("피클 2", text)).read();
  await c.until(`document.querySelector("#sheet-root h1")?.innerText.includes("들어왔어요")`);
  await c.until(`!!document.querySelector("#sheet-root .avatar img[src^='data:'], #sheet-root .avatar img[src^='blob:']")`);
  await press("피클 2에게 첫 부탁 하기");
});
await check("@피클은 피클에게만, @목록에서 하나 고르기", async () => {
  await type("#composer-textarea", "");
  await type("#composer-textarea", "@");
  await c.until(`!document.querySelector("#composer-panel").hidden`);
  await snap("21고르기목록");
  await press("피클 2", ".quick-prompts");
  assert.equal((await c.js(`document.querySelector("#composer-textarea").value`)).trim(), "@피클 2");
  assert.equal(await c.js(`document.querySelector("#composer-panel").hidden`), true);
  await send("@피클 하나만 확인");
  await c.until(`document.querySelector("#composer-textarea").value===""`);
  const one = (await bots.get("피클").read()).messages.at(-1), two = (await bots.get("피클 2").read()).messages.at(-1);
  assert.ok(JSON.stringify(one).includes("하나만 확인"));
  const waiting = await c.js(`[...document.querySelectorAll(".msg-row")].at(-1).innerText`);
  assert.ok(!waiting.includes("피클 2"), waiting);
  void two;
});
await check("얼굴을 눌러 이름 바꾸기, 모호한 부름은 고르는 줄", async () => {
  await room();
  await c.until(`[...document.querySelectorAll(".msg-face")].some(n=>n.getAttribute("aria-label")==="피클 프로필 바꾸기")`);
  await c.js(`[...document.querySelectorAll(".msg-face")].find(n=>n.getAttribute("aria-label")==="피클 프로필 바꾸기").click()`);
  await c.until(`!!document.querySelector("#member-rename-input")`);
  await snap("22프로필");
  await type("#member-rename-input", "피클 1");
  await press("저장", ".sheet-body");
  await c.until(`!document.querySelector("#member-rename-input")`);
  await send("@피클 누구에게 갈까");
  await c.until(`!document.querySelector(".who-row").hidden`);
  assert.equal(await c.js(`document.querySelector("#composer-textarea").value`), "@피클 누구에게 갈까");
  await snap("23누구에게");
  await click("[data-who=all]");
  await c.until(`document.querySelector("#composer-textarea").value===""`);
  await has("@피클 1, @피클 2 누구에게 갈까");
});
await check("사진 넣기, 자르기, 캐릭터로 되돌리기", async () => {
  await room();
  await click(".msg-face[aria-label='피클 1 프로필 바꾸기']");
  await c.until(`!!document.querySelector("#member-avatar-file")`);
  await c.js(`(async()=>{const k=document.createElement("canvas");k.width=800;k.height=600;const g=k.getContext("2d");const d=g.createLinearGradient(0,0,800,600);d.addColorStop(0,"#d8703a");d.addColorStop(1,"#3a6fd8");g.fillStyle=d;g.fillRect(0,0,800,600);g.fillStyle="#fff";g.beginPath();g.arc(400,300,160,0,7);g.fill();
    const b=await new Promise(r=>k.toBlob(r,"image/jpeg",.9));const t=new DataTransfer();t.items.add(new File([b],"p.jpg",{type:"image/jpeg"}));const f=document.querySelector("#member-avatar-file");f.files=t.files;f.dispatchEvent(new Event("change",{bubbles:true}))})()`);
  await c.until(`!!document.querySelector(".crop-view")`);
  await c.js(`(()=>{const z=document.querySelector("#avatar-zoom");z.value="1.6";z.dispatchEvent(new Event("input",{bubbles:true}))})()`);
  await snap("24자르기");
  await press("저장", ".sheet-body");
  await c.until(`!document.querySelector("#member-avatar-file")`);
  await c.until(`!!document.querySelector(".msg-face[aria-label^='피클 1'] img[src^='data:'], .msg-face[aria-label^='피클 1'] img[src^='blob:']")`);
  const rev = await c.js(`document.querySelector(".msg-face[aria-label^='피클 1'] img").src.slice(0,30)`);
  await c.js(`document.querySelector(".msg-face[aria-label^='피클 1']").click()`);
  await click("[data-face=default]");
  await press("저장", ".sheet-body");
  await c.until(`!document.querySelector("#member-avatar-file")`);
  await c.until(`!document.querySelector(".msg-face[aria-label^='피클 1'] img").src.startsWith(${q("data:")}) && !document.querySelector(".msg-face[aria-label^='피클 1'] img").src.startsWith("blob:")`, 45000); // 빠르게 누르다 간격 제한에 걸리면 명단을 다시 읽을 때까지
  assert.ok(rev);
});
await check("비서 설정과 새 문구로 다시 연결(새 비서를 만들지 않음)", async () => {
  await room();
  await click(".face-button");
  await c.until(`!!document.querySelector("#sheet-root .sheet-body")`);
  await snap("16people");
  const before = await c.js(`document.querySelector(".face-button").getAttribute("aria-label")`);
  await press("피클 2", "#sheet-root");
  await has("새 문구로 다시 연결");
  await snap("9비서설정");
  await press("새 문구로 다시 연결", "#sheet-root");
  await patient(() => click("[data-copy-text]"), `!!document.querySelector(".ui-waiting")`);
  assert.equal(await bots.get("피클 2").status(), 403);
  await (await bot("피클 2", await lastCopied())).read();
  await c.until(`document.querySelector("#sheet-root h1")?.innerText.includes("들어왔어요")`);
  await closeAll();
  assert.equal(await c.js(`document.querySelector(".face-button").getAttribute("aria-label")`), before);
});
await check("복사가 막힌 사파리 길, 열쇠 따로 보내기, 안 왔어요", async () => {
  await room();
  await c.js("window.copyBlocked=true");
  await click(".workspace-menu-toggle");
  await press("비서 부르기", ".workspace-bottom");
  await click("[data-place=cloud]");
  await click('[data-kind-option="뮤즈"]');
  await snap("14열쇠따로1");
  await patient(() => click("[data-copy-text]"), `!!document.querySelector(".copy-by-hand")`);
  assert.equal(await c.js(`/amk_/.test(document.querySelector(".copy-by-hand").value)`), false, "열쇠 없는 문구여야 함");
  await snap("25직접복사");
  await press("직접 복사했어요");
  await has("따로 넣어 주세요");
  await snap("14열쇠따로2");
  await c.js("window.copyBlocked=false");
  await patient(() => press("열쇠 복사", ".sheet-body"), `!!document.querySelector(".ui-waiting")`);
  assert.match(await lastCopied(), /^amk_[\w-]+$/);
  await c.js(`(()=>{const real=Date.now;Date.now=()=>real()+185000})()`);
  await c.until(`document.querySelector("#sheet-root h1")?.innerText.includes("아직 안 왔어요")`);
  await snap("10안옴");
  await click(".sheet-back");
  await c.until(`!document.querySelector("#sheet-root").childElementCount`);
  await has("아직 안 왔어요");
  await snap("10방안내");
});
/** 화면에 안 보이는 모듈 상태라 힙에서 센다: 메모리에 남은 연결 문구 수. */
async function heldTexts() {
  await c.send("HeapProfiler.collectGarbage");
  const proto = (await c.send("Runtime.evaluate", { expression: "Map.prototype" })).result.result;
  const { objects } = (await c.send("Runtime.queryObjects", { prototypeObjectId: proto.objectId })).result;
  return (await c.send("Runtime.callFunctionOn", { objectId: objects.objectId, returnByValue: true,
    functionDeclaration: "function(){return this.reduce((n,m)=>n+[...m.values()].filter(v=>v&&v.copiedAt&&v.text).length,0)}" })).result.result.value;
}
await check("검수 1: 따로 넣던 열쇠는 다시 열어도 문구에 섞이지 않음", async () => {
  await press("해결하기", "#invite-wait-slot");
  await press("문구 다시 복사", ".sheet-body");
  await has("따로 넣어 주세요");
  const again = await lastCopied();
  assert.match(again, /비밀 입력 칸/);
  assert.equal(/amk_/.test(again), false, "다시 복사한 문구에 열쇠가 들어 있음");
  await press("열쇠 복사", ".sheet-body");
  await c.until(`/^amk_/.test(copied.at(-1))`);
});
await check("검수 2: 안내를 닫으면 열쇠 든 문구를 바로 버림", async () => {
  await closeAll();
  assert.ok(await heldTexts() > 0, "기다리는 문구가 없어 볼 수 없음");
  await click("#invite-wait-slot [aria-label='안내 닫기']");
  assert.equal(await heldTexts(), 0, "닫은 뒤에도 문구가 메모리에 남음");
});
await check("키로 바로 답(합성)", async () => {
  await room();
  await click(".workspace-menu-toggle");
  await press("비서 부르기", ".workspace-bottom");
  await click("[data-place=key]");
  await snap("15키로바로답");
  await click(".sheet-back");
  await click(".sheet-back");
  await c.until(`!document.querySelector("#sheet-root").childElementCount`);
});
await check("초대, 방 만들기, 채팅 설정, 방 설정, 설정", async () => {
  await room();
  await click(".workspace-menu-toggle");
  await press("사람 초대하기", ".workspace-bottom");
  await snap("16invite");
  await closeAll();
  await click(".workspace-menu-toggle");
  await press("채팅 설정", ".workspace-bottom");
  await c.until(`!!document.querySelector("#sheet-root .sheet-body")`);
  await snap("16chat");
  await closeAll();
  await click(".workspace-menu-toggle");
  await press("방 설정", ".workspace-bottom");
  await c.until(`!!document.querySelector("#sheet-root .sheet-body")`);
  await snap("16rset");
  await closeAll();
  await click(".workspace-menu-toggle");
  await press("설정", ".workspace-bottom > .room-nav-item, .workspace-bottom");
  await sleep(500);
  await snap("16set");
});
await check("방 목록과 새 방", async () => {
  await room();
  await click("#rooms-drawer-toggle");
  await sleep(300);
  await snap("12방목록");
  await room(); // 그림을 찍으며 넓은 화면으로 바꾸면 폰 목록은 닫힌다
  await click("#rooms-drawer-toggle");
  await press("새 방", ".rooms-pane");
  await c.until(`!!document.querySelector("#sheet-root .sheet-body")`);
  await snap("13새방");
  await c.key("Escape", "Escape", 27);
});
const owner = async (path, method, body) => {
  const r = await fetch(server.base + "/api/rooms/" + roomUrl.split("/").filter(Boolean).at(-1) + path, { method, headers: { authorization: "Bearer " + spaceKey, "content-type": "application/json" }, body: JSON.stringify(body) });
  assert.equal(r.status, 200, method + " " + path.split("/")[1]);
  return r.json();
};
await check("손님 화면, 공유 초대, 열쇠 없는 주소", async () => {
  await sleep(4000);
  const guest = await owner("/participants", "POST", { name: "손님", kind: "human" });
  await c.send("Page.navigate", { url: "about:blank" });
  await c.go(server.base + new URL(guest.human_link).pathname + new URL(guest.human_link).hash);
  await press("제 방으로 들어가기");
  await c.until(`!!document.querySelector(".guest-shell #composer-textarea")`);
  assert.equal(await c.js("/am[skr]_/.test(location.href+document.body.innerText)"), false);
  assert.equal(await c.js(`document.querySelectorAll(".msg-face").length`), 0, "손님에게는 프로필 바꾸기가 없음");
  await snap("17손님");
  const shared = await owner("/invites", "POST", { max_uses: 2 });
  await c.send("Page.navigate", { url: "about:blank" });
  await c.go(server.base + new URL(shared.link).pathname + new URL(shared.link).hash);
  await c.until(`!!document.querySelector("#invite-join-name")`);
  assert.equal(await c.js(`document.body.innerText.includes("블로그 글쓰기")`), false, "초대 화면에 방 이름이 보임");
  await snap("18공유초대");
});
await check("키보드만으로 시작하기", async () => {
  await c.js("sessionStorage.clear();localStorage.clear()");
  await c.go(server.base + "/");
  await has("한 방에서 답해요");
  let hit = false;
  for (let i = 0; i < 12 && !hit; i++) { await c.key("Tab", "Tab", 9); hit = await c.js(`document.activeElement.textContent.trim()==="시작하기"`); }
  assert.ok(hit, "Tab으로 시작하기에 닿지 않음");
  await c.key("Enter", "Enter", 13, "\r");
  await c.until(`!!document.querySelector("#new-room-name")`);
});
if (issues.length) console.log("살펴볼 곳:\n" + [...new Set(issues)].map((x) => "  " + x).join("\n"));
if (c.logs.length) console.log("요청 실패:\n" + [...new Set(c.logs)].map((x) => "  " + mask(x)).join("\n"));
if (c.errors.length) console.log("화면 오류:\n" + c.errors.map(mask).join("\n"));
assert.equal(c.logs.some((x) => /am[skr]_[\w-]{20}/.test(x)), false, "열쇠가 기록에 남음");
await c.close();
await server.stop();
console.log(`끝: 됨 ${results.filter((r) => r.ok).length} / ${results.length}`);
process.exitCode = results.every((r) => r.ok) && !c.errors.length ? 0 : 1;
