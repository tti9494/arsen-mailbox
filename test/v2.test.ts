import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { authenticate, readWithTicket, sendMessage, newKey, purge, sourceOf, sha256hex, type Env } from "../src/app";
import { dayStart, readWriteEstimate } from "../src/budget";
import { LIMITS } from "../src/policy";
import { SIGNUP_WRITE_WEIGHT, SLOW_READS, DEFAULT_SPACE_DAILY_WRITE_LIMIT, STOP_MUTATIONS, STOP_TRAFFIC } from "../src/budget";
import { MAX_DAILY_POST_LIMIT, SPACE_LIMITS } from "../src/brand";
import { migrateOwnerRows } from "../src/migrate-owner-rows";
import { routeQuestion, type QuestionState, type RelayTurn } from "../src/questions";
import { pushEndpoint, pushReady } from "../src/room-push";

const local = {
  ...env,
  KEY_EPOCH: "0",
  SIGNUP_OPEN: "invite",
  SOURCE_HASH_KEY: "source-hash-test-fixture",
  TURNSTILE_SECRET: "1x0000000000000000000000000000000AA",
};
const db = env.DB;
const invite = newKey("ami_");
const testToken = "XXXX.DUMMY.TOKEN.XXXX";
type Reply = {
  active_participants: number;
  loss_cancelled: boolean;
  revoked_count: number;
  space_id: string;
  key: string;
  recovery_codes: string[];
  room_id: string;
  participant_id: string;
  ai_type: string;
  delivery: string;
  interval_minutes: number;
  assistant_text: string;
  connection_text: string;
  human_link: string;
  owner_participant_id: string;
  error: string;
  retry_after: number;
  id: number;
  questions: QuestionState[];
  relay_turns: RelayTurn[];
  room_limit: number;
  participant_limit: number;
  retention_days: number | null;
  avatar_preset: string | null;
  avatar_rev: string;
  avatars: { revision: string; webp: string }[];
  chunk: string;
  next: number;
  previous: number | null;
  until: number;
  more: boolean;
  policy: string;
  usage: { messages_today: number };
  room: { assistant_auto_reply: boolean };
  rooms: { room_id: string; last_message: string; unread_count: number; assistant_auto_reply: boolean }[];
  participants: {
    participant_id: string;
    name: string;
    device_label?: string | null;
    role_note?: string | null;
    kind: string;
    ai_type: string | null;
    delivery: string;
    interval_minutes: number;
    status: string;
    is_owner: boolean;
    issued_at_message_id: number;
    first_read_at: number | null;
    last_read_at: number | null;
    last_seen_at: number | null;
  }[];
  messages: { id: number; text: string; reply_to: number | null; participant_id: string; relayed_for: string | null; relay_label: string | null }[];
};
function call(path: string, method = "GET", key?: string, body?: unknown, bindings: Env = local) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key?.startsWith("amk_")) headers["x-mailbox-key"] = key;
  else if (key) headers.authorization = "Bearer " + key;
  return worker.fetch(
    new Request("http://127.0.0.1" + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    bindings,
  );
}
async function ok(response: Promise<Response>) {
  const r = await response;
  expect(r.status).toBe(200);
  return r.json<Reply>();
}
async function denied(response: Promise<Response>, status: number, code: string) {
  const r = await response;
  expect(r.status).toBe(status);
  expect((await r.json<Reply>()).error).toBe(code);
}
const signup = (bindings: Env = local) => call("/api/spaces", "POST", undefined, { invite, turnstile: testToken }, bindings);
const room = (key: string) => ok(call("/api/rooms", "POST", key, { name: "회의실" }));
const member = (id: string, key: string, name = "비서", kind = "assistant", delivery = "header") =>
  ok(call(`/api/rooms/${id}/participants`, "POST", key, { name, kind, delivery }));
const recover = (code: string) => call("/api/spaces/recover", "POST", undefined, { code, turnstile: testToken });
beforeEach(async () => {
  await db.batch(
    ["DELETE FROM spaces", "DELETE FROM invite_codes", "DELETE FROM rate_hits", "DELETE FROM mailbox_meta", "DELETE FROM feedback"].map((sql) =>
      db.prepare(sql),
    ),
  );
  await db
    .prepare(
      "INSERT INTO invite_codes(code_hash,created_at,max_uses,expires_at) VALUES(?,unixepoch(),20,unixepoch()+300)",
    )
    .bind(await sha256hex(invite))
    .run();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, options: RequestInit) => {
      expect(input).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
      expect(options.method).toBe("POST");
      return Response.json({ success: (options.body as URLSearchParams).get("response") === testToken });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("blocks enrollment and recovery before Siteverify when the source hash key is unavailable", async () => {
  const owner = await ok(signup());
  vi.mocked(fetch).mockClear();
  for (const SOURCE_HASH_KEY of [undefined, " "]) {
    const unconfigured = { ...local, SOURCE_HASH_KEY };
    await denied(signup(unconfigured), 403, "forbidden");
    await denied(call("/api/spaces/recover", "POST", undefined, {
      code: owner.recovery_codes[0], turnstile: testToken,
    }, unconfigured), 403, "forbidden");
  }
  expect(fetch).not.toHaveBeenCalled();
  expect(await db.prepare("SELECT count(*) AS n FROM spaces").first("n")).toBe(1);
  await ok(recover(owner.recovery_codes[0]));
});

describe("room assistant access", () => {
  it("pauses both transports, tickets and pending work, preserving the seat, cursor and the other assistant", async () => {
    const owner = await ok(signup());
    const r = await room(owner.key);
    const a = await member(r.room_id, owner.key, "가람", "assistant", "get");
    const b = await member(r.room_id, owner.key, "누리");
    const guest = await member(r.room_id, owner.key, "손님", "human");
    const path = "/api/rooms/" + r.room_id;
    const address = "/r/" + r.room_id;
    const seat = path + "/participants/" + a.participant_id;
    const post = (key: string, text: string, extra = {}) => call(path + "/messages", "POST", key, { text, ...extra });
    const set = (value: boolean) => ok(call(seat, "PATCH", owner.key, { assistant_enabled: value }));
    const snapshot = () => db.prepare("SELECT key_hash,delivery,id,name,last_read_id,last_read_at,scan_next_id," +
      "read_count,read_guard_at,first_read_at,ai_type,role_note FROM participants WHERE id=?").bind(a.participant_id).first();
    const roster = () => ok(call(path + "/participants", "GET", owner.key));
    const readAddress = () => call(address + "/messages?k=" + a.key);
    await ok(call(path, "PATCH", owner.key, { assistant_auto_reply: false }));
    const pending = await ok(post(owner.key, "@가람 먼저 확인해 주세요"));
    const feed = await (await readAddress()).json<{ ticket: string; messages: { id: number }[] }>();
    expect(feed.messages.at(-1)?.id).toBe(pending.id);
    expect(feed.ticket).toMatch(/^amt_v2_/);
    const stale = await authenticate(local, new Request("http://localhost"), r.room_id, a.key, "read", true);
    const original = await snapshot();
    // Stored tickets from before the signed-ticket rollout must also expire on pause.
    await db.prepare("INSERT INTO send_tickets(ticket_hash,participant_id,created_at) VALUES(?,?,unixepoch())")
      .bind(await sha256hex("stored-ticket-fixture"), a.participant_id).run();
    expect((await roster()).participants.find(p => p.participant_id === a.participant_id)).toMatchObject({ assistant_enabled: 1 });
    await set(false);
    await set(false);
    expect((await roster()).participants.find(p => p.participant_id === a.participant_id)).toMatchObject({ assistant_enabled: 0 });
    const otherQuestion = await ok(post(guest.key, "@전체 두 번째 확인"));
    const otherRead = await ok(call(path + "/messages", "GET", b.key));
    expect(otherRead.questions.filter(q => q.question_id === otherQuestion.id).map(q => q.participant_id)).toEqual([b.participant_id]);
    await ok(post(b.key, "누리 답장", { reply_to: otherQuestion.id }));
    const ticketSend = () => call(address + "/send?" + new URLSearchParams({
      k: a.key, c: feed.ticket, text: "가람 답장", reply_to: String(pending.id),
    }));
    for (const request of [
      () => call(address + "/read?k=" + a.key), readAddress, ticketSend,
      () => call(path + "/messages", "GET", a.key),
      () => post(a.key, "대기 중 답", { reply_to: pending.id }),
      () => call(address + "/send", "POST", undefined, { k: a.key, text: "본문 방식" }),
      () => call(path + "/image", "POST", a.key),
      () => call(path + "/image/" + pending.id, "GET", a.key),
      () => call(address + "/image/" + pending.id + "?k=" + a.key),
    ]) expect((await request()).status).toBe(403);
    await denied(post(owner.key, "대신 답장", { relayed_for: a.participant_id }), 404, "not_found");
    await expect(readWithTicket(local, stale, null)).rejects.toMatchObject({ code: "forbidden" });
    await expect(sendMessage(local, stale, "처리 중 답", pending.id, null, false)).rejects.toMatchObject({ code: "forbidden" });
    expect(await snapshot()).toEqual(original);
    await set(true);
    expect(await db.prepare("SELECT count(*) FROM send_tickets WHERE participant_id=?").bind(a.participant_id).first("count(*)")).toBe(0);
    await expect(readWithTicket(local, stale, null)).rejects.toMatchObject({ code: "forbidden" });
    expect((await ticketSend()).status).toBe(409);
    const resumed = await ok(call(path + "/messages", "GET", a.key));
    expect(resumed.room.assistant_auto_reply).toBe(false);
    expect(resumed.messages.some(m => m.id === otherQuestion.id)).toBe(true);
    const answer = await ok(post(a.key, "가람 재개 답장", { reply_to: pending.id }));
    expect((await ok(call(path + "/messages", "GET", guest.key))).messages.at(-1)).toMatchObject({
      id: answer.id, participant_id: a.participant_id, reply_to: pending.id,
    });
  });

  it("restricts toggles to the owner, room and live assistant, preserving rotation and revocation", async () => {
    const owner = await ok(signup()), stranger = await ok(signup());
    const r = await room(owner.key), other = await room(owner.key);
    const a = await member(r.room_id, owner.key, "하늘"), guest = await member(r.room_id, owner.key, "손님", "human");
    const neighbor = await member(other.room_id, owner.key, "하늘");
    const members = "/api/rooms/" + r.room_id + "/participants/";
    const set = (id: string, key: string, value: unknown) => call(members + id, "PATCH", key, { assistant_enabled: value });
    for (const key of [guest.key, a.key]) await denied(set(a.participant_id, key, false), 403, "forbidden");
    await denied(set(a.participant_id, stranger.key, false), 404, "not_found");
    await denied(set(neighbor.participant_id, owner.key, false), 404, "not_found");
    for (const id of [r.owner_participant_id, guest.participant_id])
      await denied(set(id, owner.key, false), 400, "invalid");
    await denied(set(a.participant_id, owner.key, "false"), 400, "invalid");
    await ok(set(a.participant_id, owner.key, false));
    await ok(call("/api/rooms/" + other.room_id + "/messages", "GET", neighbor.key));
    const fresh = await ok(call(members + a.participant_id + "/reissue", "POST", owner.key));
    const read = (key: string) => call("/api/rooms/" + r.room_id + "/messages", "GET", key);
    await denied(read(fresh.key), 403, "forbidden");
    await ok(set(a.participant_id, owner.key, true));
    await denied(read(a.key), 403, "forbidden");
    await ok(read(fresh.key));
    await ok(call(members + a.participant_id + "/revoke", "POST", owner.key));
    await denied(set(a.participant_id, owner.key, true), 404, "not_found");
    await denied(read(fresh.key), 403, "forbidden");
  });
});

describe("assistant defaults", () => {
  it("accepts the documented Instinct address and header contracts and identifies Worker authentication errors", async () => {
    const owner = await ok(signup());
    const active = await room(owner.key);
    const neighbor = await room(owner.key);
    const path = "/r/" + active.room_id;
    const seat = await ok(call("/api/rooms/" + active.room_id + "/participants", "POST", owner.key,
      { name: "인스팅트 검증", kind: "assistant", ai_type: "instinct" }));
    expect(seat.delivery).toBe("get");
    expect(seat.connection_text).toContain(path + "/read?k=");
    await ok(call("/api/rooms/" + active.room_id + "/messages", "POST", owner.key, { text: "합성 연결 확인" }));

    const missingAddress = await call(path + "/read");
    expect(missingAddress.status).toBe(401);
    expect(await missingAddress.text()).toContain("error: key_missing");
    await denied(call(path + "/messages"), 401, "key_missing");
    const addressed = await call(path + "/read?k=" + seat.key + "&since=0");
    expect(addressed.status).toBe(200);
    expect(await addressed.text()).toContain("합성 연결 확인");

    const newSeat = await ok(call("/api/rooms/" + active.room_id + "/participants/" + seat.participant_id + "/reissue",
      "POST", owner.key, { delivery: "header" }));
    expect(newSeat.delivery).toBe("header");
    expect(newSeat.connection_text).toContain("헤더 X-Mailbox-Key:");
    expect(newSeat.connection_text).not.toContain("?k=");
    await denied(call(path + "/messages", "GET", seat.key), 403, "forbidden");
    await denied(call("/r/" + neighbor.room_id + "/messages", "GET", newSeat.key), 403, "forbidden");
    const messages = await ok(call(path + "/messages?since=0", "GET", newSeat.key));
    expect(messages.messages.map((m) => m.text)).toEqual(["합성 연결 확인"]);
    expect(messages).not.toHaveProperty("ticket");
  });

  it("applies the catalog to new participants and gives a delivery-accurate instruction", async () => {
    const owner = await ok(signup());
    const rooms = [await room(owner.key), await room(owner.key)];
    const expected = [
      ["vooy", "get", 1], ["keyring", "get", 5], ["cue", "get", 5], ["muse", "get", 5],
      ["instinct", "get", 5], ["pickle", "header", 5], ["claude", "header", 10],
      ["chatgpt", "header", 10], ["gemini", "header", 10], ["other", "header", 10], ["hark", "header", 10],
    ] as const;
    for (const [i, [ai_type, delivery, interval_minutes]] of expected.entries()) {
      const path = "/api/rooms/" + rooms[i % 2].room_id + "/participants";
      const res = await ok(call(path, "POST", owner.key, { name: ai_type, kind: "assistant", ai_type }));
      expect(res).toMatchObject({ delivery, interval_minutes });
      if (ai_type === "vooy") {
        expect(res.connection_text).toContain("Google 캘린더 감시를 설정한 경우, 1분 간격");
        expect(res.connection_text).toContain("‘우편함 호출’ 이벤트");
        expect(res.connection_text).toContain("주소(GET) 방식으로 한 번 읽고 답한 뒤 캘린더 감시로 돌아가세요");
      }
      if (ai_type === "hark") {
        expect(res.connection_text).toContain("직접 답 옮기기");
        expect(res.connection_text).not.toContain(res.key);
      }
    }
    const guest = await member(rooms[0].room_id, owner.key, "손님", "human");
    expect(guest.connection_text).toBe(guest.human_link);
  });

  it("remembers per space, checks authority, and keeps explicit per-participant settings on reissue", async () => {
    const a = await ok(signup()), b = await ok(signup());
    const [r, neighbor, other] = await Promise.all([room(a.key), room(a.key), room(b.key)]);
    const add = (roomId: string, key: string, name: string, fields = {}) =>
      ok(call("/api/rooms/" + roomId + "/participants", "POST", key, { name, kind: "assistant", ai_type: "vooy", ...fields }));
    const path = "/api/me/assistant-defaults";
    const preset = { ai_type: "vooy", delivery: "header", interval_minutes: 17 };
    const existing = await add(r.room_id, a.key, "기존 부이", { delivery: "get", interval_minutes: 30 });
    const guest = await member(r.room_id, a.key, "손님", "human");
    await denied(call(path, "PATCH", guest.key, preset), 403, "forbidden");
    await denied(call(path, "PATCH", undefined, preset), 401, "unauthorized");
    await denied(call(path, "PATCH", a.key, { ...preset, ai_type: "hark" }), 400, "invalid");
    await denied(call(path, "PATCH", a.key, { ...preset, space_id: b.space_id }), 400, "invalid");
    await ok(call(path, "PATCH", a.key, preset));
    await ok(call(path, "PATCH", a.key, { ai_type: "cue", delivery: "get", interval_minutes: 25 }));
    const remembered = await (await call("/api/me", "GET", a.key)).json<{ assistant_defaults: object }>();
    expect(remembered.assistant_defaults).toEqual({ vooy: { delivery: "header", interval_minutes: 17 }, cue: { delivery: "get", interval_minutes: 25 } });
    expect(await add(other.room_id, b.key, "다른 공간 부이")).toMatchObject({ delivery: "get", interval_minutes: 1 });
    const newer = await add(neighbor.room_id, a.key, "기억된 부이");
    expect(newer).toMatchObject({ delivery: "header", interval_minutes: 17 });
    expect(newer.connection_text).toContain("17분 간격으로 감시하세요(부이 기본 1분)");
    expect(newer.connection_text).toContain("헤더 방식으로 한 번 읽고 답한 뒤");
    expect(newer.connection_text).not.toContain("/read?k=");
    expect(await add(neighbor.room_id, a.key, "직접 입력 부이", { interval_minutes: 8, delivery: "get" })).toMatchObject({ delivery: "get", interval_minutes: 8 });
    const participant = "/api/rooms/" + r.room_id + "/participants/" + existing.participant_id;
    await ok(call(participant, "PATCH", a.key, { interval_minutes: 19 }));
    expect(await ok(call(participant + "/reissue", "POST", a.key, {}))).toMatchObject({ delivery: "get", interval_minutes: 19 });
  });
});

describe("feedback intake and replies", () => {
  const submit = (extra: Record<string, unknown> = {}, key?: string) => call("/api/feedback", "POST", key, {
    submission_id: crypto.randomUUID(), type: "bug", content: "화면이 열리지 않아요", turnstile: testToken, ...extra,
  });

  it("accepts an anonymous lost-key inquiry without creating or altering any deletion reservation", async () => {
    const pending = await db.prepare("SELECT count(*) n FROM ops_loss_requests").first("n");
    const content = "열쇠와 복구 코드를 모두 잃었습니다. 공간 삭제를 문의합니다.";
    const submission_id = crypto.randomUUID();
    for (let i = 0; i < 2; i++) {
      expect((await submit({ type: "suggestion", content, submission_id })).status).toBe(202);
    }
    expect(await db.prepare("SELECT count(*) n FROM ops_loss_requests").first("n")).toBe(pending);
    expect(await db.prepare("SELECT content,steps,device,status FROM feedback WHERE submission_id=?")
      .bind(submission_id).first()).toEqual({content, steps:null, device:null, status:"received"});
  });

  it("accepts a keyless report once, without storing browser context or credentials", async () => {
    const id = crypto.randomUUID();
    const result = await submit({ submission_id: id, steps: "첫 줄\n다음 줄", device: "합성 기기" });
    expect(result.status).toBe(202);
    expect(await result.json()).toEqual({ received: true });
    expect((await submit({ submission_id: id })).status).toBe(202);
    await denied(submit({ type: "invalid" }), 400, "invalid");
    await denied(submit({ content: " " }), 400, "text_missing");
    await denied(submit({ device: newKey("ams_") }), 422, "text_sensitive");
    await denied(submit({ steps: newKey("ami_") }), 422, "text_sensitive");
    await denied(submit({ room: "must-not-send" }), 400, "invalid");
    await denied(submit({}, newKey("ams_")), 400, "invalid");
    await denied(submit({ turnstile: "bad" }), 403, "forbidden");
    const request = new Request("http://127.0.0.1/api/feedback", {
      method: "POST",
      headers: { origin: "https://elsewhere.test", "content-type": "application/json" },
      body: "{}",
    });
    await denied(worker.fetch(request, local), 403, "forbidden");
    expect((await db.prepare("SELECT * FROM feedback").all()).results).toEqual([{
      id: expect.any(Number), submission_id: id, created_at: expect.any(Number), type: "bug",
      content: "화면이 열리지 않아요", steps: "첫 줄\n다음 줄", device: "합성 기기", status: "received",
    }]);
    expect((await submit()).status).toBe(202);
    expect((await submit()).status).toBe(202);
    const limited = await submit();
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("keeps reports and replies scoped to the same authenticated author and browser", async () => {
    const owner = await ok(signup());
    const outside = await ok(signup());
    const spaceRoom = await room(owner.key);
    const guestA = await member(spaceRoom.room_id, owner.key, "합성 참가자 A", "human");
    const guestB = await member(spaceRoom.room_id, owner.key, "합성 참가자 B", "human");
    const assistant = await member(spaceRoom.room_id, owner.key, "합성 비서");
    const tokenA = "a".repeat(64), tokenB = "b".repeat(64);
    const client = (path: string, method = "GET", credential?: string, token = tokenA, body?: unknown) => {
      const headers: Record<string, string> = {
        "content-type": "application/json", "x-mailbox-feedback-key": token,
      };
      if (credential?.startsWith("amk_")) {
        headers["x-mailbox-key"] = credential;
        headers["x-mailbox-feedback-room"] = spaceRoom.room_id;
      } else if (credential) headers.authorization = "Bearer " + credential;
      return worker.fetch(new Request("http://127.0.0.1" + path, { method, headers,
        body: body === undefined ? undefined : JSON.stringify(body) }), local);
    };
    const endpoint = "/api/feedback";
    const payload = { submission_id: crypto.randomUUID(), type: "bug", content: "정상 문의 😀", turnstile: testToken };
    const created = await client(endpoint, "POST", guestA.key, tokenA, payload);
    expect(created.status).toBe(202);
    const { id } = await created.json<{ id: number }>();
    const replay = await client(endpoint, "POST", guestA.key, tokenA, { ...payload, turnstile: "" });
    expect(replay.status).toBe(202);
    expect(await replay.json()).toEqual({ received: true, id });
    const legacy = await submit({ submission_id: crypto.randomUUID(), content: "예전 제보" });
    expect(legacy.status).toBe(202);
    const old = (await db.prepare("SELECT id FROM feedback WHERE submission_id<>?").bind(payload.submission_id).first<number>("id"))!;
    const otherReport = await client(endpoint, "POST", outside.key, tokenA,
      { ...payload, submission_id: crypto.randomUUID(), content: "다른 공간 문의" });
    expect(otherReport.status).toBe(202);
    const otherId = (await otherReport.json<{id: number}>()).id;
    // Replies from the service side are seeded in the database.
    const operatorReply = async (feedback: number) => ({ id: (await db.prepare(
      "INSERT INTO feedback_replies(feedback_id,actor,request_id,created_at,content) VALUES(?,'operator',?,unixepoch(),'운영자 답변 🙂') RETURNING id",
    ).bind(feedback, crypto.randomUUID()).first<number>("id"))! });
    const setStatus = (status: string) => db.prepare("UPDATE feedback SET status=? WHERE id=?").bind(status, id).run();
    const op = { request_id: crypto.randomUUID(), content: "남의 답글" };
    const oldOp = await operatorReply(old);
    const opReply = await operatorReply(id);
    await setStatus("in_progress");

    type Thread = { replies: {id: number; actor: string; content: string; read_at: number | null}[] };
    const authorThread = endpoint + "/" + id + "/replies";
    const inbox = await (await client(endpoint, "GET", guestA.key)).json<{ reports: {id: number; unread: number}[] }>();
    expect(inbox.reports).toEqual([expect.objectContaining({ id, unread: 1, status: "in_progress" })]);
    expect(await (await client(endpoint + "/unread", "GET", guestA.key)).json()).toEqual({ unread: true });
    const displayed = await (await client(authorThread, "GET", guestA.key)).json<Thread>();
    expect(displayed.replies).toEqual([expect.objectContaining({ id: opReply.id, actor: "operator", read_at: null })]);
    const list = async (credential: string | undefined, token: string) =>
      (await client(endpoint, "GET", credential, token)).json<{ reports: {id: number}[] }>();
    for (const [credential, token] of [[guestB.key, tokenA], [guestA.key, tokenB], [owner.key, tokenA], [outside.key, tokenA], [undefined, tokenA]] as const) {
      expect((await list(credential, token)).reports.map(row => row.id)).not.toContain(id);
      expect((await client(authorThread, "GET", credential, token)).status).toBe(404);
      expect((await client(authorThread, "POST", credential, token, op)).status).toBe(404);
    }
    expect((await client(authorThread, "GET", assistant.key)).status).toBe(403);
    expect((await client(endpoint + "/" + old + "/replies", "GET", guestA.key)).status).toBe(404);
    expect((await list(outside.key, tokenA)).reports.map(row => row.id)).toEqual([otherId]);
    expect((await client(endpoint, "POST", guestB.key, tokenA, payload)).status).toBe(400);

    const answer = { request_id: crypto.randomUUID(), content: "작성자 후속 답글입니다." };
    const sends = await Promise.all([client(authorThread, "POST", guestA.key, tokenA, answer), client(authorThread, "POST", guestA.key, tokenA, answer)]);
    expect(sends.map(value => value.status)).toEqual([200, 200]);
    expect(await sends[0].json()).toEqual(await sends[1].json());
    expect((await client(authorThread, "POST", guestA.key, tokenA, {...answer, content: "  "})).status).toBe(400);
    expect((await client(authorThread, "POST", guestA.key, tokenA, {...answer, content: "😀".repeat(2001)})).status).toBe(400);
    const readRoute = endpoint + "/" + id + "/read";
    expect((await client(readRoute, "POST", guestB.key, tokenA, {ids: [opReply.id]})).status).toBe(404);
    expect((await client(readRoute, "POST", guestA.key, tokenA, {ids: [oldOp.id]})).status).toBe(200);
    expect(await (await client(endpoint + "/unread", "GET", guestA.key)).json()).toEqual({ unread: true });
    expect((await client(readRoute, "POST", guestA.key, tokenA, {ids: [opReply.id]})).status).toBe(200);
    expect(await (await client(endpoint + "/unread", "GET", guestA.key)).json()).toEqual({ unread: false });
    const thread = await (await client(authorThread, "GET", guestA.key)).json<Thread>();
    expect(thread.replies).toEqual([
      expect.objectContaining({ actor: "author", content: answer.content }),
      expect.objectContaining({ actor: "operator", read_at: expect.any(Number) }),
    ]);
    expect(await db.prepare("SELECT read_at FROM feedback_replies WHERE id=?").bind(oldOp.id).first("read_at")).toBeNull();
    await setStatus("done");
    expect((await list(guestA.key, tokenA)).reports[0]).toMatchObject({ id, status: "done" });
  });

});

describe("space admission and credentials", () => {
  it("requires both gates, validates Siteverify and rejects missing configuration or bad epochs", async () => {
    await denied(signup({ ...local, SIGNUP_OPEN: "off" }), 503, "signup_closed");
    await denied(signup({ ...local, SIGNUP_OPEN: "unknown" }), 503, "signup_closed");
    await denied(signup({ ...local, KEY_EPOCH: "closed" }), 503, "key_epoch_invalid");
    await denied(signup({ ...local, TURNSTILE_SECRET: "" }), 403, "forbidden");
    await denied(call("/api/spaces", "POST", undefined, { invite, turnstile: "wrong-token" }), 403, "forbidden");
    await denied(
      call(
        "/api/spaces",
        "POST",
        undefined,
        { invite: "wrong", turnstile: testToken },
        { ...local, SIGNUP_OPEN: "on" },
      ),
      403,
      "forbidden",
    );
    await db.prepare("UPDATE invite_codes SET expires_at=unixepoch()").run();
    await denied(signup(), 403, "forbidden");
    expect(await db.prepare("SELECT SUM(used) FROM invite_codes").first("SUM(used)")).toBe(0);
  });
  it("enforces source/day, invite uses and the estimated D1 write budget transactionally", async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () => signup()));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 429]);
    await db
      .prepare("INSERT INTO rate_hits(bucket,subject,window_start,count) VALUES('estimated_writes','all',?,?)" +
        " ON CONFLICT(bucket,subject,window_start) DO UPDATE SET count=excluded.count")
      .bind(dayStart(), SPACE_LIMITS.signup_stop_writes - 1)
      .run();
    await denied(signup(), 429, "quota");
    await db.prepare("DELETE FROM spaces").run();
    await db.prepare("DELETE FROM rate_hits").run();
    await db.prepare("UPDATE invite_codes SET max_uses=used+1").run();
    expect((await Promise.all([signup(), signup()])).map((r) => r.status).sort()).toEqual([200, 403]);
  });
  it("rotates and recovers once, stores hashes and never emits application logs", async () => {
    const spies = (["log", "warn", "error", "info", "debug"] as const).map((k) => vi.spyOn(console, k));
    const s = await ok(signup());
    expect(s.key.startsWith("ams_")).toBe(true);
    expect(new Set(s.recovery_codes).size).toBe(10);
    const r = await room(s.key);
    const p = await member(r.room_id, s.key);
    const rotated = await ok(call("/api/me/rotate", "POST", s.key));
    await denied(call("/api/me", "GET", s.key), 403, "forbidden");
    const attempts = await Promise.all([recover(s.recovery_codes[0]), recover(s.recovery_codes[0])]);
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 403]);
    const recovered = await attempts.find((r) => r.ok)!.json<Reply>();
    await denied(call("/api/me", "GET", rotated.key), 403, "forbidden");
    await ok(call("/api/me", "GET", recovered.key));
    const tables = ["spaces", "participants", "invite_codes", "recovery_codes", "messages", "rate_hits"];
    const contents = JSON.stringify(await db.batch(tables.map((t) => db.prepare("SELECT * FROM " + t))));
    for (const secret of [s.key, rotated.key, recovered.key, p.key, invite, ...s.recovery_codes])
      expect(contents.includes(secret)).toBe(false);
    for (const spy of spies) expect(spy.mock.calls.length).toBe(0);
  });
  it("accepts only one concurrent rotation and denies suspended space and participant access", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const p = await member(r.room_id, s.key);
    const responses = await Promise.all([call("/api/me/rotate", "POST", s.key), call("/api/me/rotate", "POST", s.key)]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 403]);
    const rotated = await responses.find((response) => response.ok)!.json<Reply>();
    await db.prepare("UPDATE spaces SET status='suspended' WHERE id=?").bind(s.space_id).run();
    await denied(call("/api/me", "GET", rotated.key), 403, "forbidden");
    await denied(call("/api/rooms/" + r.room_id + "/messages", "GET", p.key), 403, "forbidden");
    expect((await call("/r/" + r.room_id + "/read", "GET", p.key)).status).toBe(403);
    await denied(recover(s.recovery_codes[1]), 403, "forbidden");
  });
  it("replaces recovery codes for the owning space and stores only hashes", async () => {
    const a = await ok(signup());
    const b = await ok(signup());
    const r = await room(a.key);
    const p = await member(r.room_id, a.key);
    const path = "/api/me/recovery-codes";
    await denied(call(path, "POST", p.key), 403, "forbidden");
    const { recovery_codes: codes } = await ok(call(path, "POST", a.key));
    expect(new Set(codes).size).toBe(10);
    const rows = await db.prepare("SELECT code_hash FROM recovery_codes WHERE space_id=?").bind(a.space_id)
      .all<{ code_hash: string }>();
    expect(new Set(rows.results.map((row) => row.code_hash))).toEqual(new Set(await Promise.all(codes.map(sha256hex))));
    await denied(recover(a.recovery_codes[0]), 403, "forbidden");
    await ok(recover(b.recovery_codes[0]));
    await ok(recover(codes[0]));
    await denied(recover(codes[0]), 403, "forbidden");
  });
  it("only lets the room owner rename room participants, including their own seat, without changing keys", async () => {
    const a = await ok(signup());
    const b = await ok(signup());
    const r = await room(a.key);
    const p = await member(r.room_id, a.key);
    const path = "/api/rooms/" + r.room_id;
    const target = path + "/participants/";
    await denied(call(target + p.participant_id, "PATCH", b.key, { name: "다른 이름" }), 404, "not_found");
    await denied(call(target + r.owner_participant_id, "PATCH", p.key, { name: "새 주인" }), 403, "forbidden");
    await ok(call(target + r.owner_participant_id, "PATCH", a.key, { name: "새 주인" }));
    await ok(call(target + p.participant_id, "PATCH", a.key, { name: "새 이름" }));
    const message = await ok(call(path + "/messages", "POST", p.key, { text: "이름 바꾼 뒤 메시지" }));
    expect(message.id).toBeGreaterThan(0);
    expect((await ok(call(path + "/participants", "GET", a.key))).participants.find(
      (row) => row.participant_id === p.participant_id,
    )?.name).toBe("새 이름");
    expect((await ok(call(path + "/participants", "GET", a.key))).participants.find(
      (row) => row.participant_id === r.owner_participant_id,
    )?.name).toBe("새 주인");
  });
  it("rejects credential mixups, cross-space operations and stale generations", async () => {
    const a = await ok(signup()),
      b = await ok(signup());
    const r = await room(a.key);
    const path = "/api/rooms/" + r.room_id;
    const p = await member(r.room_id, a.key);
    await denied(call("/api/me"), 401, "unauthorized");
    await denied(call("/api/me?k=invalid", "GET", a.key), 400, "invalid");
    for (const [suffix, method, body] of [
      ["", "PATCH", { name: "다른 방" }],
      ["", "DELETE", {}],
      ["/participants", "GET", undefined],
      ["/participants", "POST", { name: "새 사람", kind: "human" }],
      [`/participants/${p.participant_id}/reissue`, "POST", {}],
      [`/participants/${p.participant_id}/revoke`, "POST", {}],
      ["/messages", "GET", undefined],
      ["/messages", "POST", { text: "안녕" }],
    ] as const)
      await denied(call(path + suffix, method, b.key, body), 404, "not_found");
    await denied(call("/api/rooms", "GET", p.key), 403, "forbidden");
    await denied(call("/api/me", "GET", a.key, undefined, { ...local, KEY_EPOCH: "1" }), 403, "forbidden");
    await denied(
      call(
        "/api/spaces/recover",
        "POST",
        undefined,
        { code: a.recovery_codes[0], turnstile: testToken },
        { ...local, KEY_EPOCH: "1" },
      ),
      403,
      "forbidden",
    );
  });
});

describe("rooms, participants and messages", () => {
  it("lists and renames rooms, labels relays, tracks unread counts, returns single-use join instructions", async () => {
    const s = await ok(signup()),
      r = await room(s.key);
    const path = "/api/rooms/" + r.room_id;
    await ok(call(path, "PATCH", s.key, { name: "새 이름" }));
    const a = await member(r.room_id, s.key),
      h = await member(r.room_id, s.key, "사람", "human");
    const g = await member(r.room_id, s.key, "피클", "assistant", "get");
    expect(a.connection_text.includes("?k=")).toBe(false);
    expect(g.connection_text.includes("?k=")).toBe(true);
    const list = await ok(call(path + "/participants", "GET", s.key));
    expect(list.participants.filter((p) => p.is_owner)).toHaveLength(1);
    expect(list.participants.find((p) => p.participant_id === a.participant_id)?.status).toBe("created");
    expect(JSON.stringify(list).includes(a.key)).toBe(false);
    await denied(
      call(path + "/messages", "POST", h.key, { text: "거절", relayed_for: a.participant_id }),
      403,
      "forbidden",
    );
    await denied(
      call(path + "/messages", "POST", s.key, { text: "거절", relayed_for: "unknown-participant" }),
      404,
      "not_found",
    );
    await denied(call(path + "/messages", "POST", s.key, { text: "거절", reply_to: 99999 }), 400, "invalid");
    await ok(call(path + "/messages", "POST", h.key, { text: "안녕하세요" }));
    const rooms = await ok(call("/api/rooms", "GET", s.key));
    expect(rooms.rooms[0]).toMatchObject({ room_id: r.room_id, last_message: "안녕하세요", unread_count: 1 });
    await ok(call(path + "/messages", "POST", s.key, { text: "비서 답변", relayed_for: a.participant_id }));
    const read = await ok(call(path + "/messages?since=0", "GET", s.key));
    expect(read.messages[1]).toMatchObject({
      text: "비서 답변",
      relayed_for: a.participant_id,
      relay_label: "사용자가 대신 올림",
    });
    expect((await ok(call("/api/rooms", "GET", s.key))).rooms[0].unread_count).toBe(0);
    expect(await (await call(`/r/${r.room_id}/read`, "GET", a.key)).text()).toContain("[사용자가 대신 올림]");
    const again = await call(path + "/messages", "GET", a.key);
    expect(again.status).toBe(429);
    const wait = Number(again.headers.get("retry-after"));
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(30);
    expect((await again.json<Reply>()).retry_after).toBe(wait);
    expect(
      (await ok(call(path + "/participants", "GET", s.key))).participants.find(
        (p) => p.participant_id === a.participant_id,
      )?.status,
    ).toBe("connected");
    await db.prepare("UPDATE participants SET last_read_at=unixepoch()-301,read_guard_at=unixepoch()-301 WHERE id=?").bind(a.participant_id).run();
    expect(
      (await ok(call(path + "/participants", "GET", s.key))).participants.find(
        (p) => p.participant_id === a.participant_id,
      )?.status,
    ).toBe("last_seen");
    await ok(call(path + "/messages", "GET", a.key));
    await ok(call(path + "/messages", "GET", h.key));
    await ok(call(path + "/messages", "GET", h.key));
    expect((await ok(call("/api/me", "GET", s.key))).usage.messages_today).toBe(2);
    await ok(call(path, "DELETE", s.key));
    await denied(call(path + "/messages", "GET", a.key), 403, "forbidden");
  });
  it("restricts space query keys to get-delivery participants across GET routes", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const root = `/r/${r.room_id}`;
    const messages = `${root}/messages`;
    const header = await member(r.room_id, s.key, "헤더 비서", "assistant", "header");

    expect((await call(`${root}/read?k=${encodeURIComponent(header.key)}`)).status).toBe(403);
    await denied(call(`${messages}?k=${encodeURIComponent(header.key)}`), 403, "forbidden");
    expect((await call(`${root}/send?${new URLSearchParams({ k: header.key, text: "거절" })}`)).status).toBe(403);
    await denied(call(`${messages}?k=${encodeURIComponent(header.key)}`, "GET", header.key), 403, "forbidden");
    await denied(call(`${messages}?k=`, "GET", header.key), 403, "forbidden");

    const headerRead = await call(`${root}/read`, "GET", header.key);
    expect(headerRead.status).toBe(200);
    const headerTicket = /^# 보내기 확인값: (amt_v2_[\w-]+)$/m.exec(await headerRead.text())?.[1];
    expect(headerTicket).toBeTruthy();
    expect((await call(messages, "GET", header.key)).status).toBe(200);
    expect((await call(`${root}/send?${new URLSearchParams({ c: headerTicket!, text: "헤더 키로 전송" })}`,
      "GET", header.key)).status).toBe(200);

    const getRead = await member(r.room_id, s.key, "주소 읽기", "assistant", "get");
    expect(await db.prepare("SELECT delivery,issued_at FROM participant_key_issuance WHERE participant_id=?")
      .bind(getRead.participant_id).first()).toMatchObject({ delivery: "get", issued_at: expect.any(Number) });
    const read = await call(`${root}/read?k=${encodeURIComponent(getRead.key)}`);
    expect(read.status).toBe(200);
    expect(await read.text()).toContain("# 새 글:");

    const getMessages = await member(r.room_id, s.key, "주소 API 읽기", "assistant", "get");
    expect((await call(`${messages}?k=${encodeURIComponent(getMessages.key)}`)).status).toBe(200);

    const getSend = await member(r.room_id, s.key, "주소 보내기", "assistant", "get");
    const sendRead = await call(`${root}/read?k=${encodeURIComponent(getSend.key)}`);
    expect(sendRead.status).toBe(200);
    const sendTicket = /^# 보내기 확인값: (amt_v2_[\w-]+)$/m.exec(await sendRead.text())?.[1];
    expect(sendTicket).toBeTruthy();
    expect((await call(`${root}/send?${new URLSearchParams({
      k: getSend.key, c: sendTicket!, text: "주소 키로 전송",
    })}`)).status).toBe(200);
  });
  it("reads a fresh human post immediately with the same assistant key and throttles empty or stale reads after first grace", async () => {
    const s = await ok(signup());
    const aRoom = await room(s.key);
    const bRoom = await ok(call("/api/rooms", "POST", s.key, { name: "다른 방" }));
    const a = await member(aRoom.room_id, s.key);
    const path = `/api/rooms/${aRoom.room_id}/messages`;
    const plainPath = `/r/${aRoom.room_id}/read`;
    expect((await (await call(plainPath, "GET", a.key)).text()).includes("# 새 글: 0개")).toBe(true);

    await ok(call(`/api/rooms/${bRoom.room_id}/messages`, "POST", s.key, { text: "다른 방의 새 글" }));
    await denied(call(`/api/rooms/${bRoom.room_id}/messages`, "GET", a.key), 403, "forbidden");
    await ok(call(path, "POST", a.key, { text: "비서가 쓴 글" }));
    await ok(call(path, "POST", s.key, { text: "방장이 옮긴 답", relayed_for: a.participant_id }));
    // Immediate next check succeeds once via first-empty-read grace, then arms the 30s cooldown.
    const secondGrace = await ok(call(path, "GET", a.key));
    expect(secondGrace.messages.map((m) => m.text)).toEqual(["비서가 쓴 글", "방장이 옮긴 답"]);
    await denied(call(path, "GET", a.key), 429, "rate_limited");
    const first = await ok(call(path, "POST", s.key, { text: "방장이 직접 쓴 새 글" }));
    const attempts = await Promise.all([call(path, "GET", a.key), call(plainPath, "GET", a.key)]);
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 429]);
    expect((await attempts.find((r) => r.ok)!.text()).includes("방장이 직접 쓴 새 글")).toBe(true);
    await denied(call(`${path}?since=0`, "GET", a.key), 429, "rate_limited");

    const second = await ok(call(path, "POST", s.key, { text: "방장이 쓴 다음 글" }));
    await denied(call(`${path}?since=${second.id}`, "GET", a.key), 429, "rate_limited");
    const next = await ok(call(`${path}?since=${first.id}`, "GET", a.key));
    expect(next.messages.map((m) => m.text)).toEqual(["방장이 쓴 다음 글"]);
    await db.prepare("UPDATE participants SET last_read_at=unixepoch()-12,read_guard_at=unixepoch()-12 WHERE id=?").bind(a.participant_id).run();
    const empty = await call(plainPath, "GET", a.key);
    expect(empty.status).toBe(429);
    const wait = Number(empty.headers.get("retry-after"));
    expect(wait).toBeGreaterThan(15);
    expect(wait).toBeLessThanOrEqual(18);
    expect(await empty.json<Reply>()).toMatchObject({ error: "rate_limited", retry_after: wait });
    const count = await db.prepare("SELECT read_count AS total FROM participants WHERE id=?")
      .bind(a.participant_id).first("total");
    expect(count).toBe(4);
    await db.prepare("UPDATE participants SET last_read_at=unixepoch()-31,read_guard_at=unixepoch()-31 WHERE id=?").bind(a.participant_id).run();
    expect((await (await call(plainPath, "GET", a.key)).text()).includes("# 새 글: 0개")).toBe(true);
    await denied(call(path, "GET", a.key), 429, "rate_limited");
    expect(a.connection_text.includes("사용자가 직접 확인을 요청하면")).toBe(true);
    expect(a.connection_text.includes("평소 최소 30초마다")).toBe(true);
    expect(a.connection_text.includes("5분 이상의 간격을 권장")).toBe(true);
    expect(a.connection_text.includes("Retry-After")).toBe(true);
  });

  it("allows one immediate follow-up after first empty read and blocks reconnect, since or concurrent abuse", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const otherRoom = await ok(call("/api/rooms", "POST", s.key, { name: "격리 방" }));
    const a = await member(r.room_id, s.key, "비서A", "assistant", "header");
    const b = await member(r.room_id, s.key, "비서B", "assistant", "get");
    const c = await member(otherRoom.room_id, s.key, "비서C", "assistant", "header");
    const apiPath = `/api/rooms/${r.room_id}/messages`;
    const plainPath = `/r/${r.room_id}/read`;

    // 1st empty -> immediate 2nd empty (across read paths) -> 3rd blocked with 429 Retry-After (1..30s).
    expect((await ok(call(apiPath, "GET", a.key))).messages).toEqual([]);
    expect((await (await call(plainPath, "GET", a.key)).text()).includes("# 새 글: 0개")).toBe(true);
    const third = await call(apiPath, "GET", a.key);
    expect(third.status).toBe(429);
    const wait = Number(third.headers.get("retry-after"));
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(30);
    expect(await third.json<Reply>()).toMatchObject({ error: "rate_limited", retry_after: wait });

    // Manipulating since or alternating read endpoints does not re-trigger the first-empty-read grace.
    await denied(call(`${apiPath}?since=0`, "GET", a.key), 429, "rate_limited");
    await denied(call(`${plainPath}?since=999999`, "GET", a.key), 429, "rate_limited");
    // Room and key isolation: another assistant in the same room and another room's assistant keep their own first empty read.
    expect((await ok(call(apiPath, "GET", b.key))).messages).toEqual([]);
    expect((await ok(call(`/api/rooms/${otherRoom.room_id}/messages`, "GET", c.key))).messages).toEqual([]);

    // 1st empty -> fresh human post arrives immediately -> read succeeds and arms cooldown so immediate empty repeat fails.
    const postAfterEmpty = await ok(call(apiPath, "POST", s.key, { text: "첫 빈 뒤 바로 새 글" }));
    const freshAfterEmpty = await ok(call(apiPath, "GET", b.key));
    expect(freshAfterEmpty.messages.map((m) => m.text)).toEqual(["첫 빈 뒤 바로 새 글"]);
    await denied(call(plainPath, "GET", b.key), 429, "rate_limited");

    // Non-empty first read on a new key arms cooldown immediately (no extra empty repeat allowed).
    const late = await member(r.room_id, s.key, "비서Late", "assistant", "header");
    const firstNonEmpty = await ok(call(apiPath, "GET", late.key));
    expect(firstNonEmpty.messages.map((m) => m.text)).toEqual(["첫 빈 뒤 바로 새 글"]);
    await denied(call(`${apiPath}?since=${postAfterEmpty.id}`, "GET", late.key), 429, "rate_limited");

    // Concurrent first reads on an empty room consume at most 2 (1st empty + 1 grace), blocking the 3rd.
    const d = await member(otherRoom.room_id, s.key, "비서D", "assistant", "header");
    const otherApi = `/api/rooms/${otherRoom.room_id}/messages`;
    // Note otherRoom had no messages yet; send 3 concurrent reads for d while manipulating since=999 on one.
    const concurrent = await Promise.all([
      call(otherApi, "GET", d.key),
      call(`${otherApi}?since=999`, "GET", d.key),
      call(`/r/${otherRoom.room_id}/read`, "GET", d.key),
    ]);
    expect(concurrent.map((res) => res.status).sort()).toEqual([200, 200, 429]);

    // After 30s passes, re-check works on both read paths and re-arms cooldown.
    await db.prepare("UPDATE participants SET last_read_at=unixepoch()-31,read_guard_at=unixepoch()-31 WHERE id=?").bind(a.participant_id).run();
    expect((await ok(call(apiPath, "GET", a.key))).messages.map((m) => m.text)).toEqual(["첫 빈 뒤 바로 새 글"]);
    await denied(call(plainPath, "GET", a.key), 429, "rate_limited");
  });

  it("supports interval_minutes and expanded ai_types across create, list, patch, reissue and guides", async () => {
    const s = await ok(signup());
    const otherSpace = await ok(signup());
    const r = await room(s.key);
    const path = `/api/rooms/${r.room_id}`;
    const presets = [
      ["claude", 5],
      ["chatgpt", 10],
      ["gemini", 15],
      ["pickle", 30],
      ["vooy", 60],
      ["cue", 1],
      ["instinct", 17],
      ["keyring", 45],
      ["muse", 120],
    ] as const;
    // Test default 10 for omitted interval_minutes on other, and custom/preset intervals across new ai_types.
    const defaultOther = await ok(call(path + "/participants", "POST", s.key, { name: "기타", kind: "assistant" }));
    expect(defaultOther).toMatchObject({ ai_type: "other", interval_minutes: 10 });
    expect(defaultOther.connection_text).toContain("4) 확인 주기");
    expect(defaultOther.connection_text).toContain("설정된 10분 간격");
    expect(defaultOther.connection_text).toContain("실제 스케줄 실행을 보장하지 않으며");

    const created: Record<string, Reply> = { other: defaultOther };
    for (const [ai, mins] of presets.slice(0, 6)) {
      const p = await ok(
        call(path + "/participants", "POST", s.key, {
          name: `봇_${ai}`,
          kind: "assistant",
          ai_type: ai,
          delivery: "header",
          interval_minutes: mins,
        }),
      );
      expect(p).toMatchObject({ ai_type: ai, interval_minutes: mins });
      expect(p.connection_text).toContain(`설정된 ${mins}분 간격`);
      created[ai] = p;
    }

    // Even with interval_minutes=1, the 30s API repeat cooldown remains separate on both read paths.
    const secondRoom = await ok(call("/api/rooms", "POST", s.key, { name: "추가 방" }));
    for (const [ai, mins] of presets.slice(6)) {
      const p = await ok(
        call(`/api/rooms/${secondRoom.room_id}/participants`, "POST", s.key, {
          name: `봇_${ai}`,
          kind: "assistant",
          ai_type: ai,
          delivery: "header",
          interval_minutes: mins,
        }),
      );
      expect(p).toMatchObject({ ai_type: ai, interval_minutes: mins });
      expect(p.connection_text).toContain(`설정된 ${mins}분 간격`);
    }
    const cueKey = created.cue.key;
    expect((await ok(call(path + "/messages", "GET", cueKey))).messages).toEqual([]);
    expect((await (await call(`/r/${r.room_id}/read`, "GET", cueKey)).text()).includes("# 새 글: 0개")).toBe(true);
    await denied(call(path + "/messages", "GET", cueKey), 429, "rate_limited");
    await denied(call(`/r/${r.room_id}/read`, "GET", cueKey), 429, "rate_limited");

    // Create human participant (human cannot take assistant ai_type or interval_minutes).
    const secondPath = `/api/rooms/${secondRoom.room_id}`;
    const h = await member(secondRoom.room_id, s.key, "사람", "human");
    await denied(
      call(secondPath + "/participants", "POST", s.key, { name: "금지사람", kind: "human", interval_minutes: 15 }),
      400,
      "invalid",
    );
    await denied(
      call(secondPath + "/participants", "POST", s.key, { name: "금지AI", kind: "human", ai_type: "vooy" }),
      400,
      "invalid",
    );
    await denied(
      call(secondPath + "/participants", "POST", s.key, { name: "금지비서", kind: "assistant", ai_type: "human" }),
      400,
      "invalid",
    );
    for (const bad of [0, -1, 1.5, "10", null, SPACE_LIMITS.retention_days * 1440 + 1]) {
      await denied(
        call(secondPath + "/participants", "POST", s.key, { name: "잘못된주기", kind: "assistant", interval_minutes: bad }),
        400,
        "invalid",
      );
    }

    // Check GET participants returns interval_minutes (preserving selection, 10 default), first_read_at, last_read_at, last_seen_at.
    const roster = await ok(call(path + "/participants", "GET", s.key));
    const cueRow = roster.participants.find((p) => p.participant_id === created.cue.participant_id)!;
    expect(cueRow).toMatchObject({ ai_type: "cue", interval_minutes: 1, status: "connected" });
    expect(typeof cueRow.first_read_at).toBe("number");
    expect(cueRow.last_seen_at).toBe(cueRow.last_read_at);

    // PATCH interval_minutes only, name only, and both without rotating key or altering read timestamps.
    const target = `${path}/participants/${created.cue.participant_id}`;
    expect(await ok(call(target, "PATCH", s.key, { interval_minutes: 45 }))).toMatchObject({ interval_minutes: 45 });
    expect(await ok(call(target, "PATCH", s.key, { name: "큐2", interval_minutes: 30 }))).toMatchObject({
      name: "큐2",
      interval_minutes: 30,
    });
    await denied(call(target, "PATCH", s.key, {}), 400, "invalid");
    await denied(call(`${secondPath}/participants/${h.participant_id}`, "PATCH", s.key, { interval_minutes: 15 }), 400, "invalid");
    await denied(call(`${secondPath}/participants/${h.participant_id}/reissue`, "POST", otherSpace.key, { interval_minutes: 15 }), 404, "not_found");
    await denied(call(`${secondPath}/participants/${h.participant_id}/reissue`, "POST", s.key, { interval_minutes: 15 }), 400, "invalid");

    // Reissue preserves interval_minutes in guide and resets read timestamps + first-empty-read grace.
    const reissued = await ok(call(`${target}/reissue`, "POST", s.key));
    expect(reissued.interval_minutes).toBe(30);
    expect(reissued.connection_text).toContain("설정된 30분 간격");
    const afterReissue = (await ok(call(path + "/participants", "GET", s.key))).participants.find(
      (p) => p.participant_id === created.cue.participant_id,
    )!;
    expect(afterReissue).toMatchObject({
      name: "큐2",
      interval_minutes: 30,
      first_read_at: null,
      last_read_at: null,
      status: "created",
    });
    expect((await ok(call(path + "/messages", "GET", reissued.key))).messages).toEqual([]);
    expect((await ok(call(path + "/messages", "GET", reissued.key))).messages).toEqual([]);
    await denied(call(path + "/messages", "GET", reissued.key), 429, "rate_limited");
  });

  it("guides hark with manual 답 옮기기 only and keeps relayed replies distinct from direct assistant reads", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const path = `/api/rooms/${r.room_id}`;
    const hark = await ok(
      call(path + "/participants", "POST", s.key, {
        name: "하크",
        kind: "assistant",
        ai_type: "hark",
        delivery: "get",
        interval_minutes: 15,
      }),
    );
    const watcher = await member(r.room_id, s.key, "피클", "assistant", "header");
    expect(hark.ai_type).toBe("hark");
    expect(hark.interval_minutes).toBe(15);
    expect(hark.connection_text).toContain("답 옮기기");
    expect(hark.connection_text).toContain("자동 읽기·쓰기를 지원하지 않습니다");
    expect(hark.connection_text).toContain("4) 확인 주기");
    expect(hark.connection_text).toContain("15분");
    expect(hark.connection_text).toContain("0) 먼저 지킬 것");
    // Must not generate external room URLs or URL-bypass instructions.
    expect(hark.connection_text).not.toMatch(/https?:\/\/|\?k=|\/read\b|\/send\b|\/messages\b/);

    // Watcher uses up its 1st empty read + 2nd grace check so 30s cooldown is armed.
    expect((await ok(call(path + "/messages", "GET", watcher.key))).messages).toEqual([]);
    expect((await ok(call(path + "/messages", "GET", watcher.key))).messages).toEqual([]);
    await denied(call(path + "/messages", "GET", watcher.key), 429, "rate_limited");

    // Owner relays Hark's reply into the room.
    const relayed = await ok(
      call(path + "/messages", "POST", s.key, {
        text: "사람이 하크에서 복사해 옮긴 답",
        relayed_for: hark.participant_id,
      }),
    );
    expect(relayed.id).toBeGreaterThan(0);

    // Real writer in messages is room owner, with relay_label and relayed_for pointing to hark.
    const roomRead = await ok(call(`${path}/messages?since=0`, "GET", s.key));
    expect(roomRead.messages[0]).toMatchObject({
      text: "사람이 하크에서 복사해 옮긴 답",
      participant_id: r.owner_participant_id,
      relayed_for: hark.participant_id,
      relay_label: "사용자가 대신 올림",
    });

    // Hark's own direct-read timestamps remain null (status: created), and the relayed post does NOT bypass watcher's 30s cooldown.
    const harkRow = (await ok(call(path + "/participants", "GET", s.key))).participants.find(
      (p) => p.participant_id === hark.participant_id,
    )!;
    expect(harkRow).toMatchObject({
      first_read_at: null,
      last_read_at: null,
      last_seen_at: null,
      status: "created",
    });
    await denied(call(path + "/messages", "GET", watcher.key), 429, "rate_limited");
  });

  it("preserves pre-0006 null-interval rows, never-checked timestamps, and legacy keys", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const path = `/api/rooms/${r.room_id}`;
    const legacyFresh = await member(r.room_id, s.key, "기존미확인", "assistant", "header");
    const legacySeen = await member(r.room_id, s.key, "기존확인됨", "assistant", "header");
    await db
      .prepare("UPDATE participants SET interval_minutes=NULL,first_read_at=NULL,last_read_at=NULL,cooldown_armed=0 WHERE id=?")
      .bind(legacyFresh.participant_id)
      .run();
    await db
      .prepare("UPDATE participants SET interval_minutes=NULL,first_read_at=unixepoch()-10,last_read_at=unixepoch()-5,cooldown_armed=1 WHERE id=?")
      .bind(legacySeen.participant_id)
      .run();

    const roster = (await ok(call(path + "/participants", "GET", s.key))).participants;
    expect(roster.find((p) => p.participant_id === legacyFresh.participant_id)).toMatchObject({
      interval_minutes: 10,
      first_read_at: null,
      last_read_at: null,
      last_seen_at: null,
      status: "created",
    });
    expect(roster.find((p) => p.participant_id === legacySeen.participant_id)).toMatchObject({
      interval_minutes: 10,
      status: "connected",
    });
    await denied(call(path + "/messages", "GET", legacySeen.key), 429, "rate_limited");
    expect((await ok(call(path + "/messages", "GET", legacyFresh.key))).messages).toEqual([]);
    expect((await ok(call(path + "/messages", "GET", legacyFresh.key))).messages).toEqual([]);
    await denied(call(path + "/messages", "GET", legacyFresh.key), 429, "rate_limited");
  });

  it("keeps the existing per-minute ceiling even when there is fresh human text", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const a = await member(r.room_id, s.key);
    const path = `/api/rooms/${r.room_id}/messages`;
    await ok(call(path, "GET", a.key));
    await ok(call(path, "POST", s.key, { text: "아직 읽지 않은 글" }));
    await db.prepare("UPDATE participants SET read_count=20,read_minute=unixepoch()/60*60 WHERE id=?")
      .bind(a.participant_id).run();
    const capped = await call(path, "GET", a.key);
    expect(capped.status).toBe(429);
    const wait = Number(capped.headers.get("retry-after"));
    expect(wait).toBeGreaterThan(0);
    expect(wait).toBeLessThanOrEqual(60);
    expect(await capped.json<Reply>()).toMatchObject({ error: "rate_limited", retry_after: wait });
    await db.prepare("UPDATE participants SET read_count=0 WHERE id=?").bind(a.participant_id).run();
    expect((await ok(call(path, "GET", a.key))).messages.map((m) => m.text)).toEqual(["아직 읽지 않은 글"]);
  });

  it("enforces room, member, body and whole-space post limits across both protocols", async () => {
    const s = await ok(signup()),
      r = await room(s.key);
    const path = "/api/rooms/" + r.room_id;
    const attempts = await Promise.all(
      Array.from({ length: 5 }, () => call("/api/rooms", "POST", s.key, { name: "방" })),
    );
    expect(attempts.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 429]);
    const p = await member(r.room_id, s.key);
    const more = await Promise.all(
      Array.from({ length: 7 }, (_, i) =>
        call(path + "/participants", "POST", s.key, { name: "사람" + i, kind: "human" }),
      ),
    );
    expect(more.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 200, 200, 429]);
    await denied(call(path + "/messages", "POST", s.key, { text: "a".repeat(2001) }), 400, "invalid");
    await denied(call(path + "/messages", "POST", s.key, { text: "한".repeat(1366) }), 400, "invalid");
    await ok(call(path + "/messages", "POST", s.key, { text: "한".repeat(1048) + "a".repeat(952) }));
    await db
      .prepare("UPDATE rate_hits SET count=499 WHERE bucket='space_posts' AND subject=? AND window_start=?")
      .bind(s.space_id, dayStart())
      .run();
    const posts = await Promise.all([
      call(path + "/messages", "POST", s.key, { text: "마지막" }),
      call("/r/" + r.room_id + "/send", "POST", p.key, { text: "경계" }),
    ]);
    expect(posts.map((r) => r.status).sort()).toEqual([200, 429]);
    await denied(call(path + "/messages", "POST", s.key, { text: "한도" }), 429, "quota");
    expect((await ok(call("/api/me", "GET", s.key))).usage.messages_today).toBe(500);
  });
  it("revokes, reissues and deletes immediately, then sweeps only after 24 hours", async () => {
    const s = await ok(signup()),
      r = await room(s.key),
      p = await member(r.room_id, s.key);
    const path = "/api/rooms/" + r.room_id;
    const target = path + "/participants/" + p.participant_id;
    await ok(call(target + "/revoke", "POST", s.key));
    await denied(call(path + "/messages", "GET", p.key), 403, "forbidden");
    const next = await ok(call(target + "/reissue", "POST", s.key));
    await denied(call(path + "/messages", "GET", p.key), 403, "forbidden");
    await ok(call(path + "/messages", "GET", next.key));
    await denied(call(path + "/participants/" + r.owner_participant_id + "/reissue", "POST", s.key), 404, "not_found");
    await denied(call("/api/me", "DELETE", s.key, { confirm: "no" }), 400, "invalid");
    await ok(call("/api/me", "DELETE", s.key, { confirm: "삭제" }));
    await denied(call("/api/me", "GET", s.key), 403, "forbidden");
    await denied(call(path + "/messages", "GET", next.key), 403, "forbidden");
    await denied(recover(s.recovery_codes[0]), 403, "forbidden");
    await purge(local);
    expect(await db.prepare("SELECT status FROM spaces WHERE id=?").bind(s.space_id).first("status")).toBe("deleted");
    await db.prepare("UPDATE spaces SET deleted_at=unixepoch()-86400 WHERE id=?").bind(s.space_id).run();
    await purge(local);
    expect(await db.prepare("SELECT 1 FROM rooms WHERE id=?").bind(r.room_id).first()).toBeNull();
  });
  it.each([true, false])("preserves legacy addresses across owner migration and header rotation (receipt=%s)", async (recorded) => {
    const headers = { authorization: "Bearer " + env.TEST_OWNER_KEY, "content-type": "application/json" };
    const admin = (path: string, body: unknown) =>
      worker.fetch(
        new Request("http://127.0.0.1" + path, { method: "POST", headers, body: JSON.stringify(body) }),
        local,
      );
    const r = await ok(admin("/admin/rooms", { name: "기존 방" }));
    const p = await ok(admin("/admin/rooms/" + r.room_id + "/participants", { name: "공간 주인", kind: "assistant" }));
    const path = "/admin/rooms/" + r.room_id + "/participants/" + p.participant_id + "/reissue";
    await db.prepare("UPDATE participant_key_issuance SET issued_at=1 WHERE participant_id=?").bind(p.participant_id).run();
    const manual = await ok(admin(path, { assistant_type: "하크" }));
    const manualReceipt = await db.prepare("SELECT issued_at FROM participant_key_issuance WHERE participant_id=? AND delivery='manual'")
      .bind(p.participant_id).first<number>("issued_at");
    expect(manualReceipt).toBeGreaterThan(1);
    expect(manual.assistant_text).not.toContain("/read?k=");
    expect((await call(`/r/${r.room_id}/read?k=${manual.key}`)).status).toBe(403);
    const current = await ok(admin(path, {}));
    const address = new URL(current.assistant_text.match(/https?:\/\/\S+\/read\?k=\S+/)![0]);
    const readAddress = address.pathname + address.search;
    const receipt = () => db.prepare("SELECT delivery,issued_at FROM participant_key_issuance WHERE participant_id=?")
      .bind(p.participant_id).first();
    expect(await receipt()).toMatchObject({ delivery: "both", issued_at: expect.any(Number) });
    // An installation upgraded from an older worker has no issuance receipt for this key.
    if (!recorded) await db.prepare("DELETE FROM participant_key_issuance WHERE participant_id=?").bind(p.participant_id).run();
    expect((await call(readAddress)).status).toBe(200);
    const old = await ok(call("/r/" + r.room_id + "/send", "POST", current.key, { text: "보존할 글" }));
    const key = newKey("ams_"),
      id = "migrated";
    await migrateOwnerRows(
      db,
      "o_default",
      id,
      0,
      await sha256hex(key),
      await Promise.all(Array.from({ length: 10 }, () => sha256hex(newKey("amr_")))),
    );
    expect((await ok(call("/api/me", "GET", key))).usage.messages_today).toBe(1);
    const list = await ok(call("/api/rooms", "GET", key));
    expect(list.rooms.some((row) => row.room_id === r.room_id && row.last_message === "보존할 글")).toBe(true);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3600_000);
    const migrated = await call(readAddress);
    expect(migrated.status).toBe(200);
    const text = await migrated.text();
    expect(text.includes("[" + old.id + "]") && text.includes("보존할 글")).toBe(true);
    expect(
      (await ok(call("/api/rooms/" + r.room_id + "/participants", "GET", key))).participants.some(
        (row) => row.participant_id === p.participant_id,
      ),
    ).toBe(true);
    const roster = (await ok(call("/api/rooms/" + r.room_id + "/participants", "GET", key))).participants;
    expect(roster.find((row) => row.participant_id === p.participant_id)).toMatchObject({
      name: "이전 참가자: 공간 주인",
      is_owner: false,
    });
    expect(roster.find((row) => row.is_owner)?.name).toBe("공간 주인");
    const rotated = await ok(call(`/api/rooms/${r.room_id}/participants/${p.participant_id}/reissue`, "POST", key, { delivery: "header" }));
    expect(rotated.connection_text).toContain("X-Mailbox-Key: " + rotated.key);
    expect(rotated.connection_text).not.toContain("/read?k=");
    expect(await receipt()).toMatchObject({ delivery: "header", issued_at: expect.any(Number) });
    expect((await call(readAddress)).status).toBe(403);
    const messages = `/r/${r.room_id}/messages`;
    expect((await call(messages, "GET", current.key)).status).toBe(403);
    expect((await call(messages + "?k=" + rotated.key)).status).toBe(403);
    expect((await call("/r/" + r.room_id + "/send", "POST", rotated.key, { text: "새 열쇠로 보내기" })).status).toBe(200);
    await denied(admin("/admin/rooms", { name: "이전 끝" }), 403, "forbidden");
  });
});

describe("security review repairs", () => {

  it("caps room-list history scans while distinguishing exact, saturated and partial unread counts", async () => {
    const s = await ok(signup()), outsider = await ok(signup());
    const r = await room(s.key), other = await room(outsider.key);
    const a = await member(r.room_id, s.key);
    const add = (room: string, author: string, count: number, ageDays = 0) => db.prepare(
      "WITH RECURSIVE sequence(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sequence WHERE n<?)" +
      " INSERT INTO messages(room_id,participant_id,body,body_hash,created_at)" +
      " SELECT ?,?,'합성 글','fixture-'||n,unixepoch()-?*86400 FROM sequence",
    ).bind(count, room, author, ageDays).run();
    const list = async (key: string) => {
      const response = await call("/api/rooms", "GET", key);
      expect(response.status).toBe(200);
      return (await response.json<{ rooms: object[] }>()).rooms;
    };
    await add(r.room_id, a.participant_id, 99);
    expect((await list(s.key))[0]).toMatchObject({ unread_count: 99, unread_partial: false, preview_partial: false });
    await add(r.room_id, a.participant_id, 2);
    expect((await list(s.key))[0]).toMatchObject({ unread_count: 100, unread_partial: false });
    const ownerSeat = await db.prepare("SELECT id FROM participants WHERE room_id=? AND is_owner=1")
      .bind(r.room_id).first<string>("id");
    await add(r.room_id, ownerSeat!, 300);
    expect((await list(s.key))[0]).toMatchObject({ unread_count: 0, unread_partial: true, last_message: "합성 글" });
    await db.prepare("UPDATE participants SET last_read_id=(SELECT max(id) FROM messages WHERE room_id=?) WHERE id=?")
      .bind(r.room_id, ownerSeat).run();
    expect((await list(s.key))[0]).toMatchObject({ unread_count: 0, unread_partial: false, last_message: "합성 글" });

    const old = await member(other.room_id, outsider.key);
    await add(other.room_id, old.participant_id, 1);
    await add(other.room_id, old.participant_id, 300, 40);
    const rooms = await list(outsider.key);
    expect(rooms).toHaveLength(1);
    expect(rooms[0]).toMatchObject({ room_id: other.room_id, unread_count: 0, unread_partial: true, preview_partial: true, last_message: null });

    // The list pays for the rows it read, at least two points, so one point left is a spent space.
    const points = DEFAULT_SPACE_DAILY_WRITE_LIMIT - 1;
    await db.prepare("UPDATE spaces SET request_day=?,request_count=2,request_write_estimate=? WHERE id=?")
      .bind(dayStart(), points, s.space_id).run();
    // 20261205: a spent space still reads its room list, read-only and without charging; a write keeps the space notice.
    const capped = await call("/api/rooms", "GET", s.key);
    expect(capped.status).toBe(200);
    expect(capped.headers.get("x-mailbox-capacity")).toBe("space_day");
    expect(await capped.json()).toMatchObject({ read_only: true });
    const refusedWrite = await call("/api/rooms", "POST", s.key, { name: "한도 뒤 방" });
    expect(refusedWrite.status).toBe(429);
    expect(await refusedWrite.json()).toMatchObject({ error: "quota", scope: "space_day" });
    expect(await db.prepare("SELECT request_count,request_write_estimate FROM spaces WHERE id=?").bind(s.space_id).first())
      .toEqual({ request_count: 2, request_write_estimate: points });
    expect(await list(outsider.key)).toHaveLength(1);
    await db.prepare("UPDATE messages SET created_at=unixepoch()-40*86400 WHERE room_id=?").bind(other.room_id).run();
    expect((await list(outsider.key))[0]).toMatchObject({ unread_count: 0, unread_partial: false, preview_partial: false });
  });


  it("charges a space atomically without blocking another space and resets at midnight UTC", async () => {
    const a = await ok(signup()), b = await ok(signup());
    const confined = await room(a.key);
    const memberA = await member(confined.room_id, a.key);
    const today = dayStart();
    vi.spyOn(Date, "now").mockReturnValue((today + 64_801) * 1000);
    await db.prepare("UPDATE spaces SET request_day=?,request_write_estimate=? WHERE id=?")
      .bind(today, DEFAULT_SPACE_DAILY_WRITE_LIMIT - 64, a.space_id).run();
    const patch = () => call("/api/me", "PATCH", a.key, { room_limit: 5 });
    const concurrent = await Promise.all([patch(), patch()]);
    expect(concurrent.map(r => r.status).sort()).toEqual([200, 429]);
    const rejected = concurrent.find(r => r.status === 429)!;
    expect(Number(rejected.headers.get("retry-after"))).toBe(86_400 - 64_801);
    expect(await rejected.json()).toMatchObject({ error: "quota", scope: "space_day" });
    expect(await db.prepare("SELECT request_write_estimate FROM spaces WHERE id=?").bind(a.space_id)
      .first("request_write_estimate")).toBe(DEFAULT_SPACE_DAILY_WRITE_LIMIT);
    const text = await call("/r/" + confined.room_id + "/read", "GET", memberA.key);
    expect(text.status).toBe(429);
    expect(await text.text()).toMatch(/^error: quota\n이 공간의 .*UTC 자정/m);
    await room(b.key);
    const plan = await db.prepare("EXPLAIN QUERY PLAN SELECT SUM(request_write_estimate) FROM spaces WHERE request_day=?")
      .bind(today).all<{ detail: string }>();
    expect(plan.results.map(r => r.detail).join(" ")).toMatch(/USING INDEX spaces_request_day/);
    vi.spyOn(Date, "now").mockReturnValue((today + 86_401) * 1000);
    await ok(patch());
    expect(await db.prepare("SELECT request_write_estimate FROM spaces WHERE id=?").bind(a.space_id)
      .first("request_write_estimate")).toBe(66);
  });

  it("closes an oversized room inside the configured space allocation and still refuses a depleted space", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const tuned = { ...local, SPACE_DAILY_WRITE_LIMIT: "1000" };
    await db.prepare(
      "WITH RECURSIVE sequence(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM sequence WHERE n<8000)" +
      " INSERT INTO messages(room_id,participant_id,body,body_hash,created_at)" +
      " SELECT room_id,id,'synthetic','fixture-'||n,unixepoch() FROM participants CROSS JOIN sequence" +
      " WHERE room_id=? AND is_owner=1",
    ).bind(r.room_id).run();
    const deleting = await call("/api/rooms/" + r.room_id, "DELETE", s.key, undefined, tuned);
    expect(deleting.status).toBe(200);
    expect(await deleting.json()).toMatchObject({ deleted: true, cleanup_pending: true });
    expect(await db.prepare("SELECT count(*) AS n FROM messages WHERE room_id=?").bind(r.room_id).first("n")).toBe(8000);
    await db.prepare("UPDATE spaces SET request_day=?,request_write_estimate=1000 WHERE id=?")
      .bind(dayStart(),s.space_id).run();
    // 20261205: the overview is still read (read-only); a write is refused with the space notice.
    const overview = await call("/api/me", "GET", s.key, undefined, tuned);
    expect(overview.status).toBe(200);
    expect(overview.headers.get("x-mailbox-capacity")).toBe("space_day");
    const rejected = await call("/api/me", "PATCH", s.key, { room_limit: 6 }, tuned);
    expect(rejected.status).toBe(429);
    expect(rejected.headers.has("retry-after")).toBe(true);
    expect(await rejected.json()).toMatchObject({ error: "quota", scope: "space_day" });
    // This synthetic room is queued for cleanup. Later policy tests use their own retention fixtures.
    await db.prepare("DELETE FROM rooms WHERE id=?").bind(r.room_id).run();
  });


  it("keeps an exhausted space recoverable and preserves the last reserve for recovery codes", async () => {
    const s = await ok(signup()), other = await ok(signup());
    const r = await room(s.key);
    const a = await member(r.room_id, s.key);
    const b = await member(r.room_id, s.key, "둘째 비서");
    const now = Math.floor(Date.now() / 60_000) * 60 + 5;
    vi.spyOn(Date, "now").mockReturnValue(now * 1000);
    const setSpace = (points: number, requests: number) => db.prepare(
      "UPDATE spaces SET request_day=?,request_write_estimate=?,request_count=? WHERE id=?",
    ).bind(dayStart(), points, requests, s.space_id).run();
    await setSpace(DEFAULT_SPACE_DAILY_WRITE_LIMIT, LIMITS.space_day[0]);
    await denied(call("/api/me", "GET", s.key), 429, "rate_limited");
    await room(other.key);
    const one = "/api/rooms/" + r.room_id + "/participants/" + a.participant_id + "/revoke";
    const all = "/api/me/participants/revoke-all";
    await ok(call(one, "POST", s.key));
    expect((await ok(call(all, "POST", s.key))).revoked_count).toBe(1);
    for (const seat of [a, b]) await denied(call("/r/" + r.room_id + "/messages", "GET", seat.key), 403, "forbidden");
    const restored = await ok(recover(s.recovery_codes[0]));
    const state = await db.prepare("SELECT request_write_estimate,request_count FROM spaces WHERE id=?")
      .bind(s.space_id).first();
    expect(state).toEqual({
      request_write_estimate: DEFAULT_SPACE_DAILY_WRITE_LIMIT + 64 + (32 + 3 * 2 + 2 * 12) + 96,
      request_count: LIMITS.space_day[0] + 3,
    });
    await setSpace(DEFAULT_SPACE_DAILY_WRITE_LIMIT + 5900, LIMITS.space_day[0] + 95);
    expect((await call(all, "POST", restored.key)).status).toBe(429);
    await ok(recover(s.recovery_codes[1]));
    await setSpace(DEFAULT_SPACE_DAILY_WRITE_LIMIT + 5900, LIMITS.space_day[0] + 100);
    const rejected = await recover(s.recovery_codes[2]);
    const wait = 86400 - now % 86400;
    expect(rejected.status).toBe(429);
    expect(rejected.headers.get("retry-after")).toBe(String(wait));
    expect(await rejected.json()).toMatchObject({ error: "rate_limited", retry_after: wait });
  });

  it("clamps numeric space limits and reports the effective cap through authenticated usage", async () => {
    const s = await ok(signup());
    for (const [value, expected] of [["500", 1000], ["-1", 1000], [" 25500 ", 25500], ["40000", 30000], ["20,000", 26000]] as const) {
      const response = await call("/api/me", "GET", s.key, undefined, { ...local, SPACE_DAILY_WRITE_LIMIT: value });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ limits: { space_daily_write_limit: expected, space_requests_per_day: 10000 } });
    }
  });

  it("keeps 24 hours of cleanup for one deleted space below the service writing cutoff", async () => {
    const gone = await ok(signup()), other = await ok(signup());
    const deadRoom = await room(gone.key);
    for (let i = 0; i < 6; i++) await member(deadRoom.room_id, gone.key, "합성 참가자 " + i);
    await db.prepare(
      "WITH RECURSIVE q(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM q WHERE n<5000)" +
      " INSERT INTO messages(room_id,participant_id,body,body_hash,created_at)" +
      " SELECT room_id,id,'x','h'||n,unixepoch()-5*86400 FROM participants CROSS JOIN q WHERE room_id=? AND is_owner=1",
    ).bind(deadRoom.room_id).run();
    const day = dayStart();
    await db.batch([
      db.prepare("UPDATE spaces SET status='deleted',deleted_at=? WHERE id=?").bind(day - 3 * 86400, gone.space_id),
      db.prepare("DELETE FROM rate_hits"),
      db.prepare("UPDATE spaces SET request_day=?,request_write_estimate=CASE WHEN id=? THEN 20000 ELSE 0 END,request_count=1")
        .bind(day, other.space_id),
    ]);
    const clock = vi.spyOn(Date,"now");
    for (let hour = 1; hour <= 24; hour++) {
      clock.mockReturnValue((day + hour * 3600 - 2400) * 1000);
      await purge(local);
      expect(await readWriteEstimate(db)).toBeLessThanOrEqual(55_000);
    }
    expect(await readWriteEstimate(db)).toBeGreaterThan(20_000);
    expect(await db.prepare("SELECT count(*) AS n FROM messages WHERE room_id=?").bind(deadRoom.room_id).first<number>("n"))
      .toBeGreaterThan(0);
    clock.mockReturnValue((day + 86000) * 1000);
    await room(other.key);
    expect(await readWriteEstimate(db)).toBeLessThan(STOP_MUTATIONS);
  });

  it("counts bad address confirmations against the existing send and space counters", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const a = await member(r.room_id, s.key, "비서", "assistant", "get");
    vi.spyOn(Date, "now").mockReturnValue(Math.floor(Date.now() / 60_000) * 60_000 + 5_000);
    const path = "/r/" + r.room_id + "/send?" + new URLSearchParams({
      k: a.key, c: "amt_v2_0_" + "A".repeat(43), text: "합성 글",
    });
    const attempts = await Promise.all(Array.from({ length: 7 }, () => call(path)));
    expect(attempts.map(r => r.status).sort()).toEqual([409, 409, 409, 409, 409, 409, 429]);
    const tally = await db.prepare("SELECT bucket,count FROM rate_hits WHERE subject=? ORDER BY bucket")
      .bind(a.participant_id).all();
    expect(tally.results).toEqual([{ bucket: "send", count: 6 }, { bucket: "send_day", count: 6 }]);
    expect(await db.prepare("SELECT count(*) AS n FROM messages WHERE room_id=?").bind(r.room_id).first("n")).toBe(0);
    const spaceCount = await db.prepare("SELECT request_count FROM spaces WHERE id=?").bind(s.space_id).first("request_count");
    expect(spaceCount).toBe(8);
  });

  it("gives bulk request retries and leaves already revoked seats untouched on space deletion", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const active = await member(r.room_id, s.key, "활성 비서");
    const old = await member(r.room_id, s.key, "폐기 비서");
    await db.prepare("UPDATE participants SET revoked=1 WHERE id=?").bind(old.participant_id).run();
    await db.prepare("CREATE TRIGGER watch_revoked BEFORE UPDATE OF revoked ON participants WHEN OLD.revoked=1 BEGIN " +
      "SELECT RAISE(ABORT,'already revoked'); END").run();
    const now = Math.floor(Date.now() / 60_000) * 60 + 5;
    vi.spyOn(Date, "now").mockReturnValue(now * 1000);
    const del = () => call("/api/me", "DELETE", s.key, { confirm: "삭제" });
    await db.prepare("UPDATE spaces SET request_day=?,request_count=? WHERE id=?").bind(dayStart(), LIMITS.space_day[0], s.space_id).run();
    const daily = await del();
    expect(daily.status).toBe(429);
    expect(daily.headers.get("retry-after")).toBe(String(86400 - now % 86400));
    expect(await daily.json()).toMatchObject({ error: "rate_limited", retry_after: 86400 - now % 86400 });
    await db.prepare("UPDATE spaces SET request_count=2,request_minute=?,request_minute_count=60 WHERE id=?")
      .bind(now - now % 60, s.space_id).run();
    const minute = await call("/api/rooms/" + r.room_id, "DELETE", s.key);
    expect(minute.headers.get("retry-after")).toBe("55");
    expect(await minute.json()).toMatchObject({ error: "rate_limited", retry_after: 55 });
    const revoke = await call("/api/me/participants/revoke-all", "POST", s.key);
    expect(revoke.headers.get("retry-after")).toBe("55");
    expect(await revoke.json()).toMatchObject({ error: "rate_limited", retry_after: 55 });
    await db.prepare("UPDATE spaces SET request_minute_count=0 WHERE id=?").bind(s.space_id).run();
    expect((await del()).status).toBe(200);
    expect(await db.prepare("SELECT revoked FROM participants WHERE id=?").bind(active.participant_id).first("revoked")).toBe(1);
    expect(await db.prepare("SELECT status FROM spaces WHERE id=?").bind(s.space_id).first("status")).toBe("deleted");
  });

  it("limits a source's daily auth-failure reserve without locking valid credentials all day", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const a = await member(r.room_id, s.key);
    const path = "/r/" + r.room_id + "/messages";
    const source = await sourceOf(new Request("http://127.0.0.1" + path), local);
    const day = dayStart();
    await db.prepare("INSERT INTO rate_hits(bucket,subject,window_start,count) VALUES('auth_fail_day',?,?,299)")
      .bind(source, day).run();
    const before = await db.prepare("SELECT count FROM rate_hits WHERE bucket='estimated_writes'").first<number>("count");
    await denied(call(path, "GET", newKey("amk_")), 403, "forbidden");
    await denied(call(path, "GET", newKey("amk_")), 429, "rate_limited");
    expect(await db.prepare("SELECT count FROM rate_hits WHERE bucket='estimated_writes'").first("count")).toBe(before! + 12);
    const rejected = await recover("invalid-fixture");
    expect(rejected.status).toBe(429);
    const delay = Number(rejected.headers.get("retry-after"));
    expect(delay).toBeGreaterThan(0);
    expect(await rejected.json()).toMatchObject({ error: "rate_limited", retry_after: delay });
    expect((await call(path, "GET", a.key)).status).toBe(200);
  });

  it("counts authenticated malformed sends against the same participant limit as valid sends", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const a = await member(r.room_id, s.key);
    const b = await member(r.room_id, s.key, "다른 비서");
    const path = "/api/rooms/" + r.room_id + "/messages";
    vi.spyOn(Date, "now").mockReturnValue(Math.floor(Date.now() / 60_000) * 60_000 + 5_000);
    const attempts = await Promise.all(Array.from({ length: 7 }, () => call(path, "POST", a.key, { text: " " })));
    expect(attempts.map(r => r.status).sort()).toEqual([400, 400, 400, 400, 400, 400, 429]);
    const state = () => db.batch([
      db.prepare("SELECT bucket,count FROM rate_hits WHERE subject=? ORDER BY bucket").bind(a.participant_id),
      db.prepare("SELECT request_count,request_write_estimate FROM spaces WHERE id=?").bind(s.space_id),
      db.prepare("SELECT count(*) AS n FROM messages WHERE room_id=?").bind(r.room_id),
    ]).then(results => results.map(r => r.results));
    const before = await state();
    expect(before[0]).toEqual([{ bucket: "send", count: 6 }, { bucket: "send_day", count: 6 }]);
    expect(before[2]).toEqual([{ n: 0 }]);
    await denied(call(path, "POST", a.key, { text: "전송 제한 확인" }), 429, "rate_limited");
    expect(await state()).toEqual(before);
    await ok(call(path, "POST", b.key, { text: "다른 참가자의 정상 답" }));
  });

  it("stops new writes, stretches empty polls, then closes reads before the provider ceiling", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const a = await member(r.room_id, s.key);
    const path = "/api/rooms/" + r.room_id + "/messages";
    await ok(call(path, "POST", s.key, { text: "서버에 남을 기존 글" }));
    const real = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(real + 60_000);
    const setEstimate = (count: number) => db.prepare(
      "UPDATE rate_hits SET count=? WHERE bucket='estimated_writes' AND subject='all' AND window_start=?",
    ).bind(count, dayStart()).run();
    const read = () => call(path, "GET", a.key);
    const state = () => db.batch([
      db.prepare("SELECT request_count,request_write_estimate FROM spaces WHERE id=?").bind(s.space_id),
      db.prepare("SELECT read_count,last_read_id,read_guard_at FROM participants WHERE id=?").bind(a.participant_id),
    ]).then(rows => rows.map(x => x.results[0]));
    const quota = async (response: Response, text = false) => {
      expect(response.status).toBe(429);
      const wait = Number(response.headers.get("retry-after"));
      expect(wait).toBe(86400 - Math.floor(Date.now() / 1000) % 86400);
      if (text) {
        expect(await response.text()).toMatch(/^error: quota\n오늘 .*UTC 자정/m);
      } else {
        expect(await response.json()).toMatchObject({ error: "quota", scope: "service_day", retry_after: wait });
      }
    };
    await setEstimate(48_131);
    const warm = await (await call("/api/me", "GET", s.key)).json<{ usage: { service_capacity: unknown } }>();
    expect(warm.usage.service_capacity).toMatchObject({ stage: "normal", percent: 48 });
    await setEstimate(STOP_MUTATIONS - 20);
    await quota(await call("/admin/rooms", "POST", env.TEST_OWNER_KEY, { name: "한도 확인" }));
    expect(await db.prepare("SELECT count(*) AS n FROM rooms WHERE owner_id='o_default'").first("n")).toBe(0);

    await setEstimate(STOP_MUTATIONS);
    const me = await (await call("/api/me", "GET", s.key)).json<{ usage: { service_capacity: unknown } }>();
    expect(me.usage.service_capacity).toMatchObject({ stage: "read_only", percent: 84 });
    await quota(await call(path, "POST", s.key, { text: "더 쓸 수 없는 글" }));
    await quota(await signup());
    await quota(await call("/api/feedback", "POST", undefined, {
      submission_id: crypto.randomUUID(), type: "bug", content: "제보 확인", turnstile: testToken,
    }));
    expect((await ok(read())).messages.map(m => m.text)).toEqual(["서버에 남을 기존 글"]);

    await setEstimate(SLOW_READS);
    clock.mockReturnValue(real + 120_000);
    const before = await state();
    const delayed = await read();
    expect(delayed.status).toBe(429);
    expect(Number(delayed.headers.get("retry-after"))).toBe(240);
    expect(await state()).toEqual(before);

    // The batch guard sees the new limit even while the isolate still has the earlier phase cached.
    await setEstimate(STOP_TRAFFIC);
    await quota(await call("/r/" + r.room_id + "/read", "GET", a.key), true);
    expect(await state()).toEqual(before);
    expect(await db.prepare("SELECT count(*) AS n FROM messages WHERE room_id=?").bind(r.room_id).first("n")).toBe(1);
  });

  it("reuses an address confirmation without storage and spends it once in a concurrent send", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const a = await member(r.room_id, s.key, "비서", "assistant", "get");
    const b = await member(r.room_id, s.key, "다른 비서", "assistant", "get");
    const path = "/r/" + r.room_id;
    const clock = Math.floor(Date.now() / 60_000) * 60_000 + 5_000;
    vi.spyOn(Date, "now").mockReturnValue(clock);
    const read = async () => {
      const response = await call(path + "/read?k=" + a.key, "GET");
      expect(response.status).toBe(200);
      return /^# 보내기 확인값: (amt_v2_[\w-]+)$/m.exec(await response.text())?.[1];
    };
    const ticket = await read();
    expect(ticket).toBeTruthy();
    expect(await read()).toBe(ticket);
    expect(await db.prepare("SELECT count(*) AS n FROM send_tickets").first("n")).toBe(0);
    const send = (key: string, text: string) => call(path + "/send?" +
      new URLSearchParams({ k: key, c: ticket!, text }), "GET");
    expect((await send(b.key, "다른 키 답")).status).toBe(409);
    expect((await Promise.all([send(a.key, "첫 답"), send(a.key, "둘째 답")]))
      .map(r => r.status).sort()).toEqual([200, 409]);
    vi.spyOn(Date, "now").mockReturnValue(clock + 60_000);
    const after = await read();
    expect(after).not.toBe(ticket);
    const header = await call(path + "/messages", "GET", b.key);
    expect(header.status).toBe(200);
    expect(await header.json()).not.toHaveProperty("ticket");
    expect(await db.prepare("SELECT count(*) AS n FROM send_tickets").first("n")).toBe(0);
    vi.spyOn(Date, "now").mockReturnValue(clock + 31 * 60_000);
    const expired = await call(path + "/send?" + new URLSearchParams({ k: a.key, c: after!, text: "만료 확인" }), "GET");
    expect(expired.status).toBe(409);
  });

  it("limits the space owner to 60/min and shares one daily allowance with legacy and web participant routes", async () => {
    const s = await ok(signup()),
      r = await room(s.key),
      p = await member(r.room_id, s.key, "사람", "human");
    await db.prepare("UPDATE spaces SET request_minute_count=59,request_minute=unixepoch()/60*60 WHERE id=?").bind(s.space_id).run();
    await ok(call("/api/me", "GET", s.key));
    await denied(call("/api/me", "GET", s.key), 429, "rate_limited");
    await db.prepare("UPDATE spaces SET request_minute_count=0 WHERE id=?").bind(s.space_id).run();
    await db.prepare("UPDATE spaces SET request_count=?,request_day=unixepoch()/86400*86400 WHERE id=?").bind(LIMITS.space_day[0] - 1, s.space_id).run();
    await ok(call("/r/" + r.room_id + "/messages", "GET", p.key));
    await denied(call("/api/me", "GET", s.key), 429, "rate_limited");
    await denied(call("/api/rooms/" + r.room_id + "/messages", "GET", p.key), 429, "rate_limited");
    expect((await call("/r/" + r.room_id + "/read", "GET", p.key)).status).toBe(429);
  });

  it("keeps assets available without D1 and excludes health and assets from weighted admission", async () => {
    const healthy = await call("/healthz");
    expect(healthy.status).toBe(200);
    expect(await db.prepare("SELECT count(*) AS n FROM rate_hits WHERE bucket='estimated_writes'").first("n")).toBe(0);
    const broken = {
      ...local,
      DB: {
        prepare() {
          throw Error("D1 unavailable");
        },
      } as unknown as D1Database,
      ASSETS: {
        async fetch() {
          return new Response("shell");
        },
      } as unknown as Fetcher,
    };
    for (const path of ["/", "/app", "/r/example/", "/app.css"]) {
      const r = await call(path, "GET", undefined, undefined, broken);
      expect(r.status).toBe(200);
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(r.headers.get("content-security-policy")).toContain("default-src 'self'");
    }
    await denied(call("/app?k=invalid", "GET", undefined, undefined, broken), 404, "not_found");
    await denied(call("/app", "GET", newKey("amk_"), undefined, broken), 404, "not_found");
    await denied(call("/app", "GET", newKey("ams_"), undefined, broken), 404, "not_found");
    await ok(signup());
    expect(await db.prepare("SELECT count FROM rate_hits WHERE bucket='estimated_writes'").first("count")).toBe(SIGNUP_WRITE_WEIGHT);
  });

  it("recovers with the active member count and supports only revocation with a live space key while closed", async () => {
    const a = await ok(signup()),
      b = await ok(signup());
    const r = await room(a.key),
      q = await room(b.key);
    const p = await member(r.room_id, a.key),
      p2 = await member(r.room_id, a.key, "둘", "human"),
      other = await member(q.room_id, b.key, "다른 사람", "human");
    const restored = await ok(recover(a.recovery_codes[0]));
    expect(restored.active_participants).toBe(2);
    const closed = { ...local, KEY_EPOCH: "closed" };
    const path = "/api/rooms/" + r.room_id + "/participants/" + p.participant_id;
    await denied(call("/api/me/rotate", "POST", restored.key, {}, closed), 503, "key_epoch_invalid");
    await denied(call(path + "/reissue", "POST", restored.key, {}, closed), 503, "key_epoch_invalid");
    await denied(call(path + "/revoke", "POST", a.key, {}, closed), 403, "forbidden");
    await ok(call(path + "/revoke", "POST", restored.key, {}, closed));
    const bulk = "/api/me/participants/revoke-all";
    await denied(call(bulk, "POST", other.key, {}, closed), 403, "forbidden");
    expect((await ok(call(bulk, "POST", restored.key, {}, closed))).revoked_count).toBe(1);
    expect((await ok(call(bulk, "POST", restored.key, {}, closed))).revoked_count).toBe(0);
    await denied(call("/api/rooms/" + r.room_id + "/messages", "GET", p2.key), 403, "forbidden");
    await ok(call("/api/rooms/" + q.room_id + "/messages", "GET", other.key));
    await ok(call("/api/rooms/" + r.room_id + "/messages", "GET", restored.key));
  });

  it("limits invalid invites and recovery codes by source and groups IPv6 aliases under HMAC", async () => {
    const request = (ip: string) => new Request("http://127.0.0.1", { headers: { "cf-connecting-ip": ip } });
    const secured = { ...local, SOURCE_HASH_KEY: newKey("test_") };
    const a = await sourceOf(request("2001:db8:12::1"), secured);
    expect(a === (await sourceOf(request("2001:0db8:0012:0000:ffff::8"), secured))).toBe(true);
    expect(a === (await sourceOf(request("2001:db8:12:1::1"), secured))).toBe(false);
    expect(a === (await sourceOf(request("2001:db8:12::1"), { ...local, SOURCE_HASH_KEY: undefined }))).toBe(false);
    await denied(call("/api/spaces", "POST", undefined, { invite: "invalid", turnstile: testToken }), 403, "forbidden");
    expect(await db.prepare("SELECT count FROM rate_hits WHERE bucket='auth_fail'").first("count")).toBe(1);
    await db.prepare("UPDATE rate_hits SET count=29 WHERE bucket='auth_fail'").run();
    await denied(recover("invalid"), 403, "forbidden");
    await denied(signup(), 429, "rate_limited");
    await denied(recover("invalid"), 429, "rate_limited");
  });

  it("binds connection evidence and the room message boundary to the current credential", async () => {
    const s = await ok(signup()),
      r = await room(s.key);
    const path = "/api/rooms/" + r.room_id;
    const before = await ok(call(path + "/messages", "POST", s.key, { text: "발급 전" }));
    const p = await member(r.room_id, s.key);
    const info = async () =>
      (await ok(call(path + "/participants", "GET", s.key))).participants.find(
        (row) => row.participant_id === p.participant_id,
      )!;
    expect(await info()).toMatchObject({
      issued_at_message_id: before.id,
      first_read_at: null,
      last_read_at: null,
      status: "created",
    });
    await ok(call(path + "/messages", "GET", p.key));
    const stamp = (await info()).first_read_at;
    expect(typeof stamp).toBe("number");
    const after = await ok(call(path + "/messages", "POST", p.key, { text: "이전 키의 글" }));
    const fresh = await ok(call(path + "/participants/" + p.participant_id + "/reissue", "POST", s.key));
    await denied(call(path + "/messages", "GET", p.key), 403, "forbidden");
    expect(await info()).toMatchObject({
      issued_at_message_id: after.id,
      first_read_at: null,
      last_read_at: null,
      status: "created",
    });
    await ok(call(path + "/messages?since=0", "GET", fresh.key));
    const row = await info();
    expect(row.status).toBe("connected");
    expect(row.first_read_at).toBe(row.last_read_at);
    await db
      .prepare("UPDATE participants SET first_read_at=unixepoch()-700,last_read_at=unixepoch()-600,read_guard_at=unixepoch()-600 WHERE id=?")
      .bind(p.participant_id)
      .run();
    const first = (await info()).first_read_at;
    expect((await info()).status).toBe("last_seen");
    await ok(call(path + "/messages", "GET", fresh.key));
    expect((await info()).first_read_at).toBe(first);
  });
});

describe("v2.2 scoped conversations", () => {
  const pathOf = (id: string) => "/api/rooms/" + id;
  const patchMe = (key: string, body: unknown) => call("/api/me", "PATCH", key, body);

  it("calls seven existing assistants at the default seat limit while refusing an eighth assistant", async () => {
    const owner = await ok(signup());
    const { room_id } = await room(owner.key);
    const p = pathOf(room_id);
    const participants = [];
    for (let n = 1; n <= 7; n++) participants.push(await member(room_id, owner.key, "비서" + n));
    await denied(call(p + "/participants", "POST", owner.key, { name: "비서8", kind: "assistant" }), 429, "quota");
    const question = await ok(call(p + "/messages", "POST", owner.key, { text: "@전체 상태를 확인해 주세요." }));
    const result = await ok(call(p + "/messages?since=0", "GET", owner.key));
    expect(result.questions.filter((q) => q.question_id === question.id).map((q) => q.participant_id).sort())
      .toEqual(participants.map((participant) => participant.participant_id).sort());
  });

  it("routes qualified duplicate names only to the selected active room member", () => {
    const members = ["first", "second"].map(id => ({ id, name: "가람", ai_type: "cue" }));
    expect(routeQuestion("@{second} 확인", members, true)).toEqual([{ id: "second", step: null, direct: true }]);
    expect(() => routeQuestion("@가람 확인", members)).toThrow();
    expect(() => routeQuestion("@{elsewhere} 확인", members)).toThrow();
    expect(routeQuestion("@{second} → @{first}", members).map(t => t.id)).toEqual(["second", "first"]);
  });

  it("requires a clear group call for 비서들 and 출첵 while preserving leading names and aliases", () => {
    const vooy = { id: "1", name: "부이1", ai_type: "vooy" };
    const pickle = { id: "2", name: "피클", ai_type: "pickle" };
    const members = [vooy, pickle];
    const all = members.map(({ id }) => ({ id, step: null, direct: false }));
    for (const text of ["비서들, 한 줄씩 알려주세요", "비서들 출첵", "출첵!", "출첵: 확인 부탁해요", "이 방의 @비서들 확인 부탁해요"]) {
      expect(routeQuestion(text, members), text).toEqual(all);
    }
    for (const text of ["내 비서들", "오늘은 비서들 이야기를 나눴어요", "비서들 모임은 내일입니다", "출첵 결과를 정리했어요"]) {
      expect(routeQuestion(text, members), text).toEqual([]);
    }
    const direct = [{ id: vooy.id, step: null, direct: true }];
    for (const text of ["부이, 출첵", "브이, 비서들 이야기를 정리해 주세요", "부이1, 오늘은 @비서들 이야기를 정리해 주세요"]) {
      expect(routeQuestion(text, members), text).toEqual(direct);
    }
    expect(routeQuestion("비서들: 확인", [{ ...vooy, name: "비서들" }, pickle])).toEqual(direct);
    expect(routeQuestion("출첵: 확인", [{ ...vooy, name: "출첵1" }, pickle])).toEqual(direct);
    for (const word of ["전체", "다들", "모두", "전원"]) {
      expect(routeQuestion(word + ", 확인", [{ ...vooy, name: word }, pickle]), word).toEqual(all);
      expect(routeQuestion(word + ", 확인", [{ ...vooy, name: word + "1" }, pickle]), word).toEqual(all);
    }
  });

  it("routes group calls only to active assistants and leaves ordinary posts unassigned", async () => {
    const owner = await ok(signup());
    const r = await ok(call("/api/rooms", "POST", owner.key, { name: "내 비서들" }));
    const other = await room(owner.key);
    const p = pathOf(r.room_id);
    const auto = await member(r.room_id, owner.key, "업무 비서");
    const manual = await ok(call(p + "/participants", "POST", owner.key, {
      name: "하크", kind: "assistant", ai_type: "hark",
    }));
    const revoked = await member(r.room_id, owner.key, "폐기 비서");
    await ok(call(p + "/participants/" + revoked.participant_id + "/revoke", "POST", owner.key));
    await member(r.room_id, owner.key, "사람 참가자", "human");
    await member(other.room_id, owner.key, "다른 방 비서");
    const post = (text: string) => ok(call(p + "/messages", "POST", owner.key, { text }));
    const all = await post("다들 출첵");
    const shortAll = await post("비서들 출첵");
    const roomName = await post("내 비서들");
    const direct = await post("업무 비서: 한 줄로 알려주세요");
    const plain = await post("오늘 일정은 다들 공유했습니다.");
    const read = async () => (await ok(call(p + "/messages?since=0", "GET", owner.key))).questions;
    const states = await read();
    for (const group of [all, shortAll]) {
      expect(states.filter((q) => q.question_id === group.id).map((q) => [q.participant_id, q.direct]))
        .toEqual([[auto.participant_id, 0], [manual.participant_id, 0]]);
    }
    expect(states.filter((q) => q.question_id === roomName.id)).toEqual([]);
    expect(states.filter((q) => q.question_id === direct.id).map((q) => [q.participant_id, q.direct]))
      .toEqual([[auto.participant_id, 1]]);
    expect(states.filter((q) => q.question_id === plain.id)).toEqual([]);
    await db.prepare("UPDATE messages SET question_route=json_remove(question_route,'$[0].direct') WHERE id=?").bind(direct.id).run();
    expect((await read()).find((q) => q.question_id === direct.id)).toMatchObject({
      participant_id: auto.participant_id, direct: 0,
    });
  });

  it("lets only the room owner control an independent, default-on assistant reply switch", async () => {
    const owner = await ok(signup());
    const foreign = await ok(signup());
    const a = await room(owner.key);
    const b = await ok(call("/api/rooms", "POST", owner.key, { name: "다른 예시 방" }));
    const guest = await member(a.room_id, owner.key, "손님", "human");
    const assistant = await member(a.room_id, owner.key);
    const listing = async () => Object.fromEntries((await ok(call("/api/rooms", "GET", owner.key))).rooms
      .map((item) => [item.room_id, item.assistant_auto_reply]));
    const p = pathOf(a.room_id);
    const patch = (key: string, settings: unknown) => call(p, "PATCH", key, settings);
    expect(await listing()).toEqual({ [a.room_id]: true, [b.room_id]: true });
    await denied(patch(guest.key, { assistant_auto_reply: false, kind: "human", is_owner: true }), 403, "forbidden");
    await denied(patch(assistant.key, { assistant_auto_reply: false }), 403, "forbidden");
    await denied(patch(foreign.key, { assistant_auto_reply: false }), 404, "not_found");
    for (const invalid of ["false", 0, null]) await denied(patch(owner.key, { assistant_auto_reply: invalid }), 400, "invalid");
    expect(await ok(patch(owner.key, { assistant_auto_reply: false }))).toMatchObject({ assistant_auto_reply: false });
    expect(await ok(patch(owner.key, { name: "검토실" }))).toEqual({ room_id: a.room_id, name: "검토실" });
    expect(await listing()).toEqual({ [a.room_id]: false, [b.room_id]: true });
    expect((await ok(call(`${p}/messages`, "GET", guest.key))).room.assistant_auto_reply).toBe(false);
    expect(await ok(patch(owner.key, { assistant_auto_reply: true }))).toMatchObject({ assistant_auto_reply: true });
    expect(await listing()).toEqual({ [a.room_id]: true, [b.room_id]: true });
  });

  it("allows one reply per authenticated human request with ordered, named and whole-room addresses", async () => {
    const owner = await ok(signup());
    const r = await room(owner.key);
    const other = await ok(call("/api/rooms", "POST", owner.key, { name: "격리 방" }));
    const guest = await member(r.room_id, owner.key, "사람 손님", "human");
    const a = await member(r.room_id, owner.key, "정리봇");
    const b = await member(r.room_id, owner.key, "검수봇");
    const revoked = await member(r.room_id, owner.key, "폐기봇");
    await member(other.room_id, owner.key, "다른방봇");
    const p = pathOf(r.room_id);
    const post = (key: string, body: unknown) => call(p + "/messages", "POST", key, body);
    const switchTo = (enabled: boolean) => ok(call(p, "PATCH", owner.key, { assistant_auto_reply: enabled }));
    await ok(call(p + "/participants/" + revoked.participant_id + "/revoke", "POST", owner.key));
    const inFlight = await ok(post(owner.key, { text: "정리봇, 기존 방식에서 요청한 내용" }));
    const earlierBot = await ok(post(a.key, { text: "@검수봇 기존 방식의 비서 일반 글" }));
    await switchTo(false);
    const plain = await ok(post(guest.key, { text: "정리봇, 기호 없는 일반 글" }));
    const broadcast = await ok(post(owner.key, { text: "@전체 합성 점검" }));
    const specific = await ok(post(guest.key, { text: "@정리봇 두 번 호명 @정리봇" }));
    const ordered = await ok(post(owner.key, { text: "@정리봇 → @검수봇: 차례대로 확인" }));
    const inReply = await ok(post(guest.key, { text: "@검수봇 답장으로 호명", reply_to: plain.id }));
    const questions = async (id: number) => (await ok(call(p + "/messages?since=0", "GET", owner.key))).questions.filter(q => q.question_id === id);
    expect(await questions(plain.id)).toEqual([]);
    expect(await questions(earlierBot.id)).toEqual([]);
    expect((await questions(broadcast.id)).map(q => q.participant_id).sort()).toEqual([a.participant_id, b.participant_id].sort());
    expect((await questions(specific.id)).map(q => q.participant_id)).toEqual([a.participant_id]);
    expect((await questions(inReply.id)).map(q => q.participant_id)).toEqual([b.participant_id]);

    await denied(post(b.key, { text: "호명되지 않은 비서의 답", reply_to: specific.id }), 409, "assistant_reply_required");
    await denied(post(b.key, { text: "앞 답변 전에는 답할 수 없음", reply_to: ordered.id }), 409, "assistant_reply_required");
    await denied(post(a.key, { text: "미호명 글에 답장", reply_to: plain.id, kind: "human", is_owner: true }), 409, "assistant_reply_required");
    await denied(post(a.key, { text: "@검수봇 자체 연쇄 호출" }), 409, "assistant_reply_required");
    await ok(post(a.key, { text: "전환 전에 시작된 답", reply_to: inFlight.id }));
    const race = await Promise.all([
      post(a.key, { text: "동시 응답 하나", reply_to: specific.id }),
      post(a.key, { text: "동시 응답 둘", reply_to: specific.id }),
    ]);
    expect(race.map(response => response.status).sort()).toEqual([200, 409]);
    expect(await race.find(response => response.status === 409)!.json()).toEqual({ error: "assistant_reply_required" });
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + LIMITS.send[1] * 1000);

    const first = await ok(post(a.key, { text: "@검수봇이 들어간 첫 완료 답", reply_to: ordered.id }));
    await ok(post(b.key, { text: "기존 순서를 이어서 답변", reply_to: first.id }));
    expect(await questions(first.id)).toEqual([]);
    expect((await questions(ordered.id)).filter(q => q.reply_id)).toHaveLength(2);
    await denied(post(b.key, { text: "앞 답에 한 번 더 답함", reply_to: first.id }), 409, "assistant_reply_required");
    const manual = await ok(post(owner.key, { text: "사람이 대신 답 옮기기", reply_to: broadcast.id, relayed_for: b.participant_id }));
    expect((await questions(broadcast.id)).find(q => q.participant_id === b.participant_id)?.reply_id).toBe(manual.id);
    await denied(post(b.key, { text: "사람이 이미 옮긴 답의 중복", reply_to: broadcast.id }), 409, "assistant_reply_required");
    const archived = await ok(post(owner.key, { text: "@정리봇 바깥에서 받은 답 보관", relayed_for: b.participant_id }));
    expect(await questions(archived.id)).toEqual([]);

    await switchTo(true);
    await ok(post(b.key, { text: "기본 방식 복원 후 비서 일반 글" }));
    const restored = await ok(post(guest.key, { text: "검수봇, 기존 호명 방식 복원" }));
    expect((await questions(restored.id)).map(q => q.participant_id)).toEqual([b.participant_id]);
  });

  it("uses the same strict gate for address tickets, preserves reads and refuses stale or unrelated replies", async () => {
    const owner = await ok(signup());
    const r = await room(owner.key);
    const a = await member(r.room_id, owner.key, "주소 비서", "assistant", "get");
    const p = pathOf(r.room_id);
    const participantPath = `/r/${r.room_id}`;
    const post = (text: string) => ok(call(p + "/messages", "POST", owner.key, { text }));
    await ok(call(p, "PATCH", owner.key, { assistant_auto_reply: false }));
    const note = await post("외부 앱에서 읽는 일반 글");
    const ask = await post("@주소 비서 호명 합성 예시");
    const stale = await post("@주소 비서 만료 검사용 질문");
    await db.prepare("UPDATE messages SET created_at=unixepoch()-31*86400 WHERE id=?").bind(stale.id).run();
    const read = await call(participantPath + "/read?k=" + encodeURIComponent(a.key));
    expect(read.status).toBe(200);
    const feed = await read.text();
    expect(feed).toContain("비서 자동 답변: 꺼짐");
    expect(feed).toContain("외부 앱에서 읽는 일반 글");
    expect(feed).toContain(`나를 부른 질문: #${ask.id}`);
    expect(feed).not.toContain("만료 검사용 질문");
    const ticket = /^# 보내기 확인값: (.+)$/m.exec(feed)?.[1];
    expect(ticket).toBeTruthy();
    const send = (reply: number, text: string) => call(participantPath + "/send?" + new URLSearchParams({
      k: a.key, c: ticket!, reply_to: String(reply), text,
    }).toString());
    for (const id of [note.id, stale.id]) {
      const refused = await send(id, "주소에서 부적절한 답변");
      expect(refused.status).toBe(409);
      expect(await refused.text()).toContain("assistant_reply_required");
    }
    expect((await send(ask.id, "올바른 질문에 붙인 주소 답변")).status).toBe(200);
  });

  it("binds leading mentions, distinct room seats and the first valid ordered or manually relayed answers", async () => {
    const owner = await ok(signup());
    const r = await room(owner.key);
    const other = await ok(call("/api/rooms", "POST", owner.key, { name: "격리" }));
    const p = pathOf(r.room_id);
    const a = await member(r.room_id, owner.key, "피클1");
    const b = await member(r.room_id, owner.key, "피클2");
    await denied(call(p + "/participants", "POST", owner.key, { name: "피클1", kind: "assistant" }), 409, "name_taken");
    const vooy = await member(r.room_id, owner.key, "부이");
    const otherA = await member(other.room_id, owner.key, "피클1");
    const post = (key: string, body: unknown) => call(p + "/messages", "POST", key, body);
    const read = () => ok(call(p + "/messages?since=0", "GET", owner.key));

    await denied(post(owner.key, { text: "피클 확인 부탁해요" }), 400, "question_ambiguous");
    const addressed = await ok(post(owner.key, { text: "부이, 피클1 답을 비교해 주세요" }));
    expect((await read()).questions.filter((q) => q.question_id === addressed.id).map((q) => q.participant_id)).toEqual([vooy.participant_id]);
    const all = await ok(post(owner.key, { text: "전체: 한 줄씩 알려주세요" }));
    expect((await read()).questions.filter((q) => q.question_id === all.id)).toHaveLength(3);

    const ask = await ok(post(owner.key, { text: "피클1 → 부이: 정리 후 검토" }));
    await denied(post(otherA.key, { text: "다른 방의 답", reply_to: ask.id }), 403, "forbidden");
    await ok(post(vooy.key, { text: "미리 답한 글", reply_to: ask.id }));
    await ok(post(b.key, { text: "호명되지 않은 비서의 답", reply_to: ask.id }));
    expect((await read()).questions.filter((q) => q.question_id === ask.id && q.reply_id)).toHaveLength(0);
    await db.prepare("UPDATE messages SET created_at=unixepoch()-12 WHERE id=?").bind(ask.id).run();
    const first = await ok(post(a.key, { text: "피클이 정리한 첫 답입니다.", reply_to: ask.id }));
    await ok(post(a.key, { text: "피클이 추가로 쓴 답", reply_to: ask.id }));
    const relayCursor = await db.prepare("SELECT last_read_id FROM participants WHERE id=?").bind(vooy.participant_id).first("last_read_id");
    const relayOnly = await call(`/r/${r.room_id}/messages?since=999999999`, "GET", vooy.key, undefined, { ...local, BODY_KEYRING: undefined });
    expect(relayOnly.status).toBe(503);
    expect(await db.prepare("SELECT last_read_id FROM participants WHERE id=?").bind(vooy.participant_id).first("last_read_id")).toBe(relayCursor);
    const stage = await ok(call(`/r/${r.room_id}/messages?since=${first.id}`, "GET", vooy.key));
    expect(stage.relay_turns).toEqual([{
      question_id: ask.id, preceding_reply_id: first.id, question: "피클1 → 부이: 정리 후 검토",
      preceding_reply: "피클이 정리한 첫 답입니다.",
    }]);
    const observed = (await ok(call(p + "/participants", "GET", owner.key))).participants.find((x) => x.participant_id === vooy.participant_id)?.last_read_at;
    const manual = await ok(post(owner.key, { text: "사람이 받은 부이 답", reply_to: first.id, relayed_for: vooy.participant_id }));
    const q = (await read()).questions.filter((x) => x.question_id === ask.id);
    expect(q.map((x) => x.reply_id)).toEqual([first.id, manual.id]);
    expect(q[0].answered_at! - q[0].asked_at).toBeGreaterThanOrEqual(12);
    expect((await ok(call(p + "/participants", "GET", owner.key))).participants.find((x) => x.participant_id === vooy.participant_id)?.last_read_at).toBe(observed);
    const excluded = await call("/s/invalid-fixture", "GET", undefined);
    expect(excluded.status).toBe(404);
    expect(await excluded.text()).not.toContain("STATUS:");
  });

  it("checks room and member limits inside concurrent creates and keeps pre-existing rows when lowered", async () => {
    const owner = await ok(signup());
    await denied(patchMe(owner.key, { room_limit: 31 }), 400, "invalid");
    await denied(patchMe(owner.key, { participant_limit: 51 }), 400, "invalid");
    await ok(patchMe(owner.key, { room_limit: 2, participant_limit: 2 }));
    const first = await room(owner.key);
    const openings = await Promise.all([
      call("/api/rooms", "POST", owner.key, { name: "방A" }),
      call("/api/rooms", "POST", owner.key, { name: "방B" }),
    ]);
    expect(openings.map((x) => x.status).sort()).toEqual([200, 429]);
    const p = pathOf(first.room_id) + "/participants";
    const joining = await Promise.all(["참가자A", "참가자B"].map((name) =>
      call(p, "POST", owner.key, { name, kind: "human" })));
    expect(joining.map((x) => x.status).sort()).toEqual([200, 429]);
    await ok(patchMe(owner.key, { room_limit: 1, participant_limit: 1 }));
    expect((await ok(call("/api/rooms", "GET", owner.key))).rooms).toHaveLength(2);
    expect((await ok(call(p, "GET", owner.key))).participants).toHaveLength(2);
    await denied(call(p, "POST", owner.key, { name: "추가 불가", kind: "human" }), 429, "quota");
    expect(await ok(patchMe(owner.key, { room_limit: 30, participant_limit: 50 })))
      .toMatchObject({ room_limit: 30, participant_limit: 50, retention_days: 30 });
  });

  it("lets only the owner set a daily post limit and enforces it across concurrent senders", async () => {
    const owner = await ok(signup());
    const r = await room(owner.key);
    const assistant = await member(r.room_id, owner.key);
    const path = pathOf(r.room_id) + "/messages";
    const me = () => ok(call("/api/me", "GET", owner.key));
    expect(await me()).toMatchObject({ daily_post_limit: 500, limits: { messages_per_day: 500, max_messages_per_day: 600 } });
    for (const daily_post_limit of [-1, 0, 1.5, 601, "600", null]) {
      await denied(patchMe(owner.key, { daily_post_limit }), 400, "invalid");
    }
    await denied(patchMe(assistant.key, { daily_post_limit: 600 }), 403, "forbidden");
    await denied(patchMe("", { daily_post_limit: 600 }), 401, "unauthorized");
    expect(await me()).toMatchObject({ daily_post_limit: 500 });
    expect(await ok(patchMe(owner.key, { daily_post_limit: 600 }))).toMatchObject({ daily_post_limit: 600 });
    expect(await me()).toMatchObject({ limits: { messages_per_day: 600 } });
    await db.prepare("INSERT INTO rate_hits VALUES('space_posts',?,?,500)").bind(owner.space_id, dayStart()).run();
    await ok(call(path, "POST", owner.key, { text: "기본 상한을 넘긴 글" }));
    await db.prepare("UPDATE rate_hits SET count=599 WHERE bucket='space_posts' AND subject=?")
      .bind(owner.space_id).run();
    const posts = await Promise.all([
      call(path, "POST", owner.key, { text: "마지막 글" }),
      call(`/r/${r.room_id}/send`, "POST", assistant.key, { text: "경계 검사" }),
    ]);
    expect(posts.map((response) => response.status).sort()).toEqual([200, 429]);
    const rejected = posts.find((response) => response.status === 429)!;
    const limit = await rejected.json();
    expect(limit).toMatchObject({ error: "quota", scope: "space_posts", limit: 600,
      message: expect.stringContaining("600건") });
    expect(Number(rejected.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await me()).toMatchObject({ usage: { messages_today: 600 } });
    expect(await ok(patchMe(owner.key, { daily_post_limit: 550 }))).toMatchObject({ daily_post_limit: 550 });
    const lowered = await call(path, "POST", owner.key, { text: "하향 이후 글" });
    expect(lowered.status).toBe(429);
    expect(await lowered.json()).toMatchObject({ limit: 550, message: expect.stringContaining("550건") });
    expect(await me()).toMatchObject({ usage: { messages_today: 600 }, limits: { messages_per_day: 550 } });
    const address = await member(r.room_id, owner.key, "주소 비서", "assistant", "get");
    const read = await call(`/r/${r.room_id}/read?k=${address.key}`);
    expect(read.status).toBe(200);
    const ticket = /^# 보내기 확인값: (amt_v2_[\w-]+)$/m.exec(await read.text())?.[1];
    expect(ticket).toBeTruthy();
    const query = new URLSearchParams({ k: address.key, c: ticket!, text: "주소 방식 한도" });
    const addressSend = await call(`/r/${r.room_id}/send?${query}`);
    expect(addressSend.status).toBe(429);
    expect(await addressSend.text()).toMatch(/^error: quota\n.*550건/m);
  });

  it("keeps raised post limits inside the existing space and service write budgets", async () => {
    const owner = await ok(signup()), other = await ok(signup());
    const r = await room(owner.key), otherRoom = await room(other.key);
    const assistant = await member(r.room_id, owner.key, "검증 비서");
    await ok(patchMe(owner.key, { daily_post_limit: MAX_DAILY_POST_LIMIT }));
    const day = dayStart(), now = day + 64_801;
    vi.spyOn(Date, "now").mockReturnValue(now * 1000);
    const setPoints = (points: number) => db.prepare("UPDATE spaces SET request_day=?,request_write_estimate=? WHERE id=?")
      .bind(day, points, owner.space_id).run();
    const post = (text: string, SPACE_DAILY_WRITE_LIMIT?: string) => call(pathOf(r.room_id) + "/messages", "POST", owner.key,
      { text }, { ...local, SPACE_DAILY_WRITE_LIMIT });
    await setPoints(972);
    const question = await post("검증 비서: 질문 예약점", "1000");
    expect(question.status).toBe(429);
    expect(await question.json()).toMatchObject({ error: "quota", scope: "space_day" });
    await ok(post("같은 예산에서 일반 글", "1000"));
    for (const [allocation, setting] of [[DEFAULT_SPACE_DAILY_WRITE_LIMIT, undefined], [30_000, "40000"]] as const) {
      await setPoints(allocation - 28);
      await ok(post(`공간 예산 마지막 글 ${allocation}`, setting));
      const limited = await post("공간 예산 초과 글", setting);
      expect(limited.status).toBe(429);
      expect(await limited.json()).toMatchObject({ error: "quota", scope: "space_day" });
      expect(await db.prepare("SELECT request_write_estimate FROM spaces WHERE id=?").bind(owner.space_id)
        .first("request_write_estimate")).toBe(allocation);
    }
    await ok(call(pathOf(otherRoom.room_id) + "/messages", "POST", other.key, { text: "다른 공간의 글" }));
    await setPoints(0);
    await db.prepare("INSERT INTO rate_hits VALUES('send',?,?,?) ON CONFLICT DO UPDATE SET count=excluded.count")
      .bind(r.owner_participant_id, now - now % 60, LIMITS.send[0]).run();
    await denied(post("참가자 분당 한도 확인"), 429, "rate_limited");
    await db.prepare("DELETE FROM rate_hits WHERE bucket='send' AND subject=?").bind(r.owner_participant_id).run();
    await db.prepare("INSERT INTO rate_hits VALUES('send_day',?,?,?)")
      .bind(assistant.participant_id, day, LIMITS.send_day[0]).run();
    await denied(call(`/r/${r.room_id}/send`, "POST", assistant.key, { text: "참가자 일일 한도 확인" }), 429, "rate_limited");
    const increase = STOP_MUTATIONS - 27 - await readWriteEstimate(db, day);
    await db.prepare("INSERT INTO rate_hits VALUES('estimated_writes','all',?,?) ON CONFLICT DO UPDATE SET count=count+excluded.count")
      .bind(day, increase).run();
    const service = await post("서비스 예산 확인");
    expect(service.status).toBe(429);
    expect(await service.json()).toMatchObject({ error: "quota", scope: "service_day" });
    expect(await readWriteEstimate(db, day)).toBe(STOP_MUTATIONS - 27);
  });

  it("applies each retention policy in reads, replies, exports, and cron while preserving explicit deletion", async () => {
    const a = await ok(signup());
    const b = await ok(signup());
    const r = await room(a.key);
    const other = await room(b.key);
    const p = pathOf(r.room_id), q = pathOf(other.room_id);
    const old = await ok(call(p + "/messages", "POST", a.key, { text: "보존 경계 글" }));
    const otherOld = await ok(call(q + "/messages", "POST", b.key, { text: "다른 공간의 오래된 글" }));
    const now = Math.floor(Date.now()/1000);
    vi.spyOn(Date, "now").mockReturnValue(now * 1000);
    await db.batch([
      db.prepare("UPDATE messages SET created_at=? WHERE id=?").bind(now-7*86400,old.id),
      db.prepare("UPDATE messages SET created_at=? WHERE id=?").bind(now-100*86400,otherOld.id),
    ]);
    expect((await ok(call(p + "/messages?since=0", "GET", a.key))).messages).toHaveLength(1);
    await denied(patchMe(a.key, { retention_days: 7 }), 400, "invalid");
    await ok(patchMe(a.key, { retention_days: 7, confirm: "보관 기간 단축" }));
    await ok(patchMe(b.key, { retention_days: null }));
    expect((await ok(call(p + "/messages?since=0", "GET", a.key))).messages).toHaveLength(0);
    expect((await ok(call("/api/rooms", "GET", a.key))).rooms[0].last_message).toBeNull();
    await denied(call(p + "/messages", "POST", a.key, { text: "만료 글 답장", reply_to: old.id }), 400, "invalid");
    expect((await ok(call(p + "/export?format=txt", "GET", a.key))).chunk).toBe("");
    expect((await ok(call(q + "/messages?since=0", "GET", b.key))).messages.map((x) => x.id)).toEqual([otherOld.id]);
    await ok(patchMe(b.key, { retention_days: 90, confirm: "보관 기간 단축" }));
    expect((await ok(call(q + "/messages?since=0", "GET", b.key))).messages).toEqual([]);
    await db.prepare("UPDATE messages SET created_at=? WHERE id=?").bind(now-89*86400,otherOld.id).run();
    expect((await ok(call(q + "/messages?since=0", "GET", b.key))).messages.map((x) => x.id)).toEqual([otherOld.id]);
    await db.prepare("UPDATE messages SET created_at=? WHERE id=?").bind(now-90*86400,otherOld.id).run();
    expect((await ok(call(q + "/messages?since=0", "GET", b.key))).messages).toEqual([]);
    await ok(patchMe(b.key, { retention_days: null }));
    expect((await ok(call(q + "/export?format=md", "GET", b.key))).chunk).toContain("다른 공간의 오래된 글");
    expect(await purge(local)).toBe(1);
    await db.prepare("DELETE FROM messages WHERE created_at<=unixepoch()-30*86400").run();
    expect((await ok(call(q + "/export?format=txt", "GET", b.key))).chunk).toContain("다른 공간의 오래된 글");
    await ok(call(q, "DELETE", b.key));
    expect(await db.prepare("SELECT COUNT(*) n FROM messages WHERE room_id=?").bind(other.room_id).first("n")).toBe(0);
  });

  it("continues bounded mixed-age history without marking expired rows read or losing visible rows", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const header = await member(r.room_id, s.key, "헤더 비서");
    const address = await member(r.room_id, s.key, "주소 비서", "assistant", "get");
    const clock = vi.spyOn(Date, "now");
    const now = dayStart() + 12 * 3600;
    clock.mockReturnValue(now * 1000);
    const cutoff = now - 30 * 86400;
    try {
      await db.prepare("WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<55)" +
        " INSERT INTO messages(room_id,participant_id,body,body_hash,created_at) SELECT ?,?,'expired','old'||n,? FROM seq")
        .bind(r.room_id, r.owner_participant_id, cutoff - 3600).run();
      for (const [text, time] of [["visible first", cutoff + 3600], ["visible second", cutoff + 60]] as const) {
        await db.prepare("INSERT INTO messages(room_id,participant_id,body,body_hash,created_at) VALUES(?,?,?,?,?)")
          .bind(r.room_id, r.owner_participant_id, text, text, time).run();
      }
      const p = pathOf(r.room_id);
      const hp = `/r/${r.room_id}/messages`;
      const first = await ok(call(hp, "GET", header.key));
      expect(first).toMatchObject({ messages: [], more: true });
      expect(first.next).toBeGreaterThan(0);
      expect(await db.prepare("SELECT last_read_id FROM participants WHERE id=?").bind(header.participant_id).first("last_read_id")).toBe(0);
      expect((await ok(call(hp, "GET", header.key))).messages.map((m) => m.text)).toEqual(["visible first", "visible second"]);
      const ap = `/r/${r.room_id}/read?k=${address.key}`;
      const a1 = await (await call(ap)).text();
      expect(a1).toContain(`# 다음 since: ${first.next}`);
      const a2 = await (await call(ap)).text();
      expect(a2).toContain("visible first");
      expect(a2).toContain("visible second");
      expect(a2).not.toContain("expired");
      const ep = p + "/export?format=json";
      const e1 = await ok(call(ep, "GET", s.key));
      expect(e1).toMatchObject({ chunk: "", more: true, next: first.next });
      await db.prepare("INSERT INTO messages(room_id,participant_id,body,body_hash,created_at) VALUES(?,?,?,?,?)")
        .bind(r.room_id, r.owner_participant_id, "new after snapshot", "new", now).run();
      const e2 = await ok(call(ep + `&since=${e1.next}&until=${e1.until}&policy=${encodeURIComponent(e1.policy)}`, "GET", s.key));
      expect(JSON.parse(`[${e2.chunk}]`).map((row: { text: string }) => row.text)).toEqual(["visible first", "visible second"]);
    } finally { clock.mockRestore(); }
  });

  it("opens on recent history then pages backward without moving the new-message cursor", async () => {
    const s = await ok(signup());
    const r = await room(s.key);
    const guest = await member(r.room_id, s.key, "사람", "human");
    const other = await room(s.key);
    const p = pathOf(r.room_id) + "/messages";
    await db.prepare("WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<121)" +
      " INSERT INTO messages(room_id,participant_id,body,body_hash,created_at) SELECT ?,?,'fixture '||n,'h'||n,unixepoch() FROM seq")
      .bind(r.room_id, r.owner_participant_id).run();
    await db.prepare("UPDATE messages SET created_at=unixepoch()-40*86400 WHERE room_id=? AND body IN (?,?,?)")
      .bind(r.room_id, "fixture 121", "fixture 73", "fixture 17").run();
    const first = await ok(call(p + "?latest=1", "GET", s.key));
    expect(first.messages[0].text).toBe("fixture 70");
    expect(first.messages.at(-1)?.text).toBe("fixture 120");
    expect(first.messages).toHaveLength(50);
    expect(first.previous).toBe(first.messages[0].id);
    const invited = await ok(call(p + "?latest=1", "GET", guest.key));
    expect(invited.messages).toEqual(first.messages);
    await denied(call(pathOf(other.room_id) + "/messages?latest=1", "GET", guest.key), 403, "forbidden");
    await denied(call(p + "?latest=1&since=0", "GET", s.key), 400, "invalid");
    const posted = await ok(call(p, "POST", s.key, { text: "새 글" }));
    expect((await ok(call(p + `?since=${first.next}`, "GET", s.key))).messages.map((m) => m.id)).toEqual([posted.id]);
    const seen = [...first.messages];
    let current = first.previous;
    for (let page = 0; current !== null && page < 4; page++) {
      const old = await ok(call(p + `?before=${current}`, "GET", s.key));
      expect(old.messages.every((m) => m.id < current!)).toBe(true);
      seen.unshift(...old.messages);
      current = old.previous;
    }
    expect(current).toBeNull();
    expect(seen.map((m) => m.text)).toEqual(Array.from({ length: 121 }, (_, i) => i + 1)
      .filter((i) => ![17, 73, 121].includes(i)).map((i) => `fixture ${i}`));
    expect(await db.prepare("SELECT last_read_id FROM participants WHERE id=?").bind(r.owner_participant_id).first("last_read_id")).toBe(posted.id);
  });

  it("exports stable authorized pages in four formats, neutralizes spreadsheet formulas and aborts on policy change", async () => {
    const owner = await ok(signup());
    const visitor = await ok(signup());
    const roomData = await room(owner.key);
    const p = pathOf(roomData.room_id);
    const guest = await member(roomData.room_id, owner.key, "손님", "human");
    const assistant = await member(roomData.room_id, owner.key);
    const samples = ["=SUM(1,2)", "한글과 \"따옴표\"\n둘째 줄", "[외부](https://example.invalid/)"];
    await db.batch(Array.from({length: 53}, (_, i) => db.prepare(
      "INSERT INTO messages(room_id,participant_id,body,body_hash,created_at) VALUES(?,?,?,?,unixepoch())",
    ).bind(roomData.room_id,roomData.owner_participant_id,samples[i] ?? `글 ${i}`,`fixture-${i}`)));
    const exportFrom = (format: string, key = owner.key, cursor = "") =>
      call(p + "/export?format=" + format + cursor, "GET", key);
    await denied(exportFrom("csv", visitor.key), 404, "not_found");
    await denied(exportFrom("csv", assistant.key), 403, "forbidden");
    const csv = await ok(exportFrom("csv", guest.key));
    expect(csv.chunk).toContain(`"'=SUM(1,2)"`);
    expect(csv.chunk).toContain('"한글과 ""따옴표""\n둘째 줄"');
    const md = await ok(exportFrom("md"));
    expect(md.chunk).toContain("    [외부](https://example.invalid/)");
    const txt = await ok(exportFrom("txt"));
    expect(txt.chunk).toContain(samples[1]);
    const first = await ok(exportFrom("json"));
    expect(first.more).toBe(true);
    await ok(call(p + "/messages", "POST", owner.key, { text: "내보내기 시작 뒤 새 글" }));
    const next = await ok(exportFrom("json", owner.key, `&since=${first.next}&until=${first.until}&policy=${first.policy}`));
    const all = JSON.parse("[" + first.chunk + "," + next.chunk + "]");
    expect(all).toHaveLength(53);
    expect(all[1].text).toBe(samples[1]);
    expect(all[0].created_at_utc).toMatch(/Z$/);
    await ok(patchMe(owner.key, { retention_days: 90 }));
    await ok(patchMe(owner.key, { retention_days: 30, confirm: "보관 기간 단축" }));
    await denied(exportFrom("json", owner.key, `&since=${first.next}&until=${first.until}&policy=${first.policy}`), 409, "policy_changed");
  });

  it("keeps uploaded image access in the authorized room and cleans replaced or revoked photos", async () => {
    const a = await ok(signup()), b = await ok(signup());
    const r = await room(a.key), other = await room(b.key);
    const p = pathOf(r.room_id);
    const guest = await member(r.room_id, a.key, "손님", "human");
    const target = await member(r.room_id, a.key, "비서");
    const endpoint = `${p}/participants/${target.participant_id}`;
    const thumb = "UklGRloAAABXRUJQVlA4IE4AAADQBACdASpgAGAAPqlUp08mJKOiIOgAwBUJaQB2AAAO7Kr5e4095N9OnTp06dOm+AD+tlf/43xBe1eP//wQW1HphnvWeBCk+icwgAAAAAA=";
    await denied(call(endpoint, "PATCH", guest.key, { avatar_preset: "muse" }), 403, "forbidden");
    await denied(call(endpoint, "PATCH", b.key, { avatar_preset: "muse" }), 404, "not_found");
    await denied(call(endpoint, "PATCH", a.key, { avatar_webp: btoa("<svg onload='x'/>") }), 400, "invalid");
    await denied(call(endpoint, "PATCH", a.key, { avatar_webp: thumb + "x" }), 400, "invalid");
    const uploaded = await ok(call(endpoint, "PATCH", a.key, { avatar_webp: thumb }));
    const query = "/avatars?versions=" + uploaded.avatar_rev;
    expect((await ok(call(p + query, "GET", guest.key))).avatars).toEqual([{ revision: uploaded.avatar_rev, webp: thumb }]);
    await denied(call(p + query, "GET", b.key), 404, "not_found");
    const otherGuest = await member(other.room_id, b.key, "다른 손님", "human");
    await denied(call(p + query, "GET", otherGuest.key), 403, "forbidden");
    expect((await ok(call(pathOf(other.room_id) + query, "GET", otherGuest.key))).avatars).toEqual([]);
    await ok(call(endpoint, "PATCH", a.key, { avatar_preset: "muse" }));
    expect((await ok(call(p + query, "GET", a.key))).avatars).toEqual([]);
    const replaced = await ok(call(endpoint, "PATCH", a.key, { avatar_webp: thumb }));
    await ok(call(`${p}/participants/${target.participant_id}/revoke`, "POST", a.key));
    expect((await ok(call(p + "/avatars?versions=" + replaced.avatar_rev, "GET", a.key))).avatars).toEqual([]);
  });

  it("atomically edits an existing assistant's profile without rotating credentials or moving history", async () => {
    const owner = await ok(signup()), outsider = await ok(signup());
    const r = await room(owner.key), other = await room(outsider.key);
    const p = pathOf(r.room_id);
    const seat = await ok(call(p + "/participants", "POST", owner.key, {
      name: "기존 비서", kind: "assistant", ai_type: "other", delivery: "header", device_label: "MacBook Air",
    }));
    const peer = await ok(call(p + "/participants", "POST", owner.key, {
      name: "다른 부이", kind: "assistant", ai_type: "vooy", device_label: "아이폰 SE2",
    }));
    const guest = await member(r.room_id, owner.key, "게스트", "human");
    const wrongRoom = await member(other.room_id, outsider.key, "다른 손님", "human");
    const oldQuestion = await ok(call(p + "/messages","POST",owner.key,{text:"기존 비서: 먼저 묻습니다"}));
    await ok(call(`/r/${r.room_id}/messages`,"GET",seat.key));
    const oldReply = await ok(call(p + "/messages","POST",seat.key,{text:"기존 답입니다.",reply_to:oldQuestion.id}));
    const path = p + "/participants/" + seat.participant_id;
    const get = async () => (await ok(call(p+"/participants","GET",owner.key))).participants
      .find((row) => row.participant_id === seat.participant_id)!;
    const before = await get();
    await denied(call(path,"PATCH",guest.key,{ai_type:"vooy"}),403,"forbidden");
    await denied(call(path,"PATCH",outsider.key,{device_label:"Windows PC"}),404,"not_found");
    await denied(call(path,"PATCH",owner.key,{name:"저장 금지",ai_type:"human",device_label:"Windows PC"}),400,"invalid");
    await denied(call(path,"PATCH",owner.key,{name:"저장 금지",avatar_preset:"unknown"}),400,"invalid");
    await denied(call(p+"/participants/"+guest.participant_id,"PATCH",owner.key,{ai_type:"vooy"}),400,"invalid");
    expect(await get()).toEqual(before);
    const changes = {name:"부이 업무 비서",ai_type:"vooy",check_interval_minutes:17,avatar_preset:"muse",
      device_label:"Windows PC",role_note:"검토 <중요> & 검증\n둘째 줄"};
    expect(await ok(call(path,"PATCH",owner.key,changes))).toMatchObject({
      participant_id:seat.participant_id,delivery:"header",ai_type:"vooy",interval_minutes:17,
      device_label:changes.device_label,role_note:changes.role_note,avatar_preset:"muse",
    });
    const after = await get();
    expect(after.last_read_at).toBe(before.last_read_at);
    expect((await ok(call(p+"/participants","GET",guest.key))).participants.find((x)=>x.participant_id===seat.participant_id))
      .toMatchObject({role_note:changes.role_note,device_label:"Windows PC"});
    const otherRows=(await ok(call(pathOf(other.room_id)+"/participants","GET",wrongRoom.key))).participants;
    expect(otherRows.some((x)=>x.participant_id===seat.participant_id)).toBe(false);
    expect((await ok(call(p+"/participants","GET",owner.key))).participants.find((x)=>x.participant_id===peer.participant_id)?.device_label)
      .toBe("아이폰 SE2");
    const newQuestion = await ok(call(p+"/messages","POST",owner.key,{text:"부이 업무 비서: 한 번 더 묻습니다"}));
    expect((await ok(call(`/r/${r.room_id}/messages`,"GET",seat.key))).messages.some((m)=>m.id===newQuestion.id)).toBe(true);
    await ok(call(p+"/messages","POST",seat.key,{text:"기존 열쇠로 쓴 새 답",reply_to:newQuestion.id}));
    expect((await ok(call(p+"/messages?since=0","GET",owner.key))).questions)
      .toContainEqual(expect.objectContaining({question_id:oldQuestion.id,participant_id:seat.participant_id,reply_id:oldReply.id}));
    await ok(call(path,"PATCH",owner.key,{role_note:"",device_label:null}));
    expect(await get()).toMatchObject({ai_type:"vooy",role_note:null,device_label:null,name:"부이 업무 비서"});
  });

  it("fails closed if retention changes between fetching a page and committing its read position", async () => {
    const owner = await ok(signup());
    const r = await room(owner.key);
    const p = pathOf(r.room_id) + "/messages";
    const old = await ok(call(p, "POST", owner.key, { text: "보관 변경 전 글" }));
    await db.prepare("UPDATE messages SET created_at=unixepoch()-8*86400 WHERE id=?").bind(old.id).run();
    let raced = false;
    const racingDb: D1Database = {
      ...db,
      prepare: db.prepare.bind(db),
      async batch(statements) {
        if (!raced) {
          raced = true;
          await db.prepare("UPDATE spaces SET retention_days=7 WHERE id=?").bind(owner.space_id).run();
        }
        return db.batch(statements);
      },
      exec: db.exec.bind(db),
      dump: db.dump.bind(db),
      withSession: db.withSession.bind(db),
    };
    await denied(call(p, "GET", owner.key, undefined, { ...local, DB: racingDb }), 409, "policy_changed");
    expect((await ok(call(p, "GET", owner.key))).messages).toEqual([]);
  });
});

it("writes only sealed bodies, reads mixed generations, and preserves cursors and duplicate admission on failure", async () => {
  const s = await ok(signup()), r = await room(s.key), reader = await member(r.room_id, s.key, "독자", "human");
  const path = "/api/rooms/" + r.room_id, p = path + "/messages";
  const old = "gcm1.기존 평문", hash = await sha256hex(old);
  await db.prepare("INSERT INTO messages(room_id,participant_id,body,body_hash,created_at) VALUES(?,?,?,?,unixepoch())")
    .bind(r.room_id, r.owner_participant_id, old, hash).run();
  expect((await call(p, "POST", s.key, { text: old })).status).toBe(409);
  const before = await ok(call(p, "POST", s.key, { text: "첫 세대" }));
  const first = JSON.parse(local.BODY_KEYRING);
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const second = btoa(String.fromCharCode(...bytes));
  const id = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), n => n.toString(16).padStart(2, "0")).join("");
  const rotated = { ...local, BODY_KEYRING: JSON.stringify({ active: id, keys: [...first.keys, second] }) };
  const writes = await Promise.all([1,2].map(() => call(p, "POST", s.key, { text: "다음 세대" }, rotated)));
  expect(writes.map(x => x.status).sort()).toEqual([200,409]);
  const rows = (await db.prepare("SELECT body,body_seal,body_hash FROM messages WHERE room_id=? ORDER BY id").bind(r.room_id)
    .all<{ body: string; body_seal: string; body_hash: string }>()).results;
  expect(rows.map(x => x.body)).toEqual([old,"",""]);
  expect(rows.map(x => x.body_seal.split(".")[1])).toEqual([undefined,first.active,id]);
  expect(rows[1].body_hash).toBe(await sha256hex("첫 세대"));
  for (const bad of [undefined, "{}", JSON.stringify({ active: id, keys: first.keys }), JSON.stringify({ active: null, keys: first.keys })]) {
    await denied(call(p, "POST", s.key, { text: "저장하면 안 되는 글" }, { ...local, BODY_KEYRING: bad }), 503, "body_unavailable");
  }
  for (const endpoint of [p + "?since=0", "/api/rooms", path + "/export?format=json"]) {
    await denied(call(endpoint, "GET", s.key, undefined, local), 503, "body_unavailable");
  }
  await denied(call(p, "GET", reader.key, undefined, { ...local, BODY_KEYRING: undefined }), 503, "body_unavailable");
  expect(await db.prepare("SELECT last_read_id FROM participants WHERE id=?").bind(reader.participant_id).first("last_read_id")).toBe(0);
  const readOnly = { ...local, BODY_KEYRING: JSON.stringify({ active: null, keys: [...first.keys, second] }) };
  const page = await ok(call(p + "?since=0", "GET", reader.key, undefined, readOnly));
  expect(page.messages.map(x => x.text)).toEqual([old,"첫 세대","다음 세대"]);
  expect(page.messages[1].id).toBe(before.id);
  expect(page.messages.some(row => "body_hash" in row || "body_seal" in row)).toBe(false);
  expect((await ok(call("/api/rooms", "GET", s.key, undefined, rotated))).rooms[0].last_message).toBe("다음 세대");
  for (const fmt of ["md","csv","txt","json"]) {
    const { chunk } = await ok(call(path + "/export?format=" + fmt, "GET", reader.key, undefined, rotated));
    for (const item of page.messages) expect(chunk).toContain(item.text);
  }
});

it("authorizes individual erasure by the writing seat and removes retained questions, attachments and references", async () => {
  const s = await ok(signup()), outsider = await ok(signup()), r = await room(s.key), otherRoom = await room(outsider.key);
  const human = await member(r.room_id, s.key, "손님", "human"), bot = await member(r.room_id, s.key, "피클");
  const other = await member(otherRoom.room_id, outsider.key, "손님", "human");
  const path = "/api/rooms/" + r.room_id, p = path + "/messages";
  const del = (id: number, key: string, confirm = "글 삭제") => call(p + "/" + id, "DELETE", key, { confirm });
  const q = await ok(call(p, "POST", human.key, { text: "피클, 합성 질문" }));
  const answer = await ok(call(p, "POST", bot.key, { text: "합성 답글", reply_to: q.id }));
  const relay = await ok(call(p, "POST", s.key, { text: "대신 올린 글", relayed_for: human.participant_id }));
  expect((await del(q.id, other.key)).status).toBe(403);
  expect((await del(q.id, outsider.key)).status).toBe(404);
  expect((await del(answer.id, bot.key)).status).toBe(403);
  expect((await del(relay.id, human.key)).status).toBe(404);
  expect((await del(answer.id, human.key)).status).toBe(404);
  expect((await del(q.id, human.key, "")).status).toBe(400);
  await ok(call("/api/me","PATCH",s.key,{ retention_days: null }));
  await db.prepare("UPDATE messages SET created_at=unixepoch()-95*86400 WHERE id=?").bind(q.id).run();
  await db.prepare("INSERT INTO message_images(message_id,room_id,owner_id,mime,bytes,width,height,sha256,data,created_at)" +
    " VALUES(?,?,?,'image/png',1,1,1,?,X'01',unixepoch())").bind(q.id,r.room_id,s.space_id,"0".repeat(64)).run();
  expect(await db.prepare("SELECT count(*) n FROM question_targets WHERE question_id=?").bind(q.id).first("n")).toBe(1);
  expect(await ok(del(q.id,human.key))).toMatchObject({ deleted: 1 });
  expect(await db.prepare("SELECT id FROM messages WHERE id=?").bind(q.id).first()).toBeNull();
  expect(await db.prepare("SELECT message_id FROM message_images WHERE message_id=?").bind(q.id).first()).toBeNull();
  expect(await db.prepare("SELECT question_id FROM question_targets WHERE question_id=?").bind(q.id).first()).toBeNull();
  expect(await db.prepare("SELECT reply_to FROM messages WHERE id=?").bind(answer.id).first()).toEqual({ reply_to: null });
  expect((await ok(call(path + "/export?format=txt","GET",s.key))).chunk).not.toContain("합성 질문");
  await ok(del(answer.id,s.key));
  await ok(del(relay.id,s.key));
  expect((await ok(call("/api/rooms","GET",s.key))).rooms[0].last_message).toBeNull();
  expect((await del(q.id,human.key)).status).toBe(404);
});

it("clears a confirmed room boundary in bounded batches, preserving its seats, later posts and other rooms", async () => {
  const s = await ok(signup()), r = await room(s.key), other = await room(s.key), guest = await member(r.room_id,s.key,"손님","human");
  const outsider = await ok(signup());
  const p = "/api/rooms/" + r.room_id + "/messages";
  await db.prepare("WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<20)" +
    " INSERT INTO messages(room_id,participant_id,body,body_hash,created_at) SELECT ?,?,'합성 이전 글','f'||n,unixepoch() FROM seq")
    .bind(r.room_id,guest.participant_id).run();
  await ok(call("/api/rooms/" + other.room_id + "/messages","POST",s.key,{ text: "다른 방 글" }));
  const { until_id } = await (await call(p + "/clear-boundary","GET",s.key)).json<{ until_id: number }>();
  const clear = (key: string, confirm = "대화 비우기", until = until_id) => call(p,"DELETE",key,{ confirm, until_id: until });
  expect((await clear(guest.key)).status).toBe(403);
  expect((await clear(outsider.key)).status).toBe(404);
  expect((await clear(s.key,"")).status).toBe(400);
  expect((await clear(s.key,"대화 비우기",Number.MAX_SAFE_INTEGER)).status).toBe(404);
  expect(await ok(clear(s.key))).toMatchObject({ deleted: 8, more: true });
  await db.prepare("UPDATE spaces SET request_write_estimate=0 WHERE id=?").bind(s.space_id).run();
  expect(await ok(call(p,"DELETE",s.key,{ confirm: "대화 비우기", until_id },
    { ...local, SPACE_DAILY_WRITE_LIMIT: "1000" }))).toMatchObject({ deleted: 1, more: true });
  await ok(call(p,"POST",guest.key,{ text: "확인 뒤 새로 쓴 글" }));
  await db.prepare("UPDATE spaces SET request_write_estimate=? WHERE id=?").bind(DEFAULT_SPACE_DAILY_WRITE_LIMIT,s.space_id).run();
  expect((await clear(s.key)).status).toBe(429);
  expect(await db.prepare("SELECT count(*) AS n FROM messages WHERE room_id=?").bind(r.room_id).first("n")).toBe(12);
  await db.prepare("UPDATE spaces SET request_write_estimate=0 WHERE id=?").bind(s.space_id).run();
  await Promise.all([clear(s.key),clear(s.key)]);
  await ok(clear(s.key));
  expect(await ok(clear(s.key))).toMatchObject({ deleted: 0, more: false });
  expect((await ok(call(p + "?since=0","GET",guest.key))).messages.map(m=>m.text)).toEqual(["확인 뒤 새로 쓴 글"]);
  expect((await ok(call("/api/rooms/" + other.room_id + "/messages?since=0","GET",s.key))).messages.map(m=>m.text)).toEqual(["다른 방 글"]);
});

it("hides dangling reply IDs beyond the inline cleanup limit and invalidates open exports", async () => {
  const s = await ok(signup()), r = await room(s.key), path = "/api/rooms/" + r.room_id;
  const root = await ok(call(path + "/messages", "POST", s.key, { text: "지울 원글" }));
  await db.prepare("WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<60)" +
    " INSERT INTO messages(room_id,participant_id,body,body_hash,created_at,reply_to) SELECT ?,?,'남길 답글','r'||n,unixepoch(),? FROM seq")
    .bind(r.room_id,r.owner_participant_id,root.id).run();
  const exported = await ok(call(path + "/export?format=json", "GET", s.key));
  expect(exported.more).toBe(true);
  await ok(call(path + "/messages/" + root.id, "DELETE", s.key, { confirm: "글 삭제" }));
  const next = path + "/export?format=json&since=" + exported.next + "&until=" + exported.until + "&policy=" + encodeURIComponent(exported.policy);
  await denied(call(next,"GET",s.key),409,"policy_changed");
  expect(await db.prepare("SELECT count(*) n FROM messages WHERE reply_to=?").bind(root.id).first("n")).toBe(28);
  const latest = await ok(call(path + "/messages?latest=1", "GET", s.key));
  expect(latest.messages).toHaveLength(50);
  expect(latest.messages.every(m => m.reply_to === null && m.text === "남길 답글")).toBe(true);
  await purge(local);
  expect(await db.prepare("SELECT count(*) n FROM messages WHERE reply_to=?").bind(root.id).first("n")).toBe(0);
});

it("charges one request for a committed erasure and one small admission for empty or refused work", async () => {
  const s = await ok(signup()), r = await room(s.key), human = await member(r.room_id,s.key,"가람","human");
  const bot = await member(r.room_id,s.key,"봄"), p = "/api/rooms/" + r.room_id + "/messages";
  const posts: Reply[] = [];
  for (const key of [human.key,s.key,s.key,s.key]) posts.push(await ok(call(p,"POST",key,{text:"글 " + posts.length})));
  const usage = () => db.prepare("SELECT request_count AS n,request_minute_count AS m,request_write_estimate AS w" +
    " FROM spaces WHERE id=?").bind(s.space_id).first<{n:number;m:number;w:number}>();
  const check = async (action: () => Promise<Response>, status: number, owner: number, cost: number) => {
    // Keep both snapshots in the same admission window even near a wall-clock minute boundary.
    const time = Date.now();
    const clock = vi.spyOn(Date,"now").mockReturnValue(time);
    try {
      await db.prepare("UPDATE spaces SET request_minute=?,request_minute_count=0 WHERE id=?")
        .bind(Math.floor(time/60000)*60,s.space_id).run();
      const a = (await usage())!;
      expect((await action()).status).toBe(status);
      const b = (await usage())!;
      expect([b.n-a.n,b.m-a.m,b.w-a.w]).toEqual([1,owner,cost]);
    } finally { clock.mockRestore(); }
  };
  const del = (id:number,key:string,confirm="글 삭제") => call(p+"/"+id,"DELETE",key,{confirm});
  const clr = () => call(p,"DELETE",s.key,{confirm:"대화 비우기",until_id:posts[3].id});
  await check(() => del(posts[0].id,human.key),200,0,152);
  expect(await db.prepare("SELECT read_count FROM participants WHERE id=?").bind(human.participant_id).first("read_count")).toBe(1);
  await check(() => del(posts[1].id,s.key),200,1,152);
  await check(() => del(posts[1].id,s.key),404,1,2);
  await check(() => del(posts[2].id,s.key,""),400,1,2);
  await check(() => del(posts[2].id,bot.key),403,0,2);
  await check(clr,200,1,176);
  await check(clr,200,1,2);
});

// Reservations are seeded and read straight from the database.
const LOSS_EVENTS = "(SELECT receipt,requested_by AS actor,'scheduled' AS action,created_at FROM ops_loss_requests" +
  " UNION ALL SELECT receipt,ended_by,state,ended_at FROM ops_loss_requests WHERE ended_at IS NOT NULL)";
async function lossFixture(action: string, input: object) {
  const { receipt, space_id } = input as { receipt: string; space_id?: string };
  if (action === "schedule") await db.prepare(
    "INSERT INTO ops_loss_requests(receipt,space_id,created_at,deadline,requested_by,key_epoch)" +
    " VALUES(?,?,unixepoch(),unixepoch()+604800,'o_default',0) ON CONFLICT DO NOTHING").bind(receipt, space_id).run();
  if (action === "cancel") await db.prepare(
    "UPDATE ops_loss_requests SET state='manual',ended_by='o_default',ended_at=unixepoch() WHERE receipt=? AND state='pending'")
    .bind(receipt).run();
  const row = await db.prepare("SELECT receipt,space_id,state,created_at,deadline,ended_at FROM ops_loss_requests WHERE receipt=?")
    .bind(receipt).first();
  if (!row) return new Response('{"error":"not_found"}', { status: 404 });
  const audit = await db.prepare("SELECT actor,action,created_at FROM " + LOSS_EVENTS + " WHERE receipt=?" +
    " ORDER BY created_at,action='scheduled' DESC").bind(receipt).all();
  return Response.json({ ...row, audit: audit.results });
}

describe("lost-key deletion reservations", () => {
  const op = lossFixture;
  const nick = (key:string, nickname:unknown) => call("/api/me/nickname","PATCH",key,{nickname});
  const criteria = {nickname:"구름"};
  const schedule = (space_id:string, receipt = crypto.randomUUID(), c:object=criteria) =>
    ({receipt,space_id,criteria:c,identified_at:Math.floor(Date.now()/1000),confirm:"7일 뒤 공간 삭제 예약"});
  const set = async () => { const s=await ok(signup()); await ok(nick(s.key,criteria.nickname)); return s; };
  const data = async (r:Promise<Response>) => {
    const result=await r; expect(result.status).toBe(200);
    return result.json<{state:string;receipt:string;space_id:string;deadline:number;created_at:number;ended_at:number|null;
      audit:{actor:string;action:string;created_at:number}[];loss_state:string|null;nickname:string|null}>();
  };
  it("erases only ended receipts on their UTC anniversary, in resumable budgeted pages", async () => {
    const {maintain, CRON_CEILING} = await import("../src/maintenance");
    const timestamp = (d:string) => Date.parse(d+"T12:00:00Z")/1000;
    const now = timestamp("2025-03-01"), ended = timestamp("2024-02-29");
    const s = await set(), req = schedule(s.space_id);
    await data(op("schedule", req));
    await data(op("cancel", req));
    const other = crypto.randomUUID();
    const insert = (receipt:string, when:number, state:string) =>
      db.prepare("INSERT INTO ops_loss_requests(receipt,space_id,created_at,deadline,requested_by,key_epoch,state,ended_at,ended_by)" +
        " VALUES(?,?,?,?,'fixture',0,?,?,'fixture')").bind(receipt,s.space_id,when-604800,when,state,when);
    await db.batch([
      db.prepare("UPDATE ops_loss_requests SET created_at=?,deadline=?,ended_at=? WHERE receipt=?")
        .bind(ended-604800,ended,ended,req.receipt),
      ...Array.from({length:16}, (_,i) => insert(crypto.randomUUID(), ended, i%2 ? "closed" : "access")),
      insert(other, timestamp("2024-03-01")+1, "manual"),
    ]);
    const active = schedule(s.space_id);
    await data(op("schedule",active));
    const count = () => db.prepare("SELECT count(*) n FROM ops_loss_requests WHERE ended_at=?").bind(ended).first("n");
    const events = (ref:string) => db.prepare("SELECT count(*) n FROM " + LOSS_EVENTS + " WHERE receipt=?")
      .bind(ref).first("n");
    await db.prepare("INSERT INTO feedback(submission_id,created_at,type,content) VALUES('kept',?,'suggestion','문의')").bind(ended).run();
    await maintain(db,now-1);
    expect(await count()).toBe(17);
    expect(await events(req.receipt)).toBe(2);
    const budget = db.prepare("UPDATE rate_hits SET count=? WHERE bucket='estimated_writes' AND subject='all' AND window_start=?");
    await budget.bind(CRON_CEILING,dayStart()).run();
    await maintain(db,now);
    expect(await count()).toBe(17);
    await budget.bind(0,dayStart()).run();
    await maintain(db,now);
    expect(await count()).toBe(1);
    expect(await events(req.receipt)).toBe(0);
    expect((await op("status",req)).status).toBe(404);
    await maintain(db,now);
    await maintain(db,now);
    expect(await count()).toBe(0);
    expect(await events(other)).toBe(2);
    expect(await events(active.receipt)).toBe(1);
    await data(op("cancel",active));
    expect((await op("schedule",schedule(s.space_id))).status).toBe(200);
    expect(await db.prepare("SELECT content FROM feedback WHERE submission_id='kept'").first("content")).toBe("문의");
    expect(await db.prepare("SELECT status FROM spaces WHERE id=?").bind(s.space_id).first("status")).toBe("active");
    const plan = await db.prepare("EXPLAIN QUERY PLAN SELECT seq FROM ops_loss_requests WHERE ended_at IS NOT NULL" +
      " AND unixepoch(ended_at,'unixepoch','+1 year')<=? ORDER BY unixepoch(ended_at,'unixepoch','+1 year'),seq LIMIT 16")
      .bind(now).all<{detail:string}>();
    expect(plan.results.map(row=>row.detail).join(" ")).toContain("ops_loss_expiry");
  });

  it("rolls back cancellation on a failed exchange and protects the recovered space without a later visit", async () => {
    const a = await set(), b = await ok(signup());
    await ok(nick(b.key, "이웃"));
    const req = schedule(a.space_id), neighbor = schedule(b.space_id, crypto.randomUUID(), { nickname: "이웃" });
    await data(op("schedule", req));
    await ok(op("schedule", neighbor));
    const original = await db.prepare("SELECT key_hash FROM spaces WHERE id=?").bind(a.space_id).first("key_hash");
    // An injected storage failure AFTER cancellation must roll back the code, key and audit together.
    await db.prepare("CREATE TRIGGER fixture_fail_exchange BEFORE UPDATE OF key_hash ON spaces" +
      " BEGIN SELECT RAISE(ABORT,'fixture write failure'); END").run();
    try {
      expect((await recover(a.recovery_codes[0])).status).toBe(500);
    } finally { await db.prepare("DROP TRIGGER fixture_fail_exchange").run(); }
    expect(await db.prepare("SELECT key_hash FROM spaces WHERE id=?").bind(a.space_id).first("key_hash")).toBe(original);
    expect(await db.prepare("SELECT count(*) n FROM recovery_codes WHERE space_id=? AND used_at IS NOT NULL")
      .bind(a.space_id).first("n")).toBe(0);
    await denied(recover("unknown-code"), 403, "forbidden");
    await denied(call("/api/spaces/recover", "POST", undefined, { code: a.recovery_codes[0], turnstile: "wrong" }), 403, "forbidden");
    expect((await data(op("status", req))).audit.map(row => row.action)).toEqual(["scheduled"]);
    const deadline = await db.prepare("UPDATE ops_loss_requests SET created_at=unixepoch()-604785,deadline=unixepoch()+15" +
      " WHERE receipt=? RETURNING deadline").bind(req.receipt).first<number>("deadline");
    const attempts = await Promise.all([recover(a.recovery_codes[0]), recover(a.recovery_codes[0])]);
    expect(attempts.map(r => r.status).sort()).toEqual([200, 403]);
    expect(await attempts.find(r => r.ok)!.json()).toMatchObject({ space_id: a.space_id, loss_cancelled: true });
    const ended = await data(op("status", req));
    expect(ended.audit.map(({actor, action}) => [actor, action])).toEqual([["o_default","scheduled"],["recovery","access"]]);
    expect((await data(op("status", neighbor))).state).toBe("pending");
    await ok(op("cancel", neighbor));
    const { maintain } = await import("../src/maintenance");
    await maintain(db, deadline!, 0);
    expect(await db.prepare("SELECT status FROM spaces WHERE id=?").bind(a.space_id).first("status")).toBe("active");
    expect((await ok(recover(a.recovery_codes[1]))).loss_cancelled).toBe(false);
  });

  it("uses the database deadline for recovery and never reopens a space racing the due sweep", async () => {
    const s = await set(), req = schedule(s.space_id);
    await ok(op("schedule", req));
    await db.prepare("UPDATE ops_loss_requests SET created_at=unixepoch()-604800,deadline=unixepoch() WHERE receipt=?")
      .bind(req.receipt).run();
    const replacement = await ok(recover(s.recovery_codes[0]));
    expect(replacement.loss_cancelled).toBe(false);
    expect((await data(op("status", req))).state).toBe("pending");
    const { maintain } = await import("../src/maintenance");
    const [response] = await Promise.all([recover(s.recovery_codes[1]), maintain(db, Math.floor(Date.now()/1000)+1, 0)]);
    expect([200,403]).toContain(response.status);
    if (response.ok) expect(await response.json()).toMatchObject({ loss_cancelled: false });
    expect((await data(op("status", req))).audit.map(e => e.action)).toEqual(["scheduled","closed"]);
    await denied(call("/api/me","GET",replacement.key), 403,"forbidden");
  });

  it("expires access and manual notices after 24 hours without discarding their audit records", async () => {
    const s = await set(), r = await room(s.key), guest = await member(r.room_id,s.key,"게스트","human");
    for (const manual of [false, true]) {
      const req = schedule(s.space_id);
      await ok(op("schedule", req));
      if (manual) await ok(op("cancel", req));
      else await ok(call("/api/me", "GET", s.key));
      const state = manual ? "manual" : "access";
      const guestRead = () => data(call("/api/rooms/"+r.room_id+"/messages?latest=1", "GET", guest.key));
      await db.prepare("UPDATE ops_loss_requests SET ended_at=unixepoch()-86300 WHERE receipt=?").bind(req.receipt).run();
      expect((await guestRead()).loss_state).toBe(state);
      await db.prepare("UPDATE ops_loss_requests SET ended_at=unixepoch()-86400 WHERE receipt=?").bind(req.receipt).run();
      expect((await data(call("/api/me", "GET", s.key))).loss_state).toBeNull();
      expect((await guestRead()).loss_state).toBeNull();
      expect((await data(op("status",req))).state).toBe(state);
    }
  });

  it("normalizes optional nicknames at enrollment and edit, enforces unique ownership and charges duplicates",async()=>{
    const create = (nickname:unknown) => call("/api/spaces","POST",undefined,{invite,turnstile:testToken,nickname});
    const attempts = await Promise.all([create("  ＳＫＹ   방  "),create("sky 방")]);
    expect(attempts.map(r=>r.status).sort()).toEqual([200,409]);
    const one = await attempts.find(r=>r.status===200)!.json<Reply>();
    expect((await data(call("/api/me","GET",one.key))).nickname).toBe("sky 방");
    const old = await ok(signup());
    expect((await data(call("/api/me","GET",old.key))).nickname).toBeNull();
    await denied(nick(old.key,"SKY 방"),409,"nickname_taken");
    for (const contact of ["010-1234-5678","010_1234_5678","010.1234 5678","０１０＿１２３４＿５６７８","٠١٠_١٢٣٤_٥٦٧٨"])
      expect((await nick(old.key,contact)).status).toBe(400);
    expect((await create("010_1234_5678")).status).toBe(400);
    await ok(nick(old.key,"sky_24"));
    expect((await nick(old.key,"a@example.test")).status).toBe(400);
    await ok(nick(one.key,"")); await ok(nick(old.key,"sky 방"));
    expect(await db.prepare("SELECT used FROM invite_codes").first("used")).toBe(2);
    const r = await room(old.key), guest = await member(r.room_id,old.key,"가람","human");
    expect((await nick(guest.key,"변경")).status).toBe(403);
    expect((await call("/api/nicknames?nickname=sky")).status).not.toBe(200);
    expect(await db.prepare("SELECT count FROM rate_hits WHERE bucket='auth_fail_day'").first("count")).toBe(1);
  });
  it("only counts valid same-space credential use, including human, bot header, URL and body transports",async()=>{
    const s=await set(), r=await room(s.key), h=await member(r.room_id,s.key,"손님","human"), bot=await member(r.room_id,s.key,"나래");
    const addressBot=await member(r.room_id,s.key,"주소 비서","assistant","get");
    const b=await ok(signup()), other=await room(b.key), legacy="/r/"+r.room_id, v2="/api/rooms/"+r.room_id;
    let request=schedule(s.space_id);
    await ok(op("schedule",request));
    await call("/healthz"); await call("/api/public-stats"); await call("/api/me","GET",b.key);
    await call("/api/rooms/"+other.room_id+"/messages","GET",h.key);
    await call("/api/rooms/"+other.room_id+"/messages","GET",s.key);
    await call(v2+"/messages","GET",newKey("amk_"));
    expect((await call(legacy+"/read?k="+bot.key)).status).toBe(403);
    expect((await data(op("status",request))).state).toBe("pending");
    const uses = [
      ()=>call("/api/me","GET",s.key), ()=>call(v2+"/messages?latest=1","GET",h.key),
      ()=>call(legacy+"/read","GET",bot.key), ()=>call(legacy+"/read?k="+addressBot.key), ()=>call(legacy+"/messages","GET",h.key),
      ()=>call(legacy+"/send","POST",undefined,{k:bot.key,text:"합성 보냄"}),
      ()=>call(legacy+"/send?k="+addressBot.key+"&text=x"),
      ()=>call(v2+"/image/1","GET",h.key), ()=>call("/api/rooms","GET",s.key)
    ];
    for(const [i,use] of uses.entries()){
      if(i) { request=schedule(s.space_id); await ok(op("schedule",request)); }
      await use();
      const ended=await data(op("status",request));
      expect(ended.state).toBe("access");
      expect(ended.audit.map(e=>e.action)).toEqual(["scheduled","access"]);
    }
    expect((await data(call("/api/me","GET",s.key))).loss_state).toBe("access");
  });
  it("closes once at the seven-day boundary, preserves the 24-hour physical grace and the audit after purge",async()=>{
    const {maintain,CRON_CEILING}=await import("../src/maintenance");
    const s=await set(),r=await room(s.key),h=await member(r.room_id,s.key,"손님","human");
    const request=schedule(s.space_id), q=await data(op("schedule",request));
    await maintain(db,q.deadline-1,0);
    expect((await data(op("status",request))).state).toBe("pending");
    await db.prepare("INSERT INTO rate_hits(bucket,subject,window_start,count) VALUES('estimated_writes','all',?,?)"+
      " ON CONFLICT DO UPDATE SET count=excluded.count").bind(dayStart(),CRON_CEILING).run();
    await maintain(db,q.deadline,0); expect((await dataDirect()).state).toBe("pending");
    await db.prepare("DELETE FROM rate_hits WHERE bucket='estimated_writes'").run();
    await Promise.all([maintain(db,q.deadline,0),maintain(db,q.deadline,0)]);
    const ended=await data(op("status",request));
    expect([ended.state,ended.ended_at]).toEqual(["closed",q.deadline]);
    expect(ended.audit.map(e=>e.action)).toEqual(["scheduled","closed"]);
    expect((await call("/api/me","GET",s.key)).status).toBe(403);
    expect((await call("/api/rooms/"+r.room_id+"/messages","GET",h.key)).status).toBe(403);
    expect(await db.prepare("SELECT count(*) n FROM recovery_codes WHERE space_id=?").bind(s.space_id).first("n")).toBe(0);
    await maintain(db,q.deadline+86399,0);expect(await db.prepare("SELECT id FROM rooms WHERE id=?").bind(r.room_id).first()).toBeTruthy();
    for(let i=0;i<3;i++)await maintain(db,q.deadline+86400,0);
    expect(await db.prepare("SELECT id FROM spaces WHERE id=?").bind(s.space_id).first()).toBeNull();
    expect((await data(op("schedule",request))).state).toBe("closed");
    async function dataDirect(){return (await db.prepare("SELECT state FROM ops_loss_requests WHERE receipt=?").bind(request.receipt).first<{state:string}>())!;}
  });
});

it("keeps an accessed space during later expiry and cannot restore a closure on a late concurrent login",async()=>{
  const {maintain}=await import("../src/maintenance"), s=await ok(signup()), r=await room(s.key);
  const human=await member(r.room_id,s.key,"나래","human");
  await ok(call("/api/me/nickname","PATCH",s.key,{nickname:"시계"}));
  const reserve=async()=>{
    const receipt=crypto.randomUUID();
    const reply=await lossFixture("schedule",{space_id:s.space_id,receipt});
    expect(reply.status).toBe(200);
    return receipt;
  };
  const lookup=async(receipt:string)=>(await lossFixture("status",{receipt})).json<{state:string}>();
  const a=await reserve();
  await db.prepare("UPDATE ops_loss_requests SET created_at=unixepoch()-604770,deadline=unixepoch()+30 WHERE receipt=?").bind(a).run();
  const path="/api/rooms/"+r.room_id+"/messages?latest=1";
  await ok(call(path,"GET",human.key));
  await maintain(db,Math.floor(Date.now()/1000)+60,0);
  expect((await lookup(a)).state).toBe("access");
  const b=await reserve();
  await db.prepare("UPDATE ops_loss_requests SET created_at=unixepoch()-604800,deadline=unixepoch() WHERE receipt=?").bind(b).run();
  await ok(call(path,"GET",human.key));
  expect((await lookup(b)).state).toBe("pending");
  await Promise.all([maintain(db,Math.floor(Date.now()/1000)+1,0),call(path,"GET",human.key)]);
  expect((await lookup(b)).state).toBe("closed");
  expect((await call(path,"GET",human.key)).status).toBe(403);
});

it("keeps late requests on hold during epoch closure and cancels a restored older generation",async()=>{
  const s=await ok(signup()),receipt=crypto.randomUUID();
  await ok(call("/api/me/nickname","PATCH",s.key,{nickname:"복구공간"}));
  await ok(lossFixture("schedule",{space_id:s.space_id,receipt}));
  await db.prepare("UPDATE ops_loss_requests SET created_at=unixepoch()-604801,deadline=unixepoch()-1 WHERE receipt=?").bind(receipt).run();
  await purge({...local,KEY_EPOCH:"closed"});
  const read=()=>db.prepare("SELECT state,ended_by FROM ops_loss_requests WHERE receipt=?").bind(receipt).first();
  expect(await read()).toEqual({state:"pending",ended_by:null});
  await purge({...local,KEY_EPOCH:"1"});
  expect(await read()).toEqual({state:"manual",ended_by:"epoch_change"});
  expect(await db.prepare("SELECT status FROM spaces WHERE id=?").bind(s.space_id).first("status")).toBe("active");
});

it("cancels on authenticated GET-ticket send and closed-epoch revocation, and recovery, while an unrelated route leaves a reservation",async()=>{
  const s=await ok(signup()), r=await room(s.key);
  const bot=await member(r.room_id,s.key,"주소 비서","assistant","get");
  await ok(call("/api/me/nickname","PATCH",s.key,{nickname:"추가경로"}));
  const reserve=async()=>{
    const receipt=crypto.randomUUID();
    await ok(lossFixture("schedule",{receipt,space_id:s.space_id}));
    return receipt;
  };
  const check=async(receipt:string,state:string)=>
    expect((await (await lossFixture("status",{receipt})).json<{state:string}>()).state).toBe(state);
  const reading=await call("/r/"+r.room_id+"/read?k="+bot.key);
  expect(reading.status).toBe(200);
  const ticket=/^# 보내기 확인값: (amt_v2_[\w-]+)$/m.exec(await reading.text())?.[1];
  expect(ticket).toBeTruthy();
  const a=await reserve();
  const query=new URLSearchParams({k:bot.key,c:ticket!,text:"정상 주소 답변"});
  expect((await call("/r/"+r.room_id+"/send?"+query)).status).toBe(200);
  await check(a,"access");
  const b=await reserve();
  expect((await call("/api/unrelated-path","GET",s.key)).status).toBe(404);
  await check(b,"pending");
  const replacement=await ok(recover(s.recovery_codes[0]));
  expect(replacement.loss_cancelled).toBe(true);
  await check(b,"access");
  const c=await reserve();
  expect((await call("/api/me","GET",s.key)).status).toBe(403);
  await check(c,"pending");
  await ok(call("/api/rooms/"+r.room_id+"/participants/"+bot.participant_id+"/revoke","POST",replacement.key,{},
    {...local,KEY_EPOCH:"closed"}));
  await check(c,"access");
});

it("targets stable space IDs if a nickname is reassigned outside a user-authenticated operation",async()=>{
  const a=await ok(signup()), b=await ok(signup());
  await ok(call("/api/me/nickname","PATCH",a.key,{nickname:"예약표"}));
  const receipt=crypto.randomUUID();
  const response=await lossFixture("schedule",{receipt,space_id:a.space_id});
  expect(response.status).toBe(200);
  const {deadline}=await response.json<{deadline:number}>();
  await db.batch([db.prepare("UPDATE spaces SET nickname=NULL WHERE id=?").bind(a.space_id),
    db.prepare("UPDATE spaces SET nickname='예약표' WHERE id=?").bind(b.space_id)]);
  const {maintain}=await import("../src/maintenance");
  await maintain(db,deadline,0);
  expect(await db.prepare("SELECT status FROM spaces WHERE id=?").bind(a.space_id).first("status")).toBe("deleted");
  expect((await call("/api/me","GET",b.key)).status).toBe(200);
});

it("applies only a listed free room scene with the current room owner's credential and expected prior scene", async () => {
  const owner=await ok(signup()), stranger=await ok(signup()), first=await room(owner.key);
  const second=await ok(call("/api/rooms","POST",owner.key,{name:"다른 회의실"}));
  const guest=await member(first.room_id,owner.key,"동료","human");
  const bot=await member(first.room_id,owner.key,"피클");
  const path="/api/rooms/"+first.room_id+"/room_scene";
  const current=async (key:string,url=path)=>(await (await call(url,"GET",key)).json<{room_scene:string}>()).room_scene;
  const patch=(key:string,id:string,prior="gureumsongi-study",version="1.0.0")=>
    call(path,"PATCH",key,{product_id:id,version,expected_scene:prior});
  expect(await current(guest.key)).toBe("gureumsongi-study");
  await denied(patch(guest.key,"forest-office"),403,"forbidden");
  await denied(patch(bot.key,"forest-office"),403,"forbidden");
  await denied(patch(stranger.key,"forest-office"),404,"not_found");
  await denied(patch(owner.key,"missing"),400,"invalid");
  await denied(patch(owner.key,"forest-office","gureumsongi-study","1.9.0"),400,"invalid");
  await ok(patch(owner.key,"forest-office"));
  await denied(patch(owner.key,"dark-office"),409,"settings_changed");
  expect(await current(guest.key)).toBe("forest-office");
  expect(await current(owner.key,"/api/rooms/"+second.room_id+"/room_scene")).toBe("gureumsongi-study");
  await env.DB.prepare("UPDATE rooms SET room_scene='retired-pack' WHERE id=?").bind(first.room_id).run();
  await ok(patch(owner.key,"dark-office","retired-pack")); expect(await current(owner.key)).toBe("dark-office");
});

it("polls notification metadata without consuming unread messages or revealing bodies", async () => {
  const owner=await ok(signup()), first=await room(owner.key);
  const guest=await member(first.room_id,owner.key,"동료","human");
  const bot=await member(first.room_id,owner.key,"피클");
  const path="/api/rooms/"+first.room_id;
  const actor=(await ok(call(path+"/participants","GET",owner.key))).participants.find((p:{is_owner:boolean})=>p.is_owner);
  type Snapshot = {next:number; unread:number; events:{id:number; sender:string; mentioned:boolean}[]};
  const check=async (url:string)=>{
    const response=await call(url,"GET",owner.key);
    expect(response.status).toBe(200);
    return response.json<Snapshot>();
  };
  const initial=await check(path+"/notifications");
  expect(initial.events).toEqual([]);
  const message=(key:string,text:string)=>ok(call(path+"/messages","POST",key,{text}));
  await message(guest.key,"새 회의 안건");
  await message(owner.key,"자기 글");
  await message(guest.key,"@{"+actor!.participant_id+"} 확인해 주세요");
  const read=()=>check(path+"/notifications?since="+initial.next);
  const result=await read();
  expect(result.unread).toBe(2);
  expect(result.events).toHaveLength(2);
  expect(result.events.map((e:{mentioned:boolean})=>e.mentioned)).toEqual([false,true]);
  for(const e of result.events)expect(Object.keys(e).sort()).toEqual(["id","mentioned","sender"]);
  expect((await read()).unread).toBe(2);
  await denied(call(path+"/notifications","GET",bot.key),403,"forbidden");
  await ok(call(path+"/participants/"+guest.participant_id+"/revoke","POST",owner.key));
  await denied(call(path+"/notifications","GET",guest.key),403,"forbidden");
});

it("applies the daily post budget, retention and image controls to scoped agent requests", async () => {
  const owner = await ok(signup());
  const { room_id } = await room(owner.key);
  const path = "/api/rooms/" + room_id;
  const agent = await ok(call(path + "/participants", "POST", owner.key, { name: "Probe", kind: "assistant", agent_scope: "attach" }));
  const headers = { "x-mailbox-key": agent.key, "x-mailbox-agent": "1", "content-type": "application/json" };
  const ask = await ok(call(path + "/messages", "POST", owner.key, { text: "@Probe, check" }));
  const reply = () => worker.fetch(new Request("http://127.0.0.1" + path + "/messages", {
    headers, method: "POST", body: JSON.stringify({ reply_to: ask.id, text: "scoped reply" }),
  }), local);
  await ok(call("/api/me", "PATCH", owner.key, { daily_post_limit: 1 }));
  expect(await (await reply()).json()).toMatchObject({ error: "quota", scope: "space_posts" });
  await ok(call("/api/me", "PATCH", owner.key, { daily_post_limit: 500 }));
  await db.prepare("UPDATE spaces SET request_day=?,request_write_estimate=? WHERE id=?")
    .bind(dayStart(), DEFAULT_SPACE_DAILY_WRITE_LIMIT, owner.space_id).run();
  expect(await (await reply()).json()).toMatchObject({ error: "quota" });
  await db.prepare("UPDATE spaces SET request_write_estimate=0 WHERE id=?").bind(owner.space_id).run();
  const image = () => worker.fetch(new Request("http://127.0.0.1" + path + "/image?reply_to=" + ask.id, {
    method: "POST", headers: { ...headers, "content-type": "image/png" }, body: new Uint8Array([1]),
  }), { ...local, IMAGE_UPLOADS: "off" });
  await denied(image(), 503, "image_disabled");
  await db.prepare("UPDATE messages SET created_at=unixepoch()-86400*60 WHERE id=?").bind(ask.id).run();
  await denied(reply(), 409, "assistant_reply_required");
  const history = await worker.fetch(new Request("http://127.0.0.1" + path + "/messages?since=0", { headers }), local);
  expect(await history.json()).toMatchObject({ messages: [] });
  expect(await db.prepare("SELECT count(*) FROM messages WHERE participant_id=?").bind(agent.participant_id).first("count(*)")).toBe(0);
  expect(await db.prepare("SELECT key_hash FROM participants WHERE id=?").bind(agent.participant_id).first("key_hash"))
    .toBe("agent:v1:" + await sha256hex(agent.key));
});

it("confirms an assistant's own round trip and recovers a duplicate setup without its key", async () => {
  const owner = await ok(signup());
  const { room_id } = await room(owner.key);
  const path = `/api/rooms/${room_id}`;
  const spec = { name: "가".repeat(32), kind: "assistant", agent_scope: "reply",
    role_note: "업무".repeat(80) + "\n두 번째 줄", creation_id: crypto.randomUUID() };
  const create = (body = spec) => call(path + "/participants", "POST", owner.key, body);
  await denied(create({ ...spec, name: " " }), 400, "invalid");
  expect((await ok(call(path + "/participants", "GET", owner.key))).participants).toHaveLength(1);
  const pair = await Promise.all([ok(create()), ok(create())]);
  const agent = pair.find(result => result.key)!;
  expect(pair.filter(result => result.key)).toHaveLength(1);
  expect(pair.find(result => !result.key)).toMatchObject({ participant_id: agent.participant_id, recovered: true });
  const pathMember = path + "/participants/" + agent.participant_id;
  const connection = pathMember + "/connection";
  const status = async (expected: string) => expect(await ok(call(connection, "GET", owner.key))).toEqual({ status: expected });
  const guest = await member(room_id, owner.key, "게스트", "human");
  await denied(call(connection, "GET", guest.key), 403, "forbidden");
  const another = await ok(signup());
  const otherRoom = await room(another.key);
  await denied(call(connection, "GET", another.key), 404, "not_found");
  await denied(call(`/api/rooms/${otherRoom.room_id}/participants/${agent.participant_id}/connection`, "GET", another.key),
    404, "not_found");
  await status("pending");
  const target = `@{${agent.participant_id}}`;
  const post = (text: string) => ok(call(path + "/messages", "POST", owner.key, { text }));
  const first = await post(target + " 확인 1");
  await ok(call(path + "/messages", "POST", owner.key,
    { text: "사용자가 옮긴 답", reply_to: first.id, relayed_for: agent.participant_id }));
  const second = await post(target + " 확인 2");
  const headers = { "x-mailbox-key": agent.key, "x-mailbox-agent": "1", "content-type": "application/json" };
  await ok(worker.fetch(new Request("http://127.0.0.1" + path + "/messages?since=0", { headers }), local));
  await status("read");
  await ok(worker.fetch(new Request("http://127.0.0.1" + path + "/messages", {
    headers, method: "POST", body: JSON.stringify({ reply_to: second.id, text: "비서의 직접 답글" }),
  }), local));
  await status("round_trip");
  const clone = await ok(call("/api/rooms", "POST", owner.key, { name: "복제 검증 방", clone_assistants: [agent.participant_id] }));
  expect((await ok(call(`/api/rooms/${clone.room_id}/participants`, "GET", owner.key))).participants)
    .toContainEqual(expect.objectContaining({ name: spec.name, participant_id: expect.not.stringMatching(agent.participant_id) }));
  await ok(call(pathMember, "PATCH", owner.key, { assistant_enabled: false }));
  await status("off");
  await ok(call(pathMember, "PATCH", owner.key, { assistant_enabled: true }));
  await ok(call(pathMember + "/reissue", "POST", owner.key));
  await status("pending");
  await ok(call(pathMember + "/revoke", "POST", owner.key));
  await status("revoked");
  const seats = (await ok(call(path + "/participants", "GET", owner.key))).participants;
  expect(seats.filter(seat => seat.kind === "assistant")).toEqual([expect.objectContaining({
    participant_id: agent.participant_id, name: spec.name, role_note: spec.role_note,
  })]);
});

it.each([true, false])("serializes scoped replies and preserves legacy room policy (auto=%s)", async enabled => {
  const owner = await ok(signup());
  const { room_id } = await room(owner.key);
  const path = "/api/rooms/" + room_id;
  const first = await member(room_id, owner.key, "Lead");
  const second = await ok(call(path + "/participants", "POST", owner.key, { kind: "assistant", name: "Follow", agent_scope: "reply" }));
  await ok(call(path, "PATCH", owner.key, { assistant_auto_reply: enabled }));
  const post = (key: string, text: string, reply_to?: number) =>
    call(path + "/messages", "POST", key, { text, reply_to });
  const answer = (reply_to: number, text: string) => worker.fetch(new Request("http://127.0.0.1" + path + "/messages", {
    method: "POST", headers: { "content-type": "application/json", "x-mailbox-key": second.key, "x-mailbox-agent": "1" },
    body: JSON.stringify({ reply_to, text }),
  }), local);
  const unsolicited = post(first.key, "legacy spontaneous answer");
  if (enabled) await ok(unsolicited);
  else await denied(unsolicited, 409, "assistant_reply_required");
  const uncalled = await ok(post(owner.key, "Follow, ordinary reference"));
  await denied(answer(uncalled.id, "not explicitly called"), 409, "assistant_reply_required");
  const ordered = await ok(post(owner.key, "@Lead → @Follow, compare"));
  await denied(answer(ordered.id, "out of order"), 409, "assistant_reply_required");
  const previous = await ok(post(first.key, "first response", ordered.id));
  const replies = await Promise.all([answer(previous.id, "second response A"), answer(previous.id, "second response B")]);
  expect(replies.map(r => r.status).sort()).toEqual([200,409]);
  expect(await replies.find(r => r.status === 409)!.json()).toMatchObject({ error: "assistant_reply_required" });
  const accepted = await replies.find(r => r.status === 200)!.json<{ id: number }>();
  const rows = await db.prepare("SELECT id,reply_to FROM messages WHERE participant_id=? AND room_id=?")
    .bind(second.participant_id, room_id).all();
  expect(rows.results).toEqual([{ id: accepted.id, reply_to: previous.id }]);
  const targets = await db.prepare("SELECT reply_id FROM question_targets WHERE question_id=? ORDER BY step")
    .bind(ordered.id).all();
  expect(targets.results).toEqual([{ reply_id: previous.id }, { reply_id: accepted.id }]);
  const nested = await ok(post(owner.key, "@Follow, another question", previous.id));
  await ok(answer(nested.id, "nested answer"));
});

it("accepts the mailbox HTTPS VAPID subject and preserves existing readiness checks", () => {
  const settings = { WEB_PUSH_PUBLIC_KEY: "A".repeat(87), WEB_PUSH_PRIVATE_JWK: "fixture" };
  for (const subject of ["https://mailbox.arsen-ai.com", "mailto:qa@example.invalid"]) {
    expect(pushReady({ ...settings, WEB_PUSH_SUBJECT: subject })).toBe(true);
  }
  for (const subject of [undefined, "", "mailto:bad", "mailto:qa @example.invalid",
    "http://mailbox.arsen-ai.com", "https://example.invalid", "https://mailbox.arsen-ai.com/",
    "https://mailbox.arsen-ai.com?test=1", "https://mailbox.arsen-ai.com#test", " https://mailbox.arsen-ai.com"]) {
    expect(pushReady({ ...settings, WEB_PUSH_SUBJECT: subject })).toBe(false);
  }
  const approved = { ...settings, WEB_PUSH_SUBJECT: "https://mailbox.arsen-ai.com" };
  expect(pushReady({ ...approved, WEB_PUSH_PUBLIC_KEY: "" })).toBe(false);
  expect(pushReady({ ...approved, WEB_PUSH_PRIVATE_JWK: undefined })).toBe(false);
});

it("restricts Chromium staging Push to its exact HTTPS origin and single registration token", () => {
  const valid = "https://jmt17.google.com/fcm/send/local-synthetic:token_1";
  expect(pushEndpoint(valid).href).toBe(valid);
  for (const endpoint of [
    valid.replace("https:", "http:"), valid.replace(".com/", ".com.example.invalid/"),
    valid.replace(".com/", ".com:8443/"), valid.replace(".com/", ".com:443/"),
    valid.replace("://", "://name@"), valid.replace("/fcm/send/", "/wp/"),
    valid.replace("/fcm/send/", "/log/"), valid.replace(":token", "%2Ftoken"),
    `${valid}/extra`, `${valid}?test=1`, `${valid}#test`,
  ]) expect(() => pushEndpoint(endpoint)).toThrow();
});

it.each([
  ["FCM", "https://fcm.googleapis.com/fcm/send/local-synthetic-only"],
  ["Chromium staging", "https://jmt17.google.com/fcm/send/local-synthetic-only"],
])("keeps %s Web Push empty, room-bound and revocable with explicit previews",async(_provider,endpoint)=>{
  const s=await ok(signup()), a=await room(s.key), b=await room(s.key);
  const human=await member(a.room_id,s.key,"방손님","human"), bot=await member(a.room_id,s.key);
  const key=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]) as CryptoKeyPair;
  const publicRaw=new Uint8Array(await crypto.subtle.exportKey("raw",key.publicKey) as ArrayBuffer);
  const pub=btoa(String.fromCharCode(...publicRaw)).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");
  const cfg={...local,WEB_PUSH_PUBLIC_KEY:pub,WEB_PUSH_PRIVATE_JWK:JSON.stringify(await crypto.subtle.exportKey("jwk",key.privateKey)),WEB_PUSH_SUBJECT:"mailto:qa@example.invalid"};
  const root="/api/rooms/"+a.room_id+"/push", receipt="9".repeat(64);
  const form={receipt,endpoint,hide_preview:true};
  const post=(path:string,credential:string|undefined,body:unknown)=>call(path,"POST",credential,body,cfg);
  const inbox=async(token=receipt)=> (await post("/api/push/inbox",undefined,{receipt:token})).json<{notice:null|{body:string;test:boolean}}>();
  expect((await (await call(root,"GET",human.key)).json<{available:boolean}>()).available).toBe(false);
  await denied(post(root,bot.key,form),403,"forbidden");
  await denied(post("/api/rooms/"+b.room_id+"/push",human.key,form),403,"forbidden");
  await denied(post(root,human.key,{...form,endpoint:"https://example.invalid/push"}),400,"invalid");
  await ok(post(root,human.key,form));
  const stored=await db.prepare("SELECT endpoint_seal,receipt_hash FROM room_web_push").first<{endpoint_seal:string;receipt_hash:string}>();
  expect(stored!.endpoint_seal).toMatch(/^gcm1\./);expect(stored!.receipt_hash).not.toBe(receipt);
  const pushes:RequestInit[]=[];
  vi.stubGlobal("fetch",vi.fn(async(url:string,init:RequestInit)=>{
    expect(url).toBe(endpoint);expect(init.body).toBeUndefined();expect(init.redirect).toBe("manual");
    const auth=new Headers(init.headers).get("authorization")!;
    expect(auth).toContain(", k="+pub);const jwt=auth.substring(8).split(",")[0].split(".");
    const decode=(s:string)=>Uint8Array.from(atob(s.replaceAll("-","+").replaceAll("_","/")),c=>c.charCodeAt(0));
    expect(JSON.parse(new TextDecoder().decode(decode(jwt[1])))).toMatchObject({
      aud: new URL(endpoint).origin, sub: cfg.WEB_PUSH_SUBJECT,
    });
    expect(await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"},key.publicKey,decode(jwt[2]),new TextEncoder().encode(jwt.slice(0,2).join(".")))).toBe(true);
    pushes.push(init);return new Response(null,{status:201});
  }));
  await ok(post(root+"/test",human.key,{receipt}));
  expect((await inbox()).notice?.test).toBe(true);expect((await inbox()).notice).toBeNull();
  await denied(post(root+"/test",human.key,{receipt}),429,"rate_limited");
  expect((await inbox("7".repeat(64))).notice).toBeNull();
  async function message(text:string,count:number){
    await ok(post("/api/rooms/"+a.room_id+"/messages",s.key,{text}));
    await vi.waitFor(()=>expect(pushes.length).toBe(count));
  }
  await message("비공개 본문",2);expect((await inbox()).notice?.body).toBe("새 글이 도착했습니다.");
  await ok(post(root,human.key,{...form,hide_preview:false}));await message("기기에서만 보는 미리보기",3);
  expect((await inbox()).notice?.body).toBe("기기에서만 보는 미리보기");
  await ok(call(root,"DELETE",human.key,{receipt},cfg));expect(await db.prepare("SELECT count(*) n FROM room_web_push").first("n")).toBe(0);
  await ok(post(root,human.key,form));await message("폐기 이후 표시 금지",4);
  await ok(call("/api/rooms/"+a.room_id+"/participants/"+human.participant_id+"/revoke","POST",s.key,{}));
  expect((await inbox()).notice).toBeNull();
});
