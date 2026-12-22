ALTER TABLE spaces ADD COLUMN nickname TEXT;
CREATE UNIQUE INDEX spaces_nickname ON spaces(nickname) WHERE nickname IS NOT NULL AND status='active';
CREATE INDEX spaces_loss_date ON spaces(created_at) WHERE nickname IS NULL AND status='active';

-- Keep the opaque receipt after physical cleanup for status checks and safe retries.
CREATE TABLE ops_loss_requests (
  seq INTEGER PRIMARY KEY,
  receipt TEXT NOT NULL UNIQUE,
  space_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deadline INTEGER NOT NULL CHECK(deadline=created_at+604800),
  requested_by TEXT NOT NULL,
  key_epoch INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','manual','access','closed')),
  ended_at INTEGER,
  ended_by TEXT,
  CHECK((state='pending' AND ended_at IS NULL AND ended_by IS NULL) OR
        (state<>'pending' AND ended_at IS NOT NULL AND ended_by IS NOT NULL))
);
CREATE UNIQUE INDEX ops_loss_pending ON ops_loss_requests(space_id) WHERE state='pending';
CREATE INDEX ops_loss_due ON ops_loss_requests(deadline,seq) WHERE state='pending';
CREATE INDEX ops_loss_space ON ops_loss_requests(space_id,seq DESC);
