CREATE TABLE room_gifts (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  sender_id TEXT NOT NULL,
  room_name TEXT,
  template_id TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','accepted','cancelled')),
  recipient_id TEXT,
  room_id TEXT,
  expires_at INTEGER NOT NULL,
  cleanup_at INTEGER NOT NULL,
  CHECK(
    (state='pending' AND room_name IS NOT NULL AND recipient_id IS NULL AND room_id IS NULL)
    OR (state='cancelled' AND room_name IS NULL AND template_id IS NULL AND recipient_id IS NULL AND room_id IS NULL)
    OR (state='accepted' AND room_name IS NULL AND template_id IS NULL AND recipient_id IS NOT NULL AND room_id IS NOT NULL)
  )
);
CREATE INDEX room_gifts_sender ON room_gifts(sender_id,expires_at) WHERE state='pending';
CREATE INDEX room_gifts_cleanup ON room_gifts(cleanup_at);

CREATE TRIGGER revoke_room_gifts_on_space_change AFTER UPDATE OF key_hash,key_epoch,status ON spaces
WHEN OLD.key_hash<>NEW.key_hash OR OLD.key_epoch<>NEW.key_epoch OR OLD.status<>NEW.status
BEGIN
  UPDATE room_gifts SET state='cancelled',room_name=NULL,template_id=NULL
  WHERE sender_id=OLD.id AND state='pending' AND expires_at>unixepoch();
END;
