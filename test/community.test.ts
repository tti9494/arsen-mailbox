import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { afterEach, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/app";
import { dayStart, readWriteEstimate } from "../src/budget";
import { refreshPublicStats } from "../src/community";
import { CLOSED_ROOM_OWNER } from "../src/retention";

const db = env.DB;
const origin = "https://mailbox.example.test";
const bindings = { ...env, COMMUNITY_TEST_ROOM_IDS: "fixture-qa" };
const endpoint = "/api/public-stats";
const get = (path = endpoint, options?: RequestInit, settings = bindings) =>
  worker.fetch(new Request(origin + path, options), settings);
const now = () => Math.floor(Date.now() / 1000);
const snapshot = () => db.prepare("SELECT snapshot FROM public_stats WHERE id=1").first<string>("snapshot");
afterEach(() => vi.useRealTimers());

async function seedRoom(room: string, owner = room) {
  const space = db.prepare("INSERT INTO spaces(id,key_hash,key_epoch,created_at,last_seen_at) VALUES(?,?,0,?,?)")
    .bind(owner, owner, now(), now());
  const roomRow = db.prepare("INSERT INTO rooms(id,owner_id,name,created_at) VALUES(?,?,?,?)")
    .bind(room, owner, "Synthetic display name " + room, now());
  await db.batch(owner === room ? [space, roomRow] : [roomRow]);
}
function seat(room: string, id: string, type: string, options: { last?: number; kind?: string; revoked?: number; owner?: number } = {}) {
  return db.prepare("INSERT INTO participants(id,room_id,name,kind,key_hash,ai_type,created_at,last_read_at,revoked,is_owner)" +
    " VALUES(?,?,?,?,?,?,?,?,?,?)").bind(id, room, id, options.kind ?? "assistant", id, type, now(),
       options.last ?? null, options.revoked ?? 0, options.owner ?? 0).run();
}

it("publishes the singleton daily with suppression, exclusions and budgeted cache fills", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-22T00:17:00Z"));
  expect(await (await get(endpoint, { method: "POST" })).json()).toMatchObject({ error: "not_found" });
  expect((await get(endpoint + "?k=sample")).status).toBe(404);
  expect((await get(endpoint, { headers: { "x-mailbox-key": "sample" } })).status).toBe(404);

  // Use a separate test origin for the empty pre-Cron response to avoid its normal 90s negative cache.
  const empty = await worker.fetch(new Request("https://empty.test" + endpoint), bindings);
  expect(empty.status).toBe(200);
  expect(await empty.json()).toMatchObject({
    version: "v2.20.0", updated_at: null, types: [], active_spaces: null, active_assistants_7d: null,
  });
  expect(await readWriteEstimate(db)).toBe(0);
  await seedRoom("main");
  await seedRoom("fixture-qa", "main");
  await seedRoom("fixture-closed", CLOSED_ROOM_OWNER);
  await seedRoom("fixture-suspended");
  await db.prepare("UPDATE spaces SET status='suspended' WHERE id='fixture-suspended'").run();
  await seedRoom("fixture-other-space");
  for (let i = 0; i < 3; i++) {
    await seat("main", "claude" + i, "claude", { last: now() - 7 * 86400 });
    await seat("fixture-qa", "qa" + i, "chatgpt", { last: now() });
    await seat("fixture-closed", "closed" + i, "muse", { last: now() });
    await seat("fixture-suspended", "suspended" + i, "cue", { last: now() });
  }
  await seat("main", "hark1", "hark", { last: now() });
  await seat("main", "hark2", "hark", { last: now() });
  await seat("main", "human", "gemini", { kind: "human", last: now() });
  await seat("main", "revoked", "gemini", { revoked: 1, last: now() });
  await seat("main", "owner", "gemini", { owner: 1, last: now() });
  await seat("main", "unknown", "<legacy-unknown>", { last: now() - 7 * 86400 - 1 });
  await refreshPublicStats({ ...bindings, COMMUNITY_TEST_ROOM_IDS: "" }, now());
  expect(await snapshot()).toBeNull();
  await refreshPublicStats(bindings, now());
  const estimate = await readWriteEstimate(db);
  expect(estimate).toBe(3500);
  const response = await get();
  expect(response.headers.get("cache-control")).toContain("public, max-age=300");
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(response.headers.get("strict-transport-security")).toBe("max-age=15552000");
  const data = await response.json();
  expect(data).toEqual({
    version: "v2.20.0", deployed_at: "2026-12-21",
    updated_at: new Date(now() * 1000).toISOString(),
    types: [{ type: "claude", count: 3 }], other: true,
    active_spaces: "<3", active_assistants_7d: "3+",
  });
  expect(await (await get(endpoint, { headers: { cookie: "ignored=true" } })).json()).toEqual(data);
  expect(await (await get(endpoint, undefined, { ...bindings, COMMUNITY_TEST_ROOM_IDS: "none" })).json())
    .toMatchObject({ updated_at: null, types: [] });
  expect(await (await get(endpoint, undefined, { ...bindings, COMMUNITY_TEST_ROOM_IDS: "" })).json())
    .toMatchObject({ updated_at: null, types: [] });
  await seat("main", "hark3", "hark", { last: now() });
  await refreshPublicStats(bindings, now() + 3600);
  expect(JSON.parse((await snapshot())!).types).toEqual([{ type: "claude", count: 3 }]);
  expect(await readWriteEstimate(db)).toBe(estimate);

  const before = await snapshot();
  const cold = await worker.fetch(new Request("https://cold.test" + endpoint), bindings);
  expect(await cold.json()).toEqual(data);
  expect(await snapshot()).toBe(before);
  expect(await readWriteEstimate(db)).toBe(estimate);
  vi.setSystemTime(new Date("2026-11-23T00:17:00Z"));
  await refreshPublicStats(bindings, now());
  expect(JSON.parse((await snapshot())!).types).toEqual([{ type: "claude", count: 3 }, { type: "hark", count: 3 }]);
});

it("observes the cleanup ceiling and publishes a suppressed empty population after the UTC day turns", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-24T00:17:00Z"));
  const prior = await snapshot();
  await db.prepare("INSERT INTO rate_hits VALUES('estimated_writes','all',?,53000)").bind(dayStart()).run();
  await refreshPublicStats(bindings, now());
  expect(await snapshot()).toBe(prior);
  expect(await (await get()).json()).toMatchObject({ updated_at: null });
  expect(await readWriteEstimate(db)).toBe(53_000);
  await db.batch([
    db.prepare("DELETE FROM participants"),
    db.prepare("DELETE FROM rooms"),
    db.prepare("DELETE FROM spaces"),
  ]);
  vi.setSystemTime(new Date("2026-11-25T00:17:00Z"));
  await db.prepare("INSERT INTO rate_hits VALUES('estimated_writes','all',?,47351)").bind(dayStart()).run();
  const context = createExecutionContext();
  await worker.scheduled(createScheduledController({ scheduledTime: Date.now(), cron: "17 * * * *" }), bindings, context);
  await waitOnExecutionContext(context);
  expect(JSON.parse((await snapshot())!)).toMatchObject({
    types: [], other: false, active_spaces: "<3", active_assistants_7d: "<3",
  });
});

it("treats whitespace around the no-exclusions marker consistently in Cron and the public API", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-26T00:17:00Z"));
  await seedRoom("none");
  for (let i = 0; i < 3; i++) await seat("none", "marker" + i, "vooy", { last: now() });
  const padded = { ...bindings, COMMUNITY_TEST_ROOM_IDS: " \tnone \n" };
  await refreshPublicStats(padded, now());
  const expected = { active_assistants_7d: 3, types: [{ type: "vooy", count: 3 }], other: false };
  expect(await (await get(endpoint, undefined, padded)).json()).toMatchObject(expected);
  expect(await (await get(endpoint, undefined, { ...bindings, COMMUNITY_TEST_ROOM_IDS: "none" })).json())
    .toMatchObject(expected);
});

it("opens only the public dashboard's connection policy to the GitHub API", async () => {
  for (const path of ["/community", "/community/", "/community.html"]) {
    const response = await get(path);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("공개 현황판");
    expect(response.headers.get("content-security-policy")).toMatch(/connect-src [^;]* https:\/\/api\.github\.com;/);
    expect(response.headers.get("x-robots-tag")).toBe(path === "/community" ? indexable : blocked);
    expect(response.headers.get("strict-transport-security")).toBe("max-age=15552000");
  }
  for (const path of ["/community/guide", "/community/guide/", "/community-guide.html"]) {
    const response = await get(path);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("우편함 이용·연결·개발 안내");
    expect(html).toContain("비서들, 확인 부탁해요");
    expect(html).toContain("<code>비서들</code>·<code>출첵</code>이 참가자 이름이나 별칭과 겹치면 해당 비서를 부르고");
    expect(html).toContain("<code>전체</code>·<code>다들</code>·<code>모두</code>·<code>전원</code>은 이름이나 별칭이 겹쳐도 모두를 부릅니다");
    expect(response.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
    expect(html).not.toContain("전체 호명 예약어가 아니므로");
    expect(html).not.toContain("이미지는 직접 못 올리고 사용자가 답 옮기기로 올립니다");
    expect(response.headers.get("content-security-policy")).not.toContain("api.github.com");
    expect(response.headers.get("strict-transport-security")).toBe("max-age=15552000");
  }
  for (const path of ["/", "/app", "/r/fixture/", "/help.html", "/feedback", "/community-data.json"]) {
    const response = await get(path);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-security-policy")).not.toContain("api.github.com");
  }
  expect((await get("/community?k=fixture")).status).toBe(404);
  expect((await get("/community/guide?k=fixture")).status).toBe(404);
  expect((await get("/community/more")).status).toBe(404);
});

const indexable = "nofollow, noarchive", blocked = "noindex, nofollow, noarchive";
const robots = async (url: string, options?: RequestInit, settings: Env = bindings) => {
  const response = await worker.fetch(new Request(url.startsWith("/") ? origin + url : url, options), settings);
  return [response.status, response.headers.get("x-robots-tag")];
};

it("lets search engines index only the exact HTTPS dashboard address on the official origin", async () => {
  for (const method of ["GET", "HEAD"]) {
    expect(await robots("/community", { method })).toEqual([200, indexable]);
    for (const path of ["/community/", "/community.html", "/community?ref=share", "/community?utm_source=search&page=2"])
      expect(await robots(path, { method })).toEqual([200, blocked]);
    expect(await robots("https://other.example.test/community", { method })).toEqual([200, blocked]);
    expect(await robots("/community", { method }, { ...bindings, PUBLIC_BASE_URL: undefined })).toEqual([200, blocked]);
    expect(await robots("/community", { method }, { ...bindings, PUBLIC_BASE_URL: "" })).toEqual([200, blocked]);
    expect(await robots("/community", { method }, { ...bindings, PUBLIC_BASE_URL: origin + "/" })).toEqual([200, indexable]);
    // Plain HTTP on the official host still redirects, and the HTTPS location never carries the query.
    for (const path of ["/community", "/community?", "/community?ref=share", "/community?k=fixture"]) {
      const redirect = await worker.fetch(new Request("http://mailbox.example.test" + path, { method }), bindings);
      expect([redirect.status, redirect.headers.get("location"), redirect.headers.get("x-robots-tag")])
        .toEqual([308, "https://mailbox.example.test/community", blocked]);
    }
    // Requests carrying a credential are refused before the asset is read.
    expect(await robots("/community?k=fixture", { method })).toEqual([404, blocked]);
    expect(await robots("/community", { method, headers: { authorization: "Bearer fixture" } })).toEqual([404, blocked]);
    expect(await robots("/community", { method, headers: { "x-mailbox-key": "fixture" } })).toEqual([404, blocked]);
    for (const path of ["/community/guide", "/community/guide/", "/community-guide.html"])
      expect(await robots(path, { method })).toEqual([200, blocked]);
    // Neighbours and crawler files do not inherit the dashboard's rule.
    for (const path of ["/community/more", "/COMMUNITY", "//community", "/community.htm", "/robots.txt", "/sitemap.xml"])
      expect(await robots(path, { method })).toEqual([404, blocked]);
    for (const path of ["/", "/app", "/app/fixture/", "/r/fixture/", "/help.html", "/feedback",
      "/community-data.json", "/whats-new.json", "/js/community.js", "/assets/community-share.png"])
      expect(await robots(path, { method })).toEqual([200, blocked]);
    // These addresses do not exist in this build.
    for (const path of ["/feedback/manage", "/admin.html"])
      expect(await robots(path, { method })).toEqual([404, blocked]);
    expect(await robots("/admin", { method })).toEqual([401, blocked]);
    const missing = { fetch: async () => new Response(null, { status: 404 }) } as unknown as Fetcher;
    expect(await robots("/community", { method }, { ...bindings, ASSETS: missing })).toEqual([404, blocked]);
  }
  expect(await robots("/community", { method: "POST" })).toEqual([404, blocked]);
  expect(await robots(endpoint)).toEqual([200, blocked]);
  expect(await robots("/healthz")).toEqual([200, blocked]);
  expect(await robots("/api/feedback/admin")).toEqual([401, blocked]);
  expect(await robots("/admin/rooms")).toEqual([401, blocked]);
  expect(await robots("/r/fixture/read")).toEqual([401, blocked]);

  // The header is the only switch: the dashboard document carries no robots meta, the app and help documents do.
  const dashboard = await (await get("/community")).text();
  expect(dashboard).not.toMatch(/<meta[^>]+name=["']?robots/i);
  expect(dashboard).toContain('<link rel="canonical" href="https://mailbox.arsen-ai.com/community">');
  for (const path of ["/", "/help.html"])
    expect(await (await get(path)).text()).toContain('<meta name="robots" content="noindex, nofollow">');
});

it("keeps noindex for a bare query delimiter and for a plain HTTP base address", async () => {
  for (const method of ["GET", "HEAD"]) {
    // "/community?" has an empty URL.search too, so the request URL is compared as received.
    expect.soft(await robots("/community?", { method }), `${method} /community?`).toEqual([200, blocked]);
    expect.soft(await robots("/community?", { method }, { ...bindings, PUBLIC_BASE_URL: origin + "/" }),
      `${method} /community? with a trailing slash in the base address`).toEqual([200, blocked]);
    // A base address configured as plain HTTP never makes its own origin indexable.
    for (const base of ["http://mailbox.example.test", "http://127.0.0.1:8830"]) {
      for (const path of ["/community", "/community?"])
        expect.soft(await robots(base + path, { method }, { ...bindings, PUBLIC_BASE_URL: base }),
          `${method} ${base}${path} with the same HTTP base address`).toEqual([200, blocked]);
    }
    expect.soft(await robots("/community", { method }, { ...bindings, PUBLIC_BASE_URL: "http://mailbox.example.test" }),
      `${method} HTTPS request with an HTTP base address`).toEqual([200, blocked]);
  }
});
