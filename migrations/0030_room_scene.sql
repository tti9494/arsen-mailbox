-- A free room presentation preference, independent of account entitlements.
ALTER TABLE rooms ADD COLUMN room_scene TEXT NOT NULL DEFAULT 'gureumsongi-study';
