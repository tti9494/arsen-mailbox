import { pushDevice } from "./push-device.js";
const prefix="arsen.mailbox.v2.notices.";
const modeKey=(room,me)=>prefix+room+"."+me+".mode";
export function roomAlertMode(room,me) {
  try { return localStorage.getItem(modeKey(room,me)) || "off"; } catch { return "off"; }
}
export function setRoomAlertMode(room,me,value) {
  if(!room||!me||!["all","mentions","off"].includes(value)) return;
  localStorage.setItem(modeKey(room,me),value);
  window.dispatchEvent(new Event("room-alert-change"));
}

// A room nobody is looking at is checked every 30 s at first, then less often while nothing changes:
// each quiet check doubles the wait, up to 2 min with alerts on and 5 min for the title count alone.
export const NOTICE_MIN_MS=30000, NOTICE_ALERT_MAX_MS=120000, NOTICE_QUIET_MAX_MS=300000;
// A cursor stays usable across the longest wait, so a backed-off check still delivers what arrived meanwhile.
export const NOTICE_CURSOR_MS=NOTICE_QUIET_MAX_MS+60000;
export function noticeDelay(quiet,deliver){
  return Math.min(deliver?NOTICE_ALERT_MAX_MS:NOTICE_QUIET_MAX_MS,NOTICE_MIN_MS*2**Math.min(quiet,4));
}

export function roomNotifications(context) {
  const original=document.title, channel=typeof BroadcastChannel==="function"?new BroadcastChannel("arsen-room-reads"):null;
  let identity="", generation=0, cursor=null, unread=0, lastCheck=0, retryAt=0, running=false, quiet=0, dueAt=0;
  let reader, releaseReader, suspended=false, disabled=false;
  const displayed=new Set();
  const viewing=c=>c && c.chat && !document.hidden && document.hasFocus();
  function release(){releaseReader?.();releaseReader=null;reader=null;}
  function closeDelivered(){for(const notice of displayed)notice.close?.();displayed.clear();}
  function update(){
    const c=suspended?null:context(), key=c?c.room+"."+c.me:"";
    if(key!==identity){
      generation++;release();closeDelivered();identity=key;cursor=null;unread=0;lastCheck=0;retryAt=0;disabled=false;quiet=0;dueAt=0;
    }
    const watched=viewing(c);
    if(watched){
      unread=0;closeDelivered();quiet=0;dueAt=0;
      if(!reader && navigator.locks){
        const token={};reader=token;
        navigator.locks.request(prefix+"view."+c.room,{mode:"shared"},()=>{
          if(reader!==token||!viewing(context()))return;
          return new Promise(r=>{releaseReader=r;});
        }).catch(()=>{if(reader===token)release();});
      }
    } else release();
    const n=c?c.others+(watched?0:unread):0;
    document.title=n?"("+(n>=100?"99+":n)+") "+original:original;
    return c;
  }
  async function tick(){
    const c=update();
    if(!c || viewing(c) || disabled || running || Date.now()<Math.max(retryAt,dueAt) || !navigator.onLine)return;
    const token=generation, mode=roomAlertMode(c.room,c.me);
    const last=lastCheck && Date.now()-lastCheck<NOTICE_CURSOR_MS ? cursor : null;
    running=true;
    try {
      const deliver=mode!=="off" && window.Notification?.permission==="granted";
      const data=await c.read(deliver?last:null);
      if(update()?.me!==c.me || token!==generation || viewing(context()))return;
      quiet=data.next!==cursor || data.unread!==unread ? 0 : quiet+1;
      // The interval ticks every 30 s; a little slack keeps a due check from slipping to the following tick.
      dueAt=Date.now()+noticeDelay(quiet,deliver)-5000;
      lastCheck=Date.now();cursor=data.next;unread=data.unread;update();
      if(mode==="off" || last===null || !navigator.locks || window.Notification?.permission!=="granted")return;
      if(await pushDevice(c.room,c.me).catch(()=>null))return;
      const seenKey=prefix+identity+".delivered";
      await navigator.locks.request(prefix+"view."+c.room,{ifAvailable:true},lock=>{
        if(!lock || token!==generation || viewing(context()) || Notification.permission!=="granted")return;
        const liveMode=roomAlertMode(c.room,c.me);
        if(liveMode==="off")return;
        let seen=Math.max(Number(localStorage.getItem(seenKey))||0,Number(localStorage.getItem(prefix+"read."+c.room))||0);
        for(const event of data.events){
          if(event.id<=seen || event.id<=last || (liveMode==="mentions" && !event.mentioned))continue;
          const notice=new Notification(data.room,{body:event.sender+" · 새 글",tag:prefix+c.room+"."+event.id});
          localStorage.setItem(seenKey,String(event.id));seen=event.id;displayed.add(notice);
          notice.onclose=()=>displayed.delete(notice);
          notice.onclick=()=>{if(token===generation)window.focus();notice.close();};
        }
      });
    } catch(err) {
      if(token!==generation)return;
      cursor=null;lastCheck=0;quiet=0;dueAt=0;
      if([401,403,404].includes(err.status)){disabled=true;unread=0;closeDelivered();update();c.denied(err);}
      else retryAt=Date.now()+Math.max(30000,(err.retryAfter||0)*1000);
    } finally {running=false;}
  }
  function seen(){
    const c=update();
    if(!viewing(c))return;
    cursor=Math.max(cursor||0,c.latest);lastCheck=Date.now();
    channel?.postMessage({room:c.room,me:c.me,id:c.latest});
    const readKey=prefix+"read."+c.room;
    if(navigator.locks && c.latest)navigator.locks.request(readKey,()=>{
      if(Number(localStorage.getItem(readKey))<c.latest)localStorage.setItem(readKey,String(c.latest));
    }).catch(()=>{});

  }
  if(channel)channel.onmessage=({data})=>{
    const c=context();
    if(!c || !Number.isSafeInteger(data?.id))return;
    if(c.room!==data.room){c.readOther(data);update();return;}
    if(c.me===data.me){
      if(data.id>=(cursor||0)){cursor=data.id;unread=0;update();}
    }
  };
  for(const event of ["visibilitychange","focus","blur","room-alert-change","storage"])window.addEventListener(event,update);
  // Turning alerts on should not wait out a quiet room's longer interval.
  window.addEventListener("room-alert-change",()=>{quiet=0;dueAt=0;});
  document.addEventListener("visibilitychange",update);
  window.addEventListener("offline",()=>{generation++;cursor=null;lastCheck=0;quiet=0;dueAt=0;});
  navigator.permissions?.query({name:"notifications"}).then(permission=>{
    permission.addEventListener("change",()=>{if(permission.state!=="granted")closeDelivered();});
  }).catch(()=>{});
  window.addEventListener("pagehide",()=>{suspended=true;update();});
  window.addEventListener("pageshow",()=>{suspended=false;update();});
  window.setInterval(tick,NOTICE_MIN_MS);
  return {update,seen};
}
