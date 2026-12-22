CREATE TABLE participant_ai_keys (
  participant_id TEXT PRIMARY KEY REFERENCES participants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider IN ('openai','gemini')),
  sealed_api_key TEXT NOT NULL CHECK(sealed_api_key LIKE 'gcm1.%'),
  model TEXT NOT NULL,
  daily_cap INTEGER NOT NULL CHECK(daily_cap BETWEEN 1 AND 10),
  revision TEXT NOT NULL,
  consented_at INTEGER NOT NULL
);

CREATE TABLE participant_ai_attempts (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  participant_id TEXT NOT NULL REFERENCES participants(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sent','failed')),
  PRIMARY KEY(message_id,participant_id)
);

CREATE TRIGGER erase_byok_on_revoke AFTER UPDATE OF revoked ON participants
WHEN NEW.revoked=1 AND OLD.revoked=0
BEGIN
  DELETE FROM participant_ai_keys WHERE participant_id=NEW.id;
END;
