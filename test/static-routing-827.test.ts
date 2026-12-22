// 827: static files leave through the asset layer without a Worker call. These checks keep the three places that
// decide it in step: wrangler.example.jsonc (deployed), src/wrangler.local.jsonc (local servers) and public/_headers.
// The matching below follows the asset router: a negative rule wins, "*" spans any characters, the path is compared
// exactly as sent, and a path a negative rule takes never comes back to the Worker.
import { expect, it } from "vitest";
import deployedText from "../wrangler.example.jsonc?raw";
import localText from "../src/wrangler.local.jsonc?raw";
import headersText from "../public/_headers?raw";

const jsonc = (text: string) => JSON.parse(text.replace(/^\s*\/\/.*$/gm, ""));
const rules: string[] = jsonc(deployedText).assets.run_worker_first;
const negative = rules.filter((r) => r.startsWith("!")).map((r) => r.slice(1));
const glob = (rule: string) => new RegExp("^" + rule.split("*").map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
const direct = (path: string) => negative.some((r) => glob(r).test(path));

// Every file under public/, as an address. (Only the names are used; nothing is loaded.)
const files = Object.keys(import.meta.glob("../public/**/*")).map((p) => p.slice("../public".length));

// public/_headers, read the way the asset layer reads it: a path line, then indented "Name: value" lines;
// "! Name" drops what an earlier matching rule set; a trailing "*" matches the rest of the path.
type Rule = { path: string; set: [string, string][]; unset: string[] };
const headerRules: Rule[] = [];
for (const line of headersText.split("\n")) {
  if (!line.trim() || line.trim().startsWith("#")) continue;
  if (!/^\s/.test(line)) { headerRules.push({ path: line.trim(), set: [], unset: [] }); continue; }
  const rule = headerRules[headerRules.length - 1];
  const text = line.trim();
  if (text.startsWith("!")) rule.unset.push(text.slice(1).trim().toLowerCase());
  else rule.set.push([text.slice(0, text.indexOf(":")).trim().toLowerCase(), text.slice(text.indexOf(":") + 1).trim()]);
}
function headersFor(path: string) {
  const out: Record<string, string> = {};
  for (const rule of headerRules) {
    if (!glob(rule.path).test(path)) continue;
    for (const name of rule.unset) delete out[name];
    for (const [name, value] of rule.set) out[name] = out[name] ? out[name] + ", " + value : value;
  }
  return out;
}

it("uses the same rules for the deployed Worker and the local servers", () => {
  expect(jsonc(localText).assets.run_worker_first).toEqual(rules);
  expect(jsonc(deployedText).assets.html_handling).toBe("none");
  expect(jsonc(localText).assets.html_handling).toBe("none");
});

it("keeps the Worker first by default and lets out only named static kinds", () => {
  expect(rules[0]).toBe("/*");
  expect(rules.slice(1).every((r) => r.startsWith("!/"))).toBe(true);
  // A rule is either one named file or "<asset-only folder>/*.<static extension>". Nothing a document could match.
  const shape = /^\/(?:js|css|fonts|icons|space|space\/themes|assets|store|public346)\/\*\.(?:js|json|css|woff2|ttf|png|svg|webp)$/;
  for (const rule of negative) expect(shape.test(rule) || ["/manifest.webmanifest", "/whats-new.json"].includes(rule), rule).toBe(true);
  expect(new Set(rules).size).toBe(rules.length);
  expect(rules.length).toBeLessThanOrEqual(100);
});

it("never lets a document or a gated file out without the Worker", () => {
  const out = files.filter(direct);
  expect(out.length).toBeGreaterThan(150);
  expect(out.filter((p) => /\.html?$/i.test(p))).toEqual([]);
  expect(out.filter((p) => p.startsWith("/dev/") || p.startsWith("/account/") || p.startsWith("/app/"))).toEqual([]);
  for (const kept of ["/index.html", "/account/index.html", "/store/index.html", "/store/collection.html",
    "/app/store-apply.html", "/community.html", "/community-guide.html", "/help.html", "/mailbox-push-sw.js", "/community-data.json"])
    expect(files.includes(kept) && !direct(kept), kept).toBe(true);
  // Addresses the Worker answers itself: shells, the API, rooms, sign-in, the theme list.
  for (const path of ["/", "/app", "/app/", "/app/abcDEF123456", "/r/abcDEF123456", "/my-rooms", "/feedback", "/feedback/manage", "/community",
    "/community/guide", "/account", "/store", "/store/", "/admin", "/admin/", "/admin/rooms", "/admin.html", "/healthz",
    "/api/me", "/api/sso/start", "/api/sso/callback", "/api/service/me", "/api/session/status", "/api/account/me", "/api/store/x.js",
    "/api/rooms/a/b.png", "/r/abcDEF123456/messages", "/r/abcDEF123456/image/x.png", "/r/abcDEF123456/image/x.webp", "/v1/chat.js",
    "/go/mailbox", "/device/logout", "/logout", "/human", "/space/themes.json", "/js/", "/js/api", "/js/api.js.html",
    "/js/..%2fadmin.html", "/js/%2e%2e%2fadmin.html", "//admin.html", "/JS/api.js", "/_headers"])
    expect(direct(path), path).toBe(false);
  for (const path of ["/js/api.js", "/css/styles.css", "/space/room.js", "/space/themes/dark.json", "/fonts/PretendardVariable.woff2",
    "/icons/icon.svg", "/assets/assistants/claude.webp", "/store/skin.css", "/public346/product-fonts.css", "/manifest.webmanifest", "/whats-new.json"])
    expect(files.includes(path) && direct(path), path).toBe(true);
});

it("gives every file the Worker no longer sees the headers the Worker used to add", () => {
  for (const path of files.filter(direct)) {
    const h = headersFor(path);
    expect(h["x-content-type-options"], path).toBe("nosniff");
    expect(h["referrer-policy"], path).toBe("no-referrer");
    expect(h["x-robots-tag"], path).toBe("noindex, nofollow, noarchive");
    expect(h["x-frame-options"], path).toBe("DENY");
    expect(h["strict-transport-security"], path).toBe("max-age=15552000");
    const csp = h["content-security-policy"];
    for (const part of ["default-src 'none'", "frame-ancestors 'none'", "base-uri 'none'"]) expect(csp, path).toContain(part);
    expect(csp, path).not.toMatch(/script-src|unsafe|\*/);
    // One cache rule per file. Only font files are kept without revalidation; nothing is "immutable", because no
    // file name carries a content hash (files are edited in place under the same name).
    const font = /\.(?:woff2|ttf)$/.test(path);
    expect(h["cache-control"], path).toBe(font ? "public, max-age=604800" : "no-cache");
  }
});

it("still answers documents and unknown admin addresses from the Worker with its own headers", async () => {
  const { default: worker } = await import("../src/app");
  const { env } = await import("cloudflare:test");
  const shell = await worker.fetch(new Request("https://mailbox.example.test/app"), env);
  expect(shell.status).toBe(200);
  expect(shell.headers.get("cache-control")).toBe("no-store");
  expect(shell.headers.get("content-security-policy")).toContain("script-src 'self'");
  expect(shell.headers.get("x-frame-options")).toBe("DENY");
  const hidden = await worker.fetch(new Request("https://mailbox.example.test/admin.html"), env);
  expect(hidden.status).toBe(404);
  const console = await worker.fetch(new Request("https://mailbox.example.test/admin"), env);
  expect(console.status).toBe(401); // no page: only the key-gated room owner API
});
