import { recordKeyIssuance } from "./key-issuance";
import { issued, newId, newKey, sha256hex, type Env } from "./app";
import { ASSISTANT_MIN_MINUTES, assistantDefault } from "./guide";
import { sealBody } from "./body-crypto";
import { Refused } from "./policy";
import { requireSql } from "./transaction";

const templates = {
  editorial: { label: "기획·글쓰기", scene: "gureumsongi-study",
    memo: "독자와 글의 목표를 먼저 적어 주세요. 개요를 정한 뒤 초안을 검토합니다.",
    roles: [{ name: "기획 비서", note: "독자와 목표를 정리하고 글의 개요를 만듭니다." },
      { name: "편집 비서", note: "초안의 구조와 표현을 검토하고 수정안을 제안합니다." }] },
  review: { label: "코드·QA 검수", scene: "dark-office",
    memo: "변경 목적과 테스트 결과를 공유해 주세요. 검수에서는 재현 조건과 영향을 함께 기록합니다.",
    roles: [{ name: "코드 검토", note: "호출 경로와 변경이 영향을 주는 동작을 확인합니다." },
      { name: "품질 검토", note: "재현 절차와 회귀 검증 결과를 기록합니다." }] },
  debate: { label: "찬반 토론", scene: "forest-office",
    memo: "하나의 토론 질문을 적어 주세요. 주장을 뒷받침할 근거와 반례를 함께 검토합니다.",
    roles: [{ name: "찬성 검토", note: "찬성 근거를 모으고 전제를 명확히 합니다." },
      { name: "반대 검토", note: "반례와 대안, 빠진 쟁점을 검토합니다." }] },
  welcome: { label: "가족·지인 안내", scene: "pink-pastel",
    memo: "이 방을 어떤 일에 쓰는지 알려 주세요. 안내 비서에게 질문할 수 있습니다.",
    roles: [{ name: "안내 비서", note: "질문에 짧게 답하고 다음에 할 일을 쉬운 말로 설명합니다." }] },
};

const cloneSource = " FROM participants p JOIN rooms r ON r.id=p.room_id" +
  " WHERE r.owner_id=? AND p.is_owner=0 AND p.kind='assistant' AND p.revoked=0";
const MAX_CLONES = 12;

export async function roomCreationOptions(db: D1Database, guard: D1PreparedStatement, spaceId: string) {
  const [, candidates] = await db.batch([guard,
    db.prepare("SELECT p.id AS participant_id,p.name,p.ai_type,p.assistant_enabled,r.name AS room_name" +
      cloneSource + " ORDER BY r.name,p.created_at,p.id").bind(spaceId)]);
  return {
    templates: Object.entries(templates).map(([id, { label, memo, roles }]) => ({ id, label, memo, roles: roles.map(r => r.name) })),
    candidates: candidates.results,
    max_clones: MAX_CLONES,
  };
}

export function roomCreationOptionsFrom(body: Record<string, unknown>) {
  const { template_id, clone_assistants } = body;
  if (template_id !== undefined && (typeof template_id !== "string" || !Object.hasOwn(templates, template_id)))
    throw new Refused("invalid");
  const from = clone_assistants ?? [];
  if (!Array.isArray(from) || from.length > MAX_CLONES ||
      from.some(id => typeof id !== "string" || !/^[\w-]{12}$/.test(id)) || new Set(from).size !== from.length)
    throw new Refused("invalid");
  const template = template_id === undefined ? undefined : templates[template_id as keyof typeof templates];
  return { from: from as string[], template };
}

export async function prepareRoomTemplate(env: Env, options: ReturnType<typeof roomCreationOptionsFrom>,
  spaceId: string, room: string, owner: string, epoch: number, name: string, origin: string) {
  const db = env.DB;
  const { from, template } = options;
  const roles = template?.roles ?? [];
  const additions = from.length + roles.length;
  const guards = additions ? [db.prepare("INSERT INTO room_capacity_assertion(failure)" +
    " SELECT 'room_seats' WHERE ?>(SELECT participant_limit FROM spaces WHERE id=?)").bind(1 + additions, spaceId)] : [];
  const keys: string[] = [];
  const statements: D1PreparedStatement[] = [];
  if (template) {
    const digest = await sha256hex(template.memo);
    const cipher = await sealBody(env, room, digest, template.memo);
    statements.push(db.prepare(
      "INSERT INTO messages(room_id,participant_id,body,body_seal,body_hash,created_at) VALUES(?,?,'',?,?,unixepoch())",
    ).bind(room, owner, cipher, digest));
  }
  const columns = "id,room_id,name,kind,key_hash,key_epoch,ai_type,delivery,interval_minutes,role_note," +
    "avatar_preset,avatar_rev,avatar_webp,assistant_enabled,created_at";
  for (const source of from) {
    const key = newKey("amk_");
    const pid = newId();
    keys.push(key);
    guards.push(requireSql(db, "not_found", "EXISTS(SELECT 1" + cloneSource + " AND p.id=?)", spaceId, source));
    const delivery = "CASE WHEN p.agent_scope IS NULL THEN p.delivery ELSE 'header' END";
    statements.push(db.prepare(
      "INSERT INTO participants(" + columns + ") SELECT ?,?,p.name,'assistant',?," +
      "CASE WHEN p.assistant_enabled=1 THEN ? ELSE ~? END,COALESCE(p.ai_type,'other')," + delivery +
      ",p.interval_minutes,p.role_note,p.avatar_preset,CASE WHEN p.avatar_webp IS NOT NULL THEN ? END," +
      "p.avatar_webp,p.assistant_enabled,unixepoch()" + cloneSource + " AND p.id=?" +
      " RETURNING id,name,ai_type,delivery,interval_minutes,assistant_enabled",
    ).bind(pid, room, await sha256hex(key), epoch, epoch, newId(), spaceId, source));
    statements.push(recordKeyIssuance(db, pid));
  }
  for (const { name: roleName, note } of roles) {
    const key = newKey("amk_");
    const pid = newId();
    keys.push(key);
    statements.push(db.prepare(
      "INSERT INTO participants(" + columns + ") VALUES(?,? ,?,'assistant',?,?,'other','header',?,?,NULL,NULL,NULL,1,unixepoch())" +
      " RETURNING id,name,ai_type,delivery,interval_minutes,assistant_enabled",
    ).bind(pid, room, roleName, await sha256hex(key), epoch, ASSISTANT_MIN_MINUTES, note));
    statements.push(recordKeyIssuance(db, pid));
  }
  type NewSeat = { id: string; name: string; ai_type: string; delivery: string; interval_minutes: number | null; assistant_enabled: number };
  const connections = (rows: D1Result[]) => keys.map((key, i) => {
    // Each seat insertion is followed by its issuance receipt in the same D1 batch.
    const seat = rows.at((i - keys.length) * 2)!.results[0] as NewSeat;
    const interval = seat.interval_minutes ?? ASSISTANT_MIN_MINUTES;
    const result = issued(origin, room, name, seat.id, seat.name, "assistant", key, seat.ai_type, seat.delivery, interval);
    return { participant_id: seat.id, name: seat.name, assistant_enabled: Boolean(seat.assistant_enabled),
      manual: assistantDefault(seat.ai_type).delivery === "manual",
      connection_text: result.assistant_text };
  });
  return { guards, statements, connections, scene: template?.scene, additions };
}

export async function prepareRoomCreation(env: Env, options: ReturnType<typeof roomCreationOptionsFrom>,
  spaceId: string, room: string, owner: string, epoch: number, name: string, origin: string) {
  const db = env.DB;
  const template = await prepareRoomTemplate(env, options, spaceId, room, owner, epoch, name, origin);
  return {
    ...template,
    guards: [
      db.prepare("INSERT INTO room_capacity_assertion(failure) SELECT 'space_rooms'" +
        " WHERE (SELECT count(*) FROM rooms WHERE owner_id=?1)>=(SELECT room_limit FROM spaces WHERE id=?1)").bind(spaceId),
      ...template.guards,
    ],
    statements: [
      db.prepare("INSERT INTO rooms(id,owner_id,name,room_scene,created_at) VALUES(?,?,?,?,unixepoch())")
        .bind(room, spaceId, name, template.scene ?? "gureumsongi-study"),
      db.prepare("INSERT INTO participants(id,room_id,name,kind,is_owner,key_hash,key_epoch,created_at)" +
        " VALUES(?,?,'공간 주인','human',1,?,?,unixepoch())")
        .bind(owner, room, await sha256hex(newKey("internal_")), epoch),
      ...template.statements,
    ],
  };
}
