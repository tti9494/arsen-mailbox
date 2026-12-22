import { currentEpoch, json, sha256hex, type Env, type Participant } from "./app";
import { openBody, sealBody } from "./body-crypto";
import { Refused } from "./policy";
import { reserveBulk, dayStart, STOP_MUTATIONS } from "./budget";
import { requireSql } from "./transaction";
import { retentionCutoff } from "./retention";

export interface PushSettings { WEB_PUSH_PUBLIC_KEY?: string; WEB_PUSH_PRIVATE_JWK?: string; WEB_PUSH_SUBJECT?: string }
const encode=(v:string)=>new TextEncoder().encode(v);
const b64=(v:Uint8Array)=>btoa(String.fromCharCode(...v)).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"");
export function pushReady(env: PushSettings) {
  const subject = env.WEB_PUSH_SUBJECT ?? "";
  return Boolean(env.WEB_PUSH_PRIVATE_JWK && /^[A-Za-z0-9_-]{87}$/.test(env.WEB_PUSH_PUBLIC_KEY || "") &&
    (subject === "https://mailbox.arsen-ai.com" || /^mailto:[^\s@]+@[^\s@]+$/.test(subject)));
}
export function pushEndpoint(input:unknown){
  if(typeof input!=="string" || input.length>2048)throw new Refused("invalid");
  let u:URL;
  try{u=new URL(input);}catch{throw new Refused("invalid");}
  const accepted=(u.hostname==="fcm.googleapis.com" && /^\/(?:fcm\/send|wp)\/[\w:-]+$/.test(u.pathname)) ||
    (u.hostname==="jmt17.google.com" && /^\/fcm\/send\/[\w:-]+$/.test(u.pathname)) ||
    (u.hostname==="updates.push.services.mozilla.com" && /^\/wpush\/v[12]\/[\w-]+$/.test(u.pathname)) ||
    (u.hostname==="web.push.apple.com" && /^\/[\w-]+$/.test(u.pathname));
  if(!accepted || u.protocol!=="https:" || u.port || u.username || u.password || u.search || u.hash || u.href!==input)throw new Refused("invalid");
  return u;
}
async function wake(env:Env, row:{receipt_hash:string;endpoint_hash:string;endpoint_seal:string;room_id:string}){
  const endpoint=pushEndpoint(await openBody(env,"push:"+row.room_id,row.endpoint_hash,row.endpoint_seal,""));
  const jwk=JSON.parse(env.WEB_PUSH_PRIVATE_JWK!);
  if(!jwk.x || !jwk.y || !jwk.d)throw new Error("push configuration invalid");
  const un64=(s:string)=>Uint8Array.from(atob(s.replaceAll("-","+").replaceAll("_","/")),c=>c.charCodeAt(0));
  if(b64(Uint8Array.from([4,...un64(jwk.x),...un64(jwk.y)]))!==env.WEB_PUSH_PUBLIC_KEY)throw new Error("push key pair mismatch");
  const key=await crypto.subtle.importKey("jwk",jwk,{name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
  const token=b64(encode(JSON.stringify({typ:"JWT",alg:"ES256"})))+"."+b64(encode(JSON.stringify({aud:endpoint.origin,exp:Math.floor(Date.now()/1000)+3600,sub:env.WEB_PUSH_SUBJECT})));
  const signature=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},key,encode(token));
  const response=await fetch(endpoint.href,{method:"POST",redirect:"manual",headers:{TTL:"60",Urgency:"normal",Authorization:"vapid t="+token+"."+b64(new Uint8Array(signature))+", k="+env.WEB_PUSH_PUBLIC_KEY}});
  await response.body?.cancel();
  if(response.status===404 || response.status===410)await env.DB.prepare("DELETE FROM room_web_push WHERE receipt_hash=? AND endpoint_hash=?").bind(row.receipt_hash,row.endpoint_hash).run();
  return response.ok;
}
type Stored={receipt_hash:string;endpoint_hash:string;endpoint_seal:string;room_id:string};
function receipt(input:unknown){
  if(typeof input!=="string" || !/^[0-9a-f]{64}$/.test(input))throw new Refused("invalid");
  return sha256hex(input);
}
export async function managePush(env:Env,who:Participant,guards:D1PreparedStatement[],method:string,part:string,body:Record<string,unknown>){
  if(who.kind!=="human" || !who.space_id)throw new Refused("forbidden");
  if(method==="GET" && !part)return json({available:pushReady(env),applicationServerKey:pushReady(env)?env.WEB_PUSH_PUBLIC_KEY:null});
  const id=await receipt(body.receipt), db=env.DB;
  const scope="receipt_hash=? AND room_id=? AND participant_id=?";
  const params=[id,who.room_id,who.id];
  if(method==="DELETE" && !part){await db.batch([...guards,db.prepare("DELETE FROM room_web_push WHERE "+scope).bind(...params)]);return json({ok:true});}
  if(method!=="POST" || !pushReady(env))throw new Refused("forbidden");
  const now=Math.floor(Date.now()/1000);
  if(part==="test"){
    const batch=await db.batch<Stored>([...guards,requireSql(db,"rate_limited","EXISTS(SELECT 1 FROM room_web_push WHERE "+scope+" AND last_test<=?)",...params,now-60),
      db.prepare("UPDATE room_web_push SET pending_test=1,last_test=?,updated_at=? WHERE "+scope+" RETURNING *").bind(now,now,...params)]);
    const row=batch.at(-1)!.results[0];if(!row || !await wake(env,row))throw new Refused("push_unavailable");
    return json({ok:true});
  }
  if(part || typeof body.hide_preview!=="boolean")throw new Refused("invalid");
  const endpoint=pushEndpoint(body.endpoint).href, hash=await sha256hex(endpoint);
  const seal=await sealBody(env,"push:"+who.room_id,hash,endpoint), epoch=await currentEpoch(env);
  await db.batch([...guards,
    requireSql(db,"quota","(SELECT count(*) FROM room_web_push WHERE participant_id=?)<4 OR EXISTS(SELECT 1 FROM room_web_push WHERE participant_id=? AND (endpoint_hash=? OR receipt_hash=?))",who.id,who.id,hash,id),
    requireSql(db,"forbidden","NOT EXISTS(SELECT 1 FROM room_web_push WHERE receipt_hash=? AND (room_id<>? OR participant_id<>?))",...params),
    db.prepare("DELETE FROM room_web_push WHERE room_id=? AND participant_id=? AND endpoint_hash=? AND receipt_hash<>?").bind(who.room_id,who.id,hash,id),
    db.prepare("INSERT INTO room_web_push(receipt_hash,room_id,participant_id,endpoint_hash,endpoint_seal,hide_preview,epoch) VALUES(?,?,?,?,?,?,?) "+
      "ON CONFLICT(receipt_hash) DO UPDATE SET endpoint_hash=excluded.endpoint_hash,endpoint_seal=excluded.endpoint_seal,hide_preview=excluded.hide_preview,epoch=excluded.epoch")
      .bind(...params,hash,seal,Number(body.hide_preview),epoch)]);
  return json({ok:true});
}
export async function sendRoomWake(env:Env,room:string,sender:string,id:number){
  const epoch=await currentEpoch(env),now=Math.floor(Date.now()/1000);
  const where="room_id=? AND participant_id<>? AND epoch=? AND pending_id<?";
  const selection=[room,sender,epoch,id];
  if(!await env.DB.prepare("SELECT 1 FROM room_web_push WHERE "+where+" LIMIT 1").bind(...selection).first())return;
  const rows=(await env.DB.batch<Stored>([
    ...reserveBulk(env.DB,dayStart(),STOP_MUTATIONS,"4+(SELECT count(*)*3 FROM room_web_push WHERE "+where+")",...selection),
    env.DB.prepare("UPDATE room_web_push SET pending_id=?, updated_at=? WHERE room_id=? AND participant_id<>? AND epoch=? AND pending_id<? RETURNING *")
    .bind(id,now,...selection)
  ])).at(-1)!;
  for(let i=0;i<rows.results.length;i+=4)await Promise.allSettled(rows.results.slice(i,i+4).map(row=>wake(env,row)));
}
export async function forgetPush(env:Env,body:Record<string,unknown>){
  const db = env.DB;
  if (body.receipt_hashes === undefined) {
    await db.prepare("DELETE FROM room_web_push WHERE receipt_hash=?").bind(await receipt(body.receipt)).run();
  } else {
    const hashes = body.receipt_hashes;
    if (body.receipt !== undefined || !Array.isArray(hashes) || !hashes.length || hashes.length > 16 ||
        !hashes.every(hash => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash))) throw new Refused("invalid");
    await db.batch([...new Set(hashes)].map(hash => db.prepare("DELETE FROM room_web_push WHERE receipt_hash=?").bind(hash)));
  }
  return json({ok:true});
}
export async function consumePush(env:Env,body:Record<string,unknown>){
  if(!pushReady(env))throw new Refused("forbidden");
  const hash=await receipt(body.receipt),db=env.DB,epoch=await currentEpoch(env);
  const results=await db.batch<{room_id:string;name:string;pending_test:number;pending_id:number;consumed_id:number;hide_preview:number;last_read_id:number;is_owner:number;
    retention_days:number|null;created_at:number;body_hash:string;seal:string;plain:string}>([
    db.prepare("SELECT d.room_id,r.name,d.pending_test,d.pending_id,d.consumed_id,d.hide_preview,p.last_read_id,p.is_owner,s.retention_days,"+
      "m.created_at,m.body_hash,CASE WHEN d.hide_preview=0 THEN m.body_seal END seal,CASE WHEN d.hide_preview=0 THEN m.body END plain "+
      "FROM room_web_push d JOIN participants p ON p.id=d.participant_id AND p.room_id=d.room_id AND p.revoked=0 AND p.kind='human' AND p.key_epoch=d.epoch "+
      "JOIN rooms r ON r.id=d.room_id JOIN spaces s ON s.id=r.owner_id AND s.status='active' AND s.key_epoch=d.epoch "+
      "LEFT JOIN messages m ON m.room_id=d.room_id AND m.id=d.pending_id WHERE d.receipt_hash=? AND d.epoch=? AND d.updated_at>=unixepoch()-120").bind(hash,epoch),
    db.prepare("UPDATE room_web_push SET consumed_id=pending_id,pending_test=0 WHERE receipt_hash=? AND (pending_id>consumed_id OR pending_test<>0)").bind(hash)]);
  const row=results[0].results[0],now=Math.floor(Date.now()/1000);
  if(!row || (!row.pending_test && (row.pending_id<=row.consumed_id || !row.created_at || row.pending_id<=row.last_read_id || row.created_at<=retentionCutoff(row.retention_days,now))))return json({notice:null});
  const preview=!row.pending_test && !row.hide_preview ? (await openBody(env,row.room_id,row.body_hash,row.seal,row.plain)).slice(0,100) : null;
  return json({notice:{room:row.room_id,owner:!!row.is_owner,title:row.name,body:row.pending_test?"시험 알림이 도착했습니다.":preview||"새 글이 도착했습니다.",test:!!row.pending_test}});
}
