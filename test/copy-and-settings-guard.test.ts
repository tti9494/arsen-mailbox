import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { newKey, sha256hex, type Env } from "../src/app";
import appSource from "../public/js/app-room-519.js?raw";

const local: Env = {
  ...env,
  KEY_EPOCH: "0",
  SIGNUP_OPEN: "invite",
  SOURCE_HASH_KEY: "source-hash-test-fixture",
  TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
};
const db = env.DB;
const invite = newKey("ami_");
const testToken = "XXXX.DUMMY.TOKEN.XXXX";

function call(path: string, method = "GET", key?: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key) headers.authorization = "Bearer " + key;
  return worker.fetch(
    new Request("http://127.0.0.1" + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    local,
  );
}

describe("copy failure and settings overwrite guards", () => {
  beforeEach(async () => {
    await db.batch(
      ["DELETE FROM spaces", "DELETE FROM invite_codes", "DELETE FROM rate_hits", "DELETE FROM mailbox_meta"].map((sql) =>
        db.prepare(sql),
      ),
    );
    await db
      .prepare("INSERT INTO invite_codes(code_hash,created_at,max_uses,expires_at) VALUES(?,unixepoch(),5,unixepoch()+300)")
      .bind(await sha256hex(invite))
      .run();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: string, options: RequestInit) =>
        Response.json({ success: (options.body as URLSearchParams).get("response") === testToken }),
      ),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reproduces that PATCH /api/me with default form values overwrites a customized space policy", async () => {
    const enrolled = await call("/api/spaces", "POST", undefined, { invite, turnstile: testToken });
    expect(enrolled.status).toBe(200);
    const { key } = await enrolled.json<{ key: string }>();

    const custom = await call("/api/me", "PATCH", key, {
      room_limit: 20,
      participant_limit: 30,
      retention_days: 7,
      confirm: "보관 기간 단축",
    });
    expect(custom.status).toBe(200);

    // Without client-side guard, submitting defaults (5 / 8 / 30) after /api/me failure overwrites the policy.
    const overwritten = await call("/api/me", "PATCH", key, {
      room_limit: 5,
      participant_limit: 8,
      retention_days: 30,
    });
    expect(overwritten.status).toBe(200);
    const after = await (await call("/api/me", "GET", key)).json<{
      room_limit: number;
      participant_limit: number;
      retention_days: number | null;
    }>();
    expect(after.room_limit).toBe(5);
    expect(after.participant_limit).toBe(8);
    expect(after.retention_days).toBe(30);
  });

  it("does not swallow clipboard failures or claim copy success in settings rotate/recovery actions", () => {
    const settingsStart = appSource.indexOf("function buildSettingsPane()");
    const settingsEnd = appSource.indexOf("function renderApp()");
    expect(settingsStart).toBeGreaterThan(0);
    const settingsBlock = appSource.slice(settingsStart, settingsEnd > settingsStart ? settingsEnd : undefined);

    expect(settingsBlock).not.toMatch(/navigator\.clipboard\.writeText\([^)]*\)\.catch\(\(\)\s*=>\s*\{\s*\}\)/);
    expect(appSource).toMatch(/typeof navigator\.clipboard\.writeText !== "function"|!navigator\.clipboard\b/);
    expect(settingsBlock).toContain("selectElementText(");
    expect(settingsBlock).toMatch(/자동 복사에 실패했습니다/);
  });

  it("blocks space policy saves when /api/me has not loaded, offers retry, and keeps auth/recovery controls intact", () => {
    const openStart = appSource.indexOf("async function openSpaceSettings(");
    const openEnd = appSource.indexOf("function buildChatSettingsButton(");
    const openBlock = appSource.slice(openStart, openEnd);

    expect(openBlock).toContain("if (isAuthRefusal(err))");
    expect(openBlock).toContain("handleDefinitiveAuthRefusal(err, false)");
    expect(openBlock).toContain("meLoadError");

    const policyStart = appSource.indexOf("function buildSpacePolicy(");
    const policyEnd = appSource.indexOf("function buildUsageGrid(");
    const policyBlock = appSource.slice(policyStart, policyEnd);

    expect(policyBlock).toContain("hasLoadedSpacePolicy(");
    expect(policyBlock).toMatch(/if\s*\(\s*!hasLoadedSpacePolicy\(/);
    expect(policyBlock).toContain("다시 시도");
  });

  it("reloads /api/me in place on retry without calling renderApp() or wiping onceResultSlot", () => {
    const reloadStart = appSource.indexOf("async function reloadSpaceSettings(");
    const reloadEnd = appSource.indexOf("function buildChatSettingsButton(");
    expect(reloadStart).toBeGreaterThan(0);
    const reloadBlock = appSource.slice(reloadStart, reloadEnd);

    expect(reloadBlock).not.toContain("renderApp(");
    expect(reloadBlock).toContain("onRefresh?.()");
    expect(reloadBlock).toContain("if (isAuthRefusal(err))");
  });
});
