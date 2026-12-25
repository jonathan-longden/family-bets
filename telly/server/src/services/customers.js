import { randomBytes } from 'node:crypto';
import { config } from '../config.js';
import { openDb, nowIso } from '../db/index.js';
import { ApiError, badRequest, forbidden, notFound } from '../lib/errors.js';
import { open, seal } from '../lib/secretbox.js';
import { verifyPassword } from '../lib/passwords.js';
import { createUser, getUser, setPassword } from './users.js';
import { billingProblem, liveSubscription } from './billing.js';

/* ---------------------------------------------------------------- sign-up -- */

/**
 * Why sign-up is shut, or '' when it is open. It needs payments working and
 * terms to agree to: an account that can do nothing, made on terms nobody can
 * read, is worse than a closed door.
 */
export function signupProblem() {
  if (!config.signup.enabled) return 'not switched on';
  if (billingProblem()) return `billing is off (${billingProblem()})`;
  if (!config.signup.termsUrl) return 'TELLY_TERMS_URL missing';
  if (!config.signup.privacyUrl) return 'TELLY_PRIVACY_URL missing';
  return '';
}

export async function signUp({ email, password }) {
  if (signupProblem()) throw new ApiError(503, 'signup_closed', 'Sign-up is not open at the moment.');
  const address = String(email).trim().toLowerCase();
  if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>".]{2,}$/.test(address) || address.length > 254)
    throw badRequest('That does not look like an email address.');
  const taken = () => new ApiError(409, 'email_taken', 'There is already an account for that email. Sign in instead.');
  if (openDb().prepare('SELECT 1 FROM users WHERE email = ?').get(address)) throw taken();
  try {
    /* The username is only there because an account has to have one. */
    return await createUser({
      username: `c-${randomBytes(9).toString('hex')}`, password, displayName: address.split('@')[0].slice(0, 64),
      sections: ['live', 'movies', 'series', 'favourites', 'settings'], email: address, customer: true
    });
  } catch (e) {
    if (/UNIQUE.*email/.test(e.message)) throw taken();
    throw e;
  }
}

/* ---------------------------------------------------------- their account -- */

async function checkPassword(user, password) {
  if (!await verifyPassword(password, { hash: user.password_hash, salt: user.password_salt }))
    throw forbidden('That is not your current password.');
}

/** Changes it, and signs every other device out. */
export async function changePassword(user, current, next, sessionId) {
  await checkPassword(user, current);
  await setPassword(user.id, next);
  openDb().prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL')
    .run(nowIso(), user.id, sessionId);
}

/** Closes a customer's account and removes what is held about them. */
export async function closeAccount(user, password) {
  if (!user.customer) throw badRequest('Whoever runs this server looks after this account. Ask them to remove it.');
  await checkPassword(user, password);
  /* Deleting the row here does not tell Stripe to stop. One already cancelled
     will not charge again, so that one can go. */
  const sub = liveSubscription(user.id);
  if (sub && !sub.cancel_at_period_end)
    throw new ApiError(409, 'subscription_running', 'Cancel your subscription first, so you are not charged again. Then delete the account.');
  const db = openDb();
  db.transaction(() => {
    db.prepare('UPDATE audit_log SET ip = ? WHERE user_id = ?').run('', user.id);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  })();
}

/* -------------------------------------------------------- their playlists -- */

const MAX_PLAYLISTS = 10;
const summary = (r) => ({ id: r.id, name: r.name, kind: r.kind, createdAt: r.created_at });

export function savedPlaylists(userId) {
  return openDb().prepare('SELECT * FROM saved_playlists WHERE user_id = ? ORDER BY id').all(userId).map(summary);
}

function webAddress(text) {
  let u;
  try { u = new URL(String(text || '').trim()); } catch { u = null; }
  if (!u || !/^https?:$/.test(u.protocol)) throw badRequest('That address needs to start with http:// or https://.');
  return u;
}

export function savePlaylist(userId, { name, kind, url, username, password }) {
  const u = webAddress(url);
  let secret;
  if (kind === 'xtream') {
    if (!username || !password) throw badRequest('Server, username and password are all needed.');
    secret = { url: u.href.replace(/\/+$/, ''), username, password };
  } else secret = { url: u.href };
  const db = openDb();
  return db.transaction(() => {
    if (savedPlaylists(userId).length >= MAX_PLAYLISTS)
      throw badRequest(`An account holds ${MAX_PLAYLISTS} playlists. Remove one to add another.`);
    /* Named after the site, never the whole address: that can hold a password. */
    const { lastInsertRowid } = db.prepare(
      'INSERT INTO saved_playlists (user_id, name, kind, secret, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(userId, String(name || '').trim() || u.hostname, kind, seal(secret, userId), nowIso());
    return summary(db.prepare('SELECT * FROM saved_playlists WHERE id = ?').get(lastInsertRowid));
  }).immediate();
}

/** One playlist with its address, for the owner's own device to load. */
export function openPlaylist(userId, id) {
  const row = openDb().prepare('SELECT * FROM saved_playlists WHERE id = ? AND user_id = ?').get(id, userId);
  if (!row) throw notFound('No such playlist on this account.');
  try { return { ...summary(row), ...open(row.secret, userId) }; }
  catch { throw new ApiError(410, 'playlist_unreadable', 'That playlist can no longer be read. Remove it and add it again.'); }
}

export function removePlaylist(userId, id) {
  const { changes } = openDb().prepare('DELETE FROM saved_playlists WHERE id = ? AND user_id = ?').run(id, userId);
  if (!changes) throw notFound('No such playlist on this account.');
}
