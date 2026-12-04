-- who has typesilk open right now, written by the account's UserHub when the strongest status of its
-- tabs changes; a row is gone when the last tab closes, and one not touched for a while counts as offline
CREATE TABLE presence (
  user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
