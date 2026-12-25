import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { isolate, login } from './helpers.js';

const box = isolate();
const { hashPassword } = await import('../src/lib/passwords.js');
const { openDb, closeDb } = await import('../src/db/index.js');
const { buildServer } = await import('../src/index.js');

const NEW = '009_commercial.sql';
const AT = '2026-01-01T00:00:00.000Z';
const dir = new URL('../src/db/migrations/', import.meta.url);
let app, before009;

const snapshot = (db) => ({
  users: db.prepare('SELECT * FROM users ORDER BY id').all(),
  devices: db.prepare('SELECT * FROM devices ORDER BY id').all(),
  sessions: db.prepare('SELECT * FROM sessions ORDER BY id').all()
});

/* A database as it stood before this migration, with somebody living in it:
   an account on the old limit of two that has gathered four devices. */
before(async () => {
  const old = new Database(process.env.TELLY_DB);
  old.pragma('foreign_keys = ON');
  old.exec('CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const f of readdirSync(dir).filter(f => f.endsWith('.sql') && f < NEW).sort()) {
    old.exec(readFileSync(new URL(f, dir), 'utf8'));
    old.prepare('INSERT INTO schema_migrations VALUES (?, ?)').run(f, AT);
  }
  const pw = await hashPassword('old-password');
  old.prepare(`INSERT INTO users (username, password_hash, password_salt, max_devices, created_at, updated_at)
    VALUES ('veteran', ?, ?, 2, ?, ?)`).run(pw.hash, pw.salt, AT, AT);
  for (let i = 1; i <= 4; i++) {
    old.prepare('INSERT INTO devices (user_id, device_key, name, created_at) VALUES (1, ?, ?, ?)')
      .run(`old-device-${i}`, `Old ${i}`, AT);
    old.prepare(`INSERT INTO sessions (user_id, device_id, access_hash, refresh_hash, access_expires_at, refresh_expires_at, created_at)
      VALUES (1, ?, ?, ?, ?, ?, ?)`).run(i, `a${i}`, `r${i}`, AT, AT, AT);
  }
  for (const [name, max] of [['single', 1], ['generous', 8]])
    old.prepare(`INSERT INTO users (username, password_hash, password_salt, max_devices, created_at, updated_at)
      VALUES (?, 'x', 'x', ?, ?, ?)`).run(name, max, AT, AT);
  before009 = snapshot(old);
  old.close();
  app = await buildServer({ logger: false });
});
after(async () => { await app.close(); closeDb(); box.cleanup(); });

describe('upgrading an existing installation', () => {
  test('it is applied once, and changes nothing but the old limit of two devices', () => {
    const count = () => openDb().prepare('SELECT COUNT(*) AS n FROM schema_migrations WHERE name = ?').get(NEW).n;
    assert.equal(count(), 1);
    const now = snapshot(openDb());
    assert.deepEqual(now.users.map(u => u.max_devices), [3, 3, 8], 'raised to three, never lowered');
    assert.deepEqual({ ...now, users: now.users.map((u, i) => ({ ...before009.users[i], ...Object.fromEntries(Object.keys(before009.users[i]).map(k => [k, k === 'max_devices' ? before009.users[i][k] : u[k]])) })) }, before009);
    assert.ok(now.users.every(u => u.customer === 0 && u.email === null), 'nobody already here becomes a customer');
    closeDb();
    openDb();                              // a restart
    assert.equal(count(), 1);
    assert.deepEqual(openDb().pragma('foreign_key_check'), []);
  });

  test('devices already over the limit keep working, and a new one is refused', async () => {
    for (let i = 1; i <= 4; i++)
      assert.equal((await login(app, 'veteran', 'old-password', { key: `old-device-${i}` })).statusCode, 200);
    const extra = await login(app, 'veteran', 'old-password', { key: 'brand-new-device' });
    assert.equal(extra.json().error.code, 'device_limit');
  });
});

describe('the commercial tables', () => {
  const subscribe = (userId, provider, subId) => Number(openDb().prepare(`INSERT INTO subscriptions
    (user_id, provider, provider_subscription_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
    .run(userId, provider, subId, AT, AT).lastInsertRowid);
  const entitle = (subId, userId) => openDb().prepare(`INSERT INTO subscription_entitlements
    (subscription_id, user_id, product_id, status, updated_at) VALUES (?, ?, 'telly_annual_1999', 'active', ?)`)
    .run(subId, userId, AT);
  const addUser = (name) => Number(openDb().prepare(`INSERT INTO users
    (username, password_hash, password_salt, created_at, updated_at) VALUES (?, 'x', 'x', ?, ?)`)
    .run(name, AT, AT).lastInsertRowid);

  test('a subscription starts by granting nothing', () => {
    const id = subscribe(1, 'stripe', 'sub_1');
    assert.equal(openDb().prepare('SELECT status FROM subscriptions WHERE id = ?').get(id).status, 'incomplete');
  });

  test('a provider subscription is recorded once, and pending ones do not collide', () => {
    assert.throws(() => subscribe(1, 'stripe', 'sub_1'), /UNIQUE/);
    subscribe(1, 'google_play', 'sub_1');
    subscribe(1, 'stripe', null);
    subscribe(1, 'stripe', null);
    assert.throws(() => subscribe(1, 'stripe', ''), /CHECK/);
  });

  test('the same payment event cannot be recorded twice', () => {
    const add = (provider) => openDb().prepare(`INSERT INTO payment_events
      (provider, provider_event_id, event_type, received_at) VALUES (?, 'evt_1', 'renewed', ?)`).run(provider, AT);
    add('stripe');
    add('amazon');
    assert.throws(() => add('stripe'), /UNIQUE/);
  });

  test('an entitlement belongs to the subscription\'s own user, and goes when the account does', () => {
    const a = addUser('buyer'), b = addUser('stranger');
    const sub = subscribe(a, 'stripe', 'sub_buyer');
    assert.throws(() => entitle(sub, b), /FOREIGN KEY/);
    entitle(sub, a);
    openDb().prepare('DELETE FROM users WHERE id = ?').run(a);
    assert.equal(openDb().prepare('SELECT COUNT(*) AS n FROM subscriptions WHERE id = ?').get(sub).n, 0);
    assert.equal(openDb().prepare('SELECT COUNT(*) AS n FROM subscription_entitlements WHERE subscription_id = ?').get(sub).n, 0);
  });
});
