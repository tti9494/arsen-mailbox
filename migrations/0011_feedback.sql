CREATE TABLE feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    submission_id TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    type TEXT NOT NULL CHECK(type IN ('bug', 'suggestion')),
    content TEXT NOT NULL,
    steps TEXT,
    device TEXT,
    status TEXT NOT NULL DEFAULT 'received' CHECK(status IN ('received', 'in_progress', 'done'))
);
