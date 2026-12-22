-- Assistant API, stage 1. Every table is new, so an earlier Worker ignores them after a Worker-only rollback.

-- A space holds at most one connection per provider. A second key for the same provider has no row to live in,
-- which is what keeps same-provider account rotation out of the fallback order.
CREATE TABLE ai_connections (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider IN ('groq','gemini','openai')),
  tier TEXT NOT NULL CHECK(tier IN ('free','paid')),
  model TEXT NOT NULL CHECK(length(model) BETWEEN 1 AND 80),
  sealed_api_key TEXT NOT NULL CHECK(sealed_api_key LIKE 'gcm1.%'),
  key_hint TEXT NOT NULL CHECK(length(key_hint)<=4),
  revision TEXT NOT NULL,
  -- A paid connection is unusable until its owner sets a daily ceiling.
  daily_token_cap INTEGER NOT NULL CHECK(daily_token_cap BETWEEN 0 AND 5000000 AND (tier='paid' OR daily_token_cap>0)),
  needs_check INTEGER NOT NULL DEFAULT 0 CHECK(needs_check IN (0,1)),
  -- Reserved for the routing stage: the space's default dispatcher model.
  control_default INTEGER NOT NULL DEFAULT 0 CHECK(control_default IN (0,1)),
  consented_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(space_id, provider)
);
CREATE UNIQUE INDEX ai_connections_control ON ai_connections(space_id) WHERE control_default=1;

-- Keyed by provider, not by connection: replacing a key keeps the day's spend and the provider's cooldown.
CREATE TABLE ai_provider_days (
  space_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  day INTEGER NOT NULL,
  tokens INTEGER NOT NULL DEFAULT 0 CHECK(tokens>=0),
  requests INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  alerted INTEGER NOT NULL DEFAULT 0 CHECK(alerted IN (0,1)),
  PRIMARY KEY(space_id, provider, day)
) WITHOUT ROWID;
CREATE INDEX ai_provider_days_age ON ai_provider_days(day);

CREATE TABLE ai_provider_cooldowns (
  space_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  until INTEGER NOT NULL,
  PRIMARY KEY(space_id, provider)
) WITHOUT ROWID;

CREATE TABLE room_ai_settings (
  room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  -- Free tiers whose provider may review prompts are used only after the room owner agrees.
  free_review_consent_at INTEGER,
  allow_paid INTEGER NOT NULL DEFAULT 0 CHECK(allow_paid IN (0,1)),
  -- Reserved for the routing stage: this room's dispatcher model.
  control_connection_id TEXT
);

CREATE TABLE room_assistants (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  slug TEXT NOT NULL CHECK(length(slug) BETWEEN 2 AND 32),
  name TEXT NOT NULL,
  sealed_role TEXT NOT NULL CHECK(sealed_role LIKE 'gcm1.%'),
  role_rev TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),
  daily_cap INTEGER NOT NULL DEFAULT 30 CHECK(daily_cap BETWEEN 1 AND 500),
  max_output_tokens INTEGER NOT NULL DEFAULT 500 CHECK(max_output_tokens BETWEEN 16 AND 2000),
  access_rev INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  UNIQUE(room_id, slug)
);

CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  -- The issuing space. A room that changes hands never carries its old keys to the new owner's connections.
  space_id TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE CHECK(key_hash LIKE 'api:v1:%'),
  key_hint TEXT NOT NULL CHECK(length(key_hint)<=4),
  label TEXT,
  scopes TEXT NOT NULL CHECK(scopes IN ('list','chat','list,chat')),
  assistant_id TEXT REFERENCES room_assistants(id) ON DELETE CASCADE,
  key_epoch INTEGER NOT NULL,
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX api_keys_room ON api_keys(room_id);
CREATE INDEX api_keys_space ON api_keys(space_id);

-- Counts only. No prompt, answer or credential is ever written here.
CREATE TABLE ai_usage (
  day INTEGER NOT NULL,
  space_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  api_key_id TEXT NOT NULL,
  assistant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  requests INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  fallbacks INTEGER NOT NULL DEFAULT 0,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(day, api_key_id, assistant_id, provider, model)
) WITHOUT ROWID;
CREATE INDEX ai_usage_room ON ai_usage(room_id, day);

-- Explicit triggers as well as the foreign keys: the existing room and space triggers delete with
-- statements that must not depend on the connection's foreign-key setting.
CREATE TRIGGER delete_room_ai BEFORE DELETE ON rooms BEGIN
  DELETE FROM api_keys WHERE room_id=OLD.id;
  DELETE FROM room_assistants WHERE room_id=OLD.id;
  DELETE FROM room_ai_settings WHERE room_id=OLD.id;
END;

CREATE TRIGGER detach_room_ai AFTER UPDATE OF owner_id ON rooms
WHEN NEW.owner_id IS NOT OLD.owner_id
BEGIN
  DELETE FROM api_keys WHERE room_id=NEW.id;
  DELETE FROM room_assistants WHERE room_id=NEW.id;
  DELETE FROM room_ai_settings WHERE room_id=NEW.id;
END;

-- A closed space loses its provider keys and its API keys at once, not at the later cleanup.
CREATE TRIGGER close_space_ai AFTER UPDATE OF status ON spaces
WHEN NEW.status='deleted' AND OLD.status<>'deleted'
BEGIN
  DELETE FROM ai_connections WHERE space_id=NEW.id;
  DELETE FROM api_keys WHERE space_id=NEW.id;
  DELETE FROM ai_provider_cooldowns WHERE space_id=NEW.id;
END;

CREATE TRIGGER delete_space_ai BEFORE DELETE ON spaces BEGIN
  DELETE FROM ai_connections WHERE space_id=OLD.id;
  DELETE FROM api_keys WHERE space_id=OLD.id;
  DELETE FROM ai_provider_cooldowns WHERE space_id=OLD.id;
  DELETE FROM ai_provider_days WHERE space_id=OLD.id;
END;

-- A replaced or recovered space key retires every API key issued under the earlier one, so a key issued by
-- someone who held a stolen space key does not outlive the rotation.
CREATE TRIGGER retire_api_keys_on_space_key AFTER UPDATE OF key_hash,key_epoch ON spaces
WHEN NEW.key_hash<>OLD.key_hash OR NEW.key_epoch<>OLD.key_epoch
BEGIN
  DELETE FROM api_keys WHERE space_id=NEW.id;
END;

-- Removing the connection a room points at clears the reserved setting.
CREATE TRIGGER forget_control_connection AFTER DELETE ON ai_connections BEGIN
  UPDATE room_ai_settings SET control_connection_id=NULL WHERE control_connection_id=OLD.id;
END;
