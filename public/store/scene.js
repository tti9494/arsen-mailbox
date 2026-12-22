import { catalog, sceneData, roomThemes } from "../space/themes.js";
import { apiRequest } from "../js/api.js?v=2.3.0";
import { el } from "../js/dom.js?v=2.3.0";
import { getSpaceKey, parsePastedKeyInput } from "../js/keystore.js?v=2.3.0&entry=1";
const $=id=>document.getElementById(id);
const products=await catalog(), params=new URLSearchParams(location.search);
let ownerKey = getSpaceKey();
let selected, saved, epoch=0, roomGen=0, studio, request=false;
const channel=typeof BroadcastChannel==="function"?new BroadcastChannel("mailbox-room-scene"):null;
const entry=id=>roomThemes(id,()=>({spaceKey:ownerKey}));
function controls(){ $("apply").disabled=request||!saved||saved===selected?.id; $("rooms").disabled=request; }
function fallback(container,product){
  container.replaceChildren(el("div",{className:"office-flat"},el("strong",{text:product.name}),...["대회의실","업무 섬","지휘실","커피바·라운지"].map(text=>el("span",{text}))));
}
async function preview(product) {
  const current=++epoch;selected=product;controls();studio?.dispose();studio=null;
  const box=$("preview");box.dataset.theme=product.room_scene;fallback(box,product);
  $("name").textContent=product.name;$("description").textContent=product.summary;
  for(const b of $("cards").children)b.setAttribute("aria-pressed",String(b.dataset.id===product.id));
  try {
    const theme=await sceneData(product);if(current!==epoch)return;
    box.style.setProperty("--scene-floor",theme.swatch[0]);box.style.setProperty("--scene-back",theme.swatch[1]);
    if(navigator.connection?.saveData || (navigator.deviceMemory&&navigator.deviceMemory<=2))return;
    const {createStudio}=await import("../space/studio.js");if(current!==epoch)return;
    const canvas=el("canvas",{"aria-label":product.name+" 3D 미리보기"}),pins=el("div",{className:"office-overlay"});
    box.replaceChildren(canvas,pins);let lost=false;
    canvas.addEventListener("webglcontextlost",e=>{e.preventDefault();lost=true;if(current===epoch)fallback(box,product);});
    const rendered=await createStudio(canvas,pins,()=>{},theme);
    if(current!==epoch||lost){rendered.dispose();return;}
    studio=rendered;studio.render({people:[],view:"map",page:0,zoom:false,selected:"",speakers:[],angle:0});
  } catch { if(current===epoch)fallback(box,product); }
}
async function readRoom() {
  const id=$("rooms").value,gen=++roomGen;saved=null;controls();
  if(!id)return;
  $("enter").href="/app/"+encodeURIComponent(id)+"/";
  try { const result=await entry(id).read();if(gen!==roomGen)return;saved=result.room_scene;
    $("feedback").textContent="현재 테마 · "+(products.find(p=>p.id===saved)||products[0]).name; }
  catch {if(gen===roomGen)$("feedback").textContent="방을 열 수 없습니다. 공간 열쇠를 확인하세요.";}
  if(gen===roomGen)controls();
}
async function loadRooms() {
  if(!ownerKey)return;
  try {
    const {rooms}=await apiRequest("/api/rooms",{spaceKey:ownerKey});
    $("unlock").hidden=true;$("target").hidden=false;
    $("rooms").replaceChildren(...rooms.map(r=>el("option",{value:r.room_id,text:r.name})));
    if(rooms.some(r=>r.room_id===params.get("room")))$("rooms").value=params.get("room");
    if(!rooms.length)$("feedback").textContent="적용할 방이 없습니다.";
    await readRoom();
  } catch {$("unlock").hidden=false;$("target").hidden=true;$("feedback").textContent="공간 열쇠로 내 방을 다시 열어 주세요.";}
}
$("unlock").onsubmit=e=>{e.preventDefault();const parsed=parsePastedKeyInput($("key").value);$("key").value="";
 if(parsed?.type!=="space"){$("feedback").textContent="방장의 공간 열쇠를 입력하세요.";return;}
 ownerKey=parsed.key;loadRooms();};
$("rooms").onchange=readRoom;
$("apply").onclick=async()=>{
 if(request||!saved||!selected)return;
 const id=$("rooms").value,product=selected;request=true;controls();
 try {const result=await entry(id).apply(product,saved);saved=result.room_scene;channel?.postMessage(id);$("feedback").textContent=product.name+" 적용됨";}
 catch(err){await readRoom();$("feedback").textContent=err.status===409?"다른 창에서 방 테마를 변경했습니다. 다시 확인하세요.":"적용하지 못했습니다. 방장 권한을 확인하세요.";}
 finally{request=false;controls();}
};
if(channel)channel.onmessage=e=>{if(e.data===$("rooms").value&&!request)readRoom();};
for(const p of products)$("cards").append(el("button",{type:"button",className:"btn",dataset:{id:p.id},onClick:()=>preview(p),text:p.name}));
const requested=params.get("product");
const linked=products.find(p=>p.id===requested);
if(requested && !linked){
  const hint=el("p",{text:"이 링크의 상품은 무료 공간 테마 목록에 없습니다. 아래에서 방에 적용할 테마를 선택하세요."});
  $("cards").before(hint);
}
await preview(linked||products[0]);await loadRooms();
