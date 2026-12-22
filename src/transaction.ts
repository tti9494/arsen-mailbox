import { Refused } from "./policy";
import { DailyCapacity } from "./budget";

type Failure = "forbidden" | "quota" | "not_found" | "signup_closed" | "key_epoch_invalid" | "rate_limited";
export function requireSql(db: D1Database, code: Failure, condition: string, ...values: (string | number | null)[]) {
  return db.prepare(`INSERT INTO v2_assertion(failure) SELECT '${code}' WHERE NOT (${condition})`).bind(...values);
}

export class RoomCapacity extends Refused {
  constructor(readonly scope: "space_rooms" | "room_seats") { super("quota"); }
}

export function refusal(e: unknown): Refused | undefined {
  if (e instanceof Refused) return e;
  const roomScope = /CHECK constraint failed: room_capacity_(space_rooms|room_seats)/.exec(String(e))?.[1];
  if (roomScope === "space_rooms" || roomScope === "room_seats") return new RoomCapacity(roomScope);
  if (String(e).includes("CHECK constraint failed: capacity_daily_quota")) return new DailyCapacity();
  if (String(e).includes("CHECK constraint failed: capacity_space_daily_quota")) return new DailyCapacity(undefined, "space_day");
  if (String(e).includes("CHECK constraint failed: capacity_space_operation_quota")) return new DailyCapacity(undefined, "space_operation");
  const code =
    /CHECK constraint failed: v2_(forbidden|quota|not_found|signup_closed|key_epoch_invalid|rate_limited|policy_changed|assistant_reply_required|assistant_chain_limit)/.exec(
      String(e),
    )?.[1];
  if (code) return new Refused(code);
  if (String(e).includes("UNIQUE constraint failed: spaces.nickname")) return new Refused("nickname_taken");
  if (String(e).includes("UNIQUE constraint failed: participants.room_id, participants.name"))
    return new Refused("name_taken");
}
