// Tabs: creating and restoring tabs, saving the session, popups, find in page, and pinned tab order.
const { BrowserWindow, WebContentsView } = require('electron');
const { errorText, renderError } = require('./errorpage');
const S = require('./state');
const Files = require('./files');
const Win = require('./windows');
const Guard = require('./guard');
const Data = require('./data');
const Wallpaper = require('./wallpaper');
const Autofill = require('./autofill');
const Private = require('./private');
const Player = require('./player');
const Archives = require('./archives');
const Main = require('./main');

// Open windows and their tabs, saved when the app quits and reopened at launch. null = a new-tab page (comes back fresh).
// Saved on every tab change (debounced via sendState) and on quit, so a crash loses at most ~1s.
// Closing one of several windows drops it from the saved session; closing the last one keeps it.
let sessionTimer;
const saveSessionSoon = () => { clearTimeout(sessionTimer); sessionTimer = setTimeout(saveSession, 1000); };
function saveSession() {
  clearTimeout(sessionTimer);
  const open = [...Win.windows].filter((w) => Win.live(w) && !Private.isPrivate(w)); // private and Tor windows are never saved
  if (!open.length) return; // after the last window closes, tabs are gone: keep what its close saved
  const saved = open.map(snapshot);
  const file = Files.dataFile('session.json');
  Files.writeJson(file, { windows: saved }); // never leave a half-written file if we crash mid-save
}

// A window's tabs (null = new-tab page), active tab and position, as saved in session.json and closed-windows.json.
function snapshot(w) {
  const ids = [...w.tabs.keys()];
  const tabs = [...w.tabs.values()].map((t) => {
    const s = navState(t);
    return !s.entries.length || Win.isNewTab(s.entries[s.index]?.url || '') ? null : { ...s, pinned: !!t.pinned, group: t.group };
  });
  return { active: ids.indexOf(w.activeId), tabs, groups: Object.fromEntries(w.groups), bounds: w.win.getBounds() };
}

// `restore` = { entries, index } brings back a tab's back/forward history.
// `lazy`: add it in the background and load only when first shown.
// Sign-in, payment and connect-your-account popups (window.open with a size, or a blank one the page fills in) open as
// real popup windows, so the page keeps its link to them (window.open's result, window.opener, postMessage) and the
// sign-in can finish. Any other new window opens as a tab. A popup has no toolbar, so its title names the site it shows,
// and a fake sign-in page can't pass for the real one. It shares the tab's session (private and Tor stay private).
// shortcut: popups get Guard's request blocking but not its in-page fingerprinting protection or permission prompts
// (those look for a tab); give popups a tab-like record if a site needs either.
const POPUP_URL = /^(https?:|about:blank$)/;
function watchPopup(win, tab) {
  const pc = win.webContents;
  if (tab.w.kind === 'tor') pc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); // WebRTC must not reveal the real IP
  const label = () => { if (!win.isDestroyed()) win.setTitle([Guard.hostOf(pc.getURL()) || 'Popup', pc.getTitle()].filter(Boolean).join(' — ')); };
  pc.on('page-title-updated', (e) => { e.preventDefault(); label(); });
  pc.on('did-navigate', label);
  pc.on('did-navigate-in-page', label);
  pc.setWindowOpenHandler(({ url, disposition }) => {
    if (disposition === 'new-window' && POPUP_URL.test(url)) return { action: 'allow' };
    const w = Win.live(tab.w) ? tab.w : Win.frontWindow();
    if (w && /^https?:/.test(url)) createTab(w, url);
    return { action: 'deny' };
  });
  pc.on('did-create-window', (child) => watchPopup(child, tab));
}
// Popups of a private or Tor session close with it, before its data is wiped.
const closePopupsOf = (s) => { for (const b of BrowserWindow.getAllWindows()) if (b.webContents.session === s && ![...Win.windows].some((w) => w.win === b)) b.close(); };
// A toast about one tab (crashed, not responding) with a button that acts on it.
function offerTab(tab, kind, text, run) {
  Main.offer(tab.w, kind, text, run, 'Reload', 60_000);
  S.toastOffer.tab = tab;
}

// Find in Page (⌘F): a bar at the top right, over the page. ⌘G / ⇧⌘G or Return / Shift+Return move between matches.
const FIND_W = 360;
const FIND_H = 48; // must fit ui/find.html
function placeFind(w) {
  const [width] = w.win.getContentSize();
  w.win.contentView.addChildView(w.findView); // re-adding raises it above tab views
  w.findView.setBounds({ x: Math.max(8, width - FIND_W - 8), y: Win.uiTop() + 6, width: FIND_W, height: FIND_H });
}
function showFind(w, step) {
  if (!Win.live(w) || !Main.active(w)) return;
  if (step && w.findView.getVisible() && w.lastFind) return Main.active(w).findInPage(w.lastFind, { forward: step > 0, findNext: false });
  Main.hideOverlays(w);
  placeFind(w);
  w.findView.webContents.send('edit', { text: w.lastFind || '' });
  w.findView.setVisible(true);
  w.findView.webContents.focus();
}
function closeFind(w) {
  if (!Win.live(w) || !w.findView?.getVisible()) return;
  Main.active(w)?.stopFindInPage('keepSelection');
  Main.hideView(w, w.findView);
  Main.active(w)?.focus();
}
function createTab(w, url, restore, lazy) {
  // nodeIntegrationInSubFrames only runs the session's preloads (autofill, cosmetic filtering) in iframes too; sandboxed, they get no Node.
  const view = new WebContentsView({ webPreferences: { session: w.ses, sandbox: true, contextIsolation: true, nodeIntegrationInSubFrames: true } });
  const wc = view.webContents;
  if (w.kind === 'tor') {
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); // WebRTC must not reveal the real IP
    wc.on('did-finish-load', () => { if (Win.isNewTab(wc.getURL())) wc.executeJavaScript(`setTor(${JSON.stringify(Private.torStatus())})`).catch(() => {}); }); // status may have changed while it loaded
  }
  const tab = { view, w, blocked: 0, log: [], favicon: '', lastActive: Date.now(), pinned: !!restore?.pinned, group: restore?.group };
  w.tabs.set(wc.id, tab);

  // Handlers use tab.w, not w: the tab can move to another window.
  wc.setWindowOpenHandler(({ url, disposition }) => {
    if (disposition === 'new-window' && POPUP_URL.test(url)) return { action: 'allow' }; // a sign-in popup: see watchPopup
    createTab(tab.w, Archives.offlineYouTube(tab, url) || url);
    return { action: 'deny' };
  });
  wc.on('did-create-window', (win) => watchPopup(win, tab));
  wc.on('found-in-page', (_, r) => { if (tab.w.activeId === wc.id) tab.w.findView.webContents.send('edit', { matches: r.matches, active: r.activeMatchOrdinal }); });
  wc.on('did-navigate', () => { tab.crashed = false; if (tab.w.activeId === wc.id) closeFind(tab.w); });
  // A crashed page: offer Reload now, or reload when its tab is next shown. (Not a tab Bastion unloaded or restarted itself.)
  wc.on('render-process-gone', (_, d) => {
    if (wc.isDestroyed() || Win.tabOf(wc.id) !== tab || d.reason === 'clean-exit') return;
    if (tab.restarting) { tab.restarting = false; return; }
    if (tab.w.activeId !== wc.id) { tab.crashed = true; return; }
    offerTab(tab, 'crash', 'This page crashed.', () => wc.reload());
  });
  wc.on('unresponsive', () => {
    if (tab.w.activeId === wc.id) offerTab(tab, 'hung', "This page isn't responding.", () => { tab.restarting = true; wc.forcefullyCrashRenderer(); wc.reload(); });
  });
  wc.on('responsive', () => { if (S.toastOffer?.kind === 'hung' && S.toastOffer.tab === tab) { clearTimeout(S.toastTimer); Main.hideView(S.toastOffer.w, S.toastOffer.w.toastView); S.toastOffer = null; } });
  // A page that can't load shows Chromium's empty error page; fill it in. Its address stays the one that failed, so Reload retries.
  wc.on('did-fail-load', (_, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || url === tab.fellBack || url === tab.upgraded?.to) return; // -3: stopped or replaced; the others: Guard retries over http
    wc.executeJavaScript(`(${renderError})(${JSON.stringify(errorText(code, desc, url, tab.w.kind === 'tor'))})`).catch(() => {});
  });
  wc.on('focus', () => Main.hideOverlays(tab.w)); // clicking into the page closes overlays
  // HTML fullscreen (a video's fullscreen button): Electron makes the window fullscreen; the page covers the tabs and toolbar
  // (from the permission request: see watchFullscreen) until it leaves.
  wc.on('enter-html-full-screen', () => {
    const x = tab.w;
    Main.startHtmlFull(x, wc.id);
    x.htmlEntered = true;
    if (x.videoCover && !x.coverBounds) Main.coverScreen(x);
    wc.focus(); // keep keys (space to pause) going to the page
  });
  // The tabs and toolbar come back once the window has left fullscreen, not over the black mid-animation.
  // shortcut: 1s cap covers a window that stays fullscreen (it was before the video); then they come back at once.
  wc.on('leave-html-full-screen', () => {
    const x = tab.w;
    if (x.htmlFull !== wc.id || x.htmlExit) return;
    x.htmlExit = setTimeout(() => Main.endHtmlFull(x), x.win.isFullScreen() && !x.videoCover ? 1000 : 0);
    wc.focus();
  });
  wc.on('context-menu', (_, p) => {
    if (!Win.isNewTab(wc.getURL())) return;
    if (p.linkURL) Main.bookmarkMenu(tab.w, p.linkURL);
    else if (tab.w.kind === 'normal' && !p.isEditable) Wallpaper.showWallpaperMenu(tab.w);
  });
  // An address Guard upgraded to https that fails to load (no https there, or a bad certificate) loads over http instead.
  wc.on('did-fail-load', (_, code, _desc, url, isMainFrame) => {
    const up = tab.upgraded;
    if (!isMainFrame || code === -3 || !up || url !== up.to) return; // -3: stopped, or replaced by another navigation
    tab.upgraded = null;
    tab.fellBack = up.to;
    Guard.httpOnly.add(Guard.hostOf(up.from));
    wc.loadURL(up.from);
  });
  // Once the http page shows, drop the failed https try from the tab's history, so Back skips it.
  wc.on('did-navigate', () => {
    const bad = tab.fellBack;
    if (!bad || wc.getURL() === bad) return; // that was its error page
    tab.fellBack = null;
    const h = wc.navigationHistory, i = h.getActiveIndex() - 1;
    if (i >= 0 && h.getEntryAtIndex(i)?.url === bad) h.removeEntryAtIndex(i);
  });
  // "Forget me when I close this site": leaving a site, or closing its tab, may be the last of it (see forgetSite).
  wc.on('did-navigate', (_, url) => {
    const site = /^https?:/.test(url) ? Guard.siteOf(url) : '';
    if (tab.site && tab.site !== site) Guard.forgetSite(tab, tab.siteUrl, tab.siteOrigins);
    if (tab.site !== site) tab.siteOrigins = new Set();
    tab.site = site;
    tab.siteUrl = url;
    if (site) tab.siteOrigins.add(new URL(url).origin);
  });
  wc.once('destroyed', () => { if (tab.site) Guard.forgetSite(tab, tab.siteUrl, tab.siteOrigins); });
  Guard.guardWorkers(tab);
  Archives.serveArchive(tab);
  Player.watchPlayer(tab);
  wc.on('did-navigate-in-page', (_, url) => { if (Win.isNewTab(url) && url.endsWith('#wallpaper') && tab.w.kind === 'normal') Wallpaper.showWallpaperMenu(tab.w); }); // its Wallpaper button
  // Private and Tor windows leave no history and no favicon cache behind.
  wc.on('did-navigate', (_, url) => { if (tab.reading) Main.leaveReader(tab); tab.readable = false; tab.blocked = 0; tab.log = []; tab.pdf = false; tab.frames = null; tab.cardParts = null; tab.favicon = S.favicons[Guard.hostOf(url)] || ''; if (!Private.isPrivate(tab.w)) Data.recordVisit(url, ''); Main.sendState(tab.w); });
  // Passwords: a page leaving after a password was typed may have signed in from script (see pwLeaving).
  const wcId = wc.id;
  wc.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) Autofill.pwLeaving(tab, wcId); });
  wc.once('destroyed', () => Autofill.pwForget(wcId));
  wc.on('did-navigate-in-page', (_, url, isMainFrame) => { if (isMainFrame && !Private.isPrivate(tab.w)) Data.recordVisit(url, wc.getTitle()); });
  wc.on('page-title-updated', (_, title) => {
    if (!Private.isPrivate(tab.w) && S.history[0]?.url === wc.getURL() && S.history[0].title !== title) { S.history[0].title = title; Data.saveHistorySoon(); }
  });
  wc.on('page-favicon-updated', (_, icons) => {
    if (Private.isPrivate(tab.w)) return Private.privateFavicon(tab, icons[0]);
    tab.favicon = icons[0] || ''; Main.sendState(tab.w); Data.cacheFavicon(wc.getURL(), tab.favicon);
  });
  for (const ev of ['page-title-updated', 'did-start-loading', 'did-stop-loading', 'did-navigate-in-page']) wc.on(ev, () => Main.sendState(tab.w));
  for (const ev of ['dom-ready', 'did-stop-loading']) wc.on(ev, () => Main.checkReadable(tab)); // as soon as the text is in, and again once scripts filled it
  // A PDF shows in the built-in viewer; the download button then offers to save it.
  wc.on('did-finish-load', () => wc.executeJavaScript('document.contentType').then((type) => {
    if (tab.pdf !== (type === 'application/pdf')) { tab.pdf = type === 'application/pdf'; Main.sendState(tab.w); }
  }).catch(() => {}));

  w.win.contentView.addChildView(view);
  if (lazy) {
    tab.later = restore;
    tab.favicon = S.favicons[Guard.hostOf(restore.entries[restore.index]?.url || '')] || '';
    view.setVisible(false);
    Main.sendState(w);
    return wc.id;
  }
  if (restore) restoreInto(wc, restore);
  else if (url) wc.loadURL(url); else wc.loadFile(Win.NEWTAB, { query: Data.newTabQuery(w) });
  Main.activate(wc.id);
  return wc.id;
}

// A restored tab not loaded yet keeps its history in `later` until first shown.
const navState = (t) => t.later
  || { entries: t.view.webContents.navigationHistory.getAllEntries(), index: t.view.webContents.navigationHistory.getActiveIndex() };
const restoreInto = (wc, r) => wc.navigationHistory.restore(r).catch(() => wc.loadURL(r.entries[r.index]?.url || 'about:blank'));

// Put the tab just created back at `pos` in the tab strip.
function moveNewestTabTo(w, pos) {
  const all = [...w.tabs];
  all.splice(Math.min(pos, all.length - 1), 0, all.pop());
  w.tabs.clear();
  for (const [k, v] of all) w.tabs.set(k, v);
}

// Pinned tabs always sit first, in their own order. A group's tabs sit together, where its first tab is; pinned tabs
// aren't grouped, and a group with no tabs left goes away.
function sortPinned(w) {
  const all = [...w.tabs];
  const out = all.filter(([, t]) => t.pinned);
  for (const [, t] of out) t.group = undefined;
  const seen = new Set();
  for (const [k, t] of all) {
    if (t.pinned) continue;
    if (!t.group || !w.groups.has(t.group)) { t.group = undefined; out.push([k, t]); continue; }
    if (seen.has(t.group)) continue;
    seen.add(t.group);
    out.push(...all.filter(([, x]) => !x.pinned && x.group === t.group));
  }
  w.tabs.clear();
  for (const [k, v] of out) w.tabs.set(k, v);
  for (const g of [...w.groups.keys()]) if (!seen.has(g)) w.groups.delete(g);
}

Object.assign(module.exports, {
  saveSessionSoon, saveSession, snapshot, closePopupsOf, placeFind, showFind, closeFind, createTab, navState,
  restoreInto, moveNewestTabTo, sortPinned
});
