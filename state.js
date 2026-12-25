// Shared state: values several modules read and replace, kept as properties of one object (S.store, S.history, …).

module.exports = {
  lastClosed: null, // the last normal window's snapshot, if it closed and none opened since (windows.js)
  lastW: null, // most recently focused window: menu commands and ⇧⌘T act on it
  quitting: false,
  quitAgreed: false, // you were asked about unsaved changes, so the quit that follows doesn't ask again
  ses: undefined, // the normal windows' session, persist:browsing
  shields: null, // the adblock engine, once loaded
  toastOffer: null, // { kind: 'undo' | 'redo', run, w } for the toast's button and ⌘Z / ⇧⌘Z, while it shows
  toastTimer: undefined,
  closedTabs: [], // { entries, index, pos } for ⇧⌘T, newest last; kept in closed-tabs.json across restarts
  closedWindows: [], // window snapshots (see snapshot) for History > Reopen Closed Window, newest last; kept in closed-windows.json
  // shields.json: Guard settings and the other app settings
  store: { ytPlayer: true, ytRate: 1, updateChecks: true, totalBlocked: 0, allowlist: [], showBar: true, verticalTabs: false, tabsCollapsed: false, wallpaper: 'scene:rampart', shieldDefaults: {}, sites: {} },
  bookmarks: [], // [{ url, title, added, folder }], folder '' = top level; array order = display order
  folders: [], // [{ id, name, parent }], parent '' = top level (see bookmarks.js)
  history: [], // newest first: [{ url, title, time }]
  favicons: {},
  passwords: [], // { id, origin, username, enc (base64), created, used }
  addresses: [], // { id, data: { name, organization, street, city, state, zip, country, phone, email }, created, used }
  cards: [], // { id, data: { name, number, exp ('MM/YY' or '') }, created, used }; data is decrypted in memory only
  downloads: [], // { id, ses, name, path, received, total, state: 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted', item (while running), dl (always) }
  pendingOpens: [], // links and files from other apps that came before the first window; null once windows are open
  settingsWin: null, // the Settings window (⌘,), while open
};
