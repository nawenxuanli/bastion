// Overlays above the page: address bar suggestions, tab search, the bookmark editor, bookmarks bar folder menus and their right-click menus.
const B = require('./bookmarks');
const path = require('path');
const { Menu, WebContentsView } = require('electron');
const { rankSuggestions } = require('./suggest');
const S = require('./state');
const Win = require('./windows');
const Guard = require('./guard');
const Data = require('./data');
const Tabs = require('./tabs');
const Commands = require('./commands');
const Private = require('./private');

// ---------- address bar suggestions ----------
function createOverlay(w, file) {
  const view = new WebContentsView({ webPreferences: { preload: path.join(__dirname, 'ui', 'preload.js'), sandbox: true, contextIsolation: true } });
  view.setBackgroundColor('#00000000');
  view.setVisible(false);
  view.webContents.loadFile(path.join(__dirname, 'ui', file));
  w.win.contentView.addChildView(view);
  return view;
}
function createSuggestView(w) {
  w.suggestView = createOverlay(w, 'suggest.html');
  w.editView = createOverlay(w, 'bookmark-edit.html');
  w.dlView = createOverlay(w, 'dl-address.html');
  w.findView = createOverlay(w, 'find.html');
  w.toastView = createOverlay(w, 'toast.html');
  w.loginView = createOverlay(w, 'login.html');
  w.tabSearchView = createOverlay(w, 'tabsearch.html');
  w.tabSearchView.webContents.on('blur', () => { w.tabSearchHidden = Date.now(); hideView(w, w.tabSearchView); }); // click elsewhere closes it
}

// Tab search (⇧⌘A): the open tabs of every window of this kind, then (normal windows) recently closed tabs.
const TS_W = 360, TS_H = 440; // the popup fills this, ui/tabsearch.html
function tabSearchItems(w, reset) {
  const tabs = [...Win.windows].filter((x) => Win.live(x) && x.kind === w.kind).flatMap((x) => [...x.tabs].map(([id, t]) => {
    const page = t.later ? t.later.entries[t.later.index] || {} : { title: t.view.webContents.getTitle(), url: t.view.webContents.getURL() };
    const url = Win.isNewTab(page.url || '') ? '' : page.url || '';
    return { id, title: page.title || url || 'New Tab', url, icon: S.favicons[Guard.hostOf(url)] || '', active: x === w && id === w.activeId };
  }));
  // reopenTab(i) always picks from closedTabs, so private and Tor windows list none (⇧⌘T reopens theirs)
  const closed = Private.isPrivate(w) ? [] : S.closedTabs.map((t, i) => {
    const p = t.entries[t.index] || {};
    return { i, title: p.title || p.url || 'Tab', url: p.url || '', icon: S.favicons[Guard.hostOf(p.url)] || '' };
  }).reverse().slice(0, 10);
  return { tabs, closed, reset };
}
async function showTabSearch(w) {
  if (!Win.live(w)) return;
  if (w.tabSearchView.getVisible()) return hideView(w, w.tabSearchView);
  if (Date.now() - (w.tabSearchHidden || 0) < 300) return; // the button click that just closed it by blurring it
  const [left, right, bottom] = await w.win.webContents.executeJavaScript(
    "(() => { const r = document.getElementById('tabsearch').getBoundingClientRect(); return [r.left, r.right, r.bottom]; })()");
  const [width, height] = w.win.getContentSize();
  const vertical = S.store.verticalTabs;
  const x = Math.max(8, Math.min(vertical ? left : right - TS_W, width - TS_W - 8));
  const y = Math.max(8, Math.min(bottom + 4, height - TS_H - 8));
  w.win.contentView.addChildView(w.tabSearchView); // re-adding raises it above tab views
  w.tabSearchView.setBounds({ x: Math.round(x), y: Math.round(y), width: TS_W, height: TS_H });
  w.tabSearchView.webContents.send('tab-search', tabSearchItems(w, true));
  w.tabSearchView.setVisible(true);
  w.tabSearchView.webContents.focus();
}

// A hidden view that still holds keyboard focus swallows the next click in the window, so hand focus back to the toolbar.
function hideView(w, view) {
  if (!Win.live(w) || !view?.getVisible()) return;
  const hadFocus = view.webContents.isFocused();
  view.setVisible(false);
  view.setBounds({ x: 0, y: 0, width: 0, height: 0 }); // hidden views still swallow native drags over their area
  if (hadFocus) w.win.webContents.focus();
}

function hideOverlays(w) {
  showSuggestions(w, null);
  hideView(w, w.editView);
  hideView(w, w.dlView);
}

// Bookmark editor popover, shown under the star after bookmarking.
const EDIT_W = 320;
const EDIT_H = 214; // must fit ui/bookmark-edit.html
// Right-click menu for a bookmark anywhere: bar, folder menus, panel, new-tab tiles.
function bookmarkMenu(w, url) {
  if (!S.bookmarks.some((b) => b.url === url)) return;
  Menu.buildFromTemplate([
    { label: 'Open in New Tab', click: () => { showSuggestions(w, null); Tabs.createTab(w, url); } },
    { label: 'Edit…', click: () => showEditor(w, url) },
    { type: 'separator' },
    { label: 'Delete', click: () => { showSuggestions(w, null); Commands.commands.removeBookmark(url, w); } },
  ]).popup({ window: w.win });
}

// Right-click menu for an address-bar suggestion; the list refreshes after a delete.
function suggestMenu(w, url) {
  const bm = S.bookmarks.some((b) => b.url === url);
  const seen = S.history.some((h) => h.url === url);
  if (!bm && !seen) return;
  const refresh = () => showSuggestions(w, w.lastSuggest);
  Menu.buildFromTemplate([
    { label: 'Open in New Tab', click: () => { showSuggestions(w, null); Tabs.createTab(w, url); } },
    { type: 'separator' },
    ...(bm ? [{ label: 'Edit Bookmark…', click: () => showEditor(w, url) },
      { label: 'Delete Bookmark', click: () => { Commands.commands.removeBookmark(url, w); refresh(); } }] : []),
    ...(seen ? [{ label: 'Delete from History', click: () => {
      // every visit, since the suggestion stands for all of them
      Data.deleteHistory(w, (h) => h.url === url, `Deleted ${Guard.hostOf(url) || url} from history`);
      refresh();
    } }] : []),
  ]).popup({ window: w.win });
}

// Right-click menu for one visit in the history panel.
function historyMenu(w, { time, url } = {}) {
  const h = S.history.find((x) => x.time === time && x.url === url);
  if (!h) return;
  Menu.buildFromTemplate([
    { label: 'Open in New Tab', click: () => Tabs.createTab(w, h.url) },
    { type: 'separator' },
    { label: 'Delete from History', click: () => Commands.commands.removeHistory(h, w) },
  ]).popup({ window: w.win });
}

function showEditor(w, url) {
  const bm = S.bookmarks.find((b) => b.url === url);
  if (!bm || !Win.live(w)) return;
  showSuggestions(w, null);
  const [width] = w.win.getContentSize();
  w.win.contentView.addChildView(w.editView);
  w.editView.setBounds({ x: Math.max(8, width - EDIT_W - 116), y: Win.uiTop() - 4, width: EDIT_W, height: EDIT_H });
  w.editView.webContents.send('edit', { url: bm.url, title: bm.title, folder: bm.folder || '', tree: B.folderTree(S.folders) });
  w.editView.setVisible(true);
  w.editView.webContents.focus();
}

// The overlay serves both address bar suggestions and bookmark-bar folder menus.
// selected: row to highlight (-1 for none).
function showOverlay(w, items, rect, selected = -1) {
  if (!items.length) return hideView(w, w.suggestView);
  items = items.map((i) => ({ ...i, icon: S.favicons[Guard.hostOf(i.url)] || '' }));
  w.win.contentView.addChildView(w.suggestView); // re-adding raises it above tab views
  const room = w.win.getContentSize()[1] - Math.round(rect.y) - 8; // a long folder stops at the window's bottom and scrolls (ui/suggest.html)
  w.suggestView.setBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.max(Win.SUGGEST_ROW + Win.SUGGEST_PAD, Math.min(items.length * Win.SUGGEST_ROW + Win.SUGGEST_PAD, room)) });
  w.suggestView.webContents.send('suggestions', { items, selected });
  w.suggestView.setVisible(true);
}

// w.lastSuggest: last address-bar query, to refresh the list after a delete
function showSuggestions(w, arg) {
  if (!Win.live(w)) return;
  w.openFolder = null;
  if (arg?.query) w.lastSuggest = arg;
  w.suggestions = arg?.query ? rankSuggestions(arg.query, S.bookmarks, S.history) : [];
  w.win.webContents.send('suggestions', w.suggestions);
  showOverlay(w, w.suggestions, arg?.rect);
}

// arg: { id, rect } from the bar (second click on the same folder closes it), or { id, keep: true } from a subfolder row.
// arg.select: 0 to highlight the first row (opened from the keyboard).
function showFolderMenu(w, arg) {
  const id = arg && (arg.keep || w.openFolder !== arg.id) ? arg.id : null;
  if (arg?.rect) w.folderRect = arg.rect;
  showSuggestions(w, null);
  if (id === null || !w.folderRect) return;
  w.openFolder = id;
  const items = [
    ...S.folders.filter((f) => f.parent === id).map((f) => ({ folderId: f.id, title: f.name, url: '' })),
    ...S.bookmarks.filter((b) => b.folder === id).map((b) => ({ ...b, bookmarked: true })),
  ];
  if (!items.length) items.push({ title: '(empty folder)', url: '', empty: true });
  showOverlay(w, items, w.folderRect, items[0].empty ? -1 : arg.select ?? -1);
  w.suggestView.webContents.focus(); // arrow keys, Return and Esc go to the menu (suggest.js)
}

// ← in the folder menu: up to the parent folder, or at the top level the previous folder on the bar.
function folderMenuBack(w) {
  const parent = S.folders.find((f) => f.id === w.openFolder)?.parent;
  if (parent) showFolderMenu(w, { id: parent, keep: true, select: 0 });
  else cycleBarFolder(w, -1, true);
}

// ⌃⌘B: open the first folder on the bookmarks bar; press again for the next one, and after the last it closes.
// Only folders that are on screen count (not when the bar is hidden or the folder has overflowed to »).
// dir: 1 next, -1 previous. wrap (the menu's ← / →): go round instead of closing past the end.
async function cycleBarFolder(w, dir = 1, wrap = false) {
  if (!Win.live(w)) return;
  const shown = await w.win.webContents.executeJavaScript(`(() => {
    const bar = document.getElementById('bar-items').getBoundingClientRect();
    return [...document.querySelectorAll('#bar-items .bar-folder')]
      .map((b) => ({ id: b.dataset.folder, r: b.getBoundingClientRect() }))
      .filter(({ r }) => r.width && r.right <= bar.right + 1)
      .map(({ id, r }) => ({ id, rect: { x: r.x, y: r.bottom + 2, width: 300 } }));
  })()`).catch(() => []);
  if (!Win.live(w)) return;
  let top = w.openFolder; // a subfolder counts as the bar folder it is in
  for (let f; (f = S.folders.find((x) => x.id === top)) && f.parent;) top = f.parent;
  const i = shown.findIndex((f) => f.id === top);
  let j = i < 0 ? (dir > 0 ? 0 : shown.length - 1) : i + dir;
  if (wrap && shown.length) j = (j + shown.length) % shown.length;
  const next = shown[j];
  if (next) showFolderMenu(w, { ...next, keep: true, select: 0 });
  else showSuggestions(w, null); // past the last folder (or no folders on the bar): close
}

Object.assign(module.exports, {
  createSuggestView, tabSearchItems, showTabSearch, hideView, hideOverlays, EDIT_W, EDIT_H, bookmarkMenu, suggestMenu,
  historyMenu, showEditor, showSuggestions, showFolderMenu, folderMenuBack, cycleBarFolder
});
