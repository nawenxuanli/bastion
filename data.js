// Browsing data: bookmarks, history, favicons and closed tabs; saving them and sending them to the UI.
const B = require('./bookmarks');
const S = require('./state');
const Files = require('./files');
const Win = require('./windows');
const Guard = require('./guard');
const Wallpaper = require('./wallpaper');
const Toast = require('./toast');
const Commands = require('./commands');
const Menus = require('./menus');
const Autofill = require('./autofill');
const Private = require('./private');

const HISTORY_LIMIT = 5000;
const saveBookmarks = () => Files.writeJson(Files.dataFile('bookmarks.json'), S.bookmarks);
const saveFolders = () => Files.writeJson(Files.dataFile('folders.json'), S.folders);
// Apply a bookmarks.js result, persist it and refresh the UI.
function applyBookmarks(next) {
  if (next.bookmarks === S.bookmarks && next.folders === S.folders) return;
  ({ bookmarks: S.bookmarks, folders: S.folders } = next);
  saveBookmarks();
  saveFolders();
  Commands.sendState();
  sendLists();
  Menus.buildMenu(); // Bookmarks menu lists them
  // Update new-tab tiles in place: a reload would take focus from the address bar.
  for (const [, t] of Win.allTabs()) if (Win.isNewTab(t.view.webContents.getURL())) t.view.webContents.executeJavaScript(`renderTiles(${newTabQuery().bm})`).catch(() => {});
}
const bmState = () => ({ bookmarks: S.bookmarks, folders: S.folders });
const saveHistory = () => Files.writeJson(Files.dataFile('history.json'), S.history);
let historyTimer;
const saveClosedTabs = () => { Files.writeJson(Files.dataFile('closed-tabs.json'), S.closedTabs); Menus.buildMenu(); }; // menu lists them
const saveClosedWindows = () => { Files.writeJson(Files.dataFile('closed-windows.json'), S.closedWindows); Menus.buildMenu(); }; // menu lists them
const saveHistorySoon = () => { clearTimeout(historyTimer); historyTimer = setTimeout(saveHistory, 2000); };

function recordVisit(url, title) {
  if (!/^https?:/.test(url) || S.history[0]?.url === url) return;
  S.history.unshift({ url, title: title || url, time: Date.now() });
  S.history.length = Math.min(S.history.length, HISTORY_LIMIT);
  saveHistorySoon();
  if ([...Win.windows].some((w) => w.panel === 'history')) sendLists();
}

// Favicons cached locally as data URLs (keyed by hostname), so lists never hit a site or a favicon service.
let faviconTimer;
const saveFaviconsSoon = () => { clearTimeout(faviconTimer); faviconTimer = setTimeout(() => Files.writeJson(Files.dataFile('favicons.json'), S.favicons), 2000); };

// shortcut: fetched once per host; a site that changes its icon keeps the old one until favicons.json is deleted.
async function cacheFavicon(pageUrl, iconUrl) {
  const host = Guard.hostOf(pageUrl);
  if (!host || !iconUrl || S.favicons[host]) return;
  let data = iconUrl.startsWith('data:image/') ? iconUrl : '';
  if (!data && /^https?:/.test(iconUrl)) {
    try {
      const res = await S.ses.fetch(iconUrl); // browsing session: same cookies/cache/blocking as the page
      const type = (res.headers.get('content-type') || '').split(';')[0];
      if (!res.ok || !type.startsWith('image/')) return;
      const buf = Buffer.from(await res.arrayBuffer());
      data = `data:${type};base64,${buf.toString('base64')}`;
    } catch { return; }
  }
  if (!data || data.length > 64e3) return; // skip huge icons
  S.favicons[host] = data;
  saveFaviconsSoon();
  sendLists();
  Menus.buildMenu(); // History and Bookmarks menus show icons
}

// Forget the icons of sites nothing lists any more, so favicons.json doesn't name sites you deleted. Returns an undo.
function dropIcons() {
  const lists = [S.history, S.bookmarks, S.passwords.map((p) => ({ url: p.origin })), S.closedTabs.map((t) => t.entries[t.index] || {})];
  const keep = new Set(lists.flat().map((x) => Guard.hostOf(x.url)));
  const gone = Object.entries(S.favicons).filter(([host]) => !keep.has(host));
  const save = () => Files.writeJson(Files.dataFile('favicons.json'), S.favicons);
  S.favicons = Object.fromEntries(Object.entries(S.favicons).filter(([host]) => keep.has(host)));
  save();
  return () => { S.favicons = { ...Object.fromEntries(gone), ...S.favicons }; save(); };
}

// Only the icons for entries actually shown.
function iconsFor(entries) {
  const out = {};
  for (const e of entries) { const h = Guard.hostOf(e.url); if (S.favicons[h]) out[h] = S.favicons[h]; }
  return out;
}

function sendLists() {
  const recent = S.history.slice(0, 1000); // icons for these only: older visits show a letter
  const logins = S.passwords.map(({ id, origin, username }) => ({ id, origin, username })); // never the passwords themselves
  // Labels only: card numbers and full addresses stay in the main process.
  const addressRows = Autofill.usable(S.addresses).map((a) => ({ id: a.id, title: Autofill.addressLabel(a), sub: [a.data.zip, a.data.country].filter(Boolean).join(' · ') || 'Address' }));
  const cardRows = Autofill.usable(S.cards).map((c) => ({ id: c.id, title: Autofill.cardLabel(c), sub: c.data.name || 'Card' }));
  const lists = { bookmarks: S.bookmarks, folders: S.folders, tree: B.folderTree(S.folders), history: S.history, passwords: logins, addresses: addressRows, cards: cardRows, favicons: iconsFor([...S.bookmarks, ...recent, ...logins.map((p) => ({ url: p.origin }))]) };
  for (const w of Win.windows) if (Win.live(w)) w.win.webContents.send('lists', lists);
}

const newTabQuery = (w) => ({
  total: String(S.store.totalBlocked),
  mode: w?.kind || 'normal',
  tor: w?.kind === 'tor' ? Private.torStatus() : '',
  wp: !w || w.kind === 'normal' ? Wallpaper.wallpaperParam() : 'none',
  bm: JSON.stringify(S.bookmarks.slice(0, 8).map(({ url, title }) => ({ url, title, icon: S.favicons[Guard.hostOf(url)] || '' }))),
});

// Delete the history entries `drop` matches, with Undo putting them back in time order.
function deleteHistory(w, drop, text) {
  const removed = S.history.filter(drop);
  if (!removed.length) return void dropIcons(); // closed tabs or windows were cleared: their icons go too
  S.history = S.history.filter((h) => !drop(h));
  saveHistory();
  const putIconsBack = dropIcons();
  sendLists();
  Toast.offerUndo(w, text, () => {
    putIconsBack();
    S.history = [...S.history, ...removed].sort((a, b) => b.time - a.time);
    saveHistory();
    sendLists();
  }, () => deleteHistory(Win.live(w) ? w : Win.focusedW(), drop, text));
}

Object.assign(module.exports, {
  HISTORY_LIMIT, applyBookmarks, bmState, saveHistory, saveClosedTabs, saveClosedWindows, saveHistorySoon, recordVisit,
  cacheFavicon, dropIcons, sendLists, newTabQuery, deleteHistory
});
