import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import worker, { newId, newKey, sha256hex, type Env } from "../src/app";

export const db = env.DB;
export const local: Env = { ...env, KEY_EPOCH: "0", SOURCE_HASH_KEY: "fixture-source-key" };

export async function space() {
  const id = newId(), key = newKey("ams_");
  await db.prepare("INSERT INTO spaces(id,key_hash,key_epoch,created_at,last_seen_at) VALUES(?,?,0,unixepoch(),unixepoch())")
    .bind(id, await sha256hex(key)).run();
  return { id, key };
}

export function call(path: string, key: string, method = "GET", body?: unknown,
  bindings = local, ctx = createExecutionContext(), agent = false) {
  const headers: Record<string, string> = { "content-type": "application/json",
    ...(key.startsWith("ams_") ? { authorization: "Bearer " + key } : { "x-mailbox-key": key }) };
  if (agent) headers["x-mailbox-agent"] = "1";
  return worker.fetch(new Request("http://127.0.0.1" + path, { method, headers,
    body: body === undefined ? undefined : JSON.stringify(body) }), bindings, ctx);
}
export { createExecutionContext, waitOnExecutionContext };

export async function response(r: Promise<Response>, status = 200) {
  const result = await r;
  const data = await result.json<Record<string, any>>();
  if (result.status !== status) throw new Error("Unexpected HTTP " + result.status + " " + data.error);
  return data;
}
