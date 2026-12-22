CREATE TABLE plaza_sessions (
  digest TEXT PRIMARY KEY,
  parent TEXT NOT NULL REFERENCES account_sessions(digest) ON DELETE CASCADE
);
CREATE INDEX plaza_session_parent ON plaza_sessions(parent);
