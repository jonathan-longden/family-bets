import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from '../config.js';
import { ApiError } from '../lib/errors.js';

/**
 * The small part of Stripe's API that Telly uses. Card details never come
 * here: Stripe's own hosted pages collect them.
 *
 * The version is pinned so an upgrade on the Stripe account cannot change the
 * shape of an answer underneath this code. From this version a billing period
 * belongs to the subscription's item, not to the subscription.
 */
const VERSION = '2025-03-31.basil';

/** { a: { b: [{ c: 1 }] } } to a[b][0][c]=1, which is how Stripe reads a form. */
function form(value, prefix, out = new URLSearchParams()) {
  if (value === undefined || value === null) return out;
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) form(v, prefix ? `${prefix}[${k}]` : k, out);
  } else out.append(prefix, String(value));
  return out;
}

export async function stripe(method, path, params) {
  let res, body;
  try {
    res = await fetch(`${config.stripe.apiBase}/v1/${path}`, {
      method,
      headers: { authorization: `Bearer ${config.stripe.secretKey}`, 'stripe-version': VERSION },
      body: params ? form(params) : undefined,
      signal: AbortSignal.timeout(15000)
    });
    body = await res.json();
  } catch (e) {
    throw new ApiError(502, 'billing_unavailable', 'The payment service did not answer. Try again in a moment.');
  }
  if (!res.ok) {
    /* Stripe's own words go to the log through `cause`, not to a customer. */
    const err = new ApiError(502, 'billing_unavailable', 'The payment service could not do that. Try again in a moment.');
    err.cause = `${method} ${path}: ${res.status} ${body?.error?.code || ''} ${body?.error?.message || ''}`.trim();
    throw err;
  }
  return body;
}

/**
 * Did Stripe send this? The signature covers the timestamp and the exact bytes
 * of the body, so the body must not have been parsed and rewritten first.
 * There may be several v1 signatures while a secret is being replaced.
 */
export function verifySignature(raw, header, secret, { now = Date.now(), toleranceSeconds = 300 } = {}) {
  const parts = String(header || '').split(',').map((p) => {
    const i = p.indexOf('=');
    return [p.slice(0, i).trim(), p.slice(i + 1)];
  });
  const t = parts.find(([k]) => k === 't')?.[1];
  if (!secret || !/^\d+$/.test(t || '') || Math.abs(now / 1000 - Number(t)) > toleranceSeconds) return false;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(raw).digest();
  return parts.some(([k, v]) => {
    if (k !== 'v1' || !/^[0-9a-f]{64}$/.test(v)) return false;
    return timingSafeEqual(Buffer.from(v, 'hex'), expected);
  });
}
