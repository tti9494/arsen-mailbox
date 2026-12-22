// Run from the repository root with a path in a private temporary directory.
// The HTTP server is the real Worker and D1 under workerd. Only Siteverify is replaced.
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
const chatLayout = process.argv[3] === "chat-layout";
const accounts = process.argv[3] === "account" ? await (await import("./account-idp.mjs")).previewServices(fixture+".inbox",process.argv[4]==="--real-oauth") : null;
const operator = "amo_" + randomBytes(24).toString("base64url");
const { vars, assets, compatibility_date } = unstable_readConfig({ config: "src/wrangler.local.jsonc" });
const bundle = await build({
  entryPoints: ["src/index.ts"], bundle: true, format: "esm", write: false,
});
const fixtureKey = randomBytes(32);
const runtime = new Miniflare(convertV4MiniflareOptions({
  modules: true,
  script: bundle.outputFiles[0].text,
  compatibilityDate: compatibility_date,
  host: "127.0.0.1",
  port: accounts ? 18157 : 0,
  logRequests: false,
  unsafeRegisterWorker: false,
  serviceBindings: accounts ? { ACCOUNT_MAIL: accounts.mail, ACCOUNT_KDF: (await import("../auth/private-kdf.mjs")).derive } : {},
  bindings: { ...vars, ...accounts?.bindings, ...(chatLayout || process.argv.includes("room-space") || process.argv.includes("--images") ? { IMAGE_UPLOADS: "on" } : {}),
    ...(process.argv.includes("--synthetic-byok") ? { BYOK_ENABLED: "on" } : {}),
    BODY_KEYRING: JSON.stringify({ active: createHash("sha256").update(fixtureKey).digest("hex"), keys: [fixtureKey.toString("base64")] }),
    OWNER_KEY_SHA256: createHash("sha256").update(operator).digest("hex") },
  d1Databases: ["DB"],
  ...(accounts ? {resourcePersistencePath:fixture+".state"} : {}),
  assets: {
    directory: resolve("src", assets.directory),
    binding: assets.binding,
    run_worker_first: assets.run_worker_first,
    routerConfig: { has_user_worker: true },
    assetConfig: { html_handling: assets.html_handling },
  },
  outboundService: async (request) => {
    if (process.argv.includes("--synthetic-byok") && request.url === "https://api.openai.com/v1/chat/completions" && request.method === "POST")
      return Response.json({ choices: [{ message: { content: "브라우저 검사 합성 답변" } }] });
    if (request.url !== "https://challenges.cloudflare.com/turnstile/v0/siteverify" || request.method !== "POST")
      return accounts ? accounts.outbound(request) : new Response(null, { status: 502 });
    const form = new URLSearchParams(await request.text());
    return Response.json({
      success: form.get("secret") === vars.TURNSTILE_SECRET &&
        form.get("response") === "XXXX.DUMMY.TOKEN.XXXX",
    });
  },
}));

let published = false;
try {
  const db = await runtime.getD1Database("DB");
  const files = (await readdir("migrations")).filter((name) => name.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = await readFile(resolve("migrations", file), "utf8");
    await db.batch(unstable_splitSqlQuery(sql).map((statement) => db.prepare(statement)));
  }
  const invite = "ami_" + randomBytes(24).toString("base64url");
  await db.prepare(
    "INSERT INTO invite_codes(code_hash,created_at,max_uses,expires_at) VALUES(?,unixepoch(),2,unixepoch()+3600)",
  ).bind(createHash("sha256").update(invite).digest("hex")).run();
  const base = (await runtime.ready).origin;
  const data = { base, invite, operator };
  const demo = !!accounts && process.argv[4] === "--demo";
  if (chatLayout || demo) {
    const post = async (path, body, key) => {
      const response = await runtime.dispatchFetch(base + path, {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 200, path);
      return response.json();
    };
    if (demo) {
      const space = await post("/api/spaces", { invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX",nickname:"구름송이 시연 공간" });
      const room = await post("/api/rooms", {name:"독서 모임"},space.key);
      const id = randomBytes(12).toString("base64url");
      await db.batch([
        db.prepare("INSERT INTO accounts VALUES(?,?)").bind(id,"demo@example.test"),
        db.prepare("INSERT INTO account_methods(provider,subject,account_id) VALUES('google','11001',?)").bind(id),
        db.prepare("INSERT INTO account_spaces VALUES(?,?)").bind(space.space_id,id),
      ]);
      data.demo = { room:room.room_id,key:space.key };
    } else {
    const { key } = await post("/api/spaces", { invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX" });
    const { room_id: archive } = await post("/api/rooms", { name: "보관함 검증 방" }, key);
    const owner = await db.prepare("SELECT id FROM participants WHERE room_id=? AND is_owner=1").bind(archive).first("id");
    await db.prepare(
      "WITH RECURSIVE sequence(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sequence WHERE n<53)" +
      " INSERT INTO messages(room_id,participant_id,body,body_hash,created_at)" +
      " SELECT ?,?,'보관 글 '||n,'layout-archive-'||n,unixepoch() FROM sequence",
    ).bind(archive, owner).run();
    const { key: retentionKey } = await post("/api/spaces", { invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX" });
    const { room_id: retentionRoom } = await post("/api/rooms", { name: "보관 권한 검증 방" }, retentionKey);
    const retentionPath = `/api/rooms/${retentionRoom}`;
    const guest = await post(retentionPath + "/participants", { name: "보관 검증 손님", kind: "human" }, retentionKey);
    const retentionOwner = await db.prepare("SELECT id FROM participants WHERE room_id=? AND is_owner=1").bind(retentionRoom).first("id");
    const insert = db.prepare(
      "INSERT INTO messages(room_id,participant_id,body,body_hash,created_at) VALUES (?,?,?,?,unixepoch()-?*86400)",
    );
    await db.batch([
      insert.bind(retentionRoom, retentionOwner, "보관 기간 경계 글", "layout-retention-boundary", 15),
      insert.bind(retentionRoom, retentionOwner, "최근 보관 글", "layout-retention-recent", 0),
    ]);
    data.chatLayout = { key, archive, retention: {
      key: retentionKey, room: retentionRoom, guestKey: guest.key, guestLink: guest.human_link,
    } };
    }
  }
  await writeFile(fixture, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  published = true;
  console.log("Local Worker and isolated D1 ready");
  await Promise.race([once(process, "SIGINT"), once(process, "SIGTERM")]);
} finally {
  accounts?.close();
  await runtime.dispose();
  if (published) await unlink(fixture);
}
