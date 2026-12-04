-- one row per direction, written in pairs, so "my friends" is a plain prefix scan;
-- wins and losses are races user_id won or lost against friend_id
CREATE TABLE friends (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  friend_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, friend_id)
) STRICT;

CREATE INDEX friends_friend ON friends (friend_id);

-- a declined request stays a while, so the sender can't ask again at once and still sees it as pending;
-- it never counts as a yes, and a sender who takes it back only hides it from their own list
CREATE TABLE friend_requests (
  from_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  declined_at INTEGER,
  withdrawn_at INTEGER,
  PRIMARY KEY (from_id, to_id)
) STRICT;

CREATE INDEX friend_requests_to ON friend_requests (to_id, created_at);

-- the invite link's code, made on first use; a new one replaces it
ALTER TABLE users ADD COLUMN friend_code TEXT;
CREATE UNIQUE INDEX users_friend_code ON users (friend_code);

ALTER TABLE users ADD COLUMN show_presence INTEGER NOT NULL DEFAULT 1;

-- set once the account has answered who may see its profile
ALTER TABLE users ADD COLUMN visibility_asked_at INTEGER;

-- the days an account typed, for streaks shared between friends
CREATE TABLE user_days (
  user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  PRIMARY KEY (user_id, day)
) STRICT, WITHOUT ROWID;

INSERT OR IGNORE INTO user_days (user_id, day)
SELECT profile_shares.user_id, days.key
FROM profile_shares, json_each(profile_shares.data, '$.days') AS days
WHERE days.key GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]';

-- the merged figures a friends list shows, kept so the list never merges profiles
CREATE TABLE profile_cards (
  user_id TEXT PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  level INTEGER NOT NULL,
  streak_days INTEGER NOT NULL,
  last_day TEXT,
  words INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
