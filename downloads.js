// Downloads: saving files, the downloads menu and badge, Download Addresses, and resuming after sleep or a dropped connection.
const { app, Menu, clipboard, dialog, shell, powerSaveBlocker } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const S = require('./state');
const Win = require('./windows');
const Tabs = require('./tabs');
const Overlays = require('./overlays');
const Toast = require('./toast');
const Commands = require('./commands');

// Files go straight to ~/Downloads. The toolbar's download button appears with the first download (or while the tab
// shows a PDF, to save it), shows progress while any runs, and lists them (click or ⌥⌘L). Each window
// lists only its own session's downloads, so private and Tor ones never show in a normal window; those lists, and any
// of their downloads still running, go when the last private / Tor window closes. Not kept after quitting.
// While anything downloads, the Mac is kept from idle sleep. Closing the lid still sleeps it (no app can stop that,
// short of clamshell mode on power with an external display), so a download cut off by sleep resumes on wake.
let awakeBlocker = null;
let downloadSeq = 0;
let downloadsTimer = null;
const watchedSessions = new Set();
function freeDownloadPath(dir, name) {
  const taken = (p) => fs.existsSync(p) || S.downloads.some((d) => d.path === p);
  const ext = path.extname(name), base = path.basename(name, ext) || 'download';
  let p = path.join(dir, base + ext);
  for (let i = 1; taken(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}
function watchDownloads(s) {
  if (watchedSessions.has(s)) return;
  watchedSessions.add(s);
  s.on('will-download', (_, item, wc) => {
    // A link that opened a new tab only to download leaves nothing in it: close it.
    const t = wc && Win.tabOf(wc.id);
    if (t && !t.later && /^(about:blank)?$/.test(wc.getURL()) && t.w.tabs.size > 1) setImmediate(() => { if (!wc.isDestroyed()) Tabs.closeTab(wc.id, t.opener); });
    let d = resuming.get(item.getSavePath()); // Resume from Copied Address: the same entry carries on, in the same file
    if (d) {
      resuming.delete(d.path);
      Object.assign(d, { item, dl: item, state: 'progressing' });
    } else {
      item.setSavePath(freeDownloadPath(app.getPath('downloads'), item.getFilename() || 'download'));
      d = { id: ++downloadSeq, ses: s, name: path.basename(item.getSavePath()), path: item.getSavePath(), received: 0, total: item.getTotalBytes(), state: 'progressing', item, dl: item };
      S.downloads.push(d);
      const finished = S.downloads.filter((x) => !x.item);
      if (finished.length > 30) S.downloads = S.downloads.filter((x) => x !== finished[0]);
    }
    d.url = item.getURL();
    item.on('updated', (_, state) => {
      d.received = item.getReceivedBytes();
      d.total = item.getTotalBytes();
      d.state = state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing';
      if (!downloadsTimer) downloadsTimer = setTimeout(sendDownloads, 250);
    });
    item.on('done', (_, state) => { // 'on': a download resumed after an interruption finishes again
      d.received = item.getReceivedBytes();
      d.state = state; // completed | cancelled | interrupted
      d.item = null;
      if (state === 'completed') {
        // macOS's "downloaded from the internet" mark, as other browsers set it: Gatekeeper checks an app or script before it first opens.
        execFile('xattr', ['-w', 'com.apple.quarantine', `0083;${Math.floor(Date.now() / 1000).toString(16)};Bastion;`, d.path], () => {});
        app.dock?.downloadFinished(d.path); // bounces the Dock's Downloads stack
      }
      if (state !== 'interrupted') d.dl = null; // only an interrupted one can be resumed
      sendDownloads();
    });
    if (item.getState() === 'interrupted') item.resume(); // createInterruptedDownload's item waits for resume()
    sendDownloads();
  });
}
// Quitting cancels what's still downloading, so ask first (once: an update asks before it starts quitting). True: go ahead.
let quitAgreed = false;
function okToQuit() {
  const n = S.downloads.filter((d) => d.item).length;
  const w = Win.focusedW();
  const o = { type: 'warning', message: `Quit and cancel ${n === 1 ? 'a download' : `${n} downloads`}?`, detail: 'What has been downloaded so far is deleted.', buttons: ['Quit', 'Keep Downloading'], defaultId: 1, cancelId: 1 };
  return (quitAgreed ||= !n || (Win.live(w) ? dialog.showMessageBoxSync(w.win, o) : dialog.showMessageBoxSync(o)) === 0);
}
// The toolbar button's state, per window: how many downloads, how many running, and their overall progress (0..1, or -1 if unknown).
function sendDownloads() {
  clearTimeout(downloadsTimer);
  downloadsTimer = null;
  const busy = S.downloads.some((d) => d.item && d.state === 'progressing');
  if (busy && awakeBlocker === null) awakeBlocker = powerSaveBlocker.start('prevent-app-suspension');
  else if (!busy && awakeBlocker !== null) { powerSaveBlocker.stop(awakeBlocker); awakeBlocker = null; }
  for (const w of Win.windows) {
    if (!Win.live(w)) continue;
    const mine = S.downloads.filter((d) => d.ses === w.ses);
    const running = mine.filter((d) => d.item);
    const total = running.reduce((n, d) => n + d.total, 0);
    const progress = !running.length ? 1 : running.some((d) => !d.total) ? -1 : running.reduce((n, d) => n + d.received, 0) / total;
    w.win.webContents.send('downloads', { count: mine.length, running: running.length, progress });
  }
}
const fmtBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
function downloadStatus(d) {
  if (d.state === 'completed') return fmtBytes(d.received);
  if (d.state === 'cancelled') return 'Cancelled';
  if (d.state === 'interrupted') return 'Failed';
  const pct = d.total ? `${Math.floor((d.received / d.total) * 100)}%` : fmtBytes(d.received);
  return d.state === 'paused' ? `Paused, ${pct}` : pct;
}
// ⌥⌘L or the download button: Save PDF when the tab shows one, then the downloads, newest first; a finished file
// opens on click, a running one offers Pause / Cancel.
async function showDownloadsMenu(w, at) {
  const copied = await copiedAddress();
  if (!Win.live(w)) return;
  const mine = S.downloads.filter((d) => d.ses === w.ses).reverse();
  const items = mine.map((d) => {
    const label = `${d.name}  —  ${downloadStatus(d)}`;
    const there = d.state === 'completed' && fs.existsSync(d.path);
    const copyLink = { label: 'Copy Download Address', enabled: /^https?:/i.test(d.url || ''), click: () => clipboard.writeText(d.url) };
    if (d.item) return { label, submenu: [
      d.item.isPaused() ? { label: 'Resume', click: () => d.item?.canResume() && d.item.resume() } : { label: 'Pause', click: () => d.item?.pause() },
      { label: 'Cancel', click: () => d.item?.cancel() },
      { type: 'separator' },
      copyLink,
    ] };
    if (d.state === 'interrupted' && d.dl) return { label, submenu: [
      { label: 'Resume', enabled: d.dl.canResume(), click: () => resumeDownload(d) },
      { label: 'Resume from Copied Address', enabled: !!copied && fs.existsSync(d.path), click: () => resumeFromAddress(d, copied) },
      { type: 'separator' },
      copyLink,
      { label: 'Remove from List', click: () => { S.downloads = S.downloads.filter((x) => x !== d); sendDownloads(); } },
    ] };
    return { label, submenu: [
      { label: 'Open', enabled: there, click: () => shell.openPath(d.path) },
      { label: 'Show in Finder', enabled: there, click: () => shell.showItemInFolder(d.path) },
      { type: 'separator' },
      copyLink,
      { label: 'Remove from List', click: () => { S.downloads = S.downloads.filter((x) => x !== d); sendDownloads(); } },
    ] };
  });
  const pdf = w.tabs.get(w.activeId)?.pdf && Tabs.active(w);
  Menu.buildFromTemplate([
    ...(pdf ? [{ label: 'Save PDF to Downloads', click: () => pdf.isDestroyed() || pdf.downloadURL(pdf.getURL()) }, { type: 'separator' }] : []),
    ...(items.length ? items : [{ label: 'No downloads', enabled: false }]),
    { type: 'separator' },
    { label: 'Download Addresses…', accelerator: 'Shift+CmdOrCtrl+L', click: () => showDownloadPanel(w) },
    { label: 'Open Downloads Folder', click: () => shell.openPath(app.getPath('downloads')) },
    { label: 'Clear Finished Downloads', enabled: mine.some((d) => !d.item), click: () => { S.downloads = S.downloads.filter((d) => d.ses !== w.ses || d.item); sendDownloads(); } },
  ]).popup({ window: w.win, x: Math.round(at?.x ?? 100), y: Math.round(at?.y ?? 80) });
}
// Download Addresses (⇧⌘L), like a download manager's link grabber: a panel under the toolbar takes one or more
// addresses, pasted from another browser, a chat or a text file, filled in from the clipboard when it holds some.
// Each http(s) address downloads in this window's session, so a private window's downloads stay private.
// The requests carry Bastion's cookies, not another browser's, so an address that needs that browser's sign-in fails here.
const DL_W = 380;
const DL_H = 236; // must fit ui/dl-address.html
const addressesIn = (text) => [...new Set(text.match(/https?:\/\/[^\s"'<>]+/gi) || [])];
async function showDownloadPanel(w) {
  const text = addressesIn(await clipboard.readText()).join('\n'); // Electron's clipboard reads are async
  if (!Win.live(w)) return;
  Overlays.hideOverlays(w);
  const [width] = w.win.getContentSize();
  w.win.contentView.addChildView(w.dlView);
  w.dlView.setBounds({ x: Math.max(8, Math.round((width - DL_W) / 2)), y: Win.uiTop() - 4, width: DL_W, height: DL_H });
  w.dlView.webContents.send('edit', { text });
  w.dlView.setVisible(true);
  w.dlView.webContents.focus();
}
function downloadAddresses(w, text) {
  if (!Win.live(w)) return;
  const addresses = addressesIn(text);
  if (!addresses.length) return Toast.showToast(w, 'No download addresses found');
  if (addresses.length > 5 && !Commands.ask(w, `Download ${addresses.length} addresses?`, addresses.slice(0, 5).join('\n') + '\n…', 'Download')) return;
  for (const u of addresses) w.ses.downloadURL(u);
  Toast.showToast(w, addresses.length === 1 ? 'Downloading 1 address' : `Downloading ${addresses.length} addresses`);
}
function resumeDownload(d) {
  if (d.state !== 'interrupted' || !d.dl?.canResume()) return;
  d.item = d.dl;
  d.state = 'progressing';
  d.dl.resume();
  sendDownloads();
}
// Resume from Copied Address: a failed download (its address expired, say) carries on from the bytes already in its file,
// fetched from a new address for the same file. The server is asked for the rest only if the file is unchanged
// (its ETag / Last-Modified); a different file, or a server that can't send part of one, starts over from zero.
const resuming = new Map(); // path -> download entry, until will-download picks the new item up
const copiedAddress = async () => { const t = (await clipboard.readText()).trim(); return /^https?:\/\/\S+$/i.test(t) ? t : ''; };
function resumeFromAddress(d, url) {
  const old = d.dl;
  if (d.state !== 'interrupted' || !old || !fs.existsSync(d.path)) return;
  resuming.set(d.path, d);
  d.ses.createInterruptedDownload({
    path: d.path, urlChain: [url], offset: fs.statSync(d.path).size, length: d.total || 0,
    lastModified: old.getLastModifiedTime(), eTag: old.getETag(), startTime: old.getStartTime(),
  });
}
// After sleep the network takes a moment to come back; then pick up whatever sleep cut off (tried twice).
function resumeAfterWake() {
  for (const delay of [5000, 20000]) setTimeout(() => S.downloads.forEach(resumeDownload), delay);
}

// Keyboard: under the download button if it shows, else at the right of the toolbar.
async function showActiveDownloadsMenu(w) {
  if (!Win.live(w)) return;
  const r = await w.win.webContents.executeJavaScript("(() => { const b = document.getElementById('downloads-btn'); if (!b || b.hidden) return null; const r = b.getBoundingClientRect(); return [r.left, r.bottom + 4]; })()").catch(() => null);
  const [width] = w.win.getContentSize();
  if (Win.live(w)) showDownloadsMenu(w, r ? { x: r[0], y: r[1] } : { x: width - 220, y: Win.uiTop() - 4 });
}

Object.assign(module.exports, {
  watchDownloads, okToQuit, sendDownloads, showDownloadsMenu, showDownloadPanel, downloadAddresses, resumeAfterWake,
  showActiveDownloadsMenu
});
