import { createServer } from "node:http";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";


const token = () => randomBytes(32).toString("base64url");
const sha = (v) => createHash("sha256").update(v).digest("base64url");
const providers = {
  google: {
    issuer: "https://accounts.google.com",
    token: "https://oauth2.googleapis.com/token",
    jwks: "https://www.googleapis.com/oauth2/v3/certs",
  },
  kakao: {
    issuer: "https://kauth.kakao.com",
    token: "https://kauth.kakao.com/oauth/token",
    jwks: "https://kauth.kakao.com/.well-known/jwks.json",
  },
};
export async function previewServices(dir, real, rp="http://127.0.0.1:18157", idp="http://localhost:18158", config=".dev.vars.account", listenPort=Number(new URL(idp).port)) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const secrets = real ? parseEnv(await readFile(config, "utf8")) : {};
  const names = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "KAKAO_REST_API_KEY", "KAKAO_CLIENT_SECRET"];
  const bindings = Object.fromEntries(names.map((name) => [name, real ? secrets[name] : "fixture-" + name]));
  if (names.some((n) => !bindings[n])) throw Error("Missing provider configuration");
  const codes = new Map(),
    bearers = new Map(),
    pending = new Map();
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "preview", alg: "RS256", use: "sig" };
  function put(map, k, v) {
    for (const [id, x] of map) if (x.exp < Date.now()) map.delete(id);
    map.set(k, { ...v, exp: Date.now() + 120000 });
  }
  function take(map, k) {
    const o = map.get(k);
    map.delete(k);
    return o?.exp > Date.now() ? o : null;
  }
  const server = createServer(async (req, res) => {
    try {
      if (req.headers.host !== new URL(idp).host) throw Error();
      const u = new URL(req.url, idp),
        match = /^\/(google|kakao)\/authorize$/.exec(u.pathname);
      if (!match) throw Error();
      res.setHeader("cache-control", "no-store");
      res.setHeader("referrer-policy", "strict-origin");
      res.setHeader(
        "content-security-policy",
        "default-src 'none'; form-action 'self' " + rp + "; frame-ancestors 'none'",
      );
      if (req.method === "GET") {
        const p = match[1],
          q = Object.fromEntries(u.searchParams);
        if (
          q.client_id !== bindings[p === "google" ? "GOOGLE_CLIENT_ID" : "KAKAO_REST_API_KEY"] ||
          q.redirect_uri !== rp + "/api/account/oauth/" + p + "/callback" ||
          !q.state ||
          !q.nonce ||
          (p === "google" && q.code_challenge_method !== "S256")
        )
          throw Error();
        const ticket = token();
        put(pending, ticket, { q, p });
        res.setHeader("content-type", "text/html; charset=utf-8");
        res.end(
          '<!doctype html><html lang="ko"><meta name="viewport" content="width=device-width"><title>시험용 로그인</title><h1>' +
            p +
            ' 합성 계정</h1><form method="post"><input type="hidden" name="ticket" value="' +
            ticket +
            '"><label>계정 <select name="person"><option>demo</option><option>second</option><option>third</option></select></label> <button>이 계정으로 계속</button></form></html>',
        );
      } else if (req.method === "POST" && req.headers.origin === idp) {
        let body = "";
        for await (const part of req) {
          body += part;
          if (body.length > 1024) throw Error();
        }
        const f = new URLSearchParams(body),
          a = take(pending, f.get("ticket")),
          person = f.get("person");
        if (!a || a.p !== match[1] || !["demo", "second", "third"].includes(person)) throw Error();
        const code = token();
        put(codes, code, { ...a, person });
        const dest = new URL(a.q.redirect_uri);
        dest.searchParams.set("state", a.q.state);
        dest.searchParams.set("code", code);
        res.writeHead(303, { location: dest.href });
        res.end();
      } else throw Error();
    } catch {
      res.writeHead(403);
      res.end();
    }
  });
  if (!real)
    await new Promise((resolve, reject) => server.once("error", reject).listen(listenPort, "127.0.0.1", resolve));
  async function outbound(req) {
    const p = Object.keys(providers).find((p) => [providers[p].token, providers[p].jwks].includes(req.url));
    if (!p && req.url !== "https://kapi.kakao.com/v2/user/me") return new Response(null, { status: 403 });
    if (real) return fetch(req, { redirect: "error", signal: AbortSignal.timeout(7000) });
    if (!p) {
      const a = take(bearers, req.headers.get("authorization")?.slice(7));
      if (!a) return new Response(null, { status: 403 });
      return Response.json({
        id: a.id,
        kakao_account: { email: a.email, is_email_valid: true, is_email_verified: true },
      });
    }
    if (req.url === providers[p].jwks) return Response.json({ keys: [jwk] });
    const form = new URLSearchParams(await req.text()),
      a = take(codes, form.get("code"));
    if (
      !a ||
      a.p !== p ||
      form.get("redirect_uri") !== a.q.redirect_uri ||
      form.get("client_id") !== a.q.client_id ||
      form.get("client_secret") !==
        bindings[p === "google" ? "GOOGLE_CLIENT_SECRET" : "KAKAO_CLIENT_SECRET"] ||
      (p === "google" && sha(form.get("code_verifier") || "") !== a.q.code_challenge)
    )
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    const email = a.person + "@example.test",
      id = a.person === "demo" ? 11001 : a.person === "third" ? 11003 : 11002,
      now = Math.floor(Date.now() / 1000);
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const content =
      b64({ alg: "RS256", kid: "preview" }) +
      "." +
      b64({
        iss: providers[p].issuer,
        sub: String(id),
        aud: a.q.client_id,
        nonce: a.q.nonce,
        iat: now,
        exp: now + 60,
        email,
        email_verified: true,
      });
    const access = token();
    put(bearers, access, { email, id });
    return Response.json({
      token_type: "Bearer",
      access_token: access,
      id_token: content + "." + sign("RSA-SHA256", Buffer.from(content), privateKey).toString("base64url"),
    });
  }
  return {
    bindings: { ...bindings, GOOGLE_LOGIN_ENABLED: "on", KAKAO_LOGIN_ENABLED: "on", ACCOUNT_ORIGIN: rp, ACCOUNT_FIXTURE_IDP: real ? "off" : "on" },
    outbound,
    mail: async (req) => {
      if (req.method !== "POST" || !["https://mail.internal/verification","https://mail.internal/notice"].includes(req.url)) return new Response(null,{status:403});
      const m = await req.json();
      if (!!m.kind !== req.url.endsWith("/notice")) return new Response(null,{status:403});
      if (typeof m.email !== "string" || !/^[a-z0-9._+-]+@example\.test$/.test(m.email))
        return new Response(null, { status: 403 });
      await writeFile(join(dir, sha(m.email) + (m.kind ? "-notice.json" : ".json")), JSON.stringify(m), {
        mode: 0o600,
      });
      return new Response(null, { status: 204 });
    },
    close: () => server.close(),
  };
}
