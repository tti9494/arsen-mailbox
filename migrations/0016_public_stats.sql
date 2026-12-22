CREATE TABLE public_stats (
  id INTEGER PRIMARY KEY CHECK (id=1),
  attempted_day INTEGER NOT NULL DEFAULT -1,
  snapshot_day INTEGER NOT NULL DEFAULT -1,
  snapshot TEXT,
  config_tag TEXT
);
INSERT INTO public_stats(id) VALUES (1);
