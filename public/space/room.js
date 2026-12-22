import {assistantStates,createFeed,local,roomReads} from "./office-feed.js";
import {samples} from "./seated-media.js";
import { floorPlan } from "./plan.js?v=2";
import { createMascot, mascotControls } from "./mascot.js?v=1";
import { roomThemes, themePicker, sceneData } from "./themes.js";
import { el, resolveLastCheckedSeconds } from "../js/dom.js?v=2.3.0";
import { buildDocumentCard, documentCards } from "../js/chat-document-cards.js";

const notePrefix = "공유 메모\n";
const areas = [["map", "오피스 맵"], ["meeting", "대회의실"], ["work", "동쪽 작업실"],["west","서쪽 작업실"], ["command", "지휘실"], ["cafe", "커피바·라운지"]];
const button = (label, click) => el("button", { type: "button", className: "btn btn-sm", text: label, onClick: click });
const option = (value, text) => el("option", { value, text });

export function mountSpace(entry, api) {
  if (!document.querySelector("link[data-room-space]")) {
    document.head.append(el("link", { rel: "stylesheet", href: "/space/room.css?v=2.16.0&office=2", dataset: { roomSpace: "1" } }));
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
  const chatResize=new ResizeObserver(()=>{if(pinned) timeline.scrollTop=timeline.scrollHeight;});
  chatResize.observe(timeline);
  const roster = !api.guest && matchMedia("(min-width:1000px)").matches && document.getElementById("workspace-members");
  const rosterWasOpen = roster?.open;
  if (roster) roster.open = true;
  const view = el("select", { "aria-label": "공간 구역" }, ...areas.map(([id, name]) => option(id, name)));
  const picker = el("select", { "aria-label": "비서 자리" });
  const count = el("output", { "aria-live": "polite" });
  const status = el("span", { role: "status", className: "office-status" });
  const overlay = el("div", { className: "office-overlay" });
  const flat = el("div", { className: "office-flat", "aria-label": "2D 좌석 지도" });
  const stage = el("div", { className: "office-stage" }, flat, overlay);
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
  let lastRoster, lastFiles, theme, themeGen=0, controller, lastThemeRead=0;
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
    compactMascot.refresh();
    if (id && !live && !flatLive && wants3D) showMascotMap();
    else draw();
  }
  function showMascotMap() {
    wants3D = false;
    api.remember?.({format:"2d"});
    useFlat("");
  }
  const compactMascot = mascotControls(mascot, chooseMascot, (dx, dy) => {
    if (!flatLive && wants3D) showMascotMap();
    return plan.move(dx, dy);
  });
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
  let filled=false,native=false,restorePosition=null;
  const sizeControl=button("전체화면",()=>{
    if(filled){
      filled=false;
      if(document.fullscreenElement===entry)document.exitFullscreen().catch(()=>{});
      fitScreen();return;
    }
    restorePosition=anchor();
    filled=true;fitScreen();sizeControl.focus();
    if(document.fullscreenEnabled && entry.requestFullscreen)entry.requestFullscreen().catch(()=>{});
  });
  function fitScreen(){
    native=filled&&document.fullscreenElement===entry;
    entry.classList.toggle("studio-expanded",filled);
    entry.classList.toggle("studio-fill",filled);
    entry.dataset.presentation=native?"native":filled?"fill":"compact";
    sizeControl.textContent=filled?"전체화면 닫기":"전체화면";
    sizeControl.setAttribute("aria-expanded",String(filled));
    syncLive();
    if(!filled&&restorePosition){restorePosition();restorePosition=null;sizeControl.focus({preventScroll:true});}
  }
  // Leaving native fullscreen, by Esc or the browser's own control, closes the expanded view with it.
  function screenChanged(){
    const now=document.fullscreenElement===entry;
    if(now&&!filled){document.exitFullscreen().catch(()=>{});return;}
    if(native&&!now)filled=false;
    fitScreen();
  }
  // The expanded stage uses the live office while the compact room keeps its own renderer.
  let live=null,liveRun=0,liveOpening=false,liveFailure="",flatLive=false;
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
    }
  }
  function fallbackLive(reason,desktopReason="이 기기에서는 기존 보기로 표시합니다."){
    liveFailure=touch?reason:desktopReason;
    syncLive();status.textContent=liveFailure;
    sizeControl.focus({preventScroll:true});
  }
  async function openLive(){
    const turn=++liveRun;
    let ui,office;
    liveOpening=true;
    try{
      if(!document.querySelector("link[data-office-live]")){
        const sheet=el("link",{rel:"stylesheet",href:"/space/office.css?v=2",dataset:{officeLive:"1"}});
        const loaded=new Promise(done=>{sheet.onload=sheet.onerror=done;});
        document.head.append(sheet);await loaded;
      }
      const [{createOffice},{createOfficeUi}]=await Promise.all([import("./office.js?v=3"),import("./office-ui.js?v=3")]);
      if(!alive||turn!==liveRun)return;
      const liveMascot = mascotControls(mascot, chooseMascot, (dx, dy) => live?.office.moveMascot(dx, dy));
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
      office.setInsets(ui.insets(),true);office.overview();pushLive();activity?.officeOpened?.(office);ui.canvas.focus({preventScroll:true});
    }catch{
      if(alive&&turn===liveRun)fallbackLive("이 기기에서는 3D를 열 수 없어 2D로 표시합니다.");
    }finally{
      liveOpening=false;
      if(!live){
        office?.dispose();ui?.dispose();entry.classList.remove("studio-live");
        if(alive){syncLive();if(filled&&liveFailure)sizeControl.focus({preventScroll:true});}
      }
    }
  }
  function closeLive(){
    liveRun++;
    if(!live)return;
    clearInterval(live.timer);live.office.dispose();live.ui.dispose();live=null;entry.classList.remove("studio-live");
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
    return {now:Date.now(),members,questions:api.questions?.(),studio:activity?.snapshot()??null,reads:firstReads(),
      checks:new Map([...members].map(([id,p])=>[id,resolveLastCheckedSeconds(p)])),
      names:new Map([...members].map(([id,p])=>[id,p.displayName||p.name]))};
  }
  function pushLive(facts=records()){
    if(!alive||!live)return;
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
  const toolbar = el("div", { className: "office-toolbar" }, view, pageSelect, picker, toggle, focus, turn);
  const themeRow=el("div",{className:"room-theme-row"});
  const themeTrigger=button("공간 테마",()=>{themeRow.hidden=!themeRow.hidden;themeTrigger.setAttribute("aria-expanded",String(!themeRow.hidden));});
  themeRow.hidden=true;
  const themeControls=el("div",{className:"theme-controls"});
  const store=el("a",{href:"/store?room="+encodeURIComponent(api.roomId),target:"_blank",rel:"noopener",text:"무료 테마 스토어"});
  themeRow.append(themeControls,store);
  const bar = el("div", { className: "office-bar" }, count, sizeControl, themeTrigger, shelfButton);
  entry.append(bar, el("div",{className:"office-view-options"},formats,layouts,compactMascot.panel), themeRow, toolbar, stage, motion,...(activity?[activity.panel]:[]),status);
  chat.append(shelf);
  chat.classList.add("office-open"); layout();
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
    ledger?.keep(facts.now);
    const stateOf=id=>{const s=states.get(id);return {state:s?.state||"unknown",label:s?.label||"알 수 없음",started:s?.since,job:s?.job};};
    const mapped=!!samples[selected];
    replay.disabled=changeClip.disabled=!mapped||!studio;resetClip.hidden=!overrides[selected];
    if(!studio || !mapped || !picked?.on)motionInfo.textContent="방 활동 · "+stateOf(selected).label;
    const state={run,activity:stateOf,overrides,motionInfo,people,view:view.value,page,zoom,selected,speakers,angle,vertical,theme:stage.dataset.theme};
    if(flatLive || (!studio && !wants3D)) plan.render(state);
    else if(studio) studio.render(state);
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
    useFlat("3D 공간 여는 중");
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
      picker.replaceChildren(...(people.length ? people.map(p => option(p.id, (p.slot + 1) + " · " + p.name + (p.on ? " · ON" : " · OFF"))) : [option("", "비서 없음")]));
      picker.value = selected;
      const pages = [...new Set(people.map(safePage))];
      pageSelect.replaceChildren(...pages.map(p => option(String(p), (p * 20 + 1) + "–" + (p * 20 + 20) + "석"))); pageSelect.value = String(page);
      pageSelect.hidden = pages.length < 2;
      count.textContent = people.length + "명 · " + people.filter(p => p.on).length + " ON";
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
    read:access.read,apply:api.guest?null:access.apply,failure:api.failure,
    onApplied:()=>channel?.postMessage(api.roomId),
    preview:async product=>{
      const rev=++themeGen;const chosen=await sceneData(product);
      if(!alive||rev!==themeGen)return;
      theme=chosen;stage.dataset.theme=product.room_scene;
      stage.style.setProperty("--scene-back",chosen.swatch[1]);stage.style.setProperty("--scene-floor",chosen.swatch[0]);
      live?.office.setScene(chosen);
      if(wants3D)await start3D();else useFlat("");
    },
  }).then(value=>{if(alive){controller=value;lastThemeRead=Date.now();}else value.dispose();})
    .catch(()=>{if(alive){if(wants3D)start3D();else useFlat("");}});
  return { refresh, toggle: api.toggle && (async (id, enabled) => {
    try { await api.toggle(id, enabled); }
    catch (err) { if (alive) status.textContent = api.failure(err); }
  }), close() {
    document.removeEventListener("fullscreenchange",screenChanged);document.removeEventListener("keydown",handleKey);
    closeLive();
    if(document.fullscreenElement===entry)document.exitFullscreen().catch(()=>{});
    entry.classList.remove("studio-expanded","studio-fill","studio-live-flat");delete entry.dataset.presentation;motion.remove();
    activity?.close();
    for(const url of Object.values(overrides))URL.revokeObjectURL(url);
    const restore=anchor(); chatResize.disconnect(); timeline.removeEventListener("scroll",trackScroll);
    if (roster?.isConnected) roster.open = rosterWasOpen;
    alive = false; generation++;themeGen++;controller?.dispose();channel?.close();window.removeEventListener("focus",recheck);themeRow.remove(); studio?.dispose(); plan.dispose(); chat.classList.remove("office-open","office-vertical");
    formats.parentElement.remove(); shelf.remove(); bar.remove(); toolbar.remove(); stage.remove(); status.remove(); restore();
  } };
}
