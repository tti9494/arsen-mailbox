// Run with ego-browser nodejs and a private local-ui-server fixtureFile.
const assert = (await import("node:assert/strict")).default;
const {readFile} = await import("node:fs/promises");
const {base,invite}=JSON.parse(await readFile(fixtureFile,"utf8"));
assert.match(base,/^http:\/\/127\.0\.0\.1:\d+$/);
const task=await taskSpace(typeof spaceId==="undefined"?"Mailbox local deletion QA":spaceId), page=task.page("p1");
console.log({spaceId:task.spaceId});
const api=async (path,key,body)=>{
  const headers={"content-type":"application/json"};
  if(key?.startsWith("amk_"))headers["x-mailbox-key"]=key; else if(key)headers.authorization="Bearer "+key;
  const r=await fetch(base+path,{method:body?"POST":"GET",headers,body:body?JSON.stringify(body):undefined});
  assert.equal(r.status,200,"local fixture request");return r.json();
};
const s=await api("/api/spaces",null,{invite,turnstile:"XXXX.DUMMY.TOKEN.XXXX"});
const r=await api("/api/rooms",s.key,{name:"원래 방"}), other=await api("/api/rooms",s.key,{name:"옆방"});
const path="/api/rooms/"+r.room_id;
const people=[];
for (let i=0;i<4;i++) people.push(await api(path+"/participants",s.key,{name:"합성"+i,kind:"human"}));
for(let i=0;i<19;i++)await api(path+"/messages",people[i%4].key,{text:"기존 글 "+i});
const feed=await (await fetch(base+"/whats-new.json")).json();
await page.cdp("Network.enable");await page.cdp("Network.setBlockedURLs",{urls:["https://*"]});
await page.cdp("Page.addScriptToEvaluateOnNewDocument",{source:"if(location.origin==="+JSON.stringify(base)+")localStorage.setItem('arsen-mailbox-whats-new',"+JSON.stringify(JSON.stringify({seen:feed.map(x=>x.id),mutedOn:""}))+")"});
await page.cdp("Emulation.setDeviceMetricsOverride",{width:1440,height:900,deviceScaleFactor:1,mobile:false});
await page.goto(base+"/app/"+r.room_id+"/#k="+s.key);
await page.waitForSelector(".msg-row");
await page.evaluate(()=>{
  const send=window.fetch.bind(window);
  const q=window.clearQA={batches:0};
  window.fetch=async (uri,options)=>{
    const path=String(uri);
    if(path.includes("/messages?since=")&&!q.polled) {
      const real=await send(uri,options);q.polled=true;
      await new Promise(resolve=>q.releasePoll=resolve);return real;
    }
    if(path.endsWith("/messages")&&options?.method==="DELETE") {
      q.batches++;
      if(q.batches===2)throw new TypeError("local interrupted transport");
      const real=await send(uri,options);
      if(q.batches===1)q.releasePoll();
      if(q.batches===3)await new Promise(resolve=>q.releaseBatch=resolve);
      return real;
    }
    return send(uri,options);
  };
});
const btn=text=>'loc=role:button[name="'+text+'"]';
const manage=btn("방 설정 · 이름 변경, 대화 비우기, 방 삭제"), clear=btn("방 유지하고 대화 비우기"), yes=btn("확인 · 기존 글과 첨부 삭제");
await page.click(manage);await page.click(clear);
await page.waitForFunction(()=>Boolean(window.clearQA.releasePoll),undefined,{timeout:12500});
await api(path+"/messages",people[3].key,{text:"확인 뒤 새 글"});
await page.click(yes);
await page.waitForFunction(()=>document.querySelector(".sheet-panel")?.innerText.includes("완료를 확인하지 못했습니다"));
const rows=async()=>(await api(path+"/messages?since=0",people[0].key)).messages;
assert.equal((await rows()).length,12);
assert.equal(await page.evaluate(()=>document.querySelector(".sheet-panel").innerText.includes("비우기 완료 ·")),false);
await page.click(yes);
await page.waitForFunction(()=>Boolean(window.clearQA.releaseBatch));
await page.keyboard.press("Escape");
// Route change while the second committed batch's real response is held.
await page.evaluate(id=>{history.pushState(null,"","/app/"+id+"/");window.dispatchEvent(new PopStateEvent("popstate"));},other.room_id);
await page.waitForFunction(()=>document.querySelector(".pane-title") && document.body.innerText.includes("옆방"));
await page.evaluate(()=>window.clearQA.releaseBatch());
assert.equal((await rows()).length,4);
await page.evaluate(id=>{history.pushState(null,"","/app/"+id+"/");window.dispatchEvent(new PopStateEvent("popstate"));},r.room_id);
await page.waitForSelector(".msg-row");
await page.click(manage);await page.click(clear);await page.click(yes);
await page.waitForFunction(()=>document.querySelector(".sheet-panel")?.innerText.includes("비우기 완료 ·"));
assert.deepEqual((await rows()).map(m=>m.text),["확인 뒤 새 글"]);
assert.equal((await api("/api/rooms/"+other.room_id+"/messages?since=0",s.key)).messages.length,0);
console.log("PASS real 5s poll in flight, 19 boundary posts, interrupted transport leaves 11+1, room switch leaves 3+1, resumed clear leaves only later post");
