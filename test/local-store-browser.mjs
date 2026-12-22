// Run in the integrated Worker. PLAYWRIGHT_MODULE points to an installed Playwright entry point.
// BROWSER_EXECUTABLE selects a local Chromium. Each run owns its temporary D1 and three browser contexts.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile, readdir, mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery, unstable_readConfig } from "wrangler";

const {chromium} = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
const output = process.argv[2];
assert.ok(output, "provide a directory for synthetic screenshots");
await mkdir(output,{recursive:true});
const socket = createServer(); await new Promise(done => socket.listen(0,"127.0.0.1",done));
const port = socket.address().port; await new Promise(done => socket.close(done));
const origin = "http://127.0.0.1:" + port;
const {vars, compatibility_date} = unstable_readConfig({config:"src/wrangler.local.jsonc"});
const fixtureKey = randomBytes(32), inbox = new Map();
const hash = value => createHash("sha256").update(value).digest("hex");
const bundle = await build({entryPoints:["src/index.ts"],bundle:true,format:"esm",write:false});
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules:true,script:bundle.outputFiles[0].text,compatibilityDate:compatibility_date,host:"127.0.0.1",port,
  logRequests:false,unsafeRegisterWorker:false,d1Databases:["DB"],
  bindings:{...vars,ACCOUNT_ORIGIN:origin,BODY_KEYRING:JSON.stringify({active:hash(fixtureKey),keys:[fixtureKey.toString("base64")]})},
  assets:{directory:resolve("public"),binding:"ASSETS",run_worker_first:true,routerConfig:{has_user_worker:true},assetConfig:{html_handling:"none"}},
  serviceBindings:{ACCOUNT_KDF:(await import("../auth/private-kdf.mjs")).derive,ACCOUNT_MAIL:async request => {const mail=await request.json();inbox.set(mail.email,new URL(mail.link).hash.slice(9));return new Response(null,{status:204});}},
  outboundService:async request => {
    if (request.url !== "https://challenges.cloudflare.com/turnstile/v0/siteverify") return new Response(null,{status:502});
    const form=new URLSearchParams(await request.text());
    return Response.json({success:form.get("response")==="XXXX.DUMMY.TOKEN.XXXX" && form.get("secret")===vars.TURNSTILE_SECRET});
  },
}));
let browser;
try {
  await runtime.ready;
  const db = await runtime.getD1Database("DB");
  for (const name of (await readdir("migrations")).filter(n => n.endsWith(".sql")).sort()) {
    const sql = await readFile("migrations/"+name,"utf8");
    await db.batch(unstable_splitSqlQuery(sql).map(stmt => db.prepare(stmt)));
  }
  browser = await chromium.launch({executablePath:process.env.BROWSER_EXECUTABLE,headless:false});
  const errors=[], previewRequests=[], roomLists=[];
  let credentialUrls=0, storeKeyHeaders=0;
  async function client(width,height) {
    const ctx=await browser.newContext({viewport:{width,height},colorScheme:"light"});
    await ctx.route("**/*",route=> new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    await ctx.addInitScript(() => {
      const get=Storage.prototype.getItem;
      window.roomKeyReads=0;
      Storage.prototype.getItem=function(key) {
        if (String(key).includes("space_key") || String(key).includes("room_key")) window.roomKeyReads++;
        return get.call(this,key);
      };
    });
    const page=await ctx.newPage(); page.setDefaultTimeout(10000);
    page.on("pageerror", e=> errors.push(e.name));
    page.on("request", r=>{
      const url=new URL(r.url()), path=url.pathname;
      if (/am[sk]_[\w-]{32}/.test(r.url())) credentialUrls++;
      if (path.startsWith("/api/store/") && (r.headers().authorization || r.headers()["x-mailbox-key"])) storeKeyHeaders++;
      if (path.startsWith("/api/room-store/")) roomLists.push("room settings");
      if (new URL(page.url()).pathname.startsWith("/store") && /^\/api\/(?:room-store|rooms)(?:\/|$)/.test(path)) previewRequests.push("room API");
    });
    return {ctx,page};
  }
  const pc=await client(1440,900), phone=await client(360,800), other=await client(360,800);
  async function api(c,path,{body,headers={},status=200}={}) {
    const res=await c.ctx.request.fetch(origin+path,{method:body?"POST":"GET",data:body,headers:{Origin:origin,...headers}});
    assert.equal(res.status(),status,path+" "+(res.ok()?"":(await res.json()).error));
    return res.json();
  }
  const turnstile="XXXX.DUMMY.TOKEN.XXXX", pw=randomBytes(20).toString("hex");
  async function signup(c,email) {
    await api(c,"/api/account/email/start",{body:{email,purpose:"signup",turnstile}});
    await api(c,"/api/account/email/confirm",{body:{token:inbox.get(email),password:pw}});
  }
  const login=(c,email)=>api(c,"/api/account/email/login",{body:{email,password:pw,turnstile}});
  const email="reader@example.test", alien="visitor@example.test";
  const registration=pc.page;
  await registration.goto(origin+"/account");
  await registration.getByLabel("이메일",{exact:true}).fill(email);
  await registration.getByRole("checkbox").check();
  await registration.getByRole("button",{name:"가입 확인 메일 받기"}).click();
  await registration.locator("#status").filter({hasText:"요청을 접수했습니다"}).waitFor();
  await registration.goto(origin+"/account#confirm="+inbox.get(email));
  await registration.getByRole("button",{name:"확인하기",exact:true}).waitFor();
  assert.equal(new URL(registration.url()).hash,"");
  await registration.getByLabel("새 비밀번호",{exact:false}).fill(pw);
  await registration.getByRole("button",{name:"확인하기",exact:true}).click();
  await registration.getByLabel("이메일",{exact:true}).fill(email);
  await registration.getByLabel("비밀번호",{exact:true}).fill(pw);
  await registration.getByRole("checkbox").check();
  await registration.getByRole("button",{name:"이메일 로그인",exact:true}).click();
  await registration.locator("#status").filter({hasText:email}).waitFor();
  await login(phone,email);
  await signup(other,alien); await login(other,alien);
  const account=(await api(pc,"/api/account/me")).account_id;
  assert.equal((await api(phone,"/api/account/me")).account_id,account);
  assert.notEqual((await api(other,"/api/account/me")).account_id,account);
  const invite="ami_"+randomBytes(24).toString("base64url");
  await db.prepare("INSERT INTO invite_codes(code_hash,created_at,max_uses,expires_at) VALUES(?,unixepoch(),2,unixepoch()+300)").bind(hash(invite)).run();
  const owner=await api(pc,"/api/spaces",{body:{invite,turnstile}});
  const keys={authorization:"Bearer "+owner.key};
  const linked=await api(pc,"/api/account/spaces/link",{headers:keys,body:{}});
  const {room_id:room}=await api(pc,"/api/rooms",{headers:keys,body:{name:"합성 독서 모임"}});
  // Multiple UI scenarios share one synthetic owner. Leave room for ordinary chat reads in its existing minute budget.
  async function waitForRoomBudget(reserve) {
    const usage = await db.prepare("SELECT request_minute,request_minute_count FROM spaces WHERE id=?").bind(linked.space_id).first();
    const now = Math.floor(Date.now()/1000), minute = now - now % 60;
    if (usage.request_minute === minute && 60 - usage.request_minute_count < reserve)
      await new Promise(done => setTimeout(done,(minute + 60 - now)*1000 + 250));
  }
  const theme="gureumsongi-study";
  const list="/api/room-store/rooms", settings=list+"/"+room+"/settings", present="/api/rooms/"+room+"/presentation";
  const {products,host_version}=await api(pc,"/api/store/catalog");
  assert.equal(products.length,1);assert.ok(products.every(p=>p.available),"candidate version/capabilities");
  // R1 component fixture has one origin. Only the A/B-owned SSO redirect is represented here.
  for (const {ctx} of [pc,phone]) await ctx.route(origin+"/go/mailbox?**",async route=>{
    const u=new URL(route.request().url());
    assert.equal(u.searchParams.get("destination"),"apply");
    const id=u.searchParams.get("product"); assert.equal(id,theme);
    await route.fulfill({status:303,headers:{location:"/app/store-apply?product="+id}});
  });
  const main=pc.page, mobile=phone.page, stranger=other.page;
  const click=(page,name)=>page.getByRole("button",{name,exact:true}).click();
  const text=(page,str)=>page.getByText(str,{exact:true}).waitFor();
  const shown=async (page,selector)=> page.locator(selector).first().waitFor({state:"visible"});
  const snap=async (page,file)=> {
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"horizontal overflow");
    await page.screenshot({path:resolve(output,file),fullPage:true});
  };
  await main.goto(origin+"/store/collection.html");
  await click(main,"무료로 받기"); await text(main,"내 구매에 저장했어요.");
  await Promise.all([api(pc,"/api/store/claim/"+theme,{body:{}}),api(pc,"/api/store/claim/"+theme,{body:{}})]);
  assert.equal((await api(pc,"/api/store/purchases")).purchases.length,1);
  assert.deepEqual(roomLists,[]);
  await snap(main,"1440-theme-light.png");await click(main,"어둡게");await snap(main,"1440-theme-dark.png");
  await click(main,"기본과 비교");assert.equal(await main.locator("#sample").getAttribute("data-store-skin"),null);
  async function enterApply(page,id) {
    assert.equal(await page.evaluate(()=>window.roomKeyReads),0);
    await click(page,"내 방에 적용");
    await page.waitForURL(origin+"/app/store-apply?product="+id);
    assert.equal(await page.locator("#room option").count(),0);
    await page.getByLabel("공간 열쇠").fill(owner.key);await click(page,"방 선택하기");
    await shown(page,"#editor");await text(page,"이 방에 적용하지 않았어요.");
    assert.equal(await page.getByLabel("공간 열쇠").inputValue(),"");
    assert.equal(await page.locator("#room option:checked").textContent(),"합성 독서 모임");
  }
  async function openRoom(page) {
    await page.goto(origin+"/app/");
    await page.locator("#app-unlock-input").fill(owner.key);
    await click(page,"내 공간 열기");
  }
  await enterApply(main,theme);await click(main,"선택한 방에 적용");await text(main,"적용 중 · v1.0.1");
  await snap(main,"1440-authenticated-apply.png");
  await main.getByRole("link",{name:"스토어로 돌아가기"}).click();await main.waitForURL(origin+"/store?product="+theme);
  await mobile.goto(origin+"/store/collection.html");await click(mobile,"내 구매 복원");await text(mobile,"내 구매 · 구름송이 서재");
  await snap(mobile,"360-restored-light.png");await click(mobile,"어둡게");await snap(mobile,"360-restored-dark.png");
  await stranger.goto(origin+"/store/collection.html");await click(stranger,"내 구매 복원");await text(stranger,"아직 획득한 작품이 없어요.");
  assert.deepEqual(await api(pc,"/api/store/me"),{signed_in:true});
  await api(pc,"/api/store/spaces/"+linked.space_id+"/rooms",{status:404});
  await api(pc,list,{status:401});await api(pc,settings,{status:401});
  await api(other,list,{headers:keys,status:403}); await api(other,settings,{headers:keys,body:{product_id:theme,version:"1.0.1",expected_version:null},status:403});
  await api(pc,present,{status:401});
  await api(pc,settings,{headers:keys,body:{product_id:theme,version:"9.0.0",expected_version:null},status:409});
  await api(pc,settings,{headers:keys,body:{product_id:theme,version:"1.0.0",expected_version:null,price:0},status:400});
  await api(pc,"/api/store/purchases",{headers:keys,status:403});
  assert.deepEqual(previewRequests,[]);
  assert.deepEqual((await api(pc,present,{headers:keys})).skin,{id:theme,version:"1.0.1"});
  await waitForRoomBudget(24);
  await openRoom(main);
  await click(mobile,"구름송이 서재");await click(mobile,"내 방에 적용");
  await mobile.getByLabel("공간 열쇠").fill(owner.key);await click(mobile,"방 선택하기");await text(mobile,"적용 중 · v1.0.1");
  await mobile.getByLabel("적용할 버전").selectOption("1.0.0");await click(mobile,"선택한 방에 적용");
  await text(mobile,"적용 중 · v1.0.0");assert.equal((await api(pc,present,{headers:keys})).skin.version,"1.0.0");
  await click(mobile,"비활성화");await text(mobile,"이 방에 적용하지 않았어요.");assert.equal((await api(pc,present,{headers:keys})).skin,null);
  await api(pc,settings,{headers:keys,body:{product_id:theme,version:"1.0.1",expected_version:null}});
  await db.prepare("DELETE FROM store_entitlements WHERE account_id=? AND product_id=?").bind(account,theme).run();
  assert.equal((await api(pc,present,{headers:keys})).skin,null);
  await api(pc,settings,{headers:keys,body:{product_id:theme,version:"1.0.1",expected_version:null},status:403});
  assert.deepEqual(errors,[]); assert.equal(credentialUrls,0); assert.equal(storeKeyHeaders,0);
  console.log(JSON.stringify({host_version,contexts:3,accounts:2,theme_claim_rows:1,preview_room_requests:previewRequests.length,preview_key_reads:0,credentialUrls,storeKeyHeaders,revoked_entitlement_fallback:true,unexpected_page_errors:0,viewports:[360,1440]}));
} finally {if(browser)await browser.close();await runtime.dispose();}
