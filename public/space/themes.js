import { el } from "../js/dom.js?v=2.3.0";
import { apiRequest } from "../js/api.js?v=2.3.0";

export const defaultScene = "gureumsongi-study";
let list;
export async function catalog() {
  if (list) return list;
  const r = await fetch("/space/themes.json", { credentials:"omit" });
  if (!r.ok) throw Error("테마 목록을 열 수 없습니다.");
  list = await r.json();
  return list;
}
export async function sceneData(product) {
  const r = await fetch("/space/themes/" + encodeURIComponent(product.room_scene) + ".json", {credentials:"omit"});
  if (!r.ok) throw Error("테마 자료를 불러올 수 없습니다.");
  return r.json();
}
export function roomThemes(id, auth) {
  const path="/api/rooms/"+encodeURIComponent(id)+"/room_scene";
  return {
    read: () => apiRequest(path,auth()),
    apply: (p, expected) => apiRequest(path,{...auth(),method:"PATCH",body:{product_id:p.id,version:p.version,expected_scene:expected}}),
  };
}
export async function themePicker(root, {read,apply,preview,initial,onApplied,failure}) {
  const products=await catalog();
  let saved, selection, editing=false, alive=true, request=0, pending=false;
  const select=el("select",{"aria-label":"공간 테마 미리보기"},...products.map(p=>el("option",{value:p.id,text:p.name})));
  const message=el("span",{role:"status",className:"theme-result"});
  const confirm=el("button",{type:"button",className:"btn btn-sm",text:"이 방에 적용",hidden:!apply});
  const cancel=el("button",{type:"button",className:"btn btn-sm",text:"미리보기 취소",hidden:true});
  root.replaceChildren(select,confirm,cancel,message);
  function sync() {
    select.value=selection.id;select.disabled=pending;
    confirm.disabled=pending||!apply||saved===selection.id||saved===undefined;
    cancel.hidden=!editing;cancel.disabled=pending;
  }
  function choose(id, edit) {
    selection=products.find(p=>p.id===id)||products[0];editing=edit;sync();
    message.textContent=editing ? selection.name+" 미리보기" : selection.name;
    Promise.resolve(preview(selection)).catch(()=>{if(alive)message.textContent="미리보기를 열 수 없습니다.";});
  }
  async function reload() {
    const gen=++request;
    try {
      const result=await read();
      if(!alive||gen!==request)return;
      const changed=saved!==result.room_scene;saved=result.room_scene;
      if(!selection)choose(initial||saved,Boolean(initial&&initial!==saved));
      else if(changed&&!editing&&!pending)choose(saved,false);
      else sync();
    } catch(err){if(alive&&gen===request){saved=undefined;if(!selection)choose(initial||defaultScene,!!initial);sync();message.textContent=failure(err);}}
  }
  select.onchange=()=>choose(select.value,true);
  cancel.onclick=()=>choose(saved,false);
  confirm.onclick=async()=>{
    if(!apply||pending||saved===undefined)return;
    const target=selection;pending=true;sync();
    try {
      const result=await apply(target,saved);
      if(!alive)return;
      saved=result.room_scene;choose(saved,false);message.textContent=target.name+" 적용됨";onApplied?.(target);
    } catch(err){if(alive){await reload();message.textContent=err.status===409?"다른 창에서 변경했습니다. 현재 테마를 확인한 뒤 다시 적용하세요.":failure(err);}}
    finally{pending=false;if(alive)sync();}
  };
  await reload();
  return {reload,dispose(){alive=false;request++;}};
}
