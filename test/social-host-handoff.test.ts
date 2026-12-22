import { env } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import worker, { sha256hex, type Env } from "../src/app";
import { exchange } from "../src/home-sso";

const origin = "https://account.arsen-ai.com";
const box = "https://mailbox.arsen-ai.com";
const local: Env = {
  ...env,
  ACCOUNT_ORIGIN: origin,
  MAILBOX_ORIGIN: box, ACCOUNT_KDF: undefined, ACCOUNT_MAIL: undefined,
  SSO_EXCHANGE:{fetch:(url: string, init: RequestInit) => exchange(new Request(url,init),local)} as unknown as Fetcher,
  OAUTH_DIAGNOSTICS: "aggregate",
  KEY_EPOCH: "0",
  SOURCE_HASH_KEY: "local",
  GOOGLE_LOGIN_ENABLED: "on",
  KAKAO_LOGIN_ENABLED: "on",
  GOOGLE_CLIENT_ID: "client",
  GOOGLE_CLIENT_SECRET: "fixture",
  KAKAO_REST_API_KEY: "client",
  KAKAO_CLIENT_SECRET: "fixture",
};
const pair = (await crypto.subtle.generateKey(
  {
    name: "RSASSA-PKCS1-v1_5",
    hash: "SHA-256",
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
  },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "fixture", alg: "RS256" };
const b64 = (data: Uint8Array) =>
  btoa(String.fromCharCode(...data))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
const json = (value: unknown) => b64(new TextEncoder().encode(JSON.stringify(value)));
const visit = (url:string,cookie="",key?:string) => worker.fetch(new Request(url, {headers:{cookie,...(key?{authorization:"Bearer "+key}:{})}}),local);
function sessionCookie(r:Response, name:string) {
  const row=r.headers.getSetCookie().find(v=>v.startsWith("__Host-arsen_"+name+"="));
  if (!row || !row.includes("HttpOnly") || !row.includes("Secure") || /;\s*domain=/i.test(row)) throw Error("host cookie missing");
  return row.split(";")[0];
}
afterEach(()=>vi.unstubAllGlobals());
it("returns routing refusals as 403 or 404 and preserves unhandled errors as 500", async () => {
  const request = (url: string, settings = local) => worker.fetch(new Request(url), settings);
  for (const path of ["/account/index.html", "/store/index.html"]) {
    const response = await request(box + path);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "not_found" });
  }
  const foreignHost = await request("https://other.invalid/app");
  expect(foreignHost.status).toBe(403);
  expect(await foreignHost.json()).toEqual({ error: "forbidden" });
  expect((await request(origin + "/app")).status).toBe(404);

  const internal = await request(box + "/app", {
    ...local, ASSETS: { fetch: async () => { throw new Error("private fixture detail"); } } as unknown as Fetcher,
  });
  expect(internal.status).toBe(500);
  expect(await internal.json()).toEqual({ error: "internal" });
});
async function social(provider:"google"|"kakao", subject = 1001, email = "verified@example.test") {
  const prefix = origin + "/api/account/oauth/" + provider + "/";
  const start = await worker.fetch(
    new Request(prefix + "start", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ intent: "login" }),
    }),
    local,
  );
  expect(start.status).toBe(200);
  const authorize = new URL((await start.json<{ url: string }>()).url);
  expect(authorize.searchParams.get("redirect_uri")).toBe(prefix+"callback");
  expect(authorize.searchParams.get("scope")).toBe(provider==="google"?"openid email":"openid account_email");
  const now = Math.floor(Date.now() / 1000);
  const unsigned =
    json({ alg: "RS256", kid: "fixture" }) +
    "." +
    json({
      iss: provider === "google" ? "https://accounts.google.com" : "https://kauth.kakao.com",
      sub: String(subject),
      aud: "client",
      iat: now - 120,
      exp: now + 60,
      nonce: authorize.searchParams.get("nonce"),
      email,
      email_verified: true,
    });
  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    pair.privateKey,
    new TextEncoder().encode(unsigned),
  );
  const jwt =
    unsigned + "." + b64(new Uint8Array(signature));
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const dest = String(input instanceof Request ? input.url : input);
    if (dest.includes("/certs") || dest.endsWith("jwks.json")) return Response.json({ keys: [jwk] });
    if (dest.endsWith("/v2/user/me"))
      return Response.json({
        id: subject,
        kakao_account: {
          email,
          is_email_verified: true,
          is_email_valid: true,
        },
      });

    if (dest.endsWith("/token"))
      return Response.json({ access_token: "sample", token_type: "Bearer", id_token: jwt });
    throw Error("unexpected endpoint");
  });
  const cb=await visit(prefix+"callback?"+new URLSearchParams({state:authorize.searchParams.get("state")!,code:"synthetic"}),sessionCookie(start,"flow"));
  expect(cb.status).toBe(303);
  const homeCookie=sessionCookie(cb,"home_session");
  const sso=await visit(box+"/api/sso/start?destination=rooms");
  const authorized=await visit(sso.headers.get("location")!,homeCookie);
  const returned=await visit(authorized.headers.get("location")!,sessionCookie(sso,"sso_browser"));
  expect(returned.headers.get("location")).toBe(box+"/my-rooms");
  return {home:homeCookie,box:sessionCookie(returned,"mailbox_session")};
}
it.each(["google","kakao"] as const)("creates and reuses %s identity and proves a room independently without mail or KDF",async provider=>{
  const db=env.DB;
  const prior=await db.prepare("SELECT COUNT(*) AS n FROM accounts").first<number>("n");
  const sessions=[await social(provider,1001,provider+"-reuse@example.test"),await social(provider,1001,provider+"-reuse@example.test")];
  expect(sessions[0].box===sessions[1].box).toBe(false);
  const id=await db.prepare("SELECT account_id FROM account_methods WHERE provider=?").bind(provider).first<string>("account_id");
  expect(typeof id).toBe("string");
  expect(await db.prepare("SELECT COUNT(*) AS n FROM accounts").first("n")).toBe(prior!+1);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM account_sessions WHERE account_id=?").bind(id).first("n")).toBe(4);
  const key="ams_"+crypto.randomUUID().replaceAll("-","");
  await db.batch([
    db.prepare("INSERT INTO spaces(id,key_hash,key_epoch,created_at,last_seen_at) VALUES(?,?,0,unixepoch(),unixepoch())").bind(provider,await sha256hex(key)),
    db.prepare("INSERT INTO account_spaces VALUES(?,?)").bind(provider,id),
    db.prepare("INSERT INTO rooms(id,owner_id,name,created_at) VALUES(?,?,'합성 방',unixepoch())").bind(provider,provider),
  ]);
  for(const {box:token} of sessions){
    expect((await visit(box+"/api/service/me",token)).status).toBe(200);
    const denied=await visit(box+"/api/room-store/rooms",token);
    expect(denied.status).toBe(401);expect(await denied.text()).not.toContain("합성 방");
    const list=await visit(box+"/api/room-store/rooms",token,key);
    expect(list.status).toBe(200);
    expect((await list.json<{rooms:{id:string}[]}>()).rooms).toHaveLength(1);
  }
});

// 716 (owner-approved): a second verified provider with the same email joins the one existing account,
// and the joined method signs into the mailbox through the same SSO handoff.
it("joins a second verified provider to the one account with the same email and keeps the mailbox handoff",async()=>{
  const db=env.DB, subject=2002;
  await db.exec("DELETE FROM rate_hits");
  await social("google",subject,"joined@example.test");
  const joined=await social("kakao",subject,"joined@example.test");
  expect(await db.prepare("SELECT COUNT(DISTINCT account_id) AS n FROM account_methods WHERE subject=? AND provider IN ('google','kakao')").bind(String(subject)).first("n")).toBe(1);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM accounts WHERE email='joined@example.test'").first("n")).toBe(1);
  expect((await visit(box+"/api/service/me",joined.box)).status).toBe(200);
});

it("requires a delivered email to reauthenticate for a new login method, without using the KDF",async()=>{
  await env.DB.exec("DELETE FROM rate_hits");
  const session=await social("google",3003);
  const cfg={...local,HUMAN_ORIGIN:"https://verify.arsen-ai.com",TURNSTILE_SECRET:"synthetic-service"};
  vi.stubGlobal("fetch",async(input:RequestInfo|URL)=>{
    if(String(input)!=="https://challenges.cloudflare.com/turnstile/v0/siteverify")throw Error("unregistered fixture");
    return Response.json({success:true,hostname:"verify.arsen-ai.com",action:"mailbox_human"});
  });
  const post=(route:string,body:object,settings:Env)=>worker.fetch(new Request(origin+"/api/account/"+route,{
    method:"POST",headers:{origin,cookie:session.home,"content-type":"application/json"},body:JSON.stringify(body)
  }),settings);
  const start={purpose:"link:kakao",turnstile:"synthetic-human"};
  expect((await post("email/start",start,cfg)).status).toBe(403);
  let delivered="";
  const mail={...cfg,ACCOUNT_MAIL:{fetch:async(_url:string,init:RequestInit)=>{
    const message=JSON.parse(String(init.body));
    delivered=new URLSearchParams(new URL(message.link).hash.slice(1)).get("confirm")||"";
    return new Response(null,{status:204});
  }} as unknown as Fetcher};
  expect((await post("email/start",start,mail)).status).toBe(200);
  expect(delivered.length).toBe(64);
  const response=await post("email/confirm",{token:delivered},mail);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({verified:"link:kakao"});
});
