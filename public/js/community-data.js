import { el } from "./dom.js?v=2.3.0";

export const SUPPORT_LINK_LABEL = "후원·1:1 문의";

export async function readJson(url) {
  const res = await fetch(url, {
    credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(6000),
  });
  if (!res.ok || !res.headers.get("content-type")?.includes("application/json")) throw new Error("unavailable");
  return res.json();
}

export function readCommunityData() {
  return readJson("/community-data.json?v=2.3.0");
}

export function communityLink(label, value) {
  if (typeof value !== "string") return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  return el("a", { className: "btn", text: label, href: url.href, target: "_blank", rel: "noopener noreferrer" });
}
