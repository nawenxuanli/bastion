// Menus: the macOS menu bar and the same menus opened from the toolbar (File, Edit, View, History, Bookmarks, Window, Help).
const { app, BrowserWindow, Menu, dialog, nativeImage, webContents } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const S = require('./state');
const Files = require('./files');
const Win = require('./windows');
const Guard = require('./guard');
const Wallpaper = require('./wallpaper');
const Tabs = require('./tabs');
const Overlays = require('./overlays');
const Toast = require('./toast');
const Commands = require('./commands');
const Downloads = require('./downloads');
const Private = require('./private');
const Profiles = require('./profiles');
const Updater = require('./updater');
const Settings = require('./settings');
const Import = require('./import');

// The page a View or File command acts on: the sign-in popup in front, if one is, else the window's tab (none behind Settings).
function frontPage(getW) {
  const f = BrowserWindow.getFocusedWindow();
  if (f && f === S.settingsWin) return null;
  return f && ![...Win.windows].some((x) => x.win === f) ? f.webContents : Tabs.active(getW());
}
// ⌘W closes what's in front: Developer Tools (not one of our windows, so found by their page), Settings or a popup, else the tab.
function closeFront(closeTab) {
  const inspected = webContents.getAllWebContents().find((wc) => !wc.isDestroyed() && wc.isDevToolsFocused());
  if (inspected) return inspected.closeDevTools();
  const f = BrowserWindow.getFocusedWindow();
  if (f && ![...Win.windows].some((x) => x.win === f)) f.close(); else closeTab();
}

// A saved tab's title for a menu, cut to `max` characters.
function pageLabel(t, max = 60) {
  const page = t?.entries[t.index] || {};
  const label = page.title || page.url || 'Tab';
  return label.length > max ? label.slice(0, max - 1) + '…' : label;
}

// The saved tab's site icon at menu size, or none yet.
// Menus only take PNG/JPEG, but most site icons are .ico (or SVG): a window's UI redraws them as PNG once, then the menu is rebuilt.
const menuIcons = new Map(); // host -> NativeImage, or null while converting / if it can't be drawn
const menuIcon = (t) => urlIcon(t?.entries[t.index]?.url || '');
function urlIcon(url) {
  const host = Guard.hostOf(url);
  const data = S.favicons[host];
  if (!data) return undefined;
  if (menuIcons.has(host)) return menuIcons.get(host) || undefined;
  const ui = [...Win.windows].find(Win.live)?.win.webContents;
  if (!ui) return undefined; // no window yet: tried again on the next rebuild
  menuIcons.set(host, null);
  ui.executeJavaScript(`new Promise((done) => {
    const img = new Image();
    img.onload = () => { const c = document.createElement('canvas'); c.width = c.height = 32; c.getContext('2d').drawImage(img, 0, 0, 32, 32); done(c.toDataURL('image/png')); };
    img.onerror = () => done('');
    img.src = ${JSON.stringify(data)};
  })`).then((png) => {
    const img = png ? nativeImage.createFromDataURL(png) : null;
    if (!img || img.isEmpty()) return;
    menuIcons.set(host, img.resize({ width: 16, height: 16 }));
    buildMenu();
  }).catch(() => {});
  return undefined;
}

// Recently closed tabs and windows, newest first; getW gives the window a tab reopens in.
// Rebuilt whenever closedTabs / closedWindows change.
function recentlyClosed(getW) {
  return [
    { type: 'separator' },
    ...(S.closedTabs.length ? [{ label: 'Recently Closed Tabs', enabled: false }] : []),
    ...S.closedTabs.map((t, i) => [t, i]).reverse().slice(0, 15).map(([t, i]) => ({
      label: pageLabel(t), icon: menuIcon(t), click: () => { const w = getW(); if (w) Commands.commands.reopenTab(i, w); },
    })),
    ...(S.closedWindows.length ? [...(S.closedTabs.length ? [{ type: 'separator' }] : []), { label: 'Recently Closed Windows', enabled: false }] : []),
    ...S.closedWindows.map((s, i) => [s, i]).reverse().map(([s, i]) => {
      const tabs = s.tabs.filter(Boolean);
      const first = tabs[Math.max(0, s.tabs.slice(0, s.active).filter(Boolean).length)] || tabs[0]; // its active tab, else the first
      const more = tabs.length > 1 ? ` and ${tabs.length - 1} more tab${tabs.length > 2 ? 's' : ''}` : '';
      return { label: pageLabel(first, 40) + more, icon: menuIcon(first), click: () => Commands.commands.reopenWindow(i) };
    }),
  ];
}

// Bookmarks as menu items, folders as submenus, in bar order; getW gives the window a bookmark opens in.
function bookmarkItems(getW) {
  const level = (parent) => [
    ...S.folders.filter((f) => f.parent === parent).map((f) => {
      const sub = level(f.id);
      return { label: f.name, submenu: sub.length ? sub : [{ label: '(empty folder)', enabled: false }] };
    }),
    ...S.bookmarks.filter((b) => b.folder === parent).map((b) => ({
      label: pageLabel({ entries: [b], index: 0 }),
      icon: urlIcon(b.url),
      click: () => { const w = getW(); if (w) Commands.commands.open(b.url, w); },
    })),
  ];
  const items = level('');
  return items.length ? [{ type: 'separator' }, ...items] : [];
}

// ⇧⌥⌘B: the Bookmarks menu as a pop-up under the toolbar's Bookmarks button.
function showBookmarksMenu(w) {
  if (!Win.live(w)) return;
  const [width] = w.win.getContentSize();
  Menu.buildFromTemplate([
    { label: 'Bookmark This Page', accelerator: 'CmdOrCtrl+D', click: () => Commands.commands.bookmarkPage(null, w) },
    { label: 'Show Bookmarks', accelerator: 'CmdOrCtrl+Alt+B', click: () => Commands.commands.togglePanel('bookmarks', w) },
    { label: 'Toggle Bookmarks Bar', accelerator: 'CmdOrCtrl+Shift+B', click: () => Commands.commands.toggleBar() },
    ...bookmarkItems(() => (Win.live(w) ? w : Win.focusedW())),
  ]).popup({ window: w.win, x: width - 70, y: Win.uiTop() - 4 });
}

// The File menu's commands, acting on the window getW gives.
function fileItems(getW) {
  const run = (name, arg) => () => { const w = getW(); if (w) Commands.commands[name](arg, w); };
  return [
    { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: run('newTab') },
    { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => Win.createWindow(Tabs.besides(getW())) },
    { label: 'New Private Window', accelerator: 'Shift+CmdOrCtrl+N', click: () => Win.createWindow(Tabs.besides(getW()), false, 'private') },
    { label: 'New Private Window with Tor', accelerator: 'Alt+Shift+CmdOrCtrl+N', click: () => Private.openTorWindow(getW()) },
    { label: 'New Tor Identity', accelerator: 'Shift+CmdOrCtrl+U', click: () => Private.newTorIdentity(getW()) }, // does nothing without Tor windows
    { label: 'Close All Private Windows', accelerator: 'Alt+Shift+CmdOrCtrl+W', click: () => Private.closeWindowsOf('private') }, // Tor windows stay open
    { label: 'Close All Tor Windows', accelerator: 'Ctrl+Shift+CmdOrCtrl+W', click: () => Private.closeWindowsOf('tor') },
    { label: 'Close All Private and Tor Windows', accelerator: 'Ctrl+Alt+Shift+CmdOrCtrl+W', click: () => Private.closeWindowsOf('private', 'tor') },
    { label: 'Close All Normal Windows', accelerator: 'Ctrl+Alt+CmdOrCtrl+W', click: Private.closeNormalWindows }, // Reopen Closed Window brings them back
    { label: 'Close All Windows', accelerator: 'Ctrl+CmdOrCtrl+W', click: Private.closeAllWindows }, // then Bastion quits
    { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: () => closeFront(run('closeTab')) },
    { label: 'Reopen Closed Tab', accelerator: 'Shift+CmdOrCtrl+T', click: run('reopenTab') },
    { label: 'Reopen All Closed Tabs', accelerator: 'Alt+Shift+CmdOrCtrl+T', click: run('reopenAllTabs') },
    { label: 'Clear Closed Tabs…', accelerator: 'Ctrl+Alt+Shift+CmdOrCtrl+T', click: run('clearClosedTabs') },
    { label: 'Downloads', accelerator: 'Alt+CmdOrCtrl+L', click: () => Downloads.showActiveDownloadsMenu(getW()) },
    { label: 'Download Addresses…', accelerator: 'Shift+CmdOrCtrl+L', click: () => Downloads.showDownloadPanel(getW()) },
    { label: 'Passwords & Autofill', accelerator: 'Alt+CmdOrCtrl+P', click: () => { const w = getW(); if (w && w.panel !== 'passwords') Commands.commands.togglePanel('passwords', w); } },
    { label: 'Open Location', accelerator: 'CmdOrCtrl+L', click: () => { const w = getW(); if (!w) return; w.win.webContents.focus(); w.win.webContents.send('focus-url'); } },
    { label: 'Import Bookmarks and History…', click: () => Import.importBrowserData(getW()) },
    { label: 'Import Passwords…', click: () => Import.importPasswords(getW()) },
    { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => frontPage(getW)?.print({}, () => {}) }, // the macOS dialog's PDF menu saves as PDF
  ];
}

// ⌥⌘F: the File menu as a pop-up at the left of the toolbar.
function showFileMenu(w) {
  if (!Win.live(w)) return;
  Menu.buildFromTemplate(fileItems(() => (Win.live(w) ? w : Win.focusedW()))).popup({ window: w.win, x: 8, y: Win.uiTop() - 4 });
}

// The Edit menu's commands; they act on whatever page or field has focus.
function editItems() {
  return [
    // ⌘Z / ⇧⌘Z act on the Undo / Redo bar while it shows; otherwise they undo / redo typing as usual.
    { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => Toast.runPending('undo') || webContents.getFocusedWebContents()?.undo() },
    { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', click: () => Toast.runPending('redo') || webContents.getFocusedWebContents()?.redo() },
    { type: 'separator' },
    { role: 'cut' },
    { role: 'copy' },
    { role: 'paste' },
    { role: 'pasteAndMatchStyle' },
    { role: 'delete' },
    { role: 'selectAll' },
    { type: 'separator' },
    { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: () => Tabs.showFind(Win.focusedW()) },
    { label: 'Find Next', accelerator: 'CmdOrCtrl+G', click: () => Tabs.showFind(Win.focusedW(), 1) },
    { label: 'Find Previous', accelerator: 'Shift+CmdOrCtrl+G', click: () => Tabs.showFind(Win.focusedW(), -1) },
  ];
}

// ⌥⌘E: the Edit menu as a pop-up at the left of the toolbar.
function showEditMenu(w) {
  if (!Win.live(w)) return;
  Menu.buildFromTemplate(editItems()).popup({ window: w.win, x: 8, y: Win.uiTop() - 4 });
}

// The Window menu's commands; they act on the focused window.
function windowItems() {
  return [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }];
}

// ⌥⌘W: the Window menu as a pop-up at the left of the toolbar, with every open window (named by its active tab) to switch to.
function showWindowMenu(w) {
  if (!Win.live(w)) return;
  const list = [...Win.windows].filter(Win.live).map((x) => {
    const t = x.tabs.get(x.activeId);
    const title = (t?.later ? t.later.entries[t.later.index]?.title : t?.view.webContents.getTitle()) || 'New Tab';
    const n = x.tabs.size;
    return {
      label: ({ private: 'Private: ', tor: 'Tor: ' }[x.kind] || '') + (title.length > 50 ? title.slice(0, 49) + '…' : title) + (n > 1 ? ` (${n} tabs)` : ''),
      icon: urlIcon(t?.later ? t.later.entries[t.later.index]?.url || '' : t?.view.webContents.getURL() || ''),
      type: 'checkbox',
      checked: x === w,
      click: () => { if (!Win.live(x)) return; if (x.win.isMinimized()) x.win.restore(); x.win.focus(); },
    };
  });
  Menu.buildFromTemplate([...windowItems(), { type: 'separator' }, ...list]).popup({ window: w.win, x: 8, y: Win.uiTop() - 4 });
}

// The app menu's commands (macOS). Services only works in the menu bar, so the pop-up leaves it out.
function appItems(withServices) {
  return [
    { role: 'about' },
    { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => Settings.showSettings() },
    // macOS asks the user to confirm; the menu is rebuilt when the app becomes active again.
    app.isDefaultProtocolClient('https')
      ? { label: 'Bastion Is Your Default Browser', enabled: false }
      : { label: 'Make Bastion Your Default Browser…', click: () => { app.setAsDefaultProtocolClient('http'); app.setAsDefaultProtocolClient('https'); } },
    ...(Updater.UPDATE_REPO ? [
      { label: 'Check for Updates…', click: () => Updater.checkForUpdates(true) },
      { label: 'Check for Updates Automatically', type: 'checkbox', checked: S.store.updateChecks, click: (item) => { S.store.updateChecks = item.checked; Files.saveStore(); buildMenu(); } },
    ] : []),
    { type: 'separator' },
    ...(withServices ? [{ role: 'services' }, { type: 'separator' }] : []),
    { role: 'hide' },
    { role: 'hideOthers' },
    { role: 'unhide' },
    { type: 'separator' },
    { role: 'quit' },
  ];
}

// ⌥⌘A: the app menu as a pop-up at the left of the toolbar.
function showAppMenu(w) {
  if (!Win.live(w)) return;
  Menu.buildFromTemplate(appItems(false)).popup({ window: w.win, x: 8, y: Win.uiTop() - 4 });
}

// 'Alt+Shift+CmdOrCtrl+B' -> '⌥⇧⌘B' (macOS modifier order ⌃⌥⇧⌘).
function keyLabel(acc) {
  const parts = acc.split('+');
  const key = parts.pop();
  // Built-in role items spell modifiers 'Command', 'Option', etc.
  const mods = [['⌃', 'Ctrl', 'Control'], ['⌥', 'Alt', 'Option'], ['⇧', 'Shift'], ['⌘', 'CmdOrCtrl', 'CommandOrControl', 'Cmd', 'Command']];
  return mods.filter(([, ...names]) => names.some((n) => parts.includes(n))).map(([sym]) => sym).join('') + ({ Tab: '⇥' }[key] || key.toUpperCase());
}

// Every shortcut in the app menu, one paragraph per menu. Built from the menu itself so it never goes stale.
function shortcutList() {
  const walk = (items) => items.flatMap((i) => [...(i.accelerator ? [`${keyLabel(i.accelerator)}  ${i.label}`] : []), ...(i.submenu ? walk(i.submenu.items) : [])]);
  return (Menu.getApplicationMenu()?.items || [])
    .map((top) => ({ name: top.label, keys: top.submenu ? walk(top.submenu.items) : [] }))
    .filter((m) => m.keys.length)
    .map((m) => `${m.name}:  ${m.keys.join('   ·   ')}`)
    .join('\n\n');
}

// The Help menu's commands, acting on the window getW gives.
function helpItems(getW) {
  return [{
    label: 'Keyboard Shortcuts',
    click: () => {
      const w = getW();
      const opts = { type: 'info', message: 'Bastion keyboard shortcuts', detail: shortcutList(), buttons: ['OK'] };
      if (Win.live(w)) dialog.showMessageBox(w.win, opts); else dialog.showMessageBox(opts);
    },
  },
  { label: 'Welcome to Bastion', click: () => Settings.showSettings('welcome') },
  // What changed in each version, what Bastion keeps and sends, its terms, and the licenses of the code it ships (in the app's Resources; beside main.js unpackaged).
  ...[['Release Notes', 'CHANGELOG.md', app.getAppPath()], ['Privacy Notice', 'PRIVACY.md', app.getAppPath()], ['Terms of Use', 'TERMS.md', app.getAppPath()], ['Licenses', 'LICENSES.chromium.html', path.join(app.getAppPath(), 'node_modules/electron/dist')]]
    .map(([label, name, dev]) => ({ label, click: () => { const w = Win.live(getW()) ? getW() : Win.frontWindow(); if (w) Tabs.createTab(w, pathToFileURL(path.join(app.isPackaged ? process.resourcesPath : dev, name)).href); } })),
  ];
}

// ⇧⌥⌘H (⌥⌘H is macOS's Hide Others): the Help menu as a pop-up at the left of the toolbar.
function showHelpMenu(w) {
  if (!Win.live(w)) return;
  Menu.buildFromTemplate(helpItems(() => (Win.live(w) ? w : Win.focusedW()))).popup({ window: w.win, x: 8, y: Win.uiTop() - 4 });
}

// The View menu's commands, acting on the window getW gives.
function viewItems(getW) {
  const run = (name, arg) => () => { const w = getW(); if (w) Commands.commands[name](arg, w); };
  const zoom = (by) => () => { const wc = frontPage(getW); if (wc) wc.setZoomLevel(by ? wc.getZoomLevel() + by : 0); };
  return [
    { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => frontPage(getW)?.reload() },
    { label: 'Back', accelerator: 'CmdOrCtrl+[', click: () => frontPage(getW)?.navigationHistory.goBack() },
    { label: 'Forward', accelerator: 'CmdOrCtrl+]', click: () => frontPage(getW)?.navigationHistory.goForward() },
    { label: 'Next Tab', accelerator: 'Ctrl+Tab', click: run('cycle', 1) },
    { label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: run('cycle', -1) },
    { label: 'Search Tabs…', accelerator: 'Shift+CmdOrCtrl+A', click: run('tabSearch') },
    { label: 'Guard Panel', accelerator: 'CmdOrCtrl+Shift+S', click: run('togglePanel', 'shields') },
    { label: 'Reading Mode', accelerator: 'CmdOrCtrl+Shift+R', click: run('reader') },
    { label: 'YouTube Videos', submenu: [ // store.ytPlayer: true = Bastion Player, 'ask' = ask each time, false = YouTube
      ...[['Open in Bastion Player', true], ['Ask Each Time', 'ask'], ['Open on YouTube', false]].map(([label, v]) => (
        { label, type: 'radio', checked: S.store.ytPlayer === v, click: () => { S.store.ytPlayer = v; Files.saveStore(); buildMenu(); } })),
    ] },
    { label: 'Vertical Tabs', type: 'checkbox', checked: S.store.verticalTabs, click: () => Commands.commands.toggleVerticalTabs() },
    { type: 'separator' },
    { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: zoom(0.5) },
    { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: zoom(-0.5) },
    { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: zoom(0) },
    { label: 'New Tab Wallpaper', submenu: Wallpaper.wallpaperItems(getW) },
    { label: 'Developer Tools', accelerator: 'Alt+CmdOrCtrl+I', click: () => frontPage(getW)?.openDevTools({ mode: 'detach' }) },
  ];
}

// ⌥⌘V: the View menu as a pop-up at the left of the toolbar (there's no View button to put it under).
function showViewMenu(w) {
  if (!Win.live(w)) return;
  Menu.buildFromTemplate(viewItems(() => (Win.live(w) ? w : Win.focusedW()))).popup({ window: w.win, x: 8, y: Win.uiTop() - 4 });
}

// ⌥⌘Y: the History menu as a pop-up under the toolbar's History button (the menu bar's own menus can't be opened from code).
function showHistoryMenu(w) {
  if (!Win.live(w)) return;
  const [width] = w.win.getContentSize();
  Menu.buildFromTemplate([
    { label: 'Show History', accelerator: 'CmdOrCtrl+Y', click: () => Commands.commands.togglePanel('history', w) },
    { label: 'Reopen Closed Window', accelerator: 'Ctrl+Shift+CmdOrCtrl+N', click: () => Commands.commands.reopenWindow() },
    { label: 'Reopen All Closed Windows', accelerator: 'Ctrl+Alt+Shift+CmdOrCtrl+N', click: () => Commands.commands.reopenAllWindows() },
    { label: 'Clear Closed Windows…', accelerator: 'Ctrl+Alt+CmdOrCtrl+N', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearClosedWindows(null, w); } },
    { label: 'Clear Closed Tabs and Windows…', accelerator: 'Ctrl+Alt+CmdOrCtrl+Backspace', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearClosedAll(null, w); } },
    { label: 'Clear Browsing History…', accelerator: 'Shift+CmdOrCtrl+Backspace', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearHistory(null, w); } },
    { label: 'Clear History and Bookmarks…', accelerator: 'Ctrl+Alt+Shift+CmdOrCtrl+Backspace', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearHistoryAndBookmarks(null, w); } },
    { label: 'Clear Site Data…', accelerator: 'Alt+CmdOrCtrl+Backspace', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearSiteData(null, w); } },
    { label: 'Clear Data for This Site…', accelerator: 'Alt+Shift+CmdOrCtrl+S', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearSiteDataHere(null, w); } },
    { label: 'Clear Cookies for This Site…', accelerator: 'Ctrl+Shift+CmdOrCtrl+S', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearCookiesHere(null, w); } },
    { label: 'Clear Cookies…', accelerator: 'Ctrl+CmdOrCtrl+Backspace', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearCookies(null, w); } },
    { label: 'Clear Cache', accelerator: 'Ctrl+Shift+CmdOrCtrl+Backspace', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearCache(null, w); } },
    ...recentlyClosed(() => (Win.live(w) ? w : Win.focusedW())),
  ]).popup({ window: w.win, x: width - 38, y: Win.uiTop() - 4 });
}

function buildMenu() {
  const cmd = (name, arg) => () => { const w = Win.focusedW(); if (w) Commands.commands[name](arg, w); };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{
      role: 'appMenu',
      submenu: [
        ...appItems(true),
        { type: 'separator' },
        { label: 'Show App Menu', accelerator: 'Alt+CmdOrCtrl+A', click: () => showAppMenu(Win.focusedW()) },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        ...fileItems(Win.focusedW),
        { type: 'separator' },
        { label: 'Show File Menu', accelerator: 'Alt+CmdOrCtrl+F', click: () => showFileMenu(Win.focusedW()) },
        { label: 'Show Tab Menu', accelerator: 'Alt+CmdOrCtrl+T', click: () => Tabs.showActiveTabMenu(Win.focusedW()) },
        { label: 'Show Private / Tor Menu', accelerator: 'Alt+Shift+CmdOrCtrl+U', click: () => Private.showActiveModeMenu(Win.focusedW()) },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        ...editItems(),
        { type: 'separator' },
        { label: 'Show Edit Menu', accelerator: 'Alt+CmdOrCtrl+E', click: () => showEditMenu(Win.focusedW()) },
      ],
    },
    {
      label: 'Bookmarks',
      submenu: [
        { label: 'Bookmark This Page', accelerator: 'CmdOrCtrl+D', click: cmd('bookmarkPage') },
        { label: 'Show Bookmarks', accelerator: 'CmdOrCtrl+Alt+B', click: cmd('togglePanel', 'bookmarks') },
        { label: 'Toggle Bookmarks Bar', accelerator: 'CmdOrCtrl+Shift+B', click: cmd('toggleBar') },
        { label: 'Open Bookmarks Bar Folder', accelerator: 'Ctrl+CmdOrCtrl+B', click: () => Overlays.cycleBarFolder(Win.focusedW()) },
        { label: 'Show Bookmarks Menu', accelerator: 'Alt+Shift+CmdOrCtrl+B', click: () => showBookmarksMenu(Win.focusedW()) },
        { label: 'Delete All Bookmarks…', accelerator: 'Alt+Shift+CmdOrCtrl+Backspace', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearBookmarks(null, w); } },
        ...bookmarkItems(Win.focusedW),
      ],
    },
    {
      label: 'History',
      submenu: [
        { label: 'Show History', accelerator: 'CmdOrCtrl+Y', click: cmd('togglePanel', 'history') },
        { label: 'Reopen Closed Window', accelerator: 'Ctrl+Shift+CmdOrCtrl+N', click: () => Commands.commands.reopenWindow() },
        { label: 'Reopen All Closed Windows', accelerator: 'Ctrl+Alt+Shift+CmdOrCtrl+N', click: () => Commands.commands.reopenAllWindows() },
        { label: 'Clear Closed Windows…', accelerator: 'Ctrl+Alt+CmdOrCtrl+N', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearClosedWindows(null, w); } },
        { label: 'Clear Closed Tabs and Windows…', accelerator: 'Ctrl+Alt+CmdOrCtrl+Backspace', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearClosedAll(null, w); } },
        { label: 'Clear Browsing History…', accelerator: 'Shift+CmdOrCtrl+Backspace', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearHistory(null, w); } },
        { label: 'Clear History and Bookmarks…', accelerator: 'Ctrl+Alt+Shift+CmdOrCtrl+Backspace', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearHistoryAndBookmarks(null, w); } },
        { label: 'Clear Site Data…', accelerator: 'Alt+CmdOrCtrl+Backspace', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearSiteData(null, w); } },
        { label: 'Clear Data for This Site…', accelerator: 'Alt+Shift+CmdOrCtrl+S', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearSiteDataHere(null, w); } },
        { label: 'Clear Cookies for This Site…', accelerator: 'Ctrl+Shift+CmdOrCtrl+S', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearCookiesHere(null, w); } },
        { label: 'Clear Cookies…', accelerator: 'Ctrl+CmdOrCtrl+Backspace', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearCookies(null, w); } },
        { label: 'Clear Cache', accelerator: 'Ctrl+Shift+CmdOrCtrl+Backspace', click: () => { const w = Win.focusedW(); if (w) Commands.commands.clearCache(null, w); } },
        { label: 'Show History Menu', accelerator: 'Alt+CmdOrCtrl+Y', click: () => showHistoryMenu(Win.focusedW()) },
        ...recentlyClosed(Win.focusedW),
      ],
    },
    {
      label: 'View',
      submenu: [
        ...viewItems(Win.focusedW),
        { type: 'separator' },
        { label: 'Show View Menu', accelerator: 'Alt+CmdOrCtrl+V', click: () => showViewMenu(Win.focusedW()) },
      ],
    },
    { label: 'Profiles', submenu: Profiles.profileItems(Win.focusedW) },
    {
      role: 'windowMenu', // macOS adds the list of open windows below these
      submenu: [
        ...windowItems(),
        { type: 'separator' },
        { label: 'Show Window Menu', accelerator: 'Alt+CmdOrCtrl+W', click: () => showWindowMenu(Win.focusedW()) },
      ],
    },
    {
      role: 'help', // macOS adds its menu search box here
      submenu: [
        ...helpItems(Win.focusedW),
        { type: 'separator' },
        { label: 'Show Help Menu', accelerator: 'Alt+Shift+CmdOrCtrl+H', click: () => showHelpMenu(Win.focusedW()) },
      ],
    },
  ]));
  // Right-click on the Dock icon, like Chrome's: open any profile or a new window without bringing Bastion forward first.
  app.dock?.setMenu(Menu.buildFromTemplate([
    { label: 'Profiles', enabled: false },
    ...Profiles.profiles().map((p) => ({ label: p.name, click: () => Profiles.openProfile(p.id, Win.focusedW()) })),
    { type: 'separator' },
    { label: 'New Window', click: () => Win.createWindow(Tabs.besides(Win.focusedW())) },
    { label: 'New Private Window', click: () => Win.createWindow(Tabs.besides(Win.focusedW()), false, 'private') },
  ]));
}

Object.assign(module.exports, { buildMenu });
