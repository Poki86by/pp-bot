CREATE TABLE audience_users (
  user_hash TEXT PRIMARY KEY,
  first_started_on TEXT NOT NULL
);

CREATE INDEX audience_users_first_started_on
  ON audience_users (first_started_on);

CREATE TABLE audience_daily_active (
  active_on TEXT NOT NULL,
  user_hash TEXT NOT NULL,
  PRIMARY KEY (active_on, user_hash)
);

CREATE INDEX audience_daily_active_active_on
  ON audience_daily_active (active_on);
