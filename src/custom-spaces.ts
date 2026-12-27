import { json, newId, nowSeconds } from "./app";
import { checkSpaceCode, SPACE_CODE_MAX, SPACE_LIMIT, SPACE_NAME_MAX } from "../public/js/space-code.js";
import { cleanName, Refused } from "./policy";
import { requireSql } from "./transaction";

const SCENE = /^my-([\w-]{12})$/;
type Row = { id: string; name: string; code: string; has_previous: number; revision: number; updated_at: number };
type Owner = { id: string; guard: D1PreparedStatement };
const COLUMNS = "id,name,code,previous IS NOT NULL AS has_previous,revision,updated_at";
const shown = (row: Row) => ({ ...row, code: JSON.parse(row.code), has_previous: Boolean(row.has_previous) });

/** Rejects the whole code with a sentence that says where it went wrong; nothing is stored. */
function codeText(value: unknown) {
  const result = checkSpaceCode(value);
  if (!result.code) return { response: json({ error: "invalid_space_code", detail: result.error }, 400) };
  const text = JSON.stringify(result.code);
  return text.length > SPACE_CODE_MAX ? { response: json({ error: "invalid_space_code", detail: "공간 코드가 너무 깁니다." }, 400) } : { text };
}
function spaceName(value: unknown) {
  const name = cleanName(value);
  if ([...name].length > SPACE_NAME_MAX) throw new Refused("name_invalid");
  return name;
}

/** /api/custom-spaces: the owner's own designs. Guests only ever receive the code of the design their room uses. */
export async function customSpaces(db: D1Database, space: Owner, method: string, id: string | undefined, body: Record<string, unknown>) {
  const now = nowSeconds();
  const one = (key: string) => db.prepare(`SELECT ${COLUMNS} FROM custom_spaces WHERE id=? AND space_id=?`).bind(key, space.id);
  if (!id && method === "GET") {
    const [, own, rooms] = await db.batch<Row>([space.guard,
      db.prepare(`SELECT ${COLUMNS} FROM custom_spaces WHERE space_id=? ORDER BY created_at,rowid LIMIT ?`).bind(space.id, SPACE_LIMIT),
      db.prepare("SELECT id AS room_id,room_scene FROM rooms WHERE owner_id=? ORDER BY created_at,rowid LIMIT 200").bind(space.id)]);
    return json({ spaces: own.results.map(shown), rooms: rooms.results, limit: SPACE_LIMIT });
  }
  if (!id && method === "POST") {
    if (Object.keys(body).some((key) => !["name", "code"].includes(key))) throw new Refused("invalid");
    const name = spaceName(body.name), checked = codeText(body.code);
    if (checked.response) return checked.response;
    const key = newId();
    const rows = await db.batch<Row>([space.guard,
      requireSql(db, "quota", "(SELECT count(*) FROM custom_spaces WHERE space_id=?)<?", space.id, SPACE_LIMIT),
      db.prepare("INSERT INTO custom_spaces(id,space_id,name,code,created_at,updated_at) VALUES(?,?,?,?,?,?)").bind(key, space.id, name, checked.text!, now, now),
      one(key)]);
    return json(shown(rows.at(-1)!.results[0]));
  }
  if (!id || !/^[\w-]{12}$/.test(id)) throw new Refused("not_found");
  const mine = requireSql(db, "not_found", "EXISTS(SELECT 1 FROM custom_spaces WHERE id=? AND space_id=?)", id, space.id);
  if (method === "PATCH") {
    const undo = body.undo === true, keys = Object.keys(body);
    if (!Number.isSafeInteger(body.revision) || keys.some((key) => !(undo ? ["undo", "revision"] : ["name", "code", "revision"]).includes(key)) || keys.length < 2)
      throw new Refused("invalid");
    const name = body.name === undefined ? null : spaceName(body.name);
    const checked = body.code === undefined ? { text: null } : codeText(body.code);
    if ("response" in checked && checked.response) return checked.response;
    const revision = body.revision as number;
    // Undo swaps the two versions, so pressing it again brings the newer one back.
    const write = undo
      ? db.prepare("UPDATE custom_spaces SET code=previous,previous=code,revision=revision+1,updated_at=? WHERE id=? AND space_id=? AND revision=? AND previous IS NOT NULL")
        .bind(now, id, space.id, revision)
      : db.prepare("UPDATE custom_spaces SET name=COALESCE(?1,name),previous=CASE WHEN ?2 IS NULL OR ?2=code THEN previous ELSE code END," +
        "code=COALESCE(?2,code),revision=revision+1,updated_at=?3 WHERE id=?4 AND space_id=?5 AND revision=?6")
        .bind(name, checked.text ?? null, now, id, space.id, revision);
    const rows = await db.batch<Row>([space.guard, mine, write, one(id)]);
    return rows[2].meta.changes === 1 ? json(shown(rows[3].results[0])) : json({ error: "settings_changed" }, 409);
  }
  if (method === "DELETE") {
    const rows = await db.batch([space.guard, mine,
      db.prepare("DELETE FROM custom_spaces WHERE id=?1 AND space_id=?2 AND NOT EXISTS(SELECT 1 FROM rooms WHERE owner_id=?2 AND room_scene='my-'||?1)")
        .bind(id, space.id)]);
    return rows[2].meta.changes === 1 ? json({ deleted: true }) : json({ error: "space_in_use" }, 409);
  }
  throw new Refused("not_found");
}

export const customScene = (value: unknown) => typeof value === "string" ? SCENE.exec(value)?.[1] : undefined;
/** Reads a room's theme and, when it is one the owner made, its checked code. The join keeps it to that room's owner. */
export const roomSceneSql = "SELECT r.room_scene,c.code AS custom_code,c.name AS custom_name FROM rooms r" +
  " LEFT JOIN custom_spaces c ON c.space_id=r.owner_id AND r.room_scene='my-'||c.id WHERE r.id=?";
export type SceneRow = { room_scene: string; custom_code: string | null; custom_name: string | null };
export const sceneAnswer = (row: SceneRow, owner: boolean) => ({ room_scene: row.room_scene,
  ...(row.custom_code ? { custom: { name: owner ? row.custom_name : "방 주인이 만든 공간", code: JSON.parse(row.custom_code) } } : {}) });
