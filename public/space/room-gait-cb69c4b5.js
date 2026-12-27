import {actionItems,assistantStates,createFeed,local,roomReads,workItems} from "./office-feed.js";
import { createStages } from "./stages.js?v=1";
import {samples} from "./seated-media.js";
import { floorPlan } from "./plan-gait-cb69c4b5.js?v=4";
import { createMascot, mascotControls, mascotPad } from "./mascot-gait-cb69c4b5.js?v=1";
import { roomThemes, themePicker, sceneData } from "./themes.js";
import { floorPicture } from "./floor-picture.js";
import { el, resolveLastCheckedSeconds } from "../js/dom.js?v=2.3.0";
import { buildDocumentCard, documentCards } from "../js/chat-document-cards.js";

const notePrefix = "공유 메모\n";
const areas = [["map", "오피스 맵"], ["meeting", "대회의실"], ["work", "동쪽 작업실"],["west","서쪽 작업실"], ["command", "지휘실"], ["cafe", "커피바·라운지"]];
const button = (label, click) => el("button", { type: "button", className: "btn btn-sm", text: label, onClick: click });
const option = (value, text) => el("option", { value, text });

// 758-d 대화 목록 위쪽을 어디까지 가릴지 구한다(화면 좌표 px). edge=목록 위 가장자리, atoms=쪼개 보이면 안 되는 것(글 줄·작은 그림)의 [위,아래],
// boxes=그것을 담은 칸의 [위,아래,칸 안 마지막 것의 위]. 가장자리에 걸린 것은 아래 끝까지 가리고, 그 끝에 다시 걸리는 것도 이어서 가린다.
// 가린 뒤 칸에 더 보일 것이 없고 남은 높이가 24px 이하이면(말풍선 아랫변·날짜 칩) 칸 끝까지 가린다. next 는 그 아래 처음 보이는 것의 위.
export function chatCut(edge, atoms, boxes) {
  let cut = edge, next = Infinity;
  for (let moved = true; moved;) {
    moved = false;
    for (const [top, bottom] of atoms) if (top < cut - .5 && bottom > cut + .5) { cut = Math.ceil(bottom); moved = true; }
    for (const [top, bottom, last] of boxes) if (top < cut - .5 && bottom > cut + .5 && bottom - cut <= 24 && last < cut - .5) { cut = Math.ceil(bottom); moved = true; }
  }
  for (const [top] of atoms) if (top >= cut - .5 && top < next) next = top;
  return [cut - edge, Math.max(cut, Math.floor(next)) - edge];
}

export function mountSpace(entry, api) {
  // 이름표 보이기 설정(기본 보이기). 전체 화면 3D의 '이름표' 단추가 바꾸고, 2D 지도 이름도 따른다.
  try { document.documentElement.dataset.spaceNames = localStorage.getItem("arsen.space.names") === "off" ? "off" : "on"; } catch { document.documentElement.dataset.spaceNames = "on"; }
  if (!document.querySelector("link[data-room-space]")) {
    document.head.append(el("link", { rel: "stylesheet", href: "/space/room.css?v=2.16.0&office=2&cast=a758", dataset: { roomSpace: "1" } }));
  }
  // 535 정돈판. room.css·office.css 보다 구체적인 선택자([data-look])를 쓰므로 불러오는 순서와 무관하다.
  if (!document.querySelector("link[data-space-look]")) {
    document.head.append(el("link", { rel: "stylesheet", href: "/space/space-535.css?v=2&hierarchy=1&panel=758d&cast=a758&revamp=5", dataset: { spaceLook: "1" } }));
  }
  // 539 작업 현황 4단계. 2D·방 안 3D·전체 화면이 같은 상태 계산(assistantStates·workItems)을 쓴다.
  if (!document.querySelector("link[data-work-stages]")) {
    document.head.append(el("link", { rel: "stylesheet", href: "/space/stages-539.css?v=1", dataset: { workStages: "1" } }));
  }
  const chat = entry.closest(".chat-pane");
  const timeline = chat.querySelector("#messages-scroll-box");
  const atBottom=()=>timeline.scrollHeight-timeline.clientHeight-timeline.scrollTop < 3;
  let pinned=atBottom();
  function trackScroll(){ pinned=atBottom(); }
  function anchor(){
    if(atBottom()) return ()=>{timeline.scrollTop=timeline.scrollHeight; pinned=true;};
    const edge=timeline.getBoundingClientRect().top;
    const row=Array.from(timeline.querySelectorAll("[data-message-id]")).find(n=>n.getBoundingClientRect().bottom>edge);
    const offset=row && row.getBoundingClientRect().top-edge;
    return ()=>{
      if(row?.isConnected) timeline.scrollTop+=row.getBoundingClientRect().top-timeline.getBoundingClientRect().top-offset;
      trackScroll();
    };
  }
  const initialPosition=anchor();
  timeline.addEventListener("scroll",trackScroll,{passive:true});
  // 758-d 목록이 64px 이상이면 위쪽을 흐리게만 해서, 그 띠에 걸린 글 줄이 옅게 잘린 채 공간 아래로 비쳤다(3D·2D 같음).
  // 걸린 줄은 통째로 가린다: 가림 끝(--chat-cut)을 걸린 줄 아래 끝에 맞추고, 다음 줄이 시작하는 곳(--chat-next)까지만 흐리게 올린다(space-535.css).
  let trimFrame=0;
  function trimChat(){ trimFrame||=requestAnimationFrame(trimNow); }
  function trimNow(){
    trimFrame=0;
    if(chat.classList.contains("office-vertical")||!timeline.clientHeight) return;
    const edge=timeline.getBoundingClientRect().top, atoms=[], boxes=new Map(), range=document.createRange();
    // 이어진 글의 이름 줄처럼 1px 칸에 잘려 있거나 투명한 것은 화면에 없으므로 세지 않는다.
    const shown=node=>{
      for(let box=node;box&&box!==timeline;box=box.parentElement) if((box.offsetWidth<=1||box.offsetHeight<=1)&&box.getClientRects().length) return false;
      return node.checkVisibility?.({opacityProperty:true,visibilityProperty:true})??true;
    };
    const add=(node,rect)=>{
      atoms.push([rect.top,rect.bottom]);
      for(let box=node.parentElement;box&&box!==timeline;box=box.parentElement){
        let seen=boxes.get(box);
        if(!seen){const span=box.getBoundingClientRect();boxes.set(box,seen=[span.top,span.bottom,-Infinity]);}
        seen[2]=Math.max(seen[2],rect.top);
      }
    };
    let cut=0,next=Infinity;
    for(const row of timeline.children){
      const span=row.getBoundingClientRect();
      if(span.bottom<=edge) continue;
      if(span.top>=edge+cut+28) break;
      const walker=document.createTreeWalker(row,NodeFilter.SHOW_TEXT);
      while(walker.nextNode()){
        const text=walker.currentNode;
        if(!text.data.trim()||!shown(text.parentElement)) continue;
        range.selectNodeContents(text);
        for(const rect of range.getClientRects()) if(rect.width>=1&&rect.height>=1) add(text,rect);
      }
      for(const node of row.querySelectorAll(".avatar,img,svg")){const rect=node.getBoundingClientRect();if(rect.height>=1&&rect.height<=48&&shown(node)) add(node,rect);}
      [cut,next]=chatCut(edge,atoms,[...boxes.values()]);
    }
    timeline.style.setProperty("--chat-cut",cut+"px");
    if(Number.isFinite(next)) timeline.style.setProperty("--chat-next",next+"px"); else timeline.style.removeProperty("--chat-next");
  }
  // 758-b 공간이 대화 목록을 한 줄도 못 담을 만큼 줄이면(64px 미만) 잘린 말풍선이 공간 아래에 반쯤 비친다. 그때는 목록 띠를 비워 둔다.
  const chatResize=new ResizeObserver(()=>{if(pinned) timeline.scrollTop=timeline.scrollHeight;chat.classList.toggle("office-chat-squeezed",timeline.clientHeight<64);trimChat();});
  chatResize.observe(timeline);
  timeline.addEventListener("scroll",trimChat,{passive:true});
  const chatEdits=new MutationObserver(trimChat);
  chatEdits.observe(timeline,{childList:true,subtree:true,characterData:true});
  const roster = !api.guest && matchMedia("(min-width:1000px)").matches && document.getElementById("workspace-members");
  const rosterWasOpen = roster?.open;
  if (roster) roster.open = true;
  const view = el("select", { "aria-label": "공간 구역" }, ...areas.map(([id, name]) => option(id, name)));
  const picker = el("select", { "aria-label": "비서 자리" });
  const count = el("output", { "aria-live": "polite" });
  const status = el("span", { role: "status", className: "office-status" });
  const overlay = el("div", { className: "office-overlay" });
  const flat = el("div", { className: "office-flat", "aria-label": "2D 좌석 지도" });
  const loading = el("div", { className: "space-loading", role: "status", hidden: true }, el("span", { text: "공간을 여는 중" }));
  // 마우스로 걷게 하는 화면 방향 패드. 누르고 있는 방향은 지금 보이는 화면(전체 화면 3D 또는 2D 지도)으로 간다.
  // 패드는 무대 밖, 무대 바로 다음 칸에 둔다(아래 mounted). 무대 안에 두면 오른쪽 아래에 선 캐릭터와 이름표를 덮는다.
  const pad = mascotPad((dx, dy) => holdWay(dx, dy));
  const stage = el("div", { className: "office-stage", tabindex: "-1" }, flat, overlay, loading);
  // 낮은 폰(세로 740px 미만)에서는 지도를 띠로 접어 두고 이 단추로만 펼치고 접는다(space-535.css). 다른 화면에서는 단추가 숨는다.
  stage.id ||= "office-stage-map";
  const mapToggle = el("button", { type: "button", className: "btn map-toggle", "aria-controls": stage.id, "aria-expanded": "false", text: "지도 펼치기" });
  const setMapOpen = open => { entry.dataset.mapOpen = String(open); mapToggle.setAttribute("aria-expanded", String(open)); mapToggle.textContent = open ? "지도 접기" : "지도 펼치기"; };
  mapToggle.addEventListener("click", () => setMapOpen(entry.dataset.mapOpen !== "true"));
  stage.append(mapToggle); setMapOpen(false);
  // 화면 방향 패드: 켜거나 끈 적이 있으면 그대로 따르고, 정한 적이 없으면 전체보기 3D에서만 켜 둔다(PC·폰 모두 8방향).
  let padChoice = api.preferences?.pad;
  const padOn = full => padChoice === true || (full && padChoice !== false);
  const editor = el("textarea", { rows: "2", maxlength: "1994", placeholder: "이 방에 공유할 메모", "aria-label": "공유 메모" });
  const notes = el("ul"), files = el("ul");
  const sharedStatus = el("span", { role: "status" });
  const save = button("메모 저장", async () => {
    const text = editor.value.trim();
    if (!text) return editor.focus();
    save.disabled = true;
    try {
      await api.post(notePrefix + text);
      if (alive && editor.value.trim() === text) editor.value = "";
    } catch (err) { if (alive) sharedStatus.textContent = api.failure(err); }
    finally { save.disabled = false; }
  });
  const upload = button("이미지 첨부", api.uploadImage);
  const older = button("이전 대화 자료 더 보기", async () => {
    older.disabled = true;
    try { await api.older(); if (alive) refresh(); }
    finally { older.disabled = false; }
  });
  const shelf = el("aside", { className: "office-shelf", "aria-label": "방 공유함" },
    el("h3", { text: "공유 메모" }), notes, editor, save,
    el("h3", { text: "파일함" }), files, upload, older, sharedStatus);
  const shelfButton = button("공유함", () => {
    shelf.classList.toggle("office-sheet"); shelfButton.setAttribute("aria-expanded", String(shelf.classList.contains("office-sheet")));
  });
  const closeShelf = button("공유함 접기", () => shelfButton.click());
  shelf.prepend(closeShelf); closeShelf.classList.add("office-shelf-close");
  let alive = true, studio, canvas, generation = 0, people = [], messages = [], page = 0, selected = "", angle = 0, zoom = false;
  let lastRoster, lastFiles, theme, look=null, themeGen=0, controller, lastThemeRead=0;
  let live=null, liveRun=0, liveOpening=false, liveFailure="", flatLive=false;
  const touch = matchMedia("(pointer:coarse)").matches;
  const lowPower = (navigator.deviceMemory && navigator.deviceMemory <= 2) || navigator.connection?.saveData;
  let wants3D = api.preferences?.format === "3d" || (api.preferences?.format !== "2d" && !lowPower && !matchMedia("(max-width:760px)").matches);
  let vertical = api.preferences?.orientation === "vertical";
  const mascot = createMascot(api.preferences?.mascot);
  const plan = floorPlan(flat, (kind,id) => {
    if(kind === "person") choose(id,true);
    else { view.value=id; zoom=false; draw(); }
  }, mascot);
  function chooseMascot(id) {
    mascot.choose(id);
    api.remember?.({ mascot: mascot.avatar });
    syncPad();
    if (id && !live && !flatLive && wants3D) walkIn3D() || showMascotMap();
    else draw();
  }
  // 3D로 보는 중에 캐릭터를 고르거나 걸으면 2D로 바꾸지 않고 전체보기 3D(캐릭터가 걷는 오피스)를 연다.
  // 이 기기에서 전체보기 3D를 쓸 수 없을 때만 예전처럼 2D 지도로 간다.
  function walkIn3D() {
    if (filled || live || lowPower || liveFailure) return false;
    if (!(touch || matchMedia("(min-width:900px) and (min-height:520px)").matches)) return false;
    sizeControl.click();
    return true;
  }
  function showMascotMap() {
    wants3D = false;
    api.remember?.({format:"2d"});
    useFlat("");
  }
  const padOption = full => ({ shown: () => padOn(typeof full === "function" ? full() : full), show(on) { padChoice = on; api.remember?.({ pad: on }); syncPad(); } });
  const compactMascot = mascotControls(mascot, chooseMascot, (dx, dy) => {
    if (!flatLive && wants3D) { if (walkIn3D()) return true; showMascotMap(); }
    return plan.move(dx, dy);
  }, { pad: padOption(() => Boolean(live || flatLive)) });
  let liveMascotPanel = null;
  // 패드는 캐릭터가 걸을 수 있는 화면(전체보기 3D·전체보기 2D 전환, 2D 지도)에서만 보인다. 방 안 3D에서는 누를 곳이 없어 숨긴다.
  function placePad() { pad.hidden = !(mascot.avatar && (live || flatLive ? padOn(true) : !flat.hidden && padOn(false))); }
  function syncPad() {
    placePad();
    compactMascot.refresh(); liveMascotPanel?.refresh();
  }
  function holdWay(dx, dy) {
    if (live) live.office.drive(dx, dy);
    else if (!flat.hidden) plan.hold(dx, dy);
  }
  // PC 키보드: 방향키와 WASD로 걷는다(두 키는 대각선). 전체 화면 3D는 office 가 직접 받고, 여기서는 2D 지도를 맡는다.
  // 글을 쓰는 칸·선택 상자에 초점이 있거나 공간 밖에 초점이 있으면 받지 않는다.
  const walkKeys = { arrowup: [0, -1], w: [0, -1], arrowdown: [0, 1], s: [0, 1], arrowleft: [-1, 0], a: [-1, 0], arrowright: [1, 0], d: [1, 0] };
  const heldKeys = new Set();
  function walkKey(event) {
    const name = event.key.toLowerCase();
    if (!walkKeys[name]) return;
    if (event.type === "keyup") { if (heldKeys.delete(name)) steerPlan(); return; }
    if (live || !mascot.avatar || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest("input,textarea,select,[contenteditable]:not([contenteditable=false])")) return;
    if (target !== document.body && !entry.contains(target)) return;
    if (flat.hidden) {
      // 방 안 3D에서는 걸을 수 없다. 공간 안에 초점을 두고 방향키를 누르면 방향 단추처럼 전체보기 3D를 연다.
      if (!event.repeat && wants3D && entry.contains(target) && walkIn3D()) event.preventDefault();
      return;
    }
    event.preventDefault();
    heldKeys.add(name); steerPlan();
  }
  function steerPlan() {
    let dx = 0, dy = 0;
    for (const name of heldKeys) { dx += walkKeys[name][0]; dy += walkKeys[name][1]; }
    plan.hold(dx, dy);
  }
  const dropKeys = () => { if (heldKeys.size) { heldKeys.clear(); plan.hold(0, 0); } };
  document.addEventListener("keydown", walkKey); document.addEventListener("keyup", walkKey); window.addEventListener("blur", dropKeys);
  const channel=typeof BroadcastChannel==="function"?new BroadcastChannel("mailbox-room-scene"):null;
  function recheck(){if(alive && !document.hidden)controller?.reload();}
  if(channel)channel.onmessage=e=>{if(e.data===api.roomId)recheck();};
  window.addEventListener("focus",recheck);
  const pageSelect = el("select", { "aria-label": "좌석 페이지" });
  const toggle = api.toggle && button("비서 접근", async () => {
    const person = people.find(p => p.id === selected);
    if (!person) return;
    toggle.disabled = true;
    try { await api.toggle(person.id, !person.on); }
    catch (err) { if (alive) status.textContent = api.failure(err); }
    finally { if (alive) { toggle.disabled = false; draw(); } }
  });
  const segment = (name, choices, change) => el("div", {className:"office-segment",role:"group","aria-label":name},
    ...choices.map(([id,label]) => {
      const control = button(label, () => change(id));
      control.dataset.choice=id;
      return control;
    }));
  function pressed(group, value) {
    for (const control of group.children) control.setAttribute("aria-pressed", String(control.dataset.choice === value));
  }
  const formats=segment("공간 보기 방식",[["3d","3D"],["2d","2D"]],id=>{
    api.remember?.({format:id}); wants3D=id==="3d";
    if(wants3D && !studio) start3D(); else if(!wants3D) useFlat("");
  });
  const layouts=segment("공간 배치",[["horizontal","가로"],["vertical","세로"]],id=>{
    const restore=anchor();
    api.remember?.({orientation:id}); vertical=id==="vertical"; layout(); draw(); restore();
  });
  function layout(){
    chat.classList.toggle("office-vertical",vertical);
    pressed(layouts,vertical?"vertical":"horizontal");
  }
  const turn = button("시점 회전", () => { angle = angle ? 0 : 1; draw(); });
  const focus = button("자리 확대", () => { zoom = !zoom; view.value = "map"; draw(); });
  let run=0;
  // The local preview may register a runtime connection. A deployed room has none: states come from the room's own records.
  const activity=local.runtime?.(api,()=>draw())??null;
  const overrides={},motionInfo=el("output",{className:"motion-info",text:"방 활동 · 알 수 없음"});
  const replay=button("착석 다시 보기",()=>{run++;view.value="map";zoom=true;draw();});
  const selectClip=el("input",{type:"file",accept:"video/*","aria-label":"선택한 비서의 로컬 영상",hidden:true});
  const changeClip=button("영상 바꾸기",()=>selectClip.click());
  const resetClip=button("샘플 복원",()=>{
    const url=overrides[selected];delete overrides[selected];draw();if(url)URL.revokeObjectURL(url);
  });
  selectClip.onchange=()=>{
    const file=selectClip.files[0]; if(!file||!samples[selected])return;
    const old=overrides[selected];overrides[selected]=URL.createObjectURL(file);selectClip.value="";
    view.value="map";zoom=true;draw();if(old)URL.revokeObjectURL(old);
  };
  // Sample seat clips exist only where the local preview registers them.
  replay.hidden=changeClip.hidden=!Object.keys(samples).length;
  const motion=el("div",{className:"studio-motion"},motionInfo,replay,changeClip,resetClip,selectClip);
  // The expanded view fills the page. That is the view every browser gets. Where the browser also grants native
  // fullscreen, it is added on top; a refusal changes nothing.
  let filled=false,native=false,restorePosition=null,wantFull=false,closeOnShrink=false;
  const sizeControl=button("전체화면",()=>{
    if(filled){
      filled=false;
      if(document.fullscreenElement===entry)document.exitFullscreen().catch(()=>{});
      fitScreen();return;
    }
    resetViewSettings();
    restorePosition=anchor();
    filled=true;fitScreen();sizeControl.focus();
    if(document.fullscreenEnabled && entry.requestFullscreen)entry.requestFullscreen().catch(()=>{});
  });
  // 고른 테마를 읽은 뒤에 크게 연다. 먼저 열면 기본 색이 잠깐 보인다.
  function goFull(){ if(wantFull&&!filled){closeOnShrink=true;sizeControl.click();} wantFull=false; }
  function fitScreen(){
    native=filled&&document.fullscreenElement===entry;
    entry.classList.toggle("studio-expanded",filled);
    entry.classList.toggle("studio-fill",filled);
    entry.dataset.presentation=native?"native":filled?"fill":"compact";
    sizeControl.textContent=filled?"전체화면 닫기":"전체화면";
    sizeControl.setAttribute("aria-expanded",String(filled));
    syncLive();
    if(!filled&&restorePosition){restorePosition();restorePosition=null;sizeControl.focus({preventScroll:true});if(closeOnShrink)api.onShrink?.();}
  }
  // Leaving native fullscreen, by Esc or the browser's own control, closes the expanded view with it.
  function screenChanged(){
    const now=document.fullscreenElement===entry;
    if(now&&!filled){document.exitFullscreen().catch(()=>{});return;}
    if(native&&!now)filled=false;
    fitScreen();
  }
  // The expanded stage uses the live office while the compact room keeps its own renderer.
  const brief=text=>{const letters=Array.from(text.replace(/\s+/g," ").trim());return letters.length>44?letters.slice(0,43).join("")+"…":letters.join("");};
  function syncLive(){
    const wanted=filled&&!liveFailure&&!lowPower&&(touch||matchMedia("(min-width:900px) and (min-height:520px)").matches);
    if(!wanted)closeLive();
    else if(!live&&!liveOpening)openLive();
    const nextFlat=Boolean(filled&&touch&&(liveFailure||lowPower));
    if(nextFlat!==flatLive){
      flatLive=nextFlat;entry.classList.toggle("studio-live-flat",flatLive);
      flat.hidden=!flatLive&&!!studio;
      pressed(formats,flat.hidden?"3d":"2d");
      turn.hidden=!flat.hidden;
      status.textContent=flatLive?(liveFailure||"데이터 절약 또는 메모리 제한으로 2D로 표시합니다."):"";
      draw();
      syncPad();
    }
  }
  function fallbackLive(reason,desktopReason="이 기기에서는 기존 보기로 표시합니다."){
    // PC에서 걷는 캐릭터를 고른 채 전체보기 3D를 쓸 수 없으면, 걸을 수 없는 큰 화면에 두지 않고 방 안 2D 지도로 돌아간다.
    if(!touch&&mascot.avatar){
      liveFailure=desktopReason;closeOnShrink=false;
      if(document.fullscreenElement===entry)document.exitFullscreen().catch(()=>{});
      filled=false;fitScreen();
      wants3D=false;useFlat("");
      status.textContent="전체보기 3D를 열 수 없어 2D 지도로 표시합니다.";
      return;
    }
    liveFailure=touch?reason:desktopReason;
    syncLive();status.textContent=liveFailure;
    sizeControl.focus({preventScroll:true});
  }
  async function openLive(){
    const turn=++liveRun;
    let ui,office;
    liveOpening=true; entry.dataset.liveLoading="true"; loading.hidden=false;
    try{
      if(!document.querySelector("link[data-office-live]")){
        const sheet=el("link",{rel:"stylesheet",href:"/space/office.css?v=3",dataset:{officeLive:"1"}});
        const loaded=new Promise(done=>{sheet.onload=sheet.onerror=done;});
        document.head.append(sheet);await loaded;
      }
      const [{createOffice},{createOfficeUi}]=await Promise.all([import("./office-gait-cb69c4b5.js?v=5"),import("./office-ui.js?v=5&hierarchy=1")]);
      if(!alive||turn!==liveRun)return;
      const liveMascot = mascotControls(mascot, chooseMascot, (dx, dy) => live?.office.moveMascot(dx, dy), { pad: padOption(true) });
      liveMascotPanel = liveMascot;
      ui=createOfficeUi(stage,{touch,canToggle:!!api.toggle,mascotControl:liveMascot.panel,
        onSelect:id=>choose(id,true),onLocate:id=>{choose(id,true);live?.office.focus(id);},
        onClose:()=>sizeControl.click(),onTheme:()=>themeTrigger.click(),
        onZone:id=>{view.value=id;if(id==="map")live?.office.overview();else live?.office.zone(id);},
        onFollow:()=>{if(live){live.office.follow(live.office.following()===selected?"":selected);pushLive();}},
        onToggle:()=>toggle?.click(),onSave:(model,mode)=>activity?.save(selected,model,mode),onTick:()=>activity?.tick(),
        onSend:text=>api.post(text),failure:api.failure,draft:api.draft,
        onInsets:box=>live?.office.setInsets(box)});
      entry.classList.add("studio-live");
      office=await createOffice(ui.canvas,ui.layer,{scene:theme,touch,mascot,onSelect:id=>choose(id,true),
        onSlow:()=>fallbackLive("이 기기에서 3D가 느려 2D로 표시합니다.")});
      if(!alive||turn!==liveRun)return;
      ui.canvas.addEventListener("webglcontextlost",event=>{
        // Closing the office releases its context on purpose; only a loss while it is open falls back.
        if(live?.office!==office)return;
        event.preventDefault();fallbackLive("3D 연결이 끊겨 2D로 표시합니다.","3D 연결이 끊겨 기존 보기로 표시합니다.");
      },{once:true});
      live={office,ui,feed:createFeed(),spoken:null,timer:setInterval(()=>pushLive(),1000)};
      office.setInsets(ui.insets(),true);office.overview();pushLive();placePad();activity?.officeOpened?.(office);ui.canvas.focus({preventScroll:true});
    }catch{
      if(alive&&turn===liveRun)fallbackLive("이 기기에서는 3D를 열 수 없어 2D로 표시합니다.");
    }finally{
      liveOpening=false; delete entry.dataset.liveLoading; loading.hidden=true;
      if(!live){
        office?.dispose();ui?.dispose();entry.classList.remove("studio-live");
        if(alive){syncLive();if(filled&&liveFailure)sizeControl.focus({preventScroll:true});}
      }
    }
  }
  function closeLive(){
    liveRun++;
    if(!live)return;
    clearInterval(live.timer);live.office.dispose();live.ui.dispose();live=null;liveMascotPanel=null;entry.classList.remove("studio-live");placePad();
  }
  // When each question was first read is remembered per room and viewer for the life of the tab, so a reload keeps
  // counting from the same moment. Until the viewer is known, the times stay in this page only.
  let ledger=null;
  const early=new Map();
  function firstReads(){
    const me=!ledger&&api.viewer?.();
    if(me){
      let store=null;
      try{store=window.sessionStorage;}catch{/* storage is switched off: memory only */}
      ledger=roomReads(store,api.roomId,me);
      for(const [mark,at] of early)if(!ledger.reads.has(mark))ledger.reads.set(mark,at);
    }
    return ledger?.reads??early;
  }
  // What the room knows now: question targets, when each assistant last read the room, and the local runtime's jobs if any.
  function records(){
    const members=new Map(api.members().map(p=>[p.participant_id,p]));
    return {now:Date.now(),members,questions:api.questions?.(),actions:api.actions?.()??[],studio:activity?.snapshot()??null,reads:firstReads(),
      checks:new Map([...members].map(([id,p])=>[id,resolveLastCheckedSeconds(p)])),
      names:new Map([...members].map(([id,p])=>[id,p.displayName||p.name]))};
  }
  const workStages=createStages({names:()=>records().names});
  function paintStages(facts){workStages.render(workItems({...facts,people,extra:actionItems(facts.actions,facts.now)}));}
  function pushLive(facts=records()){
    if(!alive||!live)return;
    paintStages(facts);
    const shown=people.filter(p=>safePage(p)===page);
    const states=assistantStates({...facts,people:shown});
    const entries=live.feed.observe({...facts,people,messages});
    ledger?.keep(facts.now);
    live.office.update({people:shown,states,selected,overrides});
    // The two latest speakers are quoted when the office opens; after that each new assistant message is.
    const latest=messages.at(-1)?.id??0, said=live.spoken===null?[]:messages.filter(m=>m.id>live.spoken&&m.text);
    if(live.spoken===null){
      for(let i=messages.length-1;i>=0&&said.length<2;i--){
        const m=messages[i],person=m.relayed_for||m.participant_id;
        if(m.text&&shown.some(p=>p.id===person)&&!said.some(s=>(s.relayed_for||s.participant_id)===person))said.push(m);
      }
    }
    for(const m of said)live.office.say(m.relayed_for||m.participant_id,brief(m.text),live.spoken===null?7:10);
    live.spoken=latest;
    live.ui.render({title:api.title?.(),people:shown,states,selected,studio:facts.studio,entries,guest:api.guest,place:live.office.place,
      members:facts.members,calling:api.calling?.(),following:live.office.following(),notice:activity?.status()??{message:"",pending:false}});
  }
  function handleKey(event){
    if(event.key==="Escape" && document.fullscreenElement===entry){document.exitFullscreen().catch(()=>{});return;}
    if(filled && event.key==="Escape"){event.preventDefault();filled=false;fitScreen();}
    if(filled && event.key==="Tab"){
      const nodes=[...entry.querySelectorAll("button:not([disabled]),select:not([disabled]),textarea:not([disabled]),a[href],[tabindex='0']")].filter(e=>e.offsetWidth);
      if(event.shiftKey && document.activeElement===nodes[0]){event.preventDefault();nodes.at(-1)?.focus();}
      else if(!event.shiftKey && document.activeElement===nodes.at(-1)){event.preventDefault();nodes[0]?.focus();}
    }
  }
  document.addEventListener("fullscreenchange",screenChanged);
  document.addEventListener("keydown",handleKey);
  fitScreen();
  // 이름 숨기기·보이기: 방 안 3D·2D 지도·전체보기가 같은 설정(이 기기)을 쓴다. 전체보기의 '이름표' 단추와 같은 값이다.
  const namesToggle = el("button", { type: "button", className: "btn btn-sm space-names-toggle", text: "이름표",
    "aria-label": "캐릭터 이름표 보이기", "aria-pressed": String(document.documentElement.dataset.spaceNames !== "off"),
    onClick: () => {
      const on = document.documentElement.dataset.spaceNames === "off";
      document.documentElement.dataset.spaceNames = on ? "on" : "off";
      try { localStorage.setItem("arsen.space.names", on ? "on" : "off"); } catch { /* 이번 화면에서만 */ }
    } });
  // 전체보기에서 바꿔도 이 단추가 같은 상태를 보이게 한다.
  // 758 패널 안에서는 줄 이름이 '이름표'라서 단추 글자는 지금 상태(보임·숨김)만 쓴다.
  const syncNames = () => { const on = document.documentElement.dataset.spaceNames !== "off"; namesToggle.setAttribute("aria-pressed", String(on)); namesToggle.textContent = on ? "보임" : "숨김"; namesToggle.setAttribute("aria-label", "캐릭터 이름표 " + namesToggle.textContent); };
  syncNames();
  const namesWatch = new MutationObserver(syncNames);
  namesWatch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-space-names"] });
  const toolbar = el("div", { className: "office-toolbar" }, view, pageSelect, picker, toggle, focus, turn);
  const themeRow=el("div",{className:"room-theme-row"});
  const themeTrigger=button("고르기",()=>{themeRow.hidden=!themeRow.hidden;themeTrigger.setAttribute("aria-expanded",String(!themeRow.hidden));themeTrigger.textContent=themeRow.hidden?"고르기":"접기";themeTrigger.setAttribute("aria-label","공간 테마 "+themeTrigger.textContent);});
  themeTrigger.setAttribute("aria-expanded","false");themeTrigger.setAttribute("aria-label","공간 테마 고르기");
  themeRow.hidden=true;
  const themeControls=el("div",{className:"theme-controls"});
  const store=el("a",{href:"/store?room="+encodeURIComponent(api.roomId),target:"_blank",rel:"noopener",text:"무료 테마 스토어"});
  themeRow.append(themeControls,store);
  // 공유함 단추는 넓은 화면에서 숨는 마지막 단추라, 캐릭터 조작판은 그 앞에 둔다.
  shelfButton.classList.add("space-shelf-trigger");
  // 758 보기 설정은 한 장의 패널이다: 제목·닫기 단추 머리, 구분선, 그 아래 '이름 | 컨트롤'이 한 줄씩 짝을 이룬다.
  const viewSummary=el("summary",{className:"btn btn-sm"},"보기 설정");
  const viewClose=el("button",{type:"button",className:"btn btn-sm space-view-settings-close","aria-label":"보기 설정 닫기",text:"✕",
    onClick:()=>{viewSettings.open=false;viewSummary.focus({preventScroll:true});}});
  const settingRow=(caption,...controls)=>el("div",{className:"space-view-settings-row",role:"group","aria-label":caption},
    el("span",{className:"space-view-caption",text:caption}),el("div",{className:"space-view-settings-controls"},...controls));
  const layoutRow=settingRow("화면 배치",layouts);
  layoutRow.classList.add("space-view-layout-row");
  const viewSettings=el("details",{className:"space-view-settings"},
    viewSummary,
    el("div",{className:"space-view-settings-panel"},
      el("div",{className:"space-view-settings-head"},el("strong",{className:"space-view-settings-title",text:"보기 설정"}),viewClose),
      layoutRow,
      settingRow("이름표",namesToggle),
      settingRow("공간 테마",themeTrigger),
      settingRow("자리·시점",toolbar)));
  function resetViewSettings(){
    viewSettings.open=false;themeRow.hidden=true;themeTrigger.setAttribute("aria-expanded","false");themeTrigger.textContent="고르기";themeTrigger.setAttribute("aria-label","공간 테마 고르기");
  }
  // 758 폰(760px 이하)에서는 보기 설정이 화면 아래 고정 시트라, 방 도구·캐릭터 창과 함께 열리면 시트가 그 창을 덮는다.
  // 그래서 폰에서는 셋 중 하나만 열어 둔다: 시트를 열면 둘을 닫고, 둘 중 하나를 열면 시트를 닫는다.
  const phoneSheet=matchMedia("(max-width:760px)");
  function sheetYields(event){
    if(phoneSheet.matches&&viewSettings.open&&event.target.closest?.(".room-tools-toggle")?.getAttribute("aria-expanded")==="false")viewSettings.open=false;
  }
  document.addEventListener("click",sheetYields,true);
  compactMascot.panel.addEventListener("toggle",()=>{if(compactMascot.panel.open&&phoneSheet.matches)viewSettings.open=false;});
  viewSettings.addEventListener("toggle",()=>{
    if(viewSettings.open){
      if(phoneSheet.matches){compactMascot.panel.open=false;document.querySelector('.room-tools-toggle[aria-expanded="true"]')?.click();}
      if(document.activeElement===viewSummary)viewClose.focus({preventScroll:true});
    }
    else if(!filled)resetViewSettings();
  });
  viewSettings.addEventListener("keydown",event=>{
    if(event.key==="Escape"&&viewSettings.open&&!filled){event.preventDefault();event.stopPropagation();viewSettings.open=false;viewSummary.focus({preventScroll:true});}
  });
  const bar = el("div", { className: "office-bar" }, sizeControl, compactMascot.panel, shelfButton, count);
  // 758 공간 칸(entry)은 같은 방에서 다시 쓰인다. 여기서 붙인 것은 close()에서 하나도 빠짐없이 뗀다(안 떼면 다시 열 때마다 쌓인다).
  const mounted=[bar, el("div",{className:"office-view-options"},formats), workStages.element, viewSettings, themeRow, stage, pad, motion,...(activity?[activity.panel]:[]),status];
  entry.append(...mounted);
  chat.append(shelf);
  // 정돈한 꾸밈(space-535.css)은 이 표시가 있는 공간에만 적용된다.
  entry.dataset.look=chat.dataset.spaceLook="gallery";
  chat.classList.add("office-open"); layout(); syncPad();
  const safePage = p => Math.floor(p.slot / 20);
  function choose(id,open=false) {
    const p = people.find(p => p.id === id);
    if (!p) return;
    selected = id; page = safePage(p); picker.value = id; pageSelect.value = String(page); activity?.select(p,open);draw();
    if(open)live?.ui.reveal();
  }
  picker.onchange = () => choose(picker.value,true);
  pageSelect.onchange = () => { page = Number(pageSelect.value); choose(people.find(p => safePage(p) === page)?.id); };
  view.onchange = () => { zoom = false; draw(); };
  function draw() {
    if (!alive) return;
    const speakers = [];
    for (let i = messages.length - 1; i >= 0 && speakers.length < 2; i--) {
      const m = messages[i], person = m.relayed_for || m.participant_id;
      if (m.text && people.some(p => p.id === person) && !speakers.some(s => s.person === person)) speakers.push({person, text:m.text});
    }
    const picked = people.find(p => p.id === selected);
    if (toggle) {
      toggle.hidden = !picked;
      toggle.textContent = picked?.on ? "비서 끄기" : "비서 켜기";
      toggle.setAttribute("aria-label", (picked?.name || "") + " " + toggle.textContent);
    }
    activity?.select(picked);
    const facts=records(),states=assistantStates({...facts,people});
    ledger?.keep(facts.now);paintStages(facts);
    const stateOf=id=>{const s=states.get(id);return {state:s?.state||"unknown",label:s?.label||"알 수 없음",started:s?.since,job:s?.job};};
    const mapped=!!samples[selected];
    replay.disabled=changeClip.disabled=!mapped||!studio;resetClip.hidden=!overrides[selected];
    if(!studio || !mapped || !picked?.on)motionInfo.textContent="방 활동 · "+stateOf(selected).label;
    const state={run,activity:stateOf,overrides,motionInfo,people,view:view.value,page,zoom,selected,speakers,angle,vertical,theme:stage.dataset.theme,look};
    if(flatLive || (!studio && !wants3D)) plan.render(state);
    else if(studio) studio.render(state);
    placePad();
    pushLive(facts);
  }
  function useFlat(reason) {
    generation++;
    const old = canvas;
    canvas = null;
    if (studio) { studio.dispose(); studio = null; }
    old?.remove(); overlay.replaceChildren(); flat.hidden = false;
    pressed(formats,"2d"); turn.hidden = true; focus.disabled = false;
    if(!flatLive)status.textContent = reason;
    draw();
  }
  async function start3D() {
    useFlat("");
    loading.hidden = false;
    const gen = generation;
    const target = el("canvas", { "aria-label": "입체 오피스" });
    canvas = target; stage.prepend(target);
    target.addEventListener("webglcontextlost", e => {
      e.preventDefault(); if (alive && gen === generation) {wants3D=false;useFlat("3D 연결이 끊겨 2D로 표시합니다.");}
    }, { once: true });
    try {
      const { createStudio } = await import("./studio.js");
      if (!alive || gen !== generation) return;
      const renderer = await createStudio(target, overlay, (kind, value) => {
        if (kind === "person") choose(value,true);
        else { view.value = value; zoom = false; draw(); }
      }, theme);
      if (!alive || gen !== generation) { renderer.dispose(); return; }
      studio = renderer; flat.hidden = !flatLive; pressed(formats,flatLive?"2d":"3d"); turn.hidden = flatLive; focus.disabled = false;
      if(!flatLive)status.textContent = ""; draw();
    } catch { if (alive && gen === generation) { wants3D=false; useFlat("이 기기에서는 2D 평면도로 표시합니다."); } }
    finally { if (alive && gen === generation && !liveOpening) loading.hidden = true; }
  }
  async function download(id) {
    try {
      const blob = await api.file(id);
      if (!alive || !blob) return;
      const url = URL.createObjectURL(blob);
      const link = el("a", { href: url, download: "첨부-" + id + "." + (blob.type.split("/")[1] || "image") });
      link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) { if (alive) sharedStatus.textContent = api.failure(err); }
  }
  function refresh() {
    if (!alive) return;
    const members = api.members();
    if (members !== lastRoster) {
      lastRoster = members;
      people = members.filter(p => p.kind === "assistant" && !p.is_owner)
        .map((p, index) => ({ id: p.participant_id, name: p.displayName || p.name, rawName:p.name, type: p.ai_type,
          slot: p.office_slot ?? index, on: p.assistant_enabled !== 0 && p.assistant_enabled !== false, revoked: p.revoked }))
        .filter(p => !p.revoked);
      const picked = people.find(p => p.id === selected) || people.find(p=>samples[p.id]) || people[0];
      selected = picked?.id || ""; page = picked ? safePage(picked) : 0;
      picker.replaceChildren(...(people.length ? people.map(p => option(p.id, (p.slot + 1) + " · " + p.name + (p.on ? " · 켜짐" : " · 꺼짐"))) : [option("", "비서 없음")]));
      picker.value = selected;
      const pages = [...new Set(people.map(safePage))];
      pageSelect.replaceChildren(...pages.map(p => option(String(p), (p * 20 + 1) + "–" + (p * 20 + 20) + "석"))); pageSelect.value = String(page);
      pageSelect.hidden = pages.length < 2;
      count.textContent = people.length + "명 · 켜짐 " + people.filter(p => p.on).length;
    }
    if (controller && Date.now()-lastThemeRead>60000){lastThemeRead=Date.now();recheck();}
    const previous=messages.at(-1)?.id;
    messages = api.messages();
    const latest=messages.at(-1);
    if(previous && latest?.id!==previous && latest?.human_origin)activity?.start();
    const shared = messages.map(m => ({ ...m, cards: documentCards(m.text) }))
      .filter(m => m.image || m.cards.length || m.text?.startsWith(notePrefix));
    const fingerprint = shared.map(m => [m.id, !!m.image, m.cards.length]).join("/");
    if (fingerprint !== lastFiles) {
      lastFiles = fingerprint;
      notes.replaceChildren(...shared.filter(m => m.text?.startsWith(notePrefix)).map(m => el("li", { text: m.text.slice(notePrefix.length) })));
      files.replaceChildren(...shared.flatMap(m => [
        ...(m.image ? [el("li", null, button("#" + m.id + " · " + m.image.mime, () => download(m.id)))] : []),
        ...m.cards.map(card => el("li", null, buildDocumentCard(card))),
      ]));
    }
    older.hidden = !api.more(); upload.disabled = !api.imageUploads(); draw();
  }
  refresh(); activity?.start();initialPosition();
  const access=activity?.roomThemes ?? roomThemes(api.roomId,api.themeAuth);
  themePicker(themeControls,{
    read:access.read,apply:api.guest?null:access.apply,failure:api.failure,initial:api.initialTheme,own:api.ownSpaces,
    onApplied:()=>channel?.postMessage(api.roomId),
    preview:async product=>{
      const rev=++themeGen;const chosen=await sceneData(product);
      if(!alive||rev!==themeGen)return;
      theme=chosen;stage.dataset.theme=product.room_scene;
      look=product.code?{key:JSON.stringify(product.code),props:chosen.props,picture:floorPicture(chosen)}:null;
      stage.style.setProperty("--scene-back",chosen.swatch[1]);stage.style.setProperty("--scene-floor",chosen.swatch[0]);
      live?.office.setScene(chosen);
      goFull();
      if(wants3D)await start3D();else useFlat("");
    },
  }).then(value=>{if(alive){controller=value;lastThemeRead=Date.now();}else value.dispose();})
    .catch(()=>{if(alive){goFull();if(wants3D)start3D();else useFlat("");}});
  return { refresh, expand: () => { wantFull = true; if (!lowPower) wants3D = true; if (theme) goFull(); }, toggle: api.toggle && (async (id, enabled) => {
    try { await api.toggle(id, enabled); }
    catch (err) { if (alive) status.textContent = api.failure(err); }
  }), close() {
    document.removeEventListener("fullscreenchange",screenChanged);document.removeEventListener("keydown",handleKey);document.removeEventListener("click",sheetYields,true);
    document.removeEventListener("keydown", walkKey); document.removeEventListener("keyup", walkKey); window.removeEventListener("blur", dropKeys);
    namesWatch.disconnect();
    delete chat.dataset.spaceLook; delete entry.dataset.look; delete entry.dataset.liveLoading;
    closeLive();
    if(document.fullscreenElement===entry)document.exitFullscreen().catch(()=>{});
    entry.classList.remove("studio-expanded","studio-fill","studio-live-flat");delete entry.dataset.presentation;motion.remove();
    activity?.close();
    for(const url of Object.values(overrides))URL.revokeObjectURL(url);
    const restore=anchor(); chatResize.disconnect(); timeline.removeEventListener("scroll",trackScroll);
    chatEdits.disconnect(); timeline.removeEventListener("scroll",trimChat); cancelAnimationFrame(trimFrame); timeline.style.removeProperty("--chat-cut"); timeline.style.removeProperty("--chat-next");
    if (roster?.isConnected) roster.open = rosterWasOpen;
    alive = false; generation++;themeGen++;controller?.dispose();channel?.close();window.removeEventListener("focus",recheck);themeRow.remove(); studio?.dispose(); plan.dispose(); chat.classList.remove("office-open","office-vertical","office-chat-squeezed");
    formats.parentElement.remove(); viewSettings.remove(); workStages.element.remove(); shelf.remove(); bar.remove(); toolbar.remove(); stage.remove(); status.remove();
    for(const part of mounted) part.remove();
    restore();
  } };
}
