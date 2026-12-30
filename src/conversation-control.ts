import { Refused } from "./policy";
import type { QuestionTarget } from "./questions";
import { requireSql } from "./transaction";

export type ConversationPolicy = {
  assistant_auto_reply: number;
  leader_participant_id: string | null;
  ai_chain_limit: number;
  conversation_rev: number;
  /** 539: who answers this room's approval cards; null means the space owner. */
  approver_participant_id?: string | null;
};

export const conversationColumns = "r.leader_participant_id,r.ai_chain_limit,r.conversation_rev,r.approver_participant_id";

export function publicConversation(room: ConversationPolicy) {
  return {
    mode: room.leader_participant_id ? "leader" : room.assistant_auto_reply ? "ambient" : "mentioned",
    leader_participant_id: room.leader_participant_id,
    chain: room.ai_chain_limit === 8,
    revision: room.conversation_rev,
    context_isolation: true,
  };
}

export function conversationGuard(db: D1Database, room: string, revision: number) {
  return db.prepare("INSERT INTO retention_assertion(failure) SELECT 'policy_changed' WHERE NOT EXISTS" +
    "(SELECT 1 FROM rooms WHERE id=? AND conversation_rev=?)").bind(room, revision);
}

export async function conversationRoute(db: D1Database, guards: D1PreparedStatement[], room: string, method: string,
  body: Record<string, unknown>) {
  const read = db.prepare("SELECT assistant_auto_reply,leader_participant_id,ai_chain_limit,conversation_rev FROM rooms WHERE id=?")
    .bind(room);
  if (method === "GET") {
    const rows = await db.batch<ConversationPolicy>([...guards, read]);
    return publicConversation(rows.at(-1)!.results[0]);
  }
  if (method !== "PATCH") throw new Refused("not_found");
  const { mode, leader_participant_id: leader, chain, revision } = body;
  if (Object.keys(body).length !== 4 || (mode !== "ambient" && mode !== "mentioned" && mode !== "leader") ||
      typeof chain !== "boolean" || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0 ||
      (mode === "leader" ? typeof leader !== "string" || !/^[\w-]{12}$/.test(leader) : leader !== null))
    throw new Refused("invalid");
  if (typeof leader === "string") guards.push(requireSql(db, "not_found",
    "EXISTS(SELECT 1 FROM participants WHERE id=? AND room_id=? AND kind='assistant' AND is_owner=0" +
    " AND revoked=0 AND assistant_enabled=1 AND agent_scope IS NULL AND COALESCE(ai_type,'other')<>'hark'" +
    " AND NOT EXISTS(SELECT 1 FROM participant_ai_keys WHERE participant_id=?1))", leader, room));
  const rows = await db.batch<ConversationPolicy>([...guards, conversationGuard(db, room, revision),
    db.prepare("UPDATE rooms SET assistant_auto_reply=?,leader_participant_id=?,ai_chain_limit=? WHERE id=?")
      .bind(mode === "ambient" ? 1 : 0, leader as string | null, chain ? 8 : 0, room),
    read,
  ]);
  return publicConversation(rows.at(-1)!.results[0]);
}

// The selected app can manage its own memory. The server can limit only the mailbox data it returns.
export function memberVisibility(message: string, member: string, room: string) {
  return "(NOT EXISTS(SELECT 1 FROM rooms WHERE id=" + room +
    " AND leader_participant_id IS NOT NULL AND leader_participant_id<>" + member + ")" +
    " OR " + message + " IN (SELECT id FROM messages WHERE id=" + message + " AND participant_id=" + member + ")" +
    " OR EXISTS(SELECT 1 FROM question_targets WHERE question_id=" + message + " AND participant_id=" + member + ")" +
    // The turn before mine is found through its own reply, so each post costs a fixed few rows however many turns I had.
    " OR EXISTS(SELECT 1 FROM question_targets prior CROSS JOIN question_targets mine ON mine.question_id=prior.question_id" +
    " AND mine.participant_id=" + member + " WHERE prior.reply_id=" + message + " AND mine.preceding_reply_id=" + message + "))";
}

export function imageConversationGuard(db: D1Database, room: string, member: string, imageId: number) {
  return requireSql(db, "not_found", memberVisibility("?3","?2","?1"), room, member, imageId);
}

export async function chainParent(db: D1Database, room: string, author: string, parent: number, cutoff: number) {
  return db.prepare("SELECT q.id,q.ai_chain_root FROM question_targets t JOIN messages q ON q.id=t.question_id" +
    " JOIN messages p ON p.id=?3 AND p.room_id=?1 AND p.created_at>?4" +
    " WHERE q.room_id=?1 AND t.participant_id=?2 AND t.reply_id IS NULL AND q.created_at>?4" +
    " AND (q.id=?3 OR (t.step>1 AND t.preceding_reply_id=?3))" +
    " AND (q.human_origin=1 OR EXISTS(SELECT 1 FROM messages root WHERE root.id=q.ai_chain_root" +
    " AND root.room_id=?1 AND root.human_origin=1 AND root.created_at>?4)) AND NOT EXISTS" +
    " (SELECT 1 FROM question_targets prior WHERE prior.question_id=t.question_id AND prior.step<t.step AND prior.reply_id IS NULL)",
  ).bind(room, author, parent, cutoff).first<{ id: number; ai_chain_root: number | null }>();
}

export function chainLimit(db: D1Database, root: number, targets: QuestionTarget[], enabled: boolean, cutoff: number) {
  const prior = " FROM assistant_chain_spend WHERE root_id=?1";
  return db.prepare("INSERT INTO assistant_chain_assertion(failure) SELECT 'assistant_chain_limit'" +
    " WHERE NOT EXISTS(SELECT 1 FROM messages WHERE id=?1 AND created_at>?5 AND human_origin=1)" +
    " OR (SELECT COALESCE(sum(requests),0)" + prior + ")+?2>?3 OR EXISTS(SELECT 1 FROM json_each(?4) next" +
    " WHERE (SELECT requests" + prior + " AND participant_id=next.value)>=2)",
  ).bind(root, targets.length, enabled ? 8 : 1, JSON.stringify(targets.map(t => t.id)), cutoff);
}
