import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { config } from '../config.js';

/**
 * Encrypting something this server has to be able to read back. AES-256-GCM,
 * under a key derived from the server's secret, so a copy of the database
 * without that secret gives nothing away. `context` is bound in: a row moved
 * to another account does not open there.
 *
 * Losing or changing the secret makes these unreadable, for good.
 */
const key = () => Buffer.from(hkdfSync('sha256', config.secret, '', 'telly saved playlists v1', 32));

export function seal(value, context) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  c.setAAD(Buffer.from(String(context)));
  const body = Buffer.concat([c.update(JSON.stringify(value), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}

export function open(sealed, context) {
  const raw = Buffer.from(sealed, 'base64url');
  const d = createDecipheriv('aes-256-gcm', key(), raw.subarray(0, 12), { authTagLength: 16 });
  d.setAAD(Buffer.from(String(context)));
  d.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'));
}
