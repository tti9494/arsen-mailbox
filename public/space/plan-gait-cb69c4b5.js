import { stageMark } from "./office-feed.js";
import { boardChairs, seats, zones, portraitFor } from "./layout.js";
import { createSim } from "./office-sim.js";
import { createWalker, facing, sheetFor, spriteSize } from "./sprites-gait-cb69c4b5.js?v=3";
import { createMascot, mascotWalkRow } from "./mascot-gait-cb69c4b5.js?v=1";
import { el } from "../js/dom.js?v=2.3.0";

export function floorPlan(root, activate, mascot = createMascot()) {
  if (!document.querySelector("link[data-plan-sprites]")) {
    document.head.append(el("link", { rel: "stylesheet", href: "/space/sprites.css?v=2", dataset: { planSprites: "1" } }));
  }
  const map = el("div", {className:"plan-map"});
  const art = el("img", {className:"plan-art", alt:"", draggable:"false"});
  const markers = el("div", {className:"plan-markers"});
  const actors = el("div", {className:"plan-actors"});
  const captions = el("div", {className:"plan-speech"});
  map.append(art,markers,actors); root.append(map,captions);
  let state, fingerprint;
  const observer = new ResizeObserver(paint);
  observer.observe(map);

  // Assistants leave and return to their desks by the same rules as the full-screen office (office-sim.js), and the
  // mascot strolls on the same floor. Each browser stages this for itself; the room only shares who sits at which desk.
  const still = matchMedia("(prefers-reduced-motion:reduce)");
  const sim = createSim(), walkers = new Map(), desks = new Map();
  const mascotWalker = createWalker(false), mascotSeen = {};
  actors.append(mascotWalker.node);
  let frame = 0, last = 0, scene = null, themed = "", alive = true, heldWay = null, driving = false;

  function visibleMap() {
    return alive && !document.hidden && !root.hidden && root.isConnected && map.clientWidth > 0 && map.clientHeight > 0;
  }
  function paint() {
    if (!state || !visibleMap()) {
      cancelAnimationFrame(frame);
      frame = 0;
      return;
    }
    if (!frame) { last = performance.now(); frame = requestAnimationFrame(tick); }
    const { people, view, page, zoom, selected, speakers, theme, look, vertical } = state;
    const visible = people.filter(p => Math.floor(p.slot / 20) === page);
    const focus = seats[(people.find(p=>p.id===selected)?.slot || 0)%20];
    const area = zones.find(z=>z.id===view);
    const bounds = zoom && view==="map" ? [focus.x-3, focus.z-1.6, focus.x+3, focus.z+2.6] :
      area?.bounds || [-13.5,-9,13.5,9];
    const width=map.clientWidth, height=map.clientHeight;
    const rotated=vertical && height>width && (bounds[2]-bounds[0])>(bounds[3]-bounds[1]);
    const scale=Math.min((rotated?height:width)/(bounds[2]-bounds[0]), (rotated?width:height)/(bounds[3]-bounds[1]));
    const cx=(bounds[0]+bounds[2])/2, cz=(bounds[1]+bounds[3])/2;
    const point=(x,z)=>rotated ? [width/2-(z-cz)*scale,height/2+(x-cx)*scale] :
      [width/2+(x-cx)*scale,height/2+(z-cz)*scale];
    // The meeting view seats everyone at the board table, so nobody is drawn walking there.
    scene = { point, scale, bounds, rotated, visible, selected, roaming: view !== "meeting" };
    const src=look?.picture ?? "/space/themes/"+(theme || "study")+".webp"; // look: 내가 만든 공간
    if(art.getAttribute("src")!==src) art.src=src;
    const [mx,my]=point(0,0);
    Object.assign(art.style,{width:27*scale+"px",height:18*scale+"px",left:mx+"px",top:my+"px",
      transform:"translate(-50%,-50%) rotate("+(rotated?90:0)+"deg)"});
    const stageFor=id=>stageMark(state.activity?.(id).state);
    const key=JSON.stringify([width,height,visible.map(p=>[p.id,p.name,p.slot,p.type,p.on,p.rawName,stageFor(p.id)]),view,page,zoom,selected,speakers,vertical,look?.key ?? theme,mascot.avatar]);
    if(key===fingerprint) return;
    fingerprint=key;
    const focusId=markers.contains(document.activeElement) && document.activeElement.dataset.target;
    markers.replaceChildren(); desks.clear();
    const shown=new Set();
    function place(node,x,z) {
      const [px,py]=point(x,z);
      node.style.left=px+"px";node.style.top=py+"px";markers.append(node);
    }
    if(!area && !zoom) for(const zone of zones) {
      const [l,b,r,f]=zone.bounds;
      const zoneButton=el("button",{type:"button",className:"plan-zone",dataset:{target:zone.id},
        text:zone.name,onClick:()=>activate("zone",zone.id)});
      place(zoneButton,(l+r)/2,zone.id==="work" ? b+.48 : f-.57);
    }
    function actor(person,x,z){
      if(x<bounds[0]||x>bounds[2]||z<bounds[1]||z>bounds[3]) return;
      const {tile,identity}=portraitFor(person);
      const size=Math.max(12,Math.min(68,scale*1.52));
      const portrait=el("span",{className:"plan-avatar","aria-hidden":"true"});
      Object.assign(portrait.style,{width:size+"px",height:size+"px",backgroundPosition:
        identity ? (identity-3)*50+"% 0%" : (tile%4)*100/3+"% "+Math.floor(tile/4)*50+"%"});
      if(identity)portrait.classList.add("plan-original");
      const name=person.name+(person.on?" · ON":" · OFF");
      const active=selected===person.id,recent=speakers.some(s=>s.person===person.id);
      const button=el("button",{type:"button",className:"plan-person",title:name,"aria-label":name,
        "aria-pressed":String(active),dataset:{target:person.id,on:String(person.on),stage:stageFor(person.id)},onClick:()=>activate("person",person.id)},portrait);
      if(scale>20 || active || recent || area || zoom)button.append(el("span",{className:"plan-name",text:person.name}));
      shown.add(person.id);desks.set(person.id,button);place(button,x,z);
    }
    visible.forEach((person,i)=>{
      if(view==="meeting" && i>=boardChairs.length)return;
      const s=view==="meeting"?boardChairs[i]:seats[person.slot%20];
      actor(person,s.x,s.z+(view==="meeting"?.06:-.94));
    });
    captions.replaceChildren(...speakers.filter(s=>shown.has(s.person)).slice(0,width<480?1:2).map(s=>{
      const person=visible.find(p=>p.id===s.person);
      return el("span",{text:person.name+" · "+s.text,title:s.text});
    }));
    if(focusId) Array.from(markers.children).find(n=>n.dataset.target===focusId)?.focus({preventScroll:true});
    stage(0);
  }

  // The room's own records decide who is called back to a desk; the theme decides which floor is open.
  function follow() {
    const { people, page, theme = "study", look, activity } = state;
    const shown = people.filter(p => Math.floor(p.slot / 20) === page);
    sim.sync(shown.map(p => ({ id: p.id, slot: p.slot })));
    for (const p of shown) sim.setStatus(p.id, { on: p.on, state: activity?.(p.id).state || "unknown" });
    const wanted = look?.key ?? theme;
    if (wanted === themed) return;
    themed = wanted;
    if (look) { sim.setProps(look.props); mascot.clearRoute(); return; }
    fetch("/space/themes/" + encodeURIComponent(theme) + ".json", { credentials: "omit" })
      .then(r => r.ok ? r.json() : null)
      .then(data => { if (alive && data && themed === theme) { sim.setProps(data.props); mascot.clearRoute(); } })
      .catch(() => {});
  }
  // Draws one walker at its floor point. It walks while the point moves and stands, facing the way it came, once it stops.
  // A redraw between frames normally only moves the walker with the map.
  function show(walker, memory, x, z, dt, standing = false) {
    const { point, scale, bounds, rotated } = scene, size = spriteSize(scale);
    if (dt || standing) {
      const dx = x - memory.x, dz = z - memory.z, distance = memory.x == null ? 0 : Math.hypot(dx, dz);
      memory.x = x; memory.z = z;
      walker.step(!standing && distance > 1e-4 ? (rotated ? [-dz, dx] : [dx, dz]) : null, distance * scale / size);
    }
    const [px, py] = point(x, z);
    const outside = x < bounds[0] - .6 || x > bounds[2] + .6 || z < bounds[1] - .6 || z > bounds[3] + .9;
    walker.node.style.display = outside ? "none" : "";
    walker.place(px, py, size);
  }
  function stage(dt) {
    if (!scene) return;
    const moving = !still.matches;
    const roaming = moving && scene.roaming;
    if (moving && dt) sim.update(dt);
    if (roaming && dt) {
      mascot.advance(sim.nav, dt);
      // 방향 키·패드를 누르고 있는 동안 그 방향으로 걷는다(화면 기준 방향을 방 좌표로 바꾼다).
      if (heldWay && mascot.avatar) { mascot.drive(sim.nav, ...(scene.rotated ? [heldWay[1], -heldWay[0]] : heldWay), dt); driving = true; }
      else if (driving) { mascot.stop(); driving = false; }
    }
    if (!moving && !mascot.avatar) mascot.reset();
    if (!roaming) mascot.stop();
    mascotWalker.wear(mascot.avatar || "gureumsongi", Boolean(mascot.avatar));
    if (mascot.avatar) {
      const heading = scene.rotated ? [-mascot.dz, mascot.dx] : [mascot.dx, mascot.dz];
      mascotWalker.pose(facing(...heading), mascotWalkRow(mascot));
      show(mascotWalker, mascotSeen, mascot.x, mascot.z, 0);
    } else {
      if (mascotSeen.illustrated) {
        mascotSeen.x = mascot.x; mascotSeen.z = mascot.z; mascotWalker.step(null, 0);
      }
      show(mascotWalker, mascotSeen, mascot.x, mascot.z, dt, !roaming);
    }
    mascotSeen.illustrated = Boolean(mascot.avatar);
    const out = new Set();
    for (const person of scene.visible) {
      const body = sim.actors.get(person.id), desk = desks.get(person.id);
      const away = roaming && body && !(body.phase === "seated" && body.at === body.home);
      let walker = walkers.get(person.id);
      if (away) {
        out.add(person.id);
        if (!walker) {
          walker = createWalker(true); walker.memory = {};
          walker.node.dataset.target = person.id;
          walker.node.onclick = () => activate("person", person.id);
          walkers.set(person.id, walker); actors.append(walker.node);
          if (desk && document.activeElement === desk) walker.node.focus({ preventScroll: true });
        }
        const label = person.name + (person.on ? " · ON" : " · OFF");
        if (walker.label !== label) { walker.label = label; walker.node.title = label; walker.node.setAttribute("aria-label", label); walker.name.textContent = person.name; }
        const sheet = sheetFor(person);
        walker.wear(sheet.id, sheet.illustrated);
        walker.node.dataset.on = String(person.on);
        walker.node.setAttribute("aria-pressed", String(scene.selected === person.id));
        show(walker, walker.memory, body.x, body.z, dt);
      }
      if (desk) desk.style.display = away ? "none" : "";
    }
    for (const [id, walker] of walkers) {
      if (out.has(id)) continue;
      const focused = document.activeElement === walker.node;
      walker.node.remove(); walkers.delete(id);
      if (focused) desks.get(id)?.focus({ preventScroll: true });
    }
  }
  function tick(now) {
    frame = 0;
    if (!visibleMap()) return;
    stage(Math.min(.1, Math.max(0, (now - last) / 1000)));
    last = now;
    frame = requestAnimationFrame(tick);
  }
  document.addEventListener("visibilitychange", paint);
  return {
    move(dx, dy) {
      if (!visibleMap() || !scene?.roaming) return false;
      const moved = mascot.move(sim.nav, ...(scene.rotated ? [dy, -dx] : [dx, dy]), still.matches);
      if (moved && still.matches) stage(0);
      return moved;
    },
    // dx, dy: 화면 기준 방향(-1, 0, 1). 둘 다 0이면 멈춘다. 움직임을 줄인 기기에서는 한 걸음씩 옮긴다.
    hold(dx, dy) {
      const next = dx || dy ? [Math.sign(dx), Math.sign(dy)] : null;
      if (next && still.matches) { if (!heldWay) this.move(next[0], next[1]); heldWay = next; return; }
      heldWay = next;
    },
    render(next){
      if (!alive) return;
      state=next; follow(); paint();
    },
    dispose(){ alive=false; cancelAnimationFrame(frame); observer.disconnect(); document.removeEventListener("visibilitychange", paint); },
  };
}
