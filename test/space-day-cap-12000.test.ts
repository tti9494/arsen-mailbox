// 20261205: 운영 공간 상한 12,000(SPACE_DAILY_WRITE_LIMIT). 한 공간이 다 쓰면 그 공간만 공간 안내를 받고, 다른 공간은 그대로 쓴다.
import { expect, it } from "vitest";
import { call, db, local, response, space } from "./assistant-fixture";
import { dayStart } from "../src/budget";

it("a space past 12,000 gets its own notice while another space keeps reading and posting", async () => {
  const live = { ...local, SPACE_DAILY_WRITE_LIMIT: "12000" };
  const full = await space(), other = await space();
  await db.prepare("UPDATE spaces SET request_day=?,request_write_estimate=11999 WHERE id=?").bind(dayStart(), full.id).run();
  // 20261205: the owner's room list is still read (without writing); the space notice now comes with any write.
  const read = await call("/api/rooms", full.key, "GET", undefined, live);
  expect(read.status).toBe(200);
  expect(read.headers.get("x-mailbox-capacity")).toBe("space_day");
  const refused = await call("/api/rooms", full.key, "POST", { name: "한도 넘은 방" }, live);
  expect(refused.status).toBe(429);
  const body = await refused.json<Record<string, unknown>>();
  expect(body).toMatchObject({ error: "quota", scope: "space_day" });
  expect(String(body.message)).toContain("이 공간의 오늘 사용량 한도");
  const room = await response(call("/api/rooms", other.key, "POST", { name: "다른 공간" }, live));
  await response(call("/api/rooms/" + room.room_id + "/messages", other.key, "POST", { text: "안녕하세요" }, live));
  expect((await response(call("/api/rooms", other.key, "GET", undefined, live))).rooms).toHaveLength(1);
});
