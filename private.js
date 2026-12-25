// Private and Tor windows: their own throwaway sessions, site permission prompts, and the Tor process.
const { app, session, Menu, dialog, desktopCapturer, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const net = require('net');
const S = require('./state');
const Files = require('./files');
const Win = require('./windows');
const Guard = require('./guard');
const Tabs = require('./tabs');
const Commands = require('./commands');
const Autofill = require('./autofill');
const Downloads = require('./downloads');
const Player = require('./player');

// Private windows share one in-memory session ('bastion-private', no "persist:"), Tor windows another ('bastion-tor') that
// goes through a tor process Bastion runs. Neither records history, closed tabs/windows, favicons or session restore,
// and each session's cookies, cache and storage are wiped when its last window closes.
const isPrivate = (w) => w.kind !== 'normal';
function sessionFor(kind) {
  if (kind === 'normal') return watchFullscreen(S.ses);
  const s = watchFullscreen(session.fromPartition(kind === 'tor' ? 'bastion-tor' : 'bastion-private'));
  Downloads.watchDownloads(s);
  if (!Autofill.watchedPw.has(s)) { Autofill.watchedPw.add(s); Autofill.watchPasswords(s); }
  if (S.shields && !shieldedSessions.has(s)) { shieldSession(s); shieldedSessions.add(s); }
  Player.servePlayer(s);
  return s;
}
// A page asks for fullscreen just before the window would go fullscreen (enter-html-full-screen comes later): cover the
// tabs now, and on macOS make the window non-fullscreenable for the moment, so Electron keeps the page fullscreen inside the
// window (Esc still works) and coverScreen fills the screen instead. A window already in macOS fullscreen stays as it is.
// Site permissions, like Chrome: harmless ones are granted, the ones that reach your camera, microphone, location, clipboard,
// screen or other apps are asked for in a prompt (the answer kept for that site until Bastion quits, or until a private
// session ends), and the rest are refused. Tor windows refuse those too, without asking: they'd identify you.
const SITE_ALLOW = new Set(['fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-sanitized-write', 'mediaKeySystem', 'speaker-selection']);
const SITE_ASK = {
  media: (d) => `use ${[d.mediaTypes?.includes('video') && 'your camera', d.mediaTypes?.includes('audio') && 'your microphone'].filter(Boolean).join(' and ') || 'your camera and microphone'}`,
  geolocation: () => 'use your location',
  notifications: () => 'show notifications',
  'clipboard-read': () => 'see what you copy (read the clipboard)',
  'display-capture': () => 'share your screen',
  midiSysex: () => 'control your MIDI devices',
  openExternal: (d) => `open ${d.externalURL ? `“${String(d.externalURL).split(':')[0]}:” links in another app` : 'another app'}`,
};
const siteAnswers = new WeakMap(); // session -> Map(`${origin} ${permission}` -> true | false | Promise while asking)
const answersOf = (s) => siteAnswers.get(s) || siteAnswers.set(s, new Map()).get(s);
// What an answer covers: the camera and the microphone each, and each kind of link to another app, not all of them.
const answerKeys = (origin, permission, d) => (permission === 'media' ? (d.mediaTypes?.length ? d.mediaTypes : ['audio', 'video'])
  : permission === 'openExternal' ? [String(d.externalURL || '').split(':')[0].toLowerCase()] : ['']).map((x) => `${origin} ${permission} ${x}`);
function askSite(s, wc, permission, details) {
  const t = Win.pageTab(wc.id);
  const origin = Autofill.originOf(details.requestingUrl || wc.getURL());
  if (!t || !origin || t.w.kind === 'tor') return Promise.resolve(false);
  const keys = answerKeys(origin, permission, details), answers = answersOf(s);
  if (keys.every((k) => answers.has(k))) return Promise.all(keys.map((k) => answers.get(k))).then((all) => all.every(Boolean));
  const asking = dialog.showMessageBox(t.win || t.w.win, { type: 'question', message: `Allow ${Autofill.hostLabel(origin)} to ${SITE_ASK[permission](details)}?`,
    buttons: ['Allow', 'Don’t Allow'], defaultId: 1, cancelId: 1 }).then(({ response }) => response === 0, () => false)
    .then((ok) => { for (const k of keys) answers.set(k, ok); return ok; });
  for (const k of keys) answers.set(k, asking); // a second request while the prompt is up waits for the same answer
  return asking;
}
// An address for another app (mailto:, tel:, zoommtg: ...), not one Bastion shows itself. One a page opens in a new window
// asks first, like a link in the page does.
const INSIDE = /^(https?|wss?|ftp|file|filesystem|about|data|blob|javascript|view-source|bastion|chrome[\w-]*|devtools):/i;
const isOutside = (url) => /^[a-z][a-z\d+.-]*:/i.test(url) && !INSIDE.test(url);
async function openOutside(tab, url) {
  const wc = tab.view.webContents;
  if (wc && await askSite(tab.w.ses, wc, 'openExternal', { externalURL: url })) shell.openExternal(url).catch(() => {}); // no app for it
}
const fullscreenWatched = new WeakSet();
function watchFullscreen(s) {
  if (fullscreenWatched.has(s)) return s;
  fullscreenWatched.add(s);
  s.setPermissionRequestHandler((wc, permission, cb, details) => {
    const t = permission === 'fullscreen' && Win.tabOf(wc.id);
    if (t) {
      if (process.platform === 'darwin' && !t.w.win.isFullScreen() && !t.w.htmlFull) { t.w.videoCover = true; t.w.win.setFullScreenable(false); }
      Tabs.startHtmlFull(t.w, wc.id);
      setTimeout(() => { if (t.w.htmlFull === wc.id && !t.w.htmlEntered) Tabs.endHtmlFull(t.w); }, 2000); // asked but never went fullscreen
    }
    if (SITE_ALLOW.has(permission)) return cb(true);
    if (!SITE_ASK[permission]) return cb(false);
    askSite(s, wc, permission, details || {}).then(cb);
  });
  // What pages see when they check first (Notification.permission, navigator.permissions): only what's really granted.
  s.setPermissionCheckHandler((wc, permission, origin, d) => {
    if (SITE_ALLOW.has(permission)) return true;
    if (!SITE_ASK[permission] || !wc) return false;
    const mediaTypes = ['audio', 'video'].includes(d?.mediaType) ? [d.mediaType] : null;
    return answerKeys(Autofill.originOf(origin) || origin, permission, { mediaTypes }).every((k) => answersOf(s).get(k) === true);
  });
  // Screen sharing, once allowed (display-capture above): macOS's own picker chooses the window or screen; before macOS 15, the main screen.
  s.setDisplayMediaRequestHandler((_, cb) => {
    const none = () => { try { cb({}); } catch {} }; // Electron throws as it refuses
    desktopCapturer.getSources({ types: ['screen'] }).then(([video]) => (video ? cb({ video }) : none()), none);
  }, { useSystemPicker: true });
  return s;
}
const shieldedSessions = new Set();
// enableBlockingInSession can only be used once: it also registers app-wide IPC handlers, which already serve every
// session. So for these sessions add just its per-session parts: the cosmetic-filter preload and the request hooks.
function shieldSession(s) {
  s.registerPreloadScript({ type: 'frame', filePath: require.resolve('@ghostery/adblocker-electron-preload') });
  s.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (d, cb) => S.shields.onHeadersReceived(d, cb));
  shieldExtras(s);
}
// Guard's own parts, beyond the engine: cookie stripping on requests, and the in-page protections (ui/shields.js).
function shieldExtras(s) {
  Player.hookRequests(s); // replaces the engine's own request hook with one that also opens Bastion Player
  s.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'ui', 'shields.js') });
}

// ⌥⇧⌘W / ⌃⇧⌘W / ⌃⌥⇧⌘W / ⌃⌥⌘W: close every private, Tor, private and Tor, or normal
// window; the last private or Tor window to close wipes that session (and stops tor).
// With only normal windows open, closing them all quits, so quit outright: the
// session is kept and they come back on the next launch.
function closeNormalWindows() {
  if ([...Win.windows].every((w) => !isPrivate(w))) return app.quit();
  closeWindowsOf('normal');
}
// One at a time, like closing them by hand: each 'close' handler sees the windows that are
// really still open, so the last normal window goes to the session, not Reopen Closed Window.
// ⌃⌘W: close every window by hand, private and Tor first, so the last normal window is
// the one kept for the next launch and the others go to Reopen Closed Window. Bastion
// quits after the last one, like closing them all yourself (⌘Q keeps them all instead).
async function closeAllWindows() {
  if (await closeWindowsOf('private', 'tor')) await closeWindowsOf('normal');
}

// False if you kept one (unsaved changes): the rest stay open too.
async function closeWindowsOf(...kinds) {
  for (const w of [...Win.windows]) {
    if (!Win.live(w) || !kinds.includes(w.kind)) continue;
    const closed = new Promise((done) => w.win.once('closed', done));
    w.win.close();
    if (w.asking && !(await w.asking)) return false;
    await closed;
  }
  return true;
}

function dropDownloads(s) { // like Chrome: a private download stops with its windows
  for (const d of S.downloads) if (d.ses === s) d.item?.cancel();
  S.downloads = S.downloads.filter((d) => d.ses !== s);
}
function endPrivate(kind) {
  const s = sessionFor(kind);
  dropDownloads(s);
  Tabs.closePopupsOf(s);
  s.clearStorageData().catch(() => {});
  s.clearCache().catch(() => {});
  s.clearAuthCache().catch(() => {});
  siteAnswers.delete(s); // its permission answers go with it
  if (![...Win.windows].some(isPrivate)) { Guard.privateAllow.clear(); Guard.privateSites.clear(); }
  if (kind === 'tor') stopTor();
}

// A private tab's icon is fetched through its own session (Tor for Tor windows) and kept only in memory,
// so the UI never loads it from the site itself.
async function privateFavicon(tab, iconUrl) {
  const pageUrl = tab.view.webContents.getURL();
  let data = iconUrl?.startsWith('data:image/') ? iconUrl : '';
  if (!data && /^https?:/.test(iconUrl || '')) {
    try {
      const res = await tab.w.ses.fetch(iconUrl);
      const type = (res.headers.get('content-type') || '').split(';')[0];
      if (res.ok && type.startsWith('image/')) data = `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
    } catch {}
  }
  if (!tab.view.webContents || tab.view.webContents.isDestroyed() || tab.view.webContents.getURL() !== pageUrl || data.length > 64e3) return;
  tab.favicon = data;
  Commands.sendState(tab.w);
}

// tor: { proc, port, progress (0-100), failed } while it runs. Bastion starts it for the first Tor window and stops it
// with the last one (and on quit). Its data folder only holds Tor's network cache, not browsing data.
let tor = null;
const TOR_PATHS = ['/opt/homebrew/bin/tor', '/usr/local/bin/tor'];
const torBinary = () => [...TOR_PATHS, ...(process.env.PATH || '').split(':').map((d) => path.join(d, 'tor'))].find((p) => p && fs.existsSync(p));
const torStatus = () => (!tor ? 'Tor is not running' : tor.failed ? 'Tor failed to start'
  : tor.progress >= 100 ? 'Connected to Tor'
  : tor.stuck ? `Can’t reach Tor (${tor.progress}%): this network may block it` // tor keeps retrying
  : `Connecting to Tor… ${tor.progress}%`);
const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

function torChanged() {
  for (const w of Win.windows) {
    if (w.kind !== 'tor' || !Win.live(w)) continue;
    Commands.sendState(w);
    for (const t of w.tabs.values()) if (Win.isNewTab(t.view.webContents.getURL())) t.view.webContents.executeJavaScript(`setTor(${JSON.stringify(torStatus())})`).catch(() => {});
  }
}

let torStarting = null; // two quick ⌥⇧⌘N presses share one start
function startTor() {
  if (tor) return Promise.resolve(tor);
  return (torStarting ||= launchTor().finally(() => { torStarting = null; }));
}
async function launchTor() {
  const bin = torBinary();
  if (!bin) return null;
  const port = await freePort();
  const dir = Files.dataFile('tor');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const proc = spawn(bin, [
    '--SocksPort', `127.0.0.1:${port}`,
    '--DataDirectory', dir,
    '--ClientOnly', '1',
    '--__OwningControllerProcess', String(process.pid), // tor exits by itself if Bastion crashes
    '--Log', 'notice stdout',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const t = { proc, port, progress: 0, failed: false, stuck: false };
  tor = t;
  let buf = '';
  proc.stdout.on('data', (d) => {
    buf += d;
    for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
      const line = buf.slice(0, n);
      const m = /Bootstrapped (\d+)%/.exec(line);
      if (tor !== t) continue;
      if (m) { t.progress = Number(m[1]); t.stuck = false; torChanged(); }
      else if (/Problem bootstrapping/.test(line) && !t.stuck) { t.stuck = true; torChanged(); }
    }
  });
  proc.on('error', () => { t.failed = true; torChanged(); });
  proc.on('exit', () => { if (tor === t) { t.failed = t.progress < 100 || !S.quitting; torChanged(); tor = null; } });
  // Every request from Tor windows goes through tor's SOCKS port (host names are resolved by Tor too), localhost included.
  await sessionFor('tor').setProxy({ proxyRules: `socks5://127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' });
  return t;
}

function stopTor() {
  if (!tor) return;
  const { proc } = tor;
  tor = null;
  proc.kill();
}

// ⌥⇧⌘N. The proxy is in place before the window exists, so a Tor window never sends anything outside Tor.
async function openTorWindow(from) {
  if (!torBinary()) {
    dialog.showMessageBox(Win.live(from) ? from.win : undefined, { type: 'info', message: 'Tor isn’t installed', detail: 'Tor windows need the tor program. Install it with Homebrew:\n\nbrew install tor\n\nthen try again.', buttons: ['OK'] });
    return;
  }
  try { await startTor(); } catch (e) { console.error('Tor failed to start:', e); return; }
  Win.createWindow(Tabs.besides(from), false, 'tor');
}

// ⇧⌘U (as in Tor Browser): close every Tor window, wipe the Tor session, restart tor (all new circuits) and open a
// fresh Tor window where the old one was. The new window opens before the old ones close, so the app doesn't quit.
async function newTorIdentity(from) {
  const old = [...Win.windows].filter((w) => w.kind === 'tor' && Win.live(w));
  if (!old.length) return;
  const here = Win.live(from) && from.kind === 'tor' ? from : old[0];
  if (!Commands.ask(here, 'New Tor identity?', 'All Tor windows and tabs will close, their cookies and site data will be wiped, and Tor will reconnect with new circuits.', 'New Identity')) return;
  const bounds = here.win.getBounds();
  for (const w of old) { // stop their pages first, so nothing can set cookies again after the wipe
    w.win.hide();
    const pages = [...w.tabs.values()].map((t) => t.view.webContents);
    w.tabs.clear(); // first: a tab closing on its own would close its window
    for (const wc of pages) wc.close();
  }
  stopTor();
  const s = sessionFor('tor');
  dropDownloads(s); // the new identity must not carry on the old one's
  Tabs.closePopupsOf(s);
  await Promise.all([s.clearStorageData(), s.clearCache(), s.clearAuthCache(), s.closeAllConnections()].map((p) => p.catch(() => {})));
  try { await startTor(); } catch (e) { console.error('Tor failed to start:', e); }
  Win.createWindow({ bounds }, false, 'tor');
  for (const w of old) w.win.close();
}

// Clicking the Private / Tor badge: Tor windows get their status and New Tor Identity,
// private windows a reminder and the private window commands.
function showModeMenu(w, at) {
  if (!Win.live(w) || !isPrivate(w)) return;
  Menu.buildFromTemplate(w.kind === 'tor' ? [
    { label: torStatus(), enabled: false },
    { type: 'separator' },
    { label: 'New Tor Identity', accelerator: 'Shift+CmdOrCtrl+U', click: () => newTorIdentity(w) },
    { type: 'separator' },
    { label: 'Close All Tor Windows', accelerator: 'Ctrl+Shift+CmdOrCtrl+W', click: () => closeWindowsOf('tor') },
  ] : [
    { label: 'Private window: nothing is kept', enabled: false },
    { type: 'separator' },
    { label: 'New Private Window', accelerator: 'Shift+CmdOrCtrl+N', click: () => Win.createWindow(Tabs.besides(w), false, 'private') },
    { label: 'New Private Window with Tor', accelerator: 'Alt+Shift+CmdOrCtrl+N', click: () => openTorWindow(w) },
    { type: 'separator' },
    { label: 'Close All Private Windows', accelerator: 'Alt+Shift+CmdOrCtrl+W', click: () => closeWindowsOf('private') },
  ]).popup({ window: w.win, x: Math.round(at?.x ?? 100), y: Math.round(at?.y ?? 80) });
}

// ⌥⇧⌘U: the Private / Tor badge menu, under the badge.
async function showActiveModeMenu(w) {
  if (!Win.live(w) || !isPrivate(w)) return;
  const r = await w.win.webContents.executeJavaScript("(() => { const r = document.getElementById('mode')?.getBoundingClientRect(); return r && [r.left, r.bottom + 4]; })()").catch(() => null);
  if (Win.live(w)) showModeMenu(w, r ? { x: r[0], y: r[1] } : null);
}

Object.assign(module.exports, {
  isPrivate, isOutside, openOutside, sessionFor, shieldExtras, closeNormalWindows, closeAllWindows, closeWindowsOf, endPrivate, privateFavicon,
  torStatus, stopTor, openTorWindow, newTorIdentity, showModeMenu, showActiveModeMenu
});
