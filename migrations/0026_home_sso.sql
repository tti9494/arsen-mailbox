CREATE TABLE account_generations (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  generation INTEGER NOT NULL
);
ALTER TABLE account_sessions ADD COLUMN audience TEXT NOT NULL DEFAULT 'home' CHECK(audience IN ('home','mailbox'));
ALTER TABLE account_sessions ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account_sessions ADD COLUMN parent_digest TEXT REFERENCES account_sessions(digest) ON DELETE CASCADE;
CREATE INDEX account_sessions_parent ON account_sessions(parent_digest);
CREATE INDEX account_sessions_account ON account_sessions(account_id);
CREATE TABLE sso_transactions (
  state TEXT PRIMARY KEY, browser_hash TEXT NOT NULL UNIQUE, verifier TEXT NOT NULL, challenge TEXT NOT NULL,
  client TEXT NOT NULL, callback TEXT NOT NULL, destination TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE INDEX sso_tx_expiry ON sso_transactions(expires);
CREATE TABLE sso_codes (
  digest TEXT PRIMARY KEY, state TEXT NOT NULL UNIQUE REFERENCES sso_transactions(state) ON DELETE CASCADE,
  parent TEXT NOT NULL REFERENCES account_sessions(digest) ON DELETE CASCADE, account_id TEXT NOT NULL,
  generation INTEGER NOT NULL, epoch INTEGER NOT NULL, expires INTEGER NOT NULL
);
CREATE INDEX sso_code_parent ON sso_codes(parent);
CREATE INDEX sso_code_expiry ON sso_codes(expires);
