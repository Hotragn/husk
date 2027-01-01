// Husk for the desktop: the shared Husk, its console in a window, each chat's
// computer in a small window of its own (computers.mjs), and a tray icon that
// says when a chat is waiting for you.
//
// The app carries its own copy of Husk and runs it with Electron's built-in
// Node, so neither the app nor the chat apps it connects need Node installed.
// It never edits a chat app's settings by itself: that happens on the
// console's Connect page, at the person's click.

import { execFile, spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, Menu, Notification, Tray, desktopCapturer, dialog, globalShortcut, nativeImage, screen, shell, systemPreferences, session } from 'electron';
if (process.env.FILM_THEME) void app.whenReady().then(() => session.defaultSession.registerPreloadScript({ type: 'frame', filePath: process.env.FILM_THEME }));
import { Computers } from './computers.mjs';
import { isSignedBuild, restartToUpdate, watchUpdates } from './updates.mjs';
import {
  consoleUrl,
  daemonCommand,
  external,
  huskHome,
  isNewer,
  launchFor,
  newlyWaiting,
  readDaemonRecord,
  PATH_MARK,
  restartDelay,
  runtimeBin,
  sameOrigin,
  shellPath,
  trayComputers,
  trayStatus,
} from './lib.mjs';

const ICON = join(import.meta.dirname, '..', 'assets', 'icon.png');
const POLL_MS = 2000;
/** The keyboard's way to the corner and the notch, from anywhere: four keys, so another app is unlikely to want them. */
const ROW_KEYS = 'CommandOrControl+Alt+Shift+H';
// `HUSK_DESKTOP_SMOKE=1`: start hidden, load the console on a panel that asks
// no provider anything, put two made-up computers on the screen and check
// their windows, print what loaded, stop the Husk it started, and quit.
// `HUSK_DESKTOP_SMOKE=live`: attach to a running Husk, wait for a real chat's
// computer to stand in the corner, walk it, and quit, leaving Husk running
// (scripts/e2e-computers.mjs). Both write pictures to HUSK_DESKTOP_SHOTS when
// it is set, and the made-up walk films the whole screen into
// HUSK_DESKTOP_FILM when that is set. CI uses them; a person never sees either.
const SMOKE = process.env.HUSK_DESKTOP_SMOKE === '1';
const LIVE = process.env.HUSK_DESKTOP_SMOKE === 'live';
const SHOTS = process.env.HUSK_DESKTOP_SHOTS;
const FILM = SMOKE ? process.env.HUSK_DESKTOP_FILM : undefined;
// CI machines have no GPU. The 3D row is the app's own page, so software WebGL is safe for it there.
if (SMOKE || LIVE) app.commandLine.appendSwitch('enable-unsafe-swiftshader');
if ((SMOKE || LIVE) && process.platform === 'linux') {
  // Linux draws a transparent window see-through only when asked, and a compositor is running (the e2e films one).
  app.commandLine.appendSwitch('enable-transparent-visuals');
  // A virtual screen has no hardware GL, so the GPU process's first start fails and it starts again on
  // SwiftShader; a page that draws in between can stop answering for good. Start on SwiftShader.
  app.commandLine.appendSwitch('use-gl', 'angle');
  app.commandLine.appendSwitch('use-angle', 'swiftshader');
}
const BIN = runtimeBin({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() });

/** ~/.husk, owner-only, as the rest of Husk makes it. */
function home() {
  mkdirSync(huskHome(), { recursive: true, mode: 0o700 });
  return huskHome();
}

/** What the app did, in ~/.husk/desktop.log: a GUI app has no terminal to say it in. */
function log(line) {
  try {
    appendFileSync(join(home(), 'desktop.log'), `${new Date().toISOString()} ${line}\n`, { mode: 0o600 });
  } catch {
    // nowhere left to say it
  }
  if (SMOKE || LIVE) console.log(line);
}

let win;
/** The app is quitting (Cmd+Q, logout): the console window may close for real. */
let quitting = false;
let tray;
let rec;
let waiting = [];
/** What the person holds, from the last reading: its chats are paused until they give it back. */
let held = [];
let recovering;
let computers;
/** Whether the shared Husk answered the last reading. */
let answering = true;
/** When Husk may next be started, and how long the last wait was: the restarts back off (restartDelay). */
let restartAt = 0;
let restartWait = 0;
/** The latest call the shared Husk said had started, and whether its events are coming in. */
let lastCall;
let eventsReady = false;
/** The events socket's next try while it is closed, and how long that wait is. */
let eventsRetry;
let eventsWait = 0;
/** A newer version of this app: `{ version, ready }` once it installs on restart, `{ version, page }` to download. */
let news;

/** Version of the Husk this app carries. */
function bundledVersion() {
  try {
    return JSON.parse(readFileSync(join(dirname(BIN), '..', 'package.json'), 'utf8')).version;
  } catch {
    return undefined;
  }
}

async function health(r) {
  try {
    const res = await fetch(`${r.url}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok ? await res.json() : undefined;
  } catch {
    return undefined;
  }
}

async function askToStop(r) {
  const res = await fetch(`${r.url}/v1/shutdown`, {
    method: 'POST',
    headers: r.token ? { authorization: `Bearer ${r.token}` } : {},
    signal: AbortSignal.timeout(3000),
  }).catch(() => undefined);
  return res?.status === 202;
}

/** A Husk that answers, and is this app's version or newer, started by this app if needed. */
async function ensureHusk() {
  if (!existsSync(BIN)) throw new Error(`the bundled Husk is missing at ${BIN}`);
  const live = async () => {
    const r = readDaemonRecord();
    return r && (await health(r)) ? r : undefined;
  };
  let found = await live();
  const mine = bundledVersion();
  if (found && mine) {
    const theirs = (await health(found))?.version;
    // An older Husk (an earlier app, or an npx chat) steps aside for this one,
    // unless someone is mid-run or mid-handoff.
    if (theirs && isNewer(mine, theirs) && (await askToStop(found))) {
      for (let i = 0; i < 40 && (await live()); i++) await new Promise((r) => setTimeout(r, 250));
      found = undefined;
    }
  }
  if (found) return found;

  const fd = openSync(join(home(), 'daemon.log'), 'a', 0o600);
  try {
    const { command, args, env } = daemonCommand({ execPath: process.execPath, bin: BIN, env: process.env });
    spawn(command, args, {
      cwd: huskHome(),
      detached: true,
      stdio: ['ignore', fd, fd],
      windowsHide: true,
      // The Husk it starts tells the Connect page to write this app into chat
      // apps, instead of `npx`.
      env: { ...env, HUSK_LAUNCH: JSON.stringify(launchFor(process.execPath, BIN, process.env)) },
    }).unref();
  } finally {
    closeSync(fd);
  }
  for (let i = 0; i < 80 && !found; i++) {
    await new Promise((r) => setTimeout(r, 250));
    found = await live();
  }
  if (!found) throw new Error(`Husk did not start; see ${join(huskHome(), 'daemon.log')}`);
  return found;
}

/** First launch opens Connect; after that, Home. */
function firstRun() {
  const marker = join(app.getPath('userData'), 'first-run-done');
  if (existsSync(marker)) return false;
  mkdirSync(app.getPath('userData'), { recursive: true });
  writeFileSync(marker, new Date().toISOString());
  return true;
}

/**
 * Asked once, ever: open a chat's computer by itself when the chat starts
 * using it? Not asked of someone who already chose that from the tray, which
 * changes it any time after.
 */
async function askAutoOpen() {
  if (computers.settings.autoOpenAsked || computers.settings.autoOpen) return;
  const options = {
    type: 'question',
    message: 'Show a chat’s computer when the chat starts using it?',
    detail: 'Husk opens a small window with the computer’s screen, without taking you away from what you are doing. You can change this from the tray menu.',
    buttons: ['Show it', 'Only when I click it'],
    defaultId: 0,
    cancelId: 1,
  };
  const { response } = await (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
  computers.set('autoOpenAsked', true);
  computers.set('autoOpen', response === 0);
}

function openWindow(panel) {
  if (!rec) {
    new Notification({ title: 'Husk is still starting', body: 'Try again in a moment.' }).show();
    return;
  }
  if (win && !win.isDestroyed()) {
    if (panel) void win.webContents.executeJavaScript(`location.hash = '#/${panel}'`);
    win.show();
    win.focus();
    return;
  }
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    title: 'Husk',
    icon: ICON,
    backgroundColor: '#14110f',
    show: !SMOKE,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  if (SMOKE) {
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const seen = await win.webContents.executeJavaScript(
          '[document.title, location.hash, document.body.innerText.slice(0, 160).split(/\\s+/).join(" ")].join(" | ")',
        );
        log(`SMOKE loaded ${seen.replace(/token=[0-9a-f]+/, 'token=<redacted>')}`);
        const placed = await smokeComputers();
        await askToStop(rec);
        app.exit(seen.includes('Husk') && placed ? 0 : 1);
      }, 3000);
    });
  }
  win.removeMenu();
  // Closing hides it, as the Computers window does: a command running in its Terminal keeps running.
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });
  win.on('session-end', () => {
    quitting = true;
  });
  // The console only. Anything else opens in the default browser, if it is a web link at all.
  win.webContents.on('will-navigate', (event, url) => {
    if (!sameOrigin(url, rec.url)) {
      event.preventDefault();
      if (external(url)) void shell.openExternal(url);
    }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (external(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  void win.loadURL(consoleUrl(rec, panel));
}

/** The person's Give back, from the tray or a question: the console's own request, as the person. True if it ended. */
async function giveBack(handoffId) {
  if (!rec) return false;
  const res = await fetch(`${rec.url}/v1/handoffs/${encodeURIComponent(handoffId)}/done`, {
    method: 'POST',
    headers: { ...(rec.token ? { authorization: `Bearer ${rec.token}` } : {}), 'x-husk-as': 'person' },
    signal: AbortSignal.timeout(5000),
  }).catch(() => undefined);
  if (!res?.ok) log(`give back ${handoffId}: ${res ? res.status : 'no answer'}`);
  void poll();
  return res?.ok === true;
}

/**
 * Quitting while the person holds a computer asks first: its chat stays
 * paused until it is given back. Keeping it is the default: giving it back
 * hands the computer to the AI.
 */
async function quit(stopHusk) {
  if (held.length) {
    const one = held.length === 1;
    const { response } = await dialog.showMessageBox({
      type: 'question',
      message: one ? `You still hold ${held[0].label}` : `You still hold ${held.length} computers`,
      detail: `${one ? 'Its chat stays' : 'Their chats stay'} paused until you give ${one ? 'it' : 'them'} back. ${
        stopHusk ? 'Husk keeps running while you hold one.' : 'You can give it back from the Husk window later.'
      }`,
      buttons: ['Give back and quit', 'Quit and keep holding', 'Cancel'],
      defaultId: 1,
      cancelId: 2,
    });
    if (response === 2) return;
    if (response === 0) for (const h of held) await giveBack(h.handoffId);
    // Kept: Husk does not stop while someone holds one of its computers.
    else if (stopHusk) return app.exit(0);
  }
  // Asked, never killed: a pid in a file may belong to something else by now,
  // and a clean stop flushes Husk's records.
  if (stopHusk && rec && !(await askToStop(rec))) {
    dialog.showErrorBox('Husk is busy', 'A run or a handoff is in progress, so Husk was left running. Quit again when it finishes.');
    return;
  }
  app.exit(0);
}

function refreshTray(status) {
  const atLogin = app.getLoginItemSettings().openAtLogin;
  // An item per computer, as the corner shows them: the tray is where a keyboard and a screen reader find them.
  const shown = computers ? trayComputers(computers.computers()) : [];
  tray.setToolTip(`Husk · ${status.label}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: status.label, enabled: false },
      ...(news
        ? [
            news.ready
              ? { label: `Restart to update to Husk ${news.version}`, click: () => restartToUpdate() }
              : { label: `Download Husk ${news.version}`, click: () => void shell.openExternal(news.page) },
          ]
        : []),
      ...status.waiting.map((h) => ({ label: `Take over: ${h.reason.slice(0, 60)}`, click: () => openWindow('handoffs') })),
      ...status.held.map((h) => ({
        label: `Give back: ${h.label.slice(0, 60)}`,
        click: async () => {
          if (!(await giveBack(h.handoffId))) dialog.showErrorBox('Could not give it back', 'Husk did not answer. Try Give back in the Husk window.');
        },
      })),
      ...(shown.length
        ? [
            { type: 'separator' },
            ...shown.map((c) => ({ label: c.label, click: () => computers.open(c.id, { focus: true }) })),
            { label: 'Go to the computers', accelerator: ROW_KEYS, registerAccelerator: false, click: () => computers.focusRow() },
          ]
        : []),
      { type: 'separator' },
      { label: 'Open Husk', click: () => openWindow() },
      { label: 'Connect chat apps', click: () => openWindow('connect') },
      { label: 'Start at login', type: 'checkbox', checked: atLogin, click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked }) },
      ...(computers
        ? [
            { type: 'separator' },
            { label: 'Show computers on screen', type: 'checkbox', checked: computers.settings.onScreen, click: (item) => computers.set('onScreen', item.checked) },
            { label: 'Open the window when a chat starts using a computer', type: 'checkbox', checked: computers.settings.autoOpen, click: (item) => computers.set('autoOpen', item.checked) },
            { label: 'Minimize computers to the notch', type: 'checkbox', checked: computers.settings.notch, click: (item) => computers.set('notch', item.checked) },
          ]
        : []),
      { type: 'separator' },
      { label: 'Quit (chats keep their computers)', click: () => void quit(false) },
      { label: 'Quit and stop Husk', click: () => void quit(true) },
    ]),
  );
}

/**
 * Husk restarted (new token) or stopped: find it, or start it, and point the
 * window at it. Finding it is a file and one request, every time; starting it
 * backs off, so a Husk that dies as it starts is not started again every second.
 */
async function recover() {
  recovering ??= (async () => {
    const next = readDaemonRecord();
    let fresh = next && (await health(next)) ? next : undefined;
    if (!fresh && Date.now() >= restartAt) {
      // Counted from the failure: a start that fails can take 20 s on its own.
      fresh = await ensureHusk().catch((err) => {
        restartWait = restartDelay(restartWait);
        restartAt = Date.now() + restartWait;
        log(`Husk could not be restarted: ${err.message}; trying again in ${Math.round(restartWait / 1000)}s`);
        return undefined;
      });
    }
    if (fresh) {
      restartWait = 0;
      restartAt = 0;
    }
    if (fresh && (fresh.pid !== rec?.pid || fresh.token !== rec?.token)) {
      rec = fresh;
      if (win && !win.isDestroyed()) void win.loadURL(consoleUrl(rec));
      if (!SMOKE && !LIVE) void followApp();
      computers?.reload();
    }
  })().finally(() => {
    recovering = undefined;
  });
  return recovering;
}

async function poll() {
  let overview;
  let res;
  try {
    // A Husk that accepts and never answers is not answering either.
    res = await fetch(`${rec.url}/v1/overview`, {
      headers: rec.token ? { authorization: `Bearer ${rec.token}` } : {},
      signal: AbortSignal.timeout(5_000),
    });
    if (res.ok) overview = await res.json();
  } catch {
    // Not answering: said before Husk is looked for or started again, which can take a while.
  }
  // The made-up computers of a smoke run are not in Husk: a reading would take them off the screen.
  if (overview && !SMOKE) computers?.update(overview);
  setAnswering(Boolean(res));
  const status = trayStatus(overview, answering);
  // What is waiting and held is kept from the last reading while Husk is away, so it is not announced again on its return.
  if (overview) {
    for (const h of newlyWaiting(waiting, status.waiting)) {
      const n = new Notification({ title: 'Waiting for you', body: h.reason, icon: ICON });
      n.on('click', () => (h.computerId && computers?.settings.onScreen ? computers.open(h.computerId, { focus: true }) : openWindow('handoffs')));
      n.show();
    }
    waiting = status.waiting;
    held = status.held;
  }
  refreshTray(status);
  if (!res || res.status === 401) await recover();
}

/** The shared Husk stopped answering, or answers again: the windows clear their screens and say so. */
function setAnswering(on) {
  if (on === answering) return;
  answering = on;
  log(on ? 'Husk is answering again' : 'Husk is not answering');
  computers?.setConnected(on);
  if (on && eventsRetry) watchCalls();
}

/**
 * The chat apps connected to an older copy of this app (it updated, or moved)
 * start this one, keeping their own flags. Husk does it only while it runs
 * this app's own launch line, which is sent to compare, and says what moved.
 */
async function followApp() {
  const res = await fetch(`${rec.url}/v1/setup/follow`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(rec.token ? { authorization: `Bearer ${rec.token}` } : {}) },
    body: JSON.stringify({ launch: launchFor(process.execPath, BIN, process.env) }),
    signal: AbortSignal.timeout(120_000),
  }).catch(() => undefined);
  const moved = res?.ok ? ((await res.json().catch(() => ({}))).moved ?? []) : [];
  for (const m of moved) log(`chat app ${m.id}: ${m.ok ? 'now starts this Husk' : m.message}`);
  const n = moved.filter((m) => m.ok).length;
  if (n) new Notification({ title: 'Your chat apps start this Husk now', body: `${n === 1 ? 'One chat app' : `${n} chat apps`} moved to this version. Restart them to use it.`, icon: ICON }).show();
}

/** What updates.mjs found, said once per version: in the tray until it is installed, and once as a notification. */
function hearNews(next) {
  const said = news && news.version === next.version && Boolean(news.ready) === Boolean(next.ready);
  news = next;
  void poll();
  if (said) return;
  const n = new Notification({
    title: next.ready ? `Husk ${next.version} is ready` : `Husk ${next.version} is out`,
    body: next.ready ? 'Restart Husk from the tray to update. Your chats keep their computers.' : 'Download it from its release page.',
    icon: ICON,
  });
  n.on('click', () => (next.ready ? restartToUpdate() : void shell.openExternal(next.page)));
  n.show();
}

/**
 * The shared Husk's events, so with "open by itself" on a chat's computer opens
 * as its first call starts, not at the next reading. The readings stay the
 * source of truth: an event only asks for one now. A closed socket is tried
 * again after the waits a restart backs off by, and at once when Husk answers again.
 */
function watchCalls() {
  clearTimeout(eventsRetry);
  eventsRetry = undefined;
  if (!rec) return void (eventsRetry = setTimeout(watchCalls, POLL_MS));
  const ws = new WebSocket(`${rec.url.replace(/^http/, 'ws')}/v1/events${rec.token ? `?token=${encodeURIComponent(rec.token)}` : ''}`);
  ws.onopen = () => ws.send(JSON.stringify({ type: 'subscribe', topics: ['computers'] }));
  ws.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (msg.type === 'subscribed') {
      eventsReady = true;
      eventsWait = 0;
    }
    if (msg.type !== 'tool_started') return;
    lastCall = msg.payload;
    const id = msg.payload?.computerId;
    // Only a call that could open a window: the first since this run began on a computer not shown yet.
    if (!computers?.settings.onScreen || !computers.settings.autoOpen || computers.seen.has(id) || !(Date.parse(msg.payload?.at) > computers.since)) return;
    // One already on the screen opens now; a new one once a reading says what it is.
    if (computers.computers().some((c) => c.id === id && c.state === 'running')) computers.open(id, { focus: false });
    else void poll();
  };
  // A Husk that restarted has a new token; `rec` names it again by the time this reconnects.
  ws.onclose = () => {
    eventsReady = false;
    eventsWait = restartDelay(eventsWait);
    eventsRetry = setTimeout(watchCalls, eventsWait);
  };
}

// -- smoke runs ---------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The first truthy answer of `fn`, asked every quarter second, or undefined after `ms`. */
async function until(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(250);
  }
  return undefined;
}

function checker() {
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push(Boolean(ok));
    log(`SMOKE ${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` -- ${detail}` : ''}`);
  };
  return { check, passed: () => results.every(Boolean) };
}

const inside = (b, area) => b.x >= area.x && b.y >= area.y && b.x + b.width <= area.x + area.width && b.y + b.height <= area.y + area.height;

/**
 * Look at the computers on the screen the way a person would: click a
 * computer in the corner, see the Computers window open on its tab, switch
 * tabs, minimize to the notch, open it again from there.
 */
async function walkComputers(check, ids, prefix) {
  const area = screen.getPrimaryDisplay().workArea;
  // A filmed run is watched: each step stays on the screen long enough to be seen.
  const beat = () => sleep(LIVE || FILM ? 1500 : 0);
  await sleep(1500); // the corner row builds
  check('the corner comes on screen once it has drawn', await until(() => computers.dock?.isVisible(), 10_000));
  const dock = computers.dock?.getBounds();
  check('the corner row sits small in the bottom-right corner', dock && inside(dock, area) && dock.x + dock.width > area.x + area.width - 40 && dock.height <= 90, JSON.stringify(dock));
  const mode = await computers.run('dock', `document.querySelector('.dock-flat') ? 'flat' : '3D'`);
  const slots = await computers.run('dock', `document.querySelectorAll('.dock-slot').length`);
  check('the corner has a computer per chat', slots === ids.length, `${slots} in ${mode}`);
  check('nothing opens until the person clicks', !computers.win || !computers.win.isVisible());
  if (SHOTS) await computers.capture('dock', join(SHOTS, `${prefix}-dock.png`));
  await beat();

  await computers.run('dock', `document.querySelector('.dock-hit')?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))`);
  const tip = await until(() => computers.run('dock', `document.querySelector('.dock-tip')?.textContent ?? ''`), 3000);
  const first = computers.computers().find((c) => c.id === ids[0]);
  check('hovering a computer names its chat app, small', tip && tip.includes(first?.platform ?? first?.label ?? ''), tip);
  await sleep(500); // the label fades in
  if (SHOTS) await computers.capture('dock', join(SHOTS, `${prefix}-dock-hover.png`));
  await beat();
  await computers.run('dock', `document.querySelector('.dock-hit')?.dispatchEvent(new PointerEvent('pointerout', { bubbles: true }))`);

  // A click, through the same request the page sends.
  await computers.run('dock', `document.querySelector('.dock-hit')?.click()`);
  const opened = await until(() => computers.ready && computers.win?.isVisible(), 20_000);
  check('clicking a computer opens the Computers window', opened);
  if (!opened) return;
  const win = computers.win.getBounds();
  check('the window opens small, inside the screen', inside(win, area) && win.width <= 520, JSON.stringify(win));
  const tabs = await until(() => computers.run('window', `document.querySelectorAll('.cw-tab').length`), 10_000);
  check('its tabs are the computers', tabs === ids.length, `${tabs} tabs`);
  const front = await computers.run('window', `document.querySelector('.cw-tab[aria-selected="true"]')?.dataset.id ?? ''`);
  check('it opens on the computer that was clicked', front === ids[0], front);
  const status = await until(
    () => computers.run('window', `(() => { const s = document.querySelector('.cw-status'); return s && s.getBoundingClientRect().bottom <= innerHeight ? s.textContent : ''; })()`),
    10_000,
  );
  check('the window keeps its status line in view', status, status);
  if (ids.length > 1) {
    await computers.run('window', `document.querySelectorAll('.cw-tab')[1]?.click()`);
    const switched = await until(() => computers.run('window', `document.querySelector('.cw-tab[aria-selected="true"]')?.dataset.id === ${JSON.stringify(ids[1])}`), 5000);
    check('another tab shows another computer', switched);
    await computers.run('window', `document.querySelectorAll('.cw-tab')[0]?.click()`);
  }
  await sleep(800);
  if (SHOTS) await computers.capture('window', join(SHOTS, `${prefix}-window.png`));
  await beat();

  computers.minimize();
  // On screen as well: it is shown only once it has drawn, so it never flashes black.
  const logos = await until(() => computers.pill?.isVisible() && computers.run('pill', `document.querySelectorAll('.pill-logo').length`), 8000);
  check('minimizing sends the window to the notch, with each computer’s logo', logos === ids.length, `${logos ?? 0} in the notch${computers.pill?.isVisible() ? '' : ', not on screen'}`);
  const pill = computers.pill?.getBounds();
  const display = screen.getPrimaryDisplay().bounds;
  check(
    'the notch hangs from the top centre of the screen',
    pill && pill.y === display.y && Math.abs(pill.x + pill.width / 2 - (display.x + display.width / 2)) <= 1,
    JSON.stringify(pill),
  );
  if (SHOTS) await computers.capture('pill', join(SHOTS, `${prefix}-notch.png`));
  await beat();
  await computers.run('pill', `document.querySelector('.pill')?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))`);
  const rows = await until(() => computers.run('pill', `document.querySelectorAll('.pill-row').length`), 3000);
  check('the notch opens into a list on hover', rows === ids.length, `${rows} rows`);
  await sleep(400);
  if (SHOTS) await computers.capture('pill', join(SHOTS, `${prefix}-notch-open.png`));
  await beat();
  await computers.run('pill', `document.querySelector('.pill-row .pill-btn')?.click()`);
  const back = await until(() => computers.win?.isVisible(), 5000);
  check('opening it from the notch brings the window back', back);
  if (process.platform === 'linux') {
    // Linux lets clicks through an overlay only outside its shape: each is shaped to what it draws.
    const area = (rects) => rects.reduce((sum, r) => sum + r.width * r.height, 0);
    for (const [which, name] of [['dock', 'corner'], ['pill', 'notch']]) {
      const size = computers.windowOf(which)?.getBounds();
      const drawn = computers.shapes.get(which);
      check(`on Linux the ${name} lets clicks through around what it draws`, size && drawn && area(drawn) < size.width * size.height, JSON.stringify(drawn));
    }
  }
}

/** HUSK_DESKTOP_SMOKE=1: two made-up chats' computers, one of them waiting for the person. */
async function smokeComputers() {
  const { check, passed } = checker();
  const at = new Date().toISOString();
  const made = (id, platform, minute) => ({ id, name: id, state: 'running', provider: 'docker', image: 'x', workdir: '/work', createdAt: at, lastUsedAt: at, platform, chatLabel: `${platform} · chat started 09:${minute}` });
  computers.update({
    computers: [made('cmp_smokea1', 'Claude Code', '41'), made('cmp_smokeb2', 'Cursor', '44')],
    activeRuns: [],
    handoffs: [{ handoffId: 'hnd_smoke', runId: 'chat', husk: 'chat', reason: 'Sign in to GitHub', computerId: 'cmp_smokeb2', createdAt: at }],
    activity: {
      cmp_smokea1: { at, tool: 'browser_goto', ok: true, ms: 61, via: 'mcp', summary: 'https://github.com/Hotragn/husk' },
      cmp_smokeb2: { at, tool: 'hand_off', ok: true, ms: 12, via: 'mcp' },
    },
  });
  const standing = await until(() => computers.run('dock', `document.querySelectorAll('.dock-slot').length`), 20_000);
  check('two chats’ computers stand in the corner', standing === 2, `${standing}`);
  if (standing) {
    // Filmed from when the corner has drawn its computers: software WebGL on CI takes a moment.
    const stop = FILM ? await sleep(1500).then(() => filmScreen(FILM)) : null;
    await walkComputers(check, ['cmp_smokea1', 'cmp_smokeb2'], 'desktop');
    if (stop) log(`SMOKE film: ${await stop()} frames of the whole screen`);
  }
  // Closing the console window hides it: a command running in its Terminal keeps running.
  win?.close();
  check('closing the console window hides it, so its Terminal keeps running', win && !win.isDestroyed() && !win.isVisible());
  if (process.platform !== 'win32') check("the person's login shell gave the Husk this app starts its PATH", personsPath);
  // Updates: a packaged app knows where they come from, and installs one only where its signature is checked.
  if (app.isPackaged) {
    check('the packaged app knows where its updates come from', existsSync(join(process.resourcesPath, 'app-update.yml')));
    check('it would only announce an update on this unsigned CI build, not install one', (await isSignedBuild()) === false);
  }
  // The smoke script's stand-in for Ollama answers, so a bot can run with no model and no key.
  if (process.env.OLLAMA_HOST) await smokeBot(check);
  return passed();
}

/** A bot with no tools, made and run through the Husk this app carries: the built-in engine ships with it. */
async function smokeBot(check) {
  const api = (method, path, body) =>
    fetch(`${rec.url}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(rec.token ? { authorization: `Bearer ${rec.token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(60_000),
    }).catch((err) => err);
  const made = await api('POST', '/v1/husks', { spec: { name: 'smoke-bot', persona: 'Answer in one line.', tools: [], triggers: [] } });
  const run = made instanceof Response && made.ok ? await api('POST', '/v1/husks/smoke-bot/run', { input: 'Say hello.' }) : made;
  const said = run instanceof Response ? await run.text() : String(run?.message ?? run);
  check('a bot runs on the built-in engine in the Husk this app carries', run instanceof Response && run.ok && said.includes('Hello from the stub model.'), `${run?.status ?? ''} ${said.slice(0, 240)}`);
}

/**
 * The whole screen, about five times a second, the way a person sees the
 * corner and the notch on their own desktop: JPEG frames in `dir`, named by
 * their time, for the PR tooling to join into a GIF. The made-up computers
 * have nothing to show, so nothing is filmed while their window is open.
 * macOS asks the person before anything records the screen; where that was
 * not allowed already, this films nothing rather than ask.
 */
function filmScreen(dir) {
  if (process.platform === 'darwin' && systemPreferences.getMediaAccessStatus('screen') !== 'granted') {
    log('SMOKE film: this Mac does not allow recording the screen');
    return async () => 0;
  }
  mkdirSync(dir, { recursive: true });
  const display = screen.getPrimaryDisplay();
  const scale = Math.min(1, 1280 / display.size.width);
  const thumbnailSize = { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) };
  const start = Date.now();
  let frames = 0;
  let filming = true;
  const done = (async () => {
    while (filming) {
      const t = Date.now();
      if (!computers.win?.isVisible()) {
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize }).catch(() => []);
        const shot = (sources.find((s) => s.display_id === String(display.id)) ?? sources[0])?.thumbnail;
        if (shot && !shot.isEmpty()) {
          writeFileSync(join(dir, `f${String(frames).padStart(4, '0')}-${t - start}.jpg`), shot.toJPEG(90));
          frames++;
        }
      }
      await sleep(Math.max(0, 200 - (Date.now() - t)));
    }
  })();
  return async () => {
    filming = false;
    await done;
    return frames;
  };
}

/** HUSK_DESKTOP_SMOKE=live: a real chat's computer, on a real Husk. */
async function liveSmoke() {
  const { check, passed } = checker();
  setInterval(() => void poll(), 1000);
  // Someone who said yes at first run: the chat's next call opens its computer's window by itself.
  computers.settings.autoOpen = true;
  computers.since = Date.now();
  // The call that opened it, taken as it opens: a later call must not stand in for it.
  let opened;
  const open = computers.open.bind(computers);
  computers.open = (id, how) => {
    opened ??= { at: Date.now(), call: lastCall };
    return open(id, how);
  };
  check('the desktop app hears the shared Husk’s calls', await until(() => eventsReady, 10_000));
  log('SMOKE live ready');
  const shown = await until(() => computers.win?.isVisible(), 90_000);
  const late = opened?.call ? opened.at - Date.parse(opened.call.at) : undefined;
  check('a chat’s call opens its computer’s window by itself, within 1 s of starting', shown && late !== undefined && late <= 1000, `${late} ms after ${opened?.call?.tool} started`);
  check('the window it opens does not take focus', shown && !computers.win.isFocused());
  // The rest of the walk is someone who opens it themselves.
  delete computers.open;
  computers.settings.autoOpen = false;
  computers.close();
  const id = await until(() => computers.computers().find((c) => c.state === 'running')?.id, 90_000);
  check('a chat’s running computer stands in the corner', id, id);
  if (id) {
    await walkComputers(check, [id], 'live');
    // The keyboard's way in, the app's shortcut: on Linux, where the corner cannot take the keyboard, it opens the window.
    computers.close();
    computers.focusRow();
    check('the keyboard shortcut brings the computers to the keyboard (on Linux, their window)', await until(() => computers.win?.isVisible(), 5000));
    const width = await until(
      () => computers.run('window', `(() => { const i = document.querySelector('.cw-screen img'); return i && i.naturalWidth > 0 ? i.naturalWidth : 0; })()`),
      30_000,
    );
    check('the window shows the computer’s browser live', width, `${width}px wide`);
    if (SHOTS) await computers.capture('window', join(SHOTS, 'live-window.png'));

    // The tray says what the person holds, and its Give back ends it.
    const taken = await fetch(`${rec.url}/v1/computers/${encodeURIComponent(id)}/takeover`, {
      method: 'POST',
      headers: { ...(rec.token ? { authorization: `Bearer ${rec.token}` } : {}), 'x-husk-as': 'person' },
    }).then((r) => r.json(), () => undefined);
    await poll();
    check('the tray lists what the person holds, with Give back', held.length === 1 && held[0].handoffId === taken?.handoffId, JSON.stringify(held));
    check('the tray’s Give back ends the hold', taken?.handoffId ? await giveBack(taken.handoffId) : false);
    await poll();
    check('and then the tray holds nothing', held.length === 0, JSON.stringify(held));
    await sleep(8000); // the chat browses on in the window, for the film

    // Husk dies under the app: the window says so over a cleared screen, and the app starts Husk again.
    const gone = rec.pid;
    process.kill(gone, 'SIGKILL');
    const away = await until(
      () => !answering && computers.run('window', `!!document.querySelector('.cw-banner-away') && !document.querySelector('.cw-screen img')`),
      15_000,
    );
    check('when Husk stops answering, the window says so over a cleared screen', away);
    if (SHOTS) await computers.capture('window', join(SHOTS, 'live-away.png'));
    const back = await until(
      () => answering && rec.pid !== gone && computers.run('window', `!document.querySelector('.cw-banner-away') && document.querySelectorAll('.cw-tab').length > 0`),
      60_000,
    );
    check('the app starts Husk again, and the window comes back', back, `pid ${gone} -> ${rec.pid}`);
  }
  app.exit(passed() ? 0 : 1);
}

/**
 * `Husk --husk-mcp [args]`: be the MCP server a chat app starts. The Linux
 * AppImage needs this: it mounts itself somewhere new on every run, so a chat
 * app cannot be pointed at a file inside it, only at the AppImage itself.
 */
async function runMcp() {
  const at = process.argv.indexOf('--husk-mcp');
  process.argv = [process.execPath, BIN, ...process.argv.slice(at + 1)];
  app.dock?.hide();
  await import(pathToFileURL(BIN).href);
}

/**
 * The PATH the person's own login shell has, before the Husk this app starts
 * inherits this one's: opened from the Finder or a launcher, the app has only
 * the system's, and the Husk would find no Docker CLI and no claude or codex
 * to run a bot on. Asked once, as VS Code does; a shell that says nothing
 * within five seconds leaves the PATH as it was.
 */
/** The login shell gave its PATH (the smoke checks it). */
let personsPath = false;

async function usePersonsPath() {
  if (process.platform === 'win32') return;
  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  // fish keeps PATH as a list, and joins it with spaces when quoted.
  const path = /\/fish$/.test(shell) ? '(string join : $PATH)' : '"$PATH"';
  const printed = await new Promise((resolve) => {
    execFile(shell, ['-ilc', `printf '%s%s%s' '${PATH_MARK}' ${path} '${PATH_MARK}'`], { encoding: 'utf8', timeout: 5000 }, (_err, stdout) => resolve(stdout));
  });
  const found = shellPath(printed, process.env.PATH);
  personsPath = Boolean(found);
  if (found) process.env.PATH = found;
  else log(`${shell} gave no PATH; keeping ${process.env.PATH}`);
}

async function startApp() {
  process.on('uncaughtException', (err) => log(`error: ${err.stack ?? err}`));
  process.on('unhandledRejection', (err) => log(`error: ${err?.stack ?? err}`));
  if (!app.requestSingleInstanceLock()) {
    app.exit(0);
    return;
  }
  app.on('second-instance', () => openWindow());
  app.on('before-quit', () => {
    quitting = true;
  });
  // Closing the window leaves Husk in the tray; chats keep their computers.
  app.on('window-all-closed', () => {});

  await app.whenReady();
  // A Mac app run from the disk image or from Downloads gets a path that goes
  // away, and chat apps would be pointed at it. Move it first.
  if (process.platform === 'darwin' && app.isPackaged && !app.isInApplicationsFolder() && !SMOKE) {
    const { response } = await dialog.showMessageBox({
      message: 'Move Husk to your Applications folder?',
      detail: 'Your chat apps start Husk from where it is installed, so it needs a place that stays put.',
      buttons: ['Move to Applications', 'Not now'],
    });
    if (response === 0 && app.moveToApplicationsFolder()) return;
    log('running outside Applications; chat apps connected from here may lose Husk when it moves');
  }
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.on('click', () => openWindow());
  refreshTray(trayStatus(undefined));
  await usePersonsPath();
  try {
    rec = await ensureHusk();
  } catch (err) {
    log(`Husk could not start: ${err.stack ?? err}`);
    tray.setToolTip(`Husk could not start: ${err.message}`);
    new Notification({ title: 'Husk could not start', body: err.message }).show();
    return;
  }
  computers = new Computers({ rec: () => rec, icon: ICON, onConsole: () => openWindow(), onRefresh: () => void poll(), giveBack });
  if (!globalShortcut.register(ROW_KEYS, () => computers.focusRow())) log(`${ROW_KEYS} belongs to another app: the tray lists the computers instead`);
  app.on('will-quit', () => globalShortcut.unregisterAll());
  // A Mac's Dock icon, or Cmd-Tab, with no window showing: the console comes back. (A Mac activates the app as it launches too.)
  if (!SMOKE && !LIVE) {
    app.on('activate', () => openWindow());
    void followApp();
    if (app.isPackaged) void watchUpdates({ log, onNews: hearNews });
  }
  watchCalls();
  if (LIVE) {
    void liveSmoke();
    return;
  }
  openWindow(SMOKE ? 'husks' : firstRun() ? 'connect' : undefined);
  if (!SMOKE) void askAutoOpen();
  await poll();
  setInterval(() => void poll(), POLL_MS);
}

if (process.argv.includes('--husk-mcp')) void runMcp();
else void startApp();
