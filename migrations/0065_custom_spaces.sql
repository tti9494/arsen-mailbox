-- spaces an owner made ("내 비서방"). rooms.room_scene keeps naming the theme; 'my-<id>' points here.
-- code is checked JSON (colours, numbers, fixed names only). previous keeps one step for undo.
-- Added only (0060 to 0064 are not used here). Rollback: DROP TABLE custom_spaces;
CREATE TABLE custom_spaces (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL CHECK(length(code) <= 4096),
  previous TEXT CHECK(previous IS NULL OR length(previous) <= 4096),
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX custom_spaces_owner ON custom_spaces(space_id, created_at);
