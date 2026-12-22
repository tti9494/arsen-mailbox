ALTER TABLE feedback_context ADD COLUMN image_outcome TEXT CHECK(image_outcome IN
  ('removed','feedback_daily','feedback_storage','site_daily','site_storage'));
ALTER TABLE feedback_context ADD COLUMN discarded_at INTEGER;
ALTER TABLE feedback_image_limits ADD COLUMN feedback_bytes INTEGER NOT NULL DEFAULT 0 CHECK(feedback_bytes>=0);

UPDATE feedback_image_limits SET feedback_bytes=(
  SELECT COALESCE(SUM(length(CAST(screenshot AS BLOB))),0) FROM feedback_context WHERE screenshot IS NOT NULL
) WHERE id=1;
INSERT INTO rate_hits(bucket,subject,window_start,count)
  SELECT 'feedback_image_day','all',f.created_at/86400*86400,COUNT(*)
  FROM feedback_context c JOIN feedback f ON f.id=c.feedback_id
  WHERE (c.screenshot IS NOT NULL OR c.removed_image_hash IS NOT NULL)
    AND f.created_at>=unixepoch()/86400*86400 GROUP BY f.created_at/86400*86400;

-- 0049 did not record deletion times. Drop undated digests without extending retention.
UPDATE feedback_context SET image_outcome='removed',removed_image_hash=NULL WHERE removed_image_hash IS NOT NULL;
CREATE INDEX feedback_digest_expiry ON feedback_context(discarded_at)
  WHERE removed_image_hash IS NOT NULL;

CREATE TRIGGER feedback_allowance_insert AFTER INSERT ON feedback_context WHEN NEW.screenshot IS NOT NULL BEGIN
  UPDATE feedback_image_limits SET feedback_bytes=feedback_bytes+length(CAST(NEW.screenshot AS BLOB)) WHERE id=1;
  INSERT INTO rate_hits(bucket,subject,window_start,count) VALUES('feedback_image_day','all',unixepoch()/86400*86400,1)
    ON CONFLICT(bucket,subject,window_start) DO UPDATE SET count=count+1;
  SELECT RAISE(ABORT,'feedback_image_storage') FROM feedback_image_limits WHERE id=1 AND feedback_bytes>100000000;
  SELECT RAISE(ABORT,'feedback_image_daily') FROM rate_hits WHERE bucket='feedback_image_day' AND subject='all'
    AND window_start=unixepoch()/86400*86400 AND count>50;
END;
CREATE TRIGGER feedback_allowance_redact AFTER UPDATE OF screenshot ON feedback_context
WHEN OLD.screenshot IS NOT NULL AND NEW.screenshot IS NULL BEGIN
  UPDATE feedback_image_limits SET feedback_bytes=feedback_bytes-length(CAST(OLD.screenshot AS BLOB)) WHERE id=1;
  UPDATE feedback_context SET image_outcome='removed',discarded_at=unixepoch() WHERE feedback_id=NEW.feedback_id;
END;
CREATE TRIGGER feedback_allowance_delete AFTER DELETE ON feedback_context WHEN OLD.screenshot IS NOT NULL BEGIN
  UPDATE feedback_image_limits SET feedback_bytes=feedback_bytes-length(CAST(OLD.screenshot AS BLOB)) WHERE id=1;
END;

-- Room and feedback writers (including rollback code) grow these same two counters.
CREATE TRIGGER image_shared_byte_ceiling BEFORE UPDATE OF bytes ON image_storage
WHEN NEW.owner_id='' AND NEW.bytes>OLD.bytes AND NEW.bytes>300000000 BEGIN
  INSERT INTO image_assertion(failure) VALUES('site_storage');
END;
CREATE TRIGGER image_shared_day_ceiling BEFORE UPDATE OF count ON rate_hits
WHEN NEW.bucket='image_site_day' AND NEW.subject='all' AND NEW.count>OLD.count AND NEW.count>150 BEGIN
  INSERT INTO image_assertion(failure) VALUES('site_daily');
END;
