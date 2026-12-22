ALTER TABLE rooms ADD COLUMN leader_participant_id TEXT;
ALTER TABLE rooms ADD COLUMN ai_chain_limit INTEGER NOT NULL DEFAULT 0 CHECK(ai_chain_limit IN (0,8));
ALTER TABLE rooms ADD COLUMN conversation_rev INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN ai_chain_root INTEGER;
CREATE TABLE assistant_chain_spend (
  root_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  participant_id TEXT NOT NULL,
  requests INTEGER NOT NULL,
  PRIMARY KEY(root_id,participant_id)
);

CREATE TRIGGER charge_assistant_chain AFTER INSERT ON messages
WHEN NEW.ai_chain_root IS NOT NULL
BEGIN
  INSERT INTO assistant_chain_spend(root_id,participant_id,requests)
  SELECT NEW.ai_chain_root,json_extract(value,'$.id'),1 FROM json_each(NEW.question_route) WHERE 1
  ON CONFLICT(root_id,participant_id) DO UPDATE SET requests=requests+1;
END;

CREATE TRIGGER conversation_revision AFTER UPDATE OF assistant_auto_reply,leader_participant_id,ai_chain_limit ON rooms
WHEN NEW.assistant_auto_reply<>OLD.assistant_auto_reply OR NEW.leader_participant_id IS NOT OLD.leader_participant_id
  OR NEW.ai_chain_limit<>OLD.ai_chain_limit
BEGIN
  UPDATE rooms SET conversation_rev=conversation_rev+1 WHERE id=NEW.id;
END;

CREATE TABLE assistant_chain_assertion (
  failure TEXT NOT NULL CONSTRAINT v2_assistant_chain_limit CHECK (failure<>'assistant_chain_limit')
);
