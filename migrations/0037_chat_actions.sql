-- One bounded set of reaction metadata per post keeps deletion work predictable.
CREATE TABLE message_reactions (
  message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  actors TEXT NOT NULL CHECK (json_valid(actors) AND json_type(actors)='object')
);
CREATE TABLE room_pinned_message (
  room_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE
);
