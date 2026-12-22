-- Additive. Old Workers ignore subscriptions and never send pushes.
CREATE TABLE room_web_push (
  receipt_hash TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  endpoint_hash TEXT NOT NULL,
  endpoint_seal TEXT NOT NULL,
  hide_preview INTEGER NOT NULL CHECK(hide_preview IN (0,1)),
  epoch INTEGER NOT NULL,
  pending_id INTEGER NOT NULL DEFAULT 0,
  consumed_id INTEGER NOT NULL DEFAULT 0,
  pending_test INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  last_test INTEGER NOT NULL DEFAULT 0,
  UNIQUE(room_id,participant_id,endpoint_hash)
);
CREATE INDEX room_web_push_recipient ON room_web_push(participant_id);
CREATE TRIGGER room_web_push_member_change AFTER UPDATE OF key_hash,key_epoch,revoked ON participants
WHEN NEW.key_hash<>OLD.key_hash OR NEW.key_epoch<>OLD.key_epoch OR NEW.revoked<>OLD.revoked
BEGIN DELETE FROM room_web_push WHERE participant_id=NEW.id; END;
CREATE TRIGGER room_web_push_space_change AFTER UPDATE OF key_hash,key_epoch,status ON spaces
WHEN NEW.key_hash<>OLD.key_hash OR NEW.key_epoch<>OLD.key_epoch OR NEW.status<>OLD.status
BEGIN DELETE FROM room_web_push WHERE room_id IN (SELECT id FROM rooms WHERE owner_id=OLD.id); END;
