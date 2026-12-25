import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isolate, login, auth } from './helpers.js';

const box = isolate();
process.env.TELLY_RL_SIGNUP = '1000';
const { buildServer } = await import('../src/index.js');
const { config } = await import('../src/config.js');
const { createUser } = await import('../src/services/users.js');
const { open, seal } = await import('../src/lib/secretbox.js');
const { openDb, closeDb } = await import('../src/db/index.js');

const PASSWORD = 'a-long-password', M3U = 'https://tv.example/get.php?username=jo&password=hunter2';
let app, n = 0;
const call = (method, url, { token, ...payload } = {}) => app.inject({
  method, url: `/api/v1${url}`, headers: token ? auth(token) : {}, payload: method === 'GET' ? undefined : payload });
const join = (email, extra = {}) => call('POST', '/auth/signup',
  { email, password: PASSWORD, acceptTerms: true, device: { key: `customer-device-${n}` }, ...extra });

async function customer({ paid = true } = {}) {
  const email = `person${++n}@example.com`;
  const body = (await join(email)).json();
  const id = body.user.id, token = body.accessToken;
  if (paid) subscribe(id);
  return { id, email, token, as: (method, url, payload) => call(method, url, { token, ...payload }) };
}
function subscribe(id, { cancelling = 0 } = {}) {
  const at = new Date().toISOString(), db = openDb();
  const sub = db.prepare(`INSERT INTO subscriptions (user_id, provider, provider_subscription_id, status, cancel_at_period_end, created_at, updated_at)
    VALUES (?, 'stripe', ?, 'active', ?, ?, ?)`).run(id, `sub_${id}`, cancelling, at, at).lastInsertRowid;
  db.prepare(`INSERT INTO subscription_entitlements VALUES (?, ?, 'telly_annual_1999', 'active', '2099-01-01T00:00:00.000Z', ?)`).run(sub, id, at);
}

before(async () => {
  Object.assign(config.stripe, { secretKey: 'sk_test_x', webhookSecret: 'w', priceId: 'p', publicUrl: 'https://telly.test' });
  Object.assign(config.signup, { enabled: true, termsUrl: 'https://telly.test/terms', privacyUrl: 'https://telly.test/privacy' });
  app = await buildServer({ logger: false });
});
after(async () => { await app.close(); closeDb(); box.cleanup(); });

describe('signing up', () => {
  test('is shut unless switched on, with payments working and terms to read', async () => {
    const was = structuredClone({ signup: config.signup, stripe: config.stripe });
    for (const change of [() => { config.signup.enabled = false; }, () => { config.signup.termsUrl = ''; },
                          () => { config.signup.privacyUrl = ''; }, () => { config.stripe.secretKey = ''; }]) {
      change();
      assert.equal((await join('early@example.com')).statusCode, 503);
      assert.equal((await call('GET', '/health')).json().signup, undefined);
      Object.assign(config.signup, was.signup); Object.assign(config.stripe, was.stripe);
    }
    assert.equal((await call('GET', '/health')).json().signup.termsUrl, 'https://telly.test/terms');
  });

  test('makes a customer who is signed in, and can sign in again by email in any case', async () => {
    const res = await join('  Jo.Bloggs@Example.com ');
    assert.equal(res.statusCode, 201);
    const { user, accessToken } = res.json();
    assert.equal(user.username, 'jo.bloggs@example.com');
    assert.deepEqual([user.customer, user.role, user.maxDevices], [true, 'user', 3]);
    assert.ok(accessToken);
    assert.equal((await login(app, 'JO.BLOGGS@example.com', PASSWORD)).statusCode, 200);
    assert.ok(openDb().prepare('SELECT terms_accepted_at AS t FROM users WHERE id = ?').get(user.id).t);
  });

  test('refuses what it should', async () => {
    assert.equal((await join('jo.bloggs@example.com')).json().error.code, 'email_taken');
    for (const bad of ['nope', 'a@b', 'two words@x.com', '<a@b.com>']) assert.equal((await join(bad)).statusCode, 400, bad);
    assert.equal((await join('x1@example.com', { password: 'short' })).statusCode, 400);
    assert.equal((await join('x1@example.com', { acceptTerms: false })).statusCode, 400);
    const cheeky = await join('x2@example.com', { role: 'admin', customer: false, maxDevices: 20 });
    assert.deepEqual([cheeky.json().user.role, cheeky.json().user.customer, cheeky.json().user.maxDevices], ['user', true, 3]);
  });

  test('two at once for one email make one account', async () => {
    const codes = (await Promise.all([join('race@example.com'), join('race@example.com')])).map(r => r.statusCode).sort();
    assert.deepEqual(codes, [201, 409]);
  });
});

describe('what a customer can reach', () => {
  test('nothing of the household, even when paid up', async () => {
    const c = await customer();
    const routes = [];
    for (const url of ['/api/v1/channels', '/api/v1/movies', '/api/v1/movies/1', '/api/v1/series', '/api/v1/recordings', '/api/v1/search?q=ab',
      '/api/v1/epg', '/api/v1/playlists', '/api/v1/catalogue/movies', '/api/v1/catalogue/search?q=ab', '/api/v1/catalogue/counts',
      '/api/movies', '/api/series', '/api/search?q=ab', '/api/counts', '/api/v1/admin/users', '/api/v1/admin/sources']) routes.push(['GET', url]);
    for (const url of ['/api/v1/stream/1/ticket', '/api/v1/stream/media/movie/1/ticket', '/api/v1/stream/catalogue/movie/1/ticket']) routes.push(['POST', url]);
    for (const [method, url] of routes) {
      const res = await app.inject({ method, url, headers: auth(c.token) });
      assert.equal(res.statusCode, 403, `${method} ${url}`);
      assert.equal(res.json().error.code, 'forbidden');
    }
    for (const url of ['/me', '/me/devices', '/me/playlists', '/billing']) assert.equal((await c.as('GET', url)).statusCode, 200, url);
  });

  test('a household account carries on as it was', async () => {
    await createUser({ username: 'family', password: PASSWORD });
    const { accessToken: token, user } = (await login(app, 'family', PASSWORD)).json();
    assert.equal(user.customer, false);
    for (const url of ['/channels', '/movies', '/catalogue/movies']) assert.equal((await call('GET', url, { token })).statusCode, 200);
    assert.equal((await call('GET', '/billing', { token })).json().canWatch, true);
    assert.equal((await call('POST', '/me/close', { token, password: PASSWORD })).statusCode, 400);
  });
});

describe('saved playlists', () => {
  test('need a subscription to add or open, and are the same on another device', async () => {
    const c = await customer({ paid: false });
    assert.equal((await c.as('GET', '/billing')).json().canWatch, false);
    assert.equal((await c.as('POST', '/me/playlists', { kind: 'm3u_url', url: M3U })).json().error.code, 'subscription_required');
    subscribe(c.id);
    const made = (await c.as('POST', '/me/playlists', { kind: 'm3u_url', url: M3U })).json().playlist;
    assert.equal(made.name, 'tv.example');
    const other = (await login(app, c.email, PASSWORD, { key: 'another-device' })).json();
    assert.deepEqual(other.savedPlaylists, [made]);
    const opened = await call('GET', `/me/playlists/${made.id}`, { token: other.accessToken });
    assert.equal(opened.json().playlist.url, M3U);
    assert.equal(opened.headers['cache-control'], 'no-store');

    openDb().prepare("UPDATE subscription_entitlements SET status = 'inactive' WHERE user_id = ?").run(c.id);
    assert.equal((await c.as('GET', `/me/playlists/${made.id}`)).statusCode, 402);
    assert.equal((await c.as('DELETE', `/me/playlists/${made.id}`)).statusCode, 200, 'taking your own details away is always allowed');
  });

  test('the address is not readable in a list or in the database', async () => {
    const c = await customer();
    await c.as('POST', '/me/playlists', { kind: 'xtream', url: 'http://panel.example:8080/', username: 'jo', password: 'hunter2', name: 'Mine' });
    const list = await c.as('GET', '/me/playlists');
    assert.doesNotMatch(list.body + JSON.stringify(openDb().prepare('SELECT * FROM saved_playlists').all()), /hunter2|panel\.example/);
    const { id } = list.json().playlists[0];
    const { url, username, password } = (await c.as('GET', `/me/playlists/${id}`)).json().playlist;
    assert.deepEqual({ url, username, password }, { url: 'http://panel.example:8080', username: 'jo', password: 'hunter2' });
  });

  test('belong to one account', async () => {
    const a = await customer(), b = await customer();
    const { id } = (await a.as('POST', '/me/playlists', { kind: 'm3u_url', url: M3U })).json().playlist;
    assert.equal((await b.as('GET', `/me/playlists/${id}`)).statusCode, 404);
    assert.equal((await b.as('DELETE', `/me/playlists/${id}`)).statusCode, 404);
    openDb().prepare('UPDATE saved_playlists SET user_id = ? WHERE id = ?').run(b.id, id);
    assert.equal((await b.as('GET', `/me/playlists/${id}`)).json().error.code, 'playlist_unreadable', 'even if the row is moved');
    assert.throws(() => open(seal({ a: 1 }, 1), 2));
  });

  test('only web addresses, and ten at most', async () => {
    const c = await customer();
    for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'tv.example/x', ''])
      assert.equal((await c.as('POST', '/me/playlists', { kind: 'm3u_url', url })).statusCode, 400, url);
    assert.equal((await c.as('POST', '/me/playlists', { kind: 'xtream', url: 'http://p.example' })).statusCode, 400);
    for (let i = 0; i < 10; i++) assert.equal((await c.as('POST', '/me/playlists', { kind: 'm3u_url', url: `${M3U}&n=${i}` })).statusCode, 201);
    assert.equal((await c.as('POST', '/me/playlists', { kind: 'm3u_url', url: M3U })).statusCode, 400);
  });
});

describe('looking after the account', () => {
  test('changing the password needs the old one and signs other devices out', async () => {
    const c = await customer();
    const other = (await login(app, c.email, PASSWORD, { key: 'second-device' })).json().accessToken;
    assert.equal((await c.as('POST', '/me/password', { current: 'wrong', next: 'brand-new-password' })).statusCode, 403);
    assert.equal((await c.as('POST', '/me/password', { current: PASSWORD, next: 'brand-new-password' })).statusCode, 200);
    assert.equal((await call('GET', '/me', { token: other })).statusCode, 401);
    assert.equal((await c.as('GET', '/me')).statusCode, 200);
    assert.equal((await login(app, c.email, PASSWORD)).statusCode, 401);
  });

  test('closing it needs the password and a cancelled subscription, and leaves nothing behind', async () => {
    const c = await customer();
    await c.as('POST', '/me/playlists', { kind: 'm3u_url', url: M3U });
    assert.equal((await c.as('POST', '/me/close', { password: 'wrong' })).statusCode, 403);
    assert.equal((await c.as('POST', '/me/close', { password: PASSWORD })).json().error.code, 'subscription_running');
    openDb().prepare('UPDATE subscriptions SET cancel_at_period_end = 1 WHERE user_id = ?').run(c.id);
    assert.equal((await c.as('POST', '/me/close', { password: PASSWORD })).statusCode, 200);
    for (const t of ['saved_playlists', 'devices', 'sessions', 'subscriptions'])
      assert.equal(openDb().prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id = ?`).get(c.id).n, 0, t);
    assert.equal((await login(app, c.email, PASSWORD)).statusCode, 401);
  });
});
