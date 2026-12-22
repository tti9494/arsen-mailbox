ALTER TABLE rooms ADD COLUMN assistant_auto_reply INTEGER NOT NULL DEFAULT 1
  CHECK (assistant_auto_reply IN (0, 1));

CREATE TABLE assistant_reply_assertion (
  failure TEXT NOT NULL CONSTRAINT v2_assistant_reply_required CHECK (failure!='assistant_reply_required')
);
