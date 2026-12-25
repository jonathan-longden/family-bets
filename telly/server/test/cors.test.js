import { test, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { isolate, login } from './helpers.js';

const box = isolate();
const { buildServer } = await import('../src/index.js');
const { config } = await import('../src/config.js');
const { createUser } = await import('../src/services/users.js');
const { closeDb } = await import('../src/db/index.js');
const { parseOrigins, isLocalOrigin } = await import('../src/lib/cors.js');

const PORTAL = 'https://portal.example.com';
const apps = [];
async function server(cors) {
  Object.assign(config.cors, cors);
  const app = await buildServer({ logger: false });
  apps.push(app);
  return app;
}
const get = (app, origin) => app.inject({ url: '/api/v1/health', headers: origin ? { origin } : {} });
const preflight = (app, origin) => app.inject({
  method: 'OPTIONS', url: '/api/v1/auth/login',
  headers: { origin, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,authorization' }
});
const allowed = (res) => res.headers['access-control-allow-origin'];

after(async () => { for (const a of apps) await a.close(); closeDb(); box.cleanup(); });

describe('in production', () => {
  test('only a listed origin is allowed, for the request and its preflight', async () => {
    const app = await server({ origins: [PORTAL], allowLocal: false });
    assert.equal(allowed(await get(app, PORTAL)), PORTAL);
    const pre = await preflight(app, PORTAL);
    assert.equal(pre.statusCode, 204);
    assert.equal(allowed(pre), PORTAL);
    assert.match(pre.headers['access-control-allow-headers'], /authorization/);

    for (const origin of ['https://evil.example', 'http://portal.example.com', `${PORTAL}.evil.example`,
                          'http://localhost:3000', 'http://192.168.1.50:8080', 'null']) {
      const res = await get(app, origin);
      assert.equal(allowed(res), undefined, `${origin} is not allowed`);
      assert.match(res.headers.vary, /Origin/i);
      const p = await preflight(app, origin);
      assert.equal(allowed(p), undefined);
      assert.notEqual(p.statusCode, 204);
    }
  });

  test('with nothing listed, the app on this server and native apps still work', async () => {
    const app = await server({ origins: [], allowLocal: false });
    await createUser({ username: 'viewer', password: 'viewerpassword' });
    assert.equal((await app.inject({ url: '/telly/' })).statusCode, 200);
    // A browser sends Origin on a same-origin POST too. It must not be refused.
    const same = await app.inject({
      method: 'POST', url: '/api/v1/auth/login', headers: { origin: 'https://telly.example.com', host: 'telly.example.com' },
      payload: { username: 'viewer', password: 'viewerpassword', device: { key: 'browser-key-1' } }
    });
    assert.equal(same.statusCode, 200);
    assert.equal(allowed(same), undefined);
    assert.equal((await login(app, 'viewer', 'viewerpassword')).statusCode, 200, 'no Origin at all');
  });
});

test('in development, this machine and the home network are allowed and the internet is not', async () => {
  const app = await server({ origins: [], allowLocal: true });
  for (const o of ['http://localhost:3000', 'http://127.0.0.1:5173', 'http://192.168.1.50:8080'])
    assert.equal(allowed(await get(app, o)), o);
  assert.equal(allowed(await get(app, 'https://evil.example')), undefined);
});

test('a name that only looks local is not local', () => {
  for (const o of ['http://10.0.0.1.evil.example', 'http://localhost.evil.example', 'http://172.32.0.1', 'http://8.8.8.8', 'null', 'file:///x'])
    assert.equal(isLocalOrigin(o), false, o);
  for (const o of ['http://10.1.2.3', 'http://172.16.0.1', 'https://[::1]:8443']) assert.equal(isLocalOrigin(o), true, o);
});

describe('the setting', () => {
  test('is a comma-separated list, tidied', () => {
    assert.deepEqual(parseOrigins(' https://Portal.Example.com/ ,http://a.example:8080,, '), [PORTAL, 'http://a.example:8080']);
    assert.deepEqual(parseOrigins(''), []);
  });

  test('refuses a wildcard or anything that is not an origin', () => {
    for (const bad of ['*', 'https://*.example.com', 'portal.example.com', 'https://a.example/path', 'ftp://a.example', 'null'])
      assert.throws(() => parseOrigins(bad), /TELLY_CORS_ORIGINS/, bad);
  });

  test('is read from the environment, and production turns the local allowance off', () => {
    const read = (env) => JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e',
      `const { config } = await import(${JSON.stringify(new URL('../src/config.js', import.meta.url).href)}); console.log(JSON.stringify(config.cors))`],
      { env: { ...process.env, ...env }, encoding: 'utf8' }).stdout);
    assert.deepEqual(read({ NODE_ENV: 'production', TELLY_CORS_ORIGINS: PORTAL }), { origins: [PORTAL], allowLocal: false });
    assert.deepEqual(read({ NODE_ENV: 'production', TELLY_CORS_ORIGINS: '' }), { origins: [], allowLocal: false });
    assert.deepEqual(read({ NODE_ENV: '', TELLY_CORS_ORIGINS: '' }), { origins: [], allowLocal: true });
  });
});
