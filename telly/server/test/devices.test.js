import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolate, login, auth } from './helpers.js';

const box = isolate();
delete process.env.TELLY_DEFAULT_MAX_DEVICES;
const { buildServer } = await import('../src/index.js');
const { createUser } = await import('../src/services/users.js');
const { openDb, closeDb } = await import('../src/db/index.js');

let app, adminToken, n = 0;
const PASSWORD = 'a-long-password';
const key = (i) => ({ key: `device-key-${i}`, name: `Device ${i}` });

/** An account on the default limit, with this many devices registered. */
async function account(devices) {
  const user = await createUser({ username: `customer${++n}`, password: PASSWORD });
  const signIn = (i) => login(app, user.username, PASSWORD, key(i));
  const sessions = [];
  for (let i = 1; i <= devices; i++) {
    const res = await signIn(i);
    assert.equal(res.statusCode, 200, `device ${i} of ${devices} is accepted`);
    sessions.push(res.json());
  }
  return { user, signIn, sessions };
}
const registered = (userId) => openDb()
  .prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND revoked_at IS NULL').get(userId).n;

before(async () => {
  app = await buildServer({ logger: false });
  await createUser({ username: 'boss', password: PASSWORD, role: 'admin' });
  adminToken = (await login(app, 'boss', PASSWORD)).json().accessToken;
});
after(async () => { await app.close(); closeDb(); box.cleanup(); });

describe('three registered devices', () => {
  test('a new account takes three and refuses a fourth', async () => {
    const { user, signIn } = await account(3);
    assert.equal(user.max_devices, 3);
    const fourth = await signIn(4);
    assert.equal(fourth.statusCode, 409);
    assert.equal(fourth.json().error.code, 'device_limit');
    assert.match(fourth.json().error.message, /3 devices/);
    assert.equal(registered(user.id), 3);
  });

  test('signing out does not free a slot, and the same device can come back', async () => {
    const { signIn, sessions, user } = await account(3);
    for (const s of sessions) {
      const out = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: auth(s.accessToken) });
      assert.equal(out.statusCode, 200);
    }
    assert.equal((await signIn(4)).statusCode, 409);
    assert.equal((await signIn(1)).statusCode, 200);
    assert.equal(registered(user.id), 3);
  });

  test('a session running out does not free a slot either', async () => {
    const { signIn, user } = await account(3);
    openDb().prepare('UPDATE sessions SET access_expires_at = ?, refresh_expires_at = ? WHERE user_id = ?')
      .run('2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z', user.id);
    assert.equal((await signIn(4)).statusCode, 409);
    assert.equal((await signIn(2)).statusCode, 200);
  });
});

describe('removing a device', () => {
  test('a customer removes one, which frees a slot and signs it out', async () => {
    const { signIn, sessions } = await account(3);
    const gone = await app.inject({
      method: 'DELETE', url: `/api/v1/me/devices/${sessions[1].device.id}`, headers: auth(sessions[0].accessToken)
    });
    assert.equal(gone.statusCode, 200);
    assert.equal((await app.inject({ url: '/api/v1/me', headers: auth(sessions[1].accessToken) })).statusCode, 401);
    assert.equal((await app.inject({
      method: 'POST', url: '/api/v1/auth/refresh', payload: { refreshToken: sessions[1].refreshToken }
    })).statusCode, 401);

    const replacement = await signIn(4);
    assert.equal(replacement.statusCode, 200);
    assert.deepEqual(replacement.json().devices.map(d => d.removed), [false, true, false, false]);
    assert.equal((await signIn(5)).statusCode, 409, 'one removal frees one slot');
  });

  test('a removed device cannot register itself again, even with a slot free', async () => {
    const { signIn, sessions, user } = await account(2);
    await app.inject({
      method: 'DELETE', url: `/api/v1/me/devices/${sessions[1].device.id}`, headers: auth(sessions[0].accessToken)
    });
    const back = await signIn(2);
    assert.equal(back.statusCode, 403);
    assert.equal(back.json().error.code, 'device_removed');
    assert.match(back.json().error.message, /removed/);
    assert.equal(registered(user.id), 1);
  });

  test('an administrator removing one has the same effect', async () => {
    const { signIn, sessions, user } = await account(3);
    const res = await app.inject({
      method: 'DELETE', url: `/api/v1/admin/users/${user.id}/devices/${sessions[2].device.id}`, headers: auth(adminToken)
    });
    assert.equal(res.statusCode, 200);
    assert.equal((await app.inject({ url: '/api/v1/me', headers: auth(sessions[2].accessToken) })).statusCode, 401);
    assert.equal((await signIn(3)).statusCode, 403);
    assert.equal((await signIn(4)).statusCode, 200);
  });

  test('one customer cannot remove or sign out another customer\'s device', async () => {
    const mine = await account(1);
    const theirs = await account(1);
    const res = await app.inject({
      method: 'DELETE', url: `/api/v1/me/devices/${theirs.sessions[0].device.id}`, headers: auth(mine.sessions[0].accessToken)
    });
    assert.equal(res.statusCode, 404);
    assert.equal((await app.inject({ url: '/api/v1/me', headers: auth(theirs.sessions[0].accessToken) })).statusCode, 200);
    assert.equal(registered(theirs.user.id), 1);
  });
});

describe('at the limit and signed out everywhere', () => {
  const swap = (user, i, removeDevice) => app.inject({
    method: 'POST', url: '/api/v1/auth/login',
    payload: { username: user.username, password: PASSWORD, device: key(i), removeDevice }
  });

  test('the refusal lists the devices, but only to somebody with the password', async () => {
    const { user, signIn } = await account(3);
    const { detail } = (await signIn(4)).json().error;
    assert.equal(detail.maxDevices, 3);
    assert.deepEqual(detail.devices.map(d => d.name), ['Device 1', 'Device 2', 'Device 3']);
    const guess = await login(app, user.username, 'wrong-password', key(4));
    assert.equal(guess.statusCode, 401);
    assert.doesNotMatch(guess.body, /Device 1/);
  });

  test('choosing one replaces it', async () => {
    const { user, signIn, sessions } = await account(3);
    const res = await swap(user, 4, sessions[1].device.id);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json().devices.map(d => [d.removed, d.current]),
      [[false, false], [true, false], [false, false], [false, true]]);
    assert.equal((await app.inject({ url: '/api/v1/me', headers: auth(sessions[1].accessToken) })).statusCode, 401);
    assert.equal((await signIn(5)).statusCode, 409);
  });

  test('an account over its limit is brought down one at a time', async () => {
    const { user, sessions } = await account(3);
    openDb().prepare('UPDATE users SET max_devices = 2 WHERE id = ?').run(user.id);
    const first = await swap(user, 4, sessions[0].device.id);
    assert.equal(first.statusCode, 409);
    assert.equal(first.json().error.detail.devices.length, 2, 'the first removal stood');
    assert.equal((await swap(user, 4, sessions[1].device.id)).statusCode, 200);
    assert.equal(registered(user.id), 2);
  });

  test('it cannot reach another account, and a known device removes nothing', async () => {
    const mine = await account(3), theirs = await account(1);
    assert.equal((await swap(mine.user, 4, theirs.sessions[0].device.id)).statusCode, 404);
    assert.equal(registered(theirs.user.id), 1);
    assert.equal((await swap(mine.user, 1, mine.sessions[1].device.id)).statusCode, 200);
    assert.equal(registered(mine.user.id), 3);
  });
});

describe('registering at the same moment', () => {
  test('several sign-ins at once share out only the slots there are', async () => {
    const { signIn, user } = await account(2);
    const codes = (await Promise.all([11, 12, 13, 14, 15].map(signIn))).map(r => r.statusCode).sort();
    assert.deepEqual(codes, [200, 409, 409, 409, 409]);
    assert.equal(registered(user.id), 3);
  });

  test('separate processes on one database cannot both take the last slot', async () => {
    const { user } = await account(2);
    const worker = fileURLToPath(new URL('./helpers-register-worker.js', import.meta.url));
    const children = [21, 22, 23, 24].map(i => fork(worker, [String(user.id), key(i).key, '3']));
    const next = (c) => new Promise((resolve, reject) => {
      c.once('message', resolve);
      c.once('error', reject);
      c.once('exit', (code) => { if (code) reject(new Error(`worker exited ${code}`)); });
    });
    // All of them open and waiting before any is told to go.
    await Promise.all(children.map(next));
    const answers = Promise.all(children.map(next));
    for (const c of children) c.send('go');
    assert.deepEqual((await answers).sort(), ['device_limit', 'device_limit', 'device_limit', 'registered']);
    assert.equal(registered(user.id), 3);
  });
});
