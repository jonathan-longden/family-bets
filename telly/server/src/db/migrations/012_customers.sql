-- Customers: people who signed themselves up, as opposed to the accounts an
-- operator makes. Every account that exists already is one of the latter and
-- stays exactly as it is.
ALTER TABLE users ADD COLUMN email TEXT;                          -- lower case; what a customer signs in with
ALTER TABLE users ADD COLUMN customer INTEGER NOT NULL DEFAULT 0; -- needs a subscription, sees only their own
ALTER TABLE users ADD COLUMN terms_accepted_at TEXT;
CREATE UNIQUE INDEX idx_users_email ON users(email) WHERE email IS NOT NULL;

-- A customer's own playlists. The address, and any username and password in
-- it, is encrypted; see lib/secretbox.js. The server keeps them and hands them
-- to that customer's own devices. It never fetches one.
CREATE TABLE saved_playlists (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,
  kind       TEXT    NOT NULL,          -- 'm3u_url' | 'xtream'
  secret     TEXT    NOT NULL,
  created_at TEXT    NOT NULL
);
CREATE INDEX idx_saved_playlists_user ON saved_playlists(user_id);
