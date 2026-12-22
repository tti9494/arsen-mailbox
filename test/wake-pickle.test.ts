import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker, { newKey, sha256hex, type Env } from "../src/app";
import {
  canRelayWakeHop,
  hmacSha256Hex,
  MAX_WAKE_HOPS,
  onOwnerPostCreated,
  sanitizeWakeReason,
  timingSafeEqualHex,
} from "../src/wake";

const TEST_SECRET = "test-wake-bridge-secret-0123456789abcdef0123456789abcdef";
const db = env.DB;

function baseEnv(overrides: Partial<Env> = {}): Env {
  return {
    ...env,
    PUBLIC_BASE_URL: undefined,
    KEY_EPOCH: "0",
    SOURCE_HASH_KEY: "wake-pickle-test-source-key",
    WAKE_ENABLED: "1",
    WAKE_BRIDGE_SECRET: TEST_SECRET,
    WAKE_ALLOWED_ROOM_IDS: "",
    ...overrides,
  };
}

function randomNonceHex(bytes = 16): string {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function signedRequest(
  pathWithQuery: string,
  method: "GET" | "POST",
  secret: string,
  rawBody = "",
  opts: { ts?: number; nonce?: string; signatureOverride?: string; bindings?: Env } = {},
): Promise<Response> {
  const url = new URL("http://127.0.0.1" + pathWithQuery);
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
  const nonce = opts.nonce ?? randomNonceHex(16);
  const bodyHash = await sha256hex(rawBody);
  const canonical = `${method}\n${url.pathname}\n${ts}\n${nonce}\n${bodyHash}`;
  const sig = opts.signatureOverride ?? (await hmacSha256Hex(secret, canonical));
  const headers: Record<string, string> = {
    "x-wake-timestamp": ts,
    "x-wake-nonce": nonce,
    "x-wake-signature": sig,
  };
  if (method === "POST") headers["content-type"] = "application/json";
  return worker.fetch(
    new Request(url.toString(), {
      method,
      headers,
      body: method === "POST" ? rawBody : undefined,
    }),
    opts.bindings ?? baseEnv(),
  );
}

async function verifyResponseSignature(res: Response, pathname: string, secret: string): Promise<string> {
  const ts = res.headers.get("x-wake-timestamp");
  const sig = res.headers.get("x-wake-signature");
  expect(ts).toMatch(/^\d{1,12}$/);
  expect(sig).toMatch(/^[0-9a-f]{64}$/);
  const nowSec = Math.floor(Date.now() / 1000);
  expect(Math.abs(nowSec - Number(ts))).toBeLessThanOrEqual(60);
  const rawBody = await res.text();
  const bodyHash = await sha256hex(rawBody);
  const canonical = `RESPONSE\n${pathname}\n${ts}\n${bodyHash}`;
  const expected = await hmacSha256Hex(secret, canonical);
  expect(timingSafeEqualHex(expected, sig!)).toBe(true);
  return rawBody;
}

function apiCall(path: string, method = "GET", key?: string, body?: object, bindings: Env = baseEnv()) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key?.startsWith("amk_")) headers["x-mailbox-key"] = key;
  else if (key) headers.authorization = "Bearer " + key;
  return worker.fetch(
    new Request("http://127.0.0.1" + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    }),
    bindings,
  );
}

async function createOwnerAndRoom(roomName = "피클 호출 테스트 방") {
  const spaceId = newKey("fixture_");
  const ownerKey = newKey("ams_");
  await db
    .prepare(
      "INSERT INTO spaces(id,key_hash,key_epoch,participant_limit,created_at,last_seen_at) VALUES(?,?,0,8,unixepoch(),unixepoch())",
    )
    .bind(spaceId, await sha256hex(ownerKey))
    .run();
  const res = await apiCall("/api/rooms", "POST", ownerKey, { name: roomName });
  expect(res.status).toBe(200);
  const data = await res.json<{ room_id: string }>();
  return { spaceId, ownerKey, roomId: data.room_id };
}

function wrapDbWriteCounter(targetDb: D1Database) {
  let writeStatements = 0;
  const isWriteSql = (sql: string) => /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/i.test(sql);
  const wrapped = new Proxy(targetDb, {
    get(target, prop, receiver) {
      if (prop === "prepare") {
        return (query: string) => {
          const stmt = target.prepare(query);
          if (isWriteSql(query)) {
            return new Proxy(stmt, {
              get(sTarget, sProp, sReceiver) {
                if (sProp === "run" || sProp === "all" || sProp === "first" || sProp === "raw") {
                  return (...args: unknown[]) => {
                    writeStatements += 1;
                    return (sTarget[sProp] as (...a: unknown[]) => unknown)(...args);
                  };
                }
                if (sProp === "bind") {
                  return (...args: unknown[]) => {
                    const bound = sTarget.bind(...args);
                    return new Proxy(bound, {
                      get(bTarget, bProp, bReceiver) {
                        if (bProp === "run" || bProp === "all" || bProp === "first" || bProp === "raw") {
                          return (...bArgs: unknown[]) => {
                            writeStatements += 1;
                            return (bTarget[bProp] as (...a: unknown[]) => unknown)(...bArgs);
                          };
                        }
                        return Reflect.get(bTarget, bProp, bReceiver);
                      },
                    });
                  };
                }
                return Reflect.get(sTarget, sProp, sReceiver);
              },
            });
          }
          return stmt;
        };
      }
      if (prop === "exec") {
        return (query: string) => {
          if (isWriteSql(query)) writeStatements += 1;
          return target.exec(query);
        };
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return {
    db: wrapped,
    getWrites: () => writeStatements,
    reset: () => {
      writeStatements = 0;
    },
  };
}

beforeEach(async () => {
  await db.prepare("DELETE FROM wake_jobs").run();
});

describe("Stage 2 (pickle) one-line wake server", () => {
  it("enqueues pending job on owner @피클 mention, signs pull response, and leaks 0 chars of post body/author/room title", async () => {
    const secretRoomTitle = "SECRET_ROOM_TITLE_9911";
    const secretPostText = "SECRET_BODY_TOKEN_778899";
    const { ownerKey, roomId } = await createOwnerAndRoom(secretRoomTitle);
    const bindings = baseEnv({ WAKE_ALLOWED_ROOM_IDS: roomId });

    const postRes = await apiCall(
      `/api/rooms/${roomId}/messages`,
      "POST",
      ownerKey,
      { text: `@피클 확인해줘 ${secretPostText}` },
      bindings,
    );
    expect(postRes.status).toBe(200);
    const postData = await postRes.json<{ ok: boolean; id: number }>();

    const counter = wrapDbWriteCounter(db);
    const pullRes = await signedRequest("/api/wake/pull?app=pickle", "GET", TEST_SECRET, "", {
      bindings: { ...bindings, DB: counter.db },
    });
    expect(pullRes.status).toBe(200);
    // D1 write = 0 on pull!
    expect(counter.getWrites()).toBe(0);

    const rawBody = await verifyResponseSignature(pullRes, "/api/wake/pull", TEST_SECRET);
    // Zero leakage of post body, author name, or room title.
    expect(rawBody).not.toContain(secretPostText);
    expect(rawBody).not.toContain(secretRoomTitle);
    expect(rawBody).not.toContain("확인해줘");
    expect(rawBody).not.toContain("방장");

    const parsed = JSON.parse(rawBody);
    expect(parsed.ok).toBe(true);
    expect(parsed.poll_interval_sec).toBe(10);
    expect(parsed.job).toMatchObject({
      app_id: "pickle",
      package_id: "com.pickle.client",
      room_id: roomId,
      post_id: postData.id,
      event: "agent.wake",
      adapter: "poke_bridge",
      target_package: "com.pickle.client",
      agent_slot_id: "slot_pickle",
      task_id: `post_${postData.id}`,
      hop_count: 1,
      max_hops: 2,
    });
    expect(parsed.job.job_id).toMatch(/^wake_[0-9a-f]{24}$/);
    expect(parsed.job.expires_at - parsed.job.created_at).toBe(300_000);
    expect(parsed.job).not.toHaveProperty("poke_text");
    expect(parsed.job).not.toHaveProperty("room_url");
    expect(rawBody).not.toContain("poke_text");
    expect(rawBody).not.toContain("room_url");
    expect(rawBody).not.toContain("우편함 확인해");
    expect(Object.keys(parsed.job).sort()).toEqual([
      "adapter",
      "agent_slot_id",
      "app_id",
      "created_at",
      "event",
      "expires_at",
      "hop_count",
      "job_id",
      "max_hops",
      "package_id",
      "post_id",
      "room_id",
      "target_package",
      "task_id",
    ]);
  });

  it("ignores non-owner (assistant and guest human) @피클 posts to prevent loops", async () => {
    const { ownerKey, roomId } = await createOwnerAndRoom();
    const bindings = baseEnv({ WAKE_ALLOWED_ROOM_IDS: roomId });

    const guestRes = await apiCall(
      `/api/rooms/${roomId}/participants`,
      "POST",
      ownerKey,
      { kind: "human", name: "손님1" },
      bindings,
    );
    expect(guestRes.status).toBe(200);
    const guest = await guestRes.json<{ key: string }>();

    const botRes = await apiCall(
      `/api/rooms/${roomId}/participants`,
      "POST",
      ownerKey,
      { kind: "assistant", name: "피클", ai_type: "other" },
      bindings,
    );
    expect(botRes.status).toBe(200);
    const bot = await botRes.json<{ key: string }>();

    // Guest posts @피클 -> 0 wake jobs.
    const guestPost = await apiCall(
      `/api/rooms/${roomId}/messages`,
      "POST",
      guest.key,
      { text: "@피클 손님이 호출" },
      bindings,
    );
    expect(guestPost.status).toBe(200);
    const guestPostData = await guestPost.json<{ id: number }>();

    // Assistant replies with @pickle -> 0 wake jobs.
    const botPost = await apiCall(
      `/api/rooms/${roomId}/messages`,
      "POST",
      bot.key,
      { text: "@pickle 비서가 호출", reply_to: guestPostData.id },
      bindings,
    );
    expect(botPost.status).toBe(200);

    const count = await db.prepare("SELECT COUNT(*) AS c FROM wake_jobs").first<number>("c");
    expect(count).toBe(0);
  });

  it("ignores @피클 posts in disallowed rooms and rejects non-boundary mentions like emails", async () => {
    const { ownerKey, roomId: allowedRoom } = await createOwnerAndRoom("허용방");
    const { ownerKey: otherOwner, roomId: disallowedRoom } = await createOwnerAndRoom("미허용방");
    const bindings = baseEnv({ WAKE_ALLOWED_ROOM_IDS: allowedRoom });

    expect(
      (await apiCall(`/api/rooms/${disallowedRoom}/messages`, "POST", otherOwner, { text: "@피클 호출" }, bindings))
        .status,
    ).toBe(200);
    expect(
      (
        await apiCall(
          `/api/rooms/${allowedRoom}/messages`,
          "POST",
          ownerKey,
          { text: "contact user@pickle.com or @pickles" },
          bindings,
        )
      ).status,
    ).toBe(200);

    const count = await db.prepare("SELECT COUNT(*) AS c FROM wake_jobs").first<number>("c");
    expect(count).toBe(0);
  });

  it("fails closed when WAKE_ENABLED!=1, secret missing, or WAKE_ALLOWED_ROOM_IDS empty", async () => {
    const { ownerKey, roomId } = await createOwnerAndRoom();

    const disabledCases: Env[] = [
      baseEnv({ WAKE_ENABLED: "0", WAKE_ALLOWED_ROOM_IDS: roomId }),
      baseEnv({ WAKE_ENABLED: "1", WAKE_BRIDGE_SECRET: "", WAKE_ALLOWED_ROOM_IDS: roomId }),
      baseEnv({ WAKE_ENABLED: "1", WAKE_ALLOWED_ROOM_IDS: "" }),
    ];

    for (const cfg of disabledCases) {
      const pullRes = await signedRequest("/api/wake/pull?app=pickle", "GET", TEST_SECRET, "", { bindings: cfg });
      expect(pullRes.status).toBe(503);
      const ackRes = await signedRequest(
        "/api/wake/ack",
        "POST",
        TEST_SECRET,
        JSON.stringify({ job_id: "wake_0123456789abcdef01234567" }),
        { bindings: cfg },
      );
      expect(ackRes.status).toBe(503);
    }

    // Owner posts while disabled -> 0 wake jobs.
    expect(
      (
        await apiCall(
          `/api/rooms/${roomId}/messages`,
          "POST",
          ownerKey,
          { text: "@피클 비활성 상태 테스트" },
          disabledCases[0],
        )
      ).status,
    ).toBe(200);
    const count = await db.prepare("SELECT COUNT(*) AS c FROM wake_jobs").first<number>("c");
    expect(count).toBe(0);
  });

  it("excludes webhook-backed pickle assistant from screen-control wake (Rule 7)", async () => {
    const { ownerKey, roomId } = await createOwnerAndRoom();
    const bindings = baseEnv({ WAKE_ALLOWED_ROOM_IDS: roomId });

    // Add a pickle assistant configured with webhook URL in role_note (and/or webhook delivery).
    const addRes = await apiCall(
      `/api/rooms/${roomId}/participants`,
      "POST",
      ownerKey,
      {
        kind: "assistant",
        name: "피클",
        ai_type: "other",
        role_note: "webhook_url: https://hooks.example.test/pickle",
      },
      bindings,
    );
    expect(addRes.status).toBe(200);

    const postRes = await apiCall(
      `/api/rooms/${roomId}/messages`,
      "POST",
      ownerKey,
      { text: "@피클 웹훅 비서 제외 확인" },
      bindings,
    );
    expect(postRes.status).toBe(200);

    const count = await db.prepare("SELECT COUNT(*) AS c FROM wake_jobs").first<number>("c");
    expect(count).toBe(0);
  });

  it("enforces 60-second dedupe: first call pending, second call records suppressed_dedupe receipt", async () => {
    const { ownerKey, roomId } = await createOwnerAndRoom();
    const bindings = baseEnv({ WAKE_ALLOWED_ROOM_IDS: roomId });

    expect(
      (await apiCall(`/api/rooms/${roomId}/messages`, "POST", ownerKey, { text: "@피클 첫 번째 호출" }, bindings))
        .status,
    ).toBe(200);
    expect(
      (await apiCall(`/api/rooms/${roomId}/messages`, "POST", ownerKey, { text: "@pickle 두 번째 호출" }, bindings))
        .status,
    ).toBe(200);

    const rows = (
      await db.prepare("SELECT status, reason FROM wake_jobs ORDER BY created_at ASC, rowid ASC").all<{
        status: string;
        reason: string | null;
      }>()
    ).results;
    expect(rows).toHaveLength(2);
    expect(rows[0].status).toBe("pending");
    expect(rows[1].status).toBe("suppressed_dedupe");
    expect(rows[1].reason).toBe("1분 내 중복 호출 억제");
  });

  it("rejects invalid/expired/tampered HMAC signatures with 401 and 0 D1 writes", async () => {
    const { roomId } = await createOwnerAndRoom();
    const counter = wrapDbWriteCounter(db);
    const bindings = baseEnv({ WAKE_ALLOWED_ROOM_IDS: roomId, DB: counter.db });

    // Wrong signature
    const badSig = await signedRequest("/api/wake/pull?app=pickle", "GET", TEST_SECRET, "", {
      signatureOverride: "0".repeat(64),
      bindings,
    });
    expect(badSig.status).toBe(401);

    // Expired timestamp (>60s old)
    const expired = await signedRequest("/api/wake/pull?app=pickle", "GET", TEST_SECRET, "", {
      ts: Math.floor(Date.now() / 1000) - 120,
      bindings,
    });
    expect(expired.status).toBe(401);

    // Wrong secret
    const wrongSecret = await signedRequest("/api/wake/pull?app=pickle", "GET", "wrong-secret", "", { bindings });
    expect(wrongSecret.status).toBe(401);

    // Tampered POST body after signing
    const url = new URL("http://127.0.0.1/api/wake/ack");
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = randomNonceHex(16);
    const origBody = JSON.stringify({ job_id: "wake_0123456789abcdef01234567" });
    const sig = await hmacSha256Hex(TEST_SECRET, `POST\n/api/wake/ack\n${ts}\n${nonce}\n${await sha256hex(origBody)}`);
    const tampered = await worker.fetch(
      new Request(url.toString(), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-wake-timestamp": ts,
          "x-wake-nonce": nonce,
          "x-wake-signature": sig,
        },
        body: origBody + " ",
      }),
      bindings,
    );
    expect(tampered.status).toBe(401);
    expect(counter.getWrites()).toBe(0);
  });

  it("performs 0 D1 writes on empty GET /api/wake/pull and rejects unknown app query", async () => {
    const { roomId } = await createOwnerAndRoom();
    const counter = wrapDbWriteCounter(db);
    const bindings = baseEnv({ WAKE_ALLOWED_ROOM_IDS: roomId, DB: counter.db });

    const pullRes = await signedRequest("/api/wake/pull?app=pickle", "GET", TEST_SECRET, "", { bindings });
    expect(pullRes.status).toBe(200);
    expect(counter.getWrites()).toBe(0);
    const rawBody = await verifyResponseSignature(pullRes, "/api/wake/pull", TEST_SECRET);
    const parsed = JSON.parse(rawBody);
    expect(parsed.ok).toBe(true);
    expect(parsed.job).toBeNull();

    const badApp = await signedRequest("/api/wake/pull?app=otherapp", "GET", TEST_SECRET, "", { bindings });
    expect(badApp.status).toBe(400);
    expect(counter.getWrites()).toBe(0);
  });

  it("handles POST /api/wake/ack for sent (idempotent), skipped_locked (single room notice, no loop), all failure statuses, and rejects non-allowlisted package_id", async () => {
    const { ownerKey, roomId } = await createOwnerAndRoom();
    const bindings = baseEnv({ WAKE_ALLOWED_ROOM_IDS: roomId });

    // 1) Enqueue + ACK sent + idempotent re-ACK
    await apiCall(`/api/rooms/${roomId}/messages`, "POST", ownerKey, { text: "@피클 정상 전달" }, bindings);
    const pull1 = await signedRequest("/api/wake/pull?app=pickle", "GET", TEST_SECRET, "", { bindings });
    const job1 = JSON.parse(await verifyResponseSignature(pull1, "/api/wake/pull", TEST_SECRET)).job;

    // Non-allowlisted package_id rejected with 400
    const badPkg = await signedRequest(
      "/api/wake/ack",
      "POST",
      TEST_SECRET,
      JSON.stringify({
        job_id: job1.job_id,
        app_id: "pickle",
        package_id: "com.evil.other",
        status: "sent",
        reason: "전달 완료",
        executed_at: Date.now(),
        returned_screen: "home",
      }),
      { bindings },
    );
    expect(badPkg.status).toBe(400);

    // Valid ACK sent
    const ackPayload1 = JSON.stringify({
      job_id: job1.job_id,
      app_id: "pickle",
      package_id: "com.pickle.client",
      status: "sent",
      reason: "전달 완료",
      executed_at: Date.now(),
      returned_screen: "home",
    });
    const ack1 = await signedRequest("/api/wake/ack", "POST", TEST_SECRET, ackPayload1, { bindings });
    expect(ack1.status).toBe(200);
    const ack1Body = JSON.parse(await verifyResponseSignature(ack1, "/api/wake/ack", TEST_SECRET));
    expect(ack1Body).toEqual({ ok: true, job_id: job1.job_id, status: "sent", room_notice_recorded: false });

    // Idempotent duplicate ACK returns 200 with existing status
    const ack1Dup = await signedRequest("/api/wake/ack", "POST", TEST_SECRET, ackPayload1, { bindings });
    expect(ack1Dup.status).toBe(200);
    const ack1DupBody = JSON.parse(await verifyResponseSignature(ack1Dup, "/api/wake/ack", TEST_SECRET));
    expect(ack1DupBody).toEqual({ ok: true, job_id: job1.job_id, status: "sent", room_notice_recorded: false });

    // 2) skipped_locked -> records "폰 잠김으로 미전달" exactly ONCE and triggers 0 new wake jobs
    await db.prepare("DELETE FROM wake_jobs").run();
    await apiCall(`/api/rooms/${roomId}/messages`, "POST", ownerKey, { text: "@피클 잠김 테스트" }, bindings);
    const pull2 = await signedRequest("/api/wake/pull?app=pickle", "GET", TEST_SECRET, "", { bindings });
    const job2 = JSON.parse(await verifyResponseSignature(pull2, "/api/wake/pull", TEST_SECRET)).job;

    const lockedPayload = JSON.stringify({
      job_id: job2.job_id,
      app_id: "pickle",
      package_id: "com.pickle.client",
      status: "skipped_locked",
      reason: "폰 잠김으로 미전달",
      executed_at: Date.now(),
      returned_screen: "unchanged",
    });
    const ackLocked = await signedRequest("/api/wake/ack", "POST", TEST_SECRET, lockedPayload, { bindings });
    expect(ackLocked.status).toBe(200);
    const ackLockedBody = JSON.parse(await verifyResponseSignature(ackLocked, "/api/wake/ack", TEST_SECRET));
    expect(ackLockedBody).toEqual({
      ok: true,
      job_id: job2.job_id,
      status: "skipped_locked",
      room_notice_recorded: true,
    });

    // Re-send skipped_locked ACK -> idempotent, room_notice_recorded: false (no duplicate message!)
    const ackLockedDup = await signedRequest("/api/wake/ack", "POST", TEST_SECRET, lockedPayload, { bindings });
    expect(ackLockedDup.status).toBe(200);
    const ackLockedDupBody = JSON.parse(await verifyResponseSignature(ackLockedDup, "/api/wake/ack", TEST_SECRET));
    expect(ackLockedDupBody.room_notice_recorded).toBe(false);

    // Verify room messages contain "폰 잠김으로 미전달" exactly once, and no loop wake job was created
    const msgsRes = await apiCall(`/api/rooms/${roomId}/messages`, "GET", ownerKey, undefined, bindings);
    expect(msgsRes.status).toBe(200);
    const msgsData = await msgsRes.json<{ messages: { text: string }[] }>();
    const lockedNotices = msgsData.messages.filter((m) => m.text === "폰 잠김으로 미전달");
    expect(lockedNotices).toHaveLength(1);
    const jobCount = await db.prepare("SELECT COUNT(*) AS c FROM wake_jobs").first<number>("c");
    expect(jobCount).toBe(1);

    // 3) Remaining allowed statuses: aborted_node_mismatch, skipped_busy_expired, skipped_rate_limited, aborted_paused, error
    const otherStatuses = [
      "aborted_node_mismatch",
      "skipped_busy_expired",
      "skipped_rate_limited",
      "aborted_paused",
      "error",
    ] as const;
    for (const status of otherStatuses) {
      const syntheticId = `wake_${status.slice(0, 8)}_${Date.now().toString(16)}`;
      const nowMs = Date.now();
      await db
        .prepare(
          "INSERT INTO wake_jobs (job_id, app_id, package_id, room_id, post_id, status, reason, created_at, expires_at, executed_at, returned_screen, updated_at)" +
            " VALUES (?, 'pickle', 'com.pickle.client', ?, 1, 'pending', NULL, ?, ?, NULL, NULL, ?)",
        )
        .bind(syntheticId, roomId, nowMs, nowMs + 300_000, nowMs)
        .run();
      const ackRes = await signedRequest(
        "/api/wake/ack",
        "POST",
        TEST_SECRET,
        JSON.stringify({
          job_id: syntheticId,
          app_id: "pickle",
          package_id: "com.pickle.client",
          status,
          reason: `reason:${status}`,
          executed_at: nowMs + 500,
          returned_screen: "screen_off",
        }),
        { bindings },
      );
      expect(ackRes.status).toBe(200);
      const parsed = JSON.parse(await verifyResponseSignature(ackRes, "/api/wake/ack", TEST_SECRET));
      expect(parsed.status).toBe(status);
      expect(parsed.room_notice_recorded).toBe(false);
    }

    // 4) Unknown job_id -> 404
    const missing = await signedRequest(
      "/api/wake/ack",
      "POST",
      TEST_SECRET,
      JSON.stringify({
        job_id: "wake_nonexistent_job_1234",
        app_id: "pickle",
        package_id: "com.pickle.client",
        status: "sent",
        reason: "ok",
        executed_at: Date.now(),
        returned_screen: "home",
      }),
      { bindings },
    );
    expect(missing.status).toBe(404);
  });

  it("enforces owner auth on GET /api/rooms/:id/wake-receipts and omits post body", async () => {
    const { ownerKey, roomId } = await createOwnerAndRoom();
    const { ownerKey: otherOwnerKey } = await createOwnerAndRoom("남의 방");
    const bindings = baseEnv({ WAKE_ALLOWED_ROOM_IDS: roomId });

    const guestRes = await apiCall(
      `/api/rooms/${roomId}/participants`,
      "POST",
      ownerKey,
      { kind: "human", name: "손님2" },
      bindings,
    );
    const guest = await guestRes.json<{ key: string }>();

    const secretBody = "TOP_SECRET_MESSAGE_BODY_XYZ";
    await apiCall(
      `/api/rooms/${roomId}/messages`,
      "POST",
      ownerKey,
      { text: `@피클 ${secretBody}` },
      bindings,
    );

    // Unauthenticated -> 401
    expect((await apiCall(`/api/rooms/${roomId}/wake-receipts`, "GET", undefined, undefined, bindings)).status).toBe(
      401,
    );
    // Guest participant -> 403
    expect((await apiCall(`/api/rooms/${roomId}/wake-receipts`, "GET", guest.key, undefined, bindings)).status).toBe(
      403,
    );
    // Another space owner -> 404 (isolated)
    expect(
      (await apiCall(`/api/rooms/${roomId}/wake-receipts`, "GET", otherOwnerKey, undefined, bindings)).status,
    ).toBe(404);

    // Owner -> 200, receipts present, post body absent
    const ownerRes = await apiCall(`/api/rooms/${roomId}/wake-receipts`, "GET", ownerKey, undefined, bindings);
    expect(ownerRes.status).toBe(200);
    const raw = await ownerRes.text();
    expect(raw).not.toContain(secretBody);
    const data = JSON.parse(raw);
    expect(data.ok).toBe(true);
    expect(data.receipts).toHaveLength(1);
    expect(data.receipts[0]).toMatchObject({
      app_id: "pickle",
      package_id: "com.pickle.client",
      status: "pending",
    });
  });

  it("N1: atomically enforces 60s dedupe under 3 concurrent Promise.all posts (1 pending, 2 suppressed_dedupe)", async () => {
    const { ownerKey, roomId } = await createOwnerAndRoom("동시성 테스트 방");
    const bindings = baseEnv({ WAKE_ALLOWED_ROOM_IDS: roomId });

    const responses = await Promise.all([
      apiCall(`/api/rooms/${roomId}/messages`, "POST", ownerKey, { text: "@피클 동시 호출 1" }, bindings),
      apiCall(`/api/rooms/${roomId}/messages`, "POST", ownerKey, { text: "@피클 동시 호출 2" }, bindings),
      apiCall(`/api/rooms/${roomId}/messages`, "POST", ownerKey, { text: "@피클 동시 호출 3" }, bindings),
    ]);
    for (const res of responses) {
      expect(res.status).toBe(200);
    }

    const rows = (
      await db.prepare("SELECT status, reason FROM wake_jobs WHERE room_id = ?").bind(roomId).all<{
        status: string;
        reason: string | null;
      }>()
    ).results;
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.status === "pending")).toHaveLength(1);
    const suppressed = rows.filter((r) => r.status === "suppressed_dedupe");
    expect(suppressed).toHaveLength(2);
    for (const row of suppressed) {
      expect(row.reason).toBe("1분 내 중복 호출 억제");
    }
  });

  it("N4: strips Unicode Cc/Cf control and bidi characters from ack.reason before storage and display", async () => {
    const { ownerKey, roomId } = await createOwnerAndRoom("제어문자 테스트 방");
    const bindings = baseEnv({ WAKE_ALLOWED_ROOM_IDS: roomId });

    await apiCall(`/api/rooms/${roomId}/messages`, "POST", ownerKey, { text: "@피클 제어문자 검증" }, bindings);
    const pullRes = await signedRequest("/api/wake/pull?app=pickle", "GET", TEST_SECRET, "", { bindings });
    const job = JSON.parse(await verifyResponseSignature(pullRes, "/api/wake/pull", TEST_SECRET)).job;

    const dirtyReason = " \u0000전달\x1b[31m완료\u202E\u2066\u2069\r\n ";
    expect(sanitizeWakeReason(dirtyReason)).toBe("전달[31m완료");

    const ackRes = await signedRequest(
      "/api/wake/ack",
      "POST",
      TEST_SECRET,
      JSON.stringify({
        job_id: job.job_id,
        app_id: "pickle",
        package_id: "com.pickle.client",
        status: "sent",
        reason: dirtyReason,
        executed_at: Date.now(),
        returned_screen: "home",
      }),
      { bindings },
    );
    expect(ackRes.status).toBe(200);
    await verifyResponseSignature(ackRes, "/api/wake/ack", TEST_SECRET);

    const row = await db
      .prepare("SELECT reason FROM wake_jobs WHERE job_id = ?")
      .bind(job.job_id)
      .first<{ reason: string }>();
    expect(row?.reason).toBe("전달[31m완료");
    expect(/[\p{Cc}\p{Cf}]/u.test(row!.reason)).toBe(false);

    const receiptsRes = await apiCall(`/api/rooms/${roomId}/wake-receipts`, "GET", ownerKey, undefined, bindings);
    expect(receiptsRes.status).toBe(200);
    const receiptsData = await receiptsRes.json<{ receipts: { reason: string }[] }>();
    expect(receiptsData.receipts[0].reason).toBe("전달[31m완료");
    expect(/[\p{Cc}\p{Cf}]/u.test(receiptsData.receipts[0].reason)).toBe(false);
  });

  it("spec v1: blocks hopCount > max_hops and enforces canRelayWakeHop boundary", async () => {
    const { roomId } = await createOwnerAndRoom("홉 가드 테스트 방");
    const bindings = baseEnv({ WAKE_ALLOWED_ROOM_IDS: roomId });

    expect(MAX_WAKE_HOPS).toBe(2);
    expect(canRelayWakeHop(1)).toBe(true);
    expect(canRelayWakeHop(2)).toBe(false);
    expect(canRelayWakeHop(3)).toBe(false);
    expect(canRelayWakeHop(0)).toBe(false);

    const blocked = await onOwnerPostCreated(bindings, {
      roomId,
      postId: 999,
      body: "@피클 초과 홉 호출",
      isOwner: true,
      hopCount: 3,
    });
    expect(blocked).toEqual({ action: "ignored" });

    const invalid = await onOwnerPostCreated(bindings, {
      roomId,
      postId: 1000,
      body: "@피클 0 홉 호출",
      isOwner: true,
      hopCount: 0,
    });
    expect(invalid).toEqual({ action: "ignored" });

    const count = await db.prepare("SELECT COUNT(*) AS c FROM wake_jobs").first<number>("c");
    expect(count).toBe(0);
  });

  it("matches @피클-노트20 for wake/pull, ignores @피클-예비1 and @피클-예비2, and enforces Rule 7 webhook exclusion on 피클-노트20", async () => {
    const { ownerKey, roomId } = await createOwnerAndRoom("비서 관리");
    const bindings = baseEnv({ WAKE_ALLOWED_ROOM_IDS: roomId });

    // Add the exact 3 pickle assistants present in production '비서 관리' room (without webhooks).
    for (const name of ["피클-노트20", "피클-예비1", "피클-예비2"]) {
      const addRes = await apiCall(
        `/api/rooms/${roomId}/participants`,
        "POST",
        ownerKey,
        { kind: "assistant", name, ai_type: "pickle" },
        bindings,
      );
      expect(addRes.status).toBe(200);
    }

    // 1) @피클-예비1 and @피클-예비2 must NOT trigger Note20 wake (0 jobs).
    expect(
      (await apiCall(`/api/rooms/${roomId}/messages`, "POST", ownerKey, { text: "@피클-예비1 확인해" }, bindings)).status,
    ).toBe(200);
    expect(
      (await apiCall(`/api/rooms/${roomId}/messages`, "POST", ownerKey, { text: "@피클-예비2 확인해" }, bindings)).status,
    ).toBe(200);
    expect(await db.prepare("SELECT COUNT(*) AS c FROM wake_jobs").first<number>("c")).toBe(0);

    // 2) @피클-노트20 triggers pending wake job and passes pull with signed response.
    const postRes = await apiCall(
      `/api/rooms/${roomId}/messages`,
      "POST",
      ownerKey,
      { text: "@피클-노트20 확인해" },
      bindings,
    );
    expect(postRes.status).toBe(200);
    const postData = await postRes.json<{ id: number }>();

    const pullRes = await signedRequest("/api/wake/pull?app=pickle", "GET", TEST_SECRET, "", { bindings });
    expect(pullRes.status).toBe(200);
    const pullBody = JSON.parse(await verifyResponseSignature(pullRes, "/api/wake/pull", TEST_SECRET));
    expect(pullBody.job).toMatchObject({
      app_id: "pickle",
      package_id: "com.pickle.client",
      room_id: roomId,
      post_id: postData.id,
      target_package: "com.pickle.client",
      agent_slot_id: "slot_pickle",
      task_id: `post_${postData.id}`,
    });

    // 3) Rule 7: if 피클-노트20 has webhook config, @피클-노트20 is blocked (0 new wake jobs).
    await db.prepare("DELETE FROM wake_jobs").run();
    await db
      .prepare("UPDATE participants SET role_note = 'webhook_url: https://hooks.example.test/note20' WHERE room_id = ? AND name = '피클-노트20'")
      .bind(roomId)
      .run();

    expect(
      (await apiCall(`/api/rooms/${roomId}/messages`, "POST", ownerKey, { text: "@피클-노트20 웹훅 차단 확인" }, bindings))
        .status,
    ).toBe(200);
    expect(await db.prepare("SELECT COUNT(*) AS c FROM wake_jobs").first<number>("c")).toBe(0);
  });
});
