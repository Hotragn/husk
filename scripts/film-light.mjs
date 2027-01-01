/**
 * Films Husk's app for the website in both of its looks, light and dark: a person taking over at a
 * sign-in, and the desktop app's small window with a finished game on it. A real Docker computer, a
 * script at the keyboard, and the site says so. Throwaway: it runs on a film/ branch and nowhere else.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.env.FILM_OUT);
mkdirSync(out, { recursive: true });
const home = mkdtempSync(join(tmpdir(), 'husk-light-'));
const env = { ...process.env, HUSK_HOME: home };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// one chat, as Claude Code would start it
const child = spawn(process.execPath, [join(root, 'packages/mcp/dist/bin.js'), '--provider', 'docker'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
let buf = '';
let next = 1;
child.stdout.on('data', (c) => {
  buf += c;
  for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) { const m = JSON.parse(buf.slice(0, i) || '{}'); waiting.get(m.id)?.(m); }
});
const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const ask = (method, params) => new Promise((r) => { const id = next++; waiting.set(id, r); send({ id, method, params }); });
let computer = 'new';
const call = async (name, args = {}) => {
  const { result: r, error } = await ask('tools/call', { name, arguments: { computer, ...args } });
  const said = (r?.content ?? []).map((c) => c.text ?? '').join('\n');
  if (error || r.isError) throw new Error(`${name}: ${said || JSON.stringify(error)}`);
  if (computer === 'new') computer = /cmp_[A-Za-z0-9]+/.exec(said)[0]; // the first answer says which computer this chat got
  return said;
};
await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } });
send({ method: 'notifications/initialized' });

// the work that leads up to the sign-in: one line changed in a real project, and its tests run (github.com/plurals/pluralize, MIT)
await call('shell', { command: 'git clone --depth 1 https://github.com/plurals/pluralize' });
await call('shell', { command: 'npm install --prefix pluralize --cache /tmp/npm --no-audit --no-fund' });
await call('edit_file', { path: 'pluralize/pluralize.js', old_string: "    [/m[ae]n$/i, 'men'],\n", new_string: "    [/m[ae]n$/i, 'men'],\n    [/\\b(cai|ger|otto|ro|sha|talis)man$/i, '$1mans'],\n" });
const tests = await call('shell', { command: 'npm run test-spec --prefix pluralize' });
if (!/5239 passing/.test(tests)) throw new Error(`the tests: ${tests.slice(-400)}`);
await call('shell', { command: 'git -C pluralize diff pluralize.js' });

// the game Claude made, back on a computer and played to the end
const bring = async () => {
  const here = join(root, 'scripts/film/shoal-mates');
  await call('shell', { command: 'mkdir -p /work/shoal-mates' });
  for (const f of readdirSync(here)) await call('shell', { command: `echo ${readFileSync(join(here, f)).toString('base64')} | base64 -d > /work/shoal-mates/${f}` });
  await call('shell', { command: 'cd /work/shoal-mates && (nohup python3 -m http.server 8000 >/tmp/server.log 2>&1 &) ; sleep 1; ls' });
};
const play = async () => {
  await call('browser_goto', { url: 'http://localhost:8000/' });
  const refs = [...(await call('browser_snapshot')).matchAll(/(e\d+)\s+button "Card (\d+),/g)].map((m) => m[1]);
  const pick = async (i) => new RegExp(`"Card ${i + 1}, (?!face down)([a-z]+)`).exec(await call('browser_click', { ref: refs[i] }))?.[1];
  const seen = new Map();
  for (let i = 0; i < refs.length; i++) seen.set(i, await pick(i));
  await sleep(1500);
  for (const [i, animal] of seen) for (const [j, other] of seen) if (i < j && animal === other) { await pick(i); await pick(j); await sleep(300); }
  await sleep(2500);
  if (!/You found them all/.test(await call('browser_snapshot'))) throw new Error('the game is not finished');
};
const rec = JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8'));

/** The desktop app's own window, in one look. FILM_THEME is read by the line this branch adds to the app's main.mjs. */
async function desktop(theme) {
  await bring();
  await play();
  const display = ':99';
  const shots = join(out, `desktop-${theme}`);
  mkdirSync(shots, { recursive: true });
  const door = join(home, `${theme}.cjs`);
  writeFileSync(door, `try { localStorage.setItem('husk.console.theme', '${theme}'); } catch {}\n`);
  const helpers = [spawn('Xvfb', [display, '-screen', '0', '2560x1600x24', '-nolisten', 'tcp'], { stdio: 'ignore' })];
  await sleep(1500);
  helpers.push(spawn('xcompmgr', ['-d', display], { stdio: 'ignore' }));
  const app = spawn(join(root, 'apps/desktop/node_modules/.bin/electron'), ['--force-device-scale-factor=2', join(root, 'apps/desktop')], { env: { ...env, DISPLAY: display, FILM_THEME: door, HUSK_DESKTOP_SMOKE: 'live', HUSK_DESKTOP_SHOTS: shots, ELECTRON_DISABLE_SANDBOX: '1' }, stdio: ['ignore', 'inherit', 'inherit'] });
  let over = false;
  app.on('exit', () => { over = true; });
  for (const end = Date.now() + 120_000; !over && Date.now() < end; await sleep(1500)) await call('browser_snapshot');
  app.kill();
  for (const h of helpers) h.kill();
  await sleep(1500);
}

/** Taking over at a sign-in, on the chat's own page. Pictures as fast as they come, then played back at that speed. */
async function takeOver(chrome, theme, width, height) {
  const name = `take-over-${theme}-${width}`;
  const context = await chrome.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  await context.addInitScript((t) => localStorage.setItem('husk.console.theme', t), theme);
  const page = await context.newPage();
  await call('browser_goto', { url: 'https://github.com/login' });
  await page.goto(`${rec.url}/#token=${rec.token}&panel=home`);
  await page.getByRole('article').first().getByRole('button', { name: /^Open / }).click();
  const free = page.getByText('The chat is in control').first();
  await free.waitFor({ timeout: 30_000 });
  await page.locator('.screen img').first().waitFor({ timeout: 30_000 });
  await sleep(2500);

  const dir = mkdtempSync(join(tmpdir(), 'f-'));
  const at = [];
  let on = true;
  const rolling = (async () => { while (on) { const t = Date.now(); try { writeFileSync(join(dir, `${at.length}.jpg`), await page.screenshot({ type: 'jpeg', quality: 94 })); at.push(Date.now()); } catch { /* between pages */ } await sleep(Math.max(0, 70 - (Date.now() - t))); } })();
  const mark = (what) => console.log(name, what, 'at frame', at.length);
  await sleep(1600);
  // the AI meets a sign-in and asks for the person
  const hand = call('hand_off', { reason: 'Sign in to GitHub, so I can send this fix' }).catch((e) => String(e));
  const done = page.getByRole('button', { name: 'Done', exact: true });
  await done.waitFor({ timeout: 30_000 });
  mark('asked');
  await page.screenshot({ path: join(out, `${name}-waiting.png`) });
  await sleep(1700);
  await page.locator('input[aria-label="Type into the page"]').focus();
  await page.keyboard.type('your-name', { delay: 170 });
  mark('typed');
  await sleep(1400);
  await page.screenshot({ path: join(out, `${name}-typed.png`) });
  await done.click();
  await sleep(900);
  await page.getByRole('button', { name: /^Yes, hand back/ }).click();
  await free.waitFor({ timeout: 30_000 });
  mark('back');
  await sleep(2400);
  on = false;
  await rolling;
  await page.screenshot({ path: join(out, `${name}-after.png`) });
  console.log(name, at.length, 'frames;', await Promise.race([hand, sleep(5000)]));
  writeFileSync(join(dir, 'l.txt'), at.map((t, i) => `file '${dir}/${i}.jpg'\nduration ${Math.min(1.2, ((at[i + 1] ?? t + 1200) - t) / 1000)}`).join('\n'));
  spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(dir, 'l.txt'), '-vf', 'fps=24', '-c:v', 'libx264', '-crf', '12', '-preset', 'slow', '-pix_fmt', 'yuv420p', join(out, `${name}.mp4`)], { stdio: 'inherit' });
  await context.close();
}

const steps = [];
const chrome = await chromium.launch({ channel: 'chrome' });
for (const theme of ['light', 'dark']) steps.push([`take over ${theme}`, () => takeOver(chrome, theme, 1280, 860)]);
if (process.env.FILM_DESKTOP) for (const theme of ['light', 'dark']) steps.push([`desktop ${theme}`, () => desktop(theme)]);
for (const [name, run] of steps) { try { await run(); } catch (err) { console.error(`! ${name}:`, err.stack); process.exitCode = 1; } }
await chrome.close();
child.kill();
process.exit();
