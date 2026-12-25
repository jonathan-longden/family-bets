import { config } from '../config.js';
import { openDb, nowIso } from '../db/index.js';
import { ApiError, badRequest } from '../lib/errors.js';
import { stripe } from './stripe.js';

/**
 * Subscriptions, and what they entitle an account to.
 *
 * Two rules hold this together. Nothing here believes a client about a
 * payment: a subscription row is written only from what Stripe itself says.
 * And an event is treated as a nudge rather than as news, because events
 * arrive twice, late and out of order: the subscription is read afresh from
 * Stripe each time, so the last write is the current truth.
 */
const PROVIDER = 'stripe';
const PRODUCT = 'telly_annual_1999';
export const PLAN = { amount: 1999, currency: 'gbp', interval: 'year', trialDays: 7 };

/** Still going at the provider, so it may charge somebody again. */
const LIVE = ['trialing', 'active', 'past_due', 'unpaid', 'paused'];

/** Why billing is off, or '' when it is on. */
export function billingProblem() {
  const s = config.stripe;
  const missing = [['TELLY_STRIPE_KEY', s.secretKey], ['TELLY_STRIPE_WEBHOOK_SECRET', s.webhookSecret],
    ['TELLY_STRIPE_PRICE', s.priceId], ['TELLY_PUBLIC_URL', s.publicUrl]].filter(([, v]) => !v).map(([k]) => k);
  if (missing.length === 4) return 'not set up';
  if (missing.length) return `not set up: ${missing.join(', ')} missing`;
  if (!/^(sk|rk)_(test|live)_/.test(s.secretKey)) return 'TELLY_STRIPE_KEY is not a secret key';
  /* Taking real money is a decision, not a side effect of pasting a key. */
  if (isLiveKey() && !s.live) return 'a live key is set, but TELLY_STRIPE_LIVE is not true';
  return '';
}
const isLiveKey = () => /^(sk|rk)_live_/.test(config.stripe.secretKey);

function requireBilling() {
  if (billingProblem()) throw new ApiError(503, 'billing_off', 'Subscriptions are not switched on for this server.');
}

/* ------------------------------------------------------------ entitlement -- */

/**
 * May this account play things?
 *
 * An account the operator made is theirs to look after, and `enabled` and
 * `expires_at` already speak for it, until it takes out a subscription. For a
 * customer, or anybody who has had a subscription, the subscription decides.
 */
export function mayWatch(user) {
  if (user.role === 'admin') return true;
  const db = openDb();
  if (!user.customer && !db.prepare('SELECT 1 FROM subscriptions WHERE user_id = ?').get(user.id)) return true;
  return Boolean(db.prepare(`SELECT 1 FROM subscription_entitlements
    WHERE user_id = ? AND status = 'active' AND valid_until > ?`).get(user.id, nowIso()));
}

export function assertMayWatch(user) {
  if (!mayWatch(user)) throw new ApiError(402, 'subscription_required',
    'There is no active subscription on this account, so it cannot play anything at the moment.');
}

export function liveSubscription(userId) {
  return openDb().prepare(`SELECT * FROM subscriptions WHERE user_id = ? AND status IN (${LIVE.map(() => '?').join(',')})
    ORDER BY id DESC LIMIT 1`).get(userId, ...LIVE) || null;
}

/** What the account screen shows. */
export function billingSummary(user) {
  const latest = openDb().prepare('SELECT * FROM subscriptions WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(user.id);
  const sub = liveSubscription(user.id) || latest || null;
  return {
    available: !billingProblem(),
    canWatch: mayWatch(user),
    plan: { ...PLAN, trialDays: latest ? 0 : PLAN.trialDays },
    subscription: sub && {
      status: sub.status,
      live: LIVE.includes(sub.status),
      trialEndsAt: sub.status === 'trialing' ? sub.trial_ends_at : null,
      periodEndsAt: sub.current_period_end,
      cancelling: Boolean(sub.cancel_at_period_end)
    }
  };
}

/* --------------------------------------------------- reading from Stripe -- */

const iso = (seconds) => (seconds ? new Date(seconds * 1000).toISOString() : null);

/**
 * How long a subscription in this state is good for.
 *
 * A failed renewal still moves Stripe's period on a year, so `past_due` is
 * measured from when the unpaid period began, not from when it ends. A paid
 * one gets three days beyond its end, because Stripe retries an event it could
 * not deliver for three days and a customer who has paid should not be locked
 * out by our server having been down.
 */
function validUntil(sub, period) {
  if (sub.status === 'past_due') return iso(period.start + config.stripe.graceDays * 86400);
  if (sub.status !== 'trialing' && sub.status !== 'active') return null;
  if (sub.cancel_at) return iso(sub.cancel_at);
  return iso(period.end + (sub.cancel_at_period_end ? 0 : 3 * 86400));
}

/** Write down what Stripe says a subscription is. Returns why not, if not. */
function record(sub) {
  const db = openDb();
  const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id;
  /* Our own note of who this customer is, never the event's word for it. The
     customer has to match too: after a database is rebuilt an old user id can
     belong to somebody new. */
  const account = db.prepare('SELECT user_id FROM billing_accounts WHERE provider = ? AND provider_customer_id = ?')
    .get(PROVIDER, customer || '');
  if (!account || String(account.user_id) !== sub.metadata?.telly_user_id) return 'not a Telly account on this server';

  const item = sub.items?.data?.[0] || {};
  const period = {
    start: item.current_period_start || sub.current_period_start,
    end: item.current_period_end || sub.current_period_end
  };
  const until = validUntil(sub, period);
  const now = nowIso();
  db.transaction(() => {
    db.prepare(`INSERT INTO subscriptions (user_id, provider, provider_customer_id, provider_subscription_id, product_id,
        status, trial_started_at, trial_ends_at, current_period_start, current_period_end, cancel_at_period_end,
        cancelled_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT (provider, provider_subscription_id) DO UPDATE SET status = excluded.status,
        trial_started_at = excluded.trial_started_at, trial_ends_at = excluded.trial_ends_at,
        current_period_start = excluded.current_period_start, current_period_end = excluded.current_period_end,
        cancel_at_period_end = excluded.cancel_at_period_end, cancelled_at = excluded.cancelled_at,
        updated_at = excluded.updated_at`)
      .run(account.user_id, PROVIDER, customer, sub.id, PRODUCT, sub.status, iso(sub.trial_start), iso(sub.trial_end),
        iso(period.start), iso(sub.cancel_at || period.end),
        sub.cancel_at_period_end || sub.cancel_at ? 1 : 0, iso(sub.canceled_at), now, now);
    const { id } = db.prepare('SELECT id FROM subscriptions WHERE provider = ? AND provider_subscription_id = ?')
      .get(PROVIDER, sub.id);
    db.prepare(`INSERT INTO subscription_entitlements (subscription_id, user_id, product_id, status, valid_until, updated_at)
      VALUES (?,?,?,?,?,?) ON CONFLICT (subscription_id) DO UPDATE SET status = excluded.status,
        valid_until = excluded.valid_until, updated_at = excluded.updated_at`)
      .run(id, account.user_id, PRODUCT, until ? 'active' : 'inactive', until, now);
  })();
  return '';
}

/* One at a time, so an older answer from Stripe cannot be written after a
   newer one. One server and a trickle of events: a queue is enough. */
let queue = Promise.resolve();
function syncSubscription(id) {
  const run = queue.then(async () => record(await stripe('GET', `subscriptions/${encodeURIComponent(id)}`)));
  queue = run.catch(() => {});
  return run;
}

/** Which subscription an event is about, or '' when it is about something else. */
function subscriptionIn(event) {
  const o = event.data?.object || {};
  if (event.type.startsWith('customer.subscription.')) return o.id || '';
  if (event.type === 'checkout.session.completed') return o.subscription || '';
  if (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed')
    return o.parent?.subscription_details?.subscription || o.subscription || '';
  return '';
}

/**
 * One verified event. Recorded first; an event already dealt with is a no-op.
 * A failure is written down and thrown, so Stripe is told and tries again.
 */
export async function handleEvent(event) {
  const db = openDb();
  db.prepare(`INSERT INTO payment_events (provider, provider_event_id, event_type, received_at) VALUES (?,?,?,?)
    ON CONFLICT DO NOTHING`).run(PROVIDER, event.id, event.type, nowIso());
  const seen = db.prepare('SELECT * FROM payment_events WHERE provider = ? AND provider_event_id = ?').get(PROVIDER, event.id);
  if (seen.processed_at) return;
  const finish = (processedAt, note) => db.prepare(
    'UPDATE payment_events SET processed_at = ?, processing_error = ? WHERE id = ?').run(processedAt, note || null, seen.id);
  try {
    let note = '';
    if (Boolean(event.livemode) !== isLiveKey()) note = 'ignored: wrong mode';
    else {
      const id = subscriptionIn(event);
      if (id) note = await syncSubscription(id);
    }
    finish(nowIso(), note);
  } catch (e) {
    finish(null, String(e.cause || e.message));
    throw e;
  }
}

/* --------------------------------------------------------------- checkout -- */

/* The price is Stripe's to charge and ours to promise, so they are compared
   before anybody is sent to pay. */
async function assertPrice() {
  const p = await stripe('GET', `prices/${encodeURIComponent(config.stripe.priceId)}`);
  if (!p.active || p.unit_amount !== PLAN.amount || p.currency !== PLAN.currency ||
      p.recurring?.interval !== PLAN.interval || p.recurring?.interval_count !== 1) {
    const e = new ApiError(503, 'billing_off', 'Subscriptions are not available at the moment.');
    e.cause = 'TELLY_STRIPE_PRICE is not an active price of 19.99 GBP a year';
    throw e;
  }
}

const busy = new Set();

/**
 * An address on Stripe's own site where the customer enters a card and starts.
 * An open checkout is handed back rather than a second one made, so pressing
 * twice, or on two devices, cannot end in two subscriptions.
 */
export async function startCheckout(user) {
  requireBilling();
  if (user.role === 'admin') throw badRequest('An administrator account does not need a subscription.');
  if (busy.has(user.id)) throw new ApiError(409, 'busy', 'That is already being set up. Give it a moment.');
  busy.add(user.id);
  try {
    const db = openDb();
    const already = () => {
      if (liveSubscription(user.id)) throw new ApiError(409, 'already_subscribed', 'This account already has a subscription.');
    };
    already();
    await assertPrice();

    let account = db.prepare('SELECT * FROM billing_accounts WHERE user_id = ? AND provider = ?').get(user.id, PROVIDER);
    if (account?.checkout_session_id) {
      const open = await stripe('GET', `checkout/sessions/${encodeURIComponent(account.checkout_session_id)}`);
      if (open.status === 'open' && open.url) return { url: open.url };
      if (open.status === 'complete' && open.subscription) { await syncSubscription(open.subscription); already(); }
    }
    if (!account) {
      const customer = await stripe('POST', 'customers', { metadata: { telly_user_id: user.id } });
      db.prepare('INSERT INTO billing_accounts (user_id, provider, provider_customer_id, updated_at) VALUES (?,?,?,?)')
        .run(user.id, PROVIDER, customer.id, nowIso());
      account = { provider_customer_id: customer.id };
    }

    const trial = !db.prepare('SELECT 1 FROM subscriptions WHERE user_id = ?').get(user.id);   // one per account
    const back = (how) => `${config.stripe.publicUrl}/telly/?billing=${how}`;
    const session = await stripe('POST', 'checkout/sessions', {
      mode: 'subscription',
      customer: account.provider_customer_id,
      client_reference_id: user.id,
      line_items: [{ price: config.stripe.priceId, quantity: 1 }],
      payment_method_collection: 'always',
      subscription_data: {
        metadata: { telly_user_id: user.id },
        trial_period_days: trial ? PLAN.trialDays : undefined
      },
      success_url: back('done'),
      cancel_url: back('cancelled')
    });
    db.prepare('UPDATE billing_accounts SET checkout_session_id = ?, updated_at = ? WHERE user_id = ? AND provider = ?')
      .run(session.id, nowIso(), user.id, PROVIDER);
    return { url: session.url };
  } finally { busy.delete(user.id); }
}

/** Stripe's own page for changing the card, seeing invoices and cancelling. */
export async function openPortal(user) {
  requireBilling();
  const account = openDb().prepare('SELECT * FROM billing_accounts WHERE user_id = ? AND provider = ?').get(user.id, PROVIDER);
  if (!account) throw badRequest('There is no subscription on this account to manage.');
  const session = await stripe('POST', 'billing_portal/sessions', {
    customer: account.provider_customer_id, return_url: `${config.stripe.publicUrl}/telly/?billing=managed`
  });
  return { url: session.url };
}
