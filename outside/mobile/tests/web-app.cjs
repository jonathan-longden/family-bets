/* The test suite.

   Serves the web app over localhost, drives it in Chromium with the forecast
   stubbed, and asserts on the arithmetic (pure, callable directly), the mouth
   (also pure), and the screen (not).

   It tests the web app, which is the app: the iOS and Android builds ship the
   same files with a native bridge attached, so everything proved here is
   proved for all three. What it cannot reach is the bridge itself — a share
   sheet and a location prompt only exist on a real phone — and those are in
   the device checklist in mobile/README.md instead.

   Run it with `npm test` from mobile/. */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

/* mobile/tests → outside/ */
const ROOT = path.resolve(__dirname, '..', '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' };

let pass = 0, fail = 0;
const failures = [];

function ok(name, cond, detail) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}
function eq(name, got, want) {
  ok(name, JSON.stringify(got) === JSON.stringify(want), 'got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want));
}

function serve() {
  const server = http.createServer((req, res) => {
    let file = decodeURIComponent(req.url.split('?')[0]);
    if (file === '/') file = '/index.html';
    fs.readFile(path.join(ROOT, file), (err, data) => {
      if (err) { res.writeHead(404); res.end('no'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'text/plain' });
      res.end(data);
    });
  });
  return new Promise(resolve => server.listen(0, () => resolve(server)));
}

/* ------------------------------------------------------------ the stub sky */

function topOfHour() { return Math.floor(Date.now() / 1000 / 3600) * 3600; }

/* Builds a whole API answer: 15 days of daily, hours across them, and a
   current block. `hourAt(i)` describes the i-th hour from the start. */
function makeForecast(start, opts) {
  opts = opts || {};
  const offset = opts.offset === undefined ? 0 : opts.offset;
  const hourCount = opts.hours || 72;
  const hourAt = opts.hourAt || (() => ({ t: 14, c: 3 }));
  const dayAt = opts.dayAt || (i => ({ max: 15, min: 8, c: 3, p: 20 }));

  const H = { time: [], temperature_2m: [], apparent_temperature: [], relative_humidity_2m: [],
    precipitation_probability: [], precipitation: [], weather_code: [], wind_speed_10m: [],
    wind_gusts_10m: [], visibility: [], cape: [], freezing_level_height: [], is_day: [] };

  for (let i = 0; i < hourCount; i++) {
    const h = hourAt(i);
    H.time.push(start + i * 3600);
    H.temperature_2m.push(h.t);
    H.apparent_temperature.push(h.f === undefined ? h.t : h.f);
    H.relative_humidity_2m.push(h.hum === undefined ? 70 : h.hum);
    H.precipitation_probability.push(h.p || 0);
    H.precipitation.push(h.mm || 0);
    H.weather_code.push(h.c === undefined ? 3 : h.c);
    H.wind_speed_10m.push(h.w === undefined ? 10 : h.w);
    H.wind_gusts_10m.push(h.g === undefined ? (h.w === undefined ? 16 : h.w + 6) : h.g);
    H.visibility.push(h.vis === undefined ? 24000 : h.vis);
    /* `cape: null` is how a model that does not produce it answers, and the
       storm read has to cope with that rather than reading it as calm. */
    H.cape.push(h.cape === undefined ? 20 : h.cape);
    H.freezing_level_height.push(h.freeze === undefined ? 2200 : h.freeze);
    H.is_day.push(h.n ? 0 : 1);
  }

  const D = { time: [], weather_code: [], temperature_2m_max: [], temperature_2m_min: [],
    apparent_temperature_max: [], sunrise: [], sunset: [], precipitation_probability_max: [],
    precipitation_sum: [], wind_speed_10m_max: [], wind_gusts_10m_max: [], uv_index_max: [] };

  /* The app asks for three days of history as well as fifteen ahead, so the
     stub starts three days back and today is day three. */
  const midnight = Math.floor((start + offset) / 86400) * 86400 - offset - 3 * 86400;
  for (let i = 0; i < 18; i++) {
    const d = dayAt(i - 3);
    D.time.push(midnight + i * 86400);
    D.weather_code.push(d.c === undefined ? 3 : d.c);
    D.temperature_2m_max.push(d.max);
    D.temperature_2m_min.push(d.min);
    D.apparent_temperature_max.push(d.feels === undefined ? d.max - 1 : d.feels);
    D.sunrise.push(midnight + i * 86400 + 6 * 3600);
    D.sunset.push(midnight + i * 86400 + (opts.sunsetHour === undefined ? 20 : opts.sunsetHour) * 3600);
    /* Beyond a week the model stops offering a probability at all. */
    D.precipitation_probability_max.push(d.p === undefined ? null : d.p);
    D.precipitation_sum.push(d.mm === undefined ? 0 : d.mm);
    D.wind_speed_10m_max.push(d.w === undefined ? 18 : d.w);
    D.wind_gusts_10m_max.push(d.g === undefined ? 30 : d.g);
    D.uv_index_max.push(3);
  }

  const c = opts.current || hourAt(0);
  return {
    utc_offset_seconds: offset,
    current: {
      time: start + 60,
      temperature_2m: c.t,
      apparent_temperature: c.f === undefined ? c.t : c.f,
      relative_humidity_2m: c.hum === undefined ? 70 : c.hum,
      precipitation: c.mm || 0,
      weather_code: c.c === undefined ? 3 : c.c,
      wind_speed_10m: c.w === undefined ? 10 : c.w,
      wind_gusts_10m: c.g === undefined ? 16 : c.g,
      is_day: c.n ? 0 : 1
    },
    hourly: H,
    daily: D
  };
}

const CLEAR_DAY = { t: 21, f: 21, c: 0, p: 0, hum: 55 };
const WET_DAY = { t: 11, f: 9, c: 63, p: 90, mm: 2.2, w: 24 };

async function main() {
  const server = await serve();
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  /* PLAYWRIGHT_BROWSERS_PATH points at a shared browser on some machines and
     nothing at all on others, so an explicitly installed Chromium wins where
     there is one and Playwright's own is used everywhere else. */
  const shared = process.env.PW_CHROMIUM || '/opt/pw-browsers/chromium';
  const browser = await chromium.launch(fs.existsSync(shared) ? { executablePath: shared } : {});

  const errors = [];
  const context = await browser.newContext({ serviceWorkers: 'block', permissions: [] });
  const page = await context.newPage();
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));

  let stub = null;
  await context.route('https://api.open-meteo.com/**', route => {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stub) });
  });
  await context.route('https://geocoding-api.open-meteo.com/**', route => {
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ results: [{ name: 'Ilkley', admin1: 'England', country: 'United Kingdom', latitude: 53.925, longitude: -1.822 }] })
    });
  });

  const start = topOfHour();
  stub = makeForecast(start, { hourAt: () => CLEAR_DAY, dayAt: () => ({ max: 21, min: 12, c: 0, p: 10 }) });

  await page.goto(base + 'index.html');
  await page.waitForFunction(() => !!(window.Weather && window.Voice && window.Brand));

  /* --------------------------------------------------------- suite: parsing */

  console.log('\nreading the forecast');
  const parsed = await page.evaluate(({ start, stubJson }) => {
    const W = window.Weather;
    const json = JSON.parse(stubJson);
    const f = W.parse(json, { name: 'Test' });

    /* the same forecast written the other documented way */
    const asStrings = JSON.parse(stubJson);
    const iso = t => new Date((t + json.utc_offset_seconds) * 1000).toISOString().slice(0, 16);
    asStrings.hourly.time = json.hourly.time.map(iso);
    asStrings.daily.time = json.daily.time.map(iso);
    asStrings.daily.sunrise = json.daily.sunrise.map(iso);
    asStrings.daily.sunset = json.daily.sunset.map(iso);
    asStrings.current.time = iso(json.current.time);
    const g = W.parse(asStrings, {});

    const out = {
      days: f.days.length,
      hours: f.hours.length,
      firstHour: f.hours[0].t - start,
      current: !!f.current && f.current.temp,
      stringsMatch: g.hours[0].t === f.hours[0].t && g.days[3].t === f.days[3].t,
      fields: {
        temp: f.hours[0].temp, feels: f.hours[0].feels, prob: f.hours[0].prob,
        code: f.hours[0].code, humidity: f.hours[0].humidity, day: f.hours[0].day
      }
    };

    /* a long-range day with no probability keeps the gap rather than pretending */
    const gappy = JSON.parse(stubJson);
    gappy.daily.precipitation_probability_max[15] = null;
    out.nullKept = W.parse(gappy, {}).days[15].prob;

    try { W.parse({ hourly: { time: ['nonsense'] } }, {}); out.rubbish = 'accepted'; }
    catch (e) { out.rubbish = 'refused'; }
    try { W.parse({ nothing: true }, {}); out.empty = 'accepted'; }
    catch (e) { out.empty = 'refused'; }
    try { W.parse({ hourly: { time: [start], temperature_2m: [10] } }, {}); out.noDays = 'accepted'; }
    catch (e) { out.noDays = 'refused'; }
    return out;
  }, { start, stubJson: JSON.stringify(stub) });

  eq('fifteen days ahead plus three behind', parsed.days, 18);
  ok('and the hours with them', parsed.hours >= 72, String(parsed.hours));
  eq('the first hour is where it should be', parsed.firstHour, 0);
  eq('the current block is read', parsed.current, 21);
  ok('both documented time formats land on the same instants', parsed.stringsMatch);
  eq('every field is read off the right hour', parsed.fields,
    { temp: 21, feels: 21, prob: 0, code: 0, humidity: 55, day: 1 });
  eq('a long-range day with no rain figure keeps the gap', parsed.nullKept, null);
  eq('rubbish stamps are refused', parsed.rubbish, 'refused');
  eq('an empty answer is refused', parsed.empty, 'refused');
  eq('an answer with no days is refused', parsed.noDays, 'refused');

  /* Every thunderstorm code has to land in the thunder family. 97 did not:
     it fell through to the "unsettled" default, so a heavy thunderstorm came
     out looking like ordinary cloud — no icon, no warning, no thunder line.
     Models that derive storms from instability rather than forecasting hail
     report 95 and 97 and never 96 or 99, so this was not a rare code. */
  const codes = await page.evaluate(() => {
    const W = window.Weather;
    const thunderCodes = [95, 96, 97, 99];
    return {
      families: thunderCodes.map(c => W.family(c)),
      icons: thunderCodes.map(c => W.icon({ code: c, gust: 10, feels: 15, day: 1 })),
      unsettled: thunderCodes.filter(c => W.skyName(c) === 'Unsettled'),
      /* Hail is two codes and nothing else. */
      hail: thunderCodes.filter(c => W.hasHail(c)),
      hailFromRain: [61, 63, 65, 82].some(c => W.hasHail(c)),
      /* The default still has to exist for a code nobody has seen. */
      unknown: W.family(4242)
    };
  });
  eq('every thunderstorm code is in the thunder family', codes.families,
    ['thunder', 'thunder', 'thunder', 'thunder']);
  eq('and every one of them gets the storm icon', codes.icons,
    ['⛈️', '⛈️', '⛈️', '⛈️']);
  eq('none of them falls through to "unsettled"', codes.unsettled, []);
  eq('hail is claimed for exactly two codes', codes.hail, [96, 99]);
  ok('and never for rain, however heavy', !codes.hailFromRain);
  eq('a code nobody has seen still lands somewhere safe', codes.unknown, 'cloud');

  /* ----------------------------------------------------------- suite: icons */

  console.log('\nwhat the hour looks like');
  const icons = await page.evaluate(() => {
    const W = window.Weather;
    const h = over => Object.assign({ t: 0, temp: 15, feels: 15, prob: 5, mm: 0, code: 0, wind: 8, gust: 12, day: 1, humidity: 60 }, over);
    return {
      shades: W.icon(h({ code: 0, feels: 24 })),
      sun: W.icon(h({ code: 1, feels: 14 })),
      scarfClear: W.icon(h({ code: 0, feels: 3 })),
      brolly: W.icon(h({ code: 63, mm: 2 })),
      rain: W.icon(h({ code: 61, mm: 0.4 })),
      drizzle: W.icon(h({ code: 53, mm: 0.1 })),
      likely: W.icon(h({ code: 3, prob: 70 })),
      thunder: W.icon(h({ code: 95 })),
      snow: W.icon(h({ code: 73 })),
      ice: W.icon(h({ code: 66 })),
      fog: W.icon(h({ code: 45 })),
      gale: W.icon(h({ code: 3, gust: 70 })),
      freezing: W.icon(h({ code: 3, feels: -3 })),
      boiling: W.icon(h({ code: 1, feels: 33 })),
      night: W.icon(h({ code: 0, day: 0 })),
      grey: W.icon(h({ code: 3 })),
      partly: W.icon(h({ code: 2 })),
      coat: W.icon(h({ code: 3, feels: 9, gust: 40 })),
      dayHot: W.dayIcon({ code: 0, max: 31, min: 18, gust: 20 }),
      dayWet: W.dayIcon({ code: 61, max: 12, min: 7, gust: 20 }),
      dayClear: W.dayIcon({ code: 0, max: 22, min: 12, gust: 15 })
    };
  });

  eq('sunglasses for weather you would squint in', icons.shades, '😎');
  eq('a sun for bright but ordinary', icons.sun, '☀️');
  eq('a scarf for bright and freezing', icons.scarfClear, '🧣');
  eq('an umbrella for proper rain', icons.brolly, '☔');
  eq('rain for light rain', icons.rain, '🌧️');
  eq('drizzle gets its own', icons.drizzle, '🌦️');
  eq('an umbrella when rain is likely but not here yet', icons.likely, '☔');
  eq('thunder beats everything', icons.thunder, '⛈️');
  eq('snow', icons.snow, '❄️');
  eq('ice', icons.ice, '🧊');
  eq('fog', icons.fog, '🌫️');
  eq('wind when the wind is the story', icons.gale, '💨');
  eq('a cold face below zero', icons.freezing, '🥶');
  eq('a hot face above thirty', icons.boiling, '🥵');
  eq('a moon at night', icons.night, '🌙');
  eq('cloud for grey', icons.grey, '☁️');
  eq('sun and cloud for partly cloudy', icons.partly, '⛅');
  eq('a coat for cold and blowy', icons.coat, '🧥');
  eq('a hot day', icons.dayHot, '🥵');
  eq('a wet day', icons.dayWet, '🌧️');
  eq('a clear warm day', icons.dayClear, '😎');

  /* ----------------------------------------------------------- suite: mouth */

  console.log('\nthe mouth');
  const voice = await page.evaluate(({ start }) => {
    const W = window.Weather, V = window.Voice;
    const midnight = Math.floor(start / 86400) * 86400;

    /* A forecast pinned to a chosen local hour, so morning means morning. */
    function at(hour, over, dayOver) {
      const hours = [];
      for (let i = 0; i < 30; i++) {
        hours.push(Object.assign({
          t: midnight + (hour + i) * 3600, temp: 15, feels: 15, humidity: 60,
          prob: 0, mm: 0, code: 3, wind: 10, gust: 15, visibility: 20000, day: 1
        }, over));
      }
      const days = [];
      for (let i = 0; i < 15; i++) {
        days.push(Object.assign({
          t: midnight + i * 86400, code: 3, max: 15, min: 8, feelsMax: 14,
          sunrise: midnight + i * 86400 + 6 * 3600, sunset: midnight + i * 86400 + 20 * 3600,
          prob: 20, mm: 0, wind: 15, gust: 25, uv: 3
        }, dayOver || {}));
      }
      const f = { offset: 0, fetchedAt: start, place: {}, hours: hours, days: days, current: null };
      f.current = {
        t: midnight + hour * 3600, temp: hours[0].temp, feels: hours[0].feels,
        humidity: hours[0].humidity, mm: hours[0].mm, code: hours[0].code,
        wind: hours[0].wind, gust: hours[0].gust, day: hours[0].day
      };
      return f;
    }
    const S = { units: 'metric', ampm: false, sweary: true };
    const clean = { units: 'metric', ampm: false, sweary: false };
    const head = (hour, over, settings) => V.headline(at(hour, over), settings || S, midnight + hour * 3600);

    const out = {};
    out.morningSun = head(8, { code: 0, temp: 20, feels: 20 });
    out.rain = head(9, { code: 63, mm: 2, prob: 90, temp: 11, feels: 9 });
    out.grey = head(14, { code: 3, temp: 12, feels: 11 });
    out.thunder = head(15, { code: 95, mm: 4, prob: 95 });
    out.snow = head(10, { code: 73, temp: -1, feels: -4 });
    out.gale = head(13, { code: 3, gust: 75 });
    out.scorching = head(14, { code: 0, temp: 34, feels: 34 });
    out.freezing = head(7, { code: 3, temp: -4, feels: -6 });
    out.night = head(23, { code: 0, day: 0, temp: 8, feels: 7 });
    out.fog = head(9, { code: 45 });

    /* stability and rotation */
    out.stable = head(8, { code: 0, temp: 20, feels: 20 }).text === out.morningSun.text;
    const seen = {};
    for (let d = 0; d < 40; d++) {
      const f = at(8, { code: 0, temp: 20, feels: 20 });
      const shifted = { offset: 0, fetchedAt: start, place: {}, current: f.current,
        hours: f.hours.map(h => Object.assign({}, h, { t: h.t + d * 86400 })),
        days: f.days };
      seen[V.headline(shifted, S, midnight + d * 86400 + 8 * 3600).text] = true;
    }
    out.variety = Object.keys(seen).length;

    /* the clean twin says the same thing without the mouth */
    out.cleanMorning = head(8, { code: 0, temp: 20, feels: 20 }, clean).text;

    /* every line in the app, walked */
    const banks = V.banks;
    const flat = [];
    [banks.LINES, banks.DAY_LINES, banks.MOMENTS, banks.TOMORROW].forEach(group => {
      Object.keys(group).forEach(key => group[key].forEach(pair => flat.push([key, pair])));
    });
    banks.ERRORS.forEach(p => flat.push(['error', p]));
    banks.NO_PLACE.forEach(p => flat.push(['noplace', p]));

    /* Word boundaries matter: SCRAPER is not swearing. */
    const swears = /\b(mother)?(fuck|shit|shat|shag|bastard|bollock|arse|piss|wank|twat|bugger|crap|bloody|damn|sod|tit|knob|dick|bellend|prick|tosser|pigshit)\w*/i;
    out.lineCount = flat.length;
    out.malformed = flat.filter(([, p]) => !Array.isArray(p) || p.length !== 2 || !p[0] || !p[1]).length;
    out.dirtyClean = flat.filter(([, p]) => swears.test(p[1])).map(([k, p]) => k + ': ' + p[1]);
    out.swearyShare = flat.filter(([, p]) => swears.test(p[0])).length / flat.length;
    /* a clean twin that is just the sweary one with the word deleted is not a
       clean twin — check the ones that differ actually read as sentences */
    out.emptyish = flat.filter(([, p]) => p[1].length < 8).length;
    /* A day line shares a narrow column with the numbers: two short lines. */
    out.longestDayLine = Math.max.apply(null, Object.keys(banks.DAY_LINES)
      .map(k => banks.DAY_LINES[k].map(p => Math.max(p[0].length, p[1].length)))
      .reduce((a, b) => a.concat(b), []));
    return out;
  }, { start });

  /* These used to match on particular words, which only worked while each bank
     held three lines. The banks are much larger now, so the assertions test
     what actually matters — that the app picked the right situation and the
     right time of day — and the "never contradicts" checks below carry the
     rest. Matching exact wording would only test that nobody wrote new jokes. */
  eq('a sunny morning knows it is morning', voice.morningSun.slot, 'morning');
  eq('and it knows why it said it', voice.morningSun.kind, 'glorious');
  ok('the line is a real sentence', voice.morningSun.text.length > 12, voice.morningSun.text);

  /* A wet day may be plain rain or a full washout; both are rain kinds and
     both are better answers than the other banks. What it must never be is
     anything dry. */
  ok('rain gets a rain line',
    ['rain', 'lightRain', 'heavyRain', 'longWetDay', 'showers', 'drizzle', 'downpour',
      'unexpectedRain'].indexOf(voice.rain.kind) >= 0,
    voice.rain.kind + ' / ' + voice.rain.text);
  ok('and never claims the sun is out', !/SUN|SUNSHINE|LOVELY|GORGEOUS/.test(voice.rain.text), voice.rain.text);
  ok('grey gets a grey line', voice.grey.kind === 'grey', voice.grey.text);
  ok('grey never claims the sun is out', !/SUN|BLUE SKY/.test(voice.grey.text), voice.grey.text);
  eq('thunder wins over everything else', voice.thunder.kind, 'thunder');
  eq('snow wins too', voice.snow.kind, 'snow');
  eq('a gale is a gale', voice.gale.kind, 'gale');
  eq('34 degrees is scorching', voice.scorching.kind, 'scorching');
  eq('minus six is freezing', voice.freezing.kind, 'freezing');
  eq('a clear night knows it is night', voice.night.kind, 'night.clear');
  eq('fog', voice.fog.kind, 'fog');
  ok('the same hour says the same thing twice', voice.stable);
  ok('but the same weather does not say it forever', voice.variety >= 2, voice.variety + ' distinct lines over 40 days');
  ok('the clean twin is a real line', voice.cleanMorning.length > 10 && !/FUCK/.test(voice.cleanMorning), voice.cleanMorning);
  ok('every line is a proper pair', voice.malformed === 0, String(voice.malformed) + ' malformed');
  ok('no clean line swears', voice.dirtyClean.length === 0, voice.dirtyClean.join(' | '));
  ok('no line is a stub', voice.emptyish === 0, String(voice.emptyish));
  ok('day lines fit the narrow column they live in',
    voice.longestDayLine <= 30, 'longest is ' + voice.longestDayLine + ' characters');
  /* This used to cap the swearing at half. Jonathan asked for the opposite:
     with swearing on, a line that could have come off any other weather app
     has no business being here. */
  ok('swearing is the meal now, not the seasoning',
    voice.swearyShare > 0.75,
    Math.round(voice.swearyShare * 100) + '% of lines swear');

  /* ------------------------------------------------- suite: the library itself */

  /* The library is the product now, so its shape is worth asserting directly:
     enough lines that the app does not repeat itself, enough per situation to
     rotate, and no two situations quietly sharing the same joke. */

  console.log('\nthe size and shape of the library');
  const library = await page.evaluate(() => {
    const banks = window.Voice.banks;
    const groups = { LINES: banks.LINES, MOMENTS: banks.MOMENTS, TOMORROW: banks.TOMORROW,
      DAY_LINES: banks.DAY_LINES };
    const out = { total: 0, situations: 0, thin: [], dupes: [], byGroup: {} };
    const seenSweary = {};

    Object.keys(groups).forEach(g => {
      const group = groups[g];
      let n = 0;
      Object.keys(group).forEach(key => {
        n += group[key].length;
        group[key].forEach(pair => {
          const first = pair[0];
          /* The same sentence in two different situations means one of them is
             being said about weather it was not written for. */
          const where = g + '.' + key;
          if (seenSweary[first] && seenSweary[first] !== where) {
            out.dupes.push(first + '  (' + seenSweary[first] + ' + ' + where + ')');
          }
          seenSweary[first] = where;
        });
      });
      out.byGroup[g] = n;
      out.total += n;
      out.situations += Object.keys(group).length;
    });

    /* The situations a normal week actually lands on, which are the ones that
       have to carry real variety rather than a token two lines. */
    ['glorious', 'rain', 'grey', 'cloud', 'cold', 'hot', 'showers', 'mild', 'changeable',
      'thunder', 'snow', 'freezing', 'gale', 'windy', 'fog', 'drizzle', 'downpour',
      'scorching', 'warm', 'pleasant', 'chilly', 'crisp', 'heavyRain', 'night'
    ].forEach(k => {
      const bank = banks.LINES[k];
      if (!bank) out.thin.push(k + ': MISSING');
      else if (bank.length < 12) out.thin.push(k + ': only ' + bank.length);
    });

    return out;
  });

  ok('the library is substantial', library.total >= 500, library.total + ' pairs');
  ok('across a lot of situations', library.situations >= 90, library.situations + ' situations');
  ok('every everyday situation has real variety', library.thin.length === 0, library.thin.join(' | '));
  ok('and no line is reused across two situations', library.dupes.length === 0,
    library.dupes.slice(0, 4).join(' | '));
  console.log('    ' + JSON.stringify(library.byGroup) + ', ' + library.total + ' pairs total');

  /* ---------------------------------------- suite: the line never contradicts */

  /* The rule the whole voice hangs on. Every case below is weather plus a word
     that would be a lie about it. */

  console.log('\nthe line never contradicts the weather');
  const honest = await page.evaluate(({ start }) => {
    const V = window.Voice;
    const S = { units: 'metric', ampm: false, sweary: true };
    const midnight = Math.floor(start / 86400) * 86400;

    function say(hour, over, dayOver) {
      const hours = [];
      for (let i = 0; i < 30; i++) {
        hours.push(Object.assign({
          t: midnight + (hour + i) * 3600, temp: 15, feels: 15, humidity: 60,
          prob: 0, mm: 0, code: 3, wind: 10, gust: 15, visibility: 20000, day: 1
        }, over));
      }
      const days = [];
      for (let i = 0; i < 15; i++) {
        days.push(Object.assign({
          t: midnight + i * 86400, code: 3, max: 15, min: 8, feelsMax: 14,
          sunrise: midnight + i * 86400 + 6 * 3600, sunset: midnight + i * 86400 + 20 * 3600,
          prob: 20, mm: 0, wind: 15, gust: 25, uv: 3
        }, dayOver || {}));
      }
      const f = { offset: 0, fetchedAt: start, place: {}, hours: hours, days: days };
      f.current = Object.assign({}, hours[0]);
      /* Every hour of the day, every day of a month — if a contradiction can
         be reached by the selector at all, this finds it. */
      const said = [];
      for (let d = 0; d < 30; d++) {
        for (let h = 0; h < 24; h++) {
          const at = midnight + d * 86400 + h * 3600;
          const shifted = Object.assign({}, f, {
            hours: hours.map(x => Object.assign({}, x, { t: x.t + d * 86400 }))
          });
          said.push(V.headline(shifted, S, at).text);
        }
      }
      return said;
    }

    /* Claims that the sun is out, rather than any mention of the word. "THE
       SUN HAS CLOCKED OFF" mentions the sun in order to say it is missing,
       which is exactly the honesty this test exists to protect. */
    const SUNNY = /SUNSHINE|SUNNY|BLUE SKY|GLORIOUS|GORGEOUS|LOVELY DAY|SUN IS (OUT|SHOWING)|SUN HAS (COME|GOT)/;
    const HOT = /BOILING|ROASTING|BAKING|SCORCH|HEATWAVE|TOO HOT/;
    const COLD = /FREEZING|BALTIC|SUB-ZERO|BITTER/;
    const DRY = /\bDRY\b|NO RAIN/;

    return {
      rain: say(13, { code: 63, mm: 3, prob: 95 }, { code: 63, prob: 95 })
        .filter(t => SUNNY.test(t) || DRY.test(t)),
      freezing: say(9, { code: 3, temp: 3, feels: -4 }, { max: 1, min: -6 })
        .filter(t => HOT.test(t)),
      scorching: say(14, { code: 0, temp: 34, feels: 35 }, { code: 0, max: 35, min: 22 })
        .filter(t => COLD.test(t)),
      snow: say(9, { code: 73, mm: 4, prob: 95 }, { code: 73, prob: 95 })
        .filter(t => SUNNY.test(t) || HOT.test(t)),
      grey: say(11, { code: 3 }, { code: 3 }).filter(t => SUNNY.test(t)),
      night: say(23, { code: 0, day: 0 }, { code: 0 }).filter(t => SUNNY.test(t))
    };
  }, { start });

  eq('no sunny or dry line during heavy rain', honest.rain, []);
  eq('no hot line when it is minus four', honest.freezing, []);
  eq('no cold line when it is thirty-five', honest.scorching, []);
  eq('no sunny or hot line during snow', honest.snow, []);
  eq('no sunny line under an overcast sky', honest.grey, []);
  eq('and the sun is never out at eleven at night', honest.night, []);

  /* --------------------------------------------------------- suite: moments */

  console.log('\nthe little moments');
  const moments = await page.evaluate(({ start }) => {
    const W = window.Weather, V = window.Voice;
    const midnight = Math.floor(start / 86400) * 86400;
    const S = { units: 'metric', ampm: false, sweary: true };

    function build(hourSpec, daySpec, hour) {
      hour = hour === undefined ? 10 : hour;
      const hours = [];
      for (let i = 0; i < 40; i++) {
        hours.push(Object.assign({
          t: midnight + (hour + i) * 3600, temp: 14, feels: 13, humidity: 65,
          prob: 0, mm: 0, code: 3, wind: 10, gust: 15, visibility: 20000, day: 1
        }, hourSpec(i)));
      }
      const days = [];
      for (let i = 0; i < 15; i++) {
        days.push(Object.assign({
          t: midnight + i * 86400, code: 3, max: 15, min: 8, feelsMax: 14,
          sunrise: midnight + i * 86400 + 6 * 3600, sunset: midnight + i * 86400 + 20 * 3600,
          prob: 20, mm: 0, wind: 15, gust: 25, uv: 3
        }, daySpec(i)));
      }
      const f = { offset: 0, fetchedAt: start, place: {}, hours: hours, days: days };
      f.current = Object.assign({}, hours[0]);
      return V.moments(f, S, midnight + hour * 3600).map(m => m.key + '|' + m.text);
    }

    return {
      /* raining now, dry from the fourth hour */
      rainEnding: build(i => (i < 3 ? { code: 63, mm: 2, prob: 90 } : {}), () => ({})),
      /* dry now, wet later */
      rainComing: build(i => (i >= 4 ? { code: 63, mm: 2, prob: 90 } : {}), () => ({})),
      /* tomorrow six degrees warmer */
      better: build(() => ({}), i => (i === 0 ? { max: 12, prob: 80 } : { max: 20, prob: 5 })),
      /* tomorrow much colder and wetter */
      worse: build(() => ({}), i => (i === 0 ? { max: 22, prob: 5 } : { max: 12, prob: 90, code: 63 })),
      /* a proper hot spell */
      heat: build(() => ({}), i => ({ max: i >= 1 && i <= 4 ? 31 : 20, min: 15 })),
      /* and a proper cold one */
      cold: build(() => ({}), i => ({ max: 2, min: i >= 1 && i <= 4 ? -5 : 1 }))
    };
  }, { start });

  ok('it spots the rain stopping, with a time', /rainEnding\|.*\d\d:\d\d/.test(moments.rainEnding.join(' ')), moments.rainEnding.join(' '));
  ok('and the rain arriving', /rainComing\|.*\d\d:\d\d/.test(moments.rainComing.join(' ')), moments.rainComing.join(' '));
  ok('a much better tomorrow', /betterTomorrow/.test(moments.better.join(' ')), moments.better.join(' '));
  ok('a much worse one', /worseTomorrow/.test(moments.worse.join(' ')), moments.worse.join(' '));
  ok('a hot spell coming', /heatwave/.test(moments.heat.join(' ')), moments.heat.join(' '));
  ok('a cold snap coming', /coldSnap/.test(moments.cold.join(' ')), moments.cold.join(' '));
  ok('never more than two at once', moments.rainEnding.length <= 2 && moments.better.length <= 2);

  /* ------------------------------------------------------- suite: tomorrow */

  /* Tomorrow's line has to follow from the difference between the two days and
     nothing else. Each case below is a specific pair of forecasts with an
     obvious right answer, so a line that drifts away from the data fails. */

  console.log('\ntomorrow');
  const tom = await page.evaluate(({ start }) => {
    const V = window.Voice;
    const S = { units: 'metric', ampm: false, sweary: true };
    const CLEAN = { units: 'metric', ampm: false, sweary: false };
    const midnight = Math.floor(start / 86400) * 86400;

    /* Two days, today and tomorrow, and nothing else to distract it. */
    function pair(today, day, settings) {
      const base = i => ({
        t: midnight + i * 86400, code: 3, max: 15, min: 8, feelsMax: 14,
        sunrise: midnight + i * 86400 + 6 * 3600, sunset: midnight + i * 86400 + 20 * 3600,
        prob: 20, mm: 0, wind: 15, gust: 25, uv: 3
      });
      const days = [Object.assign(base(0), today), Object.assign(base(1), day)];
      const hours = [{ t: midnight + 9 * 3600, temp: 15, feels: 14, code: 3, prob: 20, mm: 0,
        wind: 15, gust: 25, humidity: 70, vis: 20000, day: 1 }];
      const f = { offset: 0, fetchedAt: start, place: {}, hours: hours, days: days };
      f.current = Object.assign({}, hours[0]);
      return V.tomorrow(f, settings || S, midnight + 9 * 3600);
    }

    return {
      rough: pair({ code: 3 }, { code: 95 }),
      wetter: pair({ code: 0, prob: 5 }, { code: 63, prob: 90 }),
      dryer: pair({ code: 63, prob: 90 }, { code: 0, prob: 5 }),
      muchWarmer: pair({ max: 12 }, { max: 21 }),
      warmer: pair({ max: 15 }, { max: 19 }),
      muchColder: pair({ max: 22 }, { max: 13 }),
      coolerFine: pair({ max: 22, code: 0 }, { max: 17, code: 0, prob: 5 }),
      coolerGrim: pair({ max: 22, code: 3 }, { max: 17, code: 45, prob: 20 }),
      cloudier: pair({ code: 0 }, { code: 3 }),
      brighter: pair({ code: 3 }, { code: 0 }),
      windier: pair({ gust: 20 }, { gust: 60 }),
      same: pair({}, {}),
      /* Beyond a week the model stops offering a probability. An unknown must
         never be read as "no rain tomorrow". */
      unknownProb: pair({ code: 3, prob: 80 }, { code: 3, prob: null }),
      cleanTwin: pair({ max: 22, code: 3 }, { max: 17, code: 45, prob: 20 }, CLEAN),
      noTomorrow: (function () {
        const f = { offset: 0, fetchedAt: start, place: {}, hours: [], days: [
          { t: midnight, code: 3, max: 15, min: 8, prob: 20, gust: 25,
            sunrise: midnight, sunset: midnight + 72000 }
        ] };
        f.hours = [{ t: midnight + 9 * 3600, temp: 15, feels: 14, code: 3, prob: 20, mm: 0,
          wind: 15, gust: 25, humidity: 70, vis: 20000, day: 1 }];
        f.current = Object.assign({}, f.hours[0]);
        return V.tomorrow(f, S, midnight + 9 * 3600);
      })()
    };
  }, { start });

  eq('thunder tomorrow beats everything else', tom.rough.kind, 'rough');
  eq('a dry day turning wet is the news', tom.wetter.kind, 'wetter');
  eq('and a wet one drying up', tom.dryer.kind, 'dryer');
  eq('nine degrees up is a big jump', tom.muchWarmer.kind, 'muchWarmer');
  eq('four degrees up is just warmer', tom.warmer.kind, 'warmer');
  eq('nine degrees down is a big drop', tom.muchColder.kind, 'muchColder');
  eq('cooler but clear is not called bad', tom.coolerFine.kind, 'coolerButFine');
  eq('cooler and murky is', tom.coolerGrim.kind, 'cooler');
  eq('same warmth, more cloud', tom.cloudier.kind, 'cloudier');
  eq('same warmth, less cloud', tom.brighter.kind, 'brighter');
  eq('a big gust jump gets noticed', tom.windier.kind, 'windier');
  eq('and two days the same say so', tom.same.kind, 'same');
  eq('an unknown rain chance is never read as drying up', tom.unknownProb.kind, 'same');
  eq('the last day of the forecast has no tomorrow', tom.noTomorrow, null);

  ok('every kind produces a real line',
    Object.keys(tom).filter(k => tom[k] && (!tom[k].line || tom[k].line.length < 10)).length === 0,
    JSON.stringify(Object.keys(tom).map(k => tom[k] && tom[k].line)));
  ok('and the weak filler line is gone for good',
    !Object.keys(tom).some(k => tom[k] && /SEE ABOVE/.test(tom[k].line)));
  ok('the clean twin stays clean',
    !/\b(fuck|shit|bastard|arse|bloody)\w*/i.test(tom.cleanTwin.line), tom.cleanTwin.line);
  /* The old assertion here pinned one exact word on whichever line the day's
     hash happened to pick, so it passed in September and failed in October
     without a thing having changed. What actually matters is that the bank
     has a mouth at all, and that the clean rendering of the same situation
     never does — most pairs are deliberately identical, since only about one
     line in fourteen swears. */
  const mouth = await page.evaluate(() => {
    const rude = /\b(FUCK|SHIT|BASTARD|ARSE|BLOODY|BOLLOCK|PISS)\w*/;
    const bank = window.Voice.banks.TOMORROW.cooler;
    return {
      swearyHasOne: bank.some(p => rude.test(p[0])),
      cleanHasNone: bank.every(p => !rude.test(p[1]))
    };
  });
  ok('while the sweary side of the bank has its mouth', mouth.swearyHasOne);
  ok('and the clean side never does', mouth.cleanHasNone);

  /* ---------------------------------------------------- suite: units, clocks */

  console.log('\nunits and clocks');
  const units = await page.evaluate(({ start }) => {
    const W = window.Weather;
    const offset = 9 * 3600;
    const nineAm = Math.floor((start + offset) / 86400) * 86400 - offset + 9 * 3600;
    return {
      c: W.temp(21.4, 'metric'), f: W.temp(21.4, 'imperial'),
      kmh: W.speed(32, 'metric'), mph: W.speed(32, 'imperial'),
      km: W.distance(24000, 'metric'), mi: W.distance(24000, 'imperial'),
      missing: W.temp(null, 'metric'),
      clock: W.clock(nineAm, offset, false), ampm: W.clock(nineAm, offset, true),
      utc: W.clock(nineAm, 0, false)
    };
  }, { start });

  eq('celsius', units.c, '21°');
  eq('fahrenheit', units.f, '71°');
  eq('km/h', units.kmh, '32 km/h');
  eq('mph', units.mph, '20 mph');
  eq('kilometres', units.km, '24 km');
  eq('miles', units.mi, '15 mi');
  eq('a missing number is a dash, not a zero', units.missing, '—');
  eq('the clock reads where the weather is', units.clock, '09:00');
  eq('am/pm too', units.ampm, '9am');
  eq('and the same instant is another hour in UTC', units.utc, '00:00');

  /* ---------------------------------------------------------- suite: screen */

  console.log('\nthe screen');

  /* Pin the stub's timezone so that "now, where the weather is" is always
     early morning, whatever time of day the suite happens to be run at.

     Everything this suite asserts about the rest of today — the best bit, the
     worst bit, the timeline, the brief — needs some of today left to be about.
     Run at nine in the evening the stub had three hours in it, all identical,
     and the app quite correctly declined to name a best and a worst among
     three of the same hour. That is the app being right and the test being
     written at eleven in the morning. */
  const localNow = 8 * 3600;
  const offset = localNow - (Math.floor(Date.now() / 1000) % 86400);

  stub = makeForecast(start, {
    offset,
    hourAt: i => (i < 3 ? { t: 19, f: 19, c: 0, p: 0, hum: 52 } : (i < 8 ? { t: 16, f: 15, c: 61, p: 80, mm: 1.2 } : { t: 13, f: 12, c: 3, p: 20, n: i % 24 > 20 ? 1 : 0 })),
    dayAt: i => ({ max: 21 - i, min: 11 - i / 2, c: i % 3 === 0 ? 0 : (i % 3 === 1 ? 61 : 3), p: i > 7 ? null : 10 + i * 5 }),
    current: { t: 19, f: 19, c: 0, hum: 52, w: 12, g: 20 }
  });

  await page.evaluate(() => localStorage.clear());
  await page.goto(base + 'index.html');
  await page.evaluate(() => localStorage.setItem('weatherApp.v1', JSON.stringify({
    place: { name: 'Ilkley', where: 'England', lat: 53.9, lon: -1.8 }, sweary: true
  })));
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])', { timeout: 5000 });

  const screen = await page.evaluate(() => ({
    title: document.title,
    place: document.getElementById('placeName').textContent,
    shout: document.getElementById('shout').textContent,
    temp: document.getElementById('nowTemp').textContent,
    unit: document.getElementById('nowUnit').textContent,
    icon: document.getElementById('nowIcon').textContent,
    feels: document.getElementById('nowFeels').textContent,
    cond: document.getElementById('nowCond').textContent,
    rain: document.getElementById('nowRain').textContent,
    calmLines: [...document.querySelectorAll('.moment-text, #stormLine')].map(e => e.textContent),
    brief: document.getElementById('briefText').textContent,
    mood: document.getElementById('moodText').textContent,
    timeline: Array.from(document.querySelectorAll('#timeline .move')).map(m => m.textContent),
    bits: Array.from(document.querySelectorAll('.bit')).map(b =>
      b.querySelector('.bit-label').textContent + '@' + b.querySelector('.bit-when b').textContent),
    tomorrow: {
      high: document.getElementById('tomHigh').textContent,
      low: document.getElementById('tomLow').textContent,
      line: document.getElementById('tomLine').textContent,
      rain: document.getElementById('tomRain').textContent
    },
    facts: Array.from(document.querySelectorAll('#facts .fact')).map(f =>
      f.querySelector('.fact-label').textContent + '=' + f.querySelector('.fact-value').textContent),
    hours: document.querySelectorAll('#hours .hr').length,
    firstHourLabel: document.querySelector('#hours .hr .hr-time').textContent,
    days: document.querySelectorAll('#dayList .day').length,
    tiers: Array.from(document.querySelectorAll('#dayList .tier')).map(t => t.textContent),
    firstDay: document.querySelector('#dayList .day .day-when b').textContent,
    secondDay: document.querySelectorAll('#dayList .day .day-when b')[1].textContent,
    dayLines: Array.from(document.querySelectorAll('.day-line')).filter(l => l.textContent.length > 3).length,
    farRain: Array.from(document.querySelectorAll('.day-rain')).slice(-3).map(r => r.textContent),
    moments: document.querySelectorAll('.moment').length,
    troubleHidden: document.getElementById('trouble').hidden
  }));

  eq('the app is named', screen.title, 'Blooming Weather');
  eq('the place is on screen', screen.place, 'Ilkley');
  ok('the headline shouts', screen.shout.length > 10 && screen.shout === screen.shout.toUpperCase(), screen.shout);
  eq('the temperature is the hero', screen.temp, '19');
  eq('with its unit', screen.unit, '°C');
  ok('the current icon is a picture', screen.icon.length > 0, screen.icon);
  ok('feels-like sits under the temperature', /Feels like/.test(screen.feels), screen.feels);
  ok('and the condition is named in words', /Clear/.test(screen.cond), screen.cond);
  ok('the facts are all there', screen.facts.length >= 9, screen.facts.join(', '));
  ok('feels like', screen.facts.some(f => /^Feels like=/.test(f)), screen.facts.join(', '));
  ok('humidity', screen.facts.some(f => /^Humidity=52%/.test(f)), screen.facts.join(', '));
  ok('wind', screen.facts.some(f => /^Wind=12 km\/h/.test(f)), screen.facts.join(', '));
  ok('rain chance for this hour', screen.facts.some(f => /^Rain this hour=/.test(f)), screen.facts.join(', '));
  ok('the rain ahead is at the top, and says what hours it covers', /^Rain \d+% · next 12 hrs$/.test(screen.rain), screen.rain);
  ok('only the headline shouts', screen.calmLines.every(t => t !== t.toUpperCase()), screen.calmLines.join(' | '));
  ok('sunrise and sunset', screen.facts.some(f => /^Sunrise=/.test(f)) && screen.facts.some(f => /^Sunset=/.test(f)), screen.facts.join(', '));
  ok('visibility', screen.facts.some(f => /^Visibility=/.test(f)), screen.facts.join(', '));
  eq('twenty-four hours are drawn', screen.hours, 24);
  eq('the first one is now', screen.firstHourLabel, 'Now');
  eq('fifteen days are drawn', screen.days, 15);
  eq('and labelled by how much it knows', screen.tiers,
    ['High confidence', 'Good confidence', 'Lower confidence']);
  eq('today is called today', screen.firstDay, 'Today');
  eq('and tomorrow tomorrow', screen.secondDay, 'Tomorrow');
  eq('every day has something to say', screen.dayLines, 15);
  eq('the far days show a dash rather than a made-up number', screen.farRain, ['—', '—', '—']);
  ok('a moment or two is surfaced', screen.moments >= 1, String(screen.moments));

  /* how's it looking, sky mood, timeline, best/worst, tomorrow */
  ok('the plain-English brief reads like a person wrote it',
    /\.$/.test(screen.brief) && screen.brief.split(' ').length >= 6, screen.brief);
  ok('and it does not swear at you in the useful bit',
    !/\b(fuck|shit|bastard|arse|bloody)\w*/i.test(screen.brief), screen.brief);
  ok('the sky has a mood', screen.mood.length > 5, screen.mood);
  ok('the timeline names what changes and when',
    screen.timeline.length >= 1 && /\d\d:\d\d|Steady/.test(screen.timeline.join(' ')), screen.timeline.join(' | '));
  eq('today has a best bit and a worst bit', screen.bits.length, 2);
  ok('both are pinned to an hour', screen.bits.every(b => /@\d\d:\d\d/.test(b)), screen.bits.join(', '));
  ok('tomorrow gets its own preview', screen.tomorrow.high !== '—' && screen.tomorrow.line.length > 5,
    JSON.stringify(screen.tomorrow));
  ok('with its rain chance spelled out', /%|not known/.test(screen.tomorrow.rain), screen.tomorrow.rain);
  ok('no trouble card while there is weather', screen.troubleHidden);

  /* the day sheet */
  await page.click('#dayList .day:nth-of-type(2) .day-btn');
  await page.waitForSelector('#daySheet[open]');
  const sheet = await page.evaluate(() => ({
    title: document.getElementById('dayTitle').textContent,
    shout: document.getElementById('dayShout').textContent,
    facts: Array.from(document.querySelectorAll('#dayFacts .fact')).map(f => f.querySelector('.fact-label').textContent),
    hours: document.querySelectorAll('#dayHours .hr').length,
    confidence: document.getElementById('dayConfidence').textContent
  }));
  ok('a day opens with its own detail', /Today|Tomorrow|day/i.test(sheet.title), sheet.title);
  ok('and its own line', sheet.shout.length > 3, sheet.shout);
  ok('with the numbers', sheet.facts.indexOf('High') >= 0 && sheet.facts.indexOf('Low') >= 0, sheet.facts.join(','));
  ok('near days carry their hours', sheet.hours > 0, String(sheet.hours));
  ok('and say how much they are guessing', /confidence/i.test(sheet.confidence), sheet.confidence);
  await page.evaluate(() => document.getElementById('daySheet').close());

  /* ---------------------------------------------------------- suite: alerts */

  console.log('\nwarnings');
  const alerts = await page.evaluate(({ start }) => {
    const W = window.Weather, V = window.Voice;
    const midnight = Math.floor(start / 86400) * 86400;
    function build(hourSpec, daySpec) {
      const hours = [], days = [];
      for (let i = 0; i < 40; i++) {
        hours.push(Object.assign({ t: midnight + (10 + i) * 3600, temp: 14, feels: 13, humidity: 65,
          prob: 0, mm: 0, code: 3, wind: 10, gust: 15, visibility: 20000, day: 1 }, hourSpec(i)));
      }
      for (let i = 0; i < 15; i++) {
        days.push(Object.assign({ t: midnight + i * 86400, code: 3, max: 15, min: 8, feelsMax: 14,
          sunrise: midnight + i * 86400 + 6 * 3600, sunset: midnight + i * 86400 + 20 * 3600,
          prob: 20, mm: 0, wind: 15, gust: 25, uv: 3 }, daySpec(i)));
      }
      const f = { offset: 0, fetchedAt: start, place: {}, hours: hours, days: days };
      f.current = Object.assign({}, hours[0]);
      return W.alerts(f, midnight + 10 * 3600);
    }
    const S = { units: 'metric', ampm: false, sweary: true };
    return {
      calm: build(() => ({}), () => ({})),
      gale: build(i => ({ gust: 95 }), () => ({})),
      heat: build(() => ({}), i => (i === 0 ? { max: 36, min: 22 } : {})),
      freeze: build(() => ({}), i => (i === 0 ? { max: 1, min: -9 } : {})),
      storm: build(i => (i === 3 ? { code: 95, mm: 5, prob: 90 } : {}), () => ({})),
      deluge: build(() => ({}), i => (i === 0 ? { mm: 42, code: 65, prob: 100 } : {})),
      head: V.alertHead({ kind: 'wind' }, S),

      /* Only two warnings are ever shown, so which two has to be decided by
         how dangerous they are and not by the order the checks are written
         in. Thunder used to be checked after wind, heat and cold, which meant
         a day like this one dropped the storm and kept the heat. */
      crowded: build(
        i => (i === 3 ? { code: 95, mm: 5, prob: 90, gust: 95 } : { gust: 95 }),
        i => (i === 0 ? { max: 31, min: 20 } : {})
      ),
      /* Ice outranks even thunder: black ice hurts people who had no way of
         knowing it was there. */
      iceAndStorm: build(
        i => (i === 2 ? { code: 66, mm: 2, prob: 90 } : (i === 4 ? { code: 95, mm: 5, prob: 90 } : {})),
        () => ({})
      )
    };
  }, { start });

  eq('a quiet day gets no warnings', alerts.calm.length, 0);
  ok('a gale is warned about, with the number', /95|9\d/.test(JSON.stringify(alerts.gale)), JSON.stringify(alerts.gale));
  ok('serious heat', /heat/i.test(JSON.stringify(alerts.heat)), JSON.stringify(alerts.heat));
  ok('severe cold', /cold|frost/i.test(JSON.stringify(alerts.freeze)), JSON.stringify(alerts.freeze));
  ok('thunderstorms, with a time', /Storms expected around \d\d:\d\d/.test(JSON.stringify(alerts.storm)), JSON.stringify(alerts.storm));
  ok('very heavy rain', /heavy rain/i.test(JSON.stringify(alerts.deluge)), JSON.stringify(alerts.deluge));
  ok('the warning detail never swears',
    !/\b(fuck|shit|bastard|arse|bloody)\w*/i.test(JSON.stringify([alerts.gale, alerts.heat, alerts.storm])),
    JSON.stringify(alerts.gale));
  ok('but the lead-in has a bit of personality', alerts.head.length > 4, alerts.head);

  eq('never more than two warnings at once', alerts.crowded.length, 2);
  eq('and the storm takes the top slot, not the heat',
    alerts.crowded.map(a => a.kind), ['thunder', 'wind']);
  ok('the heat is what gets dropped, being the least dangerous of the three',
    !/heat/i.test(JSON.stringify(alerts.crowded)), JSON.stringify(alerts.crowded));
  eq('ice outranks even thunder', alerts.iceAndStorm[0].kind, 'ice');

  /* The other two places a thunderstorm used to be described as ordinary
     rain: the timeline, and the plain-English brief. */
  const storms = await page.evaluate(({ start }) => {
    const W = window.Weather, V = window.Voice;
    const S = { units: 'metric', ampm: false, sweary: true };
    const midnight = Math.floor(start / 86400) * 86400;
    const from = midnight + 9 * 3600;

    function build(hourSpec) {
      const hours = [], days = [];
      for (let i = 0; i < 40; i++) {
        hours.push(Object.assign({ t: from + i * 3600, temp: 20, feels: 20, humidity: 65,
          prob: 10, mm: 0, code: 0, wind: 10, gust: 15, visibility: 20000, day: 1 }, hourSpec(i)));
      }
      for (let i = 0; i < 15; i++) {
        days.push({ t: midnight + i * 86400, code: 3, max: 21, min: 12, feelsMax: 20,
          sunrise: midnight + i * 86400 + 6 * 3600, sunset: midnight + i * 86400 + 20 * 3600,
          prob: 20, mm: 0, wind: 15, gust: 25, uv: 3 });
      }
      const f = { offset: 0, fetchedAt: start, place: {}, hours: hours, days: days };
      f.current = Object.assign({}, hours[0]);
      return f;
    }

    /* Dry now, thunder from the fourth hour. */
    const later = build(i => (i >= 4 && i <= 7 ? { code: 95, mm: 6, prob: 95 } : {}));
    /* Already storming when the app opens: no arrival time to give. */
    const nowish = build(i => (i <= 3 ? { code: 95, mm: 6, prob: 95 } : {}));
    /* Ordinary rain must not start calling itself a storm. */
    const justRain = build(i => (i >= 4 && i <= 7 ? { code: 63, mm: 2, prob: 85 } : {}));

    return {
      laterLine: W.transitions(later, from, 12).map(m => m.kind + '|' + m.text),
      laterBrief: V.brief(later, S, from),
      nowBrief: V.brief(nowish, S, from),
      rainLine: W.transitions(justRain, from, 12).map(m => m.kind + '|' + m.text),
      rainBrief: V.brief(justRain, S, from)
    };
  }, { start });

  ok('the timeline says a storm is a storm, not rain',
    /stormStarts\|Storm arrives/.test(storms.laterLine.join(' ')), storms.laterLine.join(' | '));
  ok('and ordinary rain is still just rain',
    /rainStarts\|Rain arrives/.test(storms.rainLine.join(' ')) &&
    !/storm/i.test(storms.rainLine.join(' ')), storms.rainLine.join(' | '));

  ok('the brief mentions the thunderstorms', /thunderstorm/i.test(storms.laterBrief), storms.laterBrief);
  ok('and gives the time they start', /Storms from around \d\d:\d\d/.test(storms.laterBrief), storms.laterBrief);
  ok('a day already storming still says so, with no arrival time to give',
    /thunder/i.test(storms.nowBrief), storms.nowBrief);
  ok('a wet day with no thunder in it never mentions storms',
    !/storm|thunder/i.test(storms.rainBrief), storms.rainBrief);
  ok('and the brief still never swears',
    !/\b(fuck|shit|bastard|arse|bloody)\w*/i.test(storms.laterBrief + storms.nowBrief), storms.laterBrief);

  /* --------------------------------------------------- suite: storm watch */

  /* The storm read, straight from W.storm(). The thing being guarded here is
     not that the feature works but that it never lies: thunder, hail and NOW
     each have exactly one source of truth, and no amount of wind, rain or
     unstable air is allowed to stand in for any of them. */

  console.log('\nstorm watch');

  /* Each case is a whole forecast built here and parsed in the page, so the
     storm read is exercised through the same path the app uses. `cur` is the
     code in the current block, which is the only thing NOW may read. */
  function stormCase(opts) {
    const json = makeForecast(start, opts);
    if (opts.cur !== undefined) json.current.weather_code = opts.cur;
    return JSON.stringify(json);
  }
  const stormCases = {
    clear: stormCase({ hourAt: () => ({ t: 16, c: 1, p: 5, mm: 0, w: 10, g: 15, cape: 20 }) }),
    /* Severe gusts and torrential rain, with no thunder code anywhere. */
    windy: stormCase({ hourAt: () => ({ t: 12, c: 3, p: 20, mm: 0, w: 45, g: 75, cape: 30 }) }),
    rainy: stormCase({ hourAt: () => ({ t: 12, c: 65, p: 95, mm: 9, w: 15, g: 25, cape: 60 }) }),
    /* The honesty case: masses of fuel, nothing falling, no storm code. */
    unstableOnly: stormCase({ hourAt: () => ({ t: 26, c: 0, p: 0, mm: 0, w: 8, g: 12, cape: 3000 }) }),
    unstableWet: stormCase({ hourAt: () => ({ t: 22, c: 80, p: 55, mm: 1, w: 14, g: 22, cape: 1200 }) }),
    /* Thunder from the fourth hour on, but not right now. */
    coming: stormCase({
      hourAt: i => (i >= 4 && i <= 6)
        ? { t: 18, c: 95, p: 90, mm: 6, w: 30, g: 60, cape: 1400 }
        : { t: 18, c: 2, p: 10, mm: 0, w: 12, g: 20, cape: 400 },
      cur: 1
    }),
    nowish: stormCase({ hourAt: () => ({ t: 17, c: 95, p: 95, mm: 7, w: 25, g: 55, cape: 1800 }), cur: 95 }),
    /* Heavy thunderstorm — the code that used to read as ordinary cloud. */
    heavy: stormCase({ hourAt: () => ({ t: 17, c: 97, p: 95, mm: 9, w: 30, g: 70, cape: 2200 }), cur: 97 }),
    hail: stormCase({
      hourAt: i => i <= 3
        ? { t: 9, c: 96, p: 95, mm: 5, w: 30, g: 65, cape: 1500 }
        : { t: 11, c: 3, p: 10, mm: 0, w: 12, g: 20, cape: 200 },
      cur: 96
    }),
    /* A storm code that is not a hail code must never raise hail. */
    noHail: stormCase({ hourAt: () => ({ t: 17, c: 95, p: 95, mm: 8, w: 30, g: 60, cape: 2000 }), cur: 95 }),
    /* A model that does not produce CAPE at all. */
    noCape: stormCase({ hourAt: () => ({ t: 16, c: 1, p: 5, mm: 0, w: 10, g: 15, cape: null }) })
  };

  const storm = await page.evaluate(({ start, cases }) => {
    const W = window.Weather;
    const out = {};
    Object.keys(cases).forEach(k => {
      out[k] = W.storm(W.parse(JSON.parse(cases[k]), {}), start + 60);
    });
    return out;
  }, { start, cases: stormCases });

  eq('a calm forecast is all clear', storm.clear.level, 'clear');
  eq('and claims nothing at all', [storm.clear.thunder, storm.clear.hail, storm.clear.wind, storm.clear.rain],
    [false, false, false, false]);
  eq('with no time window to offer', storm.clear.from, null);
  eq('and no causes to list', storm.clear.causes.length, 0);

  eq('severe gusts raise a storm watch', storm.windy.level, 'warning');
  ok('and say it is the wind', storm.windy.causes.some(c => c.kind === 'wind'), JSON.stringify(storm.windy.causes));
  ok('without inventing thunder', !storm.windy.thunder);
  eq('torrential rain raises one too', storm.rainy.level, 'warning');
  ok('and names the rain', storm.rainy.causes.some(c => c.kind === 'rain'));
  ok('still with no thunder claimed', !storm.rainy.thunder && !storm.rainy.hail);

  /* The rule that matters most about CAPE. */
  eq('a sky full of fuel and nothing else stays all clear', storm.unstableOnly.level, 'clear');
  ok('it does not claim a storm', !storm.unstableOnly.thunder);
  ok('and does not use the word', !JSON.stringify(storm.unstableOnly.causes).match(/storm|thunder/i),
    JSON.stringify(storm.unstableOnly.causes));
  eq('unstable air with showers under it is worth an eye', storm.unstableWet.level, 'watch');
  ok('and says so without promising thunder',
    !storm.unstableWet.thunder &&
    !JSON.stringify(storm.unstableWet.causes).match(/thunder/i),
    JSON.stringify(storm.unstableWet.causes));

  eq('thunder later is a storm watch, not a storm now', storm.coming.level, 'warning');
  ok('the thunder flag is set', storm.coming.thunder);
  ok('but not the now flag', !storm.coming.thunderNow);
  ok('and it gives the time it starts',
    storm.coming.causes.some(c => c.kind === 'thunder' && /\{time\}/.test(c.text)),
    JSON.stringify(storm.coming.causes));
  ok('with a window to put round it', storm.coming.from !== null && storm.coming.to > storm.coming.from);

  eq('thunder on the hour you are standing in is STORM NOW', storm.nowish.level, 'now');
  ok('and says it is overhead', storm.nowish.thunderNow);
  eq('a heavy thunderstorm counts the same', storm.heavy.level, 'now');

  ok('hail is claimed when the code says hail', storm.hail.hail);
  ok('and comes with a time', storm.hail.causes.some(c => c.kind === 'hail'));
  ok('a thunderstorm without a hail code never claims hail', !storm.noHail.hail);
  ok('however heavy the rain under it', storm.noHail.rain && !storm.noHail.hail);

  eq('a model with no CAPE still reads as calm', storm.noCape.level, 'clear');
  eq('and reports no instability rather than zero', storm.noCape.cape, null);

  /* The request has to ask for the new fields, and the parse has to survive
     a model that does not answer with them at all — which is the normal case
     in parts of the world, not an edge. */
  const stormFields = await page.evaluate(({ cases }) => {
    const W = window.Weather;
    const url = W.forecastUrl({ lat: 53.9, lon: -1.8 }, 15);
    const stripped = JSON.parse(cases.clear);
    delete stripped.hourly.cape;
    delete stripped.hourly.freezing_level_height;
    const f = W.parse(stripped, {});
    return {
      asksForCape: /[?&]hourly=[^&]*\bcape\b/.test(url),
      asksForFreeze: /freezing_level_height/.test(url),
      parsesWithout: f.hours.length > 0,
      capeIsNull: f.hours[0].cape,
      stormStillWorks: W.storm(f, f.hours[0].t + 60).level
    };
  }, { cases: stormCases });
  ok('the forecast request asks for the instability figure', stormFields.asksForCape);
  ok('and the freezing level with it', stormFields.asksForFreeze);
  ok('a model that sends neither still parses', stormFields.parsesWithout);
  eq('with the missing figure left missing', stormFields.capeIsNull, null);
  eq('and the storm read still returns an answer', stormFields.stormStillWorks, 'clear');

  /* The invariant the live run broke: if the card raises a level at all, it
     must say why. London scored a watch on 2.8 mm of rain and listed no
     cause, because the score ladder had a rung at 2 mm and the cause ladder
     started at 4. Rather than patch that one band and hope, this sweeps the
     whole space either side of every threshold in both ladders. */
  const everyBand = await page.evaluate(({ start, template }) => {
    const W = window.Weather;
    const base = JSON.parse(template);
    const bands = [];
    /* Either side of every rung in stormRead, plus the quiet floor. */
    const mms = [0, 1.9, 2, 2.8, 3.9, 4, 7.9, 8, 20];
    const gusts = [10, 44, 45, 54, 55, 69, 70, 89, 90];
    const capes = [null, 0, 110, 499, 500, 799, 800, 3000];
    const probs = [0, 29, 30, 39, 40, 95];
    const pick = (arr, i) => arr[i % arr.length];
    for (let i = 0; i < 80; i++) {
      const mm = pick(mms, i), gust = pick(gusts, i * 3), cape = pick(capes, i * 5), prob = pick(probs, i * 7);
      const json = JSON.parse(JSON.stringify(base));
      for (let h = 0; h < json.hourly.time.length; h++) {
        json.hourly.precipitation[h] = mm;
        json.hourly.wind_gusts_10m[h] = gust;
        json.hourly.cape[h] = cape;
        json.hourly.precipitation_probability[h] = prob;
        json.hourly.weather_code[h] = 3;
      }
      json.current.weather_code = 3;
      const s = W.storm(W.parse(json, {}), start + 60);
      bands.push({ mm, gust, cape, prob, level: s.level, causes: s.causes.length, capeOut: s.cape });
    }
    return bands;
  }, { start, template: stormCases.clear });

  const silent = everyBand.filter(b => b.level !== 'clear' && b.causes === 0);
  eq('a level is never raised without a reason to show for it',
    silent.map(b => `${b.mm}mm/${b.gust}gust/cape${b.cape} → ${b.level}`), []);
  ok('and the quiet end still says nothing at all',
    everyBand.some(b => b.level === 'clear' && b.causes === 0));
  /* The other thing live data exposed: a real measured zero is not the same
     as the model declining to say. */
  const zeroCape = everyBand.find(b => b.cape === 0);
  const noCape = everyBand.find(b => b.cape === null);
  eq('a measured zero instability is reported as zero', zeroCape && zeroCape.capeOut, 0);
  eq('and a model that offered none is reported as nothing', noCape && noCape.capeOut, null);

  eq('the timeline covers a day', storm.clear.timeline.length, 24);
  ok('and marks the stormy hours in it',
    storm.coming.timeline.filter(h => h.thunder).length === 3,
    String(storm.coming.timeline.filter(h => h.thunder).length));

  /* The mouth. Each level gets its own bank, and the all-clear bank is not
     allowed to sound like a warning. */
  const stormWords = await page.evaluate(() => {
    const V = window.Voice;
    const banks = V.banks.STORM;
    const rude = /\b(FUCK|SHIT|BASTARD|ARSE|BLOODY|BOLLOCK|PISS)\w*/;
    /* An all-clear line may use the word "storm" — "NOT A STORM IN SIGHT" is
       the bank doing its job. What it may never do is assert one. So the
       word is allowed only when something in the line negates it. */
    const alarming = /STORM|THUNDER|HAIL|KICK OFF|BRACE|TROUBLE|BATTEN|DRAMA|TANTRUM/;
    const negated = /\b(NO|NOT|NOTHING|NEVER|WITHOUT)\b/;
    const asserts = line => alarming.test(line) && !negated.test(line);
    return {
      levels: Object.keys(banks),
      clearNeverAlarms: banks.clear.every(p => !asserts(p[0]) && !asserts(p[1])),
      /* And the loud banks must actually be loud, or the split is pointless. */
      warningAlwaysWarns: banks.warning.every(p => !negated.test(p[0]) || alarming.test(p[0])),
      cleanNeverSwears: Object.keys(banks).every(k => banks[k].every(p => !rude.test(p[1]))),
      hasAMouth: Object.keys(banks).some(k => banks[k].some(p => rude.test(p[0]))),
      everyBankHasDepth: Object.keys(banks).every(k => banks[k].length >= 12),
      /* The situation picked is a pure function of the storm read. */
      pickedClear: V.stormSituation({ level: 'clear' }),
      pickedHail: V.stormSituation({ level: 'warning', hail: true }),
      pickedWind: V.stormSituation({ level: 'warning', wind: true, thunder: false, rain: false }),
      pickedThunder: V.stormSituation({ level: 'warning', thunder: true, wind: true, rain: true }),
      status: ['clear', 'watch', 'warning', 'now'].map(l => V.stormStatus({ level: l }))
    };
  });
  eq('there is a bank for every situation', stormWords.levels.sort(),
    ['clear', 'hail', 'now', 'rain', 'warning', 'watch', 'wind']);
  ok('and every one of them has real variety', stormWords.everyBankHasDepth);
  ok('the all-clear bank never asserts a storm', stormWords.clearNeverAlarms);
  ok('and the storm-watch bank never talks itself down', stormWords.warningAlwaysWarns);
  ok('the clean side never swears', stormWords.cleanNeverSwears);
  ok('while the sweary side does', stormWords.hasAMouth);
  eq('hail takes the hail line', stormWords.pickedHail, 'hail');
  eq('wind alone takes the wind line', stormWords.pickedWind, 'wind');
  eq('thunder beats wind to it', stormWords.pickedThunder, 'warning');
  eq('nothing happening takes the all clear', stormWords.pickedClear, 'clear');
  eq('the badge says it in plain words', stormWords.status,
    ['ALL CLEAR', 'KEEP AN EYE ON IT', 'STORM WATCH', 'STORM NOW']);

  /* ------------------------------------------ suite: storm watch on screen */

  console.log('\nstorm watch, on the screen');

  /* This suite drives the shared stub through several whole forecasts. It is
     put back at the end, because every suite after it reads the same one. */
  const stubBeforeStorms = stub;

  async function showStorm(json) {
    stub = JSON.parse(json);
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('weatherApp.v1') || '{}');
      s.caches = {};
      localStorage.setItem('weatherApp.v1', JSON.stringify(s));
    });
    await page.reload();
    await page.waitForSelector('#stormCard:not([hidden])', { timeout: 5000 });
    await page.waitForTimeout(120);
    return page.evaluate(() => {
      const card = document.getElementById('stormCard');
      const strip = document.getElementById('stormStrip');
      return {
        classes: card.className,
        badge: document.getElementById('stormStatus').textContent,
        line: document.getElementById('stormLine').textContent,
        when: document.getElementById('stormWhen').hidden
          ? null : document.getElementById('stormWhen').textContent,
        causes: [...document.querySelectorAll('#stormCauses li')].map(li => li.textContent),
        bars: strip.querySelectorAll('.storm-bar').length,
        thunderBars: strip.querySelectorAll('.storm-bar--thunder').length,
        stripLabel: strip.getAttribute('aria-label'),
        stripRole: strip.getAttribute('role'),
        barsHidden: [...strip.querySelectorAll('.storm-bar')].every(b => b.getAttribute('aria-hidden') === 'true'),
        foot: document.getElementById('stormFoot').textContent,
        axis: [...document.querySelectorAll('#stormAxis span')].map(s => s.textContent),
        axisHidden: document.getElementById('stormAxis').getAttribute('aria-hidden'),
        flat: /storm-strip--flat/.test(strip.className),
        stripShown: getComputedStyle(strip).display !== 'none',
        heading: document.getElementById('stormHeading').textContent,
        labelled: card.getAttribute('aria-labelledby'),
        badgeRole: document.getElementById('stormStatus').getAttribute('role'),
        /* The whole card, for the claim sweeps below. */
        all: card.textContent,
        /* The card with its fixed furniture taken out — the heading, the
           status badge and the small print are the same whatever the
           weather, so sweeping them for claims only tests the chrome. What
           is left is everything the forecast actually produced. */
        said: [
          document.getElementById('stormLine').textContent,
          document.getElementById('stormWhen').hidden ? '' : document.getElementById('stormWhen').textContent,
          [...document.querySelectorAll('#stormCauses li')].map(li => li.textContent).join(' '),
          strip.getAttribute('aria-label') || ''
        ].join(' ')
      };
    });
  }

  const calmScreen = await showStorm(stormCases.clear);
  eq('a calm day shows ALL CLEAR', calmScreen.badge, 'ALL CLEAR');
  ok('on a card marked clear', /storm--clear/.test(calmScreen.classes), calmScreen.classes);
  eq('with no time window', calmScreen.when, null);
  eq('and nothing listed as a cause', calmScreen.causes, []);
  ok('it still says where the reading came from', /not live radar/i.test(calmScreen.foot), calmScreen.foot);
  /* Nothing the forecast produced may claim a storm. "No storm risk in any
     hour" is the strip saying there isn't one, so a negated mention is
     allowed and an asserted one is not. */
  ok('and never claims a storm anywhere on the card',
    !calmScreen.said.split(/(?<=[.!?])\s+/)
      .some(s => /\b(storm|thunder|hail)\b/i.test(s) && !/\b(no|not|nothing|never|without)\b/i.test(s)),
    calmScreen.said);
  ok('a calm day folds the chart away', !calmScreen.stripShown && /storm--quiet/.test(calmScreen.classes), calmScreen.classes);
  ok('and quotes the same 24 hours it checked', /next 24 hours/.test(calmScreen.foot), calmScreen.foot);
  const helpers = await page.evaluate(() => {
    const W = window.Weather, V = window.Voice, f = { hours: [], offset: 0 };
    for (let i = 0; i < 24; i++) f.hours.push({ t: i * 3600, prob: i === 5 ? 80 : (i === 20 ? 95 : 10) });
    const none = { offset: 0, hours: f.hours.map(h => ({ t: h.t, prob: null })) };
    return { likely: W.skyNow({ code: 3, prob: 70 }), dry: W.skyNow({ code: 3, prob: 20 }),
      wet: W.skyNow({ code: 63, prob: 90 }), ahead: W.rainAhead(f, 0, 12), none: W.rainAhead(none, 0, 12),
      calm: V.calm('RAIN AT 18:00. I WARNED YOU. SEE YOU FRIDAY? FINE.') };
  });
  eq('an umbrella over a dry sky is explained in words', helpers.likely, 'Overcast, rain likely');
  eq('a dry sky is left alone', helpers.dry, 'Overcast');
  ok('rain that is already falling is not called likely', !/likely/.test(helpers.wet), helpers.wet);
  eq('rain ahead is the worst of the next 12 hours, no further', helpers.ahead, 80);
  eq('and nothing when the forecast gives none', helpers.none, null);
  eq('the quieter voice keeps its capitals where they belong', helpers.calm, 'Rain at 18:00. I warned you. See you Friday? Fine.');
  eq('the card is called Storm, not Storm Watch', calmScreen.heading, 'Storm');
  ok('so the heading can never read as a second status badge',
    !['ALL CLEAR', 'KEEP AN EYE ON IT', 'STORM WATCH', 'STORM NOW']
      .includes(calmScreen.heading.toUpperCase()), calmScreen.heading);

  const nowScreen = await showStorm(stormCases.nowish);
  eq('thunder overhead shows STORM NOW', nowScreen.badge, 'STORM NOW');
  ok('on a card marked now', /storm--now/.test(nowScreen.classes), nowScreen.classes);
  eq('and says it is happening', nowScreen.when, 'Happening now.');
  ok('with the thunder named as the cause',
    nowScreen.causes.some(c => /thunder/i.test(c)), JSON.stringify(nowScreen.causes));
  ok('and a line with something to say', nowScreen.line.length > 8, nowScreen.line);

  const comingScreen = await showStorm(stormCases.coming);
  eq('thunder later shows STORM WATCH', comingScreen.badge, 'STORM WATCH');
  ok('with a real time window, not a shrug',
    /Mainly between \d\d:\d\d and \d\d:\d\d\./.test(comingScreen.when), comingScreen.when);
  ok('and the start time filled into the cause',
    comingScreen.causes.some(c => /Thunder forecast from \d\d:\d\d\./.test(c)),
    JSON.stringify(comingScreen.causes));
  ok('no placeholder is left showing',
    !comingScreen.all.includes('{time}'), comingScreen.all);

  const hailScreen = await showStorm(stormCases.hail);
  ok('hail gets named when the code says hail',
    hailScreen.causes.some(c => /hail/i.test(c)), JSON.stringify(hailScreen.causes));
  const windScreen = await showStorm(stormCases.windy);
  ok('weather worth watching keeps its chart', windScreen.stripShown && !/storm--quiet/.test(windScreen.classes), windScreen.classes);
  ok('a wind-driven watch never mentions thunder or hail',
    !/thunder|hail/i.test(windScreen.causes.join(' ')), JSON.stringify(windScreen.causes));

  /* The word this feature is not allowed to use. */
  ok('the card never calls itself live',
    ![calmScreen, nowScreen, comingScreen].some(s => /\blive\b/i.test(s.all.replace(/not live radar/gi, ''))),
    nowScreen.all);

  /* The strip, and how a screen reader meets it. */
  eq('the strip draws an hour at a time', nowScreen.bars, 24);
  eq('and marks every thunder hour', comingScreen.thunderBars, 3);
  eq('it is one labelled image, not twenty-four', nowScreen.stripRole, 'img');
  ok('the bars themselves are not announced', nowScreen.barsHidden);
  ok('the label says what the picture shows',
    /Next 24 hours\./.test(comingScreen.stripLabel) && /Thunder forecast at \d\d:\d\d/.test(comingScreen.stripLabel),
    comingScreen.stripLabel);
  ok('and says so plainly when there is nothing to show',
    /No storm risk/i.test(calmScreen.stripLabel), calmScreen.stripLabel);
  /* The strip needs a time axis or "the tall ones are at four" is unreadable
     without a mouse to hover with. */
  eq('the strip is marked with times', comingScreen.axis.length, 3);
  eq('starting from now', comingScreen.axis[0], 'Now');
  ok('and ending a day later', /^\d\d:\d\d$/.test(comingScreen.axis[2]), comingScreen.axis[2]);
  eq('the axis is not read out twice', comingScreen.axisHidden, 'true');
  ok('a day with nothing in it draws a flat strip, not an empty box',
    calmScreen.flat && !comingScreen.flat,
    calmScreen.flat + ' / ' + comingScreen.flat);

  eq('the card is named for a screen reader', nowScreen.labelled, 'stormHeading');
  eq('and the badge announces itself when it changes', nowScreen.badgeRole, 'status');

  /* The clock setting reaches the storm times too. */
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    s.ampm = true; s.caches = {};
    localStorage.setItem('weatherApp.v1', JSON.stringify(s));
  });
  await page.reload();
  await page.waitForSelector('#stormCard:not([hidden])');
  await page.waitForTimeout(120);
  const ampmStorm = await page.evaluate(() => ({
    when: document.getElementById('stormWhen').textContent,
    causes: [...document.querySelectorAll('#stormCauses li')].map(li => li.textContent).join(' ')
  }));
  ok('storm times follow the am/pm setting',
    /\d(am|pm)/i.test(ampmStorm.when + ampmStorm.causes), ampmStorm.when + ' / ' + ampmStorm.causes);
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    s.ampm = false; s.caches = {};
    localStorage.setItem('weatherApp.v1', JSON.stringify(s));
  });

  /* Reduced motion: the badge pulses to catch an eye, and must not when the
     phone has been asked to stop moving things. Only STORM NOW pulses at all,
     so the comparison has to be made on that state. */
  await showStorm(stormCases.nowish);
  const motion = await page.evaluate(() =>
    getComputedStyle(document.getElementById('stormStatus')).animationName);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await page.waitForSelector('#stormCard:not([hidden])');
  await page.waitForTimeout(120);
  const stillMotion = await page.evaluate(() =>
    getComputedStyle(document.getElementById('stormStatus')).animationName);
  const reducedBadge = await page.textContent('#stormStatus');
  eq('the storm badge pulses normally', motion, 'stormPulse');
  eq('and holds still when motion is turned down', stillMotion, 'none');
  ok('while still saying the same thing in words', reducedBadge.length > 3, reducedBadge);
  await page.emulateMedia({ reducedMotion: null });

  /* Put the sky back the way the rest of the suite expects to find it. */
  stub = stubBeforeStorms;
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    s.caches = {}; s.ampm = false;
    localStorage.setItem('weatherApp.v1', JSON.stringify(s));
  });
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])');

  /* ------------------------------------------------- suite: the attribution */

  /* Open-Meteo's data is CC BY 4.0, and their licence asks for a link "next
     to any location Open-Meteo data are displayed". The credit used to live
     only inside the About sheet, which is a place somebody has to go looking
     for. This suite exists so it cannot quietly go back there. */

  console.log('\nsaying where the weather came from');

  const credit = await page.evaluate(() => {
    const link = document.querySelector('.foot-credit a');
    if (!link) return { missing: true };
    const box = link.getBoundingClientRect();
    const weather = ['hero', 'stormCard', 'stripCard', 'daysCard', 'tomorrowCard'];
    const onScreenWith = weather.filter(id => {
      const el = document.getElementById(id);
      return el && !el.hidden;
    });
    /* Is the credit actually in the same scrolling page as the weather, and
       below it rather than orphaned somewhere above? */
    const heroTop = document.getElementById('hero').getBoundingClientRect().top;
    return {
      missing: false,
      text: link.textContent.trim(),
      href: link.getAttribute('href'),
      newTab: link.getAttribute('target'),
      rel: link.getAttribute('rel'),
      visible: box.width > 0 && box.height > 0 && getComputedStyle(link).display !== 'none',
      tall: box.height,
      belowTheWeather: box.top > heroTop,
      shownWith: onScreenWith,
      inAFooter: !!link.closest('footer'),
      insideADialog: !!link.closest('dialog'),
      /* The About sheet keeps its own mention; this is the one that matters. */
      aboutStillCredits: /open-meteo/i.test(document.getElementById('aboutSheet').textContent)
    };
  });

  ok('the weather screen says where the weather came from', !credit.missing);
  eq('in the words the licence asks for', credit.text, 'Weather data by Open-Meteo.com');
  eq('linked to Open-Meteo', credit.href, 'https://open-meteo.com/');
  ok('and it is actually visible, not a hidden tag', credit.visible);
  ok('it is not buried in a sheet somebody has to open', !credit.insideADialog);
  ok('it sits in the page footer', credit.inAFooter);
  ok('below the weather rather than above it', credit.belowTheWeather);
  eq('on the same page as the hero, the storm, the hours and the days',
    credit.shownWith, ['hero', 'stormCard', 'stripCard', 'daysCard', 'tomorrowCard']);
  ok('it is a comfortable thing to tap', credit.tall >= 18, String(credit.tall));
  eq('and opens away from the app rather than replacing it', credit.newTab, '_blank');
  ok('without handing the new page a window handle', /noopener/.test(credit.rel || ''), credit.rel);
  ok('About still credits them too', credit.aboutStillCredits);

  /* It has to survive the narrowest phone, next to the longest status line
     the footer can produce. */
  await page.setViewportSize({ width: 320, height: 720 });
  await page.evaluate(() => {
    document.getElementById('footStatus').textContent =
      'Updated 3 h ago · using the last forecast we managed to grab';
  });
  await page.waitForTimeout(80);
  const narrowCredit = await page.evaluate(() => {
    const link = document.querySelector('.foot-credit a');
    const box = link.getBoundingClientRect();
    return {
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      onScreen: box.left >= 0 && box.right <= document.documentElement.clientWidth + 1,
      stacked: box.top > document.getElementById('footStatus').getBoundingClientRect().top,
      readable: parseFloat(getComputedStyle(link).fontSize) >= 11
    };
  });
  eq('at 320px it still pushes nothing sideways', narrowCredit.sideways, 0);
  ok('and stays inside the screen', narrowCredit.onScreen);
  ok('on its own line under the status, not squeezed beside it', narrowCredit.stacked);
  ok('at a size somebody can actually read', narrowCredit.readable);
  await page.setViewportSize({ width: 430, height: 900 });

  /* ------------------------------------------------ suite: special moments */

  console.log('\nspecial moments');
  const specials = await page.evaluate(({ start }) => {
    const W = window.Weather, V = window.Voice;
    const midnight = Math.floor(start / 86400) * 86400;
    const S = { units: 'metric', ampm: false, sweary: true };
    /* Three days of history sit before today, exactly as the API returns. */
    function build(hourSpec, daySpec, hour) {
      hour = hour === undefined ? 10 : hour;
      const hours = [], days = [];
      for (let i = 0; i < 40; i++) {
        hours.push(Object.assign({ t: midnight + (hour + i) * 3600, temp: 14, feels: 13, humidity: 65,
          prob: 0, mm: 0, code: 3, wind: 10, gust: 15, visibility: 20000, day: 1 }, hourSpec(i)));
      }
      for (let i = -3; i < 15; i++) {
        days.push(Object.assign({ t: midnight + i * 86400, code: 3, max: 15, min: 8, feelsMax: 14,
          sunrise: midnight + i * 86400 + 6 * 3600, sunset: midnight + i * 86400 + 20 * 3600,
          prob: 20, mm: 0, wind: 15, gust: 25, uv: 3 }, daySpec(i)));
      }
      const f = { offset: 0, fetchedAt: start, place: {}, hours: hours, days: days };
      f.current = Object.assign({}, hours[0]);
      return V.moments(f, S, midnight + hour * 3600).map(m => m.key + '|' + m.text);
    }
    return {
      sunAfterRain: build(i => (i < 3 ? { code: 63, mm: 2, prob: 90 } : { code: 0 }), () => ({})),
      firstSun: build(() => ({ code: 0 }), i => (i < 0 ? { code: 3 } : (i === 0 ? { code: 0 } : {}))),
      firstRain: build(() => ({}), i => (i < 0 ? { code: 0, mm: 0, prob: 5 } : (i === 0 ? { code: 63, prob: 85 } : {}))),
      jump: build(() => ({}), i => (i === -1 ? { max: 12 } : (i === 0 ? { max: 21 } : {}))),
      drop: build(() => ({}), i => (i === -1 ? { max: 22 } : (i === 0 ? { max: 12 } : {}))),
      windy: build(() => ({ gust: 75 }), () => ({})),
      thunder: build(i => (i === 4 ? { code: 95 } : {}), () => ({})),
      snow: build(i => (i === 5 ? { code: 73 } : {}), () => ({})),
      sunset: build(() => ({ code: 0 }), () => ({}), 17),
      sunrise: build(() => ({ code: 0 }), () => ({}), 4)
    };
  }, { start });

  ok('sun turning up after rain', /sunAfterRain/.test(specials.sunAfterRain.join(' ')), specials.sunAfterRain.join(' '));
  ok('the first sun after a grey run', /firstSunAfterGrey/.test(specials.firstSun.join(' ')), specials.firstSun.join(' '));
  ok('the first rain after a dry one', /firstRainAfterDry/.test(specials.firstRain.join(' ')), specials.firstRain.join(' '));
  ok('a big jump on yesterday', /bigJump/.test(specials.jump.join(' ')), specials.jump.join(' '));
  ok('and a big drop', /bigDrop/.test(specials.drop.join(' ')), specials.drop.join(' '));
  ok('a proper blow', /veryWindy/.test(specials.windy.join(' ')), specials.windy.join(' '));
  ok('thunder on the way, with a time', /thunderComing\|.*\d\d:\d\d/.test(specials.thunder.join(' ')), specials.thunder.join(' '));
  ok('snow on the way', /snowComing/.test(specials.snow.join(' ')), specials.snow.join(' '));
  ok('a sunset worth looking at', /goodSunset/.test(specials.sunset.join(' ')), specials.sunset.join(' '));
  ok('a sunrise worth getting up for', /goodSunrise/.test(specials.sunrise.join(' ')), specials.sunrise.join(' '));
  ok('never more than three at once', specials.windy.length <= 3, String(specials.windy.length));

  /* ------------------------------------------------- suite: what has changed */

  console.log('\nwhat changed since last time');
  const changed = await page.evaluate(({ start }) => {
    const W = window.Weather;
    const midnight = Math.floor(start / 86400) * 86400;
    function forecastWith(maxes, probs, fetchedAt) {
      const days = [];
      for (let i = 0; i < 6; i++) {
        days.push({ t: midnight + i * 86400, code: 3, max: maxes[i], min: 8, feelsMax: 12,
          sunrise: midnight + i * 86400 + 6 * 3600, sunset: midnight + i * 86400 + 20 * 3600,
          prob: probs[i], mm: 0, wind: 12, gust: 20, uv: 3 });
      }
      return { offset: 0, fetchedAt: fetchedAt, place: { name: 'Ilkley' }, hours: [], days: days, current: null };
    }
    const before = forecastWith([15, 15, 15, 15, 15, 15], [20, 20, 20, 20, 20, 20], start - 7200);
    const snap = W.snapshot(before);
    const now = midnight + 10 * 3600;

    return {
      none: W.changes(null, forecastWith([15, 21, 15, 15, 15, 15], [20, 20, 20, 20, 20, 20], start), now),
      warmer: W.changes(snap, forecastWith([15, 21, 15, 15, 15, 15], [20, 20, 20, 20, 20, 20], start), now),
      colder: W.changes(snap, forecastWith([15, 9, 15, 15, 15, 15], [20, 20, 20, 20, 20, 20], start), now),
      wetter: W.changes(snap, forecastWith([15, 15, 15, 15, 15, 15], [20, 75, 20, 20, 20, 20], start), now),
      /* two readings minutes apart are the same forecast */
      tooSoon: W.changes(Object.assign({}, snap, { at: start - 60 }),
        forecastWith([15, 21, 15, 15, 15, 15], [20, 20, 20, 20, 20, 20], start), now),
      /* and a different town is not a change, it is a different question */
      elsewhere: W.changes(Object.assign({}, snap, { place: 'Leeds' }),
        forecastWith([15, 21, 15, 15, 15, 15], [20, 20, 20, 20, 20, 20], start), now),
      /* nothing beyond the next few days is reported */
      farOff: W.changes(snap, forecastWith([15, 15, 15, 15, 26, 15], [20, 20, 20, 20, 20, 20], start), now),
      lines: window.Voice.changeLines(
        W.changes(snap, forecastWith([15, 21, 15, 15, 15, 15], [20, 20, 20, 20, 20, 20], start), now),
        { sweary: true, units: 'metric' })
    };
  }, { start });

  eq('no previous forecast means no claims about change', changed.none, []);
  ok('a warmer tomorrow is noticed', changed.warmer.length === 1 && changed.warmer[0].kind === 'warmer',
    JSON.stringify(changed.warmer));
  ok('a colder one too', changed.colder[0] && changed.colder[0].kind === 'colder', JSON.stringify(changed.colder));
  ok('and rain making plans', changed.wetter[0] && changed.wetter[0].kind === 'wetter', JSON.stringify(changed.wetter));
  eq('two readings minutes apart are not a change', changed.tooSoon, []);
  eq('another town is not a change', changed.elsewhere, []);
  eq('next week moving about is not news', changed.farOff, []);
  ok('and it is said out loud with the number in it',
    /\d/.test(changed.lines[0].text) && changed.lines[0].text.length > 12, JSON.stringify(changed.lines));

  /* --------------------------------------------------- suite: the share card */

  console.log('\nthe share card');
  const share = await page.evaluate(async () => {
    document.getElementById('shareBtn').click();
    await new Promise(r => setTimeout(r, 150));
    const canvas = document.getElementById('shareCanvas');
    const ctx = canvas.getContext('2d');
    /* Something was actually painted: sample a few pixels for ink. */
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let lit = 0;
    for (let i = 0; i < data.length; i += 4000) {
      if (data[i] + data[i + 1] + data[i + 2] > 120) lit++;
    }
    const open = document.getElementById('shareSheet').hasAttribute('open');
    document.getElementById('shareSheet').close();
    return { open: open, lit: lit, w: canvas.width, h: canvas.height };
  });
  ok('the share sheet opens', share.open);
  eq('the card is portrait and big enough to post', [share.w, share.h], [1080, 1350]);
  ok('and something is actually drawn on it', share.lit > 50, String(share.lit));

  /* ------------------------------------------------------ suite: animation */

  console.log('\nthe moving sky');
  const sky = await page.evaluate(() => {
    const box = document.getElementById('sky');
    const on = { cls: box.className, kids: box.children.length };
    document.getElementById('settingsBtn').click();
    document.querySelector('.check:has(#animOn)').click();
    const off = { cls: box.className, kids: box.children.length };
    document.querySelector('.check:has(#animOn)').click();
    document.getElementById('settingsSheet').close();
    return { on: on, off: off, hidden: box.getAttribute('aria-hidden') };
  });
  ok('the sky is drawn for the weather', sky.on.kids > 0 && /sky--/.test(sky.on.cls), JSON.stringify(sky.on));
  ok('and the toggle empties it completely', sky.off.kids === 0, JSON.stringify(sky.off));
  eq('it is invisible to a screen reader', sky.hidden, 'true');

  const reduced = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce' });
  await reduced.route('https://api.open-meteo.com/**', route => {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stub) });
  });
  const rPage = await reduced.newPage();
  await rPage.goto(base + 'index.html');
  await rPage.evaluate(() => localStorage.setItem('weatherApp.v1', JSON.stringify({
    place: { name: 'Ilkley', lat: 53.9, lon: -1.8 }, sweary: true, animate: true
  })));
  await rPage.reload();
  await rPage.waitForSelector('#hero:not([hidden])', { timeout: 5000 });
  const reducedSky = await rPage.evaluate(() => document.getElementById('sky').children.length);
  eq('reduced motion outranks the setting', reducedSky, 0);
  await reduced.close();

  /* ------------------------------------------------- suite: the old app is gone */

  console.log('\nnothing left of the old app');
  const sweep = await page.evaluate(() => {
    const text = document.body.innerText + ' ' + document.title;
    const banned = ['step out', 'go for a walk', 'walk', 'run ', 'cycle', 'bike ride', 'streak',
      'nudge', 'go outside', 'outdoor', 'window opens', 'how fussy', 'i went'];
    return banned.filter(w => text.toLowerCase().indexOf(w) >= 0);
  });
  eq('no trace of the outdoor app on screen', sweep, []);

  /* Not only what is on screen at this moment: every file that can put words
     in front of a user, including the ones the app stores will read. The two
     deliberate exceptions live in app.js and sw.js, which name the old app's
     storage key and its old background task purely in order to delete them
     from phones that still carry them. */
  const sourceSweep = await page.evaluate(async () => {
    const files = ['index.html', 'manifest.json', 'privacy.html', 'voice.js', 'brand.js', 'native.js'];
    const banned = ['step out', 'streak', 'nudge', 'go for a walk', 'go outside', 'outdoor',
      'exercise', 'fitness', 'workout', 'motivation', 'shoes on', 'how fussy'];
    const hits = [];
    for (const f of files) {
      const text = (await (await fetch(f)).text()).toLowerCase();
      banned.forEach(w => { if (text.indexOf(w) >= 0) hits.push(f + ': ' + w); });
    }
    return hits;
  });
  eq('nor anywhere in the words the app can say', sourceSweep, []);

  /* ------------------------------ suite: the conditions the licence rests on */

  /* The app is going to Google Play with advertising and a paid Premium
     tier, which makes it a commercial product. Open-Meteo's free tier does
     not cover commercial products — their own worked example of commercial
     use is "apps that have subscriptions or display advertisements".

     So the invariant this suite guards is no longer "never add ads". It is
     the pairing: ADVERTISING OR PURCHASE CODE MUST NOT SHIP AGAINST THE FREE
     WEATHER ENDPOINT. Either can be true on its own. Together they are a
     licence breach, and the kind that nobody notices until the provider
     does.

     Whichever happens first — the ads land, or the provider moves to the
     paid endpoint — this suite says what else now has to change.
     See WEATHER-PROVIDER-DECISION.md and OPEN-METEO.md. */

  console.log('\nthe conditions the licence rests on');

  const licence = await page.evaluate(async () => {
    /* Named SDKs and the words their setup code uses. Deliberately specific:
       a sweep for "track" alone would trip over "soundtrack". */
    const vendors = [
      'google-analytics', 'googletagmanager', 'gtag(', 'analytics.js', 'firebase',
      'admob', 'doubleclick', 'adsbygoogle', 'facebook.net', 'connect.facebook',
      'segment.com', 'mixpanel', 'amplitude', 'sentry.io', 'bugsnag', 'crashlytics',
      'appsflyer', 'adjust.com', 'onesignal', 'revenuecat', 'branch.io',
      /* Domains rather than bare product names where the name is also an
         ordinary English word: weather.js says "plausible" about hail. */
      'hotjar', 'fullstory', 'posthog', 'plausible.io', 'matomo', 'piwik',
      'in-app purchase', 'inapppurchase', 'billingclient', 'play-billing',
      'affiliate', 'adservice', 'ad-network'
    ];
    /* Code and manifests only. privacy.html is deliberately NOT swept: a
       policy that describes a planned feature is documentation, not the
       feature shipping, and failing the build over prose taught nothing. The
       policy's accuracy is checked further down instead, against what the
       code actually does. */
    const files = ['index.html', 'app.js', 'weather.js', 'voice.js', 'brand.js',
      'native.js', 'sw.js', 'manifest.json', 'mobile/package.json'];
    const hits = [];
    for (const f of files) {
      const res = await fetch(f);
      if (!res.ok) { hits.push(f + ': could not be read'); continue; }
      const text = (await res.text()).toLowerCase();
      vendors.forEach(v => { if (text.indexOf(v) >= 0) hits.push(f + ': ' + v); });
    }

    /* Every script the page loads has to be one of ours. A third-party tag
       is how analytics arrives in practice — not by anyone deciding to add
       analytics. */
    const offSite = [...document.querySelectorAll('script[src], iframe, img[src], link[rel="stylesheet"]')]
      .map(el => el.getAttribute('src') || el.getAttribute('href') || '')
      .filter(u => /^(https?:)?\/\//i.test(u));

    /* The native shell's plugin list, which is the other way a tracker gets
       in. Each of these is a capability the app actually uses. */
    const pkg = JSON.parse(await (await fetch('mobile/package.json')).text());
    const plugins = Object.keys(pkg.dependencies || {});

    return { hits, offSite, plugins };
  });

  eq('no advertising, analytics or tracking SDK anywhere in the app', licence.hits, []);
  eq('and nothing is loaded from anybody else servers', licence.offSite, []);
  eq('the native plugins are only the capabilities the app uses', licence.plugins.sort(), [
    '@capacitor/android', '@capacitor/app', '@capacitor/core', '@capacitor/filesystem',
    '@capacitor/geolocation', '@capacitor/ios', '@capacitor/keyboard', '@capacitor/share',
    '@capacitor/splash-screen', '@capacitor/status-bar'
  ]);

  /* The app may talk to Open-Meteo and nowhere else. This is the runtime
     proof rather than the source-reading one: it watches what the page
     actually requests. */
  const talkedTo = new Set();
  const watcher = r => {
    const host = new URL(r.url()).host;
    if (!/^127\.0\.0\.1|^localhost/.test(host)) talkedTo.add(host);
  };
  /* The cached forecast is fifteen minutes fresh, so without clearing it the
     app correctly makes no request at all and the watcher proves nothing. */
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1') || '{}');
    s.caches = {};
    localStorage.setItem('weatherApp.v1', JSON.stringify(s));
  });
  page.on('request', watcher);
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])');
  await page.waitForTimeout(700);
  page.off('request', watcher);
  eq('the only servers the app calls are Open-Meteo',
    [...talkedTo].sort(), ['api.open-meteo.com']);

  /* The pairing. Advertising or purchase code shipping against the free
     weather endpoint is the breach, and neither half on its own tells you
     anything. This is the check that has to survive the launch. */
  const pairing = await page.evaluate(async () => {
    const monetised = /admob|billingclient|play-billing|google.?mobile.?ads|purchases?\.verify/i;
    const code = ['index.html', 'app.js', 'native.js', 'mobile/package.json'];
    let monetisedIn = [];
    for (const f of code) {
      const r = await fetch(f);
      if (r.ok && monetised.test(await r.text())) monetisedIn.push(f);
    }
    /* Which endpoint the app is actually built to call. The free host is the
       one the commercial licence does not cover. */
    const url = window.Weather.forecastUrl({ lat: 51.5, lon: -0.1 }, 15);
    const host = new URL(url).host;
    return {
      monetisedIn,
      host,
      onFreeTier: host === 'api.open-meteo.com',
      hasKey: /[?&]apikey=/.test(url)
    };
  });

  ok('advertising and purchase code are not shipping against the free weather tier',
    !(pairing.monetisedIn.length && pairing.onFreeTier),
    pairing.monetisedIn.length
      ? 'monetisation in ' + pairing.monetisedIn.join(', ') + ' while calling ' + pairing.host +
        ' — this is an Open-Meteo licence breach, see WEATHER-PROVIDER-DECISION.md'
      : 'no monetisation code present');
  ok('and the paid endpoint is never called without a key',
    !(pairing.host === 'customer-api.open-meteo.com' && !pairing.hasKey), pairing.host);

  /* The privacy policy is a public promise about data handling, and it has
     already drifted once — it described AdMob, Play Billing and map tiles
     that no branch contained. It does not fail the build for being ahead of
     the code, but the gap has to be visible rather than discovered by a
     reviewer. */
  const policyDrift = await page.evaluate(async () => {
    const policy = (await (await fetch('privacy.html')).text()).toLowerCase();
    const codeText = (
      await (await fetch('app.js')).text() + await (await fetch('native.js')).text() +
      await (await fetch('index.html')).text() + await (await fetch('mobile/package.json')).text()
    ).toLowerCase();
    const claims = {
      'advertising (AdMob)': 'admob',
      'in-app purchases': 'billing',
      'map tiles': 'tiles.openfreemap.org',
      'a warnings service': 'warnings'
    };
    const ahead = [];
    Object.keys(claims).forEach(label => {
      if (policy.indexOf(claims[label]) >= 0 && codeText.indexOf(claims[label]) < 0) ahead.push(label);
    });
    return ahead;
  });
  /* Reported, not enforced: the launch plan says these are coming. */
  console.log('    policy describes, code does not yet implement: ' +
    (policyDrift.length ? policyDrift.join(', ') : 'nothing — they agree'));
  ok('the gap between policy and code is known and recorded',
    policyDrift.length === 0 || fs.existsSync(path.join(ROOT, 'mobile', 'BLOCKER-privacy-policy.md')),
    JSON.stringify(policyDrift));

  /* ------------------------------------------------------- suite: settings */

  console.log('\nsettings');
  await page.click('#settingsBtn');
  const swearyBefore = await page.textContent('#shout');
  await page.click('.check:has(#swearyOn)');
  await page.selectOption('#unitsSel', 'imperial');
  await page.selectOption('#clockSel', '12');
  await page.evaluate(() => document.getElementById('settingsSheet').close());
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])', { timeout: 5000 });

  const after = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    return {
      sweary: s.sweary, units: s.units, ampm: s.ampm,
      unit: document.getElementById('nowUnit').textContent,
      shout: document.getElementById('shout').textContent,
      title: document.title,
      sunrise: Array.from(document.querySelectorAll('#facts .fact'))
        .filter(f => f.querySelector('.fact-label').textContent === 'Sunrise')
        .map(f => f.querySelector('.fact-value').textContent)[0],
      wind: Array.from(document.querySelectorAll('#facts .fact'))
        .filter(f => f.querySelector('.fact-label').textContent === 'Wind')
        .map(f => f.querySelector('.fact-value').textContent)[0]
    };
  });

  eq('the swear toggle is remembered', after.sweary, false);
  eq('so are the units', after.units, 'imperial');
  eq('and the clock', after.ampm, true);
  eq('fahrenheit shows up', after.unit, '°F');
  eq('and mph with it', after.wind, '7 mph');
  ok('am/pm shows up', /am|pm/.test(after.sunrise), after.sunrise);
  ok('the clean mouth is clean', !/fuck|arse|bastard|bloody/i.test(after.shout), after.shout);
  /* The name is clean and the mouth is not, and the setting only ever moves
     the mouth. The app used to rename itself; a test that let it start again
     would be a rename nobody asked for. */
  eq('but the app keeps its name', after.title, 'Blooming Weather');
  ok('the clean line is still a line', after.shout.length > 10, after.shout);

  /* --------------------------------------------------- suite: when it breaks */

  console.log('\nwhen it goes wrong');
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    s.caches = {};
    localStorage.setItem('weatherApp.v1', JSON.stringify(s));
  });
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => route.abort());
  await page.reload();
  await page.waitForSelector('#trouble:not([hidden])', { timeout: 5000 });
  const broken = await page.evaluate(() => ({
    line: document.getElementById('troubleLine').textContent,
    why: document.getElementById('troubleWhy').textContent,
    heroHidden: document.getElementById('hero').hidden,
    retry: !!document.getElementById('retryBtn')
  }));
  ok('it says so, in its own voice', broken.line.length > 10 && broken.line === broken.line.toUpperCase(), broken.line);
  ok('and shows what actually went wrong', broken.why.length > 5, broken.why);
  ok('no fake weather is drawn', broken.heroHidden);
  ok('there is a way to try again', broken.retry);

  /* with something cached it draws that, labelled */
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stub) });
  });
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])', { timeout: 5000 });
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    s.caches[s.selected].forecast.fetchedAt -= 3600;
    localStorage.setItem('weatherApp.v1', JSON.stringify(s));
  });
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => route.abort());
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])', { timeout: 5000 });
  await page.waitForTimeout(500);
  const cached = await page.evaluate(() => ({
    foot: document.getElementById('footStatus').textContent,
    temp: document.getElementById('nowTemp').textContent
  }));
  ok('the saved forecast is still drawn', cached.temp !== '—', cached.temp);
  ok('and clearly labelled as the last one it managed to get',
    /last forecast we managed to grab/.test(cached.foot), cached.foot);

  /* ---------------------------------------------------------- suite: search */

  console.log('\nfinding a place');
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stub) });
  });
  await page.evaluate(() => localStorage.clear());
  await page.goto(base + 'index.html');
  await page.waitForSelector('#setup:not([hidden])');
  const setupLine = await page.textContent('#setupTitle');
  ok('the empty state has a voice too', setupLine.length > 5, setupLine);
  await page.click('#searchPlaceBtn');
  await page.fill('#placeQuery', 'Ilkley');
  await page.press('#placeQuery', 'Enter');
  await page.waitForSelector('.result');
  await page.click('.result');
  await page.waitForSelector('#hero:not([hidden])', { timeout: 5000 });
  const searched = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    return {
      place: document.getElementById('placeName').textContent,
      saved: s.places[0].name,
      selected: s.selected === s.places[0].id,
      count: s.places.length
    };
  });
  eq('the chosen place is used', searched.place, 'Ilkley');
  eq('and remembered', searched.saved, 'Ilkley');
  ok('and it is the one selected', searched.selected);
  eq('the first search saves exactly one place', searched.count, 1);

  /* ------------------------------------------------ suite: saved locations */

  /* Everything here is driven through the actual UI rather than by poking at
     state, because "does the list work" and "does the object change" are
     different questions and only one of them matters to a user. */

  console.log('\nmore than one place');

  /* Each place gets a forecast of its own, so a wrong temperature on a row is
     a real bug rather than a stub artefact. */
  const byPlace = { Ilkley: 19, Manchester: 11, Penzance: 24 };
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => {
    const url = new URL(route.request().url());
    const lat = Math.round(Number(url.searchParams.get('latitude')) * 100);
    /* The geocoding stub below hands out a different latitude per town. */
    const temp = lat === 5390 ? byPlace.Ilkley : (lat === 5348 ? byPlace.Manchester : byPlace.Penzance);
    const one = makeForecast(start, { hourAt: () => ({ t: temp, f: temp, c: 0, p: 0 }),
      dayAt: () => ({ max: temp + 1, min: temp - 6, c: 0, p: 10 }), current: { t: temp, f: temp, c: 0 } });
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(one) });
  });
  await context.unroute('https://geocoding-api.open-meteo.com/**');
  await context.route('https://geocoding-api.open-meteo.com/**', route => {
    const q = new URL(route.request().url()).searchParams.get('name');
    const towns = {
      Ilkley: { name: 'Ilkley', latitude: 53.9, longitude: -1.8, admin1: 'England', country: 'UK' },
      Manchester: { name: 'Manchester', latitude: 53.48, longitude: -2.24, admin1: 'England', country: 'UK' },
      Penzance: { name: 'Penzance', latitude: 50.12, longitude: -5.54, admin1: 'England', country: 'UK' }
    };
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify({ results: towns[q] ? [towns[q]] : [] }) });
  });

  async function addTown(name, label) {
    await page.click('#placeBtn');
    await page.waitForTimeout(80);
    /* With places already saved the header opens the list, so go via Add. */
    if (await page.isVisible('#addPlaceBtn')) await page.click('#addPlaceBtn');
    await page.waitForSelector('#searchSheet[open]');
    await page.fill('#placeQuery', name);
    if (label) await page.fill('#placeLabel', label);
    await page.press('#placeQuery', 'Enter');
    await page.waitForSelector('.result');
    await page.click('.result');
    await page.waitForTimeout(250);
  }

  const rows = () => page.$$eval('#placeList .place-row',
    els => els.map(e => ({
      name: e.querySelector('.place-id b').textContent,
      under: e.querySelector('.place-where').textContent,
      read: e.querySelector('.place-read').textContent,
      current: e.classList.contains('is-current')
    })));

  await page.evaluate(() => localStorage.clear());
  await page.goto(base + 'index.html');
  await page.waitForSelector('#setup:not([hidden])');

  await addTown('Ilkley');
  await addTown('Manchester');
  await addTown('Penzance', "Nan's");

  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.waitForTimeout(150);
  let list = await rows();

  eq('three places are saved', list.length, 3);
  eq('in the order they were added', list.map(r => r.name), ['Ilkley', 'Manchester', "Nan's"]);
  ok('a custom name keeps the real one underneath', /Penzance/.test(list[2].under), list[2].under);
  ok('the one you are on is marked', list[2].current && !list[0].current,
    JSON.stringify(list.map(r => r.current)));
  ok('every row shows its own temperature',
    /19/.test(list[0].read) && /11/.test(list[1].read) && /24/.test(list[2].read),
    list.map(r => r.name + '=' + r.read).join(', '));

  /* Switching is the thing people do daily, so it has to be one tap and it
     has to bring the whole screen with it. */
  await page.click('#placeList .place-row:nth-child(2) .place-go');
  await page.waitForTimeout(300);
  const switched = await page.evaluate(() => ({
    header: document.getElementById('placeName').textContent,
    temp: document.getElementById('nowTemp').textContent,
    shout: document.getElementById('shout').textContent,
    days: document.querySelectorAll('.daylist .day').length,
    hours: document.querySelectorAll('.hr').length,
    tomorrow: document.getElementById('tomHigh').textContent,
    sheetShut: !document.getElementById('placeSheet').open
  }));
  eq('switching changes the header', switched.header, 'Manchester');
  eq('and the temperature', switched.temp, '11');
  ok('and the headline is for the new place', switched.shout.length > 5, switched.shout);
  eq('the fifteen days come with it', switched.days, 15);
  eq('so do the hours', switched.hours, 24);
  ok('and tomorrow', switched.tomorrow !== '—', switched.tomorrow);
  ok('the sheet gets out of the way', switched.sheetShut);

  /* Everything must survive a restart — this is the whole point of saving. */
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])');
  const afterReload = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    return {
      header: document.getElementById('placeName').textContent,
      count: s.places.length,
      names: s.places.map(p => p.label || p.name),
      cached: Object.keys(s.caches).length
    };
  });
  eq('the places survive a restart', afterReload.count, 3);
  eq('with their names', afterReload.names, ['Ilkley', 'Manchester', "Nan's"]);
  eq('and the app opens where you left off', afterReload.header, 'Manchester');
  eq('each place has its own cached forecast', afterReload.cached, 3);

  /* Rename, reorder, default, delete — all behind Edit. */
  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.click('#managePlacesBtn');
  await page.waitForTimeout(100);

  await page.click('#placeList .place-row:nth-child(1) .place-tool[aria-label^="Rename"]');
  await page.waitForSelector('#renameSheet[open]');
  await page.fill('#renameInput', 'Home');
  await page.click('#renameForm button[type="submit"]');
  await page.waitForTimeout(150);
  list = await rows();
  eq('renaming shows the new name', list[0].name, 'Home');
  ok('and keeps the real place underneath', /Ilkley/.test(list[0].under), list[0].under);

  await page.click('#placeList .place-row:nth-child(3) .place-tool[aria-label^="Move"][aria-label$="up"]');
  await page.waitForTimeout(150);
  list = await rows();
  eq('reordering moves it up', list.map(r => r.name), ['Home', "Nan's", 'Manchester']);

  await page.click('#placeList .place-row:nth-child(1) .place-tool[aria-label^="Always open"]');
  await page.waitForTimeout(150);
  const pinned = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    return { startup: s.startup, hint: document.getElementById('startupHint').textContent };
  });
  ok('a default can be pinned', !!pinned.startup);
  ok('and the sheet says which', /Home/.test(pinned.hint), pinned.hint);

  /* A pinned default beats "where I was last" on the next launch. */
  await page.click('#placeList .place-row:nth-child(3) .place-go');
  await page.waitForTimeout(250);
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])');
  eq('and it opens there next time, not where you were',
    await page.textContent('#placeName'), 'Home');

  /* Deleting takes the place and its forecast, and never leaves the app
     pointing at something that is gone. */
  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.click('#managePlacesBtn');
  await page.waitForTimeout(100);
  page.once('dialog', d => d.accept());
  await page.click('#placeList .place-row:nth-child(2) .place-tool[aria-label^="Remove"]');
  await page.waitForTimeout(200);
  const afterDelete = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    return { names: s.places.map(p => p.label || p.name), cached: Object.keys(s.caches).length,
      selectedExists: s.places.some(p => p.id === s.selected) };
  });
  eq('deleting removes the row', afterDelete.names, ['Home', 'Manchester']);
  eq('and its cached forecast with it', afterDelete.cached, 2);
  ok('and never leaves a dangling selection', afterDelete.selectedExists);

  /* Saving the same place twice is a mistake the app should absorb quietly
     rather than a second identical row for the user to tidy up. */
  await page.click('#placeSheet [data-close]');
  await addTown('Manchester');
  const deduped = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    return { count: s.places.length, header: document.getElementById('placeName').textContent };
  });
  eq('adding somewhere twice does not duplicate it', deduped.count, 2);
  eq('it just goes there', deduped.header, 'Manchester');

  /* Offline: switching still works, because each place has its own copy. */
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => route.abort());
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])');
  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.waitForTimeout(150);
  const offlineRows = await rows();
  ok('the saved places still show their weather with no signal',
    /19/.test(offlineRows[0].read) && /11/.test(offlineRows[1].read),
    offlineRows.map(r => r.name + '=' + r.read).join(', '));
  await page.click('#placeList .place-row:nth-child(2) .place-go');
  await page.waitForTimeout(300);
  const offline = await page.evaluate(() => ({
    header: document.getElementById('placeName').textContent,
    temp: document.getElementById('nowTemp').textContent,
    foot: document.getElementById('footStatus').textContent,
    heroShown: !document.getElementById('hero').hidden
  }));
  eq('switching offline still works', offline.header, 'Manchester');
  eq('and shows that place cached forecast', offline.temp, '11');
  ok('the weather is drawn, not hidden', offline.heroShown);
  ok('and it says how old it is rather than pretending',
    /updated|ago|just now/i.test(offline.foot), offline.foot);

  /* ------------------------------------------- suite: switching mid-request */

  /* The critical one. Somebody taps through three places faster than the
     network answers, and the replies come back in the wrong order. A forecast
     for one place must never, ever appear under another — it is the kind of
     bug nobody reports because it just looks like the weather was wrong.

     Every response here is held until the test releases it, so the ordering
     is deliberate rather than a matter of luck. */

  console.log('\nswitching while the network is still thinking');

  const held = new Map();
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', async route => {
    const lat = Math.round(Number(new URL(route.request().url()).searchParams.get('latitude')) * 100);
    const temp = lat === 5390 ? 19 : (lat === 5348 ? 11 : 24);
    /* Park the request. The test decides when — and in what order — it lands. */
    await new Promise(release => held.set(lat, () => {
      const one = makeForecast(start, { hourAt: () => ({ t: temp, f: temp, c: 0, p: 0 }),
        dayAt: () => ({ max: temp + 1, min: temp - 6, c: 0, p: 10 }), current: { t: temp, f: temp, c: 0 } });
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(one) })
        .then(release, release);
    }));
  });

  /* Three places, no caches, so each one must go to the network. */
  await page.evaluate(() => localStorage.clear());
  await page.goto(base + 'index.html');
  await page.evaluate(() => {
    localStorage.setItem('weatherApp.v1', JSON.stringify({
      v: 2, sweary: true, asked: true, units: 'metric',
      places: [
        { id: 'pA', name: 'Ilkley', label: '', where: '', lat: 53.9, lon: -1.8 },
        { id: 'pB', name: 'Manchester', label: '', where: '', lat: 53.48, lon: -2.24 },
        { id: 'pC', name: 'Penzance', label: '', where: '', lat: 50.12, lon: -5.54 }
      ],
      selected: 'pA', startup: null, caches: {}
    }));
  });
  await page.reload();
  await page.waitForSelector('#placeName');
  await page.waitForTimeout(400);

  /* Ilkley is in the air. Switch to Manchester, then Penzance, without
     letting anything answer. */
  await page.evaluate(() => {
    const rows = () => document.querySelectorAll('#placeList .place-row .place-go');
    document.getElementById('placeBtn').click();
    return new Promise(r => setTimeout(r, 60)).then(() => rows()[1].click());
  });
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    document.getElementById('placeBtn').click();
    return new Promise(r => setTimeout(r, 60)).then(() =>
      document.querySelectorAll('#placeList .place-row .place-go')[2].click());
  });
  await page.waitForTimeout(250);

  const onPenzance = await page.textContent('#placeName');
  eq('the screen follows the taps, not the network', onPenzance, 'Penzance');
  ok('all three requests went out — no location was starved', held.size === 3,
    'in flight: ' + held.size);

  /* Now answer in the most awkward order possible: the two places the user
     has left, last one first, and the place they are actually on at the end. */
  held.get(5390)();                       /* Ilkley, long abandoned */
  await page.waitForTimeout(200);
  const afterIlkley = await page.evaluate(() => ({
    header: document.getElementById('placeName').textContent,
    temp: document.getElementById('nowTemp').textContent,
    hero: !document.getElementById('hero').hidden
  }));
  eq('a late reply for a place you left does not steal the header',
    afterIlkley.header, 'Penzance');
  ok('nor does it put its temperature on the screen', afterIlkley.temp !== '19',
    'showing ' + afterIlkley.temp);

  held.get(5348)();                       /* Manchester, also abandoned */
  await page.waitForTimeout(200);
  const afterManchester = await page.evaluate(() => ({
    header: document.getElementById('placeName').textContent,
    temp: document.getElementById('nowTemp').textContent
  }));
  eq('and neither does the second one', afterManchester.header, 'Penzance');
  ok('still not showing somebody else weather', afterManchester.temp !== '11',
    'showing ' + afterManchester.temp);

  held.get(5012)();                       /* Penzance, the one on screen */
  await page.waitForTimeout(400);
  const settled = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    return {
      header: document.getElementById('placeName').textContent,
      temp: document.getElementById('nowTemp').textContent,
      cachedA: s.caches.pA && Math.round(s.caches.pA.forecast.current.temp),
      cachedB: s.caches.pB && Math.round(s.caches.pB.forecast.current.temp),
      cachedC: s.caches.pC && Math.round(s.caches.pC.forecast.current.temp)
    };
  });
  eq('the place on screen shows its own weather', settled.temp, '24');
  eq('and it is still the place you chose', settled.header, 'Penzance');

  /* The abandoned replies were not thrown away — they went to their own
     place, which is what makes switching back instant. */
  eq('the late reply was filed under its own place', settled.cachedA, 19);
  eq('and so was the other one', settled.cachedB, 11);
  eq('and the current one under its own', settled.cachedC, 24);

  /* Switching back is now instant and correct, from cache. */
  await page.evaluate(() => {
    document.getElementById('placeBtn').click();
    return new Promise(r => setTimeout(r, 60)).then(() =>
      document.querySelectorAll('#placeList .place-row .place-go')[1].click());
  });
  await page.waitForTimeout(300);
  const backToManchester = await page.evaluate(() => ({
    header: document.getElementById('placeName').textContent,
    temp: document.getElementById('nowTemp').textContent
  }));
  eq('switching back shows the right place', backToManchester.header, 'Manchester');
  eq('with the right weather', backToManchester.temp, '11');

  /* A failure for one place must not put an error over another that is fine. */
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => {
    const lat = Math.round(Number(new URL(route.request().url()).searchParams.get('latitude')) * 100);
    if (lat === 5390) return route.abort();
    const one = makeForecast(start, { hourAt: () => ({ t: 11, f: 11, c: 0, p: 0 }),
      dayAt: () => ({ max: 12, min: 5, c: 0, p: 10 }), current: { t: 11, f: 11, c: 0 } });
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(one) });
  });
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    s.caches.pA.forecast.fetchedAt -= 7200;   /* Ilkley is stale and will fail */
    localStorage.setItem('weatherApp.v1', JSON.stringify(s));
  });
  await page.evaluate(() => {
    document.getElementById('placeBtn').click();
    return new Promise(r => setTimeout(r, 60)).then(() =>
      document.querySelectorAll('#placeList .place-row .place-go')[0].click());
  });
  await page.waitForTimeout(500);
  const oneFailed = await page.evaluate(() => ({
    header: document.getElementById('placeName').textContent,
    temp: document.getElementById('nowTemp').textContent,
    hero: !document.getElementById('hero').hidden,
    trouble: !document.getElementById('trouble').hidden
  }));
  eq('a place whose refresh fails still shows its saved forecast', oneFailed.temp, '19');
  ok('and is not replaced by an error card', oneFailed.hero && !oneFailed.trouble,
    JSON.stringify(oneFailed));

  await page.evaluate(() => {
    document.getElementById('placeBtn').click();
    return new Promise(r => setTimeout(r, 60)).then(() =>
      document.querySelectorAll('#placeList .place-row .place-go')[1].click());
  });
  await page.waitForTimeout(400);
  const otherStillFine = await page.evaluate(() => ({
    temp: document.getElementById('nowTemp').textContent,
    trouble: !document.getElementById('trouble').hidden
  }));
  eq('and the one that works is unaffected by the one that does not',
    otherStillFine.temp, '11');
  ok('with no error carried across to it', !otherStillFine.trouble);

  /* ------------------------------------------ suite: locations at the edges */

  /* The awkward counts and the awkward deletions. None of these are things
     people do often; all of them are things that leave the app pointing at
     nothing if they are got wrong. */

  console.log('\nlocations, at the edges');

  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => {
    const url = new URL(route.request().url());
    const lat = Math.round(Number(url.searchParams.get('latitude')) * 100);
    const temp = lat === 5390 ? 19 : (lat === 5348 ? 11 : 24);
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify(makeForecast(start, { hourAt: () => ({ t: temp, f: temp, c: 0, p: 0 }),
        dayAt: () => ({ max: temp + 1, min: temp - 6, c: 0, p: 10 }), current: { t: temp, f: temp, c: 0 } })) });
  });

  /* Nowhere saved at all: the app has to ask rather than show an empty sky. */
  await page.evaluate(() => localStorage.clear());
  await page.goto(base + 'index.html');
  await page.waitForSelector('#setup:not([hidden])');
  const none = await page.evaluate(() => ({
    setup: !document.getElementById('setup').hidden,
    hero: !document.getElementById('hero').hidden
  }));
  ok('with nowhere saved the app asks for somewhere', none.setup);
  ok('and does not draw a forecast it has not got', !none.hero);

  /* One place, and you delete it. The app must go back to asking, not sit on
     a screen with no location behind it. */
  await addTown('Ilkley');
  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.click('#managePlacesBtn');
  await page.waitForTimeout(100);
  page.once('dialog', d => d.accept());
  await page.click('#placeList .place-row:nth-child(1) .place-tool[aria-label^="Remove"]');
  await page.waitForTimeout(250);
  const emptied = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    return { places: s.places.length, selected: s.selected, caches: Object.keys(s.caches).length,
      setup: !document.getElementById('setup').hidden,
      empty: !document.getElementById('placeEmpty').hidden };
  });
  eq('deleting the only place empties the list', emptied.places, 0);
  eq('nothing is left selected', emptied.selected, null);
  eq('and no forecast is kept for it', emptied.caches, 0);
  ok('the app goes back to asking where you are', emptied.setup);
  ok('and the list says so rather than showing nothing', emptied.empty);

  /* Deleting the place you are looking at right now. */
  await page.click('#placeSheet [data-close]');
  await page.reload();
  await page.waitForSelector('#setup:not([hidden])');
  await addTown('Ilkley');
  await addTown('Manchester');
  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.click('#managePlacesBtn');
  await page.waitForTimeout(100);
  page.once('dialog', d => d.accept());
  /* Manchester was added last, so it is the one on screen. */
  await page.click('#placeList .place-row:nth-child(2) .place-tool[aria-label^="Remove"]');
  await page.waitForTimeout(400);
  const deletedCurrent = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    return { header: document.getElementById('placeName').textContent,
      temp: document.getElementById('nowTemp').textContent,
      selected: s.selected === s.places[0].id, hero: !document.getElementById('hero').hidden };
  });
  eq('deleting the place you are on moves you to another', deletedCurrent.header, 'Ilkley');
  eq('showing that place own weather, not the deleted one', deletedCurrent.temp, '19');
  ok('and the selection follows', deletedCurrent.selected);
  ok('the screen keeps working throughout', deletedCurrent.hero);

  /* Deleting the pinned default. The pin has to go with it — a startup
     pointing at a place that no longer exists is a launch into nothing. */
  await page.click('#placeSheet [data-close]');
  await page.waitForTimeout(100);
  await addTown('Penzance');
  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.click('#managePlacesBtn');
  await page.waitForTimeout(100);
  await page.click('#placeList .place-row:nth-child(2) .place-tool[aria-label^="Always open"]');
  await page.waitForTimeout(150);
  ok('a default is pinned to start with',
    await page.evaluate(() => !!JSON.parse(localStorage.getItem('weatherApp.v1')).startup));
  page.once('dialog', d => d.accept());
  await page.click('#placeList .place-row:nth-child(2) .place-tool[aria-label^="Remove"]');
  await page.waitForTimeout(250);
  const deletedDefault = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    return { startup: s.startup, dangling: s.startup && !s.places.some(p => p.id === s.startup),
      hint: document.getElementById('startupHint').textContent };
  });
  eq('deleting the default unpins it', deletedDefault.startup, null);
  ok('rather than leaving the app opening on nothing', !deletedDefault.dangling);
  ok('and the hint goes back to where you were last',
    /last/i.test(deletedDefault.hint), deletedDefault.hint);

  /* The same coordinates under a different name. One place, renamed — not a
     second row showing identical weather. */
  await page.click('#placeSheet [data-close]');
  await page.waitForTimeout(100);
  await addTown('Ilkley', 'Home');
  const sameSpot = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    return { count: s.places.length, names: s.places.map(p => p.label || p.name),
      header: document.getElementById('placeName').textContent };
  });
  eq('the same coordinates twice stay one place', sameSpot.count, 1);
  eq('and take the name you gave them', sameSpot.names, ['Home']);
  eq('and that is where you end up', sameSpot.header, 'Home');

  /* Edit mode on the narrowest phone in circulation. Five tools used to share
     the name's line here, which left about seven characters of it: "Newca…"
     and "Llanfai…" are not a list anyone can choose from. */
  await page.setViewportSize({ width: 320, height: 720 });
  await addTown('Manchester');
  await addTown('Penzance', 'Somewhere with a very long name indeed');
  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.waitForTimeout(150);
  /* How much room the name has when the list is just a list. Edit mode must
     not take any of it away. */
  const roomNormally = await page.evaluate(
    () => document.querySelector('#placeList .place-id b').clientWidth);
  await page.click('#managePlacesBtn');
  await page.waitForTimeout(200);
  const narrow = await page.evaluate(() => {
    const names = [...document.querySelectorAll('#placeList .place-id b')];
    const tools = [...document.querySelectorAll('#placeList .place-tool')];
    const sheet = document.querySelector('#placeSheet .sheet-in');
    const clipped = n => n.scrollWidth > n.clientWidth + 1;
    return {
      /* Real town names, which have to fit. */
      clipped: names.filter(n => n.textContent.length <= 20 && clipped(n)).map(n => n.textContent),
      room: names[0].clientWidth,
      /* Something nobody can fit is ellipsised, but the row still says where
         it really is on the line underneath. */
      longOne: (() => {
        const row = names.find(n => n.textContent.length > 20);
        return row && row.closest('.place-row').querySelector('.place-where').textContent;
      })(),
      small: tools.filter(t => { const b = t.getBoundingClientRect(); return b.width < 40 || b.height < 40; }).length,
      tools: tools.length,
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      scrolls: sheet.scrollHeight > 0
    };
  });
  eq('at 320px Edit still shows real place names in full', narrow.clipped, []);
  ok('the name gets the whole row rather than what the tools leave it',
    narrow.room >= roomNormally, narrow.room + 'px in Edit vs ' + roomNormally + 'px out of it');
  ok('a name too long for any phone still says where it really is',
    /Penzance/.test(narrow.longOne || ''), String(narrow.longOne));
  ok('the tools are all still there', narrow.tools >= 15, String(narrow.tools));
  eq('and every one of them is a real target', narrow.small, 0);
  eq('nothing pushes the page sideways', narrow.sideways, 0);
  ok('the sheet scrolls rather than hiding the buttons', narrow.scrolls);
  await page.click('#placeSheet [data-close]');
  await page.setViewportSize({ width: 430, height: 900 });

  /* ------------------------------------------------ suite: one at a time */

  /* Saving five places must not mean five requests every time the app opens.
     The list is drawn from what is already on the phone, and only the place
     you are actually looking at is ever askedFor about. */

  console.log('\nonly the place you are looking at');

  let askedFor = [];
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => {
    const url = new URL(route.request().url());
    const lat = Math.round(Number(url.searchParams.get('latitude')) * 100);
    askedFor.push(lat);
    const temp = lat === 5390 ? 19 : (lat === 5348 ? 11 : 24);
    route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify(makeForecast(start, { hourAt: () => ({ t: temp, f: temp, c: 0, p: 0 }),
        dayAt: () => ({ max: temp + 1, min: temp - 6, c: 0, p: 10 }), current: { t: temp, f: temp, c: 0 } })) });
  });

  await page.evaluate(() => localStorage.clear());
  await page.goto(base + 'index.html');
  await page.waitForSelector('#setup:not([hidden])');
  await addTown('Ilkley');
  await addTown('Manchester');
  await addTown('Penzance');
  await page.click('#placeSheet [data-close]').catch(() => {});

  /* Every place now has a fresh forecast. Reload with all three saved. */
  askedFor = [];
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])');
  await page.waitForTimeout(500);
  eq('opening the app with three places saved asks about none of them',
    askedFor.length, 0);

  /* Opening the list is a read of what is already there. */
  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.waitForTimeout(400);
  const listRows = await page.$$eval('#placeList .place-row', els => els.length);
  eq('the list still shows all three', listRows, 3);
  eq('and drew them without asking the network anything', askedFor.length, 0);

  /* Now age one place out. Only that one should be askedFor about. */
  await page.click('#placeSheet [data-close]');
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    Object.keys(s.caches).forEach(id => {
      s.caches[id].forecast.fetchedAt -= 4 * 3600;
    });
    localStorage.setItem('weatherApp.v1', JSON.stringify(s));
  });
  askedFor = [];
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])');
  await page.waitForTimeout(600);
  eq('with every copy stale it still asks about exactly one place',
    askedFor.length, 1);
  eq('and that one is the place on the screen', askedFor[0], 5012);

  /* Switching asks about the place you switched to, and nothing else. */
  askedFor = [];
  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.click('#placeList .place-row:nth-child(1) .place-go');
  await page.waitForTimeout(600);
  eq('switching asks about one place', askedFor.length, 1);
  eq('the one you switched to', askedFor[0], 5390);

  /* A reply that lands after you have deleted the place it was for. The
     forecast must not be filed under a place the user has removed. */
  await page.evaluate(() => localStorage.clear());
  await page.goto(base + 'index.html');
  await page.waitForSelector('#setup:not([hidden])');
  await addTown('Ilkley');
  await addTown('Manchester');

  const lateHeld = new Map();
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => {
    const url = new URL(route.request().url());
    const lat = Math.round(Number(url.searchParams.get('latitude')) * 100);
    const temp = lat === 5390 ? 19 : 11;
    lateHeld.set(lat, () => route.fulfill({ status: 200, contentType: 'application/json',
      body: JSON.stringify(makeForecast(start, { hourAt: () => ({ t: temp, f: temp, c: 0, p: 0 }),
        dayAt: () => ({ max: temp + 1, min: temp - 6, c: 0, p: 10 }), current: { t: temp, f: temp, c: 0 } })) }));
  });

  /* Select Ilkley, throw away every cached copy, and reload: the app asks for
     Ilkley's forecast on startup and the route above holds the answer. Then
     Ilkley is deleted while that request is still in the air. */
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    s.selected = s.places[0].id;
    s.caches = {};
    localStorage.setItem('weatherApp.v1', JSON.stringify(s));
  });
  await page.goto(base + 'index.html');
  await page.waitForTimeout(400);

  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.click('#managePlacesBtn');
  await page.waitForTimeout(100);
  page.once('dialog', d => d.accept());
  await page.click('#placeList .place-row:nth-child(1) .place-tool[aria-label^="Remove"]');
  await page.waitForTimeout(200);
  for (const release of lateHeld.values()) release();
  await page.waitForTimeout(500);

  const afterLate = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    return { places: s.places.map(p => p.name), ghosts: Object.keys(s.caches)
      .filter(id => !s.places.some(p => p.id === id)) };
  });
  eq('the deleted place stays deleted', afterLate.places, ['Manchester']);
  eq('and its late forecast is not quietly filed away', afterLate.ghosts, []);

  /* An existing user's saved town has to survive the upgrade to multiple
     places. This is the exact shape the previous version left behind. */
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stub) });
  });
  await page.evaluate(() => localStorage.clear());
  await page.goto(base + 'index.html');
  await page.evaluate(() => localStorage.setItem('weatherApp.v1', JSON.stringify({
    v: 1,
    place: { name: 'Ilkley', where: 'England', lat: 53.9, lon: -1.8 },
    units: 'imperial', ampm: true, sweary: false, animate: false, badge: false, asked: true,
    cache: null, previous: null
  })));
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])', { timeout: 5000 });
  const migrated = await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    return {
      header: document.getElementById('placeName').textContent,
      count: s.places.length,
      selected: !!s.places.find(p => p.id === s.selected),
      units: s.units, ampm: s.ampm, sweary: s.sweary, asked: s.asked,
      gone: s.place === undefined
    };
  });
  eq('an old single-place install keeps its town', migrated.header, 'Ilkley');
  eq('as the first saved location', migrated.count, 1);
  ok('and it is selected', migrated.selected);
  ok('every other setting comes across too',
    migrated.units === 'imperial' && migrated.ampm === true && migrated.sweary === false &&
    migrated.asked === true, JSON.stringify(migrated));
  ok('and the old single-place field is not left lying about', migrated.gone);

  /* Put the settings back for the suites that follow. */
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    s.units = 'metric'; s.ampm = false; s.sweary = true; s.animate = true; s.badge = true;
    localStorage.setItem('weatherApp.v1', JSON.stringify(s));
  });
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])', { timeout: 5000 });

  /* ------------------------------------ suite: a storm belongs to one place */

  /* Storm Watch is computed from the forecast the location already has,
     which is what makes it right per location without a second cache to keep
     straight. This suite proves the consequence: three places with three
     different skies, and the card on screen always describes the one whose
     name is in the header — including when the replies come back in the
     wrong order, and including with no signal at all. */

  console.log('\na storm belongs to one place');

  const stormSkies = {
    5390: { hourAt: () => ({ t: 17, c: 95, p: 95, mm: 7, w: 25, g: 55, cape: 1800 }), cur: 95 },
    5348: { hourAt: () => ({ t: 16, c: 1, p: 5, mm: 0, w: 10, g: 15, cape: 20 }), cur: 1 },
    5012: { hourAt: () => ({ t: 12, c: 3, p: 20, mm: 0, w: 45, g: 75, cape: 30 }), cur: 3 }
  };
  const stormHeld = new Map();
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => {
    const lat = Math.round(Number(new URL(route.request().url()).searchParams.get('latitude')) * 100);
    const json = makeForecast(start, stormSkies[lat] || stormSkies[5348]);
    json.current.weather_code = (stormSkies[lat] || stormSkies[5348]).cur;
    const send = () => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(json) });
    if (stormHeld.has('hold')) stormHeld.set(lat, send); else send();
  });

  await page.evaluate(() => localStorage.clear());
  await page.goto(base + 'index.html');
  await page.waitForSelector('#setup:not([hidden])');
  await addTown('Ilkley');        /* thunder overhead */
  await addTown('Manchester');    /* nothing at all */
  await addTown('Penzance');      /* gales, no thunder */

  const stormAt = () => page.evaluate(() => ({
    place: document.getElementById('placeName').textContent,
    badge: document.getElementById('stormStatus').textContent,
    classes: document.getElementById('stormCard').className,
    causes: [...document.querySelectorAll('#stormCauses li')].map(li => li.textContent).join(' ')
  }));

  async function goTo(nth) {
    await page.click('#placeBtn');
    await page.waitForSelector('#placeSheet[open]');
    await page.click('#placeList .place-row:nth-child(' + nth + ') .place-go');
    await page.waitForTimeout(350);
    return stormAt();
  }

  const atPenzance = await stormAt();
  eq('the last place added is the one on screen', atPenzance.place, 'Penzance');
  eq('and it shows its own gales', atPenzance.badge, 'STORM WATCH');
  ok('named as wind, not thunder', !/thunder/i.test(atPenzance.causes), atPenzance.causes);

  const atIlkley = await goTo(1);
  eq('switching moves the header', atIlkley.place, 'Ilkley');
  eq('and the storm card with it', atIlkley.badge, 'STORM NOW');
  ok('with its own thunder named', /thunder/i.test(atIlkley.causes), atIlkley.causes);

  const atManchester = await goTo(2);
  eq('a calm place shows calm', atManchester.place, 'Manchester');
  eq('not the storm from the place before it', atManchester.badge, 'ALL CLEAR');
  eq('and lists nothing', atManchester.causes, '');

  /* The race. Three requests in the air, answered in the wrong order, with
     the place you are actually looking at answered last. */
  stormHeld.set('hold', true);
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    s.caches = {};
    localStorage.setItem('weatherApp.v1', JSON.stringify(s));
  });
  await page.reload();
  await page.waitForTimeout(250);
  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.click('#placeList .place-row:nth-child(1) .place-go');   /* Ilkley */
  await page.waitForTimeout(150);
  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.click('#placeList .place-row:nth-child(2) .place-go');   /* Manchester, calm */
  await page.waitForTimeout(200);

  /* Release the places we left first, the one on screen last. */
  stormHeld.delete('hold');
  [5012, 5390, 5348].forEach(lat => { const send = stormHeld.get(lat); if (send) send(); });
  await page.waitForTimeout(600);

  const afterRace = await stormAt();
  eq('after a scramble the header still says Manchester', afterRace.place, 'Manchester');
  eq('and the storm card is still Manchester own', afterRace.badge, 'ALL CLEAR');
  ok('no thunder from the place we left has leaked in',
    !/thunder|hail/i.test(afterRace.causes) && !/storm--now|storm--warning/.test(afterRace.classes),
    afterRace.badge + ' / ' + afterRace.classes + ' / ' + afterRace.causes);

  /* Offline: each place keeps its own storm, because each keeps its own
     forecast and the storm is read from it. */
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => route.abort());
  await page.reload();
  await page.waitForSelector('#stormCard:not([hidden])');
  const offlineManchester = await stormAt();
  const offlineIlkley = await goTo(1);
  eq('with no signal the cached calm is still calm', offlineManchester.badge, 'ALL CLEAR');
  eq('and switching offline brings the other place storm', offlineIlkley.badge, 'STORM NOW');
  eq('under the right name', offlineIlkley.place, 'Ilkley');

  /* Deleting a place takes its storm with it rather than leaving it on
     screen under whatever is selected next. */
  await page.click('#placeBtn');
  await page.waitForSelector('#placeSheet[open]');
  await page.click('#managePlacesBtn');
  await page.waitForTimeout(100);
  page.once('dialog', d => d.accept());
  await page.click('#placeList .place-row:nth-child(1) .place-tool[aria-label^="Remove"]');
  await page.waitForTimeout(350);
  const afterDeleteStorm = await stormAt();
  ok('deleting the stormy place leaves the next one own weather',
    afterDeleteStorm.place !== 'Ilkley' && afterDeleteStorm.badge !== 'STORM NOW',
    afterDeleteStorm.place + ' / ' + afterDeleteStorm.badge);

  /* Put the sky back for the suites that follow. */
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stub) });
  });
  await page.evaluate(() => localStorage.clear());
  await page.goto(base + 'index.html');

  /* --------------------------------------------- suite: asking for location */

  /* The rule this suite exists to hold: the operating system's permission
     prompt is never the first thing a user sees. The app explains itself, in
     its own words, and only then asks. */

  console.log('\nasking for location');
  await page.evaluate(() => localStorage.clear());
  await page.goto(base + 'index.html');
  await page.waitForSelector('#setup:not([hidden])');

  /* geolocation is recorded rather than answered, so the test can see whether
     the app reached for it and when. It has to go on with defineProperty:
     navigator.geolocation is a getter on the prototype, so a plain assignment
     fails silently and the test ends up quietly measuring the real one. */
  await page.addInitScript(() => {
    window.__geo = 0;
    window.__geoAnswer = null;
    const fake = {
      getCurrentPosition: function (ok, no) {
        window.__geo++;
        if (window.__geoAnswer) window.__geoAnswer(ok, no);
      }
    };
    Object.defineProperty(navigator, 'geolocation', { configurable: true, get: () => fake });
  });
  await page.reload();
  await page.waitForSelector('#setup:not([hidden])');

  await page.click('#useHereBtn');
  await page.waitForTimeout(120);
  const asked = await page.evaluate(() => ({
    open: document.getElementById('askSheet').hasAttribute('open'),
    calls: window.__geo,
    title: document.getElementById('askTitle').textContent,
    body: document.querySelector('.ask').textContent
  }));
  ok('the explainer opens first', asked.open);
  eq('and the phone has not been asked anything yet', asked.calls, 0);
  ok('it says what the location is for', /forecast where you are/i.test(asked.body), asked.body.slice(0, 80));
  ok('it says the coordinates are rounded', /rounded/i.test(asked.body));
  ok('it says no is a real answer', /works exactly the same|search for a town/i.test(asked.body));
  ok('it has a title worth reading', asked.title.length > 8, asked.title);
  ok('and the privacy policy is one tap away',
    await page.$eval('.ask a[href="privacy.html"]', a => !!a).catch(() => false));

  /* Backing out asks nothing and breaks nothing. */
  await page.click('.ask [data-close]');
  await page.waitForTimeout(80);
  const backedOut = await page.evaluate(() => ({
    open: document.getElementById('askSheet').hasAttribute('open'),
    calls: window.__geo,
    setup: !document.getElementById('setup').hidden
  }));
  ok('"not now" closes it', !backedOut.open);
  eq('and still nothing was asked of the phone', backedOut.calls, 0);
  ok('the app is exactly where it was', backedOut.setup);

  /* Saying yes is what raises the real prompt — and only then. */
  await page.click('#useHereBtn');
  await page.waitForTimeout(80);
  await page.click('#askYesBtn');
  await page.waitForTimeout(120);
  const agreed = await page.evaluate(() => ({
    calls: window.__geo,
    out: document.getElementById('setupOut').textContent
  }));
  eq('agreeing asks the phone, once', agreed.calls, 1);
  ok('and says what it is doing while it waits', /asking/i.test(agreed.out), agreed.out);

  /* Second time round it goes straight there: an explanation shown twice is
     not an explanation, it is nagging. */
  await page.click('#useHereBtn');
  await page.waitForTimeout(120);
  const again = await page.evaluate(() => ({
    open: document.getElementById('askSheet').hasAttribute('open'),
    calls: window.__geo
  }));
  ok('the second time it does not explain itself again', !again.open);
  eq('it just asks', again.calls, 2);

  /* A refusal has to leave a usable app behind, not a dead end. */
  await page.evaluate(() => localStorage.clear());
  await page.goto(base + 'index.html');
  await page.waitForSelector('#setup:not([hidden])');
  await page.evaluate(() => { window.__geoAnswer = (ok2, no) => no({ code: 1, message: 'denied' }); });
  await page.click('#useHereBtn');
  await page.waitForTimeout(80);
  await page.click('#askYesBtn');
  await page.waitForTimeout(200);
  const refused = await page.evaluate(() => ({
    out: document.getElementById('setupOut').textContent,
    canSearch: !document.getElementById('searchPlaceBtn').disabled
  }));
  ok('a refusal is answered without sulking', /that is fine|search for a town/i.test(refused.out), refused.out);
  ok('and the town search is still right there', refused.canSearch);

  /* ------------------------------------------------ suite: the native bridge */

  /* The bridge ships in the web app as well as the phone apps, so the thing
     worth proving here is that it stays out of the way: on a browser it must
     report itself as web and leave every route exactly as it was. */

  console.log('\nthe native bridge, on the web');
  const bridge = await page.evaluate(() => ({
    exists: !!window.Native,
    is: window.Native.is,
    platform: window.Native.platform,
    canShare: window.Native.canShare(),
    resume: window.Native.onResume(function () {}),
    ready: (function () { try { window.Native.ready(); return 'quiet'; } catch (e) { return String(e); } })(),
    back: (function () { try { window.Native.onBack(function () {}); return 'quiet'; } catch (e) { return String(e); } })()
  }));
  ok('the bridge is there', bridge.exists);
  eq('and knows it is not on a phone', bridge.is, false);
  eq('it names the platform honestly', bridge.platform, 'web');
  eq('the chrome calls do nothing at all', bridge.ready, 'quiet');
  eq('so does the back button', bridge.back, 'quiet');
  eq('and there is no native resume to listen to', bridge.resume, false);
  ok('sharing falls back to whatever the browser has',
    bridge.canShare === !!(await page.evaluate(() => !!navigator.share)));

  /* A web page must never be handed a native share. */
  const nativeShare = await page.evaluate(() =>
    window.Native.share('x', null, 'x.png').then(() => 'shared', e => 'refused: ' + (e && e.message)));
  ok('and a native share is refused rather than faked', /refused/.test(nativeShare), nativeShare);

  /* The service worker is a website's way of staying on a phone. The phone
     apps already are on the phone, so it must not be registered there. */
  const swGuard = await page.evaluate(() => {
    const src = document.querySelector('script[src^="app.js"]').src;
    return fetch(src).then(r => r.text()).then(t => /if \(!N\.is && 'serviceWorker' in navigator\)/.test(t));
  });
  ok('and the worker is registered on the web only', swGuard);

  /* Put a working app back on screen for the suites that follow, which expect
     a place and a fresh forecast rather than the first-run card. */
  await page.evaluate(() => localStorage.clear());
  await page.goto(base + 'index.html');
  await page.evaluate(() => localStorage.setItem('weatherApp.v1', JSON.stringify({
    place: { name: 'Ilkley', where: 'England', lat: 53.9, lon: -1.8 }, sweary: true
  })));
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])', { timeout: 5000 });

  /* ------------------------------------------------------- suite: the icon badge */

  console.log('\nthe number on the icon');
  const badge = await page.evaluate(async () => {
    /* Headless Chromium has no badge API, so it is stubbed and the calls
       recorded — what matters is which call the app decides to make. */
    const calls = [];
    navigator.setAppBadge = n => { calls.push(['set', n]); return Promise.resolve(); };
    navigator.clearAppBadge = () => { calls.push(['clear']); return Promise.resolve(); };

    const store = () => JSON.parse(localStorage.getItem('weatherApp.v1'));
    const put = s => localStorage.setItem('weatherApp.v1', JSON.stringify(s));
    const out = {};

    const reload = async () => {
      calls.length = 0;
      location.reload();
      await new Promise(r => setTimeout(r, 10));
    };

    /* The app is already loaded with a fresh forecast: opening it should have
       put the temperature on the icon. */
    document.getElementById('settingsBtn').click();
    document.getElementById('settingsSheet').close();
    out.hint = document.getElementById('badgeState').textContent;
    out.on = document.getElementById('badgeOn').checked;

    /* Toggling it off clears rather than leaving the last number sitting there. */
    calls.length = 0;
    document.querySelector('.check:has(#badgeOn)').click();
    out.afterOff = calls.slice();
    document.querySelector('.check:has(#badgeOn)').click();
    out.afterOn = calls.slice(-1);
    return out;
  });

  ok('the badge is on by default', badge.on);
  ok('and it explains what it can and cannot do', /minus|count/i.test(badge.hint), badge.hint);
  eq('switching it off clears the icon', badge.afterOff, [['clear']]);
  ok('switching it back on puts a number there', badge.afterOn[0][0] === 'set' && typeof badge.afterOn[0][1] === 'number',
    JSON.stringify(badge.afterOn));

  /* The two honesty rules: nothing stale, and nothing below zero. The badge
     API is stubbed before the page's own scripts run, so the reload keeps it. */
  await page.addInitScript(() => {
    window.__badge = [];
    navigator.setAppBadge = n => { window.__badge.push(['set', n]); return Promise.resolve(); };
    navigator.clearAppBadge = () => { window.__badge.push(['clear']); return Promise.resolve(); };
  });

  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    s.badge = true;
    s.caches[s.selected].forecast.fetchedAt -= 4 * 3600;   /* four hours old */
    localStorage.setItem('weatherApp.v1', JSON.stringify(s));
  });
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => route.abort());
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])', { timeout: 5000 });
  await page.waitForTimeout(300);
  const staleBadge = await page.evaluate(() => window.__badge);
  ok('a forecast four hours old gets no badge at all',
    staleBadge.length > 0 && staleBadge.every(c => c[0] === 'clear'), JSON.stringify(staleBadge));

  /* Below zero: the screen shows minus three, the icon shows nothing. */
  await context.unroute('https://api.open-meteo.com/**');
  const freezingStub = JSON.parse(JSON.stringify(stub));
  freezingStub.current.temperature_2m = -3;
  freezingStub.current.apparent_temperature = -6;
  await context.route('https://api.open-meteo.com/**', route => {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(freezingStub) });
  });
  await page.evaluate(() => localStorage.removeItem('weatherApp.v1'));
  await page.goto(base + 'index.html');
  await page.evaluate(() => localStorage.setItem('weatherApp.v1', JSON.stringify({
    place: { name: 'Ilkley', lat: 53.9, lon: -1.8 }, sweary: true, badge: true
  })));
  await page.reload();
  await page.waitForSelector('#hero:not([hidden])', { timeout: 5000 });
  await page.waitForTimeout(300);
  const belowZero = await page.evaluate(() => ({
    calls: window.__badge,
    temp: document.getElementById('nowTemp').textContent
  }));
  eq('the screen still shows the real temperature', belowZero.temp, '-3');
  ok('but the icon carries nothing rather than a wrong number',
    belowZero.calls.length > 0 && belowZero.calls.every(c => c[0] === 'clear'), JSON.stringify(belowZero.calls));

  /* And a normal forecast puts the actual number there. The saved freezing
     forecast is dropped first, otherwise the app is quite right not to go
     back to the network for one it fetched seconds ago. */
  await context.unroute('https://api.open-meteo.com/**');
  await context.route('https://api.open-meteo.com/**', route => {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stub) });
  });
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('weatherApp.v1'));
    s.caches = {};
    localStorage.setItem('weatherApp.v1', JSON.stringify(s));
  });
  await page.reload();
  await page.waitForFunction(() => document.getElementById('nowTemp').textContent === '19', null, { timeout: 5000 });
  await page.waitForTimeout(200);
  const warmBadge = await page.evaluate(() => window.__badge.filter(c => c[0] === 'set'));
  ok('a fresh, above-zero forecast puts the temperature on the icon',
    warmBadge.length > 0 && warmBadge[warmBadge.length - 1][1] === 19, JSON.stringify(warmBadge));

  /* -------------------------------------------------- suite: the worker itself */

  console.log('\nthe service worker');
  const swCtx = await browser.newContext();
  const swErrors = [];
  await swCtx.route('https://api.open-meteo.com/**', route => {
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(stub) });
  });
  const swPage = await swCtx.newPage();
  swPage.on('pageerror', e => swErrors.push(e.message));
  await swPage.goto(base + 'index.html');
  const swState = await swPage.evaluate(() =>
    navigator.serviceWorker.ready.then(reg => ({
      active: !!reg.active,
      /* nothing in this app should be asking to run in the background */
      periodic: !!reg.periodicSync
    })).catch(e => ({ error: String(e) })));
  ok('the worker registers and activates', swState.active === true, JSON.stringify(swState));
  ok('nothing threw while it did', swErrors.length === 0, swErrors.join(' | '));
  await swCtx.close();

  /* --------------------------------------------------------------- console */

  console.log('\nconsole');
  const real = errors.filter(e => !/net::ERR_FAILED/.test(e));
  ok('no console errors anywhere in that', real.length === 0, real.join(' | '));

  await browser.close();
  server.close();

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  if (failures.length) { console.log('\nfailures:\n - ' + failures.join('\n - ')); process.exit(1); }
}

main().catch(e => { console.error(e); process.exit(1); });
