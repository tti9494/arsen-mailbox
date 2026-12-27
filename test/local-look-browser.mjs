// 새 디자인을 진짜 Worker와 D1(로컬)에서 눌러 보고 잰다: 테마 셋 × 밝게·어둡게 × PC·폰 360의 대비, 넘침, 누름 자리, 죽은 단추, 쓰던 글.
// 사용: node test/local-look-browser.mjs [그림 저장 폴더] [화면1|화면2|동작|단추|단추1~단추6]   나눠 함께 돌릴 수 있다.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { openChrome, sleep, startServer } from "./chrome-local.mjs";
import { enter, seed } from "./look-seed.mjs";

const out = process.argv[2] || "", part = process.argv[3], q = JSON.stringify;
if (out) mkdirSync(out, { recursive: true });
const server = await startServer("--images", "--fast", "--synthetic-byok"), c = await openChrome();
await c.dark(false);
await c.send("Page.addScriptToEvaluateOnNewDocument", { source: `window.copied=[];try{localStorage.setItem("arsen.mailbox.v2.look_moved","{}");if(!localStorage.getItem("arsen.mailbox.v2.theme"))localStorage.setItem("arsen.mailbox.v2.theme","system");localStorage.setItem("arsen-mailbox-whats-new",JSON.stringify({seen:[],mutedOn:new Date(Date.now()+324e5).toISOString().slice(0,10),urgentShown:[]}))}catch{}
  if(navigator.clipboard)navigator.clipboard.writeText=async t=>{window.copied.push(t)};window.open=()=>null;` });
const s = await seed(server);
const click = async (sel) => { await c.until(`!!document.querySelector(${q(sel)})`); await c.js(`document.querySelector(${q(sel)}).click()`); };
const press = async (text, scope = "body") => {
  const find = `[...document.querySelectorAll(${q(scope)})].flatMap(n=>[...n.querySelectorAll("button,a,summary")]).find(n=>!n.disabled&&n.textContent.trim().startsWith(${q(text)})&&n.getClientRects().length)`;
  await c.until(`!!${find}`); await c.js(`${find}.click()`);
};
const room = async (id = s.room, key = s.key, path = "app") => {
  await c.go(server.base + "/help.html").catch(() => {});
  await c.go(`${server.base}/${path}/${id}/#k=${key}`);
  await enter(c);
  await c.until(`document.querySelectorAll(".msg-row").length>0 && !!document.querySelector(".face-stack .avatar")`);
};
const closeSheets = async () => { for (let i = 0; i < 6 && await c.js(`!!document.querySelector("#sheet-root").childElementCount`); i++) { await c.key("Escape", "Escape", 27); await sleep(120); } };
const look = (id) => c.js(`(()=>{const k="arsen.mailbox.v2.chat_prefs",p=JSON.parse(localStorage.getItem(k)||"{}");localStorage.setItem(k,JSON.stringify({...p,look:${q(id)}}));document.documentElement.dataset.look=${q(id)}})()`);

/** 보이는 글씨마다 실제 바탕색과의 대비를 잰다. 그림 위 글씨만 뺀다. 입력칸 안내 글씨와 꺼진 단추도 잰다. */
const MEASURE = `(()=>{if(!window.still){window.still=new CSSStyleSheet();window.still.replaceSync("*,*::before,*::after{transition:none!important}");document.adoptedStyleSheets=[...document.adoptedStyleSheets,window.still]}const bad=[],x=Object.assign(document.createElement("canvas"),{width:1,height:1}).getContext("2d",{willReadFrequently:true});
  const memo=new Map(),rgba=v=>{if(!memo.has(v)){x.clearRect(0,0,1,1);x.fillStyle="#000";x.fillStyle=v;x.fillRect(0,0,1,1);const d=x.getImageData(0,0,1,1).data;memo.set(v,[d[0],d[1],d[2],d[3]/255])}return memo.get(v)};
  const over=(a,b)=>[0,1,2].map(i=>a[i]*a[3]+b[i]*(1-a[3])).concat(1);
  const lum=a=>{const f=v=>{v/=255;return v<=.03928?v/12.92:((v+.055)/1.055)**2.4};return .2126*f(a[0])+.7152*f(a[1])+.0722*f(a[2])};
  const top=document.querySelector("#sheet-root .sheet-panel")??document.querySelector("dialog[open]")??document.body,vw=document.documentElement.clientWidth;
  if(document.documentElement.scrollWidth>vw+1)bad.push("넘침 "+document.documentElement.scrollWidth);
  let texts=0;const walk=document.createTreeWalker(top,NodeFilter.SHOW_TEXT);
  for(let t;t=walk.nextNode();){const word=t.data.trim(),n=t.parentElement;if(!word||!n||n.closest("script,style,option,.visually-hidden,.sr-only,[hidden],.room-space-entry canvas"))continue;
    const r=document.createRange();r.selectNodeContents(t);const b=r.getBoundingClientRect(),cs=getComputedStyle(n);
    if(b.width<3||b.height<3||cs.visibility==="hidden"||b.bottom<0||b.top>innerHeight*3)continue;
    let op=1,clip=false,img=false;const stack=[];for(let e=n;e;e=e.parentElement){const k=getComputedStyle(e);op*=Number(k.opacity);if(k.clipPath.startsWith("inset(50%"))clip=true;if(k.backgroundImage!=="none"&&!stack.some(v=>v[3]===1))img=true;stack.push(rgba(k.backgroundColor));}
    if(clip||img||op<.05)continue;
    let bg=[255,255,255,1];for(const v of stack.reverse())bg=over(v,bg);
    const f=rgba(cs.color),fg=over([f[0],f[1],f[2],f[3]*op],bg),a=lum(fg),d=lum(bg),ratio=(Math.max(a,d)+.05)/(Math.min(a,d)+.05);texts++;
    if(ratio<4.495)bad.push("대비 "+ratio.toFixed(2)+" "+word.slice(0,16)+" <"+(n.className||n.tagName).toString().slice(0,30)+">");
    if(b.right>vw+1&&!n.closest(".messages-scroll,.face-row,.space-strip,pre")&&cs.textOverflow!=="ellipsis"&&getComputedStyle(n.parentElement).textOverflow!=="ellipsis"&&cs.overflow!=="hidden")bad.push("밖 "+word.slice(0,16));}
  for(const n of top.querySelectorAll("input[placeholder],textarea[placeholder]")){if(n.value||!n.placeholder||!n.getClientRects().length||getComputedStyle(n).visibility==="hidden")continue;
    let bg=[255,255,255,1],op=Number(getComputedStyle(n,"::placeholder").opacity);const stack=[];for(let e=n;e;e=e.parentElement){const k=getComputedStyle(e);op*=Number(k.opacity);stack.push(rgba(k.backgroundColor))}for(const v of stack.reverse())bg=over(v,bg);
    const f=rgba(getComputedStyle(n,"::placeholder").color),a=lum(over([f[0],f[1],f[2],f[3]*op],bg)),d=lum(bg),ratio=(Math.max(a,d)+.05)/(Math.min(a,d)+.05);texts++;
    if(ratio<4.495)bad.push("대비 "+ratio.toFixed(2)+" "+n.placeholder.slice(0,16)+" <안내 글씨>");}
  for(const n of top.querySelectorAll("button,a,summary,input:not([type=checkbox]):not([type=radio]):not([type=file]),textarea,select")){const r=n.getBoundingClientRect();
    if(!r.width||!r.height||getComputedStyle(n).visibility==="hidden"||n.closest(".visually-hidden,.skip-link,[data-look=ga] .assistant-nav[open]>.side-fold,#support-mailbox,.msg-row,p,li"))continue;
    if(r.height<43.5||r.width<43.5)bad.push("작음 "+Math.round(r.width)+"x"+Math.round(r.height)+" "+(n.getAttribute("aria-label")||n.textContent||n.id).trim().slice(0,18));
    if(n.tagName==="BUTTON"&&!(n.getAttribute("aria-label")||n.textContent.trim()))bad.push("이름 없음");}
  return {bad:[...new Set(bad)],texts}})()`;
const issues = new Map(); let measured = 0, screens = 0;
async function measure(name, sizes = [["PC", 1280, 800], ["360", 360, 740]], pictures = true) {
  for (const [label, w, h] of sizes) {
    await c.size(w, h);
    for (const id of ["ga", "na", "da"]) for (const dark of [false, true]) {
      await look(id); await c.dark(dark); await sleep(90);
      const { bad, texts } = await c.js(MEASURE);
      measured += texts; screens++;
      for (const line of bad) { const k = `${name} ${label}: ${line.replace(/대비 [\d.]+ /, "대비 ")}`; issues.set(k, [...(issues.get(k) ?? []), `${id}${dark ? "어" : "밝"}${/대비 ([\d.]+)/.exec(line)?.[1] ?? ""}`]); }
      if (out && pictures) await c.shot(`${out}/${name}-${label}-${id}-${dark ? "어둡게" : "밝게"}.png`);
    }
  }
  await c.dark(false); await look("ga");
}
const results = [];
async function check(name, work) {
  const from = Date.now();
  try { await work(); results.push(true); console.log(`됨    ${name} (${((Date.now() - from) / 1000).toFixed(1)}초)`); }
  catch (error) { results.push(false); console.log(`안 됨 ${name}: ${error.message.replace(/am[a-z]_[\w-]+/g, "(열쇠)").slice(0, 500)}`); if (out) await c.shot(`${out}/오류-${part}-${results.length}.png`).catch(() => {}); }
}

const has = (name) => !part || part === name;
if (has("화면1") || has("화면2")) {
  await c.size(1280, 800);
  if (has("화면1")) await check("화면: 첫 화면, 시작, 열쇠로 열기, 로그인", async () => {
    await c.go(server.base + "/"); await measure("첫화면");
    await press("시작하기"); await sleep(200); await measure("시작", undefined, false);
    await c.go(server.base + "/"); await press("쓰던 방 열기"); await sleep(200); await measure("쓰던방", undefined, false);
    await c.go(server.base + "/"); await press("계정으로 로그인"); await sleep(200); await measure("로그인", undefined, false);
  });
  if (has("화면1")) await check("화면: 대화방과 방 메뉴, 소식·의견, @ 칸", async () => {
    await c.size(1280, 800); await room(); await sleep(600); await measure("대화방");
    await c.js(`document.querySelector("#messages-scroll-box").scrollTop=0`); await measure("대화방위", undefined, false);
    await c.size(1280, 800); await click(".workspace-menu-toggle"); await measure("방메뉴"); await click(".workspace-menu-toggle");
    await c.size(1280, 800); await click("[aria-controls=side-more]"); await measure("소식의견", [["PC", 1280, 800]]); await click("[aria-controls=side-more]");
    await click(".composer-mention"); await measure("부르기칸"); await click(".composer-mention");
    await c.js(`document.querySelector("[data-message-action^=menu-]").click()`); await sleep(300); await press("공지로 올리기"); await c.until(`!!document.querySelector(".chat-pin")`); await c.key("Escape", "Escape", 27); await measure("공지");
    assert.equal(await c.js(`document.querySelector(".chat-pin-head").getBoundingClientRect().top>=document.querySelector(".chat-pane > .pane-topbar").getBoundingClientRect().bottom`), true, "공지 줄이 머리줄에 잘림");
  });
  const sheet = async (name, open) => { await c.size(1280, 800); await open(); await sleep(450); await measure(name); await closeSheets(); };
  if (has("화면1")) await check("화면: 설정과 공간", async () => {
    await sheet("설정", async () => { await click('.rooms-pane [aria-label="설정 열기"]'); await c.js(`document.querySelectorAll("#sheet-root details").forEach(n=>n.open=true)`); });
    await sheet("공간", async () => { await click("[data-open-spaces]"); await c.until(`!!document.querySelector(".space-pick")`); await c.js(`document.querySelectorAll("#sheet-root details").forEach(n=>n.open=true)`); });
    await sheet("다른방에쓰기", async () => { await click("[data-open-spaces]"); await press("다른 방에 쓰기", "#sheet-root"); });
    await sheet("꾸미기", async () => { await click("[data-open-spaces]"); await press("꾸미기", "#sheet-root"); await c.until(`!!document.querySelector("#space-name")`); });
    await sheet("비서방만들기", async () => { await click("[data-open-spaces]"); await press("내 비서방 만들기", "#sheet-root"); });
  });
  if (has("화면2")) { await c.size(1280, 800); await room(); }
  if (has("화면2")) await check("화면: 비서, 사람, 방", async () => {
    await sheet("비서하나", () => c.js(`document.querySelector(".assistant-shortcut").click()`));
    await sheet("프로필", () => c.js(`document.querySelector(".msg-face").click()`));
    await sheet("비서부르기", () => click(".rooms-pane [data-connect]"));
    await sheet("참가자", () => click(".face-button"));
    await sheet("새방", () => press("새 방", ".rooms-pane"));
    await sheet("사람초대", async () => { await click(".workspace-menu-toggle"); await press("사람 초대하기", ".workspace-bottom"); });
    await sheet("방설정", async () => { await click(".workspace-menu-toggle"); await press("방 설정", ".workspace-bottom"); });
    await sheet("새소식", () => c.js(`[...document.querySelectorAll(".rooms-pane button")].find(n=>/새 소식/.test(n.textContent)).click()`));
  });
  if (has("화면2")) await check("화면: 공간 설정, 손님, 빈 방, 예전 색", async () => {
    await c.size(1280, 800); await c.js(`document.querySelector(".side-foot [data-room-guide-anchor=keys]").click()`); await sleep(500); await measure("공간설정");
    await room(s.room, s.guest.key, "r"); await sleep(300); await measure("손님");
    await c.js("sessionStorage.clear()"); await c.size(1280, 800); await room();
    for (const skin of ["sunlit", "sky", "workspace", "forest", "lilac"]) {
      await c.js(`document.documentElement.dataset.chatSkin=${q(skin)}`); await measure("예전-" + skin, undefined, skin === "sunlit");
    }
    await c.js(`document.documentElement.dataset.chatSkin="arsen";document.documentElement.setAttribute("data-paper","");document.documentElement.dataset.theme="light"`);
    await measure("예전-밝은종이");
  });
  console.log(`잰 화면 ${screens}장, 글씨 ${measured}곳, 어긋난 곳 ${issues.size}`);
  for (const [k, v] of issues) console.log(` - ${k} [${v.join(" ")}]`);
}
if (has("동작")) {
  await check("테마: 누르면 바로 바뀌고, 쓰던 글과 고른 것이 남음", async () => {
    await c.size(1280, 800); await room();
    await c.js(`(()=>{const n=document.querySelector("#composer-textarea");n.focus();n.value="쓰던 글입니다";n.dispatchEvent(new Event("input",{bubbles:true}))})()`);
    const seen = new Set();
    for (const id of ["na", "da", "ga", "na"]) {
      await click('.rooms-pane [aria-label="설정 열기"]'); await click(`[data-look-option=${id}]`);
      assert.equal(await c.js(`document.querySelector("[data-look-option=${id}]").getAttribute("aria-pressed")`), "true");
      await closeSheets();
      assert.equal(await c.js(`document.querySelector("#composer-textarea").value`), "쓰던 글입니다");
      seen.add(await c.js(`(()=>{const a=getComputedStyle(document.querySelector(".msg-row.is-mine .msg-bubble")),b=getComputedStyle(document.body);return a.backgroundColor+a.borderRadius+b.backgroundColor})()`));
    }
    assert.equal(seen.size, 3);
    await room();
    assert.equal(await c.js("document.documentElement.dataset.look"), "na");
    await look("ga");
  });
  await check("예전 테마: 고른 색이 남고, 새 테마를 누르면 넘어옴", async () => {
    await c.js(`localStorage.setItem("arsen.mailbox.v2.chat_prefs",JSON.stringify({skin:"lilac",accent:"plum",fontSize:17}));localStorage.setItem("arsen.mailbox.v2.theme","paper")`);
    await room();
    assert.deepEqual(await c.js(`(({chatSkin,look,chatFont,paper})=>[chatSkin,look,chatFont,paper!==undefined])(document.documentElement.dataset)`), ["lilac", "ga", "17", true]);
    await click('.rooms-pane [aria-label="설정 열기"]');
    assert.equal(await c.js(`document.querySelectorAll('[data-look-option][aria-pressed="true"]').length`), 0);
    await click("[data-look-option=da]"); await closeSheets();
    assert.deepEqual(await c.js(`(({chatSkin,look,chatFont,paper})=>[chatSkin,look,chatFont,paper!==undefined])(document.documentElement.dataset)`), ["arsen", "da", "17", false]);
    await c.js(`localStorage.removeItem("arsen.mailbox.v2.chat_prefs");localStorage.removeItem("arsen.mailbox.v2.theme")`);
  });
  await check("옆 목록 세 상태: 단추는 같은 자리, 새로 열어도 그대로", async () => {
    await room();
    const at = () => c.js(`(()=>{const r=document.querySelector("#sidebar-fold-toggle").getBoundingClientRect();return [Math.round(r.x),Math.round(r.y)]})()`);
    const first = await at(), widths = [];
    for (const [state, w] of [["rail", 72], ["hidden", 0], ["open", 304]]) {
      await click("#sidebar-fold-toggle"); await sleep(150);
      assert.deepEqual(await at(), first, state);
      const box = await c.js(`document.querySelector(".rooms-pane").getBoundingClientRect().width`); widths.push(box); assert.equal(Math.round(box), w);
      if (out) await c.shot(`${out}/옆목록-${state}.png`);
      if (state === "rail") {
        assert.ok(await c.js(`[...document.querySelectorAll(".rooms-pane .assistant-shortcut,.rooms-pane .room-card,.rooms-pane .side-foot button")].every(n=>{const r=n.getBoundingClientRect();return r.width>=44&&r.height>=44&&(n.getAttribute("aria-label")||n.textContent.trim())})`));
        await room();
        assert.equal(await c.js(`document.querySelector(".room-workspace").dataset.sidebar`), "rail");
      }
    }
  });
  await check("상태: 일하는 비서와 답을 기다리는 비서가 색과 글자로 다름, 시간이 흐름, 읽음", async () => {
    await room();
    const line = (tone) => c.js(`(()=>{const n=document.querySelector('.work-line[data-tone="${tone}"]');return n&&[n.innerText.replace(/\\s+/g," "),getComputedStyle(n).backgroundColor]})()`);
    await c.until(`!!document.querySelector(".room-action-card") && !!document.querySelector('.work-line[data-tone="busy"]')`);
    const side = (tone) => c.js(`(()=>{const n=document.querySelector('.assistant-now[data-tone="${tone}"]');return [n.innerText.replace(/\\s+/g," "),getComputedStyle(n.querySelector("i")).backgroundColor]})()`);
    const [busy, busySide, askSide] = [await line("busy"), await side("busy"), await side("ask")];
    assert.match(busy[0], /피클 2.*답하는 중 · (\d+분 )?\d+초/); assert.match(askSide[0], /클로드.*답을 기다려요/); assert.notEqual(busySide[1], askSide[1]);
    assert.equal(await line("ask"), null, "허락 카드가 있으면 맨 아래 줄은 되풀이하지 않는다");
    assert.equal(await c.js(`[...document.querySelectorAll(".msg-row.is-mine")].filter(n=>/답을 기다려요|답하는 중/.test(n.querySelector(".question-chips")?.textContent)&&n.querySelector(".msg-read")).length`), 0);
    await sleep(2100); assert.notEqual((await line("busy"))[0], busy[0]);
    const read = await c.js(`[...document.querySelectorAll(".msg-row.is-mine .msg-read")].map(n=>n.textContent)`);
    assert.ok(read.includes("모두 읽음") && read.some((t) => /명 읽음/.test(t)), read.join());
    assert.equal(await c.js(`document.querySelectorAll('.assistant-shortcuts [data-face-number="2"]').length`), 1);
  });
  await check("공간: 큰 3D 아래 한 줄에서 골라 쓰고 되돌리기, 목록 그림도 바뀜", async () => {
    await click("[data-open-spaces]"); await c.until(`document.querySelectorAll(".space-pick").length>=5`);
    const picture = () => c.js(`document.querySelector('.room-card[aria-current="true"] .room-picture img')?.getAttribute("src")`);
    const before = await picture();
    await c.js(`[...document.querySelectorAll(".space-pick")].find(n=>n.getAttribute("aria-pressed")==="false").click()`);
    await press("이 방에 쓰기", "#sheet-root"); await c.until(`document.querySelector("#sheet-root").innerText.includes("공간을 적용했습니다")`);
    await sleep(1200); if (out) await c.shot(`${out}/공간고른뒤.png`);
    assert.notEqual(await picture(), before);
    await press("조금 전 공간으로", "#sheet-root"); await c.until(`document.querySelector("#sheet-root").innerText.includes("되돌렸습니다")`);
    await sleep(600); assert.equal(await picture(), before);
    await closeSheets();
  });
  await check("3D를 대화 옆에 늘 보기: 켜고, 방을 옮겨도, 끄기", async () => {
    await click("[data-beside]"); await c.until(`!!document.querySelector(".office-vertical .is-beside .office-stage")`); await sleep(2500);
    if (out) for (const id of ["ga", "na", "da"]) { await look(id); await sleep(150); await c.shot(`${out}/옆에보기-${id}.png`); }
    await look("ga");
    const r = await c.js(`(()=>{const a=document.querySelector(".office-stage").getBoundingClientRect(),b=document.querySelector("#messages-scroll-box").getBoundingClientRect();return [a.right<=b.left+1,b.width>400,document.querySelector("[data-beside]").getAttribute("aria-pressed")]})()`);
    assert.deepEqual(r, [true, true, "true"]);
    await c.js(`document.querySelector('.room-card[data-room-id="${s.trip}"]').click()`); await c.until(`document.querySelector("#owner-room-heading").textContent==="여행 준비" && !!document.querySelector(".is-beside .office-stage")`);
    await click("[data-beside]"); await c.until(`!document.querySelector(".office-stage")`);
    await c.js(`document.querySelector('.room-card[data-room-id="${s.room}"]').click()`);
  });
  await check("폰 얼굴 줄: 누르면 그 비서, 접고 메뉴에서 다시 열기", async () => {
    await c.size(390, 844); await room();
    await c.js(`document.querySelectorAll("#face-row [data-face]")[1].click()`); await c.until(`!!document.querySelector("#sheet-root .sheet-panel")`); await closeSheets();
    await click(".face-row-close"); assert.equal(await c.js(`document.querySelector("#face-row").hidden`), true);
    await click(".workspace-menu-toggle"); await press("비서 얼굴 줄 보기"); assert.equal(await c.js(`document.querySelector("#face-row").getClientRects().length`), 1);
  });
}
if (has("단추") || /^단추\d$/.test(process.argv[3] ?? "")) {
  await check("죽은 단추 0", async () => {
    const dead = [], SKIP = /나가기|삭제|지우기|거절|이번만|방 닫기|보내기|내려받기|재발급|저장$/;
    const part = /^단추(\d)$/.exec(process.argv[3] ?? "")?.[1]; let turn = 0;
    const sweep = async (name, scope, prepare) => {
      if (part && Number(part) !== ++turn) return;
      await prepare();
      const total = await c.js(`document.querySelectorAll(${q(scope)}).length`);
      for (let i = 0; i < total; i++) {
        await prepare();
        const label = await c.js(`(()=>{const n=document.querySelectorAll(${q(scope)})[${i}];if(!n||n.disabled||!n.getClientRects().length)return "";return (n.getAttribute("aria-label")||n.textContent).trim().slice(0,24)||"(이름 없음)"})()`);
        if (!label || SKIP.test(label)) continue;
        const alive = await c.js(`new Promise(done=>{const n=document.querySelectorAll(${q(scope)})[${i}];if(n.tagName==="A")return done(Boolean(n.getAttribute("href")));if(n.getAttribute("aria-pressed")==="true"||n.getAttribute("aria-current")==="true")return done(true);
          const f=document.activeElement;let hit=false;const o=new MutationObserver(l=>{if(l.some(m=>!m.target.closest?.("[data-since]")&&!m.target.dataset?.since))hit=true});o.observe(document.documentElement,{subtree:true,childList:true,attributes:true});
          n.click();setTimeout(()=>{o.disconnect();done(hit||window.copied.length>0||document.activeElement!==f)},260)})`);
        if (!alive) dead.push(`${name}: ${label}`);
        await c.js("window.copied=[]"); await closeSheets();
        if (!await c.js(`!!document.querySelector("#composer-textarea")?.getClientRects().length`)) await room();
      }
    };
    await c.size(1280, 800); await room();
    const side = async () => { if (await c.js(`document.querySelector("#side-more")?.hidden`)) await click("[aria-controls=side-more]"); if (await c.js(`document.querySelector(".room-workspace").dataset.sidebar`) !== "open") await click("#sidebar-fold-toggle"); if (await c.js(`document.querySelector("[data-beside]").getAttribute("aria-pressed")`) === "true") await click("[data-beside]"); };
    await sweep("PC 옆 목록", ".rooms-pane button, .rooms-pane a", side);
    await sweep("PC 머리줄과 쓰는 곳", ".chat-pane > .pane-topbar .chat-header-right > :not(.workspace-menu) button, .chat-pane > .pane-topbar .face-button, .composer-row button", side);
    await sweep("방 메뉴", ".workspace-bottom button, .workspace-bottom a", async () => { await side(); if (await c.js(`document.querySelector(".workspace-bottom").hidden`)) await click(".workspace-menu-toggle"); });
    const settings = async () => { if (!await c.js(`!!document.querySelector("#sheet-root .chat-settings-root")`)) { await closeSheets(); await click('.rooms-pane [aria-label="설정 열기"]'); } await c.js(`document.querySelectorAll("#sheet-root details").forEach(n=>n.open=true)`); };
    await sweep("설정", "#sheet-root .chat-settings-root button", settings);
    const spaces = async () => { if (!await c.js(`!!document.querySelector("#sheet-root .space-show .space-pick")`)) { await closeSheets(); await click("[data-open-spaces]"); await c.until(`!!document.querySelector(".space-pick")`); } await c.js(`document.querySelectorAll("#sheet-root details").forEach(n=>n.open=true)`); };
    await sweep("공간", "#sheet-root .space-show button", spaces);
    await sweep("공간 설정", ".settings-card .look-grid button, .settings-card > .settings-chat, .settings-toc button", async () => { if (!await c.js(`!!document.querySelector(".settings-scroll")`)) { await closeSheets(); await click(".side-foot [data-room-guide-anchor=keys]"); await c.until(`!!document.querySelector(".settings-scroll .look-grid")`); } });
    assert.deepEqual(dead, []);
  });
}
if (c.errors.length) console.log("화면 오류:\n" + c.errors.join("\n").slice(0, 1500));
await c.close(); await server.stop();
console.log(`끝: 됨 ${results.filter(Boolean).length} / ${results.length}`);
process.exitCode = results.every(Boolean) && !c.errors.length && !issues.size ? 0 : 1;
