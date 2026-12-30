import { DailyCapacity } from "./budget";
import { LIMITS, Refused } from "./policy";

const denied = new WeakMap<D1Database, Map<string, number>>();

export function rejectRecentlyDenied(db: D1Database, source: string, credential: string, now: number) {
  const until = denied.get(db)?.get(source + ":" + credential) ?? 0;
  if (until > now) throw new Refused("rate_limited", until - now);
}

// Save only proven-invalid attempts after the shared limiter refuses to charge another failure.
export function rememberDenied(db: D1Database, source: string, credential: string, now: number) {
  let entries = denied.get(db);
  if (!entries) {
    entries = new Map();
    denied.set(db, entries);
  }
  const key = source + ":" + credential;
  entries.delete(key);
  if (entries.size >= 1024) entries.delete(entries.keys().next().value!);
  entries.set(key, now + 5);
}

const refused = new WeakMap<D1Database, Map<string, { minute: number; count: number; reason: Refused }>>();
type ReadSeat = { room_id: string; key_hash: string; space_guard?: unknown };

/** Runs a participant's read and remembers its refusals in this Worker only. A key refused as many times in a minute
 * as it may read is answered without the database until that minute ends; the reading position is untouched. */
export async function countRefusedReads<T>(db: D1Database, who: ReadSeat, now: number, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (reason) {
    if (!who.space_guard && reason instanceof Refused &&
        (reason.code === "rate_limited" || (reason instanceof DailyCapacity && reason.scope === "space_day"))) {
      let entries = refused.get(db);
      if (!entries) refused.set(db, entries = new Map());
      const key = who.room_id + ":" + who.key_hash, minute = Math.floor(now / 60), last = entries.get(key);
      entries.delete(key);
      if (entries.size >= 1024) entries.delete(entries.keys().next().value!);
      entries.set(key, { minute, count: last?.minute === minute ? last.count + 1 : 1, reason });
    }
    throw reason;
  }
}

export function rejectBusyReader(db: D1Database, credential: string, now: number) {
  const last = refused.get(db)?.get(credential);
  if (last?.minute !== Math.floor(now / 60) || last.count < LIMITS.read[0]) return;
  throw last.reason instanceof DailyCapacity ? last.reason : new Refused("rate_limited", 60 - now % 60);
}
