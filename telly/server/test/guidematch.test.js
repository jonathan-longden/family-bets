import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { isolate } from './helpers.js';

isolate();
const { createEpgSource, syncEpgSource, looseTvgId, resolveTvgIds, coverage, nowNext, programmesFor }
  = await import('../src/services/xmltv.js');
const { closeDb } = await import('../src/db/index.js');

/* The guide spells its ids its own way; the playlist (iptv-org style) adds a
   feed tag and different capitals. Programmes run around "now" so now/next
   has something to find. */
const t = (mins) => {
  const d = new Date(Date.now() + mins * 60000);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}00 +0000`;
};
const XMLTV = `<?xml version="1.0"?><tv>
  <channel id="BBCOne.uk"><display-name>BBC One</display-name></channel>
  <channel id="itv1.uk"><display-name>ITV1</display-name></channel>
  <programme start="${t(-30)}" stop="${t(30)}" channel="BBCOne.uk"><title>On Now</title></programme>
  <programme start="${t(30)}" stop="${t(90)}" channel="BBCOne.uk"><title>On Next</title></programme>
  <programme start="${t(-10)}" stop="${t(50)}" channel="itv1.uk"><title>ITV Thing</title></programme>
</tv>`;

before(async () => {
  const src = createEpgSource({ name: 'Test guide', url: 'http://guide.example/epg.xml' });
  await syncEpgSource(src.id, { text: XMLTV });
});
after(() => closeDb());

test('the loose form drops the feed tag and the capitals', () => {
  assert.equal(looseTvgId('BBCOne.uk@SD'), 'bbcone.uk');
  assert.equal(looseTvgId('  ITV1.uk@HD '), 'itv1.uk');
  assert.equal(looseTvgId('bbcone.uk'), 'bbcone.uk');
  assert.equal(looseTvgId(null), '');
});

test('an exact id still matches itself, and a loose one finds the guide id', () => {
  const r = resolveTvgIds(['BBCOne.uk', 'bbcone.uk@HD', 'ITV1.uk@SD', 'nothing.xx']);
  assert.equal(r.get('BBCOne.uk'), 'BBCOne.uk');
  assert.equal(r.get('bbcone.uk@HD'), 'BBCOne.uk');
  assert.equal(r.get('ITV1.uk@SD'), 'itv1.uk');
  assert.equal(r.has('nothing.xx'), false);
});

test('coverage counts loose matches', () => {
  assert.deepEqual(coverage(['BBCOne.uk@SD', 'ITV1.uk@HD', 'nothing.xx']), { matched: 2, total: 3 });
});

test('now and next are answered under the playlist id', () => {
  const g = nowNext(['BBCOne.uk@SD', 'nothing.xx']);
  assert.deepEqual(Object.keys(g), ['BBCOne.uk@SD']);
  assert.equal(g['BBCOne.uk@SD'].now.title, 'On Now');
  assert.equal(g['BBCOne.uk@SD'].next.title, 'On Next');
});

test('a channel guide window follows the loose match too', () => {
  const list = programmesFor('itv1.UK@SD');
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'ITV Thing');
});
