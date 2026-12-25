import { environmentFor } from './auth.js';
import { listDevices, publicDevice, revokeDevice } from '../services/devices.js';
import { changePassword, closeAccount, openPlaylist, removePlaylist, savePlaylist, savedPlaylists }
  from '../services/customers.js';
import { favourites, addFavourite, removeFavourite, recent, markWatched, settings, putSettings } from '../services/profile.js';

/** Everything about the signed-in user. Scoped to request.auth throughout. */
export default async function meRoutes(app) {
  app.addHook('preHandler', app.authenticate);

  app.get('/', async (request) => environmentFor(request.auth.user, request.auth.deviceId));

  app.get('/devices', async (request) => ({
    maxDevices: request.auth.user.max_devices,
    devices: listDevices(request.auth.user.id).map(d => publicDevice(d, request.auth.deviceId))
  }));

  app.delete('/devices/:id', async (request) => {
    revokeDevice(request.auth.user.id, Number(request.params.id));
    return { ok: true };
  });

  const secret = { type: 'string', minLength: 1, maxLength: 200 };

  app.post('/password', {
    schema: { body: { type: 'object', required: ['current', 'next'],
      properties: { current: secret, next: { type: 'string', minLength: 8, maxLength: 200 } } } },
    config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: (request) => request.ip } }
  }, async (request) => {
    await changePassword(request.auth.user, request.body.current, request.body.next, request.auth.session.id);
    return { ok: true };
  });

  app.post('/close', {
    schema: { body: { type: 'object', required: ['password'], properties: { password: secret } } },
    config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: (request) => request.ip } }
  }, async (request) => {
    await closeAccount(request.auth.user, request.body.password);
    return { ok: true };
  });

  /* Their own playlists. The list carries names only; the address comes one at
     a time, and like playing, it needs a subscription. Removing one does not. */
  app.get('/playlists', async (request) => ({ playlists: savedPlaylists(request.auth.user.id) }));

  app.post('/playlists', {
    preHandler: [app.mayWatch],
    schema: { body: { type: 'object', required: ['kind', 'url'], properties: {
      name: { type: 'string', maxLength: 80 }, kind: { type: 'string', enum: ['m3u_url', 'xtream'] },
      url: { type: 'string', minLength: 1, maxLength: 2000 }, username: secret, password: secret
    } } }
  }, async (request, reply) => reply.status(201).send({ playlist: savePlaylist(request.auth.user.id, request.body) }));

  app.get('/playlists/:id', { preHandler: [app.mayWatch] }, async (request, reply) => {
    reply.header('cache-control', 'no-store');
    return { playlist: openPlaylist(request.auth.user.id, Number(request.params.id)) };
  });

  app.delete('/playlists/:id', async (request) => {
    removePlaylist(request.auth.user.id, Number(request.params.id));
    return { ok: true };
  });

  app.get('/favourites', async (request) => ({ channels: favourites(request.auth.user.id) }));

  app.put('/favourites/:channelId', async (request) => {
    addFavourite(request.auth.user.id, Number(request.params.channelId));
    return { ok: true };
  });

  app.delete('/favourites/:channelId', async (request) => {
    removeFavourite(request.auth.user.id, Number(request.params.channelId));
    return { ok: true };
  });

  app.get('/recent', async (request) => ({ channels: recent(request.auth.user.id, request.query.limit) }));

  app.post('/recent/:channelId', {
    schema: { body: { type: 'object', properties: { positionMs: { type: 'integer', minimum: 0 } } } }
  }, async (request) => {
    markWatched(request.auth.user.id, Number(request.params.channelId), request.body?.positionMs || 0);
    return { ok: true };
  });

  app.get('/settings', async (request) => ({ settings: settings(request.auth.user.id) }));

  app.put('/settings', {
    schema: { body: { type: 'object', additionalProperties: true } }
  }, async (request) => ({ settings: putSettings(request.auth.user.id, request.body) }));
}
