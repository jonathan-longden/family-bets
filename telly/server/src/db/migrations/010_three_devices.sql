-- Three registered devices for everybody, not only for new accounts.
-- The old default was two. An account already allowed more keeps what it has.
UPDATE users SET max_devices = 3 WHERE max_devices < 3;
