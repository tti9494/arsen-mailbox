-- Existing and in-flight old-writer rows keep their literal text, even if it resembles an envelope.
ALTER TABLE messages ADD COLUMN body_seal TEXT NOT NULL DEFAULT 'legacy-v0';

-- A legacy body stays immutable up to the guarded replacement; the migration never binds its plaintext to an UPDATE.
CREATE TRIGGER immutable_legacy_body BEFORE UPDATE OF body,body_seal ON messages
WHEN NEW.body_seal='legacy-v0' AND (OLD.body_seal<>'legacy-v0' OR NEW.body<>OLD.body)
BEGIN
  SELECT RAISE(ABORT,'immutable_message_body');
END;

CREATE TABLE body_backfill (
  id INTEGER PRIMARY KEY CHECK(id=1),
  upper_id INTEGER,
  cursor INTEGER NOT NULL DEFAULT 0,
  day INTEGER NOT NULL DEFAULT 0,
  batches INTEGER NOT NULL DEFAULT 0,
  blocked INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0
);
INSERT INTO body_backfill(id) VALUES(1);

-- The first reserved page freezes the old-writer range. A stale binary cannot silently add plaintext after it.
CREATE TRIGGER fence_legacy_inserts BEFORE INSERT ON messages
WHEN NEW.body_seal='legacy-v0' AND EXISTS(SELECT 1 FROM body_backfill WHERE id=1 AND upper_id IS NOT NULL)
BEGIN
  SELECT RAISE(ABORT,'legacy_writer_closed');
END;
