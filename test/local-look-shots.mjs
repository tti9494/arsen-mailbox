// 대화방 그림: 같은 시험 자료를 테마와 밝기별로 PC와 폰에서 찍는다. 열쇠가 보이는 화면은 찍지 않는다.
// 사용: node test/local-look-shots.mjs <저장 폴더> [테마 목록, 기본 ga,na,da]   옛 판: 테마 자리에 old
import { mkdirSync } from "node:fs";
import { openChrome, sleep, startServer } from "./chrome-local.mjs";
import { enter, seed } from "./look-seed.mjs";

const out = process.argv[2], looks = (process.argv[3] ?? "ga,na,da").split(",");
mkdirSync(out, { recursive: true });
const server = await startServer("--images", "--fast"), c = await openChrome();
try {
  const { room, key } = await seed(server);
  await c.dark(false);
  await c.send("Page.addScriptToEvaluateOnNewDocument", { source: `try{localStorage.setItem("arsen.mailbox.v2.look_moved","{}");if(!localStorage.getItem("arsen.mailbox.v2.theme"))localStorage.setItem("arsen.mailbox.v2.theme","system");localStorage.setItem("arsen-mailbox-whats-new",JSON.stringify({seen:[],mutedOn:new Date(Date.now()+324e5).toISOString().slice(0,10),urgentShown:[]}));localStorage.setItem("arsen-mailbox-trust-notice","seen")}catch{}` });
  await c.size(1280, 800);
  await c.go(`${server.base}/app/${room}/#k=${key}`);
  await enter(c);
  await c.until(`!!document.querySelector("#composer-textarea") && document.querySelectorAll(".msg-row").length>8`);
  await sleep(1500);
  for (const look of looks) {
    if (look !== "old") await c.js(`(()=>{const k="arsen.mailbox.v2.chat_prefs",p=JSON.parse(localStorage.getItem(k)||"{}");localStorage.setItem(k,JSON.stringify({...p,look:${JSON.stringify(look)}}));document.documentElement.dataset.look=${JSON.stringify(look)}})()`);
    for (const dark of [false, true]) for (const [label, w, h] of [["PC", 1280, 800], ["폰", 390, 844], ["폰360", 360, 740]]) {
      if (label === "폰360" && dark) continue;
      await c.dark(dark); await c.size(w, h); await sleep(350);
      await c.js(`(()=>{const b=document.querySelector("#messages-scroll-box");b.scrollTop=b.scrollHeight})()`);
      await sleep(250);
      await c.shot(`${out}/${label}-${dark ? "어둡게" : "밝게"}-${look}.png`);
    }
  }
  if (!looks.includes("old")) for (const look of looks) for (const dark of [false, true]) for (const [label, w, h] of [["PC", 1280, 800], ["폰", 390, 844]]) {
    await c.dark(dark); await c.size(w, h);
    await c.js(`document.documentElement.dataset.look=${JSON.stringify(look)}`);
    await c.js(`document.querySelector("[data-open-spaces]").click()`); await c.until(`!!document.querySelector(".space-pick")`); await sleep(900);
    await c.shot(`${out}/공간-${label}-${dark ? "어둡게" : "밝게"}-${look}.png`);
    await c.key("Escape", "Escape", 27); await sleep(200);
  }
  if (!looks.includes("old")) {
    await c.js("sessionStorage.clear()"); await c.go(server.base + "/help.html").catch(() => {}); await c.go(server.base + "/");
    for (const look of looks) for (const dark of [false, true]) for (const [label, w, h] of [["PC", 1280, 800], ["폰", 390, 844]]) {
      await c.dark(dark); await c.size(w, h); await c.js(`document.documentElement.dataset.look=${JSON.stringify(look)}`); await sleep(300);
      await c.shot(`${out}/첫화면-${label}-${dark ? "어둡게" : "밝게"}-${look}.png`);
    }
  }
  if (c.errors.length) console.log("화면 오류\n" + c.errors.join("\n").slice(0, 800));
} finally { await c.close(); await server.stop(); }
