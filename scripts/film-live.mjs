/**
 * Films an AI doing a job on a real Husk computer, live.
 *
 * The AI is somewhere else, in its own chat app. It leaves numbered batches of Husk tool calls in
 * a gist. This runs each batch through Husk's own MCP server, exactly as a chat app would, and
 * answers with an artifact of the same number. Nothing but Husk's tools can be called, and they
 * act inside the container. Meanwhile it records the computer's browser and keeps a log of every
 * call, so the film can be cut from what really happened.
 *
 * Runs inside actions/github-script, which has the key artifacts need.
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DefaultArtifactClient } from '@actions/artifact';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.env.FILM_OUT);
mkdirSync(join(out, 'frames'), { recursive: true });
const home = mkdtempSync(join(tmpdir(), 'husk-live-'));
const env = { ...process.env, HUSK_HOME: home };
for (const k of Object.keys(env)) if (/TOKEN|SECRET|^ACTIONS_|^INPUT_/.test(k)) delete env[k];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function husk() {
  const child = spawn(process.execPath, [join(root, 'packages/mcp/dist/bin.js'), '--provider', 'docker'], { env, stdio: ['pipe', 'pipe', 'inherit'] });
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
  return {
    child, ask,
    async open() {
      const r = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } });
      send({ method: 'notifications/initialized' });
      return r.result.serverInfo;
    },
    call: async (name, args) => { const r = await ask('tools/call', { name, arguments: args }); return r.result ?? { isError: true, content: [{ type: 'text', text: JSON.stringify(r.error) }] }; },
  };
}

/** Runs inside the computer. Every picture its browser draws, as a line of JSON, while told to look. */
const CAMERA = `
const fs = require('fs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let on = false;
process.stdin.on('data', (d) => { on = /on/.test(String(d)); });
const port = () => { for (const p of fs.readdirSync('/proc')) { if (!/^\\d+$/.test(p)) continue; try { const m = fs.readFileSync('/proc/' + p + '/cmdline', 'utf8').match(/--remote-debugging-port=(\\d+)/); if (m) return +m[1]; } catch {} } };
async function look(at) {
  const v = await (await fetch('http://127.0.0.1:' + at + '/json/version')).json();
  const ws = new WebSocket(v.webSocketDebuggerUrl);
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  let id = 0;
  const send = (method, params, sessionId) => ws.readyState === 1 && ws.send(JSON.stringify({ id: ++id, method, params: params || {}, sessionId }));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.method === 'Target.attachedToTarget' && m.params.targetInfo.type === 'page') send('Page.startScreencast', { format: 'jpeg', quality: 95, everyNthFrame: 1 }, m.params.sessionId);
    if (m.method === 'Page.screencastFrame') {
      if (on) process.stdout.write(JSON.stringify({ t: Math.round(m.params.metadata.timestamp * 1000), w: m.params.metadata.deviceWidth, h: m.params.metadata.deviceHeight, data: m.params.data }) + '\\n');
      setTimeout(() => send('Page.screencastFrameAck', { sessionId: m.params.sessionId }, m.sessionId), on ? 20 : 120);
    }
  };
  send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await new Promise((r) => { ws.onclose = r; });
}
(async () => { for (;;) { const at = port(); if (at) await look(at).catch((e) => console.error('camera', String(e && e.message || e))); await sleep(400); } })();
`;

function camera(container) {
  const cam = spawn('docker', ['exec', '-i', container, 'node', '-e', CAMERA], { stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  let n = 0;
  let trouble = '';
  cam.stderr.on('data', (c) => { trouble = (trouble + c).slice(-600); });
  cam.stdout.on('data', (c) => {
    buf += c;
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      const f = JSON.parse(buf.slice(0, i));
      const name = `${String(++n).padStart(5, '0')}.jpg`;
      writeFileSync(join(out, 'frames', name), Buffer.from(f.data, 'base64'));
      appendFileSync(join(out, 'frames.jsonl'), `${JSON.stringify({ name, t: f.t, w: f.w, h: f.h })}\n`);
    }
  });
  return { look: (yes) => cam.stdin.write(yes ? 'on' : 'off'), stop: () => cam.kill(), count: () => n, trouble: () => trouble };
}

export async function live({ github, core }) {
  const artifacts = new DefaultArtifactClient();
  const say = async (n, results, dir = mkdtempSync(join(tmpdir(), 'out-'))) => {
    const files = [join(dir, 'result.json')];
    const plain = results.map((r, i) => ({ ...r, content: (r.content ?? []).map((c, k) => {
      if (c.type !== 'image') return c;
      const file = join(dir, `${i}-${k}.png`);
      writeFileSync(file, Buffer.from(c.data, 'base64'));
      files.push(file);
      return { type: 'image', file: `${i}-${k}.png` };
    }) }));
    writeFileSync(files[0], JSON.stringify(plain, null, 1));
    await artifacts.uploadArtifact(`out-${n}`, files, dir, { retentionDays: 3, compressionLevel: 3 });
    return plain;
  };
  let api = true;
  const desk = async () => {
    if (api) try {
      const r = await github.request('GET /gists/{gist_id}', { gist_id: process.env.DESK });
      const f = r.data.files['desk.json'];
      return JSON.parse(f.truncated ? await (await fetch(f.raw_url)).text() : f.content);
    } catch (err) { api = false; core.warning(`reading the gist's page instead: ${err.message}`); }
    const r = await fetch(`https://gist.githubusercontent.com/Hotragn/${process.env.DESK}/raw/desk.json?at=${Date.now()}`, { cache: 'no-store' });
    return JSON.parse(await r.text());
  };

  const chat = husk();
  const server = await chat.open();
  const tools = (await chat.ask('tools/list', {})).result.tools.map((t) => t.name);
  const hello = await chat.call('shell', { command: 'uname -sr; node -v; python3 --version; id -un; ls -la /work' });
  const container = spawnSync('docker', ['ps', '--format', '{{.ID}} {{.Names}}'], { encoding: 'utf8' }).stdout.trim().split('\n')[0].split(' ')[0];
  const cam = camera(container);
  const log = join(out, 'session.jsonl');
  const note = (o) => appendFileSync(log, `${JSON.stringify(o)}\n`);
  note({ server, tools, started: Date.now() });
  await say(0, [{ tool: 'shell', server, tools, ...hello }]);

  let last = 0;
  let failures = 0;
  for (const end = Date.now() + 65 * 60_000; Date.now() < end; await sleep(1500)) {
    let batch;
    try { batch = await desk(); failures = 0; } catch (err) { if (++failures === 5) core.warning(`the desk can't be read: ${err.message}`); await sleep(3000); continue; }
    if (batch.run !== process.env.GITHUB_RUN_ID || batch.n <= last) continue;
    last = batch.n;
    const results = [];
    cam.look(true);
    for (const { tool, args, pause = 0 } of batch.calls ?? []) {
      const start = Date.now();
      const r = await chat.call(tool, args ?? {});
      note({ n: last, tool, args, start, end: Date.now(), isError: !!r.isError, text: (r.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('\n') });
      results.push({ tool, ms: Date.now() - start, isError: !!r.isError, content: r.content });
      if (pause) await sleep(pause);
    }
    // Whatever moves because of the last call gets filmed too, after the answer has gone out.
    results.push({ tool: 'camera', pictures: cam.count(), trouble: cam.trouble(), content: [] });
    await say(last, results);
    void sleep(2500).then(() => { if (last === batch.n) cam.look(false); });
    core.info(`${last}: ${results.map((r) => `${r.tool}${r.isError ? ' (error)' : ''} ${r.ms} ms`).join(', ')}; ${cam.count()} pictures`);
    if (batch.end) break;
  }
  cam.stop();

  // What the person sees, with the finished work on the computer: the console's page, then the desktop app's window.
  try { await after(chat, /cmp_\w+/.exec(JSON.stringify(hello))[0]); } catch (err) { core.warning(`after: ${err.stack}`); }
  chat.child.kill();
}

async function after(chat, computer) {
  const rec = JSON.parse(readFileSync(join(home, 'daemon.json'), 'utf8'));
  const { chromium } = await import('playwright-core');
  const chrome = await chromium.launch({ channel: 'chrome' });
  const page = await chrome.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
  await page.goto(`${rec.url}/#token=${rec.token}&panel=home`);
  await sleep(5000);
  await page.screenshot({ path: join(out, 'home.png') });
  await page.getByRole('article').first().getByRole('button', { name: 'Open', exact: true }).click({ timeout: 8000 }).catch(() => {});
  await sleep(4000);
  await page.screenshot({ path: join(out, 'computer.png') });
  await chrome.close();

  const display = ':99';
  const helpers = [spawn('Xvfb', [display, '-screen', '0', '2560x1600x24', '-nolisten', 'tcp'], { stdio: 'ignore' })];
  await sleep(1500);
  helpers.push(spawn('xcompmgr', ['-d', display], { stdio: 'ignore' }));
  const app = spawn(join(root, 'apps/desktop/node_modules/.bin/electron'), ['--force-device-scale-factor=2', join(root, 'apps/desktop')], { env: { ...env, DISPLAY: display, HUSK_DESKTOP_SMOKE: 'live', HUSK_DESKTOP_SHOTS: out, ELECTRON_DISABLE_SANDBOX: '1' }, stdio: ['ignore', 'pipe', 'inherit'] });
  let said = '';
  app.stdout.on('data', (c) => { said += c; process.stdout.write(c); });
  // The app opens the window when it hears a chat's call, so the chat keeps looking at its page.
  let over = false;
  app.on('exit', () => { over = true; });
  for (const end = Date.now() + 120_000; !over && Date.now() < end; await sleep(1500)) await Promise.race([chat.call('browser_snapshot', { computer }), sleep(4000)]); // the app's test ends by stopping Husk, which leaves a call unanswered
  app.kill();
  for (const h of helpers) h.kill();
}

/** The finished game again, on a new computer, played to the end by a script: only for the picture of the window. */
export async function again({ core }) {
  const chat = husk();
  await chat.open();
  let computer = 'new';
  const call = async (tool, args) => {
    const r = await chat.call(tool, { computer, ...args });
    const said = (r.content ?? []).map((c) => c.text ?? '').join('\n');
    if (r.isError) throw new Error(`${tool}: ${said}`);
    if (computer === 'new') computer = /cmp_\w+/.exec(said)[0];
    return said;
  };
  try {
  const here = join(root, 'scripts/film/shoal-mates');
  for (const f of readdirSync(here)) await call('shell', { command: `mkdir -p /work/shoal-mates && echo ${readFileSync(join(here, f)).toString('base64')} | base64 -d > /work/shoal-mates/${f}` });
  await call('shell', { command: 'cd /work/shoal-mates && (nohup python3 -m http.server 8000 >/tmp/server.log 2>&1 &) ; sleep 1; ls' });
  await call('browser_goto', { url: 'http://localhost:8000/' });
  const refs = [...(await call('browser_snapshot', {})).matchAll(/(e\d+)\s+button "Card (\d+),/g)].map((m) => m[1]);
  const pick = async (i) => new RegExp(`"Card ${i + 1}, (?!face down)([a-z]+)`).exec(await call('browser_click', { ref: refs[i] }))?.[1];
  const seen = new Map();
  for (let i = 0; i < refs.length; i++) seen.set(i, await pick(i));
  await sleep(1500);
  for (const [i, animal] of seen) for (const [j, other] of seen) if (i < j && animal === other) { await pick(i); await pick(j); await sleep(300); }
  await sleep(2500);
  const end = await call('browser_snapshot', {});
  core.info(end);
  if (!/You found them all/.test(end)) throw new Error('the game is not finished');
  await after(chat, computer);
  } finally { chat.child.kill(); }
}
