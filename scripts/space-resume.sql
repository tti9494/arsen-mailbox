-- Both Workers enforce the stored generation continuously. Zero writes on success.
-- Fail closed on an older migration or an inconsistency before switching traffic.
INSERT INTO v2_assertion(failure)
SELECT 'key_epoch_invalid'
WHERE (SELECT count(*) FROM sqlite_schema WHERE type='trigger'
       AND name IN ('pause_assistant','resume_assistant_epoch','legacy_reissue_assistant',
                    'skip_paused_question','reject_paused_relay')) <> 5
   OR EXISTS (SELECT 1 FROM participants WHERE revoked=0 AND
              ((assistant_enabled=0 AND key_epoch>=0) OR (assistant_enabled=1 AND key_epoch<0)));
