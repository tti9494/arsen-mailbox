import { accountToken } from "./account-session";
import { currentEpoch, EPOCH_NOT_LOWERED, json, readBody, sha256hex, type Env } from "./app";
import { challenge } from "./home-sso";
import { registeredPlazaCallback } from "./plaza-registration";
import { requireSql } from "./transaction";

const encoder = new TextEncoder();
async function plazaSubject(secret: string, id: string) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode("arsen:plaza:subject:" + id));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const isDigest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const liveParent = "s.audience='home' AND s.expires>unixepoch() AND s.epoch=?" +
  " AND s.generation=COALESCE((SELECT generation FROM account_generations WHERE account_id=s.account_id),0) AND " + EPOCH_NOT_LOWERED;

// Separate service binding entry. The public mailbox Worker does not route to it.
export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    const registeredCallback = registeredPlazaCallback(env);
    if (!registeredCallback || url.origin !== "https://plaza.internal" || url.search || request.method !== "POST" ||
        !["/prepare", "/exchange", "/verify", "/revoke"].includes(url.pathname))
      return new Response(null, { status: 404 });

    const subjectKey = env.SOURCE_HASH_KEY;
    if (!subjectKey?.trim()) return new Response(null, { status: 503 });
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json")
      return new Response(null, { status: 403 });

    try {
      const { client, callback, state, challenge: proof, code, verifier, digest } = await readBody(request, 1024);
      if (client !== "plaza") return new Response(null, { status: 403 });
      const db = env.DB;
      if (url.pathname === "/prepare") {
        if (callback !== registeredCallback || !isDigest(state) || typeof proof !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(proof))
          return new Response(null, { status: 403 });
        await db.prepare("INSERT INTO sso_transactions VALUES(?,?, '',?,'plaza',?,'/plaza',unixepoch()+300)")
          .bind(state, await sha256hex(accountToken()), proof, registeredCallback).run();
        return new Response(null, { status: 204 });
      }

      if (!isDigest(digest)) return new Response(null, { status: 403 });
      if (url.pathname === "/revoke") {
        await db.prepare("DELETE FROM plaza_sessions WHERE digest=?").bind(digest).run();
        return new Response(null, { status: 204 });
      }
      const epoch = await currentEpoch(env);
      if (url.pathname === "/verify") {
        const subject = await db.prepare("SELECT s.account_id FROM plaza_sessions p JOIN account_sessions s ON s.digest=p.parent" +
          " WHERE p.digest=? AND " + liveParent).bind(digest, epoch, epoch).first<string>("account_id");
        return subject ? json({ active: true, sub: await plazaSubject(subjectKey, subject) }) :
          new Response(null, { status: 401 });
      }

      if (callback !== registeredCallback || !isDigest(state) || !isDigest(code) || !isDigest(verifier))
        return new Response(null, { status: 403 });
      await db.batch([
        db.prepare("INSERT INTO plaza_sessions(digest,parent) SELECT ?,s.digest FROM sso_codes c" +
          " JOIN sso_transactions t ON t.state=c.state JOIN account_sessions s ON s.digest=c.parent" +
          " WHERE c.digest=? AND t.state=? AND t.challenge=? AND t.client='plaza' AND t.callback=?" +
          " AND t.expires>unixepoch() AND c.expires>unixepoch() AND c.account_id=s.account_id" +
          " AND c.generation=s.generation AND c.epoch=s.epoch AND " + liveParent)
          .bind(digest, await sha256hex(code), state, await challenge(verifier), registeredCallback, epoch, epoch),
        requireSql(db, "forbidden", "changes()=1"),
        db.prepare("DELETE FROM sso_transactions WHERE state=? AND client='plaza'").bind(state),
      ]);
      return new Response(null, { status: 204 });
    } catch {
      return new Response(null, { status: 403 });
    }
  },
};
