import { Refused } from "./policy";

export interface BodyKeys { BODY_KEYRING?: string }
export interface StoredBody { body: string; body_seal: string; body_hash: string }

const legacy = "legacy-v0";
const utf8 = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const generation = /^[0-9a-f]{64}$/;
const unavailable = () => new Refused("body_unavailable");

async function parseRing(secret: string) {
  const { active, keys } = JSON.parse(secret);
  if (!Array.isArray(keys) || !(active === null || typeof active === "string" && generation.test(active)))
    throw unavailable();
  const parsed = new Map(await Promise.all(keys.map(async encoded => {
    if (typeof encoded !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(encoded)) throw unavailable();
    const raw = atob(encoded);
    if (raw.length !== 32 || btoa(raw) !== encoded) throw unavailable();
    const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
    const fingerprint = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const id = Array.from(fingerprint, n => n.toString(16).padStart(2, "0")).join("");
    return [id, await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"])] as const;
  })));
  if (active !== null && !parsed.has(active)) throw unavailable();
  return { active: active as string | null, keys: parsed };
}

const cached = new WeakMap<BodyKeys, { secret: string; ring: ReturnType<typeof parseRing> }>();
function keyring(env: BodyKeys) {
  const secret = env.BODY_KEYRING;
  if (!secret) throw unavailable();
  let entry = cached.get(env);
  if (entry?.secret !== secret) {
    entry = { secret, ring: parseRing(secret) };
    cached.set(env, entry);
  }
  return entry.ring;
}

function algorithm(iv: Uint8Array<ArrayBuffer>, id: string, room: string, hash: string) {
  return { name: "AES-GCM", iv, tagLength: 128,
    additionalData: utf8.encode(JSON.stringify(["mailbox:body:v1", id, room, hash])) };
}

export async function sealBody(env: BodyKeys, room: string, hash: string, body: string) {
  try {
    const ring = await keyring(env);
    if (!ring.active) throw unavailable();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(algorithm(iv, ring.active, room, hash),
      ring.keys.get(ring.active)!, utf8.encode(body));
    return ["gcm1", ring.active, btoa(String.fromCharCode(...iv)),
      btoa(String.fromCharCode(...new Uint8Array(ciphertext)))].join(".");
  } catch { throw unavailable(); }
}

export async function openBody(env: BodyKeys, room: string, hash: string, seal: string, plain: string) {
  if (seal === legacy && typeof plain === "string") return plain;
  try {
    if (plain !== "") throw unavailable();
    const [version, id, iv64, data64, ...extra] = seal.split(".");
    if (version !== "gcm1" || !generation.test(id) || extra.length || iv64.length !== 16) throw unavailable();
    const key = (await keyring(env)).keys.get(id);
    if (!key) throw unavailable();
    const iv = Uint8Array.from(atob(iv64), c => c.charCodeAt(0));
    const bytes = atob(data64);
    if (iv.length !== 12 || btoa(String.fromCharCode(...iv)) !== iv64 || btoa(bytes) !== data64) throw unavailable();
    return decoder.decode(await crypto.subtle.decrypt(algorithm(iv, id, room, hash), key,
      Uint8Array.from(bytes, c => c.charCodeAt(0))));
  } catch { throw unavailable(); }
}
