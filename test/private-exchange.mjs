import assert from "node:assert/strict";
import { randomBytes, createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_splitSqlQuery } from "wrangler";

const home = "https://account.arsen-ai.com", box = "https://mailbox.arsen-ai.com";
async function service(name, entry, bindings, services = {}) {
  const bundle = await build({entryPoints:[entry], bundle:true, format:"esm", write:false});
  return {name, modules:true, script:bundle.outputFiles[0].text, compatibilityDate:"2026-08-01",
    d1Databases:{DB:"test-shared"}, bindings, serviceBindings:services,
    outboundService: () => new Response(null, {status:503})};
}
const mf = new Miniflare(convertV4MiniflareOptions({
  host:"127.0.0.1", port:0, unsafeRegisterWorker:false, logRequests:false,
  workers:[
    await service("front","src/index.ts",{ACCOUNT_ORIGIN:home,MAILBOX_ORIGIN:box,KEY_EPOCH:"0",SOURCE_HASH_KEY:"fixture"},{SSO_EXCHANGE:"exchange"}),
    await service("exchange","src/private-sso.ts",{MAILBOX_ORIGIN:box,KEY_EPOCH:"0"}),
  ],
}));
try {
  const db=await mf.getD1Database("DB","front");
  for (const name of (await readdir("migrations")).filter(n=>n.endsWith(".sql")).sort()) {
    await db.batch(unstable_splitSqlQuery(await readFile("migrations/"+name,"utf8")).map(s=>db.prepare(s)));
  }
  const token=randomBytes(32).toString("hex");
  await db.batch([db.prepare("INSERT INTO accounts VALUES('fixture','a@example.test')"),
    db.prepare("INSERT INTO account_sessions(digest,account_id,expires,epoch) VALUES(?,'fixture',unixepoch()+3600,0)")
      .bind(createHash("sha256").update(token).digest("hex"))]);
  const visit=(url,cookie="",extra={})=>mf.dispatchFetch(url,{redirect:"manual",...extra,headers:{cookie,...extra.headers}});
  const target=r=>{assert.equal(r.status,303);return r.headers.get("location")};
  const cookie=(r,name)=>{
    const value=r.headers.getSetCookie().find(c=>c.startsWith("__Host-arsen_"+name+"="));
    assert.ok(value && /; Secure/i.test(value) && /; HttpOnly/i.test(value) && !/; Domain=/i.test(value));
    return value.split(";")[0];
  };
  const parent="__Host-arsen_home_session="+token;
  const start=await visit(box+"/api/sso/start");
  const bound=cookie(start,"sso_browser");
  const cb=target(await visit(target(start),parent));
  const done=await visit(cb,bound);
  assert.equal(target(done),box+"/app");
  const child=cookie(done,"mailbox_session");
  assert.equal((await visit(box+"/api/service/me",child)).status,200);
  assert.equal((await visit(cb,bound)).status,403);
  assert.equal((await visit(home+"/api/account/logout",parent,{method:"POST",headers:{origin:home,"content-type":"application/json"},body:"{}"})).status,200);
  assert.equal((await visit(box+"/api/service/me",child)).status,401);
  assert.equal((await visit(box+"/exchange")).status,404);
  console.log("PASS local workerd: private SSO binding, host cookie flags, single-use reply, logout revocation");
} finally {await mf.dispose();}
