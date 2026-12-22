// Empty Web Push only wakes this worker. Notification text is retrieved from the mailbox origin.
const receiptStore="mailbox-push-receipts-v1";
async function clearState(){
  const state = await caches.match("/.mailbox-push-clear", { cacheName: "mailbox-push-clear-v1" });
  return state ? state.json() : { pending: false, generation: "" };
}
self.addEventListener("push",event=>{
  event.waitUntil((async()=>{
    const initial=await clearState();
    if(initial.pending)return;
    const cache=await caches.open(receiptStore);
    const tabs=await self.clients.matchAll({type:"window",includeUncontrolled:true});
    for(const key of await cache.keys()){
      const response=await cache.match(key);if(!response)continue;
      const device=await response.json();
      if(device.pending)continue;
      try{
        const before=await clearState();
        if(before.pending||before.generation!==initial.generation)return;
        const r=await fetch("/api/push/inbox",{method:"POST",credentials:"omit",cache:"no-store",redirect:"error",
          headers:{"Content-Type":"application/json"},body:JSON.stringify({receipt:device.receipt})});
        if(!r.ok)continue;
        const {notice}=await r.json();
        if(!notice||notice.room!==device.room)continue;
        const route=(notice.owner?"/app/":"/r/")+encodeURIComponent(notice.room)+"/";
        if(!notice.test && tabs.some(t=>new URL(t.url).pathname.replace(/\/$/,"")===route.slice(0,-1)&&t.focused&&t.visibilityState==="visible"))continue;
        const current=await cache.match(key);if(!current)continue;
        const policy=await current.json();
        if(policy.pending||policy.receipt!==device.receipt)continue;
        const ready=await clearState();
        if(ready.pending||ready.generation!==initial.generation)return;
        await self.registration.showNotification(notice.title,{body:policy.hide_preview&&!notice.test?"새 글이 도착했습니다.":notice.body,
          tag:"mailbox-push-"+notice.room,data:{route,generation:ready.generation}});
        const shown=await clearState();
        if(shown.pending||shown.generation!==initial.generation){
          for(const item of await self.registration.getNotifications({tag:"mailbox-push-"+notice.room}))item.close();
          return;
        }
      }catch{/* Unavailable mailboxes never turn into a guessed notification. */}
    }
  })());
});
self.addEventListener("notificationclick",event=>{
  event.notification.close();
  const route=event.notification.data?.route;
  if(!/^\/(app|r)\/[\w-]+\/$/.test(route))return;
  event.waitUntil((async()=>{
    const current=await clearState();
    if(current.pending||current.generation!==(event.notification.data?.generation??""))return;
    const open=(await self.clients.matchAll({type:"window",includeUncontrolled:true})).find(c=>new URL(c.url).pathname===route);
    if(open)await open.focus();else await self.clients.openWindow(route);
  })());
});
