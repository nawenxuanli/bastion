// Tabs: creating, restoring, switching and closing tabs, their right-click menu, the session, popups, find in page and unloading.
const B = require('./bookmarks');
const { BrowserWindow, Menu, WebContentsView, clipboard, screen } = require('electron');
const { errorText, renderError } = require('./errorpage');
const { rules, playOffline } = require('./offline-game');
const S = require('./state');
const Files = require('./files');
const Win = require('./windows');
const Guard = require('./guard');
const Data = require('./data');
const Wallpaper = require('./wallpaper');
const Groups = require('./groups');
const Reading = require('./reading');
const Overlays = require('./overlays');
const Toast = require('./toast');
const Commands = require('./commands');
const Autofill = require('./autofill');
const Private = require('./private');
const Player = require('./player');
const Archives = require('./archives');
const SignIn = require('./signin');
const PageMenu = require('./pagemenu');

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
// sign-in can finish. Any other new window opens as a tab, which keeps that link too. A popup has no toolbar, so its title names the site it shows,
// and a fake sign-in page can't pass for the real one. It shares the tab's session (private and Tor stay private).
// Guard and permission prompts work in it as in a tab (Win.popups).
const POPUP_URL = /^(https?:|about:blank$)/;
// The offline page's game. Its best score is kept with the settings, except from private and Tor windows.
async function offlineGame(wc, isPrivate) {
  let best = await wc.executeJavaScript(`(${playOffline})((${rules})(), ${S.store.gameBest || 0})`);
  for (;;) { // until the page goes, which ends the wait with an error
    if (!isPrivate && Number.isSafeInteger(best) && best > (S.store.gameBest || 0)) { S.store.gameBest = best; Files.saveStore(); }
    best = await wc.executeJavaScript("document.querySelector('canvas').nextBest()");
  }
}
// Failed loads, in a tab or a popup: an error page that says why, and http again for a page Guard couldn't open over https.
function watchLoads(tab) {
  const wc = tab.view.webContents;
  // A page that can't load shows Chromium's empty error page; fill it in. Its address stays the one that failed, so Reload retries.
  wc.on('did-fail-load', (_, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || url === tab.fellBack || url === tab.upgraded?.to) return; // -3: stopped or replaced; the others: Guard retries over http
    const error = errorText(code, desc, url, tab.w.kind === 'tor');
    wc.executeJavaScript(`(${renderError})(${JSON.stringify(error)})`).then(() => error.game && offlineGame(wc, Private.isPrivate(tab.w))).catch(() => {});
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
}
function watchPopup(win, tab) {
  const pc = win.webContents, id = pc.id;
  const popup = { view: { webContents: pc }, get w() { return tab.w; }, win, popupOf: tab, blocked: 0, log: [] };
  Win.popups.set(id, popup);
  win.once('closed', () => Win.popups.delete(id));
  Guard.guardWorkers(popup);
  watchLoads(popup);
  if (tab.w.kind === 'tor') pc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); // WebRTC must not reveal the real IP
  const label = () => { if (!win.isDestroyed()) win.setTitle([Guard.hostOf(pc.getURL()) || 'Popup', pc.getTitle()].filter(Boolean).join(' — ')); };
  pc.on('page-title-updated', (e) => { e.preventDefault(); label(); });
  pc.on('did-navigate', label);
  pc.on('did-navigate-in-page', label);
  pc.setWindowOpenHandler((d) => openFromPage(tab, pc, d));
  pc.on('will-prevent-unload', (e) => { if (S.quitting || Commands.ask({ win }, ...LEAVE)) e.preventDefault(); }); // quitting has begun: it can't stop halfway
  pc.on('did-create-window', (child) => watchPopup(child, tab));
}
// A page with unsaved changes asks before it goes; preventDefault() on will-prevent-unload lets it go.
const LEAVE = ['Leave this page?', 'Changes you made may not be saved.', 'Leave'];
const CLOSE = ['Close this tab?', 'Changes you made may not be saved.', 'Close Tab'];
const UNLOAD = ['Unload this tab?', 'Changes you made may not be saved.', 'Unload'];
// Closing a window or quitting takes many pages at once, so ask each whether it has unsaved changes before any of them goes:
// an event like the one a closing page gets, in each of its frames. A frozen page counts as having none.
const UNSAVED = `(() => { const e = document.createEvent('BeforeUnloadEvent'); e.initEvent('beforeunload', false, true); window.dispatchEvent(e); return e.defaultPrevented || !!e.returnValue; })()`;
async function hasUnsaved(t) {
  try {
    const frames = t.view.webContents.mainFrame.framesInSubtree.map((f) => f.executeJavaScript(UNSAVED).catch(() => false));
    return await Promise.race([Promise.all(frames).then((r) => r.includes(true)), new Promise((r) => setTimeout(r, 1000, false))]);
  } catch { return false; } // crashed
}
// One question for all of `tabs` (popups too), if any has unsaved changes. True: go ahead.
async function okToLose(tabs, message, ok) {
  const answers = await Promise.all(tabs.map((t) => !t.later && hasUnsaved(t)));
  const unsaved = tabs.filter((t, i) => answers[i] && !t.view.webContents?.isDestroyed() && (t.popupOf || Win.live(t.w)));
  if (!unsaved.length) return true;
  const [t] = unsaved;
  const shown = t.popupOf ? t : t.w;
  shown.win.show(); // show the page the question is about
  if (!t.popupOf) activate(t.view.webContents.id);
  return Commands.ask(shown, message, unsaved.length === 1 ? 'Changes you made may not be saved.' : `Changes you made in ${unsaved.length} tabs may not be saved.`, ok);
}
// A link or script in `wc` (a tab, or a popup of it) opening another window: a popup, a new tab (in the background for
// ⌘-click and middle-click), a Bastion window (⇧-click), or another app.
const TAB_PREFS = { sandbox: true, contextIsolation: true, nodeIntegrationInSubFrames: true };
function openFromPage(tab, wc, { url, disposition, features, postBody, referrer }) {
  const deny = { action: 'deny' };
  const w = Win.live(tab.w) ? tab.w : Win.frontWindow();
  if (Private.isOutside(url)) { Private.openOutside(tab, url); return deny; }
  const box = Archives.offlineYouTube(tab, url);
  if (box) { createTab(w, box); return deny; }
  // Not data: (a fake page with no site to name); file: only from a file already open.
  if (!/^(https?:|blob:|about:blank|$)/i.test(url) && !(/^file:/i.test(url) && wc.getURL().startsWith('file:'))) return deny;
  if (disposition === 'new-window' && features && POPUP_URL.test(url)) return { action: 'allow' }; // see watchPopup
  if (disposition === 'new-window') { createTab(Win.createWindow(besides(w), true, w.kind), url, null, false, { postBody, referrer }); return deny; }
  return { action: 'allow', outlivesOpener: true, overrideBrowserWindowOptions: { webPreferences: TAB_PREFS },
    createWindow: (o) => w.tabs.get(createTab(w, url, null, false, { guest: o.webContents, opener: wc.id, background: disposition === 'background-tab', postBody, referrer })).view.webContents };
}
// Popups of a private or Tor session close with it, before its data is wiped.
const closePopupsOf = (s) => { for (const b of BrowserWindow.getAllWindows()) if (b.webContents.session === s && ![...Win.windows].some((w) => w.win === b)) b.close(); };
// A toast about one tab (crashed, not responding) with a button that acts on it.
function offerTab(tab, kind, text, run) {
  Toast.offer(tab.w, kind, text, run, 'Reload', 60_000);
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
  if (!Win.live(w) || !active(w)) return;
  if (step && w.findView.getVisible() && w.lastFind) return Reading.shownPage(w).findInPage(w.lastFind, { forward: step > 0, findNext: false });
  Overlays.hideOverlays(w);
  placeFind(w);
  w.findView.webContents.send('edit', { text: w.lastFind || '' });
  w.findView.setVisible(true);
  w.findView.webContents.focus();
}
function closeFind(w) {
  if (!Win.live(w) || !w.findView?.getVisible()) return;
  const page = Reading.shownPage(w);
  page?.stopFindInPage('keepSelection');
  Overlays.hideView(w, w.findView);
  page?.focus();
}
// from: { guest: the page Chromium already made for window.open, opener: the tab it came from, background: don't switch
// to it, postBody / referrer: what the link or form sends }.
function createTab(w, url, restore, lazy, from = {}) {
  // nodeIntegrationInSubFrames only runs the session's preloads (autofill, cosmetic filtering) in iframes too; sandboxed, they get no Node.
  const view = new WebContentsView(from.guest ? { webContents: from.guest } : { webPreferences: { session: w.ses, ...TAB_PREFS } });
  const wc = view.webContents;
  if (w.kind === 'tor') {
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); // WebRTC must not reveal the real IP
    wc.on('did-finish-load', () => { if (Win.isNewTab(wc.getURL())) wc.executeJavaScript(`setTor(${JSON.stringify(Private.torStatus())})`).catch(() => {}); }); // status may have changed while it loaded
  }
  const tab = { view, w, blocked: 0, log: [], favicon: '', lastActive: Date.now(), pinned: !!restore?.pinned, group: restore?.group, opener: from.opener };
  w.tabs.set(wc.id, tab);

  // Handlers use tab.w, not w: the tab can move to another window.
  wc.setWindowOpenHandler((d) => openFromPage(tab, wc, d));
  wc.on('will-prevent-unload', (e) => {
    const { closing, unloading } = tab;
    clearTimeout((closing || unloading)?.timer); // it answered: no hurry now
    if (unloading) {
      if (unloading.manual && Commands.ask(tab.w, ...UNLOAD)) return e.preventDefault();
      tab.unloading = null;
      tab.lastActive = Date.now(); // unsaved changes: it stays loaded, and is tried again later
      return;
    }
    if (closing && tab.w.activeId !== wc.id) activate(wc.id); // show the page the question is about
    if (Commands.ask(tab.w, ...(closing ? CLOSE : LEAVE))) return e.preventDefault();
    tab.closing = null;
    closing?.done();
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
  wc.on('responsive', () => { if (S.toastOffer?.kind === 'hung' && S.toastOffer.tab === tab) { clearTimeout(S.toastTimer); Overlays.hideView(S.toastOffer.w, S.toastOffer.w.toastView); S.toastOffer = null; } });
  watchLoads(tab);
  wc.on('focus', () => Overlays.hideOverlays(tab.w)); // clicking into the page closes overlays
  // HTML fullscreen (a video's fullscreen button): Electron makes the window fullscreen; the page covers the tabs and toolbar
  // (from the permission request: see watchFullscreen) until it leaves.
  wc.on('enter-html-full-screen', () => {
    const x = tab.w;
    startHtmlFull(x, wc.id);
    x.htmlEntered = true;
    if (x.videoCover && !x.coverBounds) coverScreen(x);
    wc.focus(); // keep keys (space to pause) going to the page
  });
  // The tabs and toolbar come back once the window has left fullscreen, not over the black mid-animation.
  // shortcut: 1s cap covers a window that stays fullscreen (it was before the video); then they come back at once.
  wc.on('leave-html-full-screen', () => {
    const x = tab.w;
    if (x.htmlFull !== wc.id || x.htmlExit) return;
    x.htmlExit = setTimeout(() => endHtmlFull(x), x.win.isFullScreen() && !x.videoCover ? 1000 : 0);
    wc.focus();
  });
  wc.on('context-menu', (_, p) => {
    if (!Win.isNewTab(wc.getURL())) return PageMenu.showPageMenu(tab, p);
    if (p.linkURL) Overlays.bookmarkMenu(tab.w, p.linkURL);
    else if (tab.w.kind === 'normal' && !p.isEditable) Wallpaper.showWallpaperMenu(tab.w);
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
  wc.once('destroyed', () => { if (tab.site && !tab.unloading) Guard.forgetSite(tab, tab.siteUrl, tab.siteOrigins); });
  Guard.guardWorkers(tab);
  Archives.serveArchive(tab);
  Player.watchPlayer(tab);
  wc.on('did-navigate-in-page', (_, url) => { if (Win.isNewTab(url) && url.endsWith('#wallpaper') && tab.w.kind === 'normal') Wallpaper.showWallpaperMenu(tab.w); }); // its Wallpaper button
  // Private and Tor windows leave no history and no favicon cache behind.
  wc.on('did-navigate', (_, url) => { if (tab.reading) Reading.leaveReader(tab); tab.readable = false; tab.blocked = 0; tab.log = []; tab.pdf = false; tab.frames = null; tab.cardParts = null; tab.favicon = S.favicons[Guard.hostOf(url)] || ''; if (!Private.isPrivate(tab.w)) Data.recordVisit(url, ''); Commands.sendState(tab.w); });
  // Passwords: a page leaving after a password was typed may have signed in from script (see pwLeaving).
  const wcId = wc.id;
  wc.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) { Autofill.pwLeaving(tab, wcId); SignIn.answerSignIn(tab, null); } });
  wc.once('destroyed', () => {
    Autofill.pwForget(wcId);
    const { closing, unloading } = tab;
    clearTimeout((closing || unloading)?.timer);
    if (Win.tabOf(wcId) === tab) {
      if (unloading) return unloading.finish();
      if (closing) rememberClosed(tab, wcId, closing.nav);
      dropTab(tab, wcId, closing ? closing.back : tab.opener); // no `closing`: the page closed itself (window.close), back to the one that opened it
    }
    closing?.done();
  });
  wc.on('did-navigate-in-page', (_, url, isMainFrame) => { if (isMainFrame && !Private.isPrivate(tab.w)) Data.recordVisit(url, wc.getTitle()); });
  wc.on('page-title-updated', (_, title) => {
    if (!Private.isPrivate(tab.w) && S.history[0]?.url === wc.getURL() && S.history[0].title !== title) { S.history[0].title = title; Data.saveHistorySoon(); }
  });
  wc.on('page-favicon-updated', (_, icons) => {
    if (Private.isPrivate(tab.w)) return Private.privateFavicon(tab, icons[0]);
    tab.favicon = icons[0] || ''; Commands.sendState(tab.w); Data.cacheFavicon(wc.getURL(), tab.favicon);
  });
  for (const ev of ['page-title-updated', 'did-start-loading', 'did-stop-loading', 'did-navigate-in-page']) wc.on(ev, () => Commands.sendState(tab.w));
  for (const ev of ['dom-ready', 'did-stop-loading']) wc.on(ev, () => Reading.checkReadable(tab)); // as soon as the text is in, and again once scripts filled it
  // A PDF shows in the built-in viewer; the download button then offers to save it.
  wc.on('did-finish-load', () => wc.executeJavaScript('document.contentType').then((type) => {
    if (tab.pdf !== (type === 'application/pdf')) { tab.pdf = type === 'application/pdf'; Commands.sendState(tab.w); }
  }).catch(() => {}));

  w.win.contentView.addChildView(view);
  if (from.background) view.setVisible(false); // before it loads, so it never covers the page
  if (lazy) {
    tab.later = restore;
    tab.favicon = S.favicons[Guard.hostOf(restore.entries[restore.index]?.url || '')] || '';
    view.setVisible(false);
    Commands.sendState(w);
    return wc.id;
  }
  if (restore) restoreInto(wc, restore);
  else if (from.guest) {} // Chromium loads it
  else if (url) wc.loadURL(url, {
    ...(from.referrer?.url && { httpReferrer: from.referrer }),
    ...(from.postBody && { postData: from.postBody.data, extraHeaders: `Content-Type: ${from.postBody.contentType}${from.postBody.boundary ? `; boundary=${from.postBody.boundary}` : ''}` }),
  });
  else wc.loadFile(Win.NEWTAB, { query: Data.newTabQuery(w) });
  if (from.background && w.tabs.has(w.activeId)) {
    view.setBounds(w.tabs.get(w.activeId).view.getBounds());
    Commands.sendState(w);
    return wc.id;
  }
  activate(wc.id);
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

// Pinning puts the tab at the end of the pinned group; unpinning puts it first after that group.
function togglePin(id) {
  const t = Win.tabOf(id);
  if (!t) return;
  const { tabs } = t.w;
  tabs.delete(id);
  t.pinned = !t.pinned;
  tabs.set(id, t);
  const all = [...tabs];
  all.splice([...tabs.values()].filter((x) => x.pinned && x !== t).length, 0, all.pop());
  tabs.clear();
  for (const [k, v] of all) tabs.set(k, v);
  sortPinned(t.w); // a pinned tab leaves its group
  Commands.sendState(t.w);
}

// Tabs not looked at for this long are unloaded to free memory, and reload when clicked (like restored tabs).
// The page is asked first: one with unsaved changes stays loaded, unless you chose Unload Tab and confirm.
const UNLOAD_AFTER_MS = Number(process.env.BASTION_UNLOAD_MS) || 30 * 60 * 1000; // env var only to test quickly
const canUnload = (id) => { const t = Win.tabOf(id); return !!t && !t.later && id !== t.w.activeId && !Win.isNewTab(t.view.webContents.getURL()); };
function unloadTab(id, manual) {
  const t = Win.tabOf(id);
  if (!canUnload(id)) return;
  const wc = t.view.webContents;
  if (t.unloading || t.closing) return;
  if (!manual && (wc.isCurrentlyAudible() || wc.isLoading())) return; // keep music/video playing
  const s = navState(t);
  if (!s.entries.length) return;
  const title = wc.getTitle();
  const muted = wc.isAudioMuted();
  const timer = manual && setTimeout(() => wc.close(), 2000); // a frozen page may never answer: see closeTab
  t.unloading = { manual, timer, finish: () => replaceUnloaded(t, id, s, title, muted) };
  wc.close({ waitForBeforeUnload: true }); // ends its renderer process if no other tab shares it
}
// The page of tab `t` is gone: put an unloaded tab with its history in its place.
function replaceUnloaded(t, id, s, title, muted) {
  const { w } = t;
  const pos = [...w.tabs.keys()].indexOf(id);
  const shown = w.activeId === id; // clicked just as it went
  w.win.contentView.removeChildView(t.view);
  w.tabs.delete(id);
  const fresh = w.tabs.get(createTab(w, null, { ...s, pinned: t.pinned, group: t.group }, true));
  fresh.favicon = t.favicon || fresh.favicon;
  fresh.view.webContents.setAudioMuted(muted); // stays muted after it reloads
  if (title && s.entries[s.index]) s.entries[s.index].title = title; // show the latest title
  moveNewestTabTo(w, pos);
  if (shown) return activate(fresh.view.webContents.id);
  Commands.sendState(w);
}
setInterval(() => {
  const now = Date.now();
  for (const [id, t] of Win.allTabs()) if (id !== t.w.activeId && now - t.lastActive > UNLOAD_AFTER_MS) unloadTab(id);
}, Math.min(60 * 1000, UNLOAD_AFTER_MS));

function activate(id) {
  const t = Win.tabOf(id);
  if (!t) return;
  const { w } = t;
  const prev = w.tabs.get(w.activeId);
  if (prev) prev.lastActive = Date.now();
  if (prev !== t) closeFind(w); // the find bar searches one tab
  if (t.crashed) { t.crashed = false; t.view.webContents.reload(); } // crashed while in the background: reload on return
  w.activeId = id;
  if (t.group && w.groups.get(t.group)?.collapsed) w.groups.get(t.group).collapsed = false; // a tab shows: its group opens
  if (t.later) { restoreInto(t.view.webContents, t.later); t.later = null; }
  t.lastActive = Date.now();
  if (w.editView) Overlays.hideOverlays(w);
  for (const [tid, x] of w.tabs) x.view.setVisible(tid === id);
  layout(w);
  Reading.showReader(w);
  SignIn.showSignIn(w);
  Commands.sendState(w);
}

// The page may ask first (unsaved changes), so the tab goes when its page has: see 'destroyed' in createTab.
// Resolves once the tab is closed, or kept.
function closeTab(id, back) {
  const tab = Win.tabOf(id);
  if (!tab) return;
  const wc = tab.view.webContents;
  clearTimeout((tab.closing || tab.unloading)?.timer);
  tab.unloading = null;
  tab.closing?.done();
  return new Promise((done) => {
    const timer = setTimeout(() => wc.close(), 2000); // a frozen page may never answer: close it anyway
    tab.closing = { nav: navState(tab), back, done, timer };
    wc.close({ waitForBeforeUnload: true });
  });
}
// Keep a closing tab for Reopen Closed Tab.
function rememberClosed(tab, id, s) {
  const { w } = tab;
  if (s.entries.length && !Win.isNewTab(s.entries[s.index]?.url || '')) {
    const list = Private.isPrivate(w) ? w.closed : S.closedTabs; // a private window keeps its own, in memory only
    list.push({ ...s, pos: [...w.tabs.keys()].indexOf(id), pinned: !!tab.pinned, group: tab.group });
    if (list.length > 25) list.shift();
    if (!Private.isPrivate(w)) Data.saveClosedTabs();
  }
}
// Take a tab out of its window; `back`: the tab to show next, if it's still there (else the one beside it).
function dropTab(tab, id, back) {
  const { w } = tab;
  const ids = [...w.tabs.keys()];
  const idx = ids.indexOf(id);
  w.tabs.delete(id);
  if (!Win.live(w)) return;
  w.win.contentView.removeChildView(tab.view);
  if (w.htmlFull === id) endHtmlFull(w); // closed during a fullscreen video
  if (S.toastOffer?.tab === tab) { clearTimeout(S.toastTimer); Overlays.hideView(S.toastOffer.w, S.toastOffer.w.toastView); S.toastOffer = null; } // its Reload has nothing to reload
  SignIn.answerSignIn(tab, null);
  sortPinned(w); // drops its group if it was the last tab in it
  if (!w.tabs.size) return w.win.close();
  if (id === w.activeId) activate(w.tabs.has(back) ? back : ids[idx + 1] ?? ids[idx - 1]);
  else Commands.sendState(w);
}

// A video's fullscreen on macOS: the window, kept out of macOS fullscreen (see watchFullscreen), is stretched over the
// whole screen above the menu bar and Dock at once. macOS's own fullscreen shows black for half a second each way while it
// animates, and simple fullscreen stops mouse moves reaching the page (a hidden video cursor stays hidden until a click).
function coverScreen(w) {
  w.coverBounds = w.win.getBounds();
  w.win.setWindowButtonVisibility(false);
  w.win.setAlwaysOnTop(true, 'screen-saver');
  w.win.setBounds(screen.getDisplayMatching(w.coverBounds).bounds);
}
function uncoverScreen(w) {
  w.videoCover = false;
  if (w.coverBounds) {
    w.win.setAlwaysOnTop(false);
    w.win.setBounds(w.coverBounds);
    w.win.setWindowButtonVisibility(true);
    w.coverBounds = null;
  }
  w.win.setFullScreenable(true);
}

// Black behind the page, so the light window colour doesn't show while macOS animates.
function startHtmlFull(w, id) {
  if (w.htmlFull === id) return;
  w.htmlFull = id;
  w.win.setBackgroundColor('#000');
  Overlays.hideOverlays(w);
  layout(w);
}
function endHtmlFull(w) {
  clearTimeout(w.htmlExit);
  w.htmlExit = null;
  w.htmlFull = null;
  w.htmlEntered = false;
  if (!Win.live(w)) return;
  if (w.videoCover) uncoverScreen(w);
  w.win.setBackgroundColor(Win.windowColor(w.kind));
  layout(w);
}

function layout(w) {
  const tab = w.tabs.get(w.activeId);
  if (!tab || !Win.live(w)) return;
  const [width, h] = w.win.getContentSize();
  if (w.htmlFull === w.activeId) return tab.view.setBounds({ x: 0, y: 0, width, height: h });
  const top = Win.uiTop() + (S.store.showBar ? Win.BAR_HEIGHT : 0);
  const left = Win.sideWidth();
  tab.view.setBounds({ x: left, y: top, width: Math.max(0, width - left - (w.panel ? Win.PANEL_WIDTH : 0)), height: h - top });
  if (w.readerView) w.readerView.setBounds(tab.view.getBounds());
}

const active = (w) => w?.tabs.get(w.activeId)?.view.webContents;

function toUrl(input) {
  const s = input.trim();
  if (/^[a-z][\w+.-]*:\/\//i.test(s) || /^(about|data|mailto|view-source):/i.test(s)) return s;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[\da-f:.]+\])(:\d+)?([/?#]|$)/i.test(s)) return 'http://' + s; // a router or dev server, not a search
  if (!/\s/.test(s) && /^[^/?#@]+\.(\p{L}{2,}|xn--[a-z\d-]+)(:\d+)?([/?#].*)?$/iu.test(s)) return 'https://' + s; // an email address (an @ before the host) is a search
  return Win.SEARCH + encodeURIComponent(s);
}

// Copy opens right after the original with the same back/forward history.
function duplicateTab(id) {
  const t = Win.tabOf(id);
  if (!t) return;
  const { w } = t;
  const s = navState(t);
  const fresh = !t.later && Win.isNewTab(t.view.webContents.getURL());
  const newId = createTab(w, null, fresh || !s.entries.length ? null : { ...s, pinned: t.pinned });
  w.tabs.get(newId).group = t.group;
  moveNewestTabTo(w, [...w.tabs.keys()].indexOf(id) + 1);
  sortPinned(w);
  activate(newId);
}

// Switch to `keep` first if the active tab is going, so closing never loads unloaded tabs in between.
// Right to left, so each closed tab's saved position stays right and ⇧⌘T puts them back in order.
async function closeTabs(keep, ids) {
  const t = Win.tabOf(keep);
  if (!t) return;
  if (ids.includes(t.w.activeId)) activate(keep);
  for (const id of [...ids].reverse()) await closeTab(id); // one question at a time
}
// Pinned tabs are left out of bulk closing.
const unpinned = (w, ids) => ids.filter((x) => !w.tabs.get(x).pinned);
const tabsRightOf = (w, id) => unpinned(w, [...w.tabs.keys()].slice([...w.tabs.keys()].indexOf(id) + 1));
const otherTabs = (w, id) => unpinned(w, [...w.tabs.keys()].filter((x) => x !== id));

function newTabRightOf(id) {
  const t = Win.tabOf(id);
  if (!t) return;
  const { w } = t;
  w.tabs.get(createTab(w)).group = t.group; // joins the tab's group, if any
  moveNewestTabTo(w, [...w.tabs.keys()].indexOf(id) + 1);
  sortPinned(w); // right of a pinned tab means after the pinned group
  Commands.sendState(w);
}

// An unloaded tab loads its saved page in the background instead.
function reloadTab(id) {
  const t = Win.tabOf(id);
  if (!t) return;
  if (!t.later) return t.view.webContents.reload();
  restoreInto(t.view.webContents, t.later);
  t.later = null;
  Commands.sendState(t.w);
}

function toggleMute(id) {
  const t = Win.tabOf(id);
  if (!t) return;
  t.view.webContents.setAudioMuted(!t.view.webContents.isAudioMuted());
  Commands.sendState(t.w);
}

// A new window opens a little down and right of `w`, so it doesn't hide it exactly.
const besides = (w) => (Win.live(w) ? { bounds: { ...w.win.getBounds(), x: w.win.getBounds().x + 30, y: w.win.getBounds().y + 30 } } : {});

// The tab keeps its page, history and state: only its view changes window.
function moveTabToNewWindow(id) {
  const t = Win.tabOf(id);
  if (!t || t.w.tabs.size < 2) return;
  const from = t.w;
  const to = Win.createWindow(besides(from), true, from.kind); // same kind: the page's session can't change
  const ids = [...from.tabs.keys()];
  const idx = ids.indexOf(id);
  from.win.contentView.removeChildView(t.view);
  from.tabs.delete(id);
  to.win.contentView.addChildView(t.view);
  to.tabs.set(id, t);
  t.w = to;
  t.pinned = false; // a pinned tab alone in a window would be just an icon
  t.group = undefined;
  sortPinned(from);
  if (id === from.activeId) activate(ids[idx + 1] ?? ids[idx - 1]);
  else Commands.sendState(from);
  activate(id);
}

// at: { x, y } in the window, or omitted for the mouse position.
function tabMenu(id, at) {
  const t = Win.tabOf(id);
  if (!t) return;
  const { w } = t;
  const s = navState(t);
  const page = s.entries[s.index] || {};
  const url = page.url || '';
  const marked = S.bookmarks.some((b) => b.url === url);
  Menu.buildFromTemplate([
    { label: 'New Tab to the Right', click: () => newTabRightOf(id) },
    ...Groups.tabGroupItems(t, id),
    { label: 'Reload Tab', click: () => reloadTab(id) },
    { type: 'separator' },
    { label: t.pinned ? 'Unpin Tab' : 'Pin Tab', click: () => togglePin(id) },
    { label: t.view.webContents.isAudioMuted() ? 'Unmute Tab' : 'Mute Tab', click: () => toggleMute(id) },
    { label: 'Duplicate Tab', click: () => duplicateTab(id) },
    { label: 'Move Tab to New Window', enabled: w.tabs.size > 1, click: () => moveTabToNewWindow(id) },
    { label: 'Copy Link', enabled: /^https?:/.test(url), click: () => clipboard.writeText(url) },
    marked
      ? { label: 'Remove Bookmark', click: () => Commands.commands.removeBookmark(url, w) }
      : { label: 'Bookmark Tab', enabled: /^https?:/.test(url), click: () => Data.applyBookmarks(B.addBookmark(Data.bmState(), url, t.later ? page.title : t.view.webContents.getTitle())) },
    { label: 'Unload Tab', enabled: canUnload(id), click: () => unloadTab(id, true) },
    { type: 'separator' },
    { label: 'Close Tab', click: () => closeTab(id) },
    { label: 'Close Other Tabs', enabled: otherTabs(w, id).length > 0, click: () => closeTabs(id, otherTabs(w, id)) },
    { label: 'Close Tabs to the Right', enabled: tabsRightOf(w, id).length > 0, click: () => closeTabs(id, tabsRightOf(w, id)) },
    { type: 'separator' },
    { label: S.store.verticalTabs ? 'Use Horizontal Tabs' : 'Use Vertical Tabs', click: () => Commands.commands.toggleVerticalTabs() },
  ]).popup({ window: w.win, ...at });
}

// ⌥⌘T: the active tab's right-click menu, just below that tab.
async function showActiveTabMenu(w) {
  if (!Win.live(w) || w.activeId == null) return;
  const id = w.activeId;
  const r = await w.win.webContents.executeJavaScript("(() => { const r = document.querySelector('.tab.active')?.getBoundingClientRect(); return r && [r.left, r.bottom]; })()").catch(() => null);
  if (Win.live(w)) tabMenu(id, r ? { x: Math.round(r[0]), y: Math.round(r[1]) } : { x: 8, y: Win.uiTop() - 4 });
}

Object.assign(module.exports, {
  okToLose, saveSessionSoon, saveSession, snapshot, closePopupsOf, placeFind, showFind, closeFind, createTab, moveNewestTabTo,
  sortPinned, activate, closeTab, startHtmlFull, endHtmlFull, layout, active, toUrl, closeTabs, besides,
  moveTabToNewWindow, tabMenu, showActiveTabMenu
});
