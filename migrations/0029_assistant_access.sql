ALTER TABLE participants ADD COLUMN assistant_enabled INTEGER NOT NULL DEFAULT 1
  CHECK (assistant_enabled IN (0,1) AND (assistant_enabled=1 OR (kind='assistant' AND is_owner=0)));
ALTER TABLE participants ADD COLUMN assistant_access_rev INTEGER NOT NULL DEFAULT 0;

-- A pause invalidates both ticket formats and any request authenticated before the pause.
CREATE TRIGGER pause_assistant AFTER UPDATE OF assistant_enabled ON participants
WHEN OLD.assistant_enabled=1 AND NEW.assistant_enabled=0
BEGIN
  UPDATE participants SET key_epoch=~key_epoch, ticket_generation=ticket_generation+1, assistant_access_rev=assistant_access_rev+1
    WHERE id=NEW.id;
  DELETE FROM send_tickets WHERE participant_id=NEW.id;
END;

-- KEY_EPOCH accepts only nonnegative values. Complementing the participant generation
-- preserves its original value and makes a paused credential unusable in v2.10.2 too.
CREATE TRIGGER resume_assistant_epoch AFTER UPDATE OF assistant_enabled ON participants
WHEN OLD.assistant_enabled=0 AND NEW.assistant_enabled=1 AND NEW.key_epoch<0 AND NEW.revoked=0
BEGIN
  UPDATE participants SET key_epoch=~key_epoch WHERE id=NEW.id;
END;

-- The old owner API explicitly issues a usable replacement, writing a new hash and
-- a valid generation together. The new API preserves OFF by issuing a masked generation.
CREATE TRIGGER legacy_reissue_assistant AFTER UPDATE OF key_hash ON participants
WHEN NEW.key_hash<>OLD.key_hash AND NEW.revoked=0 AND NEW.assistant_enabled=0 AND NEW.key_epoch>=0
BEGIN
  UPDATE participants SET assistant_enabled=1 WHERE id=NEW.id;
END;

-- The legacy roster cannot filter paused seats. Keep ordinary broadcasts available
-- to active recipients and refuse a relay chain that explicitly needs a paused seat.
CREATE TRIGGER skip_paused_question BEFORE INSERT ON question_targets
WHEN EXISTS (SELECT 1 FROM participants WHERE id=NEW.participant_id AND assistant_enabled=0)
BEGIN
  INSERT INTO v2_assertion SELECT 'not_found' WHERE NEW.step IS NOT NULL;
  SELECT RAISE(IGNORE);
END;

CREATE TRIGGER reject_paused_relay BEFORE INSERT ON messages
WHEN NEW.relayed_for IS NOT NULL AND EXISTS
     (SELECT 1 FROM participants WHERE id=NEW.relayed_for AND assistant_enabled=0)
BEGIN
  INSERT INTO v2_assertion VALUES ('not_found');
END;
