CREATE TABLE room_invites (
  room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  owner_key_hash TEXT NOT NULL, -- Rotating the space key also invalidates the shared link.
  key_epoch INTEGER NOT NULL,
  max_uses INTEGER NOT NULL CHECK(max_uses BETWEEN 1 AND 50),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK(used_count BETWEEN 0 AND max_uses),
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK(revoked IN (0,1)),
  created_at INTEGER NOT NULL
);

CREATE TABLE room_invite_members (
  participant_id TEXT PRIMARY KEY REFERENCES participants(id) ON DELETE CASCADE
);
