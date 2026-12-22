ALTER TABLE feedback_context ADD COLUMN removed_image_hash TEXT;

-- Keep the last configured site limits available to a rolled-back 0048 writer.
CREATE TABLE feedback_image_limits (
  id INTEGER PRIMARY KEY CHECK(id=1),
  site_bytes INTEGER NOT NULL CHECK(site_bytes>0),
  site_daily INTEGER NOT NULL CHECK(site_daily>0)
);
INSERT INTO feedback_image_limits VALUES(1,300000000,150);

-- Account for images written under 0048 alongside the existing room counters.
INSERT INTO image_storage(owner_id,bytes)
  SELECT '',SUM(length(CAST(screenshot AS BLOB))) FROM feedback_context
  WHERE screenshot IS NOT NULL HAVING COUNT(*)>0
  ON CONFLICT(owner_id) DO UPDATE SET bytes=bytes+excluded.bytes;
INSERT INTO rate_hits(bucket,subject,window_start,count)
  SELECT 'image_site_day','all',f.created_at/86400*86400,COUNT(*)
  FROM feedback_context c JOIN feedback f ON f.id=c.feedback_id
  WHERE c.screenshot IS NOT NULL AND f.created_at>=unixepoch()/86400*86400
  GROUP BY f.created_at/86400*86400
  ON CONFLICT(bucket,subject,window_start) DO UPDATE SET count=count+excluded.count;

CREATE TRIGGER feedback_image_added AFTER INSERT ON feedback_context
WHEN NEW.screenshot IS NOT NULL BEGIN
  INSERT INTO image_storage(owner_id,bytes) VALUES('',length(CAST(NEW.screenshot AS BLOB)))
    ON CONFLICT(owner_id) DO UPDATE SET bytes=bytes+excluded.bytes;
  INSERT INTO rate_hits(bucket,subject,window_start,count)
    VALUES('image_site_day','all',unixepoch()/86400*86400,1)
    ON CONFLICT(bucket,subject,window_start) DO UPDATE SET count=count+1;
  INSERT INTO image_assertion(failure) SELECT 'site_storage'
    FROM image_storage,feedback_image_limits WHERE owner_id='' AND bytes>site_bytes;
  INSERT INTO image_assertion(failure) SELECT 'site_daily'
    FROM rate_hits,feedback_image_limits WHERE bucket='image_site_day' AND subject='all'
      AND window_start=unixepoch()/86400*86400 AND count>site_daily;
END;

-- Only removal is supported. An existing report can never regain its image.
CREATE TRIGGER feedback_image_immutable BEFORE UPDATE OF screenshot ON feedback_context
WHEN NEW.screenshot IS NOT NULL BEGIN
  SELECT RAISE(ABORT,'feedback image is immutable');
END;
CREATE TRIGGER feedback_image_redacted AFTER UPDATE OF screenshot ON feedback_context
WHEN OLD.screenshot IS NOT NULL AND NEW.screenshot IS NULL BEGIN
  UPDATE image_storage SET bytes=bytes-length(CAST(OLD.screenshot AS BLOB)) WHERE owner_id='';
  DELETE FROM image_storage WHERE owner_id='' AND bytes=0;
END;
CREATE TRIGGER feedback_image_removed AFTER DELETE ON feedback_context
WHEN OLD.screenshot IS NOT NULL BEGIN
  UPDATE image_storage SET bytes=bytes-length(CAST(OLD.screenshot AS BLOB)) WHERE owner_id='';
  DELETE FROM image_storage WHERE owner_id='' AND bytes=0;
END;
