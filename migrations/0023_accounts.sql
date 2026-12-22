CREATE TABLE accounts (
  id TEXT PRIMARY KEY, email TEXT NOT NULL
);
CREATE TABLE account_sessions (
  digest TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL, epoch INTEGER NOT NULL, fresh_until INTEGER NOT NULL DEFAULT 0, fresh_action TEXT
);
CREATE INDEX account_session_expiry ON account_sessions(expires);
CREATE TABLE account_flows (
  digest TEXT PRIMARY KEY, state TEXT NOT NULL, verifier TEXT NOT NULL, nonce TEXT NOT NULL,
  expires INTEGER NOT NULL, prior_session TEXT, provider TEXT NOT NULL, linking INTEGER NOT NULL, epoch INTEGER NOT NULL
);
CREATE INDEX account_flow_expiry ON account_flows(expires);
CREATE TABLE account_spaces (
  space_id TEXT PRIMARY KEY REFERENCES spaces(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE
);
CREATE INDEX account_spaces_owner ON account_spaces(account_id);
CREATE TABLE account_notices (
  id INTEGER PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  space_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind='space_key_replaced')
);
CREATE INDEX account_notices_recipient ON account_notices(account_id,id);

CREATE TABLE account_methods (
  provider TEXT NOT NULL, subject TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  password_hash TEXT, PRIMARY KEY(provider,subject), UNIQUE(account_id,provider)
);
CREATE TABLE account_challenges (
  digest TEXT PRIMARY KEY, purpose TEXT NOT NULL, email TEXT NOT NULL, expires INTEGER NOT NULL,
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE, session_digest TEXT REFERENCES account_sessions(digest) ON DELETE CASCADE, epoch INTEGER NOT NULL
);
CREATE INDEX account_challenge_expiry ON account_challenges(expires);
