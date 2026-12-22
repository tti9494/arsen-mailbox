import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import worker, { SECURITY_HEADERS, type Env } from "../src/app";

const publicHome = "https://arsen-ai.com";
const publicMailbox = "https://mailbox.arsen-ai.com";
const localHome = "http://127.0.0.1:18967";
const localMailbox = "http://mailbox.localhost:18969";

function site(home: string, mailbox: string, local: boolean, status = 200): Env {
  return {
    ...env,
    ACCOUNT_ORIGIN: home,
    MAILBOX_ORIGIN: mailbox,
    SSO_LOCAL: local ? "on" : "off",
    HOME_ASSETS: {
      async fetch(request: Request) {
        return new Response(request.method === "HEAD" ? null : "<!doctype html><title>Public page</title>", {
          status,
          headers: { "content-type": "text/html", "x-robots-tag": "noindex" },
        });
      },
    } as Fetcher,
  };
}

it("redirects only home reads to the verified mailbox community with the security headers", async () => {
  for (const [home, mailbox, local] of [[publicHome, publicMailbox, false], [localHome, localMailbox, true]] as const) {
    const config = site(home, mailbox, local);
    for (const path of ["/community", "/community/"]) {
      for (const method of ["GET", "HEAD"]) {
        const response = await worker.fetch(new Request(home + path + "?next=https://example.test", { method }), config);
        expect(response.status).toBe(303);
        expect(response.headers.get("location")).toBe(mailbox + "/community");
        for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
          expect(response.headers.get(name)).toBe(value);
        }
        expect(await response.text()).toBe("");
      }
    }
    const write = await worker.fetch(new Request(home + "/community", { method: "POST" }), config);
    expect(write.status).toBe(404);
    expect(write.headers.has("location")).toBe(false);
  }

  const withPath = site(publicHome, publicMailbox + "/other?example=1", false);
  const normalized = await worker.fetch(new Request(publicHome + "/community"), withPath);
  expect(normalized.headers.get("location")).toBe(publicMailbox + "/community");

  const wrongOrigin = site(publicHome, "https://example.test", false);
  const untrusted = await worker.fetch(new Request(publicHome + "/community"), wrongOrigin);
  expect(untrusted.headers.has("location")).toBe(false);
  const mailbox = await worker.fetch(new Request(publicMailbox + "/community"), site(publicHome, publicMailbox, false));
  expect(mailbox.status).toBe(200);
  expect(mailbox.headers.has("location")).toBe(false);
});

it("removes noindex from successful public homepage documents while retaining the other headers and private rules", async () => {
  const config = site(publicHome, publicMailbox, false);
  const fixture = site(localHome, localMailbox, true);
  for (const path of ["/", "/index.html", "/inquiry.html", "/contact.html", "/consulting.html"]) {
    for (const method of ["GET", "HEAD"]) {
      const published = await worker.fetch(new Request(publicHome + path, { method }), config);
      expect(published.status).toBe(200);
      expect(published.headers.has("x-robots-tag")).toBe(false);
      expect(published.headers.get("content-security-policy")).toContain("script-src 'self'");
      expect(published.headers.get("x-frame-options")).toBe("DENY");
      expect(published.headers.get("cache-control")).toBe("no-store");
      const preview = await worker.fetch(new Request(localHome + path, { method }), fixture);
      expect(preview.headers.get("x-robots-tag")).toBe(SECURITY_HEADERS["x-robots-tag"]);
    }
  }
  const unavailable = site(publicHome, publicMailbox, false, 404);
  const missing = await worker.fetch(new Request(publicHome + "/inquiry.html"), unavailable);
  expect(missing.status).toBe(404);
  expect(missing.headers.get("x-robots-tag")).toContain("noindex");
  for (const path of ["/account", "/store", "/api/account/me", "/before.html", "/assets/sample.js"]) {
    const response = await worker.fetch(new Request(publicHome + path), config);
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
  }
  for (const path of ["/app", "/api/service/me"]) {
    const response = await worker.fetch(new Request(publicMailbox + path), config);
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
  }
});

it("keeps the marketing site outside the dedicated account host", async () => {
  const account = "https://account.arsen-ai.com";
  const config = site(account, publicMailbox, false);
  let response = await worker.fetch(new Request(account + "/"), config);
  expect(response.headers.get("location")).toBe("/account");
  for (const path of ["/index.html", "/consulting.html", "/assets/theme-loader.js"]) {
    response = await worker.fetch(new Request(account + path), config);
    expect(response.status).toBe(404);
  }
  expect((await worker.fetch(new Request(publicHome + "/api/account/me"), config)).ok).toBe(false);
  expect((await worker.fetch(new Request(account + "/api/account/me"), config)).ok).toBe(true);
});
