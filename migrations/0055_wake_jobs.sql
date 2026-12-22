-- Stage 2 (pickle) one-line wake job queue & receipts.
-- Standalone table with no FK cascades so a Worker-only rollback remains safe.
CREATE TABLE wake_jobs (
    job_id TEXT PRIMARY KEY,
    app_id TEXT NOT NULL,
    package_id TEXT NOT NULL,
    room_id TEXT NOT NULL,
    post_id INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN (
        'pending',
        'sent',
        'skipped_locked',
        'skipped_rate_limited',
        'skipped_busy_expired',
        'aborted_node_mismatch',
        'aborted_paused',
        'suppressed_dedupe',
        'error'
    )),
    reason TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    executed_at INTEGER,
    returned_screen TEXT CHECK (returned_screen IS NULL OR returned_screen IN ('home', 'screen_off', 'unchanged')),
    hop_count INTEGER NOT NULL DEFAULT 1 CHECK (hop_count >= 1 AND hop_count <= 2),
    max_hops INTEGER NOT NULL DEFAULT 2 CHECK (max_hops = 2),
    updated_at INTEGER NOT NULL
);

CREATE INDEX idx_wake_jobs_pull ON wake_jobs(app_id, status, expires_at, created_at);
CREATE INDEX idx_wake_jobs_room ON wake_jobs(room_id, created_at DESC);
