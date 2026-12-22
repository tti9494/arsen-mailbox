import { env } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import { frameOrigin, serveHuman } from "../src/human-frame";
import { verifyHuman } from "../src/enrollment";
import worker, { sha256hex, type Env } from "../src/app";
const cfg = {
  ...env,
  ACCOUNT_ORIGIN: "https://arsen-ai.com",
  MAILBOX_ORIGIN: "https://mailbox.arsen-ai.com",
  HUMAN_ORIGIN: "https://verify.arsen-ai.com",
  TURNSTILE_SITEKEY: "public-sitekey",
  TURNSTILE_SECRET: "fixture-provider-config",
};
afterEach(() => vi.unstubAllGlobals());
it("serves the public verifier only on its configured origin and allows the provider only in that frame", async () => {
  const r = serveHuman(new Request(cfg.HUMAN_ORIGIN + "/human"), cfg);
  expect(r.status).toBe(200);
  expect(r.headers.get("content-security-policy")).toContain(
    "script-src 'self' https://challenges.cloudflare.com",
  );
  expect(r.headers.has("set-cookie")).toBe(false);
  for (
    const u of [
      cfg.HUMAN_ORIGIN + "/api/sso/callback",
      cfg.ACCOUNT_ORIGIN + "/human",
    ]
  ) {
    expect(serveHuman(new Request(u), cfg).status).toBe(404);
  }
  expect(frameOrigin({ ...cfg, HUMAN_ORIGIN: "broken", SSO_LOCAL: "on" })).toBe(
    "",
  );
});
it("binds site verification to the isolated hostname and action, and refuses a missing binding", async () => {
  for (
    const [host, action, valid] of [
      ["verify.arsen-ai.com", "mailbox_human", true],
      ["arsen-ai.com", "mailbox_human", false],
      ["verify.arsen-ai.com", "other", false],
    ] as const
  ) {
    vi.stubGlobal(
      "fetch",
      async () => Response.json({ success: true, hostname: host, action }),
    );
    const run = verifyHuman(cfg, new URL(cfg.ACCOUNT_ORIGIN), "fixture");
    if (valid) await expect(run).resolves.toBeUndefined();
    else await expect(run).rejects.toThrow();
  }
  await expect(
    verifyHuman(
      { ...cfg, HUMAN_ORIGIN: undefined },
      new URL(cfg.ACCOUNT_ORIGIN),
      "fixture",
    ),
  ).rejects.toThrow();
});

it.each(["standalone", "sso"])(
  "publishes the same verifier on the parent shell and child policy in %s mode",
  async (mode) => {
    const single = mode === "standalone";
    const mailbox = cfg.MAILBOX_ORIGIN;
    const settings = {
      ...cfg,
      PUBLIC_BASE_URL: mailbox,
      ACCOUNT_ORIGIN: single ? undefined : cfg.ACCOUNT_ORIGIN,
      MAILBOX_ORIGIN: single ? undefined : mailbox,
      ASSETS: {
        fetch: async () =>
          new Response('<meta name="human-origin" content="">', {
            headers: { "content-type": "text/html" },
          }),
      } as unknown as Fetcher,
    };
    const { serveAsset } = await import("../src/v2");
    const url = new URL("/app", mailbox);
    const parent = await serveAsset(new Request(url), settings, url);
    expect(await parent.text()).toContain('content="' + cfg.HUMAN_ORIGIN + '"');
    const directives = (r: Response) =>
      r.headers.get("content-security-policy")!.split(";").map((v) => v.trim());
    expect(directives(parent)).toContain("script-src 'self'");
    expect(directives(parent)).toContain("frame-src " + cfg.HUMAN_ORIGIN);
    const child = serveHuman(
      new Request(cfg.HUMAN_ORIGIN + "/human"),
      settings,
    );
    expect(child.status).toBe(200);
    expect(directives(child)).toContain(
      "frame-ancestors " +
        (single ? mailbox : cfg.ACCOUNT_ORIGIN + " " + mailbox),
    );
    expect(directives(child)).toContain("default-src 'none'");
    expect(directives(child).some((v) => v.startsWith("style-src"))).toBe(
      false,
    );
    vi.stubGlobal(
      "fetch",
      async () =>
        Response.json({
          success: true,
          hostname: "verify.arsen-ai.com",
          action: "mailbox_human",
        }),
    );
    await expect(verifyHuman(settings, url, "fixture")).resolves
      .toBeUndefined();
    if (single) {
      await expect(
        verifyHuman(settings, new URL(cfg.ACCOUNT_ORIGIN), "fixture"),
      ).rejects.toThrow();
    }
  },
);

it("closes incomplete or unregistered standalone configuration before site verification", async () => {
  const outbound = vi.fn();
  vi.stubGlobal("fetch", outbound);
  for (
    const overrides of [
      { HUMAN_ORIGIN: "https://other.invalid" },
      { ACCOUNT_ORIGIN: cfg.ACCOUNT_ORIGIN },
      { MAILBOX_ORIGIN: cfg.MAILBOX_ORIGIN },
      { PUBLIC_BASE_URL: "https://wrong.invalid" },
    ]
  ) {
    const settings = {
      ...cfg,
      ACCOUNT_ORIGIN: undefined,
      MAILBOX_ORIGIN: undefined,
      PUBLIC_BASE_URL: cfg.MAILBOX_ORIGIN,
      ...overrides,
    };
    expect(frameOrigin(settings)).toBe("");
    expect(
      serveHuman(new Request(cfg.HUMAN_ORIGIN + "/human"), settings).status,
    ).toBe(404);
    await expect(verifyHuman(settings, new URL(cfg.MAILBOX_ORIGIN), "fixture"))
      .rejects.toThrow();
  }
  expect(outbound).not.toHaveBeenCalled();
});

it("preserves direct mailbox checks for signup, recovery, invite join and feedback", async () => {
  const mailbox = cfg.MAILBOX_ORIGIN;
  const settings: Env = {
    ...cfg,
    ACCOUNT_ORIGIN: "https://account.arsen-ai.com",
    PUBLIC_BASE_URL: mailbox,
    HUMAN_ORIGIN: undefined,
    SIGNUP_OPEN: "invite",
    SOURCE_HASH_KEY: "direct-human-fixture",
  };
  const provider = vi.fn(async (url: string, request: RequestInit) => {
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(request.redirect).toBe("manual");
    const proof = (request.body as URLSearchParams).get("response");
    return Response.json({ success: proof !== "rejected", hostname: proof === "wrong-host"
      ? "verify.arsen-ai.com" : new URL(mailbox).hostname });
  });
  vi.stubGlobal("fetch", provider);
  const post = (path: string, data: object, key?: string) => worker.fetch(new Request(mailbox + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: mailbox, ...(key ? { authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(data),
  }), settings);
  const verify = async (path: string, data: object, error: string, status = 200, bad = "rejected") => {
    const denied = await post(path, { ...data, turnstile: bad });
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error });
    const accepted = await post(path, { ...data, turnstile: "valid" });
    expect(accepted.status).toBe(status);
    return accepted;
  };
  const invite = "direct-human-enrollment";
  await env.DB.prepare("INSERT INTO invite_codes(code_hash,created_at,max_uses,expires_at) VALUES(?,unixepoch(),1,unixepoch()+300)")
    .bind(await sha256hex(invite)).run();
  const signup = await verify("/api/spaces", { invite, nickname: "격리 우편함" }, "forbidden");
  const { recovery_codes } = await signup.json<{ recovery_codes: string[] }>();
  const recovered = await verify("/api/spaces/recover", { code: recovery_codes[0] }, "forbidden", 200, "wrong-host");
  const { key } = await recovered.json<{ key: string }>();
  const room = await post("/api/rooms", { name: "격리 방" }, key);
  expect(room.status).toBe(200);
  const { room_id } = await room.json<{ room_id: string }>();
  const shared = await post(`/api/rooms/${room_id}/invites`, { max_uses: 1 }, key);
  expect(shared.status).toBe(200);
  const { link } = await shared.json<{ link: string }>();
  const token = new URLSearchParams(new URL(link).hash.slice(1)).get("i");
  await verify("/api/invites/join", { invite: token, room_id, name: "격리 참가자" }, "human_verification_failed");
  await verify("/api/feedback", { submission_id: crypto.randomUUID(), type: "bug", content: "격리 제보입니다" }, "forbidden", 202, "wrong-host");
  expect(provider).toHaveBeenCalledTimes(8);
  await expect(verifyHuman(settings, new URL(settings.ACCOUNT_ORIGIN!), "valid")).rejects.toThrow();
  expect(provider).toHaveBeenCalledTimes(8);
});

it("keeps the direct provider on mailbox assets and forbids it on the account host", async () => {
  const mailbox = cfg.MAILBOX_ORIGIN;
  const account = "https://account.arsen-ai.com";
  const settings: Env = {
    ...cfg, ACCOUNT_ORIGIN: account, HUMAN_ORIGIN: undefined,
    ASSETS: { fetch: async () => new Response('<meta name="human-origin" content=""><meta name="turnstile-sitekey" content="">', {
      headers: { "content-type": "text/html" },
    }) } as unknown as Fetcher,
  };
  const mailboxPage = await worker.fetch(new Request(mailbox + "/app"), settings);
  expect(mailboxPage.status).toBe(200);
  expect(mailboxPage.headers.get("content-security-policy")).toBe(
    "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
  );
  expect(await mailboxPage.text()).toContain('data-direct="true"');
  const accountPage = await worker.fetch(new Request(account + "/account"), settings);
  expect(accountPage.status).toBe(200);
  const policy = accountPage.headers.get("content-security-policy");
  expect(policy).not.toContain("challenges.cloudflare.com");
  expect(policy).toContain("frame-src 'none'");
  expect(policy).toContain(`form-action 'self' ${mailbox}/device/logout`);
  expect(await accountPage.text()).not.toContain("data-direct");
});

it("registers the standalone loopback pair only under the local flag", async () => {
  const settings = {
    HUMAN_ORIGIN: "http://verify.localhost:19463",
    PUBLIC_BASE_URL: "http://mailbox.localhost:19461",
    TURNSTILE_SITEKEY: "1x00000000000000000000AA",
    SSO_LOCAL: "on",
  };
  const r = serveHuman(new Request(settings.HUMAN_ORIGIN + "/human"), settings);
  expect(r.status).toBe(200);
  expect(await r.text()).toContain(
    'data-parents="' + settings.PUBLIC_BASE_URL + '"',
  );
  expect(r.headers.get("content-security-policy")).not.toContain(
    "challenges.cloudflare.com",
  );
  expect(frameOrigin({ ...settings, SSO_LOCAL: undefined })).toBe("");
});

it("binds the verification frame to the dedicated account site and mailbox", () => {
  const account = "https://account.arsen-ai.com";
  const settings = { ...cfg, ACCOUNT_ORIGIN: account };
  expect(frameOrigin(settings)).toBe(cfg.HUMAN_ORIGIN);
  const policy = serveHuman(new Request(cfg.HUMAN_ORIGIN + "/human"), settings).headers.get("content-security-policy");
  expect(policy).toContain("frame-ancestors " + account + " " + cfg.MAILBOX_ORIGIN);
  expect(policy).not.toContain(" https://arsen-ai.com");
});
