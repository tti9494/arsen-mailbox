// 539 local preview: the real Worker and an isolated D1 under workerd, seeded with one private test room.
// Every outbound request is refused (502), so nothing leaves this machine. Run from the repository root:
//   node test/local-539-server.mjs <private fixture path>
// The fixture (mode 0600) holds the loopback origin and the synthetic keys; it is removed on exit.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile, readdir, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { unstable_readConfig, unstable_splitSqlQuery } from "wrangler";

const fixture = process.argv[2];
assert.ok(fixture, "provide a private fixture file path");
const port = Number(process.env.PORT_539 || 0);
const { vars, assets, compatibility_date } = unstable_readConfig({ config: "src/wrangler.local.jsonc" });
const bundle = await build({ entryPoints: ["src/index.ts"], bundle: true, format: "esm", write: false });
const fixtureKey = randomBytes(32);
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: true, script: bundle.outputFiles[0].text, compatibilityDate: compatibility_date,
  host: "127.0.0.1", port, logRequests: false, unsafeRegisterWorker: false,
  bindings: { ...vars, IMAGE_UPLOADS: "on",
    BODY_KEYRING: JSON.stringify({ active: createHash("sha256").update(fixtureKey).digest("hex"), keys: [fixtureKey.toString("base64")] }),
    OWNER_KEY_SHA256: createHash("sha256").update("amo_" + randomBytes(24).toString("base64url")).digest("hex") },
  d1Databases: ["DB"],
  assets: { directory: resolve("src", assets.directory), binding: assets.binding, run_worker_first: assets.run_worker_first,
    routerConfig: { has_user_worker: true }, assetConfig: { html_handling: assets.html_handling } },
  outboundService: async (request) => {
    if (request.url === "https://challenges.cloudflare.com/turnstile/v0/siteverify" && request.method === "POST") {
      const form = new URLSearchParams(await request.text());
      return Response.json({ success: form.get("secret") === vars.TURNSTILE_SECRET && form.get("response") === "XXXX.DUMMY.TOKEN.XXXX" });
    }
    return new Response(null, { status: 502 });
  },
}));

let published = false;
try {
  const db = await runtime.getD1Database("DB");
  for (const file of (await readdir("migrations")).filter(n => n.endsWith(".sql")).sort()) {
    const sql = await readFile(resolve("migrations", file), "utf8");
    await db.batch(unstable_splitSqlQuery(sql).map(s => db.prepare(s)));
  }
  const invite = "ami_" + randomBytes(24).toString("base64url");
  await db.prepare("INSERT INTO invite_codes(code_hash,created_at,max_uses,expires_at) VALUES(?,unixepoch(),2,unixepoch()+3600)")
    .bind(createHash("sha256").update(invite).digest("hex")).run();
  const base = (await runtime.ready).origin;
  const call = async (path, body, key, method = "POST") => {
    const r = await runtime.dispatchFetch(base + path, { method, headers: { "content-type": "application/json",
      ...(key?.startsWith("ams_") ? { authorization: "Bearer " + key } : key ? { "x-mailbox-key": key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    assert.equal(r.status, 200, path + " " + r.status + " " + (await r.clone().text()).slice(0, 120));
    return r.json();
  };
  const { key } = await call("/api/spaces", { invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX" });
  await call("/api/me", { room_limit: 30, participant_limit: 50 }, key, "PATCH");
  const { room_id: room } = await call("/api/rooms", { name: "539 비공개 시험방" }, key);
  const path = "/api/rooms/" + room;
  await call(path + "/conversation", { mode: "mentioned", leader_participant_id: null, chain: false, revision: 0 }, key, "PATCH");
  const add = (name, ai_type) => call(path + "/participants", { name, kind: "assistant", ai_type }, key);
  const seats = { ga: await add("요약 비서", "claude"), na: await add("자료 비서", "gemini"), da: await add("일정 비서", "chatgpt"),
    ra: await add("검토 비서", "pickle") };
  const guest = await call(path + "/participants", { name: "검증 담당", kind: "human" }, key);
  const ask = text => call(path + "/messages", { text }, key);
  // Completed: the public-link summary. The assistant marks the start, then answers (written by this script, no fetch).
  const q1 = await ask("@요약 비서 이 공개 링크를 세 줄로 요약해 주세요: https://example.com/");
  await call(path + "/questions/" + q1.id + "/start", {}, seats.ga.key);
  await call(path + "/messages", { text: "합성 요약입니다. 1) 예시 도메인 안내 2) 문서용 예약 주소 3) 별도 허가 없이 인용 가능.", reply_to: q1.id }, seats.ga.key);
  // Running: marked started, not answered yet.
  const q2 = await ask("@자료 비서 지난주 자료 목록을 정리해 주세요");
  await call(path + "/questions/" + q2.id + "/start", {}, seats.na.key);
  // Accepted: asked only.
  const q3 = await ask("@일정 비서 다음 회의 시간을 제안해 주세요");
  // Failed: the server's own BYOK attempt for this target failed (inserted as the dispatcher would record it).
  const q4 = await ask("@검토 비서 초안 문장을 다듬어 주세요");
  await db.prepare("INSERT INTO participant_ai_attempts(message_id,participant_id,state) VALUES(?,?,'failed')").bind(q4.id, seats.ra.participant_id).run();
  // 539 (나): a read recorded as done, and one synthetic card waiting for the owner. No executor has any effect.
  await call(path + "/actions", { kind: "read", summary: "공개 링크 읽기(요약용)", question_id: q1.id }, seats.ga.key);
  const card = (await call(path + "/actions", { kind: "synthetic", summary: "합성 저장: 지난주 자료 목록을 공유 메모에 저장", question_id: q2.id }, seats.na.key)).action;
  const data = { base, key, room, guest: guest.key, guestId: guest.participant_id, card: card.id, seats: Object.fromEntries(Object.entries(seats).map(([k, v]) => [k, { id: v.participant_id, key: v.key }])),
    questions: { done: q1.id, running: q2.id, accepted: q3.id, failed: q4.id } };
  await writeFile(fixture, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  published = true;
  console.log("539 local Worker ready on", base);
  await Promise.race([once(process, "SIGINT"), once(process, "SIGTERM")]);
} finally {
  await runtime.dispose();
  if (published) await unlink(fixture);
}
