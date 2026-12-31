#!/usr/bin/env node
/**
 * Films Husk for the website: a real Docker computer, the real console and the
 * real desktop app, at twice the resolution. Runs in CI (film.yml), which has
 * Docker. The steps are scripted, so every film says so where it is shown.
 *
 *   FILM_OUT=dir node scripts/film-site.mjs
 *
 * It also checks what people can install today: PUBLISHED, from npm, in a
 * folder of its own, starts a computer and opens a page.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.env.FILM_OUT ?? join(root, 'film-out'));
mkdirSync(out, { recursive: true });
const home = mkdtempSync(join(tmpdir(), 'husk-film-'));
const env = { ...process.env, HUSK_HOME: home };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (r) => (r?.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');

function mcp(command, args, { env: own = env, cwd } = {}) {
  const child = spawn(command, args, { env: own, cwd, stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let buf = '';
  let next = 1;
  child.stdout.on('data', (c) => {
    buf += c;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      const msg = JSON.parse(buf.slice(0, i) || '{}');
      waiting.get(msg.id)?.(msg);
    }
  });
  const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const ask = (method, params) => new Promise((r) => { const id = next++; waiting.set(id, r); send({ id, method, params }); });
  const open = async (name) => {
    const r = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } });
    send({ method: 'notifications/initialized' });
    return r.result.serverInfo;
  };
  const call = async (name, args) => (await ask('tools/call', { name, arguments: args })).result;
  return { child, ask, open, call };
}

// ---- what people can install today -----------------------------------------
async function published() {
  const dir = mkdtempSync(join(tmpdir(), 'husk-npm-'));
  const said = {};
  for (const flavor of [[], ['--flavor', 'full']]) {
    const s = mcp('npx', ['-y', '@husk-ai/mcp@latest', '--provider', 'docker', ...flavor], { cwd: dir, env: { ...process.env, HUSK_HOME: mkdtempSync(join(tmpdir(), 'husk-npm-home-')) } });
    const server = await s.open('film');
    const tools = (await s.ask('tools/list', {})).result.tools.map((t) => t.name);
    const shell = text(await s.call('shell', { command: 'uname -sr; ls /' }));
    const page = await s.call('browser_goto', { url: 'https://example.com' });
    said[flavor.join(' ') || 'no flavor'] = { server, tools, shell: shell.slice(0, 900), browser: { isError: !!page?.isError, text: text(page).slice(0, 500) } };
    s.child.stdin.end();
    await sleep(3000);
  }
  writeFileSync(join(out, 'published.json'), JSON.stringify(said, null, 2));
}

// ---- filming ---------------------------------------------------------------
const FF = ['-y', '-loglevel', 'error'];
/** Frames with the time each was taken, played back at that speed. */
class Film {
  constructor(name) { this.name = name; this.dir = mkdtempSync(join(tmpdir(), 'f-')); this.at = []; }
  add(buf) { writeFileSync(join(this.dir, `${this.at.length}.jpg`), buf); this.at.push(Date.now()); }
  async roll(shoot, ms) { for (const end = Date.now() + ms; Date.now() < end; ) { const t = Date.now(); try { this.add(await shoot()); } catch { /* mid-navigation */ } await sleep(Math.max(0, 80 - (Date.now() - t))); } }
  async during(shoot, action) { let on = true; const loop = (async () => { while (on) await this.roll(shoot, 100); })(); try { return await action(); } finally { on = false; await loop; } }
  save() {
    const list = this.at.map((t, i) => `file '${this.dir}/${i}.jpg'\nduration ${Math.min(1.2, ((this.at[i + 1] ?? t + 1500) - t) / 1000)}`).join('\n');
    writeFileSync(join(this.dir, 'l.txt'), list);
    const r = spawnSync('ffmpeg', [...FF, '-f', 'concat', '-safe', '0', '-i', join(this.dir, 'l.txt'), '-vf', 'fps=24,scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-crf', '14', '-preset', 'slow', '-pix_fmt', 'yuv420p', join(out, `${this.name}.mp4`)], { stdio: 'inherit' });
    console.log(`${this.name}: ${this.at.length} frames, ffmpeg ${r.status}`);
  }
}

let rec;
const api = async (method, path, body) => {
  const r = await fetch(rec.url + path, { method, headers: { authorization: `Bearer ${rec.token}`, 'x-husk-as': 'person', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  return (r.headers.get('content-type') ?? '').includes('json') ? r.json() : Buffer.from(await r.arrayBuffer());
};

async function main() {
  const chat = mcp(process.execPath, [join(root, 'packages/mcp/dist/bin.js'), '--provider', 'docker']);
  await chat.open('claude-code');
  const first = text(await chat.call('shell', { computer: 'new', command: 'mkdir -p /work/moon && uname -sr' }));
  writeFileSync(join(out, 'first-result.txt'), first);
  rec = JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8'));
  const id = (await api('GET', '/v1/overview')).computers[0].id;
  const t = async (name, args) => { const r = await chat.call(name, { computer: id, ...args }); if (r?.isError) console.log('  !', name, text(r).slice(0, 300)); return r; };

  const { chromium } = await import('playwright-core');
  const chrome = await chromium.launch({ channel: 'chrome' });
  const page = await chrome.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
  await page.goto(`${rec.url}/#token=${rec.token}&panel=home`);
  const nav = page.getByRole('navigation', { name: 'Console sections' });
  const jpg = (l) => () => (l ?? page).screenshot({ type: 'jpeg', quality: 92 });
  const still = (l, name) => (l ?? page).screenshot({ path: join(out, `${name}.png`) });

  // 1. The job, as the terminal shows it.
  await t('write_file', { path: '/work/moon/moon.py', content: readFileSync(join(root, 'scripts/film/moon.py'), 'utf8') });
  await t('write_file', { path: '/work/moon/template.html', content: readFileSync(join(root, 'scripts/film/template.html'), 'utf8') });
  const card = page.getByRole('article').first();
  await card.getByRole('button', { name: 'Terminal', exact: true }).click();
  await page.locator('.xterm-rows').getByText(/one command per line/).waitFor({ timeout: 60_000 });
  await page.locator('.xterm-helper-textarea').focus();
  const term = new Film('terminal');
  await term.during(jpg(page.locator('.term-frame')), async () => {
    await page.keyboard.type('cd /work/moon && python3 moon.py', { delay: 55 });
    await sleep(400);
    await page.keyboard.press('Enter');
    await page.locator('.xterm-rows').getByText(/wrote index/).waitFor({ timeout: 60_000 });
    await sleep(2500);
  });
  term.save();
  await still(page.locator('.term-frame'), 'terminal');

  // 2. The computer's own browser, straight from the browser.
  await t('shell', { command: 'cd /work/moon && nohup python3 -m http.server 8080 >/dev/null 2>&1 & sleep 1; echo ok' });
  const screen = async () => Buffer.from(await api('GET', `/v1/computers/${id}/browser/screenshot`));
  const wiki = 'https://en.wikipedia.org/wiki/Lunar_phase?banner=none';
  await t('browser_goto', { url: wiki });
  const shotType = (await screen()).subarray(0, 4).toString('hex');
  console.log('browser screenshot starts', shotType);
  const look = new Film('browser');
  await look.roll(screen, 1800);
  for (let i = 0; i < 3; i++) { await t('browser_scroll', { by: 420 }); await look.roll(screen, 900); }
  await t('browser_goto', { url: 'http://127.0.0.1:8080/' });
  await look.roll(screen, 4000);
  look.save();
  writeFileSync(join(out, 'moon.png'), await screen());

  // 3. The chat's page in the console, then taking over at a sign-in.
  await t('browser_goto', { url: 'https://github.com/login' });
  await nav.getByRole('button', { name: 'Home', exact: true }).click();
  const live = card.locator('img[alt$="live"]');
  await live.waitFor({ timeout: 60_000 });
  await sleep(1500);
  await still(undefined, 'home');
  const hand = t('hand_off', { reason: 'Sign in to GitHub' });
  await sleep(2500);
  await still(undefined, 'home-waiting');
  const take = new Film('take-over');
  await take.during(jpg(), async () => {
    await sleep(1200);
    const button = page.getByRole('button', { name: /^(Take over|Open)$/ }).first();
    await button.click();
    await sleep(2500);
    const again = page.getByRole('button', { name: 'Take over', exact: true }).first();
    if (await again.isVisible().catch(() => false)) { await again.click(); await sleep(2000); }
    const keys = page.locator('input[aria-label="Type into the page"]');
    if (await keys.count()) { await keys.focus(); await page.keyboard.type('your-name', { delay: 170 }); }
    await sleep(2500);
    const back = page.getByRole('button', { name: /Give back|done/i }).first();
    if (await back.isVisible().catch(() => false)) await back.click();
    await sleep(900);
    await page.getByRole('button', { name: /^Yes, hand back/ }).click();
    await sleep(2500);
  });
  take.save();
  await still(undefined, 'after');
  await Promise.race([hand, sleep(5000)]);
  // A computer still held by the person would refuse everything the desktop film does.
  for (const h of (await api('GET', '/v1/overview')).handoffs ?? []) console.log('still held:', h.handoffId);
  await page.getByRole('button', { name: 'Switch to light theme' }).click().catch(() => {});
  await sleep(800);
  await still(undefined, 'after-light');
  await chrome.close();

  // 4. The desktop app at twice the size, on a screen of its own.
  const display = ':99';
  const helpers = [spawn('Xvfb', [display, '-screen', '0', '2560x1600x24', '-nolisten', 'tcp'], { stdio: 'ignore' })];
  await sleep(1500);
  helpers.push(spawn('xcompmgr', ['-d', display], { stdio: 'ignore' }));
  const wall = join(home, 'desk.html');
  writeFileSync(wall, '<style>body{margin:0;height:100vh;background:#b4c58b}</style>');
  helpers.push(spawn('google-chrome', ['--no-first-run', '--no-default-browser-check', '--password-store=basic', `--user-data-dir=${join(home, 'p')}`, '--window-position=0,0', '--window-size=1280,800', '--force-device-scale-factor=2', `--app=file://${wall}`], { env: { ...env, DISPLAY: display }, stdio: 'ignore' }));
  await sleep(5000);
  await t('browser_goto', { url: 'http://127.0.0.1:8080/' });
  const app = spawn(join(root, 'apps/desktop/node_modules/.bin/electron'), ['--force-device-scale-factor=2', join(root, 'apps/desktop')], { env: { ...env, DISPLAY: display, HUSK_DESKTOP_SMOKE: 'live', HUSK_DESKTOP_SHOTS: out, ELECTRON_DISABLE_SANDBOX: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  let said = '';
  app.stdout.on('data', (c) => { said += c; process.stdout.write(c); });
  const gone = new Promise((r) => app.on('exit', r));
  for (let i = 0; i < 240 && !said.includes('SMOKE live ready'); i++) await sleep(250);
  const cam = spawn('ffmpeg', [...FF, '-f', 'x11grab', '-draw_mouse', '0', '-framerate', '20', '-video_size', '2560x1600', '-i', display, '-c:v', 'libx264', '-crf', '12', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', join(out, 'desktop.mp4')], { stdio: ['pipe', 'ignore', 'inherit'] });
  let over = false;
  void gone.then(() => { over = true; });
  for (let i = 0; i < 12 && !over; i++) {
    await t('browser_goto', { url: i % 2 ? wiki : 'http://127.0.0.1:8080/' }).catch(() => {});
    for (let k = 0; k < 20 && !over; k++) await sleep(250);
  }
  app.kill();
  cam.stdin.end('q');
  await new Promise((r) => cam.on('exit', r));
  for (const h of helpers) h.kill();
  chat.child.kill();
}

const results = await Promise.allSettled([main(), published()]);
for (const r of results) if (r.status === 'rejected') { console.error(r.reason); process.exitCode = 1; }
await api('POST', '/v1/shutdown').catch(() => {});
process.exit();
