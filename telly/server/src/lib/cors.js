/**
 * Which browser origins may call the API from another site.
 *
 * The app served by this server shares its origin and never needs this, and
 * native apps do not have an origin at all. This is only for a browser page
 * hosted somewhere else, such as a separate customer portal.
 */

/** 'https://a.example, https://b.example' to a checked list of origins. */
export function parseOrigins(text) {
  return String(text || '').split(',').map(s => s.trim()).filter(Boolean).map((entry) => {
    let url;
    try { url = new URL(entry); } catch { url = null; }
    /* Refused at startup rather than ignored: a typo that quietly allowed
       nothing, or a '*' that allowed everybody, is found much later. */
    if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash || url.hostname.includes('*')) {
      throw new Error(`TELLY_CORS_ORIGINS: "${entry}" is not an origin. ` +
        'Use full origins such as https://portal.example.com, separated by commas. Wildcards are not supported.');
    }
    return url.origin;
  });
}

/** This machine, or a private IPv4 address on the home network. */
export function isLocalOrigin(origin) {
  let url;
  try { url = new URL(origin); } catch { return false; }
  if (!/^https?:$/.test(url.protocol)) return false;
  const host = url.hostname;
  if (host === 'localhost' || host === '[::1]') return true;
  // Anchored to a whole IPv4 address, so 10.0.0.1.evil.example is not one.
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/**
 * The `origin` option for @fastify/cors. An origin that is not allowed gets
 * no CORS headers, which is what makes a browser refuse it. It is not an
 * error, because a same-origin POST carries an Origin header too.
 */
export function corsOrigin({ origins, allowLocal }) {
  const allowed = new Set(origins);
  return (origin, cb) => cb(null, Boolean(origin) &&
    (allowed.has(origin) || (allowLocal && isLocalOrigin(origin))));
}
