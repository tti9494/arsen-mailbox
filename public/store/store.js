import { el } from "/js/dom.js?v=2.3.0";

const at = id => document.getElementById(id);
let products = [], product, me, purchases = [];
let compared = false, requestNumber = 0;
const notice = text => { at("status").textContent = text; };
const button = (label, click, primary = false) => el("button", {
  type:"button", text:label, className:primary ? "primary" : "", onClick:click,
});

async function api(path, body) {
  const res = await fetch(path, {method:body ? "POST" : "GET", cache:"no-store", credentials:"same-origin",
    ...(body ? {headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)} : {})});
  if (res.status === 429) {
    const message = (await res.json()).error === "rate_limited" ? "변경 요청이 많아요. 잠시 후 다시 시도해 주세요." : "오늘의 사용 한도에 도달했어요.";
    throw new Error(message);
  }
  if (!res.ok) throw new Error(({401:"계정을 확인하려면 로그인해 주세요.",403:"이 방의 관리 권한이나 작품 이용권을 확인해 주세요.",
    409:"현재 우편함에서 지원하지 않는 버전입니다."})[res.status] || "불러오지 못했어요. 다시 시도해 주세요.");
  return res.json();
}
function guard(action) {
  return async () => { try { await action(); } catch (error) { notice(error.message); } };
}
function sampleLine(message) {
  return el("div", {className:"sample-line " + message.role}, el("small", {text:message.sender_name}), el("p", {text:message.text}));
}
function drawPreview() {
  const sample = at("sample");
  if (!compared && product.kind === "theme") {
    sample.dataset.storeSkin = product.id; sample.dataset.storeVersion = product.version;
  } else { delete sample.dataset.storeSkin; delete sample.dataset.storeVersion; }
  sample.replaceChildren(el("div", {className:"sample-title"}, el("img",{src:product.badge,alt:"",width:48,height:48}),
    el("h2",{text:product.preview.room_title})));
  const chat = el("div", null, ...product.preview.sample_messages.map(sampleLine));
  sample.append(chat);
}
function drawProduct() {
  at("products").replaceChildren(...products.map(p => el("button", {type:"button",text:p.name,"aria-pressed":String(p === product),
    onClick:guard(async () => { product=p; compared=false; at("compare").setAttribute("aria-pressed","false"); notice(""); drawProduct(); await drawControls(); })})));
  at("details").replaceChildren(el("p", {className:"muted",text:product.creator + " · " + (product.tier === "free" ? "무료 테마" : "시험 이용권 전용")}),
    el("h2", {text:product.name}), el("p",{text:product.summary}),
    el("p",{className:"muted",text:"v" + product.version + " · 우편함 " + product.minimum + " 이상 · " + (product.available ? "호환" : "업데이트 필요")}));
  drawPreview();
}
async function restore() {
  const epoch = ++requestNumber;
  me = null; purchases = [];
  at("purchases").replaceChildren(); at("controls").replaceChildren();
  const account = await api("/api/store/me");
  const owned = account.signed_in ? (await api("/api/store/purchases")).purchases : [];
  if (epoch !== requestNumber) return;
  me = account.signed_in; purchases = owned;
  at("purchases").replaceChildren(el("p",{text:me ? (owned.length ? "내 구매 · " +
    owned.map(row => products.find(p => p.id === row.product_id)?.name || "이전 작품").join(", ") : "아직 획득한 작품이 없어요.") : "로그인하면 계정에 저장된 작품을 복원할 수 있어요."}));
  await drawControls();
}
async function drawControls() {
  const box = at("controls");
  box.replaceChildren();
  if (!product.available) return;
  if (!me) {box.append(el("p",null,el("a",{href:"/account",text:"로그인해 내 방에 적용"}))); return;}
  const owned = purchases.some(row => row.product_id === product.id);
  if (!owned) {
    if (product.tier === "free") box.append(button("무료로 받기",guard(async () => {
      await api("/api/store/claim/" + product.id,{}); await restore(); notice("내 구매에 저장했어요.");
    }),true));
    else box.append(el("p",{text:"미리보기로 체험할 수 있어요. 내 방에 적용하려면 시험 이용권이 필요해요."}));
    return;
  }
  box.append(button("내 방에 적용", () => {
    location.assign("/go/mailbox?destination=apply&product=" + encodeURIComponent(product.id));
  },true));
}
at("mode").addEventListener("click", () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  root.dataset.theme = dark ? "light" : "dark"; at("mode").textContent = dark ? "어둡게" : "밝게";
});
at("mode").textContent = matchMedia("(prefers-color-scheme: dark)").matches ? "밝게" : "어둡게";
at("compare").addEventListener("click", () => {
  if (!product) return;
  compared=!compared; at("compare").setAttribute("aria-pressed",String(compared)); drawPreview();
});
at("restore").addEventListener("click",guard(restore));
window.addEventListener("pageshow", e => { if (e.persisted) guard(restore)(); });
await guard(async () => {
  products=(await api("/api/store/catalog")).products; product=products.find(p => p.id === new URLSearchParams(location.search).get("product")) || products[0]; drawProduct(); await restore();
})();
