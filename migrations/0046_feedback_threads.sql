CREATE TABLE feedback_authors (
    feedback_id INTEGER PRIMARY KEY REFERENCES feedback(id) ON DELETE CASCADE,
    author_hash TEXT NOT NULL
);
CREATE INDEX feedback_authors_inbox ON feedback_authors(author_hash, feedback_id DESC);

CREATE TABLE feedback_replies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    feedback_id INTEGER NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
    actor TEXT NOT NULL CHECK(actor IN ('operator', 'author')),
    request_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    content TEXT NOT NULL,
    read_at INTEGER,
    UNIQUE(feedback_id, actor, request_id)
);
CREATE INDEX feedback_replies_thread ON feedback_replies(feedback_id, id DESC);
CREATE INDEX feedback_replies_unread ON feedback_replies(feedback_id) WHERE actor='operator' AND read_at IS NULL;

CREATE TABLE room_capacity_assertion (
    failure TEXT NOT NULL
      CONSTRAINT room_capacity_space_rooms CHECK (failure<>'space_rooms')
      CONSTRAINT room_capacity_room_seats CHECK (failure<>'room_seats')
);
