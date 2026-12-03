-- a timeout lifts itself once this time has passed; until then the account can't sign in, sync, rank a daily or race
ALTER TABLE users ADD COLUMN timeout_until INTEGER;

-- guests in a race have no account, so their timeout sticks to the hash of a random device cookie
CREATE TABLE device_timeouts (
  device_hash TEXT PRIMARY KEY,
  until INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

-- durable objects can't be listed, so every room keeps a row here for the admin page while it lives
CREATE TABLE race_rooms (
  code TEXT PRIMARY KEY,
  phase TEXT NOT NULL,
  round INTEGER NOT NULL,
  players TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX race_rooms_expiry ON race_rooms (expires_at);

-- race finishes the server's replay did not count, kept for 30 days
CREATE TABLE race_flags (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL,
  round INTEGER NOT NULL,
  name TEXT NOT NULL,
  user_id TEXT,
  device_hash TEXT,
  wpm REAL NOT NULL,
  raw_wpm REAL NOT NULL,
  accuracy REAL NOT NULL,
  duration_ms INTEGER NOT NULL,
  elapsed_ms INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX race_flags_time ON race_flags (created_at);

-- a device keeps its own best and uploads it again, so a removed one has to stay removed on the server
CREATE TABLE removed_bests (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  record_key TEXT NOT NULL,
  wpm REAL NOT NULL,
  removed_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, record_key)
) STRICT;

CREATE TABLE admin_log (
  id INTEGER PRIMARY KEY,
  at INTEGER NOT NULL,
  admin_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT
) STRICT;

CREATE TRIGGER admin_log_no_update BEFORE UPDATE ON admin_log
BEGIN
  SELECT RAISE(ABORT, 'admin_log is append-only');
END;

CREATE TRIGGER admin_log_no_delete BEFORE DELETE ON admin_log
BEGIN
  SELECT RAISE(ABORT, 'admin_log is append-only');
END;
