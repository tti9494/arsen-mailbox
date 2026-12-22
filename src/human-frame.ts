// Deploy this entry on its own hostname with public configuration only (no D1 or account bindings).
export type FrameConfig = {
  HUMAN_ORIGIN?: string;
  PUBLIC_BASE_URL?: string;
  ACCOUNT_ORIGIN?: string;
  MAILBOX_ORIGIN?: string;
  TURNSTILE_SITEKEY?: string;
  SSO_LOCAL?: string;
};
// SSO has two registered parents. A standalone mailbox registers only its own public origin.
export function frameParents(env: FrameConfig): string[] {
  const sso = env.ACCOUNT_ORIGIN !== undefined ||
    env.MAILBOX_ORIGIN !== undefined;
  const parents = sso
    ? [env.ACCOUNT_ORIGIN, env.MAILBOX_ORIGIN]
    : [env.PUBLIC_BASE_URL];
  const values = [env.HUMAN_ORIGIN, ...parents];
  if (
    !values.every((value): value is string =>
      typeof value === "string" && value.length > 0
    )
  ) return [];
  const official = sso
    ? [
      "https://verify.arsen-ai.com",
      env.ACCOUNT_ORIGIN === "https://account.arsen-ai.com" ? env.ACCOUNT_ORIGIN : "https://arsen-ai.com",
      "https://mailbox.arsen-ai.com",
    ]
    : ["https://verify.arsen-ai.com", "https://mailbox.arsen-ai.com"];
  if (values.every((v, i) => v === official[i])) return values.slice(1);
  if (env.SSO_LOCAL !== "on") return [];
  try {
    const urls = values.map((v) => new URL(v));
    const protocol = urls[0].protocol;
    const hosts = sso
      ? [
        "verify.localhost",
        protocol === "http:" ? "127.0.0.1" : "home.localhost",
        "mailbox.localhost",
      ]
      : ["verify.localhost", "mailbox.localhost"];
    if (
      ["http:", "https:"].includes(protocol) &&
      urls.every((u, i) =>
        u.protocol === protocol && u.origin === values[i] &&
        u.hostname === hosts[i]
      )
    ) return values.slice(1);
  } catch { /* Invalid configuration disables the frame. */ }
  return [];
}
export function frameOrigin(env: FrameConfig) {
  return frameParents(env).length ? env.HUMAN_ORIGIN! : "";
}
export function directHumanAllowed(env: FrameConfig, url: URL) {
  return env.HUMAN_ORIGIN === undefined &&
    (env.MAILBOX_ORIGIN ? url.origin === env.MAILBOX_ORIGIN : url.origin !== env.ACCOUNT_ORIGIN);
}
const script = `
const {parents,sitekey,fixture}=document.documentElement.dataset;
let peer, nonce, widget;
function send(token){parent.postMessage({type:"human-result",nonce,token},peer);}
addEventListener("message", event=>{
 if(event.source!==parent || !parents.split(" ").includes(event.origin) || event.data?.type!=="human-start" || !/^[a-f0-9-]{36}$/.test(event.data.nonce))return;
 if(peer){if(event.origin===peer && event.data.nonce===nonce && widget!==undefined)window.turnstile?.reset(widget);return;}
 peer=event.origin;nonce=event.data.nonce;
 const slot=document.querySelector("main");
 if(fixture==="yes"){
  const input=document.createElement("input");input.type="checkbox";
  const label=document.createElement("label");label.append(input,"사람 확인 (로컬 테스트)");slot.replaceChildren(label);
  input.onchange=()=>send(input.checked?"XXXX.DUMMY.TOKEN.XXXX":"");return;
 }
 const loader=document.createElement("script");loader.src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
 loader.onload=()=>{widget=window.turnstile.render(slot,{sitekey,action:"mailbox_human",size:"flexible",callback:send,"expired-callback":()=>send(""),"error-callback":()=>send("")});};
 loader.onerror=()=>{slot.textContent="사람 확인을 불러오지 못했습니다.";send("");};
 document.head.append(loader);
});
`;
export function serveHuman(req: Request, env: FrameConfig) {
  const parents = frameParents(env).join(" "), u = new URL(req.url);
  const origin = parents ? env.HUMAN_ORIGIN : "";
  const fixture = env.SSO_LOCAL === "on" &&
    env.TURNSTILE_SITEKEY === "1x00000000000000000000AA";
  const source = fixture ? "" : " https://challenges.cloudflare.com";
  const headers = new Headers({
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "permissions-policy":
      "publickey-credentials-get=(), publickey-credentials-create=(), camera=(), microphone=(), geolocation=()",
    "content-security-policy": "default-src 'none'; script-src 'self'" +
      source + "; frame-src" + (source || " 'none'") + "; connect-src" +
      (source || " 'none'") + "; frame-ancestors " +
      (origin ? parents : "'none'") +
      "; form-action 'none'; base-uri 'none'; object-src 'none'",
  });
  if (
    !origin || u.origin !== origin || !["GET", "HEAD"].includes(req.method) ||
    u.search || req.headers.has("authorization") ||
    !/^[\w-]{1,128}$/.test(env.TURNSTILE_SITEKEY || "") ||
    !["/human", "/widget.js"].includes(u.pathname)
  ) return new Response(null, { status: 404, headers });
  const js = u.pathname === "/widget.js";
  headers.set(
    "content-type",
    js ? "application/javascript; charset=utf-8" : "text/html; charset=utf-8",
  );
  return new Response(
    req.method === "HEAD"
      ? null
      : js
      ? script
      : `<!doctype html><html lang="ko" data-parents="${parents}" data-sitekey="${env.TURNSTILE_SITEKEY}" data-fixture="${
        fixture ? "yes" : "no"
      }"><meta charset="utf-8"><title>사람 확인</title><main></main><script type="module" src="/widget.js"></script></html>`,
    { headers },
  );
}
export default { fetch: serveHuman };
