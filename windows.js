// Windows: creating windows, the set of open ones, which one is in front, finding a tab, and the sizes the browser UI is drawn at.
const { app, BrowserWindow, nativeTheme, screen } = require('electron');
const path = require('path');
const S = require('./state');
const Data = require('./data');
const Tabs = require('./tabs');
const Groups = require('./groups');
const Overlays = require('./overlays');
const Commands = require('./commands');
const Menus = require('./menus');
const Downloads = require('./downloads');
const Private = require('./private');
const SignIn = require('./signin');

const UI_HEIGHT = 84; // tab strip + toolbar, must match ui/style.css
const TOOLBAR_HEIGHT = 44; // the toolbar alone: with vertical tabs there's no tab strip above it
const SIDE_W = 240, SIDE_W_COLLAPSED = 56; // vertical tabs sidebar, must match --side-w in ui/style.css
const uiTop = () => (S.store.verticalTabs ? TOOLBAR_HEIGHT : UI_HEIGHT);
const sideWidth = () => (S.store.verticalTabs ? (S.store.tabsCollapsed ? SIDE_W_COLLAPSED : SIDE_W) : 0);
// macOS window buttons sit in the tab strip, or centred in the toolbar when tabs are vertical.
const placeWindowButtons = (w) => { if (process.platform === 'darwin' && live(w)) w.win.setWindowButtonPosition(S.store.verticalTabs ? { x: 14, y: 16 } : { x: 14, y: 13 }); };
const BAR_HEIGHT = 32; // bookmarks bar, must match ui/style.css
const PANEL_WIDTH = 340; // shields panel, must match ui/style.css
const NEWTAB = path.join(__dirname, 'ui', 'newtab.html');
const isNewTab = (u) => /^file:[^?#]*\/ui\/newtab\.html([?#]|$)/.test(u);
const SEARCH = 'https://duckduckgo.com/?q=';
const SUGGEST_ROW = 48; // row height + padding, must match ui/suggest.html
const SUGGEST_PAD = 12;

// Each window: { win, kind, ses, tabs, activeId, suggestView, editView, toastView, panel, suggestions, openFolder, folderRect, lastSuggest, pending, closed }.
// kind: 'normal' | 'private' | 'tor' (see private.js); ses: the session its tabs use; closed: private windows' own ⇧⌘T list.
// suggestView: overlay under the address bar, above the page. editView: bookmark editor popover. toastView: "Deleted … Undo" bar at the bottom.
// panel: 'shields' | 'bookmarks' | 'history' | null. tabs: webContents id -> { view, w, blocked, log, favicon, … }, w = the tab's window.
const windows = new Set();
const TOAST_W = 380, TOAST_H = 52, TOAST_MS = 6000;

const live = (w) => w && !w.win.isDestroyed();
const focusedW = () => [...windows].find((w) => w.win === BrowserWindow.getFocusedWindow()) || (live(S.lastW) ? S.lastW : [...windows][0]);
const tabOf = (id) => { for (const w of windows) if (w.tabs.has(id)) return w.tabs.get(id); };
// Popups (sign-in, payment) by webContents id, as records shaped like a tab, so Guard and site permissions treat them the same (see watchPopup).
const popups = new Map();
const pageTab = (id) => tabOf(id) || popups.get(id);
const allTabs = () => [...windows].flatMap((w) => [...w.tabs]);
const openPages = () => [...allTabs().map(([, t]) => t), ...popups.values()].filter((t) => !t.later); // loaded tabs, and popups

function frontWindow() {
  const w = [...windows].find((x) => live(x) && x.kind === 'normal') || createWindow({ tabs: [] }, true);
  w.win.show();
  w.win.focus();
  return w;
}

// saved: { tabs, active, bounds } from session.json. `empty`: no tabs yet (a tab is about to be moved in).
// kind: 'normal', 'private' or 'tor' (a Tor window must come from openTorWindow, which starts tor first).
// The window's own color (seen while it opens and behind the UI) matches the light or dark chrome in ui/style.css.
const windowColor = (kind) => (nativeTheme.shouldUseDarkColors
  ? { private: '#1d1730', tor: '#1a1428' }[kind] || '#18191c'
  : { private: '#e4dff2', tor: '#e7deee' }[kind] || '#e8e9ec');
app.whenReady().then(() => nativeTheme.on('updated', () => { for (const w of windows) if (live(w)) w.win.setBackgroundColor(windowColor(w.kind)); }));

// Where a window goes: where it was, unless its top can't be reached there (a display unplugged since, or many windows each
// opened a little lower than the last).
function reachable(b) {
  if (!b) return {};
  const shows = ({ workArea: a }) => Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x) >= 100 && b.y >= a.y - 40 && b.y <= a.y + a.height - 40;
  if (![b.x, b.y, b.width, b.height].every(Number.isFinite)) return {};
  if (screen.getAllDisplays().some(shows)) return b;
  const a = screen.getPrimaryDisplay().workArea;
  return { x: a.x, y: a.y, width: Math.min(b.width, a.width), height: Math.min(b.height, a.height) };
}
function createWindow(saved = {}, empty = false, kind = 'normal') {
  const groups = Object.entries(saved.groups && typeof saved.groups === 'object' ? saved.groups : {})
    .filter(([, g]) => g && typeof g === 'object').map(([id, g]) => [id, { name: String(g.name || '').slice(0, 40), color: g.color in Groups.GROUP_COLORS ? g.color : 'grey', collapsed: !!g.collapsed }]);
  const w = { kind, ses: Private.sessionFor(kind), closed: [], tabs: new Map(), groups: new Map(groups), activeId: null, panel: null, suggestions: [], openFolder: null, folderRect: null, lastSuggest: null, pending: false };
  w.win = new BrowserWindow({
    width: 1280,
    height: 820,
    ...reachable(saved.bounds),
    minWidth: 600,
    minHeight: 400,
    enableLargerThanScreen: true, // a fullscreen video's window covers the menu bar too (coverScreen)
    backgroundColor: windowColor(kind),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: S.store.verticalTabs ? { x: 14, y: 16 } : { x: 14, y: 13 },
    webPreferences: { preload: path.join(__dirname, 'ui', 'preload.js'), sandbox: true, contextIsolation: true },
  });
  windows.add(w);
  if (kind === 'normal') S.lastClosed = null; // the session is this window's now; the last one stays in Reopen Closed Window
  S.lastW = w;
  w.win.loadFile(path.join(__dirname, 'ui', 'index.html'), { query: { platform: process.platform } });
  w.win.webContents.on('did-finish-load', () => { // bookmarks bar needs the list at startup
    Data.sendLists();
    Commands.sendState(w);
    Menus.buildMenu(); // menu icons need a window to draw them
    Downloads.sendDownloads();
  });
  w.win.on('focus', () => { S.lastW = w; if (w.coverBounds) w.win.setAlwaysOnTop(true, 'screen-saver'); });
  w.win.on('blur', () => { if (w.coverBounds) w.win.setAlwaysOnTop(false); }); // a fullscreen video doesn't sit over other apps
  // The green button or ⌃⌘F ends the window's fullscreen but not the page's: end that too, so the tabs and toolbar come back.
  w.win.on('leave-full-screen', () => {
    if (w.htmlExit) Tabs.endHtmlFull(w); // the page already left: show the tabs now the animation is done
    else if (w.htmlFull) Tabs.active(w)?.executeJavaScript('document.exitFullscreen()', true).catch(() => {});
  });
  w.win.on('resize', () => { Tabs.layout(w); Overlays.hideOverlays(w); Overlays.hideView(w, w.toastView); Overlays.hideView(w, w.tabSearchView); if (w.findView.getVisible()) Tabs.placeFind(w); SignIn.showSignIn(w); });
  w.win.on('close', (e) => { // tabs are still there; closing the last tab saves an empty session
    if (!S.quitting && !w.agreed && [...w.tabs.values()].some((t) => !t.later)) { // unsaved changes? Then it closes again
      e.preventDefault();
      w.asking ??= Tabs.okToLose([...w.tabs.values()], 'Close this window?', 'Close Window').then((ok) => {
        w.asking = null;
        if (ok && live(w)) { w.agreed = true; w.win.close(); }
        return ok;
      });
      return;
    }
    if (S.quitting || Private.isPrivate(w)) return; // private and Tor windows can't be reopened
    const last = [...windows].filter((x) => !Private.isPrivate(x)).length === 1;
    if (last) Tabs.saveSession();
    const snap = Tabs.snapshot(w);
    if (!snap.tabs.some(Boolean)) return; // nothing worth reopening
    if (last) S.lastClosed = snap; // it comes back at the next launch, so quitting takes it off this list again (main.js)
    S.closedWindows.push(snap);
    if (S.closedWindows.length > 10) S.closedWindows.shift();
    Data.saveClosedWindows();
  });
  w.win.on('closed', () => {
    windows.delete(w);
    if (!windows.size) for (const t of w.tabs.values()) t.site = null; // Bastion quits and these tabs come back: not "closed" for Forget me
    for (const t of w.tabs.values()) t.view.webContents.close(); // stop its pages, sound included
    for (const v of [w.suggestView, w.editView, w.dlView, w.findView, w.toastView, w.tabSearchView, w.loginView, w.readerView]) v?.webContents.close();
    w.tabs.clear();
    if (S.toastOffer?.w === w) { clearTimeout(S.toastTimer); S.toastOffer = null; }
    if (S.lastW === w) S.lastW = [...windows].pop() || null;
    if (!S.quitting && windows.size) Tabs.saveSession();
    if (Private.isPrivate(w) && ![...windows].some((x) => x.kind === w.kind)) Private.endPrivate(w.kind);
  });
  Overlays.createSuggestView(w);
  if (!empty) {
    const ids = (Array.isArray(saved.tabs) ? saved.tabs : []).map((t) => (t?.entries?.length ? Tabs.createTab(w, null, t, true) : Tabs.createTab(w)));
    Tabs.sortPinned(w);
    if (ids.length) Tabs.activate(ids[saved.active] ?? ids[0]);
    else Tabs.createTab(w);
  }
  return w;
}

// Runs `open` now, or once the first windows are open: links and files from other apps can come before them.
const whenWindows = (open) => (S.pendingOpens ? S.pendingOpens.push(open) : open());

Object.assign(module.exports, {
  uiTop, sideWidth, placeWindowButtons, BAR_HEIGHT, PANEL_WIDTH, NEWTAB, isNewTab, SEARCH, SUGGEST_ROW, SUGGEST_PAD,
  windows, TOAST_W, TOAST_H, TOAST_MS, live, focusedW, tabOf, popups, pageTab, allTabs, openPages, frontWindow, windowColor, createWindow,
  whenWindows
});
