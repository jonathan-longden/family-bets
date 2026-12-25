import { config } from '../config.js';
import { openDb, nowIso } from '../db/index.js';
import { ApiError, badRequest } from '../lib/errors.js';
import { billingProblem, billingSummary, handleEvent, openPortal, startCheckout, PLAN } from '../services/billing.js';
import { verifySignature } from '../services/stripe.js';

export default async function billingRoutes(app) {
  app.get('/billing', { preHandler: [app.authenticate] }, async (request) => billingSummary(request.auth.user));

  /* `accept` is the customer agreeing to the trial and the renewal, which the
     screen has to have put in front of them. It is kept in the audit log. */
  app.post('/billing/checkout', {
    preHandler: [app.authenticate],
    schema: { body: { type: 'object', required: ['accept'], properties: { accept: { type: 'boolean', const: true } } } }
  }, async (request) => {
    const { user } = request.auth;
    const { trialDays } = billingSummary(user).plan;
    const out = await startCheckout(user);
    openDb().prepare('INSERT INTO audit_log (at, user_id, actor, action, detail, ip) VALUES (?,?,?,?,?,?)')
      .run(nowIso(), user.id, 'api', 'billing_checkout',
        `accepted trial=${trialDays}d then ${PLAN.amount} ${PLAN.currency} per ${PLAN.interval}, renewing`, request.ip || '');
    return out;
  });

  app.post('/billing/portal', { preHandler: [app.authenticate] }, async (request) => openPortal(request.auth.user));

  /* In a scope of its own because the signature is over the exact bytes sent,
     so here, and only here, JSON is left unparsed. */
  app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer' }, (request, body, done) => done(null, body));
    scope.post('/billing/stripe/webhook', async (request) => {
      if (billingProblem()) throw new ApiError(503, 'billing_off', 'Subscriptions are not switched on for this server.');
      const raw = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
      if (!verifySignature(raw, request.headers['stripe-signature'], config.stripe.webhookSecret))
        throw badRequest('That signature is not valid.');
      let event;
      try { event = JSON.parse(raw.toString('utf8')); } catch { event = null; }
      if (!event?.id || !event?.type) throw badRequest('That is not an event.');
      await handleEvent(event);
      return { received: true };
    });
  });
}
