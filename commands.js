// UI <-> main: the state each window's UI is sent, and the commands the UI may send back.
const B = require('./bookmarks');
const { ipcMain, Menu, dialog, shell } = require('electron');
const Boot = require('./boot');
const S = require('./state');
const Files = require('./files');
const Win = require('./windows');
const Guard = require('./guard');
const Data = require('./data');
const Tabs = require('./tabs');
const Groups = require('./groups');
const Reading = require('./reading');
const Overlays = require('./overlays');
const Toast = require('./toast');
const Menus = require('./menus');
const Autofill = require('./autofill');
const Downloads = require('./downloads');
const Private = require('./private');
const Profiles = require('./profiles');
const Settings = require('./settings');
const Import = require('./import');
const SignIn = require('./signin');

// No window: every window (for app-wide changes like bookmarks or the bar).
function sendState(w) {
  if (!w) return Win.windows.forEach(sendState);
  if (!S.quitting) Tabs.saveSessionSoon();
  if (w.pending || !Win.live(w)) return;
  w.pending = true;
  setImmediate(() => {
    w.pending = false;
    if (!Win.live(w)) return;
    const cur = w.tabs.get(w.activeId);
    const url = cur ? cur.view.webContents.getURL() : '';
    w.win.webContents.send('state', {
      tabs: [...w.tabs].map(([id, t]) => ({
        id,
        title: (t.later ? t.later.entries[t.later.index]?.title : t.view.webContents.getTitle()) || 'New Tab',
        favicon: t.favicon,
        loading: t.view.webContents.isLoading(),
        asleep: !!t.later,
        pinned: !!t.pinned,
        muted: t.view.webContents.isAudioMuted(),
        group: t.group || null,
      })),
      groups: [...w.groups].map(([id, g]) => ({ id, ...g })),
      activeId: w.activeId,
      pdf: !!cur?.pdf,
      logins: Autofill.loginsFor(url).length + Autofill.relatedFor(url).length + Autofill.embeddedLogins(cur).reduce((n, x) => n + x.logins.length, 0),
      signup: !!Autofill.signupFrame(cur),
      reader: cur?.reading ? 'on' : cur?.readable ? 'available' : '',
      fillable: !!((Autofill.addressFrames(cur).length && Autofill.usable(S.addresses).length) || (Autofill.hasCardForm(cur) && Autofill.usable(S.cards).length) || Autofill.signupFrame(cur)),
      url: Win.isNewTab(url) ? '' : url,
      host: Win.isNewTab(url) ? '' : Guard.hostOf(url),
      secure: url.startsWith('https:'),
      canBack: !!cur?.view.webContents.navigationHistory.canGoBack(),
      canForward: !!cur?.view.webContents.navigationHistory.canGoForward(),
      loading: !!cur?.view.webContents.isLoading(),
      shieldsUp: !Guard.shieldsDown(url, w),
      shieldSite: Guard.shieldsFor(url, w), // this site's controls, and the defaults for all sites
      shieldDefaults: { ...Guard.SHIELD_DEFAULTS, ...S.store.shieldDefaults },
      shieldCustom: !!(S.store.sites[Guard.hostOf(url)] || (Private.isPrivate(w) && Guard.privateSites.get(Guard.hostOf(url)))),
      blocked: cur?.blocked ?? 0,
      log: w.panel === 'shields' ? cur?.log ?? [] : [],
      bookmarked: S.bookmarks.some((b) => b.url === url),
      totalBlocked: S.store.totalBlocked,
      panel: w.panel,
      showBar: S.store.showBar,
      vertical: S.store.verticalTabs,
      collapsed: S.store.tabsCollapsed,
      kind: w.kind,
      tor: w.kind === 'tor' ? Private.torStatus() : '',
      profile: { name: Profiles.thisProfile().name, color: Profiles.thisProfile().color },
    });
  });
}

// Native yes/no prompt: window.confirm() silently returns false in the sandboxed UI.
const ask = (w, message, detail, ok) =>
  dialog.showMessageBoxSync(w.win, { type: 'warning', message, detail, buttons: [ok, 'Cancel'], defaultId: 1, cancelId: 1 }) === 0;

// Every command gets the window it came from as `w`.
const commands = {
  go: (input, w) => {
    Overlays.hideOverlays(w);
    const url = Tabs.toUrl(input);
    if (Private.isOutside(url)) return void shell.openExternal(url).catch(() => Toast.showToast(w, 'No app opens that address')); // you typed it: no site to ask about
    Tabs.active(w)?.loadURL(url);
  },
  signIn: (login, w) => SignIn.answerSignIn(w.tabs.get(w.activeId), login),
  suggest: (arg, w) => { if (!arg && w.suggestView.webContents.isFocused()) return; Overlays.showSuggestions(w, arg); },
  suggestSelect: (i, w) => w.suggestView.webContents.send('suggestions', { items: w.suggestions, selected: i }),
  back: (_, w) => Tabs.active(w)?.navigationHistory.goBack(),
  forward: (_, w) => Tabs.active(w)?.navigationHistory.goForward(),
  reload: (_, w) => Tabs.active(w)?.reload(),
  stop: (_, w) => Tabs.active(w)?.stop(),
  reader: (_, w) => Reading.toggleReader(w),
  home: (_, w) => Tabs.active(w)?.loadFile(Win.NEWTAB, { query: Data.newTabQuery(w) }),
  newTab: (url, w) => Tabs.createTab(w, url),
  newWindow: (_, w) => Win.createWindow(Tabs.besides(w)),
  // i: which closed window (index into closedWindows); default the newest.
  reopenWindow: (i) => {
    const [snap] = S.closedWindows.splice(Number.isInteger(i) && i >= 0 ? i : S.closedWindows.length - 1, 1);
    if (!snap) return;
    Data.saveClosedWindows();
    Win.createWindow(snap);
  },
  // ⌃⌥⇧⌘N: every closed window, oldest first so the newest ends up in front.
  reopenAllWindows: () => {
    const all = S.closedWindows.splice(0);
    if (!all.length) return;
    Data.saveClosedWindows();
    for (const snap of all) Win.createWindow(snap);
  },
  closeTab: (id, w) => Tabs.closeTab(id ?? w.activeId),
  // i: which closed tab (index into closedTabs); default the newest.
  // ⇧⌘T in a private or Tor window reopens that window's own closed tabs; a pick from the History menu (i) is a normal one.
  reopenTab: (i, w) => {
    const picked = Number.isInteger(i) && i >= 0;
    const list = !picked && Private.isPrivate(w) ? w.closed : S.closedTabs;
    const [t] = list.splice(picked ? i : list.length - 1, 1);
    if (!t) return;
    if (list === S.closedTabs) Data.saveClosedTabs();
    if (list === S.closedTabs && Private.isPrivate(w)) w = Win.frontWindow(); // a normal tab opens in a normal window
    const id = Tabs.createTab(w, null, { entries: t.entries, index: t.index, pinned: t.pinned, group: t.group });
    Tabs.moveNewestTabTo(w, t.pos);
    Tabs.sortPinned(w);
    Tabs.activate(id);
  },
  // ⌥⇧⌘T: ⇧⌘T until none are left (newest first, so each goes back where it was); a
  // private or Tor window reopens its own.
  reopenAllTabs: (_, w) => {
    const list = Private.isPrivate(w) ? w.closed : S.closedTabs;
    while (list.length && Win.live(w)) commands.reopenTab(undefined, w);
  },
  // ⌃⌥⇧⌘T: forget the closed tabs ⌥⇧⌘T would reopen (a private or Tor window: its own).
  clearClosedTabs: (_, w) => {
    const list = Private.isPrivate(w) ? w.closed : S.closedTabs;
    if (!list.length || !ask(w, `Clear ${list.length} closed tab${list.length > 1 ? 's' : ''}?`, "You won't be able to reopen them.", 'Clear')) return;
    list.length = 0;
    if (!Private.isPrivate(w)) Data.saveClosedTabs();
  },
  // ⌃⌥⌘N: forget every closed window, after asking.
  clearClosedWindows: (_, w) => {
    const n = S.closedWindows.length;
    if (!n || !ask(w, `Clear ${n} closed window${n > 1 ? 's' : ''}?`, "You won't be able to reopen them.", 'Clear')) return;
    S.closedWindows.length = 0;
    Data.saveClosedWindows();
  },
  // ⌃⌥⌘⌫: forget every closed tab (private and Tor windows' own too) and closed window, after asking.
  clearClosedAll: (_, w) => {
    const own = [...Win.windows].filter(Private.isPrivate).reduce((n, x) => n + x.closed.length, 0);
    const tabs = S.closedTabs.length + own, wins = S.closedWindows.length;
    if (!tabs && !wins) return;
    const what = [tabs && `${tabs} closed tab${tabs > 1 ? 's' : ''}`, wins && `${wins} closed window${wins > 1 ? 's' : ''}`].filter(Boolean).join(' and ');
    if (!ask(w, `Clear ${what}?`, "You won't be able to reopen them.", 'Clear')) return;
    for (const x of Win.windows) if (Private.isPrivate(x)) x.closed.length = 0;
    S.closedTabs.length = 0;
    S.closedWindows.length = 0;
    Data.saveClosedTabs();
    Data.saveClosedWindows();
  },
  activate: (id) => Tabs.activate(id),
  tabSearch: (_, w) => Overlays.showTabSearch(w),
  tabSearchHide: (_, w) => Overlays.hideView(w, w.tabSearchView),
  // the popup only lists tabs of its own window's kind, so a private one never reaches a normal tab
  tabSearchPick: (id, w) => {
    const t = Win.tabOf(id);
    Overlays.hideView(w, w.tabSearchView);
    if (t?.w.kind !== w.kind) return;
    Tabs.activate(id);
    t.w.win.focus();
  },
  tabSearchClose: async (id, w) => {
    if (Win.tabOf(id)?.w.kind === w.kind) await Tabs.closeTab(id);
    if (Win.live(w)) w.tabSearchView.webContents.send('tab-search', Overlays.tabSearchItems(w, false));
  },
  tabSearchReopen: (i, w) => { Overlays.hideView(w, w.tabSearchView); commands.reopenTab(i, w); },
  cycle: (dir, w) => {
    const ids = [...w.tabs.keys()];
    Tabs.activate(ids[(ids.indexOf(w.activeId) + dir + ids.length) % ids.length]);
  },
  toggleGroup: (g, w) => Groups.toggleGroup(w, g),
  // A tab dragged in the strip (ui/app.js): `index` is its new place among the other tabs, `group` the group it joins
  // (null: none); `detach` gives it a window of its own.
  moveTab: ({ id, index, group, detach } = {}, w) => {
    const t = w.tabs.get(id);
    if (!t || !Number.isInteger(index)) return;
    if (detach) return w.tabs.size > 1 && Tabs.moveTabToNewWindow(id);
    t.group = !t.pinned && w.groups.has(group) ? group : undefined;
    Groups.placeTab(w, id, t, index);
    Tabs.sortPinned(w);
    sendState(w);
  },
  groupMenu: (g, w) => Groups.groupMenu(w, g),
  renameGroup: ({ id, name } = {}, w) => { const g = w.groups.get(id); if (g) { g.name = String(name ?? '').trim().slice(0, 40); sendState(w); } },
  toggleBar: () => { S.store.showBar = !S.store.showBar; Files.saveStore(); Win.windows.forEach(Tabs.layout); sendState(); },
  // Vertical tabs, and the sidebar collapsed to icons: for every window, remembered.
  toggleVerticalTabs: () => { S.store.verticalTabs = !S.store.verticalTabs; Files.saveStore(); Win.windows.forEach((w) => { Win.placeWindowButtons(w); Tabs.layout(w); Overlays.hideOverlays(w); }); sendState(); Menus.buildMenu(); },
  toggleTabsCollapsed: () => { S.store.tabsCollapsed = !S.store.tabsCollapsed; Files.saveStore(); Win.windows.forEach(Tabs.layout); sendState(); },
  togglePanel: (name = 'shields', w) => {
    w.panel = w.panel === name ? null : name;
    if (w.panel) w.win.webContents.focus(); // keys go to the panel (ui/app.js), not the page
    Tabs.layout(w);
    sendState(w);
    Data.sendLists();
  },
  open: (url, w) => { Overlays.hideOverlays(w); Tabs.active(w)?.loadURL(url); },
  // Star / ⌘D: bookmark the page if needed, then open the editor (name, folder, remove).
  bookmarkPage: (_, w) => {
    const wc = Tabs.active(w);
    const url = wc?.getURL() || '';
    if (!/^https?:/.test(url)) return;
    if (w.editView.getVisible()) return Overlays.hideView(w, w.editView);
    Data.applyBookmarks(B.addBookmark(Data.bmState(), url, wc.getTitle()));
    Overlays.showEditor(w, url);
  },
  editBookmark: ({ url, title, folder }, w) => { Overlays.hideView(w, w.editView); Data.applyBookmarks(B.editBookmark(Data.bmState(), url, title, folder)); },
  closeEditor: (_, w) => Overlays.hideView(w, w.editView),
  downloadAddresses: (text, w) => { Overlays.hideView(w, w.dlView); Downloads.downloadAddresses(w, String(text || '')); },
  closeDownloadPanel: (_, w) => Overlays.hideView(w, w.dlView),
  findInPage: ({ text, forward, next }, w) => {
    const wc = Reading.shownPage(w);
    if (!wc) return;
    w.lastFind = String(text || '');
    if (!w.lastFind) { wc.stopFindInPage('clearSelection'); return; }
    wc.findInPage(w.lastFind, { forward: forward !== false, findNext: !next }); // findNext: true starts a new search
  },
  closeFind: (_, w) => Tabs.closeFind(w),
  importBrowserData: (_, w) => Import.importBrowserData(w),
  importPasswords: (_, w) => Import.importPasswords(w),
  profileMenu: (at, w) => Menu.buildFromTemplate(Profiles.profileItems(() => w)).popup({ window: w.win, x: Math.round(at?.x ?? 100), y: Math.round(at?.y ?? 80) }),
  editProfile: ({ title, folder } = {}, w) => {
    Overlays.hideView(w, w.editView);
    const name = String(title || '').trim().slice(0, 40);
    if (!name) return;
    const color = Object.values(Profiles.PROFILE_COLORS).includes(folder) ? folder : Profiles.thisProfile().color;
    const list = Profiles.profiles();
    Profiles.saveProfiles(list.some((p) => p.id === Boot.PROFILE) ? list.map((p) => (p.id === Boot.PROFILE ? { ...p, name, color } : p)) : [...list, { id: Boot.PROFILE, name, color }]);
    Menus.buildMenu();
    for (const x of Win.windows) if (Win.live(x)) sendState(x);
  },
  addFolder: ({ name, parent }) => Data.applyBookmarks(B.addFolder(Data.bmState(), name, parent)),
  renameFolder: ({ id, name }) => Data.applyBookmarks(B.renameFolder(Data.bmState(), id, name)),
  moveFolder: ({ id, parent }) => Data.applyBookmarks(B.moveFolder(Data.bmState(), id, parent)),
  removeFolder: (id, w) => {
    const f = S.folders.find((x) => x.id === id);
    if (f && ask(w, `Delete folder "${f.name}"?`, 'Its bookmarks and subfolders are kept and moved up one level.', 'Delete')) commands.deleteFolder(id, w);
  },
  deleteFolder: (id, w) => { // no prompt: for Redo
    const f = S.folders.find((x) => x.id === id);
    if (!f) return;
    const index = S.folders.indexOf(f);
    const subIds = new Set(S.folders.filter((x) => x.parent === id).map((x) => x.id));
    const bmUrls = new Set(S.bookmarks.filter((b) => b.folder === id).map((b) => b.url));
    Data.applyBookmarks(B.removeFolder(Data.bmState(), id));
    Toast.offerUndo(w, `Deleted folder “${f.name}”`, () => {
      if (S.folders.some((x) => x.id === id)) return;
      const back = { ...f, parent: S.folders.some((x) => x.id === f.parent) ? f.parent : '' }; // its parent may be gone since
      // Move contents back in, unless they were moved elsewhere in the meantime.
      const sub = S.folders.map((x) => (subIds.has(x.id) && x.parent === f.parent ? { ...x, parent: id } : x));
      Data.applyBookmarks({
        folders: [...sub.slice(0, index), back, ...sub.slice(index)],
        bookmarks: S.bookmarks.map((b) => (bmUrls.has(b.url) && b.folder === f.parent ? { ...b, folder: id } : b)),
      });
    }, () => commands.deleteFolder(id, Win.live(w) ? w : Win.focusedW()));
  },
  moveBookmark: ({ url, folder, before }) => Data.applyBookmarks(B.moveBookmark(Data.bmState(), url, folder, before)),
  folderMenu: (arg, w) => Overlays.showFolderMenu(w, arg),
  modeMenu: (at, w) => Private.showModeMenu(w, at),
  downloadsMenu: (at, w) => Downloads.showDownloadsMenu(w, at),
  loginsMenu: (at, w) => Autofill.showLoginsMenu(w, at),
  loginMenu: (id, w) => Autofill.showLoginMenu(w, id),
  entryMenu: ({ kind, id } = {}, w) => Autofill.showEntryMenu(w, kind, id),
  saveEntry: (x, w) => Autofill.saveEntry(w, x),
  removeEntry: ({ kind, id } = {}, w) => {
    const list = kind === 'card' ? S.cards : kind === 'address' ? S.addresses : null;
    const index = list ? list.findIndex((e) => e.id === id) : -1;
    if (index < 0) return;
    const [old] = list.splice(index, 1);
    Autofill.saveAutofill();
    Data.sendLists();
    sendState();
    Toast.offerUndo(w, `Deleted ${kind === 'card' ? Autofill.cardLabel(old) : 'address'}`, () => {
      if (list.some((e) => e.id === id)) return;
      list.splice(Math.min(index, list.length), 0, old);
      Autofill.saveAutofill();
      Data.sendLists();
      sendState();
    }, () => commands.removeEntry({ kind, id }, Win.live(w) ? w : Win.focusedW()));
  },
  removeLogin: (id, w) => {
    const index = S.passwords.findIndex((p) => p.id === id);
    if (index < 0) return;
    const old = S.passwords[index];
    S.passwords = S.passwords.filter((p) => p.id !== id);
    Autofill.savePasswords();
    Data.sendLists();
    sendState();
    Toast.offerUndo(w, `Deleted password for ${old.username || Autofill.hostLabel(old.origin)}`, () => {
      if (S.passwords.some((p) => p.id === id)) return;
      S.passwords.splice(Math.min(index, S.passwords.length), 0, old);
      Autofill.savePasswords();
      Data.sendLists();
      sendState();
    }, () => commands.removeLogin(id, Win.live(w) ? w : Win.focusedW()));
  },
  folderMenuNext: (_, w) => Overlays.cycleBarFolder(w, 1, true),
  folderMenuBack: (_, w) => Overlays.folderMenuBack(w),
  closeFolderMenu: (_, w) => Overlays.showSuggestions(w, null),
  bookmarkMenu: (url, w) => Overlays.bookmarkMenu(w, url),
  historyMenu: (time, w) => Overlays.historyMenu(w, time),
  tabMenu: (id) => Tabs.tabMenu(id),
  suggestMenu: (url, w) => (w.openFolder !== null ? Overlays.bookmarkMenu(w, url) : Overlays.suggestMenu(w, url)), // same overlay shows folder menus
  // ⌥⇧⌘⌫: delete every bookmark and folder, after asking; Undo puts them back (alongside any added since).
  clearBookmarks: (_, w) => {
    if (!S.bookmarks.length && !S.folders.length) return;
    if (ask(w, `Delete all ${S.bookmarks.length} bookmark${S.bookmarks.length === 1 ? '' : 's'}${S.folders.length ? ` and ${S.folders.length} folder${S.folders.length === 1 ? '' : 's'}` : ''}?`, 'You can undo this for a few seconds.', 'Delete All')) commands.deleteAllBookmarks(null, w);
  },
  deleteAllBookmarks: (_, w) => { // no prompt: for Redo
    if (!S.bookmarks.length && !S.folders.length) return;
    Overlays.hideView(w, w.editView);
    const old = { folders: S.folders, bookmarks: S.bookmarks };
    Data.applyBookmarks({ folders: [], bookmarks: [] });
    Toast.offerUndo(w, 'Deleted all bookmarks', () => {
      const ids = new Set(old.folders.map((f) => f.id));
      const urls = new Set(old.bookmarks.map((b) => b.url));
      Data.applyBookmarks({
        folders: [...old.folders, ...S.folders.filter((f) => !ids.has(f.id))],
        bookmarks: [...old.bookmarks, ...S.bookmarks.filter((b) => !urls.has(b.url))],
      });
    }, () => commands.deleteAllBookmarks(null, Win.live(w) ? w : Win.focusedW()));
  },
  removeBookmark: (url, w) => {
    const index = S.bookmarks.findIndex((b) => b.url === url);
    if (index < 0) return;
    Overlays.hideView(w, w.editView);
    const old = S.bookmarks[index];
    Data.applyBookmarks({ folders: S.folders, bookmarks: S.bookmarks.filter((b) => b.url !== url) });
    Toast.offerUndo(w, `Deleted “${old.title || Guard.hostOf(url)}”`, () => {
      if (S.bookmarks.some((b) => b.url === url)) return;
      const bm = { ...old, folder: S.folders.some((f) => f.id === old.folder) ? old.folder : '' }; // its folder may be gone since
      Data.applyBookmarks({ folders: S.folders, bookmarks: [...S.bookmarks.slice(0, index), bm, ...S.bookmarks.slice(index)] });
    }, () => commands.removeBookmark(url, Win.live(w) ? w : Win.focusedW()));
  },
  toastAction: () => Toast.runPending(),
  removeHistory: ({ time, url } = {}, w) => {
    const h = S.history.find((x) => x.time === time && x.url === url);
    if (h) Data.deleteHistory(w, (x) => x.time === time && x.url === url, `Deleted “${h.title || Guard.hostOf(h.url)}” from history`);
  },
  clearHistory: (_, w) => {
    if (!(S.history.length || S.closedTabs.length || S.closedWindows.length) || !ask(w, 'Clear all browsing history?', 'You can undo this for a few seconds.', 'Clear History')) return;
    S.closedTabs = []; // they hold visited pages too; Undo does not bring them back
    S.closedWindows = [];
    Data.saveClosedTabs();
    Data.saveClosedWindows();
    Data.deleteHistory(w, () => true, 'Cleared browsing history');
  },
  // ⌃⌥⇧⌘⌫: Clear Browsing History and Delete All Bookmarks in one go, with one prompt and one Undo.
  clearHistoryAndBookmarks: (_, w) => {
    if (!(S.history.length || S.closedTabs.length || S.closedWindows.length || S.bookmarks.length || S.folders.length)) return;
    if (!ask(w, 'Clear all browsing history and delete all bookmarks?', 'You can undo this for a few seconds (closed tabs and windows stay cleared).', 'Clear All')) return;
    commands.wipeHistoryAndBookmarks(null, w);
  },
  wipeHistoryAndBookmarks: (_, w) => { // no prompt: for Redo
    S.closedTabs = []; // they hold visited pages too; Undo does not bring them back
    S.closedWindows = [];
    Data.saveClosedTabs();
    Data.saveClosedWindows();
    Overlays.hideView(w, w.editView);
    const old = { history: S.history, folders: S.folders, bookmarks: S.bookmarks };
    S.history = [];
    Data.saveHistory();
    Data.applyBookmarks({ folders: [], bookmarks: [] });
    const putIconsBack = Data.dropIcons();
    Data.sendLists();
    Toast.offerUndo(w, 'Cleared history and bookmarks', () => {
      putIconsBack();
      S.history = [...S.history, ...old.history].sort((a, b) => b.time - a.time);
      Data.saveHistory();
      const ids = new Set(old.folders.map((f) => f.id));
      const urls = new Set(old.bookmarks.map((b) => b.url));
      Data.applyBookmarks({
        folders: [...old.folders, ...S.folders.filter((f) => !ids.has(f.id))],
        bookmarks: [...old.bookmarks, ...S.bookmarks.filter((b) => !urls.has(b.url))],
      });
      Data.sendLists();
    }, () => commands.wipeHistoryAndBookmarks(null, Win.live(w) ? w : Win.focusedW()));
  },
  // ⌥⌘⌫: cookies, site storage, cache and saved logins of every session in use (normal, and any open private
  // or Tor windows'), after asking. Can't be undone. History and bookmarks are kept.
  clearSiteData: async (_, w) => {
    if (!ask(w, 'Clear all site data?', "Cookies, site storage and cache are deleted, so you'll be signed out of sites. This can't be undone. History and bookmarks are kept.", 'Clear Site Data')) return;
    const sessions = new Set([S.ses, ...[...Win.windows].map((x) => x.ses)]);
    await Promise.all([...sessions].flatMap((s) => [s.clearStorageData(), s.clearCache(), s.clearAuthCache()]).map((p) => p.catch(() => {})));
    Toast.showToast(Win.live(w) ? w : Win.focusedW(), 'Cleared site data');
  },
  // ⌃⌘⌫: cookies only, in every session in use, after asking. Can't be undone.
  clearCookies: async (_, w) => {
    if (!ask(w, 'Clear all cookies?', "You'll be signed out of sites. This can't be undone. Other site data, history and bookmarks are kept.", 'Clear Cookies')) return;
    const sessions = new Set([S.ses, ...[...Win.windows].map((x) => x.ses)]);
    await Promise.all([...sessions].map((s) => s.clearStorageData({ storages: ['cookies'] }).catch(() => {})));
    Toast.showToast(Win.live(w) ? w : Win.focusedW(), 'Cleared cookies');
  },
  // ⌃⇧⌘⌫: the HTTP cache of every session in use. Harmless (pages just load fresh), so no prompt.
  clearCache: async (_, w) => {
    const sessions = new Set([S.ses, ...[...Win.windows].map((x) => x.ses)]);
    await Promise.all([...sessions].map((s) => s.clearCache().catch(() => {})));
    Toast.showToast(Win.live(w) ? w : Win.focusedW(), 'Cleared cache');
  },
  // ⌥⇧⌘S: the current site's storage (local storage, IndexedDB, service workers and their caches...) and the
  // cookies it sees, in this window's session, after asking; then reload it. Can't be undone. The HTTP cache
  // can't be cleared per site (⌃⇧⌘⌫ clears it all).
  // ⌃⇧⌘S (clearCookiesHere): the same, but cookies only.
  clearSiteDataHere: async (cookiesOnly, w) => {
    cookiesOnly = cookiesOnly === true; // from the toolbar UI the argument is whatever it sent
    const wc = Tabs.active(w);
    let url;
    try { url = new URL(wc?.getURL() || ''); } catch { return; }
    if (!/^https?:$/.test(url.protocol)) return;
    const host = url.hostname;
    const what = cookiesOnly ? 'cookies' : 'site data';
    if (!ask(w, `Clear ${what} for ${host}?`, `Its ${cookiesOnly ? 'cookies are' : 'cookies and site storage are'} deleted, so you'll be signed out of it. This can't be undone.`, 'Clear')) return;
    const s = w.ses;
    const sees = (d) => { d = d.replace(/^\./, ''); return host === d || host.endsWith('.' + d); }; // cookies sent to this host
    const cookies = (await s.cookies.get({}).catch(() => [])).filter((c) => sees(c.domain || ''));
    await Promise.all([
      ...cookies.map((c) => s.cookies.remove(`${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}${c.path || '/'}`, c.name).catch(() => {})),
      cookiesOnly || s.clearStorageData({ origin: url.origin, storages: ['filesystem', 'indexdb', 'localstorage', 'shadercache', 'websql', 'serviceworkers', 'cachestorage'] }).catch(() => {}),
    ]);
    if (Win.live(w) && !wc.isDestroyed()) wc.reload();
    Toast.showToast(Win.live(w) ? w : Win.focusedW(), `Cleared ${what} for ${host}`);
  },
  clearCookiesHere: (_, w) => commands.clearSiteDataHere(true, w),
  // { scope: 'site' | 'all', key, value }: one Guard control, for this site or as the default for all sites; reloads the page.
  setShield: ({ scope, key, value }, w) => {
    if (!(key in Guard.SHIELD_DEFAULTS) || typeof value !== typeof Guard.SHIELD_DEFAULTS[key]) return;
    const host = Guard.hostOf(Tabs.active(w)?.getURL() || '');
    if (scope === 'all') S.store.shieldDefaults = { ...S.store.shieldDefaults, [key]: value };
    else if (!host) return;
    else {
      const sites = Private.isPrivate(w) ? null : S.store.sites; // a private window's changes stay in memory
      const own = { ...(sites ? sites[host] : Guard.privateSites.get(host)), [key]: value };
      if (value === { ...Guard.SHIELD_DEFAULTS, ...S.store.shieldDefaults, ...(sites ? null : S.store.sites[host]) }[key]) delete own[key]; // same as what it falls back to: follow that
      const next = Object.keys(own).length ? own : null;
      if (sites) { if (next) sites[host] = next; else delete sites[host]; } else if (next) Guard.privateSites.set(host, next); else Guard.privateSites.delete(host);
    }
    Files.saveStore();
    reloadKeepingPanel(w);
  },
  resetShields: (_, w) => {
    const host = Guard.hostOf(Tabs.active(w)?.getURL() || '');
    if (!host) return;
    if (Private.isPrivate(w)) Guard.privateSites.delete(host); else { delete S.store.sites[host]; Files.saveStore(); }
    reloadKeepingPanel(w);
  },
  toggleShields: (_, w) => {
    const host = Guard.hostOf(Tabs.active(w)?.getURL() || '');
    if (!host) return;
    if (S.store.allowlist.includes(host)) { S.store.allowlist = S.store.allowlist.filter((h) => h !== host); Files.saveStore(); }
    else if (Private.isPrivate(w)) Guard.privateAllow.has(host) ? Guard.privateAllow.delete(host) : Guard.privateAllow.add(host); // forgotten with the private windows
    else { S.store.allowlist = [...S.store.allowlist, host]; Files.saveStore(); }
    reloadKeepingPanel(w);
  },
};
// Reload the page after a Guard change. The reload pulls focus into the page twice (when it starts, and when the new
// page commits); give it back both times so the panel's keys (ui/app.js) keep working.
function reloadKeepingPanel(w) {
  const wc = Tabs.active(w);
  if (!wc) return;
  if (w.win.webContents.isFocused()) {
    const back = () => { if (Win.live(w) && wc.isFocused()) w.win.webContents.focus(); };
    wc.once('focus', back);
    wc.once('did-navigate', () => { wc.off('focus', back); back(); }); // so a later click into the page isn't undone
  }
  wc.reload();
}
// Only a window's own UI and overlays may send commands, and they act on that window.
ipcMain.on('cmd', (e, name, arg) => {
  const w = [...Win.windows].find((x) => Win.live(x) && [x.win.webContents, x.suggestView?.webContents, x.editView?.webContents, x.dlView?.webContents, x.findView?.webContents, x.toastView?.webContents, x.tabSearchView?.webContents, x.loginView?.webContents].includes(e.sender));
  if (w) commands[name]?.(arg, w);
  else if (S.settingsWin && !S.settingsWin.isDestroyed() && e.sender === S.settingsWin.webContents) Settings.settingsCommands[name]?.(arg); // it can only change settings
});

Object.assign(module.exports, { sendState, ask, commands });
