// 테마 가 + 어둡게를 실제로 볼 만한 방에서 찍고 잰다: 글이 많은 오래된 방, 사람 글만 있는 방, 비서가 쉬는 방, 비서 셋인 방. 자료는 모두 지어낸 것이다.
// 사용: node test/local-ga-rooms-browser.mjs <그림 폴더>
import { mkdirSync, readFileSync } from "node:fs";
import { openChrome, sleep, startServer } from "./chrome-local.mjs";
import { enter } from "./look-seed.mjs";
const out = process.argv[2]; mkdirSync(out, { recursive: true });
const MEASURE = eval(/const MEASURE = (`[\s\S]*?`);\n/.exec(readFileSync(new URL("./local-look-browser.mjs", import.meta.url), "utf8"))[1]);
const server = await startServer("--images", "--fast"), c = await openChrome(), q = JSON.stringify; let wrong = 0;
const ask = async (path, key, method = "GET", body, tries = 0) => { const r = await fetch(server.base + path, { method, headers: { "content-type": "application/json", ...(key ? key.startsWith("ams_") ? { authorization: "Bearer " + key } : { "x-mailbox-key": key } : {}) }, body: body && q(body) }); if (r.status === 429 && tries < 40) { await sleep(Math.min(20, Number(r.headers.get("retry-after")) || 1) * 1000); return ask(path, key, method, body, tries + 1); } if (!r.ok) throw Error(`${method} ${path.replace(/[\w-]{10,}/g, "…")} ${r.status} ${(await r.text()).slice(0, 200)}`); return r.json(); };
try {
  const { key } = await ask("/api/spaces", null, "POST", { invite: server.invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX" }), rooms = {};
  const make = async (name, people) => { const { room_id: id } = await ask("/api/rooms", key, "POST", { name }), who = {}; for (const [n, ai_type] of people) who[n] = (await ask(`/api/rooms/${id}/participants`, key, "POST", { name: n, kind: ai_type ? "assistant" : "human", ...(ai_type ? { ai_type } : {}) })).key; rooms[name] = id; return { id, me: (text) => ask(`/api/rooms/${id}/messages`, key, "POST", { text }), say: (n, text) => ask(`/r/${id}/send`, who[n], "POST", { text }), who }; };
  const old = await make("동네 책모임", [["피클", "pickle"], ["뮤즈", "muse"], ["지수", null]]);
  const lines = ["다음 책은 짧은 단편으로 하면 어떨까요?", "좋아요. 저는 겨울 이야기를 읽고 싶어요.", "찾아본 단편 세 권을 적어 둘게요.\n1. 눈 오는 정류장\n2. 작은 찻집의 하루\n3. 바다가 보이는 방", "네", "모임 자리는 지난번 찻집으로 할까요? 창가 자리가 넓어서 여섯 명도 앉을 수 있었어요.", "예약은 제가 할게요."];
  for (let i = 0; i < 30; i++) { const text = `${lines[i % 6]}${i > 5 ? ` (${Math.floor(i / 6) + 1}번째 모임)` : ""}`; await (i % 15 === 0 ? old.me(text) : old.say(["피클", "뮤즈", "지수"][i % 3], text)); }
  const people = await make("가족 여행", [["민지", null], ["도윤", null]]);
  await people.me("이번 여름에는 어디로 갈까요?"); await people.say("민지", "바다요! 작년에 못 간 곳이 좋아요."); await people.say("도윤", "저는 산도 괜찮아요. 대신 숙소는 넓었으면 해요."); await people.me("그럼 바다 근처에 산이 있는 곳으로 찾아볼게요."); await people.say("민지", "좋아요");
  const alone = await make("장보기 메모", []); await alone.me("우유, 달걀, 대파"); await alone.me("토요일 오전에 시장 들르기");
  const rest = await make("블로그 글쓰기", [["챗지피티", "chatgpt"]]); await rest.me("지난주 글은 여기까지 할게요."); await rest.say("챗지피티", "네, 정리해 두었습니다. 다음 글을 시작할 때 불러 주세요.");
  const three = await make("가게 일", [["피클", "pickle"], ["뮤즈", "muse"], ["클로드", "claude"], ["민수", null]]);
  await three.me("@클로드 토요일 손님께 보낼 안내 글을 써 줘"); const m1 = (await ask(`/api/rooms/${three.id}/messages`, key)).messages.at(-1).id; await ask(`/r/${three.id}/send`, three.who["클로드"], "POST", { text: "짧게 써 봤어요. 보내기 전에 시간만 한 번 봐 주세요.\n\n안녕하세요, 토요일 예약 안내드립니다. 창가 쪽에 열두 분 자리를 준비해 두겠습니다.", reply_to: m1 });
  await three.me("@뮤즈 겨울 메뉴 네 가지로 메뉴판 새로 만들어 줘"); const m2 = (await ask(`/api/rooms/${three.id}/messages`, key)).messages.at(-1).id; await ask(`/api/rooms/${three.id}/questions/${m2}/start`, three.who["뮤즈"], "POST", {});
  await c.send("Page.addScriptToEvaluateOnNewDocument", { source: `try{localStorage.setItem("arsen-mailbox-whats-new",JSON.stringify({seen:[],mutedOn:new Date(Date.now()+324e5).toISOString().slice(0,10),urgentShown:[]}));localStorage.setItem("arsen-mailbox-trust-notice","seen")}catch{}` });
  for (const [name, id] of Object.entries(rooms)) {
    await c.size(1280, 800); await c.go(server.base + "/help.html").catch(() => {}); await c.go(`${server.base}/app/${id}/#k=${key}`); await enter(c); await c.until(`document.querySelectorAll(".msg-row").length>0`); await sleep(900);
    for (const [label, w, h] of [["PC", 1280, 800], ["390", 390, 844], ["360", 360, 740]]) {
      await c.size(w, h); await sleep(250); await c.js(`(()=>{const b=document.querySelector("#messages-scroll-box");b.scrollTop=b.scrollHeight})()`); await sleep(200);
      const { bad, texts } = await c.js(MEASURE), look = await c.js(`document.documentElement.dataset.look+" "+document.documentElement.dataset.theme`); wrong += bad.length + (look !== "ga dark");
      console.log(bad.length || look !== "ga dark" ? "안 됨" : "됨   ", name, label, look, `글씨 ${texts}곳`, bad.slice(0, 6).join(" / ")); await c.shot(`${out}/${name.replace(/ /g, "")}-${label}.png`);
    }
  }
  if (c.errors.length) { wrong++; console.log("화면 오류", c.errors.join(" / ").slice(0, 400)); }
} finally { await c.close(); await server.stop(); }
console.log("어긋난 곳", wrong); process.exitCode = wrong ? 1 : 0;
