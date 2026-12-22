import "./device-storage.js";
import { apiRequest } from "./api.js";
import { getSpaceKey, isValidSpaceKey } from "./keystore.js?v=2.3.0&entry=3";
import { errorMessage } from "./constants.js";
import { initTheme } from "./theme.js";

initTheme();
const at = id => document.getElementById(id);
const product = new URLSearchParams(location.search).get("product");
const labels = {"gureumsongi-study":"구름송이 서재"};
let key = "", current = null, revision = 0;
at("product").textContent = Object.hasOwn(labels,product) ? labels[product] : "작품을 다시 선택해 주세요.";
at("unlock").hidden = !Object.hasOwn(labels,product);
if (!at("unlock").hidden) at("back").href = "/store?product=" + encodeURIComponent(product);
const rooms = "/api/room-store/rooms";
const endpoint = () => rooms + "/" + encodeURIComponent(at("room").value) + "/settings";
function writable(ready) {
  at("apply").disabled = !ready;
  at("disable").disabled = !ready || !current;
}
function failure(error) {
  if (error.status === 401 || error.status === 403) {
    key = ""; current = null; ++revision;
    at("room").replaceChildren(); at("editor").hidden = true; at("unlock").hidden = false;
    at("status").textContent = "스토어 로그인과 이 계정에 연결한 공간의 공간 열쇠를 확인해 주세요.";
  } else at("status").textContent = errorMessage(error);
}
async function refresh() {
  const expected = ++revision;
  writable(false); current = null; at("current").textContent = "";
  const data = await apiRequest(endpoint(),{spaceKey:key});
  if (revision !== expected) return;
  current = data.settings.find(s => s.product_id === product)?.version || null;
  at("current").textContent = current ? "적용 중 · v" + current : "이 방에 적용하지 않았어요.";
  writable(true);
}
at("proof").addEventListener("submit",async event => {
  event.preventDefault();
  const field = at("key");
  const value = field.value.trim() || getSpaceKey();
  field.value = "";
  if (!isValidSpaceKey(value)) {at("status").textContent = "공간 열쇠를 입력해 주세요.";return;}
  const submit = event.submitter;
  if (submit) submit.disabled = true;
  try {
    const data = await apiRequest(rooms,{spaceKey:value});
    const item = data.products.find(p => p.id === product);
    if (!item || !data.rooms.length) {
      at("status").textContent = !item ? "이 작품의 호환되는 이용권이 필요해요." : "공간에 방을 만든 뒤 다시 열어 주세요.";
      return;
    }
    key=value;
    at("room").replaceChildren(...data.rooms.map(r=>new Option(r.name,r.id)));
    at("version").replaceChildren(...item.versions.map(v=>new Option("v"+v+(v===item.version?" · 최신":" · 이전 버전"),v)));
    at("version").value=item.version;
    at("unlock").hidden=true; at("editor").hidden=false; at("status").textContent="";
    await refresh();
  } catch (error) {failure(error);} finally {if (submit) submit.disabled=false;}
});
at("room").addEventListener("change",()=>{at("status").textContent="";refresh().catch(failure);});
async function save(version) {
  writable(false); at("room").disabled = at("version").disabled = true;
  try {
    await apiRequest(endpoint(),{spaceKey:key,method:"POST",body:{product_id:product,version,expected_version:current}});
    await refresh();
    at("status").textContent = version ? "선택한 방에 적용했어요." : "선택한 방에서 해제했어요.";
  } catch (error) {
    if (error.status===409) {
      try {await refresh();at("status").textContent="설정이 변경됐어요. 현재 버전을 확인해 주세요.";}
      catch (refreshError) {failure(refreshError);}
    } else {failure(error); if (key) writable(true);}
  } finally {at("room").disabled = at("version").disabled = false;}
}
at("apply").addEventListener("click",()=>save(at("version").value));
at("disable").addEventListener("click",()=>save(null));
window.addEventListener("pagehide",()=>{key=""; at("key").value=""; at("room").replaceChildren(); at("editor").hidden=true;});
window.addEventListener("pageshow",e=>{if(e.persisted)location.reload();});
