CREATE TABLE feedback_context (
  feedback_id INTEGER PRIMARY KEY REFERENCES feedback(id) ON DELETE CASCADE,
  screen TEXT,
  screenshot TEXT
);
