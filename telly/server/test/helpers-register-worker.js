/* A separate process trying to take a device slot; see devices.test.js. */
import { registerDevice } from '../src/services/devices.js';
import { openDb, closeDb } from '../src/db/index.js';

const [, , userId, key, max] = process.argv;
openDb();
process.send('ready');
process.once('message', () => {
  let result = 'registered';
  try { registerDevice(Number(userId), { key, name: key }, Number(max)); }
  catch (e) { result = e.code; }
  closeDb();
  process.send(result, () => process.disconnect());
});
