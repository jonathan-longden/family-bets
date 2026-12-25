import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { isolate, login, auth, SAMPLE_M3U } from './helpers.js';

const box = isolate();
const { buildServer } = await import('../src/index.js');
const { config } = await import('../src/config.js');
const { createUser } = await import('../src/services/users.js');
const { createSource, syncSource, assign } = await import('../src/services/sources.js');
const { billingProblem } = await import('../src/services/billing.js');
const { verifySignature } = await import('../src/services/stripe.js');
const { openDb, closeDb } = await import('../src/db/index.js');

/* ------------------------------------------------------ a pretend Stripe -- */
const PRICE = { id: 'price_1', active: true, unit_amount: 1999, currency: 'gbp', recurring: { interval: 'year', interval_count: 1 } };
const fake = { calls: [], price: PRICE, subs: {}, sessions: {}, down: false, n: 0 };
const upstream = createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => {
    const path = req.url.replace('/v1/', ''), params = Object.fromEntries(new URLSearchParams(body));
    fake.calls.push({ method: req.method, path, params, headers: req.headers });
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (fake.down) return send(500, { error: { message: 'sk_test_secret is unhappy' } });
    if (path.startsWith('prices/')) return send(200, fake.price);
    if (path === 'customers') return send(200, { id: `cus_${params['metadata[telly_user_id]']}` });
    if (path === 'checkout/sessions') {
      const s = { id: `cs_${++fake.n}`, status: 'open', url: `https://checkout.stripe.test/${fake.n}` };
      fake.sessions[s.id] = s;
      return send(200, s);
    }
    if (path.startsWith('checkout/sessions/')) return send(200, fake.sessions[path.split('/')[2]]);
    if (path === 'billing_portal/sessions') return send(200, { url: `https://portal.stripe.test/${params.customer}` });
    if (path.startsWith('subscriptions/')) return send(200, fake.subs[path.split('/')[1]]);
    return send(404, { error: { message: 'no such path' } });
  });
});

const SECRET = 'whsec_test', DAY = 86400, now = () => Math.floor(Date.now() / 1000);
let app, sourceId, channelId, people = 0, events = 0;

function sign(raw, { secret = SECRET, t = now() } = {}) {
  return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')},v0=ignored`;
}
const post = (raw, signature) => app.inject({ method: 'POST', url: '/api/v1/billing/stripe/webhook',
  headers: { 'content-type': 'application/json', 'stripe-signature': signature }, payload: raw });
const event = (type, object, extra = {}) => ({ id: `evt_${++events}`, type, livemode: false, data: { object }, ...extra });
const deliver = (e) => { const raw = JSON.stringify(e, null, 2); return post(raw, sign(raw)); };

/** A customer, signed in, with a channel to watch. */
async function customer() {
  const user = await createUser({ username: `payer${++people}`, password: 'payerpassword' });
  assign(user.id, sourceId);
  const { accessToken } = (await login(app, user.username, 'payerpassword')).json();
  const as = (method, url, payload) => app.inject({ method, url: `/api/v1${url}`, headers: auth(accessToken), payload });
  return { user, as,
    checkout: () => as('POST', '/billing/checkout', { accept: true }),
    billing: async () => (await as('GET', '/billing')).json(),
    play: async () => (await as('POST', `/stream/${channelId}/ticket`)).statusCode };
}

/** Set what Stripe says a subscription is, and tell the server something changed. */
async function stripeSays(user, status, extra = {}, type = 'customer.subscription.updated') {
  const { start = now() - DAY, end = now() + 365 * DAY, ...rest } = extra;
  const id = `sub_${user.id}`;
  fake.subs[id] = { id, customer: `cus_${user.id}`, status, metadata: { telly_user_id: String(user.id) },
    trial_start: status === 'trialing' ? start : null, trial_end: status === 'trialing' ? end : null,
    cancel_at_period_end: false, cancel_at: null, canceled_at: null,
    items: { data: [{ current_period_start: start, current_period_end: end }] }, ...rest };
  return deliver(event(type, { id }));
}

before(async () => {
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  Object.assign(config.stripe, { secretKey: 'sk_test_x', webhookSecret: SECRET, priceId: 'price_1',
    publicUrl: 'https://telly.test', live: false, apiBase: `http://127.0.0.1:${upstream.address().port}` });
  app = await buildServer({ logger: false });
  sourceId = createSource({ name: 'Mine', kind: 'm3u_text' }).id;
  await syncSource(sourceId, { text: SAMPLE_M3U });
  channelId = openDb().prepare("SELECT id FROM channels WHERE kind = 'live' LIMIT 1").get().id;
});
beforeEach(() => { fake.calls = []; fake.price = PRICE; fake.down = false; });
after(async () => { await app.close(); upstream.close(); closeDb(); box.cleanup(); });

describe('switching it on', () => {
  test('it is off until everything is set, and a live key needs saying twice', async () => {
    const was = { ...config.stripe };
    const c = await customer();
    for (const change of [{ webhookSecret: '' }, { secretKey: 'pk_test_x' }, { secretKey: 'sk_live_x' }, { secretKey: 'rk_live_x' }]) {
      Object.assign(config.stripe, was, change);
      assert.notEqual(billingProblem(), '');
      assert.equal((await c.checkout()).statusCode, 503);
      assert.equal((await deliver(event('x', {}))).statusCode, 503);
      assert.equal((await c.billing()).available, false);
    }
    assert.equal(fake.calls.length, 0, 'Stripe was never asked');
    Object.assign(config.stripe, was, { secretKey: 'sk_live_x', live: true });
    assert.equal(billingProblem(), '');
    Object.assign(config.stripe, was);
  });

  test('a price that is not what customers are told is refused', async () => {
    const c = await customer();
    for (const bad of [{ unit_amount: 199900 }, { currency: 'usd' }, { recurring: { interval: 'month', interval_count: 1 } }, { active: false }]) {
      fake.price = { ...PRICE, ...bad };
      assert.equal((await c.checkout()).statusCode, 503);
    }
  });
});

describe('starting a trial', () => {
  test('the customer has to agree, and is sent to Stripe with a card-required seven-day trial', async () => {
    const c = await customer();
    assert.equal((await c.as('POST', '/billing/checkout', { accept: false })).statusCode, 400);
    assert.equal((await c.as('POST', '/billing/checkout', {})).statusCode, 400);
    const res = await c.checkout();
    assert.match(res.json().url, /^https:\/\/checkout\.stripe\.test/);
    const { params, headers } = fake.calls.find(x => x.path === 'checkout/sessions');
    assert.equal(params.mode, 'subscription');
    assert.equal(params['line_items[0][price]'], 'price_1');
    assert.equal(params['subscription_data[trial_period_days]'], '7');
    assert.equal(params.payment_method_collection, 'always');
    assert.equal(params['subscription_data[metadata][telly_user_id]'], String(c.user.id));
    assert.equal(headers['stripe-version'], '2025-03-31.basil');
    assert.match(openDb().prepare("SELECT detail FROM audit_log WHERE action = 'billing_checkout' AND user_id = ?").get(c.user.id).detail, /trial=7d then 1999 gbp/);
  });

  test('opening or abandoning a checkout is not a subscription, and changes nothing', async () => {
    const c = await customer();
    await c.checkout();
    assert.equal((await c.billing()).subscription, null);
    assert.equal(await c.play(), 200);
  });

  test('pressing twice gives the same checkout, not a second subscription', async () => {
    const c = await customer();
    const url = (await c.checkout()).json().url;
    assert.equal((await c.checkout()).json().url, url);
    const d = await customer();
    const both = await Promise.all([d.checkout(), d.checkout()]);
    assert.deepEqual(both.map(r => r.statusCode).sort(), [200, 409]);
  });

  test('a finished checkout whose event was lost is found rather than repeated', async () => {
    const c = await customer();
    await c.checkout();
    fake.down = false;
    await stripeSays(c.user, 'trialing', { end: now() + 7 * DAY }, 'something.irrelevant');
    const { checkout_session_id: id } = openDb().prepare('SELECT * FROM billing_accounts WHERE user_id = ?').get(c.user.id);
    Object.assign(fake.sessions[id], { status: 'complete', subscription: `sub_${c.user.id}` });
    const again = await c.checkout();
    assert.equal(again.json().error.code, 'already_subscribed');
    assert.equal((await c.billing()).subscription.status, 'trialing');
  });

  test('there is one trial per account', async () => {
    const c = await customer();
    await c.checkout();
    await stripeSays(c.user, 'canceled');
    fake.sessions = Object.fromEntries(Object.entries(fake.sessions).map(([k, v]) => [k, { ...v, status: 'expired' }]));
    assert.equal((await c.billing()).plan.trialDays, 0);
    fake.calls = [];
    assert.equal((await c.checkout()).statusCode, 200);
    assert.equal(fake.calls.find(x => x.path === 'checkout/sessions').params['subscription_data[trial_period_days]'], undefined);
  });
});

describe('what a subscription allows', () => {
  let c;
  before(async () => { c = await customer(); await c.checkout(); });

  test('a trial plays, and says when the first payment is', async () => {
    const end = now() + 7 * DAY;
    assert.equal((await stripeSays(c.user, 'trialing', { end }, 'customer.subscription.created')).statusCode, 200);
    const b = await c.billing();
    assert.equal(b.subscription.status, 'trialing');
    assert.equal(b.subscription.trialEndsAt, new Date(end * 1000).toISOString());
    assert.equal(await c.play(), 200);
  });

  test('a paid year plays, and a cancelled one plays to its end', async () => {
    await stripeSays(c.user, 'active');
    assert.equal(await c.play(), 200);
    for (const how of [{ cancel_at_period_end: true }, { cancel_at: now() + 30 * DAY }]) {
      await stripeSays(c.user, 'active', how);
      assert.equal((await c.billing()).subscription.cancelling, true);
      assert.equal(await c.play(), 200);
    }
    await stripeSays(c.user, 'active', { cancel_at_period_end: true, end: now() - 5 });
    assert.equal(await c.play(), 402, 'its last day has gone');
  });

  test('a failed renewal has seven days, not the year Stripe has moved on to', async () => {
    await stripeSays(c.user, 'past_due', { start: now() - 6 * DAY });
    assert.equal(await c.play(), 200);
    await stripeSays(c.user, 'past_due', { start: now() - 8 * DAY });
    assert.equal(await c.play(), 402);
  });

  test('ended, unpaid and unconfirmed do not play, but the account still opens', async () => {
    for (const status of ['canceled', 'unpaid', 'incomplete', 'incomplete_expired', 'paused']) {
      await stripeSays(c.user, status);
      assert.equal(await c.play(), 402, status);
    }
    const again = await login(app, c.user.username, 'payerpassword');
    assert.equal(again.statusCode, 200, 'they have to be able to sign in to renew');
    assert.equal((await c.billing()).canWatch, false);
    assert.equal((await c.as('GET', '/me/devices')).statusCode, 200);
    assert.match((await c.as('POST', '/billing/portal')).json().url, new RegExp(`cus_${c.user.id}$`));
  });

  test('an account that never subscribed is left to the operator', async () => {
    const other = await customer();
    assert.equal(await other.play(), 200);
    assert.equal((await other.as('POST', '/billing/portal')).statusCode, 400);
  });

  test('an account that is still being charged cannot be deleted', async () => {
    await createUser({ username: 'boss', password: 'bosspassword', role: 'admin' });
    const boss = auth((await login(app, 'boss', 'bosspassword')).json().accessToken);
    const del = () => app.inject({ method: 'DELETE', url: `/api/v1/admin/users/${c.user.id}`, headers: boss });
    await stripeSays(c.user, 'active');
    assert.equal((await del()).statusCode, 400);
    await stripeSays(c.user, 'canceled');
    assert.equal((await del()).statusCode, 200);
  });
});

describe('believing an event', () => {
  const rows = (id) => openDb().prepare('SELECT * FROM payment_events WHERE provider_event_id = ?').all(id);

  test('only with a signature over exactly those bytes, made recently', async () => {
    const raw = JSON.stringify(event('customer.subscription.updated', { id: 'sub_x' }));
    for (const [body, s] of [[raw, ''], [raw, 'nonsense'], [raw, sign(raw, { secret: 'whsec_other' })],
      [raw.replace('sub_x', 'sub_y'), sign(raw)], [raw, sign(raw, { t: now() - 600 })], [raw, sign(raw).replace('v1=', 'v0=')]]) {
      assert.equal((await post(body, s)).statusCode, 400);
    }
    assert.equal(rows(JSON.parse(raw).id).length, 0);
    assert.equal(verifySignature(Buffer.from(raw), sign(raw), ''), false, 'no secret is not a match');
    const two = `${sign(raw, { secret: 'whsec_old' })},${sign(raw).split(',')[1]}`;
    assert.equal(verifySignature(Buffer.from(raw), two, SECRET), true, 'either secret, while one is being replaced');
  });

  test('once: a repeat does nothing', async () => {
    const e = event('customer.subscription.updated', { id: 'sub_none' });
    const c = await customer(); await c.checkout();
    await stripeSays(c.user, 'active');
    e.data.object.id = `sub_${c.user.id}`;
    await deliver(e);
    fake.calls = [];
    assert.equal((await deliver(e)).statusCode, 200);
    assert.equal(fake.calls.length, 0);
    assert.equal(rows(e.id).length, 1);
  });

  test('an old event arriving late does not undo the present', async () => {
    const c = await customer(); await c.checkout();
    await stripeSays(c.user, 'canceled');
    await deliver(event('customer.subscription.updated', { id: `sub_${c.user.id}`, status: 'active' }));
    assert.equal(await c.play(), 402);
  });

  test('a failure is reported, kept, and put right by the retry', async () => {
    const c = await customer(); await c.checkout();
    await stripeSays(c.user, 'trialing');
    fake.subs[`sub_${c.user.id}`].status = 'canceled';
    const e = event('customer.subscription.deleted', { id: `sub_${c.user.id}` });
    fake.down = true;
    const failed = await deliver(e);
    assert.equal(failed.statusCode, 502);
    assert.doesNotMatch(failed.body, /sk_test/, "Stripe's own words are not passed on");
    assert.equal(rows(e.id)[0].processed_at, null);
    fake.down = false;
    assert.equal((await deliver(e)).statusCode, 200);
    assert.ok(rows(e.id)[0].processed_at);
    assert.equal(await c.play(), 402);
  });

  test('not about somebody else: another product, another server, or the wrong mode', async () => {
    const c = await customer(); await c.checkout();
    await stripeSays(c.user, 'active', { metadata: {} });
    await stripeSays(c.user, 'active', { customer: 'cus_stranger' });
    await stripeSays(c.user, 'active', { metadata: { telly_user_id: '1' } });
    await deliver(event('customer.subscription.updated', { id: `sub_${c.user.id}` }, { livemode: true }));
    assert.equal((await c.billing()).subscription, null);
  });

  test('invoice and checkout events lead to the same place', async () => {
    const c = await customer(); await c.checkout();
    const id = `sub_${c.user.id}`;
    await stripeSays(c.user, 'active', {}, 'unrelated.event');
    assert.equal((await c.billing()).subscription, null);
    await deliver(event('checkout.session.completed', { subscription: id }));
    assert.equal((await c.billing()).subscription.status, 'active');
    fake.subs[id].status = 'past_due';
    await deliver(event('invoice.payment_failed', { parent: { subscription_details: { subscription: id } } }));
    assert.equal((await c.billing()).subscription.status, 'past_due');
  });
});
