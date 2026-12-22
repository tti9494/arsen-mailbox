-- 539 (나): approval cards. An assistant asks before an action that saves, sends, publishes, pays, deletes or shares;
-- the room's designated approver answers once. Reads never wait, take no card and leave no row.
-- The state machine and the audit trail are enforced here, so no Worker path can skip or reverse a step.

-- NULL: the space owner approves. Otherwise one human participant of this room.
ALTER TABLE rooms ADD COLUMN approver_participant_id TEXT;

CREATE TABLE room_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  requester_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  question_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK(kind IN ('save','send','publish','pay','delete','share','synthetic')),
  summary TEXT NOT NULL CHECK(length(summary) BETWEEN 1 AND 200),
  -- 0 once the summary was replaced by a placeholder (conversation cleared, its question deleted, or a day after the end).
  summary_kept INTEGER NOT NULL DEFAULT 1 CHECK(summary_kept IN (0,1)),
  target_hash TEXT NOT NULL CHECK(length(target_hash)=64),
  state TEXT NOT NULL CHECK(state IN ('pending','approved','denied','executing','succeeded','failed','expired')),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  decided_by TEXT,
  decided_at INTEGER,
  execution_id TEXT UNIQUE,
  result_ref INTEGER,
  failure_code TEXT,
  updated_at INTEGER NOT NULL,
  updated_by TEXT NOT NULL
);
CREATE INDEX room_actions_room ON room_actions(room_id, id DESC);
CREATE INDEX room_actions_open ON room_actions(room_id, requester_id) WHERE state IN ('pending','approved','executing');
-- Every foreign key column is indexed, so deleting a message or a participant never walks this table.
CREATE INDEX room_actions_requester ON room_actions(requester_id);
CREATE INDEX room_actions_question ON room_actions(question_id) WHERE question_id IS NOT NULL;
-- Bounded sweeps: cards whose time ran out, and summaries kept a day after the card ended.
CREATE INDEX room_actions_due ON room_actions(expires_at) WHERE state IN ('pending','approved');
CREATE INDEX room_actions_summary_due ON room_actions(updated_at)
  WHERE summary_kept=1 AND state IN ('denied','succeeded','failed','expired');

-- Append-only while the room is live. Reads are not recorded (they never wait and take no card).
CREATE TABLE room_action_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  action_id INTEGER NOT NULL,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  actor TEXT NOT NULL,
  event TEXT NOT NULL,
  state TEXT NOT NULL,
  target_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX room_action_audit_room ON room_action_audit(room_id, id);

CREATE TRIGGER room_action_audit_fixed BEFORE UPDATE ON room_action_audit
BEGIN SELECT RAISE(ABORT, 'room_action_audit_append_only'); END;

-- Kept while the room belongs to an active space. A room that was detached (owner '!closed-room') or whose space was
-- deleted is drained by maintenance in bounded pages before the room row itself goes.
CREATE TRIGGER room_action_audit_kept BEFORE DELETE ON room_action_audit
WHEN EXISTS (SELECT 1 FROM rooms r JOIN spaces s ON s.id=r.owner_id WHERE r.id=OLD.room_id AND s.status='active')
BEGIN SELECT RAISE(ABORT, 'room_action_audit_append_only'); END;

-- Only forward steps. Anything else aborts the statement and with it the request's batch.
CREATE TRIGGER room_action_forward BEFORE UPDATE OF state ON room_actions
WHEN NOT (
  (OLD.state='pending' AND NEW.state IN ('approved','denied','expired')) OR
  (OLD.state='approved' AND NEW.state IN ('executing','expired')) OR
  (OLD.state='executing' AND NEW.state IN ('succeeded','failed'))
) OR NEW.revision<>OLD.revision+1 OR NEW.target_hash<>OLD.target_hash OR NEW.kind<>OLD.kind OR NEW.room_id<>OLD.room_id
  OR NEW.requester_id<>OLD.requester_id
BEGIN SELECT RAISE(ABORT, 'room_action_backward'); END;

CREATE TRIGGER room_action_requested AFTER INSERT ON room_actions
BEGIN
  INSERT INTO room_action_audit(action_id,room_id,revision,actor,event,state,target_hash,created_at)
  VALUES(NEW.id,NEW.room_id,NEW.revision,NEW.updated_by,'request',NEW.state,NEW.target_hash,NEW.created_at);
END;

CREATE TRIGGER room_action_stepped AFTER UPDATE OF state ON room_actions
BEGIN
  INSERT INTO room_action_audit(action_id,room_id,revision,actor,event,state,target_hash,created_at)
  VALUES(NEW.id,NEW.room_id,NEW.revision,NEW.updated_by,NEW.state,NEW.state,NEW.target_hash,NEW.updated_at);
END;

-- An approver who leaves the room (revoked or removed) stops being one; the owner approves again.
CREATE TRIGGER room_approver_revoked AFTER UPDATE OF revoked ON participants
WHEN NEW.revoked=1 AND OLD.revoked=0
BEGIN UPDATE rooms SET approver_participant_id=NULL WHERE id=NEW.room_id AND approver_participant_id=NEW.id; END;

-- A card's question deleted (single delete, retention): its summary goes with it, and an open card can no longer be answered.
CREATE TRIGGER room_action_question_gone AFTER UPDATE OF question_id ON room_actions
WHEN OLD.question_id IS NOT NULL AND NEW.question_id IS NULL
BEGIN
  UPDATE room_actions SET state='expired',revision=revision+1,updated_at=unixepoch(),updated_by='system'
    WHERE id=NEW.id AND state IN ('pending','approved');
  UPDATE room_actions SET summary='(글이 지워져 요약도 지웠습니다)',summary_kept=0 WHERE id=NEW.id AND summary_kept=1;
END;
