#!/usr/bin/env node
/**
 * Start Telly the easy way: what "Start Telly.bat" runs on a double-click.
 *
 * It does, in order, everything RUNNING.md used to ask for by hand:
 *
 *   1. listens on the home network (0.0.0.0) on port 8080, plain http, unless
 *      TELLY_PORT / TELLY_HOST say otherwise;
 *   2. on the very first run, when the server has no administrator yet, asks
 *      for a username and password and creates one;
 *   3. starts the server and its scheduler;
 *   4. prints the addresses the phone and the television should open, and
 *      opens the app in this PC's browser.
 *
 * Nothing here is different from `npm start` once it is running — it is the
 * same buildServer() — so a problem found through this launcher is a problem
 * in the server, not in the launcher.
 */
import os from 'node:os';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

/* Set before config.js is imported, because it reads them once, on import. */
if (!process.env.TELLY_PORT) process.env.TELLY_PORT = '8080';
if (!process.env.TELLY_HOST) process.env.TELLY_HOST = '0.0.0.0';

const { config } = await import('../src/config.js');
const { openDb } = await import('../src/db/index.js');
const { createUser, listUsers } = await import('../src/services/users.js');
const { buildServer } = await import('../src/index.js');
const { startScheduler } = await import('../src/services/scheduler.js');

const say = (s = '') => process.stdout.write(s + '\n');

/* ------------------------------------------------------------- prompts -- */
function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let answered = false;
    if (hidden) {
      /* Print the question, then swallow what is typed so a password is not
         left on the screen. Enter still ends the line. */
      rl._writeToOutput = (s) => { if (!rl.muted) rl.output.write(s); else if (/\r|\n/.test(s)) rl.output.write('\n'); };
    }
    rl.question(question, (answer) => { answered = true; rl.close(); resolve(answer); });
    if (hidden) rl.muted = true;
    /* The window was closed, or Ctrl+C, before an answer: stop cleanly. */
    rl.on('close', () => { if (!answered) { say(''); say('  Stopped before setup finished.'); process.exit(1); } });
  });
}

async function firstRunAdmin() {
  openDb();
  if (listUsers().some(u => u.role === 'admin')) return;

  say('');
  say('  First time here. Telly needs one account to sign in with - this is');
  say('  the one that can add folders, channels and the TV guide.');
  say('');
  for (;;) {
    let username;
    for (;;) {
      username = (await ask('  Pick a username (letters and numbers): ')).trim();
      if (/^[A-Za-z0-9._-]{3,32}$/.test(username)) break;
      say('  That needs to be 3 to 32 letters or numbers (dots, dashes and underscores are fine too).');
    }
    let password;
    for (;;) {
      password = await ask('  Pick a password (it will not show as you type): ', { hidden: true });
      if (password.length < 8) { say('  Make it at least 8 characters.'); continue; }
      const again = await ask('  Type the password again: ', { hidden: true });
      if (again === password) break;
      say("  Those didn't match. Try again.");
    }
    try {
      await createUser({ username, password, role: 'admin' });
      say('');
      say(`  Done. Sign in as "${username}" with that password.`);
      return;
    } catch (e) {
      say('  ' + (e && e.message ? e.message : String(e)));
    }
  }
}

/* ------------------------------------------------------------ addresses -- */
/** The PC's addresses on the home network, most likely first. */
function lanAddresses(ifaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list || []) {
      const v4 = a.family === 'IPv4' || a.family === 4;
      if (!v4 || a.internal) continue;
      // 169.254.x.x is what Windows hands out when there is no network at all.
      if (a.address.startsWith('169.254.')) continue;
      // Virtual adapters (WSL, Hyper-V, VirtualBox, VPNs) are not where a phone is.
      const virtual = /vEthernet|WSL|Hyper-V|VirtualBox|VMware|Loopback|docker|tailscale|zerotier/i.test(name);
      const home = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      out.push({ address: a.address, score: (home ? 2 : 0) + (virtual ? 0 : 1) });
    }
  }
  return out.sort((x, y) => y.score - x.score).map(x => x.address);
}

function openBrowser(url) {
  if (process.env.TELLY_NO_BROWSER) return;
  try {
    const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
    spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* the address is printed anyway */ }
}

function banner(port) {
  const scheme = config.tls.enabled ? 'https' : 'http';
  const lan = lanAddresses();
  say('');
  say('  ============================================================');
  say('   TELLY IS RUNNING');
  say('  ============================================================');
  say('');
  say(`   On this PC:          ${scheme}://localhost:${port}/telly/`);
  if (lan.length) {
    say(`   On your phone / TV:  ${scheme}://${lan[0]}:${port}/telly/`);
    for (const extra of lan.slice(1, 3)) say(`             (or)       ${scheme}://${extra}:${port}/telly/`);
  } else {
    say('   This PC does not seem to be on a network, so only this PC can watch.');
  }
  say('');
  say('   In the app: Add playlist  ->  Telly account, then sign in.');
  say('');
  say('   If Windows asks whether Node.js may use the network, tick');
  say('   "Private networks" and press Allow - otherwise the phone and');
  say('   the TV cannot reach it.');
  say('');
  say('   Keep this window open while you watch. Close it to stop Telly.');
  say('  ============================================================');
  say('');
}

/* ----------------------------------------------------------------- run -- */
await firstRunAdmin();

const app = await buildServer({ logger: { level: process.env.TELLY_LOG_LEVEL || 'warn' } });
startScheduler(app);

try {
  await app.listen({ host: config.host, port: config.port });
} catch (err) {
  if (err && err.code === 'EADDRINUSE') {
    say('');
    say(`  Telly (or something else) is already using port ${config.port}.`);
    say('  If Telly is already open in another window, you do not need this one.');
    say('  The app is opening in your browser now.');
    openBrowser(`http://localhost:${config.port}/telly/`);
    process.exit(0);
  }
  say('');
  say('  Telly could not start: ' + (err && err.message ? err.message : String(err)));
  process.exit(1);
}

banner(config.port);
openBrowser(`${config.tls.enabled ? 'https' : 'http'}://localhost:${config.port}/telly/`);
