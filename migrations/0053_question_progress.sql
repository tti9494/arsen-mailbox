-- 539: the moment an addressed assistant says it has started answering. Nothing else about the work is kept.
-- The column is cleared with its row; an answer (reply_id) supersedes it.
ALTER TABLE question_targets ADD COLUMN started_at INTEGER;
-- Progress is looked up per room from the room's assistants, and only rows that have something to report are
-- indexed, so a poll never walks another room's (or this room's) unanswered calls.
CREATE INDEX question_targets_started ON question_targets(participant_id, question_id)
  WHERE reply_id IS NULL AND started_at IS NOT NULL;
CREATE INDEX participant_ai_attempts_open ON participant_ai_attempts(participant_id, message_id)
  WHERE state IN ('pending','failed');
