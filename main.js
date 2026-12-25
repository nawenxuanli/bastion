// Bastion's main process: starts the app, loads the modules and wires app events.
const { app, session, powerMonitor, protocol } = require('electron');
// bastion://player/<id>: the YouTube player page (see player.js). Standard and secure, so it can embed YouTube.
protocol.registerSchemesAsPrivileged([{ scheme: 'bastion', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
require('./boot'); // first: picks the profile and sets the data folder before any other module reads it
const { pathToFileURL } = require('url');
const B = require('./bookmarks');
const S = require('./state');
const Files = require('./files');
const Win = require('./windows');
const Guard = require('./guard');
const Data = require('./data');
const Tabs = require('./tabs');
const Menus = require('./menus');
const Autofill = require('./autofill');
const Downloads = require('./downloads');
const Private = require('./private');
const Player = require('./player');
const Updater = require('./updater');
const Archives = require('./archives');
const Settings = require('./settings');
// These register IPC and app event handlers when loaded, though main.js calls nothing in them.
require('./commands');
require('./profiles');

// Links and files from other apps (macOS sends these to the default browser), possibly before the first window exists.
const openExternal = (url) => Win.whenWindows(() => Tabs.createTab(Win.frontWindow(), url));
app.on('open-url', (e, url) => { e.preventDefault(); if (/^https?:/i.test(url)) openExternal(url); });
app.on('open-file', (e, file) => { e.preventDefault(); if (/\.webarchive$/i.test(file)) Archives.openWebarchive(file); else openExternal(pathToFileURL(file).href); });

// ---------- app ----------
// Present as plain Chrome so sites don't serve "unsupported browser" pages.
app.userAgentFallback = app.userAgentFallback.replace(/ (Electron|bastion-browser)\/\S+/g, '');

app.whenReady().then(async () => {
  const firstRun = !require('fs').existsSync(Files.storePath()); // no settings saved yet: a new install or a new profile
  Files.loadStore();
  S.bookmarks = Files.readJson('bookmarks.json');
  S.folders = B.migrateFolders(Files.readJson('folders.json'));
  S.history = Files.readJson('history.json');
  S.closedTabs = Files.readJson('closed-tabs.json');
  S.closedWindows = Files.readJson('closed-windows.json');
  S.favicons = { ...Files.readJson('favicons.json') };
  S.ses = session.fromPartition('persist:browsing');
  Downloads.watchDownloads(S.ses);
  Player.servePlayer(S.ses);
  Autofill.watchPasswords(S.ses);
  S.passwords = Files.readJson('passwords.json');
  Autofill.loadAutofill();
  setTimeout(Updater.autoUpdateCheck, 10e3); // after the windows are back
  setInterval(Updater.autoUpdateCheck, 864e5);
  powerMonitor.on('resume', Downloads.resumeAfterWake);
  powerMonitor.on('shutdown', () => { poweringOff = Date.now(); });
  try { await Guard.setupShields(); } catch (e) { console.error('Guard failed to load, browsing unprotected:', e); }

  Menus.buildMenu();
  const lastSession = Files.readJson('session.json');
  // Older versions saved one window as { active, tabs }.
  const saved = Array.isArray(lastSession.windows) ? lastSession.windows : Array.isArray(lastSession.tabs) ? [lastSession] : [];
  Archives.pruneArchives(lastSession, S.closedTabs, S.closedWindows);
  const opened = saved.filter((s) => s?.tabs?.some(Boolean)).map((s) => Win.createWindow(s));
  const urls = process.argv.filter((a) => /^https?:\/\//.test(a));
  const opens = S.pendingOpens;
  S.pendingOpens = null;
  if (!opened.length) Win.createWindow({ tabs: [] }, urls.length + opens.length > 0);
  for (const u of urls) Tabs.createTab([...Win.windows][0], u);
  for (const open of opens) open();
  if (firstRun) { Files.saveStore(); Settings.showSettings('welcome'); } // saved now, so it shows once even if Bastion doesn't quit cleanly
});

// The last normal window, if it closed and none opened since, comes back from the session: don't list it as closed as well.
function dropLastClosed() {
  if (!S.closedWindows.includes(S.lastClosed)) return;
  S.closedWindows = S.closedWindows.filter((x) => x !== S.lastClosed);
  Data.saveClosedWindows();
}
let askingToQuit = null, poweringOff = 0;
// Save all windows before they start closing, so quitting brings every window back.
app.on('before-quit', (e) => {
  // Unsaved changes? Asking takes a moment, so quit again after it. Not while the Mac shuts down or logs out: stopping a
  // quit, even for a moment, cancels that. (A minute: another app may have cancelled it.)
  if (!S.quitAgreed && Date.now() - poweringOff > 60_000 && Win.openPages().length) {
    e.preventDefault();
    askingToQuit ??= Tabs.okToLose(Win.openPages(), 'Quit Bastion?', 'Quit').then((ok) => {
      askingToQuit = null;
      if (ok) { S.quitAgreed = true; app.quit(); }
    });
    return;
  }
  S.quitAgreed = false;
  if (!Downloads.okToQuit()) {
    e.preventDefault();
    if (!Win.windows.size) { dropLastClosed(); Win.createWindow(Files.readJson('session.json').windows?.[0]); } // the last window had closed: bring it back
    return;
  }
  dropLastClosed();
  Tabs.saveSession(); S.quitting = true; Files.saveStore(); Data.saveHistory(); for (const d of S.downloads) d.item?.cancel();
}); // a cancelled download's partial file is deleted
app.on('window-all-closed', () => Guard.forgotten().then(() => app.quit()));
app.on('will-quit', Private.stopTor);
