// Only device-scoped notification receipts live here. Mailbox credentials stay in the key store.
const storeName="mailbox-push-receipts-v1";
const clearStore = "mailbox-push-clear-v1";
const clearMarker = "/.mailbox-push-clear";
const forgetPrefix = "/.mailbox-push-forget/";
const validReceipt = /^[0-9a-f]{64}$/;
const lockDevice = work => navigator.locks ? navigator.locks.request(clearStore, work) : work();

async function clearState() {
  const marker = await caches.match(clearMarker, { cacheName: clearStore });
  return marker ? marker.json() : { pending: false, generation: "" };
}
export async function isPushDeviceClearing() {
  return Boolean(window.caches && (await clearState()).pending);
}
async function queueForget(queue, receipt) {
  if (typeof receipt !== "string" || !validReceipt.test(receipt)) return;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(receipt));
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  await queue.put(forgetPrefix + hash, new Response(null));
}
async function drainPushDevice(queue) {
  const cache = await caches.open(storeName);
  for (const key of await cache.keys()) {
    const stored = await cache.match(key);
    if (!stored) continue;
    const record = await stored.json().catch(() => null);
    await queueForget(queue, record?.receipt);
    await cache.delete(key);
  }
  const worker = await navigator.serviceWorker?.getRegistration("/");
  if (worker && [worker.active, worker.waiting, worker.installing].some(entry =>
    entry?.scriptURL === new URL("/mailbox-push-sw.js", location.origin).href)) {
    const notifications = await worker.getNotifications?.() ?? [];
    notifications.filter(notification => notification.tag.startsWith("mailbox-push-")).forEach(notification => notification.close());
    const subscription = await worker.pushManager?.getSubscription();
    if (subscription && !await subscription.unsubscribe() && await worker.pushManager.getSubscription()) {
      throw new Error("Push subscription is still active");
    }
  }
  const entries = (await queue.keys()).filter(key => new URL(key.url).pathname.startsWith(forgetPrefix));
  for (let start = 0; start < entries.length; start += 16) {
    const batch = entries.slice(start, start + 16);
    const hashes = batch.map(key => new URL(key.url).pathname.slice(forgetPrefix.length));
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(), 5000);
    try {
      const reply = await fetch("/api/push/forget", {
        method: "POST", mode: "same-origin", credentials: "omit", redirect: "error", cache: "no-store", keepalive: true,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ receipt_hashes: hashes }), signal: controller.signal,
      });
      if (!reply.ok || (await reply.json()).ok !== true) throw new Error("Push cleanup is pending");
    } finally {
      clearTimeout(deadline);
    }
    await Promise.all(batch.map(key => queue.delete(key)));
  }
}
export async function clearAllPushDevice() {
  if (!window.caches) return;
  const queue = await caches.open(clearStore);
  const previous = await clearState();
  const generation = previous.pending ? previous.generation : crypto.randomUUID();
  await queue.put(clearMarker, Response.json({ pending: true, generation }));
  await lockDevice(async () => {
    const current = await clearState();
    if (!current.pending) return;
    await drainPushDevice(queue);
    if ((await clearState()).generation === current.generation) {
      await queue.put(clearMarker, Response.json({ pending: false, generation: current.generation }));
    }
  });
}

const devicePath=(room,me)=>"/.mailbox-push/"+encodeURIComponent(room)+"/"+encodeURIComponent(me);
export async function pushDevice(room,me){
  if(!window.caches || await isPushDeviceClearing())return null;
  const cache=await caches.open(storeName), response=await cache.match(devicePath(room,me));
  const record = response ? await response.json() : null;
  return record?.pending ? null : record;
}
export async function clearPushDevice({room,owner=false}){
  if(!window.caches)return;
  const cache=await caches.open(storeName);
  for(const url of await cache.keys()){
    const r=await (await cache.match(url)).json();
    if((owner&&r.owner)||(!owner&&r.room===room&&!r.owner)){
      await cache.delete(url);
      await fetch("/api/push/forget",{method:"POST",credentials:"omit",cache:"no-store",keepalive:true,
        headers:{"Content-Type":"application/json"},body:JSON.stringify({receipt:r.receipt})}).catch(()=>{});
    }
  }
}
export function pushSettings(el,room,me,owner,api){
  const root=el("section",{className:"chat-settings-section"});
  if(!room||!me||!api)return root;
  const status=el("p",{className:"field-hint",role:"status"});
  const toggle=el("button",{type:"button",className:"btn",text:"백그라운드 푸시 켜기"});
  const test=el("button",{type:"button",className:"btn",text:"내 기기로 시험 알림 보내기"});
  const hide=el("input",{type:"checkbox"});hide.checked=true;
  root.append(el("h3",{className:"chat-settings-section-title",text:"탭을 닫은 뒤 알림"}),toggle,test,el("label",{className:"check-row"},hide,"잠금화면에 글 내용 숨기기"),status);
  let config,reg,record,busy=true;
  function paint(){
    toggle.textContent=record?"이 방 푸시 해지":"백그라운드 푸시 켜기";
    toggle.disabled=busy||(!record&&(!config?.available||Notification.permission==="denied"));
    test.disabled=busy||!record||!config?.available;hide.disabled=test.disabled;hide.checked=record?.hide_preview??true;
  }
  async function act(fn){
    if(busy)return;busy=true;paint();
    try{await fn();}catch{status.textContent="요청을 완료하지 못했습니다. 권한과 연결을 확인해 주세요.";}
    finally{busy=false;paint();}
  }
  paint();
  if(!window.isSecureContext||!("serviceWorker" in navigator)||!window.PushManager||!window.Notification||!window.caches){
    status.textContent="이 환경에서는 웹 푸시를 사용할 수 없습니다. iPhone은 홈 화면 웹 앱에서 확인해 주세요.";return root;
  }
  const cache=()=>caches.open(storeName),path=devicePath(room,me);
  const register=()=>navigator.serviceWorker.register("/mailbox-push-sw.js",{scope:"/"}).then(()=>navigator.serviceWorker.ready);
  async function save(sub, item, starting) {
    await lockDevice(async () => {
      const before = await clearState();
      if (before.pending || before.generation !== starting.generation) throw new Error("Push cleanup is pending");
      const receipts = await cache();
      await receipts.put(path, Response.json({ ...item, pending: true }));
      try {
        await api("", "POST", { receipt: item.receipt, endpoint: sub.endpoint, hide_preview: item.hide_preview });
        await receipts.put(path, Response.json(item));
      } finally {
        const after = await clearState();
        if (after.pending || after.generation !== before.generation) {
          const queue = await caches.open(clearStore);
          await queueForget(queue, item.receipt);
          await receipts.delete(path);
          if (!after.pending) {
            await queue.put(clearMarker, Response.json({ pending: true, generation: after.generation }));
            window.dispatchEvent(new Event("mailbox-push-clear-pending"));
          }
          throw new Error("Push cleanup is pending");
        }
      }
      record = item;
    });
  }
  Promise.all([api("","GET"),pushDevice(room,me)]).then(async([c,r])=>{
    config=c;record=r;
    if(c.available){
      reg=await register();
      if(record && !await reg.pushManager.getSubscription()){
        await api("","DELETE",{receipt:record.receipt});await (await cache()).delete(path);record=null;
      }
    }
    status.textContent=!c.available?"서버의 웹 푸시 설정을 기다리고 있습니다.":Notification.permission==="denied"?"브라우저 알림 권한이 꺼져 있습니다.":"이 방의 새 글을 이 기기로 받습니다. 글 내용은 기본으로 숨깁니다.";
  }).catch(()=>{status.textContent="이 기기의 푸시 상태를 확인할 수 없습니다.";}).finally(()=>{busy=false;paint();});
  toggle.onclick=()=>act(async()=>{
    if(record){
      await api("","DELETE",{receipt:record.receipt});const c=await cache();await c.delete(path);record=null;
      if((await c.keys()).length===0)await (await reg?.pushManager.getSubscription())?.unsubscribe();
      status.textContent="이 방의 푸시를 해지했습니다.";return;
    }
    const starting = await clearState();
    if (starting.pending) throw new Error("Push cleanup is pending");
    if(await Notification.requestPermission()!=="granted"){status.textContent="알림 권한을 허용해야 구독할 수 있습니다.";return;}
    const key=Uint8Array.from(atob(config.applicationServerKey.replaceAll("-","+").replaceAll("_","/")),x=>x.charCodeAt(0));
    const sub=await reg.pushManager.getSubscription()||await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
    const receipt=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,"0")).join("");
    try { await save(sub,{room,me,owner,receipt,hide_preview:true},starting); }
    catch (error) {
      const current = await clearState();
      if (current.pending || current.generation !== starting.generation) await sub.unsubscribe();
      throw error;
    }status.textContent="이 방의 푸시를 구독했습니다.";
  });
  hide.onchange=()=>{const enabled=hide.checked;return act(async()=>{
    const starting = await clearState();
    if (starting.pending) throw new Error("Push cleanup is pending");
    await save(await reg.pushManager.getSubscription(),{...record,hide_preview:enabled},starting);status.textContent=enabled?"잠금화면에서 글 내용을 숨깁니다.":"잠금화면에 새 글의 앞부분이 표시됩니다.";});};
  test.onclick=()=>act(async()=>{await api("/test","POST",{receipt:record.receipt});status.textContent="이 기기의 푸시 서비스가 시험 요청을 받았습니다.";});
  return root;
}
