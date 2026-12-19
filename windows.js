// Windows: the set of open windows, which one is in front, finding a tab, and the sizes the browser UI is drawn at.
const { BrowserWindow } = require('electron');
const path = require('path');
const S = require('./state');
const Main = require('./main');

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
const isNewTab = (u) => u.startsWith('file:') && u.includes('newtab.html');
const SEARCH = 'https://duckduckgo.com/?q=';
const SUGGEST_ROW = 48; // row height + padding, must match ui/suggest.html
const SUGGEST_PAD = 12;

// Each window: { win, kind, ses, tabs, activeId, suggestView, editView, toastView, panel, suggestions, openFolder, folderRect, lastSuggest, pending, closed }.
// kind: 'normal' | 'private' | 'tor' (see "private & Tor windows"); ses: the session its tabs use; closed: private windows' own ⇧⌘T list.
// suggestView: overlay under the address bar, above the page. editView: bookmark editor popover. toastView: "Deleted … Undo" bar at the bottom.
// panel: 'shields' | 'bookmarks' | 'history' | null. tabs: webContents id -> { view, w, blocked, log, favicon, … }, w = the tab's window.
const windows = new Set();
const TOAST_W = 380, TOAST_H = 52, TOAST_MS = 6000;

const live = (w) => w && !w.win.isDestroyed();
const focusedW = () => [...windows].find((w) => w.win === BrowserWindow.getFocusedWindow()) || (live(S.lastW) ? S.lastW : [...windows][0]);
const tabOf = (id) => { for (const w of windows) if (w.tabs.has(id)) return w.tabs.get(id); };
const allTabs = () => [...windows].flatMap((w) => [...w.tabs]);

function frontWindow() {
  const w = [...windows].find((x) => live(x) && x.kind === 'normal') || Main.createWindow({ tabs: [] }, true);
  w.win.show();
  w.win.focus();
  return w;
}

Object.assign(module.exports, {
  uiTop, sideWidth, placeWindowButtons, BAR_HEIGHT, PANEL_WIDTH, NEWTAB, isNewTab, SEARCH, SUGGEST_ROW, SUGGEST_PAD,
  windows, TOAST_W, TOAST_H, TOAST_MS, live, focusedW, tabOf, allTabs, frontWindow
});
