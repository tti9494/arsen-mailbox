import { json, SECURITY_HEADERS, type Env } from "./app";
import { session } from "./account-session";
import { ownProfile } from "./account-profile";

// 802: other ARSEN sites (home) send the browser to GET <account>/logout?return=<url> and read
// GET <account>/api/session/status. Both are served only on the account host (audience "home").

const RETURN_ORIGINS = [
  "https://arsen-ai.com",
  "https://www.arsen-ai.com",
  "https://account.arsen-ai.com",
];
export const DEFAULT_RETURN = "https://arsen-ai.com/";
const STATUS_ORIGINS = ["https://arsen-ai.com", "https://www.arsen-ai.com"];

// Exact origin + path only. The raw text is checked before parsing so no URL-parser leniency
// (backslashes, tabs, userinfo, case, encoded slashes, protocol-relative paths) can change the host.
export function safeReturn(raw: string | null, accountOrigin?: string): string {
  if (raw === null || raw.length === 0 || raw.length > 512) return DEFAULT_RETURN;
  if (!/^[\x21-\x7e]+$/.test(raw) || /[\\@]/.test(raw) || /%(?:2f|5c|40|00|0[9ad])/i.test(raw)) return DEFAULT_RETURN;
  const origins = accountOrigin && !RETURN_ORIGINS.includes(accountOrigin) ? [...RETURN_ORIGINS, accountOrigin] : RETURN_ORIGINS;
  const origin = origins.find((o) => raw === o || raw.startsWith(o + "/"));
  if (!origin) return DEFAULT_RETURN;
  const rest = raw.slice(origin.length);
  if (rest.startsWith("//")) return DEFAULT_RETURN;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return DEFAULT_RETURN;
  }
  if (url.origin !== origin || url.username || url.password || url.pathname.startsWith("//")) return DEFAULT_RETURN;
  return url.href;
}

const escapeAttr = (v: string) =>
  v.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// The GET page itself changes nothing. Its own script then sends the existing same-origin
// POST /api/account/logout-device (Origin + JSON checked by sameOrigin), so an <img>/<script>/<iframe>
// or a cross-site form cannot log anyone out. A navigation from another arsen-ai.com site
// (Sec-Fetch-Site same-site/same-origin) logs out at once; any other navigation shows one button.
export function logoutPage(request: Request, env: Env, url: URL) {
  const extra = [...url.searchParams.keys()].some((k) => k !== "return") || url.searchParams.getAll("return").length > 1;
  const target = extra ? DEFAULT_RETURN : safeReturn(url.searchParams.get("return"), env.ACCOUNT_ORIGIN);
  const site = request.headers.get("sec-fetch-site");
  const auto = (site === "same-origin" || site === "same-site") && request.headers.get("sec-fetch-dest") === "document";
  const html =
    '<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow"><title>로그아웃 · ARSEN AI</title>' +
    '<link rel="icon" href="/icons/icon.svg"><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/styles.css">' +
    '<script type="module" src="/js/account-logout.js"></script></head><body>' +
    '<main id="logout" class="account-logout" data-return="' + escapeAttr(target) + '" data-auto="' + (auto ? "1" : "0") + '">' +
    "<h1>ARSEN 계정 로그아웃</h1>" +
    '<p id="logout-status" role="status">' + (auto ? "로그아웃하는 중입니다." : "이 브라우저에서 ARSEN 계정을 로그아웃할까요?") + "</p>" +
    '<button id="logout-confirm" type="button"' + (auto ? " hidden" : "") + ">로그아웃</button> " +
    '<a id="logout-cancel" href="' + escapeAttr(target) + '">돌아가기</a></main></body></html>';
  return new Response(html, {
    headers: {
      ...SECURITY_HEADERS,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy":
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
    },
  });
}

// Simple GET (no preflight). CORS headers only for an exactly matching allowed Origin.
export async function sessionStatus(request: Request, env: Env, url: URL) {
  const origin = request.headers.get("origin");
  const cors: Record<string, string> =
    origin !== null && STATUS_ORIGINS.includes(origin)
      ? { "access-control-allow-origin": origin, "access-control-allow-credentials": "true" }
      : {};
  const finish = (body: object, status = 200) => {
    const r = json(body, status);
    for (const [k, v] of Object.entries(cors)) r.headers.set(k, v);
    r.headers.set("vary", "Origin");
    r.headers.set("cache-control", "no-store");
    return r;
  };
  if (request.method !== "GET" || url.search || request.headers.has("authorization") || request.headers.has("x-mailbox-key"))
    return finish({ error: "not_found" }, 404);
  const s = await session(request, env);
  if (!s) return finish({ logged_in: false });
  const profile = await ownProfile(env, s.account_id);
  return finish({ logged_in: true, display_name: profile?.nickname || null });
}
