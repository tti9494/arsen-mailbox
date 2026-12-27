// 옛 판본이 만든 자료를 새 판본이 그대로 여는지 본다. 옛 코드로 서버를 켜 방·비서·열쇠·초대를 만들고, 같은 자료로 새 코드를 켠다.
// 사용: node test/local-old-data.mjs <옛 판본의 저장소 폴더>   (node_modules와 test/local-ui-server.mjs가 있어야 한다)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const old = resolve(process.argv[2]), dir = mkdtempSync(join(tmpdir(), "mailbox-old-")), port = 18300 + Math.floor(Math.random() * 400);
async function run(cwd, name, work) {
  const fixture = join(dir, name + ".json");
  const child = spawn(process.execPath, ["test/local-ui-server.mjs", fixture, "--images", `--state=${join(dir, "data")}`, `--port=${port}`], { cwd, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((done, fail) => { child.stdout.on("data", (t) => String(t).includes("ready") && done()); child.on("exit", (c) => fail(new Error("server exit " + c))); });
  const { base, invite } = JSON.parse(readFileSync(fixture, "utf8"));
  const ask = async (path, key, method = "GET", body, status = 200) => {
    const response = await fetch(base + path, { method, headers: { "content-type": "application/json",
      ...(key ? key.startsWith("ams_") ? { authorization: "Bearer " + key } : { "x-mailbox-key": key } : {}) }, body: body && JSON.stringify(body) });
    const data = await response.json().catch(() => ({}));
    assert.equal(response.status, status, `${name} ${method} ${path.replace(/[\w-]{12,}/g, "…")} ${data.error}`);
    return data;
  };
  try { return await work(ask, invite); }
  finally { const gone = new Promise((done) => child.on("exit", done)); child.kill("SIGTERM"); await gone; }
}
const pass = (text) => console.log("됨  " + text);
try {
  const made = await run(old, "old", async (ask, invite) => {
    const space = await ask("/api/spaces", null, "POST", { invite, turnstile: "XXXX.DUMMY.TOKEN.XXXX" });
    const { room_id: room } = await ask("/api/rooms", space.key, "POST", { name: "옛 방" });
    const at = `/api/rooms/${room}`;
    const bot = await ask(at + "/participants", space.key, "POST", { name: "피클", kind: "assistant", ai_type: "pickle", delivery: "get", interval_minutes: 10 });
    const guest = await ask(at + "/participants", space.key, "POST", { name: "손님", kind: "human" });
    const shared = await ask(at + "/invites", space.key, "POST", { max_uses: 3 });
    await ask(at + "/messages", space.key, "POST", { text: "@피클 옛 글" });
    await ask(at + "/room_scene", space.key, "PATCH", { product_id: "forest-office", version: "1.0.0", expected_scene: "gureumsongi-study" });
    const { messages } = await ask(`/r/${room}/messages`, bot.key);
    await ask(`/r/${room}/send`, bot.key, "POST", { text: "옛 답", reply_to: messages.at(-1).id });
    return { space, room, at, bot, guest, shared };
  });
  pass("옛 판본에서 방, 비서, 사람 초대, 공유 초대, 글, 공간 테마를 만듦");
  await run(process.cwd(), "new", async (ask) => {
    const { space, at, room, bot, guest, shared } = made;
    const { rooms } = await ask("/api/rooms", space.key);
    assert.deepEqual(rooms.map((r) => [r.room_id, r.name]), [[room, "옛 방"]]);
    pass("공간 열쇠로 옛 방이 열림");
    const { messages } = await ask(at + "/messages?latest=1", space.key);
    assert.deepEqual(messages.map((m) => m.text), ["@피클 옛 글", "옛 답"]);
    pass("옛 글이 그대로 읽힘");
    const { participants } = await ask(at + "/participants", space.key);
    assert.deepEqual(participants.filter((p) => !p.is_owner).map((p) => p.name).sort(), ["손님", "피클"]);
    assert.equal((await ask(at + "/room_scene", space.key)).room_scene, "forest-office");
    pass("참가자와 고른 공간 테마가 그대로");
    await ask(at + "/messages", space.key, "POST", { text: "@피클 새 글" });
    assert.deepEqual(await ask(`/r/${room}/new`, bot.key), { new: true });
    const read = await ask(`/r/${room}/messages`, bot.key);
    await ask(`/r/${room}/send`, bot.key, "POST", { text: "새 답", reply_to: read.messages.at(-1).id });
    assert.deepEqual(await ask(`/r/${room}/new`, bot.key), { new: false });
    pass("옛 비서 열쇠로 읽고 답함(새로 연결하지 않음)");
    await ask(at + "/messages?latest=1", guest.key);
    pass("옛 사람 초대 열쇠로 방이 열림");
    const token = /ami_room_[\w-]+/.exec(shared.link)[0];
    const joined = await ask("/api/invites/join", null, "POST", { room_id: room, invite: token, name: "새 손님", turnstile: "XXXX.DUMMY.TOKEN.XXXX" });
    await ask(at + "/messages?latest=1", /amk_[\w-]+/.exec(joined.link)[0]);
    pass("옛 공유 초대 링크로 새 사람이 들어옴");
    const list = await ask("/api/custom-spaces", space.key).catch(() => null);
    if (list) { assert.deepEqual(list.spaces, []); pass("공간 꾸미기 자리는 빈 채로 시작"); }
  });
} finally { rmSync(dir, { recursive: true, force: true }); }
