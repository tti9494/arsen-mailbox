// 539 독립 보안 검수 필수 수정 4: 사람의 평상 방 읽기는 다시 기본 2점. 다른 시험이 만든 공간 수가 기본 청구를 바꾸지 않게 파일을 따로 둔다.
import { expect, it } from "vitest";
import { call, db, response, space } from "./assistant-fixture";
import { openProgress } from "../src/room-progress";
import { roomActions } from "../src/room-actions";

const usage = (id: string) => db.prepare("SELECT request_count c,request_write_estimate e FROM spaces WHERE id=?").bind(id).first<{ c: number; e: number }>();

it("4: an ordinary human poll costs the base 2 points again", async () => {
  const owner = await space();
  const room = await response(call("/api/rooms", owner.key, "POST", { name: "비용 측정방" }));
  const path = "/api/rooms/" + room.room_id;
  await response(call(path + "/participants", owner.key, "POST", { name: "비서", kind: "assistant" }));
  const guest = await response(call(path + "/participants", owner.key, "POST", { name: "손님", kind: "human" }));
  for (let i = 0; i < 5; i++) await response(call(path + "/messages", owner.key, "POST", { text: "글 " + i }));
  const first = await response(call(path + "/messages?latest=1&reactions_for=", owner.key));
  const last = first.messages.at(-1).id, ids = first.messages.map((m: any) => m.id).join(",");
  const measure = async (key: string, query: string, n = 10) => {
    await db.prepare("DELETE FROM rate_hits WHERE bucket IN ('read','space')").run();
    await db.prepare("UPDATE participants SET read_count=0 WHERE room_id=?").bind(room.room_id).run();
    await db.prepare("UPDATE spaces SET request_minute_count=0 WHERE id=?").bind(owner.id).run();
    const before = await usage(owner.id);
    for (let i = 0; i < n; i++) await response(call(path + "/messages?" + query, key));
    return ((await usage(owner.id))!.e - before!.e) / n;
  };
  expect(await measure(owner.key, `since=${last}&reactions_for=${ids}`)).toBe(2);
  expect(await measure(guest.key, `since=${last}&reactions_for=${ids}`)).toBe(2);
  expect(await measure(owner.key, "latest=1&reactions_for=")).toBe(2);
  // What the poll adds for a room without cards or progress: a few index probes, not the old fixed 174 rows.
  const now = Math.floor(Date.now() / 1000);
  const extra = (await openProgress(db, room.room_id, 0, now).all()).meta.rows_read + (await roomActions(db, room.room_id, now).all()).meta.rows_read;
  expect(extra).toBeLessThan(30);
});

