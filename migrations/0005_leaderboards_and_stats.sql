-- every run the server replayed on a plain setup; the percentile counts these
CREATE TABLE ranked_runs (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  length INTEGER NOT NULL,
  language TEXT NOT NULL,
  wpm REAL NOT NULL,
  raw_wpm REAL NOT NULL,
  accuracy REAL NOT NULL,
  consistency REAL NOT NULL,
  chars INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  -- a ticket ranks one run, so the same words can't be typed again for a better score
  ticket_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX ranked_runs_setup ON ranked_runs (mode, length, language, wpm);
CREATE INDEX ranked_runs_user ON ranked_runs (user_id, created_at);
CREATE INDEX ranked_runs_time ON ranked_runs (created_at);

-- the all-time board: one row per account and setup, its fastest verified run
CREATE TABLE setup_bests (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  length INTEGER NOT NULL,
  language TEXT NOT NULL,
  run_id INTEGER NOT NULL,
  wpm REAL NOT NULL,
  raw_wpm REAL NOT NULL,
  accuracy REAL NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, mode, length, language)
) STRICT;

CREATE INDEX setup_bests_board ON setup_bests (mode, length, language, wpm DESC, accuracy DESC, created_at);
CREATE INDEX daily_runs_time ON daily_runs (created_at);
