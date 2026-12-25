import { openDb, nowIso } from '../db/index.js';
import { deviceLimit, deviceRemoved, notFound } from '../lib/errors.js';

/**
 * A device is remembered by a key the client generates once and keeps.
 *
 * The limit is counted over registered devices: every one that has not been
 * removed, whether or not it is signed in. Signing out, or a session running
 * out, does not free a slot. Removing the device does.
 *
 * IMMEDIATE takes SQLite's write lock before the count is read, so two
 * registrations cannot both see the last slot free, even from two processes.
 *
 * `replace` is a device to remove to make room, for somebody at the limit who
 * is signed out everywhere. It is only acted on when this device is new, and
 * it stands even if the account is still over its limit afterwards, so an
 * account with too many devices can be brought down one at a time.
 */
export function registerDevice(userId, { key, name, platform, appVersion, ip }, maxDevices, replace) {
  const db = openDb();
  const device = db.transaction(() => {
    const now = nowIso();
    const existing = db.prepare('SELECT * FROM devices WHERE user_id = ? AND device_key = ?').get(userId, key);

    if (existing) {
      if (existing.revoked_at) throw deviceRemoved();
      db.prepare('UPDATE devices SET name = ?, platform = ?, app_version = ?, last_seen_at = ?, last_ip = ? WHERE id = ?')
        .run(name || existing.name, platform || existing.platform, appVersion || existing.app_version, now, ip || '', existing.id);
      return db.prepare('SELECT * FROM devices WHERE id = ?').get(existing.id);
    }

    if (replace !== undefined) revokeDevice(userId, replace);
    const registered = db.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND revoked_at IS NULL')
      .get(userId).n;
    if (registered >= maxDevices) return null;

    const info = db.prepare(`INSERT INTO devices (user_id, device_key, name, platform, app_version, last_seen_at, last_ip, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(userId, key, name || 'Device', platform || '', appVersion || '', now, ip || '', now);
    return db.prepare('SELECT * FROM devices WHERE id = ?').get(Number(info.lastInsertRowid));
  }).immediate();
  if (!device) throw deviceLimit(maxDevices, listDevices(userId).filter(d => !d.revoked_at).map(d => publicDevice(d)));
  return device;
}

/** A device as a client sees it. `current` is the one that is asking. */
export function publicDevice(d, currentId) {
  return {
    id: d.id, name: d.name, platform: d.platform, lastSeenAt: d.last_seen_at,
    active: d.active_sessions > 0,
    /* A removed device stays on record but no longer takes up a slot. */
    removed: Boolean(d.revoked_at),
    current: d.id === currentId
  };
}

export function listDevices(userId) {
  return openDb().prepare(`SELECT d.id, d.name, d.platform, d.app_version, d.last_seen_at, d.created_at, d.revoked_at,
      (SELECT COUNT(*) FROM sessions s WHERE s.device_id = d.id AND s.revoked_at IS NULL AND s.refresh_expires_at > ?) AS active_sessions
      FROM devices d WHERE d.user_id = ? ORDER BY d.created_at`).all(nowIso(), userId);
}

/**
 * Remove a device from an account, which frees its slot and ends its sessions.
 * The account is part of every statement: a device id is a small number that
 * anybody can guess, and it must not reach somebody else's sessions.
 */
export function revokeDevice(userId, deviceId) {
  const db = openDb();
  db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM devices WHERE id = ? AND user_id = ?').get(deviceId, userId))
      throw notFound('No such device on this account.');
    const now = nowIso();
    db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL')
      .run(now, deviceId, userId);
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE device_id = ? AND user_id = ? AND revoked_at IS NULL')
      .run(now, deviceId, userId);
  }).immediate();
}

export function touch(deviceId, ip) {
  openDb().prepare('UPDATE devices SET last_seen_at = ?, last_ip = ? WHERE id = ?').run(nowIso(), ip || '', deviceId);
}
