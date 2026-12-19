const { app, BrowserWindow, WebContentsView, ipcMain, session, screen, Menu, dialog, webContents, clipboard, nativeImage, shell, powerSaveBlocker, powerMonitor, safeStorage, systemPreferences, nativeTheme, net: electronNet, protocol } = require('electron');
// bastion://player/<id>: the YouTube player page (see "YouTube player"). Standard and secure, so it can embed YouTube.
protocol.registerSchemesAsPrivileged([{ scheme: 'bastion', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');
const fs = require('fs');
const net = require('net');
const { spawn, execFileSync } = require('child_process');
const { ElectronBlocker, Request, adsAndTrackingLists } = require('@ghostery/adblocker-electron');
const { getDomain } = require('tldts-experimental');
const { rankSuggestions } = require('./suggest');
const B = require('./bookmarks');
const { related } = require('./logins');
const U = require('./update');
const I = require('./importers');
// Saved data: written whole to a .tmp file, then renamed over the old one, so a crash or full disk mid-write never
// leaves half a file. A file that's there but can't be read is set aside as .bad-<time>, so saving the empty fallback
// afterwards never overwrites what's left of it.
const writeJson = (file, data) => { fs.writeFileSync(`${file}.tmp`, JSON.stringify(data)); fs.renameSync(`${file}.tmp`, file); };
function loadJson(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return fallback; } // not there yet
  try { return JSON.parse(text); } catch { try { fs.renameSync(file, `${file}.bad-${Date.now()}`); } catch {} return fallback; }
}

// ---------- profiles ----------
// Each profile runs as its own Bastion process with its own data folder, so history, bookmarks, cookies, passwords and settings never mix.
// The first profile keeps the original folder; the others live in Profiles/<id> inside it, and profiles.json there lists them all.
const BASE_DATA = app.getPath('userData');
// Menus say "Bastion" (About, Hide, Quit), not the package name; the data folder stays the one named after the package.
app.setPath('userData', BASE_DATA);
app.setName('Bastion');
if (process.env.BASTION_DOWNLOAD_DIR) app.setPath('downloads', process.env.BASTION_DOWNLOAD_DIR); // env var only for tests (test/smoke.mjs)
const PROFILE_ID = /^[a-z0-9]{1,20}$/;
const PROFILE = (process.argv.find((a) => a.startsWith('--profile=')) || '').slice(10).match(PROFILE_ID)?.[0] || 'default';
if (PROFILE !== 'default') app.setPath('userData', path.join(BASE_DATA, 'Profiles', PROFILE));
if (!app.requestSingleInstanceLock()) process.exit(0); // this profile is already open: its process opens a window instead (second-instance)
const PROFILE_COLORS = { Orange: '#e0561a', Blue: '#3b7ddd', Green: '#2e9e6a', Purple: '#8a5cd8', Pink: '#d64f8c', Teal: '#1f9aa5', Yellow: '#b8900f', Grey: '#6f7179' };
const profilesFile = path.join(BASE_DATA, 'profiles.json');
const profileDir = (id) => (id === 'default' ? BASE_DATA : path.join(BASE_DATA, 'Profiles', id));
function profiles() { // read fresh each time: other profiles' processes add and delete too
  let list = [];
  const saved = loadJson(profilesFile, []);
  if (Array.isArray(saved)) list = saved.filter((p) => PROFILE_ID.test(p?.id) && p.name);
  if (!list.some((p) => p.id === 'default')) list.unshift({ id: 'default', name: 'Person 1', color: PROFILE_COLORS.Orange });
  return list;
}
let myProfile = null; // this process's own entry, cached: the toolbar asks on every state update
const thisProfile = () => (myProfile ||= profiles().find((p) => p.id === PROFILE) || { id: PROFILE, name: 'Profile', color: PROFILE_COLORS.Grey });
const saveProfiles = (list) => { writeJson(profilesFile, list); myProfile = null; };

const UI_HEIGHT = 84; // tab strip + toolbar, must match ui/style.css
const TOOLBAR_HEIGHT = 44; // the toolbar alone: with vertical tabs there's no tab strip above it
const SIDE_W = 240, SIDE_W_COLLAPSED = 56; // vertical tabs sidebar, must match --side-w in ui/style.css
const uiTop = () => (store.verticalTabs ? TOOLBAR_HEIGHT : UI_HEIGHT);
const sideWidth = () => (store.verticalTabs ? (store.tabsCollapsed ? SIDE_W_COLLAPSED : SIDE_W) : 0);
// macOS window buttons sit in the tab strip, or centred in the toolbar when tabs are vertical.
const placeWindowButtons = (w) => { if (process.platform === 'darwin' && live(w)) w.win.setWindowButtonPosition(store.verticalTabs ? { x: 14, y: 16 } : { x: 14, y: 13 }); };
const BAR_HEIGHT = 32; // bookmarks bar, must match ui/style.css
const PANEL_WIDTH = 340; // shields panel, must match ui/style.css
const NEWTAB = path.join(__dirname, 'ui', 'newtab.html');
const SEARCH = 'https://duckduckgo.com/?q=';
const SUGGEST_ROW = 48; // row height + padding, must match ui/suggest.html
const SUGGEST_PAD = 12;

// Each window: { win, kind, ses, tabs, activeId, suggestView, editView, toastView, panel, suggestions, openFolder, folderRect, lastSuggest, pending, closed }.
// kind: 'normal' | 'private' | 'tor' (see "private & Tor windows"); ses: the session its tabs use; closed: private windows' own ⇧⌘T list.
// suggestView: overlay under the address bar, above the page. editView: bookmark editor popover. toastView: "Deleted … Undo" bar at the bottom.
// panel: 'shields' | 'bookmarks' | 'history' | null. tabs: webContents id -> { view, w, blocked, log, favicon, … }, w = the tab's window.
const windows = new Set();
let lastW = null; // most recently focused window: menu commands and ⇧⌘T act on it
let quitting = false;
let ses;
let shields = null; // the adblock engine, once loaded
let toastOffer = null; // { kind: 'undo' | 'redo', run, w } for the toast's button and ⌘Z / ⇧⌘Z, while it shows
let toastTimer;
const TOAST_W = 380, TOAST_H = 52, TOAST_MS = 6000;
let closedTabs = []; // { entries, index, pos } for ⇧⌘T, newest last; kept in closed-tabs.json across restarts
let closedWindows = []; // window snapshots (see snapshot) for History > Reopen Closed Window, newest last; kept in closed-windows.json

const live = (w) => w && !w.win.isDestroyed();
const focusedW = () => [...windows].find((w) => w.win === BrowserWindow.getFocusedWindow()) || (live(lastW) ? lastW : [...windows][0]);
const tabOf = (id) => { for (const w of windows) if (w.tabs.has(id)) return w.tabs.get(id); };
const allTabs = () => [...windows].flatMap((w) => [...w.tabs]);

// ---------- persisted shields state ----------
const storePath = () => path.join(app.getPath('userData'), 'shields.json');
let store = { ytPlayer: true, ytRate: 1, updateChecks: true, totalBlocked: 0, allowlist: [], showBar: true, verticalTabs: false, tabsCollapsed: false, wallpaper: 'scene:rampart', shieldDefaults: {}, sites: {} };
const loadStore = () => { store = { ...store, ...loadJson(storePath(), {}) }; };
const saveStore = () => writeJson(storePath(), store);

// ---------- bookmarks & history ----------
const HISTORY_LIMIT = 5000;
const dataFile = (name) => path.join(app.getPath('userData'), name);
const readJson = (name) => loadJson(dataFile(name), []);
let bookmarks = []; // [{ url, title, added, folder }], folder '' = top level; array order = display order
let folders = []; // [{ id, name, parent }], parent '' = top level (see bookmarks.js)
let history = []; // newest first: [{ url, title, time }]
const saveBookmarks = () => writeJson(dataFile('bookmarks.json'), bookmarks);
const saveFolders = () => writeJson(dataFile('folders.json'), folders);
// Apply a bookmarks.js result, persist it and refresh the UI.
function applyBookmarks(next) {
  if (next.bookmarks === bookmarks && next.folders === folders) return;
  ({ bookmarks, folders } = next);
  saveBookmarks();
  saveFolders();
  sendState();
  sendLists();
  buildMenu(); // Bookmarks menu lists them
  // Update new-tab tiles in place: a reload would take focus from the address bar.
  for (const [, t] of allTabs()) if (isNewTab(t.view.webContents.getURL())) t.view.webContents.executeJavaScript(`renderTiles(${newTabQuery().bm})`).catch(() => {});
}
const bmState = () => ({ bookmarks, folders });
const saveHistory = () => writeJson(dataFile('history.json'), history);
let historyTimer;
const saveClosedTabs = () => { writeJson(dataFile('closed-tabs.json'), closedTabs); buildMenu(); }; // menu lists them
const saveClosedWindows = () => { writeJson(dataFile('closed-windows.json'), closedWindows); buildMenu(); }; // menu lists them
const saveHistorySoon = () => { clearTimeout(historyTimer); historyTimer = setTimeout(saveHistory, 2000); };

function recordVisit(url, title) {
  if (!/^https?:/.test(url) || history[0]?.url === url) return;
  history.unshift({ url, title: title || url, time: Date.now() });
  history.length = Math.min(history.length, HISTORY_LIMIT);
  saveHistorySoon();
  if ([...windows].some((w) => w.panel === 'history')) sendLists();
}

// Favicons cached locally as data URLs (keyed by hostname), so lists never hit a site or a favicon service.
let favicons = {};
let faviconTimer;
const saveFaviconsSoon = () => { clearTimeout(faviconTimer); faviconTimer = setTimeout(() => writeJson(dataFile('favicons.json'), favicons), 2000); };

// shortcut: fetched once per host; a site that changes its icon keeps the old one until favicons.json is deleted.
async function cacheFavicon(pageUrl, iconUrl) {
  const host = hostOf(pageUrl);
  if (!host || !iconUrl || favicons[host]) return;
  let data = iconUrl.startsWith('data:image/') ? iconUrl : '';
  if (!data && /^https?:/.test(iconUrl)) {
    try {
      const res = await ses.fetch(iconUrl); // browsing session: same cookies/cache/blocking as the page
      const type = (res.headers.get('content-type') || '').split(';')[0];
      if (!res.ok || !type.startsWith('image/')) return;
      const buf = Buffer.from(await res.arrayBuffer());
      data = `data:${type};base64,${buf.toString('base64')}`;
    } catch { return; }
  }
  if (!data || data.length > 64e3) return; // skip huge icons
  favicons[host] = data;
  saveFaviconsSoon();
  sendLists();
  buildMenu(); // History and Bookmarks menus show icons
}

// Only the icons for entries actually shown.
function iconsFor(entries) {
  const out = {};
  for (const e of entries) { const h = hostOf(e.url); if (favicons[h]) out[h] = favicons[h]; }
  return out;
}

function sendLists() {
  const recent = history.slice(0, 1000);
  const logins = passwords.map(({ id, origin, username }) => ({ id, origin, username })); // never the passwords themselves
  // Labels only: card numbers and full addresses stay in the main process.
  const addressRows = usable(addresses).map((a) => ({ id: a.id, title: addressLabel(a), sub: [a.data.zip, a.data.country].filter(Boolean).join(' · ') || 'Address' }));
  const cardRows = usable(cards).map((c) => ({ id: c.id, title: cardLabel(c), sub: c.data.name || 'Card' }));
  const lists = { bookmarks, folders, tree: B.folderTree(folders), history: recent, passwords: logins, addresses: addressRows, cards: cardRows, favicons: iconsFor([...bookmarks, ...recent, ...logins.map((p) => ({ url: p.origin }))]) };
  for (const w of windows) if (live(w)) w.win.webContents.send('lists', lists);
}

const newTabQuery = (w) => ({
  total: String(store.totalBlocked),
  mode: w?.kind || 'normal',
  tor: w?.kind === 'tor' ? torStatus() : '',
  wp: !w || w.kind === 'normal' ? wallpaperParam() : 'none',
  bm: JSON.stringify(bookmarks.slice(0, 8).map(({ url, title }) => ({ url, title, icon: favicons[hostOf(url)] || '' }))),
});

// ---------- new tab wallpaper (drawn by ui/wallpapers.js; the ids must match it) ----------
const WALLPAPERS = {
  scene: { rampart: 'Rampart', moonrise: 'Moonrise', dusk: 'Dusk', fog: 'Fog' },
  gradient: { slate: 'Slate', ember: 'Ember', harbor: 'Harbor', moss: 'Moss' },
};
const WALLPAPER_DIR = () => path.join(app.getPath('userData'), 'wallpaper');
const IMAGE_TYPES = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'];
// What the new tab page draws: the saved choice, with the user's image as a file URL (changed when the file does).
function wallpaperParam() {
  const wp = store.wallpaper || 'scene:rampart';
  if (!wp.startsWith('image:')) return wp;
  try {
    const file = path.join(WALLPAPER_DIR(), path.basename(wp.slice(6)));
    return `image:${pathToFileURL(file).href}?v=${Math.round(fs.statSync(file).mtimeMs)}`;
  } catch { return 'scene:rampart'; } // the image is gone
}
function setWallpaper(wp) {
  store.wallpaper = wp;
  saveStore();
  buildMenu(); // the View menu's radio items
  const param = JSON.stringify(wallpaperParam());
  for (const w of windows) if (w.kind === 'normal') for (const t of w.tabs.values()) {
    if (isNewTab(t.view.webContents.getURL())) t.view.webContents.executeJavaScript(`setWallpaper(${param})`).catch(() => {});
  }
}
// Copy a picked image into the profile (so it survives the original moving), replacing the previous one.
async function chooseWallpaperImage(w) {
  const r = await dialog.showOpenDialog(live(w) ? w.win : undefined, { title: 'Choose a New Tab Wallpaper', properties: ['openFile'], filters: [{ name: 'Images', extensions: IMAGE_TYPES }] });
  const src = r.filePaths?.[0];
  if (r.canceled || !src) return;
  const ext = path.extname(src).slice(1).toLowerCase();
  if (!IMAGE_TYPES.includes(ext)) return;
  if (fs.statSync(src).size > 40 * 1024 * 1024) { if (live(w)) dialog.showMessageBox(w.win, { message: 'That image is too large', detail: 'Choose an image under 40 MB.', buttons: ['OK'] }); return; }
  const dir = WALLPAPER_DIR();
  fs.mkdirSync(dir, { recursive: true });
  const name = `custom-${Date.now()}.${ext}`;
  fs.copyFileSync(src, path.join(dir, name));
  for (const f of fs.readdirSync(dir)) if (f !== name) fs.rmSync(path.join(dir, f), { force: true });
  setWallpaper(`image:${name}`);
}
function wallpaperItems(getW) {
  const cur = store.wallpaper || 'scene:rampart';
  const pick = (kind) => Object.entries(WALLPAPERS[kind]).map(([id, label]) => ({ label, type: 'radio', checked: cur === `${kind}:${id}`, click: () => setWallpaper(`${kind}:${id}`) }));
  return [
    { label: 'Scenes', enabled: false }, ...pick('scene'),
    { type: 'separator' },
    { label: 'Gradients', enabled: false }, ...pick('gradient'),
    { type: 'separator' },
    ...(cur.startsWith('image:') ? [{ label: 'Your Image', type: 'radio', checked: true }] : []),
    { label: 'Choose Image…', click: () => chooseWallpaperImage(getW()) },
  ];
}
const showWallpaperMenu = (w) => { if (live(w)) Menu.buildFromTemplate(wallpaperItems(() => w)).popup({ window: w.win }); };

const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
const isNewTab = (u) => u.startsWith('file:') && u.includes('newtab.html');
// Guard turned off in a private or Tor window only last until those windows close (privateAllow), so they leave no trace.
const privateAllow = new Set();
const shieldsDown = (u, w) => store.allowlist.includes(hostOf(u)) || (!!w && isPrivate(w) && privateAllow.has(hostOf(u)));
// Guard's controls, per site (store.sites[host]) over defaults for all sites (store.shieldDefaults) over these.
// ads: 'aggressive' blocks every listed request, 'standard' lets the site's own (same-site) requests through, 'allow' blocks none.
// cookies: 'cross' strips cookies from and to other sites' requests in the page, 'all' strips every cookie, 'allow' none.
const SHIELD_DEFAULTS = { ads: 'aggressive', https: true, scripts: false, fp: true, cookies: 'cross', social: true, forget: false, referrer: true };
const privateSites = new Map(); // a private or Tor window's per-site changes: forgotten with those windows, like privateAllow
const siteOf = (u) => { try { const h = new URL(u).hostname; return getDomain(h) || h; } catch { return ''; } };
const shieldsFor = (u, w) => ({ ...SHIELD_DEFAULTS, ...store.shieldDefaults, ...store.sites[hostOf(u)], ...(w && isPrivate(w) ? privateSites.get(hostOf(u)) : null) });
// The page a request belongs to: the request itself for a top-level navigation, else what the tab shows.
const pageOf = (d, tab) => (d.resourceType === 'mainFrame' ? d.url : tab?.view.webContents.getURL() || '');
// Tracking parameters removed from links you open (ones used on every site).
const TRACKING_PARAMS = new Set(`__hsfp __hssc __hstc __s _bhlid _branch_match_id _branch_referrer _gl _hsenc _openstat at_recipient_id
  at_recipient_list bbeml bsft_clkid bsft_uid dclid et_rid fb_action_ids fb_comment_id fbclid gclid guce_referrer guce_referrer_sig hsCtaTracking
  irclickid mc_eid ml_subscriber ml_subscriber_hash msclkid mtm_cid oft_c oft_ck oft_d oft_id oft_ids oft_k oft_lk oft_sk oly_anon_id oly_enc_id
  pk_cid rb_clickid s_cid sc_customer sc_eh sc_uid sfmc_activityid sfmc_id sms_click sms_source sms_uph srsltid ss_email_id syclid ttclid twclid
  unicorn_click_id vero_conv vero_id vgo_ee wbraid wickedid yclid ymclid ysclid`.split(/\s+/));
// Hosts whose https failed this run: they load over http again (see did-fail-load in createTab).
const httpOnly = new Set();
const upgradable = (u) => !u.port && u.hostname.includes('.') && !/^[\d.]+$|:|\.(local|localhost|test|onion|internal|lan|home\.arpa)$/.test(u.hostname) && !httpOnly.has(u.hostname);
// A top-level navigation's new address with Guard applied (https, no tracking parameters), or null if unchanged.
function cleanNavigation(url, set, tab) {
  let u; try { u = new URL(url); } catch { return null; }
  let changed = false;
  if (set.https && u.protocol === 'http:' && upgradable(u)) { u.protocol = 'https:'; changed = true; }
  if (set.ads !== 'allow') for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAMS.has(k)) { u.searchParams.delete(k); changed = true; }
  if (changed && tab && url.startsWith('http:') && u.protocol === 'https:') tab.upgraded = { from: url, to: u.href };
  return changed ? u.href : null;
}
// Social embeds (social: true): Facebook, X and LinkedIn widgets, buttons and embedded posts in other sites.
const SOCIAL_FILTERS = ElectronBlocker.parse(`
||connect.facebook.net^$third-party,domain=~facebook.com|~facebook.net|~fb.com|~fbcdn.net|~fbsbx.com|~instagram.com|~messenger.com|~whatsapp.com
||connect.facebook.com^$third-party,domain=~facebook.com|~facebook.net|~fb.com|~fbcdn.net|~fbsbx.com|~instagram.com|~messenger.com|~whatsapp.com
||facebook.com/plugins/$third-party,domain=~facebook.com|~facebook.net|~fb.com|~fbcdn.net|~fbsbx.com|~instagram.com|~messenger.com|~whatsapp.com
||api.twitter.com^$third-party,domain=~twitter.com|~x.com|~tweetdeck.com
||platform.twitter.com^$third-party,domain=~twitter.com|~x.com|~tweetdeck.com
||api.x.com^$third-party,domain=~twitter.com|~x.com|~tweetdeck.com
||platform.x.com^$third-party,domain=~twitter.com|~x.com|~tweetdeck.com
||licdn.com^$third-party,domain=~linkedin.com|~lnkd.in
||linkedin.com^$third-party,domain=~lnkd.in
`);
const socialEmbed = (url, page) => SOCIAL_FILTERS.match(Request.fromRawDetails({ url, sourceUrl: page, type: 'script' })).match;
const isCookie = (k) => /^(set-)?cookie$/i.test(k);
// Sign in with Google buttons and prompts on other sites need Google's cookies, so they keep them.
const GOOGLE_SIGNIN = /^https:\/\/accounts\.google\.com\//;
const stripCookies = (set, url, page) => set.cookies === 'all' || (set.cookies === 'cross' && siteOf(url) !== siteOf(page) && !GOOGLE_SIGNIN.test(url));
function onBeforeSendHeaders(d, cb) {
  // Bastion Player's embedded YouTube player: YouTube refuses to play (error 153) without a web address as the referrer,
  // which a bastion:// page doesn't send. The player names Bastion's own homepage, as a site embedding it would.
  const tab = tabOf(d.webContentsId);
  if (tab?.view.webContents.getURL().startsWith('bastion://player/')) { // Bastion Player: no cookies to anyone, ever
    const headers = Object.fromEntries(Object.entries(d.requestHeaders).filter(([k]) => !isCookie(k)));
    // YouTube's players refuse to play (error 153) without a web address as referrer, which a bastion:// page doesn't send:
    // the player names Bastion's homepage, as a site embedding them would.
    if (d.resourceType === 'subFrame' && d.frame?.parent?.url.startsWith('bastion://player/')) headers.Referer = PLAYER_REFERRER;
    return cb({ requestHeaders: headers });
  }
  const page = pageOf(d, tab);
  if (!tab || shieldsDown(page, tab.w)) return cb({});
  const set = shieldsFor(page, tab.w);
  let headers = d.requestHeaders;
  if (stripCookies(set, d.url, page) && Object.keys(headers).some(isCookie)) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !isCookie(k)));
  const ref = set.referrer && trimReferrer(headers.Referer, d.url);
  if (ref) headers = { ...headers, Referer: ref };
  cb(headers === d.requestHeaders ? {} : { requestHeaders: headers });
}
// Referrer privacy (referrer: true): a request to another site gets only the origin of the page it came from
// (https://site.com/), even when that page asks to send its full address. Same-site requests keep the full referrer.
// shortcut: rewrites the Referer header only; the page's document.referrer is set by Chromium, upgrade via a preload if needed.
function trimReferrer(ref, url) {
  if (!ref || siteOf(ref) === siteOf(url)) return '';
  try { const o = `${new URL(ref).origin}/`; return o === ref ? '' : o; } catch { return ''; }
}
// "Forget me when I close this site" (forget: true): once no tab in that window's session shows the site any more,
// its cookies and storage are deleted, so it doesn't remember you next time.
async function forgetSite(tab, url, origins) {
  const w = tab.w, site = siteOf(url);
  if (!site || !live(w) || shieldsDown(url, w) || !shieldsFor(url, w).forget) return;
  const siteIn = (t) => t.site ?? (t.later ? siteOf(t.later.entries[t.later.index]?.url || '') : ''); // a restored tab not loaded yet counts
  if ([...windows].some((x) => x.ses === w.ses && [...x.tabs.values()].some((t) => t !== tab && siteIn(t) === site))) return;
  const ofSite = (d) => { d = d.replace(/^\./, ''); return d === site || d.endsWith('.' + site); };
  const cookies = (await w.ses.cookies.get({}).catch(() => [])).filter((c) => ofSite(c.domain || ''));
  await Promise.all([
    ...cookies.map((c) => w.ses.cookies.remove(`${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}${c.path || '/'}`, c.name).catch(() => {})),
    ...[...origins].map((origin) => w.ses.clearStorageData({ origin, storages: ['filesystem', 'indexdb', 'localstorage', 'shadercache', 'websql', 'serviceworkers', 'cachestorage'] }).catch(() => {})),
  ]);
}
// Web workers get no preload, so the fingerprinting protection reaches them through the tab's debugger instead: every
// worker (of the page or its frames) starts paused, gets the same protection as the page (ui/shields.js), then runs.
const PROTECT = require('./ui/shields.js').toString();
function guardWorkers(tab) {
  const wc = tab.view.webContents, dbg = wc.debugger;
  try { dbg.attach('1.3'); } catch { return; }
  const autoAttach = (sessionId) => dbg.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId).catch(() => {});
  autoAttach();
  dbg.on('message', async (_, method, params, sessionId) => {
    if (method !== 'Target.attachedToTarget') return;
    const { sessionId: sid, targetInfo: t } = params;
    if (/worker/.test(t.type)) {
      const top = wc.getURL();
      const set = /^https?:/.test(top) && !shieldsDown(top, tab.w) && shieldsFor(top, tab.w);
      if (set?.fp) await dbg.sendCommand('Runtime.evaluate', { expression: `(${PROTECT})(${JSON.stringify({ seed: noiseSeed(siteOf(top)), noCookies: false })})` }, sid).catch(() => {});
    } else await autoAttach(sid); // another site's frame: watch its workers too
    dbg.sendCommand('Runtime.runIfWaitingForDebugger', {}, sid).catch(() => {});
  });
}
// Per-launch secret: fingerprinting noise is the same for a site all session, different per site and per launch.
const NOISE_KEY = require('crypto').randomBytes(16).toString('hex');
const noiseSeed = (site) => require('crypto').createHash('sha256').update(NOISE_KEY + site).digest().readUInt32LE(0) || 1;
// From ui/shields.js, before any script runs in a frame: what to protect there.
ipcMain.on('shields-frame', (e, href) => {
  const tab = tabOf(e.sender.id);
  const top = e.senderFrame?.parent ? e.sender.getURL() : href;
  if (!shields || !tab || !/^https?:/.test(top) || shieldsDown(top, tab.w)) return (e.returnValue = null);
  const set = shieldsFor(top, tab.w);
  e.returnValue = { seed: set.fp ? noiseSeed(siteOf(top)) : 0, noCookies: /^https?:/.test(href) && stripCookies(set, href, top), scripts: set.ads === 'allow' ? [] : scriptletsFor(href),
    ytSkip: set.ads !== 'allow' && !e.senderFrame?.parent && YOUTUBE.test(hostOf(href)) };
});

// The filter lists' scriptlets for a frame (e.g. YouTube's set-constant and json-prune, which take the ads out of the
// player's data). ui/shields.js runs them before the page's own scripts: run any later and the ad has already loaded.
// On YouTube, leave out the ones that delete the ads from the player's data: videos streamed with SABR have the ads
// in the stream itself, which then waits forever for the deleted ad ("Something went wrong", stuck loading).
// ui/shields.js skips YouTube's ads in the player instead (ytSkip).
const YOUTUBE = /(^|\.)youtube\.com$/;
function scriptletsFor(href) {
  let u;
  try { u = new URL(href); } catch { return []; }
  if (!/^https?:$/.test(u.protocol)) return [];
  const { scripts } = shields.getCosmeticsFilters({ url: href, hostname: u.hostname, domain: getDomain(u.hostname) || u.hostname,
    getBaseRules: false, getInjectionRules: true, getExtendedRules: false, getRulesFromHostname: true, getRulesFromDOM: false });
  return YOUTUBE.test(u.hostname) ? scripts.filter((s) => !/adPlacements|adSlots|playerAds/.test(s)) : scripts;
}

// ---------- adblock engine ----------
// Ad, tracker and cookie-notice lists, plus AdGuard's DNS filter for ad, tracker and device-telemetry hosts.
const GHOSTERY_ASSETS = 'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/';
const FILTER_LISTS = [
  ...adsAndTrackingLists, // EasyList, EasyPrivacy, Peter Lowe's, uBlock Origin's filters, badware, privacy, unbreak
  `${GHOSTERY_ASSETS}easylist/easylist-cookie.txt`, // cookie notices
  `${GHOSTERY_ASSETS}ublock-origin/annoyances-cookies.txt`,
  'https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt',
];
async function setupShields() {
  const cache = path.join(app.getPath('userData'), 'engine-v3.bin');
  for (const old of ['engine.bin', 'engine-v2.bin']) fs.rm(path.join(app.getPath('userData'), old), { force: true }, () => {}); // built from older sets of lists
  // Refresh filter lists daily: YouTube changes its ad delivery often.
  try { if (Date.now() - fs.statSync(cache).mtimeMs > 864e5) fs.unlinkSync(cache); } catch {}
  // A list that fails to download is left out (until tomorrow's refresh) rather than leaving every site unprotected.
  const listFetch = (u, o) => (FILTER_LISTS.includes(u)
    ? fetch(u, o).then((r) => (r.ok ? r : new Response(''))).catch(() => new Response(''))
    : fetch(u, o));
  const blocker = await ElectronBlocker.fromLists(listFetch, FILTER_LISTS, {}, {
    path: cache,
    read: fs.promises.readFile,
    write: fs.promises.writeFile,
  });

  // Per-site Guard controls and blocked counters, layered over the engine's own handlers.
  const count = (tab, url) => {
    if (!tab) return;
    tab.blocked++;
    store.totalBlocked++;
    tab.log.unshift(url);
    tab.log.length = Math.min(tab.log.length, 200);
    sendState(tab.w);
  };
  const onBeforeRequest = blocker.onBeforeRequest;
  blocker.onBeforeRequest = (details, cb) => {
    const tab = tabOf(details.webContentsId);
    const page = pageOf(details, tab);
    if (tab && shieldsDown(page, tab.w)) return cb({});
    const set = shieldsFor(page, tab?.w);
    const to = details.resourceType === 'mainFrame' && cleanNavigation(details.url, set, tab);
    if (to) return cb({ redirectURL: to });
    if (tab && set.scripts && details.resourceType === 'script') { count(tab, details.url); return cb({ cancel: true }); }
    if (set.social && details.resourceType !== 'mainFrame' && socialEmbed(details.url, page)) { count(tab, details.url); return cb({ cancel: true }); }
    if (set.ads === 'allow' || (set.ads === 'standard' && details.resourceType !== 'mainFrame' && siteOf(details.url) === siteOf(page))) return cb({});
    onBeforeRequest(details, (res) => {
      if (res.cancel || res.redirectURL) count(tab, details.url);
      cb(res);
    });
  };
  // After the engine's own changes (its CSP rules): strip cookies, and forbid every script when scripts are blocked.
  const onHeadersReceived = blocker.onHeadersReceived;
  blocker.onHeadersReceived = (details, cb) => onHeadersReceived(details, (res) => {
    const tab = tabOf(details.webContentsId);
    const page = pageOf(details, tab);
    if (!tab || shieldsDown(page, tab.w)) return cb(res);
    const set = shieldsFor(page, tab.w);
    const headers = { ...(res.responseHeaders || details.responseHeaders) };
    let changed = false;
    if (stripCookies(set, details.url, page)) for (const k of Object.keys(headers)) if (isCookie(k)) { delete headers[k]; changed = true; }
    if (set.scripts && (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame')) {
      const k = Object.keys(headers).find((h) => /^content-security-policy$/i.test(h)) || 'Content-Security-Policy';
      headers[k] = [...(headers[k] || []), "script-src 'none'"]; // inline scripts and event handlers too
      changed = true;
    }
    cb(changed ? { ...res, responseHeaders: headers } : res);
  });
  const onInjectCosmetic = blocker.onInjectCosmeticFilters;
  blocker.onInjectCosmeticFilters = (event, url, msg) => {
    const wc = event.sender;
    if (shieldsDown(wc.getURL(), tabOf(wc.id)?.w) || shieldsFor(wc.getURL(), tabOf(wc.id)?.w).ads === 'allow') return;
    // Only the CSS from here: scriptlets already ran at document start in every frame (scriptletsFor, ui/shields.js).
    // This async path is too late for them, and a second copy patching the player mid-load breaks playback.
    const sender = { insertCSS: (css, opts) => wc.insertCSS(css, opts), executeJavaScript: () => {} };
    return onInjectCosmetic(Object.create(event, { sender: { value: sender } }), url, msg);
  };

  blocker.enableBlockingInSession(ses);
  shieldExtras(ses);
  shields = blocker; // private and Tor sessions turn it on when first used (sessionFor)
}

// ---------- tabs ----------
// Open windows and their tabs, saved when the app quits and reopened at launch. null = a new-tab page (comes back fresh).
// Saved on every tab change (debounced via sendState) and on quit, so a crash loses at most ~1s.
// Closing one of several windows drops it from the saved session; closing the last one keeps it.
let sessionTimer;
const saveSessionSoon = () => { clearTimeout(sessionTimer); sessionTimer = setTimeout(saveSession, 1000); };
function saveSession() {
  clearTimeout(sessionTimer);
  const open = [...windows].filter((w) => live(w) && !isPrivate(w)); // private and Tor windows are never saved
  if (!open.length) return; // after the last window closes, tabs are gone: keep what its close saved
  const saved = open.map(snapshot);
  const file = dataFile('session.json');
  writeJson(file, { windows: saved }); // never leave a half-written file if we crash mid-save
}

// A window's tabs (null = new-tab page), active tab and position, as saved in session.json and closed-windows.json.
function snapshot(w) {
  const ids = [...w.tabs.keys()];
  const tabs = [...w.tabs.values()].map((t) => {
    const s = navState(t);
    return !s.entries.length || isNewTab(s.entries[s.index]?.url || '') ? null : { ...s, pinned: !!t.pinned, group: t.group };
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
  const label = () => { if (!win.isDestroyed()) win.setTitle([hostOf(pc.getURL()) || 'Popup', pc.getTitle()].filter(Boolean).join(' — ')); };
  pc.on('page-title-updated', (e) => { e.preventDefault(); label(); });
  pc.on('did-navigate', label);
  pc.on('did-navigate-in-page', label);
  pc.setWindowOpenHandler(({ url, disposition }) => {
    if (disposition === 'new-window' && POPUP_URL.test(url)) return { action: 'allow' };
    const w = live(tab.w) ? tab.w : frontWindow();
    if (w && /^https?:/.test(url)) createTab(w, url);
    return { action: 'deny' };
  });
  pc.on('did-create-window', (child) => watchPopup(child, tab));
}
// Popups of a private or Tor session close with it, before its data is wiped.
const closePopupsOf = (s) => { for (const b of BrowserWindow.getAllWindows()) if (b.webContents.session === s && ![...windows].some((w) => w.win === b)) b.close(); };
// Error pages: what failed, in plain words, and what to try. A bad certificate has no "open anyway": Bastion never opens it.
function errorText(code, desc, url, tor) {
  const host = hostOf(url) || url;
  const say = (title, text, hint = '') => ({ title, text, hint, code: desc || `Error ${code}` });
  if (code <= -200 && code > -300) return say("This connection isn't private", `${host}'s security certificate can't be trusted, so someone could be pretending to be this site. Bastion didn't open it.`, "If your Mac's date and time are wrong, fix them and try again.");
  if (tor && (code === -130 || code === -102)) return say("Can't reach the Tor network", 'Tor may still be connecting.', 'Wait a moment, then try again.');
  if (code === -105 || code === -137) return say("Can't find this site", `Bastion couldn't find ${host}.`, 'Check the address for typos.');
  if (code === -106) return say("You're offline", "Your Mac isn't connected to the internet.", 'Check your Wi-Fi or network, then try again.');
  if (code === -20) return say('Guard blocked this page', `${host} is on one of Guard's block lists.`, 'To open it anyway, turn Guard off for this site in the Guard panel, then try again.');
  if ([-7, -21, -100, -101, -102, -109, -118, -324].includes(code)) return say(`${host} isn't answering`, 'The site may be down, or your network may be blocking it.', 'Try again in a moment.');
  return say("This page couldn't load", `Bastion couldn't open ${host}.`);
}
// Runs inside the error page (stringified), so it uses nothing from main.js.
function renderError(e) {
  const el = (tag, text, attrs = {}) => Object.assign(document.createElement(tag), { textContent: text }, attrs);
  const style = el('style', `
    :root { color-scheme: light dark; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #1a1b1e; color: #e8e8ec;
      font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
    main { max-width: 520px; padding: 32px; }
    h1 { margin: 0 0 12px; font-size: 24px; font-weight: 600; }
    p { margin: 0 0 8px; color: #b8b9c0; }
    code { display: block; margin: 16px 0 24px; color: #8a8b93; font-size: 12px; }
    button { height: 34px; padding: 0 16px; border: 0; border-radius: 8px; background: #fb6a2c; color: #1c0e06; font: inherit; font-weight: 500; }
    button:hover { filter: brightness(1.1); }
    @media (prefers-color-scheme: light) { body { background: #f7f7f8; color: #1c1d20; } p { color: #4a4b52; } code { color: #6d6e76; } button { background: #ad3f0c; color: #fff; } }`);
  const main = el('main', '');
  main.append(el('h1', e.title), el('p', e.text), ...(e.hint ? [el('p', e.hint)] : []), el('code', e.code), el('button', 'Try Again', { onclick: () => location.reload() }));
  document.head.replaceChildren(style);
  document.title = e.title; // after the head is replaced, which holds the <title>
  document.body.replaceChildren(main);
  document.querySelector('button').focus();
}
// A toast about one tab (crashed, not responding) with a button that acts on it.
function offerTab(tab, kind, text, run) {
  offer(tab.w, kind, text, run, 'Reload', 60_000);
  toastOffer.tab = tab;
}

// Find in Page (⌘F): a bar at the top right, over the page. ⌘G / ⇧⌘G or Return / Shift+Return move between matches.
const FIND_W = 360;
const FIND_H = 48; // must fit ui/find.html
function placeFind(w) {
  const [width] = w.win.getContentSize();
  w.win.contentView.addChildView(w.findView); // re-adding raises it above tab views
  w.findView.setBounds({ x: Math.max(8, width - FIND_W - 8), y: uiTop() + 6, width: FIND_W, height: FIND_H });
}
function showFind(w, step) {
  if (!live(w) || !active(w)) return;
  if (step && w.findView.getVisible() && w.lastFind) return active(w).findInPage(w.lastFind, { forward: step > 0, findNext: false });
  hideOverlays(w);
  placeFind(w);
  w.findView.webContents.send('edit', { text: w.lastFind || '' });
  w.findView.setVisible(true);
  w.findView.webContents.focus();
}
function closeFind(w) {
  if (!live(w) || !w.findView?.getVisible()) return;
  active(w)?.stopFindInPage('keepSelection');
  hideView(w, w.findView);
  active(w)?.focus();
}
function createTab(w, url, restore, lazy) {
  // nodeIntegrationInSubFrames only runs the session's preloads (autofill, cosmetic filtering) in iframes too; sandboxed, they get no Node.
  const view = new WebContentsView({ webPreferences: { session: w.ses, sandbox: true, contextIsolation: true, nodeIntegrationInSubFrames: true } });
  const wc = view.webContents;
  if (w.kind === 'tor') {
    wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); // WebRTC must not reveal the real IP
    wc.on('did-finish-load', () => { if (isNewTab(wc.getURL())) wc.executeJavaScript(`setTor(${JSON.stringify(torStatus())})`).catch(() => {}); }); // status may have changed while it loaded
  }
  const tab = { view, w, blocked: 0, log: [], favicon: '', lastActive: Date.now(), pinned: !!restore?.pinned, group: restore?.group };
  w.tabs.set(wc.id, tab);

  // Handlers use tab.w, not w: the tab can move to another window.
  wc.setWindowOpenHandler(({ url, disposition }) => {
    if (disposition === 'new-window' && POPUP_URL.test(url)) return { action: 'allow' }; // a sign-in popup: see watchPopup
    createTab(tab.w, offlineYouTube(tab, url) || url);
    return { action: 'deny' };
  });
  wc.on('did-create-window', (win) => watchPopup(win, tab));
  wc.on('found-in-page', (_, r) => { if (tab.w.activeId === wc.id) tab.w.findView.webContents.send('edit', { matches: r.matches, active: r.activeMatchOrdinal }); });
  wc.on('did-navigate', () => { tab.crashed = false; if (tab.w.activeId === wc.id) closeFind(tab.w); });
  // A crashed page: offer Reload now, or reload when its tab is next shown. (Not a tab Bastion unloaded or restarted itself.)
  wc.on('render-process-gone', (_, d) => {
    if (wc.isDestroyed() || tabOf(wc.id) !== tab || d.reason === 'clean-exit') return;
    if (tab.restarting) { tab.restarting = false; return; }
    if (tab.w.activeId !== wc.id) { tab.crashed = true; return; }
    offerTab(tab, 'crash', 'This page crashed.', () => wc.reload());
  });
  wc.on('unresponsive', () => {
    if (tab.w.activeId === wc.id) offerTab(tab, 'hung', "This page isn't responding.", () => { tab.restarting = true; wc.forcefullyCrashRenderer(); wc.reload(); });
  });
  wc.on('responsive', () => { if (toastOffer?.kind === 'hung' && toastOffer.tab === tab) { clearTimeout(toastTimer); hideView(toastOffer.w, toastOffer.w.toastView); toastOffer = null; } });
  // A page that can't load shows Chromium's empty error page; fill it in. Its address stays the one that failed, so Reload retries.
  wc.on('did-fail-load', (_, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || url === tab.fellBack || url === tab.upgraded?.to) return; // -3: stopped or replaced; the others: Guard retries over http
    wc.executeJavaScript(`(${renderError})(${JSON.stringify(errorText(code, desc, url, tab.w.kind === 'tor'))})`).catch(() => {});
  });
  wc.on('focus', () => hideOverlays(tab.w)); // clicking into the page closes overlays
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
    if (!isNewTab(wc.getURL())) return;
    if (p.linkURL) bookmarkMenu(tab.w, p.linkURL);
    else if (tab.w.kind === 'normal' && !p.isEditable) showWallpaperMenu(tab.w);
  });
  // An address Guard upgraded to https that fails to load (no https there, or a bad certificate) loads over http instead.
  wc.on('did-fail-load', (_, code, _desc, url, isMainFrame) => {
    const up = tab.upgraded;
    if (!isMainFrame || code === -3 || !up || url !== up.to) return; // -3: stopped, or replaced by another navigation
    tab.upgraded = null;
    tab.fellBack = up.to;
    httpOnly.add(hostOf(up.from));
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
    const site = /^https?:/.test(url) ? siteOf(url) : '';
    if (tab.site && tab.site !== site) forgetSite(tab, tab.siteUrl, tab.siteOrigins);
    if (tab.site !== site) tab.siteOrigins = new Set();
    tab.site = site;
    tab.siteUrl = url;
    if (site) tab.siteOrigins.add(new URL(url).origin);
  });
  wc.once('destroyed', () => { if (tab.site) forgetSite(tab, tab.siteUrl, tab.siteOrigins); });
  guardWorkers(tab);
  serveArchive(tab);
  watchPlayer(tab);
  wc.on('did-navigate-in-page', (_, url) => { if (isNewTab(url) && url.endsWith('#wallpaper') && tab.w.kind === 'normal') showWallpaperMenu(tab.w); }); // its Wallpaper button
  // Private and Tor windows leave no history and no favicon cache behind.
  wc.on('did-navigate', (_, url) => { if (tab.reading) leaveReader(tab); tab.readable = false; tab.blocked = 0; tab.log = []; tab.pdf = false; tab.frames = null; tab.cardParts = null; tab.favicon = favicons[hostOf(url)] || ''; if (!isPrivate(tab.w)) recordVisit(url, ''); sendState(tab.w); });
  // Passwords: a page leaving after a password was typed may have signed in from script (see pwLeaving).
  const wcId = wc.id;
  wc.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) pwLeaving(tab, wcId); });
  wc.once('destroyed', () => pwForget(wcId));
  wc.on('did-navigate-in-page', (_, url, isMainFrame) => { if (isMainFrame && !isPrivate(tab.w)) recordVisit(url, wc.getTitle()); });
  wc.on('page-title-updated', (_, title) => {
    if (!isPrivate(tab.w) && history[0]?.url === wc.getURL() && history[0].title !== title) { history[0].title = title; saveHistorySoon(); }
  });
  wc.on('page-favicon-updated', (_, icons) => {
    if (isPrivate(tab.w)) return privateFavicon(tab, icons[0]);
    tab.favicon = icons[0] || ''; sendState(tab.w); cacheFavicon(wc.getURL(), tab.favicon);
  });
  for (const ev of ['page-title-updated', 'did-start-loading', 'did-stop-loading', 'did-navigate-in-page']) wc.on(ev, () => sendState(tab.w));
  for (const ev of ['dom-ready', 'did-stop-loading']) wc.on(ev, () => checkReadable(tab)); // as soon as the text is in, and again once scripts filled it
  // A PDF shows in the built-in viewer; the download button then offers to save it.
  wc.on('did-finish-load', () => wc.executeJavaScript('document.contentType').then((type) => {
    if (tab.pdf !== (type === 'application/pdf')) { tab.pdf = type === 'application/pdf'; sendState(tab.w); }
  }).catch(() => {}));

  w.win.contentView.addChildView(view);
  if (lazy) {
    tab.later = restore;
    tab.favicon = favicons[hostOf(restore.entries[restore.index]?.url || '')] || '';
    view.setVisible(false);
    sendState(w);
    return wc.id;
  }
  if (restore) restoreInto(wc, restore);
  else if (url) wc.loadURL(url); else wc.loadFile(NEWTAB, { query: newTabQuery(w) });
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

// ---------- tab groups ----------
// Tabs side by side under a named, coloured label; clicking the label collapses or expands the group.
// tab.group = the group's id; w.groups: id -> { name, color, collapsed }. Saved with the window's session.
// Colours must match the [data-color] rules in ui/style.css.
const GROUP_COLORS = { grey: '#9a9ba2', blue: '#5b8def', red: '#e5534b', yellow: '#d4a72c', green: '#4fbf8a', pink: '#e06ca5', purple: '#a371f7', cyan: '#39c5cf', orange: '#fb6a2c' };
let groupSeq = 0;
const groupTabIds = (w, g) => [...w.tabs].filter(([, t]) => t.group === g).map(([id]) => id);
const groupLabel = (w, g) => w.groups.get(g)?.name || `Unnamed group (${groupTabIds(w, g).length} tab${groupTabIds(w, g).length === 1 ? '' : 's'})`;
// Put tab `id` back in the strip at `pos`.
function placeTab(w, id, t, pos) {
  const all = [...w.tabs].filter(([k]) => k !== id);
  all.splice(Math.max(0, Math.min(pos, all.length)), 0, [id, t]);
  w.tabs.clear();
  for (const [k, v] of all) w.tabs.set(k, v);
}
// Into group g (as its last tab), or out of any group (null: just after the one it was in).
function setTabGroup(id, g) {
  const t = tabOf(id);
  if (!t || t.pinned || (g && !t.w.groups.has(g))) return;
  const { w } = t, from = t.group;
  const anchor = groupTabIds(w, g || from).filter((x) => x !== id).at(-1);
  t.group = g || undefined;
  if (anchor !== undefined) placeTab(w, id, t, [...w.tabs.keys()].filter((k) => k !== id).indexOf(anchor) + 1);
  sortPinned(w);
  sendState(w);
}
function newGroup(id) {
  const t = tabOf(id);
  if (!t || t.pinned) return;
  const used = new Set([...t.w.groups.values()].map((x) => x.color));
  const g = `g${Date.now().toString(36)}${(groupSeq++).toString(36)}`;
  t.w.groups.set(g, { name: '', color: Object.keys(GROUP_COLORS).find((c) => !used.has(c)) || 'grey', collapsed: false });
  setTabGroup(id, g);
  renameGroupInline(t.w, g);
}
// The group label turns into a text field in the tab strip (ui/app.js).
const renameGroupInline = (w, g) => { if (live(w)) w.win.webContents.executeJavaScript(`editGroupName(${JSON.stringify(g)})`).catch(() => {}); };
// Collapsing the group the active tab is in moves to the nearest tab outside it (a new one if there's none).
function toggleGroup(w, g) {
  const x = w.groups.get(g);
  if (!x) return;
  x.collapsed = !x.collapsed;
  if (x.collapsed && w.tabs.get(w.activeId)?.group === g) {
    const ids = [...w.tabs.keys()], inside = groupTabIds(w, g);
    const next = ids.slice(ids.indexOf(inside.at(-1)) + 1).find((k) => !w.tabs.get(k).group || !w.groups.get(w.tabs.get(k).group).collapsed)
      ?? ids.slice(0, ids.indexOf(inside[0])).reverse().find((k) => !w.tabs.get(k).group || !w.groups.get(w.tabs.get(k).group).collapsed);
    if (next !== undefined) activate(next); else createTab(w);
  }
  sendState(w);
}
function newTabInGroup(w, g) {
  if (!w.groups.has(g)) return;
  w.groups.get(g).collapsed = false;
  const id = createTab(w);
  w.tabs.get(id).group = g;
  placeTab(w, id, w.tabs.get(id), [...w.tabs.keys()].filter((k) => k !== id).indexOf(groupTabIds(w, g).filter((k) => k !== id).at(-1)) + 1);
  sortPinned(w);
  sendState(w);
}
function ungroup(w, g) {
  for (const id of groupTabIds(w, g)) w.tabs.get(id).group = undefined;
  w.groups.delete(g);
  sendState(w);
}
function closeGroup(w, g) {
  const ids = groupTabIds(w, g);
  let keep = [...w.tabs.keys()].find((k) => !ids.includes(k));
  if (keep === undefined) { keep = createTab(w); }
  closeTabs(keep, ids);
}
// Small coloured dots for the group menus (12pt, drawn at 2x).
const swatches = new Map();
function swatch(color) {
  if (!swatches.has(color)) {
    const hex = GROUP_COLORS[color] || GROUP_COLORS.grey, n = 24, buf = Buffer.alloc(n * n * 4);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) > n / 2 - 1) continue;
      buf.set([b, g, r, 255], (y * n + x) * 4); // BGRA
    }
    swatches.set(color, nativeImage.createFromBitmap(buf, { width: n, height: n, scaleFactor: 2 }));
  }
  return swatches.get(color);
}
// Right-click a group's label.
function groupMenu(w, g, at) {
  const x = w.groups.get(g);
  if (!x || !live(w)) return;
  Menu.buildFromTemplate([
    { label: 'Rename Group…', click: () => renameGroupInline(w, g) },
    { label: 'Color', submenu: Object.keys(GROUP_COLORS).map((c) => ({ label: c[0].toUpperCase() + c.slice(1), icon: swatch(c), type: 'checkbox', checked: x.color === c, click: () => { x.color = c; sendState(w); } })) },
    { label: 'New Tab in Group', click: () => newTabInGroup(w, g) },
    { label: x.collapsed ? 'Expand Group' : 'Collapse Group', click: () => toggleGroup(w, g) },
    { type: 'separator' },
    { label: 'Ungroup', click: () => ungroup(w, g) },
    { label: 'Close Group', click: () => closeGroup(w, g) },
  ]).popup({ window: w.win, ...at });
}
// The tab menu's group items.
function tabGroupItems(t, id) {
  if (t.pinned) return [];
  const others = [...t.w.groups].filter(([g]) => g !== t.group);
  return [
    { label: 'Add Tab to New Group', click: () => newGroup(id) },
    ...(others.length ? [{ label: 'Add Tab to Group', submenu: others.map(([g, x]) => ({ label: groupLabel(t.w, g), icon: swatch(x.color), click: () => setTabGroup(id, g) })) }] : []),
    ...(t.group ? [{ label: 'Remove from Group', click: () => setTabGroup(id, null) }] : []),
  ];
}

// Pinning puts the tab at the end of the pinned group; unpinning puts it first after that group.
function togglePin(id) {
  const t = tabOf(id);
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
  sendState(t.w);
}

// Tabs not looked at for this long are unloaded to free memory, and reload when clicked (like restored tabs).
const UNLOAD_AFTER_MS = Number(process.env.BASTION_UNLOAD_MS) || 30 * 60 * 1000; // env var only to test quickly
const canUnload = (id) => { const t = tabOf(id); return !!t && !t.later && id !== t.w.activeId && !isNewTab(t.view.webContents.getURL()); };
function unloadTab(id, manual) {
  const t = tabOf(id);
  if (!canUnload(id)) return;
  const { w } = t;
  const wc = t.view.webContents;
  if (!manual && (wc.isCurrentlyAudible() || wc.isLoading())) return; // keep music/video playing
  const s = navState(t);
  if (!s.entries.length) return;
  const pos = [...w.tabs.keys()].indexOf(id);
  const title = wc.getTitle();
  w.win.contentView.removeChildView(t.view);
  wc.close(); // ends its renderer process if no other tab shares it
  w.tabs.delete(id);
  const fresh = w.tabs.get(createTab(w, null, { ...s, pinned: t.pinned, group: t.group }, true));
  fresh.favicon = t.favicon || fresh.favicon;
  fresh.view.webContents.setAudioMuted(wc.isAudioMuted()); // stays muted after it reloads
  if (title && s.entries[s.index]) s.entries[s.index].title = title; // show the latest title
  moveNewestTabTo(w, pos);
  sendState(w);
}
setInterval(() => {
  const now = Date.now();
  for (const [id, t] of allTabs()) if (id !== t.w.activeId && now - t.lastActive > UNLOAD_AFTER_MS) unloadTab(id);
}, Math.min(60 * 1000, UNLOAD_AFTER_MS));

function activate(id) {
  const t = tabOf(id);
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
  if (w.editView) hideOverlays(w);
  for (const [tid, x] of w.tabs) x.view.setVisible(tid === id);
  layout(w);
  showReader(w);
  sendState(w);
}

function closeTab(id) {
  const tab = tabOf(id);
  if (!tab) return;
  const { w } = tab;
  const ids = [...w.tabs.keys()];
  const idx = ids.indexOf(id);
  const s = navState(tab);
  if (s.entries.length && !isNewTab(s.entries[s.index]?.url || '')) {
    const list = isPrivate(w) ? w.closed : closedTabs; // a private window keeps its own, in memory only
    list.push({ ...s, pos: idx, pinned: !!tab.pinned });
    if (list.length > 25) list.shift();
    if (!isPrivate(w)) saveClosedTabs();
  }
  w.win.contentView.removeChildView(tab.view);
  tab.view.webContents.close();
  w.tabs.delete(id);
  sortPinned(w); // drops its group if it was the last tab in it
  if (!w.tabs.size) return w.win.close();
  if (id === w.activeId) activate(ids[idx + 1] ?? ids[idx - 1]);
  else sendState(w);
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
  hideOverlays(w);
  layout(w);
}
function endHtmlFull(w) {
  clearTimeout(w.htmlExit);
  w.htmlExit = null;
  w.htmlFull = null;
  w.htmlEntered = false;
  if (!live(w)) return;
  if (w.videoCover) uncoverScreen(w);
  w.win.setBackgroundColor(windowColor(w.kind));
  layout(w);
}

function layout(w) {
  const tab = w.tabs.get(w.activeId);
  if (!tab || !live(w)) return;
  const [width, h] = w.win.getContentSize();
  if (w.htmlFull === w.activeId) return tab.view.setBounds({ x: 0, y: 0, width, height: h });
  const top = uiTop() + (store.showBar ? BAR_HEIGHT : 0);
  const left = sideWidth();
  tab.view.setBounds({ x: left, y: top, width: Math.max(0, width - left - (w.panel ? PANEL_WIDTH : 0)), height: h - top });
  if (w.readerView) w.readerView.setBounds(tab.view.getBounds());
}

const active = (w) => w?.tabs.get(w.activeId)?.view.webContents;

function toUrl(input) {
  const s = input.trim();
  if (/^[a-z][\w+.-]*:\/\//i.test(s) || /^(about|data):/i.test(s)) return s;
  if (/^localhost(:\d+)?(\/|$)/.test(s)) return 'http://' + s;
  if (!/\s/.test(s) && /^[^/]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(s)) return 'https://' + s;
  return SEARCH + encodeURIComponent(s);
}

// ---------- reading mode ----------
// Mozilla Readability (as in Firefox's Reader View) reads a copy of the page, inside a function so it leaves nothing
// behind there. (Not in an isolated world: Electron holds those calls until every image has loaded.) The article then
// shows in a reader view laid over the tab (one per window, for its active tab), so the tab keeps its page, address and
// history underneath. Whatever the page puts in it is cleaned in ui/reader.js and can't run there.
const readerLib = (file) => fs.readFileSync(require.resolve(`@mozilla/readability/${file}`), 'utf8');
let READERABLE = null;
let READABILITY = null;
async function checkReadable(tab) {
  const wc = tab.view.webContents;
  const url = wc.getURL();
  let ok = false;
  if (/^https?:/.test(url) && !tab.pdf) {
    READERABLE ??= readerLib('Readability-readerable.js');
    ok = (await wc.mainFrame.executeJavaScript(`(() => { ${READERABLE}\n; return isProbablyReaderable(document); })()`).catch(() => false)) === true;
  }
  if (ok !== !!tab.readable) { tab.readable = ok; sendState(tab.w); }
}
async function toggleReader(w) {
  const tab = w?.tabs.get(w.activeId);
  if (!tab) return;
  if (tab.reading) return leaveReader(tab);
  const wc = tab.view.webContents;
  if (!/^https?:/.test(wc.getURL())) return;
  READABILITY ??= readerLib('Readability.js');
  const a = await wc.mainFrame.executeJavaScript(`(() => { ${READABILITY}
; const a = new Readability(document.cloneNode(true)).parse();
  return a && { title: String(a.title || ''), byline: String(a.byline || ''), siteName: String(a.siteName || ''), content: String(a.content || ''), length: +a.length || 0 }; })()`).catch(() => null);
  if (!a?.content || tabOf(wc.id) !== tab) return showToast(tab.w, 'No article found on this page', '');
  tab.reading = { ...a, minutes: Math.max(1, Math.round((a.length || 0) / 1300)) }; // ~5.5 characters a word, 230 words a minute
  showReader(tab.w);
  sendState(tab.w);
}
function leaveReader(tab) {
  tab.reading = null;
  if (live(tab.w)) { showReader(tab.w); sendState(tab.w); }
}
function readerView(w) {
  if (w.readerView) return w.readerView;
  const view = new WebContentsView({ webPreferences: { session: w.ses, sandbox: true, contextIsolation: true } }); // the tab's session: shields block its images too
  const wc = view.webContents;
  w.readerReady = new Promise((r) => wc.once('did-finish-load', r));
  wc.loadFile(path.join(__dirname, 'ui', 'reader.html'));
  // A link in the article opens in the tab (leaving reading mode), or in a new tab.
  wc.on('will-navigate', (e, url) => {
    e.preventDefault();
    const tab = w.tabs.get(w.activeId);
    if (tab && /^https?:/.test(url)) { leaveReader(tab); tab.view.webContents.loadURL(url); }
  });
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) createTab(w, url); return { action: 'deny' }; });
  wc.on('did-navigate-in-page', (_, url) => { if (url.endsWith('#close')) { const tab = w.tabs.get(w.activeId); if (tab?.reading) leaveReader(tab); } }); // its Close button
  view.setVisible(false);
  w.win.contentView.addChildView(view);
  return (w.readerView = view);
}
// Show the active tab's article over it, or hide the reader view.
async function showReader(w) {
  if (!live(w)) return;
  const tab = w.tabs.get(w.activeId);
  if (!tab?.reading) {
    if (w.readerView) { w.readerView.setVisible(false); w.readerFor = null; tab?.view.webContents.focus(); }
    return;
  }
  const view = readerView(w);
  w.win.contentView.removeChildView(view);
  w.win.contentView.addChildView(view); // re-adding raises it above tabs opened since
  view.setBounds(tab.view.getBounds());
  if (w.readerFor !== tab.reading) {
    w.readerFor = tab.reading;
    await w.readerReady;
    await view.webContents.executeJavaScript(`render(${JSON.stringify(tab.reading)})`).catch(() => {});
  }
  if (w.tabs.get(w.activeId) !== tab || !tab.reading) return; // switched away meanwhile
  view.setVisible(true);
  view.webContents.focus();
}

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
  w.tabSearchView = createOverlay(w, 'tabsearch.html');
  w.tabSearchView.webContents.on('blur', () => { w.tabSearchHidden = Date.now(); hideView(w, w.tabSearchView); }); // click elsewhere closes it
}

// Tab search (⇧⌘A): the open tabs of every window of this kind, then (normal windows) recently closed tabs.
const TS_W = 360, TS_H = 440; // the popup fills this, ui/tabsearch.html
function tabSearchItems(w, reset) {
  const tabs = [...windows].filter((x) => live(x) && x.kind === w.kind).flatMap((x) => [...x.tabs].map(([id, t]) => {
    const page = t.later ? t.later.entries[t.later.index] || {} : { title: t.view.webContents.getTitle(), url: t.view.webContents.getURL() };
    const url = isNewTab(page.url || '') ? '' : page.url || '';
    return { id, title: page.title || url || 'New Tab', url, icon: favicons[hostOf(url)] || '', active: x === w && id === w.activeId };
  }));
  // reopenTab(i) always picks from closedTabs, so private and Tor windows list none (⇧⌘T reopens theirs)
  const closed = isPrivate(w) ? [] : closedTabs.map((t, i) => {
    const p = t.entries[t.index] || {};
    return { i, title: p.title || p.url || 'Tab', url: p.url || '', icon: favicons[hostOf(p.url)] || '' };
  }).reverse().slice(0, 10);
  return { tabs, closed, reset };
}
async function showTabSearch(w) {
  if (!live(w)) return;
  if (w.tabSearchView.getVisible()) return hideView(w, w.tabSearchView);
  if (Date.now() - (w.tabSearchHidden || 0) < 300) return; // the button click that just closed it by blurring it
  const [left, right, bottom] = await w.win.webContents.executeJavaScript(
    "(() => { const r = document.getElementById('tabsearch').getBoundingClientRect(); return [r.left, r.right, r.bottom]; })()");
  const [width, height] = w.win.getContentSize();
  const vertical = store.verticalTabs;
  const x = Math.max(8, Math.min(vertical ? left : right - TS_W, width - TS_W - 8));
  const y = Math.max(8, Math.min(bottom + 4, height - TS_H - 8));
  w.win.contentView.addChildView(w.tabSearchView); // re-adding raises it above tab views
  w.tabSearchView.setBounds({ x: Math.round(x), y: Math.round(y), width: TS_W, height: TS_H });
  w.tabSearchView.webContents.send('tab-search', tabSearchItems(w, true));
  w.tabSearchView.setVisible(true);
  w.tabSearchView.webContents.focus();
}

// Shown without taking focus, so typing elsewhere carries on.
function showToast(w, text, action, ms = TOAST_MS) {
  if (!live(w)) return;
  if (toastOffer?.w && toastOffer.w !== w) hideView(toastOffer.w, toastOffer.w.toastView); // one toast at a time
  const [width, h] = w.win.getContentSize();
  w.win.contentView.addChildView(w.toastView);
  w.toastView.setBounds({ x: Math.round((width - TOAST_W) / 2), y: h - TOAST_H - 16, width: TOAST_W, height: TOAST_H });
  w.toastView.webContents.send('toast', { text, action });
  w.toastView.setVisible(true);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastOffer = null; hideView(w, w.toastView); }, ms);
}
function offer(w, kind, text, run, label = kind === 'undo' ? 'Undo' : 'Redo', ms) {
  showToast(w, text, label, ms);
  toastOffer = { kind, run, w };
}
// After a delete: Undo runs `restore`, then offers Redo, which runs `again` (the delete itself, re-offering Undo).
const offerUndo = (w, text, restore, again) => offer(w, 'undo', text, () => {
  restore();
  offer(live(w) ? w : focusedW(), 'redo', text.replace(/^(Deleted|Cleared)/, 'Restored').replace(/ from history$/, ' to history'), again);
});
function runPending(kind) {
  const p = toastOffer;
  if (!p || (kind && p.kind !== kind)) return false;
  clearTimeout(toastTimer);
  hideView(p.w, p.w.toastView);
  toastOffer = null;
  p.run();
  return true;
}

// Delete the history entries `drop` matches, with Undo putting them back in time order.
function deleteHistory(w, drop, text) {
  const removed = history.filter(drop);
  if (!removed.length) return;
  history = history.filter((h) => !drop(h));
  saveHistory();
  sendLists();
  offerUndo(w, text, () => {
    const have = new Set(history.map((h) => h.time));
    history = [...history, ...removed.filter((h) => !have.has(h.time))].sort((a, b) => b.time - a.time);
    saveHistory();
    sendLists();
  }, () => deleteHistory(live(w) ? w : focusedW(), drop, text));
}

// A hidden view that still holds keyboard focus swallows the next click in the window, so hand focus back to the toolbar.
function hideView(w, view) {
  if (!live(w) || !view?.getVisible()) return;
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
  if (!bookmarks.some((b) => b.url === url)) return;
  Menu.buildFromTemplate([
    { label: 'Open in New Tab', click: () => { showSuggestions(w, null); createTab(w, url); } },
    { label: 'Edit…', click: () => showEditor(w, url) },
    { type: 'separator' },
    { label: 'Delete', click: () => { showSuggestions(w, null); commands.removeBookmark(url, w); } },
  ]).popup({ window: w.win });
}

// Right-click menu for an address-bar suggestion; the list refreshes after a delete.
function suggestMenu(w, url) {
  const bm = bookmarks.some((b) => b.url === url);
  const seen = history.some((h) => h.url === url);
  if (!bm && !seen) return;
  const refresh = () => showSuggestions(w, w.lastSuggest);
  Menu.buildFromTemplate([
    { label: 'Open in New Tab', click: () => { showSuggestions(w, null); createTab(w, url); } },
    { type: 'separator' },
    ...(bm ? [{ label: 'Edit Bookmark…', click: () => showEditor(w, url) },
      { label: 'Delete Bookmark', click: () => { commands.removeBookmark(url, w); refresh(); } }] : []),
    ...(seen ? [{ label: 'Delete from History', click: () => {
      // every visit, since the suggestion stands for all of them
      deleteHistory(w, (h) => h.url === url, `Deleted ${hostOf(url) || url} from history`);
      refresh();
    } }] : []),
  ]).popup({ window: w.win });
}

// Right-click menu for one visit in the history panel.
function historyMenu(w, time) {
  const h = history.find((x) => x.time === time);
  if (!h) return;
  Menu.buildFromTemplate([
    { label: 'Open in New Tab', click: () => createTab(w, h.url) },
    { type: 'separator' },
    { label: 'Delete from History', click: () => commands.removeHistory(time, w) },
  ]).popup({ window: w.win });
}

// Copy opens right after the original with the same back/forward history.
function duplicateTab(id) {
  const t = tabOf(id);
  if (!t) return;
  const { w } = t;
  const s = navState(t);
  const fresh = !t.later && isNewTab(t.view.webContents.getURL());
  const newId = createTab(w, null, fresh || !s.entries.length ? null : { ...s, pinned: t.pinned });
  w.tabs.get(newId).group = t.group;
  moveNewestTabTo(w, [...w.tabs.keys()].indexOf(id) + 1);
  sortPinned(w);
  activate(newId);
}

// Switch to `keep` first if the active tab is going, so closing never loads unloaded tabs in between.
// Right to left, so each closed tab's saved position stays right and ⇧⌘T puts them back in order.
function closeTabs(keep, ids) {
  const t = tabOf(keep);
  if (!t) return;
  if (ids.includes(t.w.activeId)) activate(keep);
  for (const id of [...ids].reverse()) closeTab(id);
}
// Pinned tabs are left out of bulk closing.
const unpinned = (w, ids) => ids.filter((x) => !w.tabs.get(x).pinned);
const tabsRightOf = (w, id) => unpinned(w, [...w.tabs.keys()].slice([...w.tabs.keys()].indexOf(id) + 1));
const otherTabs = (w, id) => unpinned(w, [...w.tabs.keys()].filter((x) => x !== id));

function newTabRightOf(id) {
  const t = tabOf(id);
  if (!t) return;
  const { w } = t;
  w.tabs.get(createTab(w)).group = t.group; // joins the tab's group, if any
  moveNewestTabTo(w, [...w.tabs.keys()].indexOf(id) + 1);
  sortPinned(w); // right of a pinned tab means after the pinned group
  sendState(w);
}

// An unloaded tab loads its saved page in the background instead.
function reloadTab(id) {
  const t = tabOf(id);
  if (!t) return;
  if (!t.later) return t.view.webContents.reload();
  restoreInto(t.view.webContents, t.later);
  t.later = null;
  sendState(t.w);
}

function toggleMute(id) {
  const t = tabOf(id);
  if (!t) return;
  t.view.webContents.setAudioMuted(!t.view.webContents.isAudioMuted());
  sendState(t.w);
}

// A new window opens a little down and right of `w`, so it doesn't hide it exactly.
const besides = (w) => (live(w) ? { bounds: { ...w.win.getBounds(), x: w.win.getBounds().x + 30, y: w.win.getBounds().y + 30 } } : {});

// The tab keeps its page, history and state: only its view changes window.
function moveTabToNewWindow(id) {
  const t = tabOf(id);
  if (!t || t.w.tabs.size < 2) return;
  const from = t.w;
  const to = createWindow(besides(from), true, from.kind); // same kind: the page's session can't change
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
  else sendState(from);
  activate(id);
}

// at: { x, y } in the window, or omitted for the mouse position.
function tabMenu(id, at) {
  const t = tabOf(id);
  if (!t) return;
  const { w } = t;
  const s = navState(t);
  const page = s.entries[s.index] || {};
  const url = page.url || '';
  const marked = bookmarks.some((b) => b.url === url);
  Menu.buildFromTemplate([
    { label: 'New Tab to the Right', click: () => newTabRightOf(id) },
    ...tabGroupItems(t, id),
    { label: 'Reload Tab', click: () => reloadTab(id) },
    { type: 'separator' },
    { label: t.pinned ? 'Unpin Tab' : 'Pin Tab', click: () => togglePin(id) },
    { label: t.view.webContents.isAudioMuted() ? 'Unmute Tab' : 'Mute Tab', click: () => toggleMute(id) },
    { label: 'Duplicate Tab', click: () => duplicateTab(id) },
    { label: 'Move Tab to New Window', enabled: w.tabs.size > 1, click: () => moveTabToNewWindow(id) },
    { label: 'Copy Link', enabled: /^https?:/.test(url), click: () => clipboard.writeText(url) },
    marked
      ? { label: 'Remove Bookmark', click: () => commands.removeBookmark(url, w) }
      : { label: 'Bookmark Tab', enabled: /^https?:/.test(url), click: () => applyBookmarks(B.addBookmark(bmState(), url, t.later ? page.title : t.view.webContents.getTitle())) },
    { label: 'Unload Tab', enabled: canUnload(id), click: () => unloadTab(id, true) },
    { type: 'separator' },
    { label: 'Close Tab', click: () => closeTab(id) },
    { label: 'Close Other Tabs', enabled: otherTabs(w, id).length > 0, click: () => closeTabs(id, otherTabs(w, id)) },
    { label: 'Close Tabs to the Right', enabled: tabsRightOf(w, id).length > 0, click: () => closeTabs(id, tabsRightOf(w, id)) },
    { type: 'separator' },
    { label: store.verticalTabs ? 'Use Horizontal Tabs' : 'Use Vertical Tabs', click: () => commands.toggleVerticalTabs() },
  ]).popup({ window: w.win, ...at });
}

// ⌥⌘T: the active tab's right-click menu, just below that tab.
async function showActiveTabMenu(w) {
  if (!live(w) || w.activeId == null) return;
  const id = w.activeId;
  const r = await w.win.webContents.executeJavaScript("(() => { const r = document.querySelector('.tab.active')?.getBoundingClientRect(); return r && [r.left, r.bottom]; })()").catch(() => null);
  if (live(w)) tabMenu(id, r ? { x: Math.round(r[0]), y: Math.round(r[1]) } : { x: 8, y: uiTop() - 4 });
}

function showEditor(w, url) {
  const bm = bookmarks.find((b) => b.url === url);
  if (!bm || !live(w)) return;
  showSuggestions(w, null);
  const [width] = w.win.getContentSize();
  w.win.contentView.addChildView(w.editView);
  w.editView.setBounds({ x: Math.max(8, width - EDIT_W - 116), y: uiTop() - 4, width: EDIT_W, height: EDIT_H });
  w.editView.webContents.send('edit', { url: bm.url, title: bm.title, folder: bm.folder || '', tree: B.folderTree(folders) });
  w.editView.setVisible(true);
  w.editView.webContents.focus();
}

// The overlay serves both address bar suggestions and bookmark-bar folder menus.
// selected: row to highlight (-1 for none).
function showOverlay(w, items, rect, selected = -1) {
  if (!items.length) return hideView(w, w.suggestView);
  items = items.map((i) => ({ ...i, icon: favicons[hostOf(i.url)] || '' }));
  w.win.contentView.addChildView(w.suggestView); // re-adding raises it above tab views
  w.suggestView.setBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: items.length * SUGGEST_ROW + SUGGEST_PAD });
  w.suggestView.webContents.send('suggestions', { items, selected });
  w.suggestView.setVisible(true);
}

// w.lastSuggest: last address-bar query, to refresh the list after a delete
function showSuggestions(w, arg) {
  if (!live(w)) return;
  w.openFolder = null;
  if (arg?.query) w.lastSuggest = arg;
  w.suggestions = arg?.query ? rankSuggestions(arg.query, bookmarks, history) : [];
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
    ...folders.filter((f) => f.parent === id).map((f) => ({ folderId: f.id, title: f.name, url: '' })),
    ...bookmarks.filter((b) => b.folder === id).map((b) => ({ ...b, bookmarked: true })),
  ];
  if (!items.length) items.push({ title: '(empty folder)', url: '', empty: true });
  showOverlay(w, items, w.folderRect, items[0].empty ? -1 : arg.select ?? -1);
  w.suggestView.webContents.focus(); // arrow keys, Return and Esc go to the menu (suggest.js)
}

// ← in the folder menu: up to the parent folder, or at the top level the previous folder on the bar.
function folderMenuBack(w) {
  const parent = folders.find((f) => f.id === w.openFolder)?.parent;
  if (parent) showFolderMenu(w, { id: parent, keep: true, select: 0 });
  else cycleBarFolder(w, -1, true);
}

// ⌃⌘B: open the first folder on the bookmarks bar; press again for the next one, and after the last it closes.
// Only folders that are on screen count (not when the bar is hidden or the folder has overflowed to »).
// dir: 1 next, -1 previous. wrap (the menu's ← / →): go round instead of closing past the end.
async function cycleBarFolder(w, dir = 1, wrap = false) {
  if (!live(w)) return;
  const shown = await w.win.webContents.executeJavaScript(`(() => {
    const bar = document.getElementById('bar-items').getBoundingClientRect();
    return [...document.querySelectorAll('#bar-items .bar-folder')]
      .map((b) => ({ id: b.dataset.folder, r: b.getBoundingClientRect() }))
      .filter(({ r }) => r.width && r.right <= bar.right + 1)
      .map(({ id, r }) => ({ id, rect: { x: r.x, y: r.bottom + 2, width: 300 } }));
  })()`).catch(() => []);
  if (!live(w)) return;
  let top = w.openFolder; // a subfolder counts as the bar folder it is in
  for (let f; (f = folders.find((x) => x.id === top)) && f.parent;) top = f.parent;
  const i = shown.findIndex((f) => f.id === top);
  let j = i < 0 ? (dir > 0 ? 0 : shown.length - 1) : i + dir;
  if (wrap && shown.length) j = (j + shown.length) % shown.length;
  const next = shown[j];
  if (next) showFolderMenu(w, { ...next, keep: true, select: 0 });
  else showSuggestions(w, null); // past the last folder (or no folders on the bar): close
}

// ---------- UI <-> main ----------
// No window: every window (for app-wide changes like bookmarks or the bar).
function sendState(w) {
  if (!w) return windows.forEach(sendState);
  if (!quitting) saveSessionSoon();
  if (w.pending || !live(w)) return;
  w.pending = true;
  setImmediate(() => {
    w.pending = false;
    if (!live(w)) return;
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
      logins: loginsFor(url).length + relatedFor(url).length + embeddedLogins(cur).reduce((n, x) => n + x.logins.length, 0),
      signup: !!signupFrame(cur),
      reader: cur?.reading ? 'on' : cur?.readable ? 'available' : '',
      fillable: !!((addressFrames(cur).length && usable(addresses).length) || (hasCardForm(cur) && usable(cards).length) || signupFrame(cur)),
      url: isNewTab(url) ? '' : url,
      host: isNewTab(url) ? '' : hostOf(url),
      secure: url.startsWith('https:'),
      canBack: !!cur?.view.webContents.navigationHistory.canGoBack(),
      canForward: !!cur?.view.webContents.navigationHistory.canGoForward(),
      loading: !!cur?.view.webContents.isLoading(),
      shieldsUp: !shieldsDown(url, w),
      shieldSite: shieldsFor(url, w), // this site's controls, and the defaults for all sites
      shieldDefaults: { ...SHIELD_DEFAULTS, ...store.shieldDefaults },
      shieldCustom: !!(store.sites[hostOf(url)] || (isPrivate(w) && privateSites.get(hostOf(url)))),
      blocked: cur?.blocked ?? 0,
      log: w.panel === 'shields' ? cur?.log ?? [] : [],
      bookmarked: bookmarks.some((b) => b.url === url),
      totalBlocked: store.totalBlocked,
      panel: w.panel,
      showBar: store.showBar,
      vertical: store.verticalTabs,
      collapsed: store.tabsCollapsed,
      kind: w.kind,
      tor: w.kind === 'tor' ? torStatus() : '',
      profile: { name: thisProfile().name, color: thisProfile().color },
    });
  });
}

// Native yes/no prompt: window.confirm() silently returns false in the sandboxed UI.
const ask = (w, message, detail, ok) =>
  dialog.showMessageBoxSync(w.win, { type: 'warning', message, detail, buttons: [ok, 'Cancel'], defaultId: 1, cancelId: 1 }) === 0;

// Every command gets the window it came from as `w`.
const commands = {
  go: (input, w) => { hideOverlays(w); active(w)?.loadURL(toUrl(input)); },
  suggest: (arg, w) => { if (!arg && w.suggestView.webContents.isFocused()) return; showSuggestions(w, arg); },
  suggestSelect: (i, w) => w.suggestView.webContents.send('suggestions', { items: w.suggestions, selected: i }),
  back: (_, w) => active(w)?.navigationHistory.goBack(),
  forward: (_, w) => active(w)?.navigationHistory.goForward(),
  reload: (_, w) => active(w)?.reload(),
  stop: (_, w) => active(w)?.stop(),
  reader: (_, w) => toggleReader(w),
  home: (_, w) => active(w)?.loadFile(NEWTAB, { query: newTabQuery(w) }),
  newTab: (url, w) => createTab(w, url),
  newWindow: (_, w) => createWindow(besides(w)),
  // i: which closed window (index into closedWindows); default the newest.
  reopenWindow: (i) => {
    const [snap] = closedWindows.splice(Number.isInteger(i) && i >= 0 ? i : closedWindows.length - 1, 1);
    if (!snap) return;
    saveClosedWindows();
    createWindow(snap);
  },
  // ⌃⌥⇧⌘N: every closed window, oldest first so the newest ends up in front.
  reopenAllWindows: () => {
    const all = closedWindows.splice(0);
    if (!all.length) return;
    saveClosedWindows();
    for (const snap of all) createWindow(snap);
  },
  closeTab: (id, w) => closeTab(id ?? w.activeId),
  // i: which closed tab (index into closedTabs); default the newest.
  // ⇧⌘T in a private or Tor window reopens that window's own closed tabs; a pick from the History menu (i) is a normal one.
  reopenTab: (i, w) => {
    const picked = Number.isInteger(i) && i >= 0;
    const list = !picked && isPrivate(w) ? w.closed : closedTabs;
    const [t] = list.splice(picked ? i : list.length - 1, 1);
    if (!t) return;
    if (list === closedTabs) saveClosedTabs();
    const id = createTab(w, null, { entries: t.entries, index: t.index, pinned: t.pinned });
    moveNewestTabTo(w, t.pos);
    sortPinned(w);
    activate(id);
  },
  // ⌥⇧⌘T: ⇧⌘T until none are left (newest first, so each goes back where it was); a
  // private or Tor window reopens its own.
  reopenAllTabs: (_, w) => {
    const list = isPrivate(w) ? w.closed : closedTabs;
    while (list.length && live(w)) commands.reopenTab(undefined, w);
  },
  // ⌃⌥⇧⌘T: forget the closed tabs ⌥⇧⌘T would reopen (a private or Tor window: its own).
  clearClosedTabs: (_, w) => {
    const list = isPrivate(w) ? w.closed : closedTabs;
    if (!list.length || !ask(w, `Clear ${list.length} closed tab${list.length > 1 ? 's' : ''}?`, "You won't be able to reopen them.", 'Clear')) return;
    list.length = 0;
    if (!isPrivate(w)) saveClosedTabs();
  },
  // ⌃⌥⌘N: forget every closed window, after asking.
  clearClosedWindows: (_, w) => {
    const n = closedWindows.length;
    if (!n || !ask(w, `Clear ${n} closed window${n > 1 ? 's' : ''}?`, "You won't be able to reopen them.", 'Clear')) return;
    closedWindows.length = 0;
    saveClosedWindows();
  },
  // ⌃⌥⌘⌫: forget every closed tab (private and Tor windows' own too) and closed window, after asking.
  clearClosedAll: (_, w) => {
    const own = [...windows].filter(isPrivate).reduce((n, x) => n + x.closed.length, 0);
    const tabs = closedTabs.length + own, wins = closedWindows.length;
    if (!tabs && !wins) return;
    const what = [tabs && `${tabs} closed tab${tabs > 1 ? 's' : ''}`, wins && `${wins} closed window${wins > 1 ? 's' : ''}`].filter(Boolean).join(' and ');
    if (!ask(w, `Clear ${what}?`, "You won't be able to reopen them.", 'Clear')) return;
    for (const x of windows) if (isPrivate(x)) x.closed.length = 0;
    closedTabs.length = 0;
    closedWindows.length = 0;
    saveClosedTabs();
    saveClosedWindows();
  },
  activate: (id) => activate(id),
  tabSearch: (_, w) => showTabSearch(w),
  tabSearchHide: (_, w) => hideView(w, w.tabSearchView),
  // the popup only lists tabs of its own window's kind, so a private one never reaches a normal tab
  tabSearchPick: (id, w) => {
    const t = tabOf(id);
    hideView(w, w.tabSearchView);
    if (t?.w.kind !== w.kind) return;
    activate(id);
    t.w.win.focus();
  },
  tabSearchClose: (id, w) => {
    if (tabOf(id)?.w.kind === w.kind) closeTab(id);
    if (live(w)) w.tabSearchView.webContents.send('tab-search', tabSearchItems(w, false));
  },
  tabSearchReopen: (i, w) => { hideView(w, w.tabSearchView); commands.reopenTab(i, w); },
  cycle: (dir, w) => {
    const ids = [...w.tabs.keys()];
    activate(ids[(ids.indexOf(w.activeId) + dir + ids.length) % ids.length]);
  },
  toggleGroup: (g, w) => toggleGroup(w, g),
  // A tab dragged in the strip (ui/app.js): `index` is its new place among the other tabs, `group` the group it joins
  // (null: none); `detach` gives it a window of its own.
  moveTab: ({ id, index, group, detach } = {}, w) => {
    const t = w.tabs.get(id);
    if (!t || !Number.isInteger(index)) return;
    if (detach) return w.tabs.size > 1 && moveTabToNewWindow(id);
    t.group = !t.pinned && w.groups.has(group) ? group : undefined;
    placeTab(w, id, t, index);
    sortPinned(w);
    sendState(w);
  },
  groupMenu: (g, w) => groupMenu(w, g),
  renameGroup: ({ id, name } = {}, w) => { const g = w.groups.get(id); if (g) { g.name = String(name ?? '').trim().slice(0, 40); sendState(w); } },
  toggleBar: () => { store.showBar = !store.showBar; saveStore(); windows.forEach(layout); sendState(); },
  // Vertical tabs, and the sidebar collapsed to icons: for every window, remembered.
  toggleVerticalTabs: () => { store.verticalTabs = !store.verticalTabs; saveStore(); windows.forEach((w) => { placeWindowButtons(w); layout(w); hideOverlays(w); }); sendState(); buildMenu(); },
  toggleTabsCollapsed: () => { store.tabsCollapsed = !store.tabsCollapsed; saveStore(); windows.forEach(layout); sendState(); },
  togglePanel: (name = 'shields', w) => {
    w.panel = w.panel === name ? null : name;
    if (w.panel) w.win.webContents.focus(); // keys go to the panel (ui/app.js), not the page
    layout(w);
    sendState(w);
    sendLists();
  },
  open: (url, w) => { hideOverlays(w); active(w)?.loadURL(url); },
  // Star / ⌘D: bookmark the page if needed, then open the editor (name, folder, remove).
  bookmarkPage: (_, w) => {
    const wc = active(w);
    const url = wc?.getURL() || '';
    if (!/^https?:/.test(url)) return;
    if (w.editView.getVisible()) return hideView(w, w.editView);
    applyBookmarks(B.addBookmark(bmState(), url, wc.getTitle()));
    showEditor(w, url);
  },
  editBookmark: ({ url, title, folder }, w) => { hideView(w, w.editView); applyBookmarks(B.editBookmark(bmState(), url, title, folder)); },
  closeEditor: (_, w) => hideView(w, w.editView),
  downloadAddresses: (text, w) => { hideView(w, w.dlView); downloadAddresses(w, String(text || '')); },
  closeDownloadPanel: (_, w) => hideView(w, w.dlView),
  findInPage: ({ text, forward, next }, w) => {
    const wc = active(w);
    if (!wc) return;
    w.lastFind = String(text || '');
    if (!w.lastFind) { wc.stopFindInPage('clearSelection'); return; }
    wc.findInPage(w.lastFind, { forward: forward !== false, findNext: !next }); // findNext: true starts a new search
  },
  closeFind: (_, w) => closeFind(w),
  importBrowserData: (_, w) => importBrowserData(w),
  importPasswords: (_, w) => importPasswords(w),
  profileMenu: (at, w) => Menu.buildFromTemplate(profileItems(() => w)).popup({ window: w.win, x: Math.round(at?.x ?? 100), y: Math.round(at?.y ?? 80) }),
  editProfile: ({ title, folder } = {}, w) => {
    hideView(w, w.editView);
    const name = String(title || '').trim().slice(0, 40);
    if (!name) return;
    const color = Object.values(PROFILE_COLORS).includes(folder) ? folder : thisProfile().color;
    const list = profiles();
    saveProfiles(list.some((p) => p.id === PROFILE) ? list.map((p) => (p.id === PROFILE ? { ...p, name, color } : p)) : [...list, { id: PROFILE, name, color }]);
    buildMenu();
    for (const x of windows) if (live(x)) sendState(x);
  },
  addFolder: ({ name, parent }) => applyBookmarks(B.addFolder(bmState(), name, parent)),
  renameFolder: ({ id, name }) => applyBookmarks(B.renameFolder(bmState(), id, name)),
  moveFolder: ({ id, parent }) => applyBookmarks(B.moveFolder(bmState(), id, parent)),
  removeFolder: (id, w) => {
    const f = folders.find((x) => x.id === id);
    if (f && ask(w, `Delete folder "${f.name}"?`, 'Its bookmarks and subfolders are kept and moved up one level.', 'Delete')) commands.deleteFolder(id, w);
  },
  deleteFolder: (id, w) => { // no prompt: for Redo
    const f = folders.find((x) => x.id === id);
    if (!f) return;
    const index = folders.indexOf(f);
    const subIds = new Set(folders.filter((x) => x.parent === id).map((x) => x.id));
    const bmUrls = new Set(bookmarks.filter((b) => b.folder === id).map((b) => b.url));
    applyBookmarks(B.removeFolder(bmState(), id));
    offerUndo(w, `Deleted folder “${f.name}”`, () => {
      if (folders.some((x) => x.id === id)) return;
      const back = { ...f, parent: folders.some((x) => x.id === f.parent) ? f.parent : '' }; // its parent may be gone since
      // Move contents back in, unless they were moved elsewhere in the meantime.
      const sub = folders.map((x) => (subIds.has(x.id) && x.parent === f.parent ? { ...x, parent: id } : x));
      applyBookmarks({
        folders: [...sub.slice(0, index), back, ...sub.slice(index)],
        bookmarks: bookmarks.map((b) => (bmUrls.has(b.url) && b.folder === f.parent ? { ...b, folder: id } : b)),
      });
    }, () => commands.deleteFolder(id, live(w) ? w : focusedW()));
  },
  moveBookmark: ({ url, folder, before }) => applyBookmarks(B.moveBookmark(bmState(), url, folder, before)),
  folderMenu: (arg, w) => showFolderMenu(w, arg),
  modeMenu: (at, w) => showModeMenu(w, at),
  downloadsMenu: (at, w) => showDownloadsMenu(w, at),
  loginsMenu: (at, w) => showLoginsMenu(w, at),
  loginMenu: (id, w) => showLoginMenu(w, id),
  entryMenu: ({ kind, id } = {}, w) => showEntryMenu(w, kind, id),
  saveEntry: (x, w) => saveEntry(w, x),
  removeEntry: ({ kind, id } = {}, w) => {
    const list = kind === 'card' ? cards : kind === 'address' ? addresses : null;
    const index = list ? list.findIndex((e) => e.id === id) : -1;
    if (index < 0) return;
    const [old] = list.splice(index, 1);
    saveAutofill();
    sendLists();
    sendState();
    offerUndo(w, `Deleted ${kind === 'card' ? cardLabel(old) : 'address'}`, () => {
      if (list.some((e) => e.id === id)) return;
      list.splice(Math.min(index, list.length), 0, old);
      saveAutofill();
      sendLists();
      sendState();
    }, () => commands.removeEntry({ kind, id }, live(w) ? w : focusedW()));
  },
  removeLogin: (id, w) => {
    const index = passwords.findIndex((p) => p.id === id);
    if (index < 0) return;
    const old = passwords[index];
    passwords = passwords.filter((p) => p.id !== id);
    savePasswords();
    sendLists();
    sendState();
    offerUndo(w, `Deleted password for ${old.username || hostLabel(old.origin)}`, () => {
      if (passwords.some((p) => p.id === id)) return;
      passwords.splice(Math.min(index, passwords.length), 0, old);
      savePasswords();
      sendLists();
      sendState();
    }, () => commands.removeLogin(id, live(w) ? w : focusedW()));
  },
  folderMenuNext: (_, w) => cycleBarFolder(w, 1, true),
  folderMenuBack: (_, w) => folderMenuBack(w),
  closeFolderMenu: (_, w) => showSuggestions(w, null),
  bookmarkMenu: (url, w) => bookmarkMenu(w, url),
  historyMenu: (time, w) => historyMenu(w, time),
  tabMenu: (id) => tabMenu(id),
  suggestMenu: (url, w) => (w.openFolder !== null ? bookmarkMenu(w, url) : suggestMenu(w, url)), // same overlay shows folder menus
  // ⌥⇧⌘⌫: delete every bookmark and folder, after asking; Undo puts them back (alongside any added since).
  clearBookmarks: (_, w) => {
    if (!bookmarks.length && !folders.length) return;
    if (ask(w, `Delete all ${bookmarks.length} bookmark${bookmarks.length === 1 ? '' : 's'}${folders.length ? ` and ${folders.length} folder${folders.length === 1 ? '' : 's'}` : ''}?`, 'You can undo this for a few seconds.', 'Delete All')) commands.deleteAllBookmarks(null, w);
  },
  deleteAllBookmarks: (_, w) => { // no prompt: for Redo
    if (!bookmarks.length && !folders.length) return;
    hideView(w, w.editView);
    const old = { folders, bookmarks };
    applyBookmarks({ folders: [], bookmarks: [] });
    offerUndo(w, 'Deleted all bookmarks', () => {
      const ids = new Set(old.folders.map((f) => f.id));
      const urls = new Set(old.bookmarks.map((b) => b.url));
      applyBookmarks({
        folders: [...old.folders, ...folders.filter((f) => !ids.has(f.id))],
        bookmarks: [...old.bookmarks, ...bookmarks.filter((b) => !urls.has(b.url))],
      });
    }, () => commands.deleteAllBookmarks(null, live(w) ? w : focusedW()));
  },
  removeBookmark: (url, w) => {
    const index = bookmarks.findIndex((b) => b.url === url);
    if (index < 0) return;
    hideView(w, w.editView);
    const old = bookmarks[index];
    applyBookmarks({ folders, bookmarks: bookmarks.filter((b) => b.url !== url) });
    offerUndo(w, `Deleted “${old.title || hostOf(url)}”`, () => {
      if (bookmarks.some((b) => b.url === url)) return;
      const bm = { ...old, folder: folders.some((f) => f.id === old.folder) ? old.folder : '' }; // its folder may be gone since
      applyBookmarks({ folders, bookmarks: [...bookmarks.slice(0, index), bm, ...bookmarks.slice(index)] });
    }, () => commands.removeBookmark(url, live(w) ? w : focusedW()));
  },
  toastAction: () => runPending(),
  removeHistory: (time, w) => {
    const h = history.find((x) => x.time === time);
    if (h) deleteHistory(w, (x) => x.time === time, `Deleted “${h.title || hostOf(h.url)}” from history`);
  },
  clearHistory: (_, w) => {
    if (!(history.length || closedTabs.length || closedWindows.length) || !ask(w, 'Clear all browsing history?', 'You can undo this for a few seconds.', 'Clear History')) return;
    closedTabs = []; // they hold visited pages too; Undo does not bring them back
    closedWindows = [];
    saveClosedTabs();
    saveClosedWindows();
    deleteHistory(w, () => true, 'Cleared browsing history');
  },
  // ⌃⌥⇧⌘⌫: Clear Browsing History and Delete All Bookmarks in one go, with one prompt and one Undo.
  clearHistoryAndBookmarks: (_, w) => {
    if (!(history.length || closedTabs.length || closedWindows.length || bookmarks.length || folders.length)) return;
    if (!ask(w, 'Clear all browsing history and delete all bookmarks?', 'You can undo this for a few seconds (closed tabs and windows stay cleared).', 'Clear All')) return;
    commands.wipeHistoryAndBookmarks(null, w);
  },
  wipeHistoryAndBookmarks: (_, w) => { // no prompt: for Redo
    closedTabs = []; // they hold visited pages too; Undo does not bring them back
    closedWindows = [];
    saveClosedTabs();
    saveClosedWindows();
    hideView(w, w.editView);
    const old = { history, folders, bookmarks };
    history = [];
    saveHistory();
    applyBookmarks({ folders: [], bookmarks: [] });
    sendLists();
    offerUndo(w, 'Cleared history and bookmarks', () => {
      const times = new Set(old.history.map((h) => h.time));
      history = [...history.filter((h) => !times.has(h.time)), ...old.history].sort((a, b) => b.time - a.time);
      saveHistory();
      const ids = new Set(old.folders.map((f) => f.id));
      const urls = new Set(old.bookmarks.map((b) => b.url));
      applyBookmarks({
        folders: [...old.folders, ...folders.filter((f) => !ids.has(f.id))],
        bookmarks: [...old.bookmarks, ...bookmarks.filter((b) => !urls.has(b.url))],
      });
      sendLists();
    }, () => commands.wipeHistoryAndBookmarks(null, live(w) ? w : focusedW()));
  },
  // ⌥⌘⌫: cookies, site storage, cache and saved logins of every session in use (normal, and any open private
  // or Tor windows'), after asking. Can't be undone. History and bookmarks are kept.
  clearSiteData: async (_, w) => {
    if (!ask(w, 'Clear all site data?', "Cookies, site storage and cache are deleted, so you'll be signed out of sites. This can't be undone. History and bookmarks are kept.", 'Clear Site Data')) return;
    const sessions = new Set([ses, ...[...windows].map((x) => x.ses)]);
    await Promise.all([...sessions].flatMap((s) => [s.clearStorageData(), s.clearCache(), s.clearAuthCache()]).map((p) => p.catch(() => {})));
    toastOffer = null; // nothing to undo: ⌘Z must not undo an older delete instead
    showToast(live(w) ? w : focusedW(), 'Cleared site data');
  },
  // ⌃⌘⌫: cookies only, in every session in use, after asking. Can't be undone.
  clearCookies: async (_, w) => {
    if (!ask(w, 'Clear all cookies?', "You'll be signed out of sites. This can't be undone. Other site data, history and bookmarks are kept.", 'Clear Cookies')) return;
    const sessions = new Set([ses, ...[...windows].map((x) => x.ses)]);
    await Promise.all([...sessions].map((s) => s.clearStorageData({ storages: ['cookies'] }).catch(() => {})));
    toastOffer = null; // nothing to undo: ⌘Z must not undo an older delete instead
    showToast(live(w) ? w : focusedW(), 'Cleared cookies');
  },
  // ⌃⇧⌘⌫: the HTTP cache of every session in use. Harmless (pages just load fresh), so no prompt.
  clearCache: async (_, w) => {
    const sessions = new Set([ses, ...[...windows].map((x) => x.ses)]);
    await Promise.all([...sessions].map((s) => s.clearCache().catch(() => {})));
    toastOffer = null; // nothing to undo: ⌘Z must not undo an older delete instead
    showToast(live(w) ? w : focusedW(), 'Cleared cache');
  },
  // ⌥⇧⌘S: the current site's storage (local storage, IndexedDB, service workers and their caches...) and the
  // cookies it sees, in this window's session, after asking; then reload it. Can't be undone. The HTTP cache
  // can't be cleared per site (⌃⇧⌘⌫ clears it all).
  // ⌃⇧⌘S (clearCookiesHere): the same, but cookies only.
  clearSiteDataHere: async (cookiesOnly, w) => {
    cookiesOnly = cookiesOnly === true; // from the toolbar UI the argument is whatever it sent
    const wc = active(w);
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
    if (live(w) && !wc.isDestroyed()) wc.reload();
    toastOffer = null; // nothing to undo: ⌘Z must not undo an older delete instead
    showToast(live(w) ? w : focusedW(), `Cleared ${what} for ${host}`);
  },
  clearCookiesHere: (_, w) => commands.clearSiteDataHere(true, w),
  // { scope: 'site' | 'all', key, value }: one Guard control, for this site or as the default for all sites; reloads the page.
  setShield: ({ scope, key, value }, w) => {
    if (!(key in SHIELD_DEFAULTS) || typeof value !== typeof SHIELD_DEFAULTS[key]) return;
    const host = hostOf(active(w)?.getURL() || '');
    if (scope === 'all') store.shieldDefaults = { ...store.shieldDefaults, [key]: value };
    else if (!host) return;
    else {
      const sites = isPrivate(w) ? null : store.sites; // a private window's changes stay in memory
      const own = { ...(sites ? sites[host] : privateSites.get(host)), [key]: value };
      if (value === { ...SHIELD_DEFAULTS, ...store.shieldDefaults, ...(sites ? null : store.sites[host]) }[key]) delete own[key]; // same as what it falls back to: follow that
      const next = Object.keys(own).length ? own : null;
      if (sites) { if (next) sites[host] = next; else delete sites[host]; } else if (next) privateSites.set(host, next); else privateSites.delete(host);
    }
    saveStore();
    reloadKeepingPanel(w);
  },
  resetShields: (_, w) => {
    const host = hostOf(active(w)?.getURL() || '');
    if (!host) return;
    if (isPrivate(w)) privateSites.delete(host); else { delete store.sites[host]; saveStore(); }
    reloadKeepingPanel(w);
  },
  toggleShields: (_, w) => {
    const host = hostOf(active(w)?.getURL() || '');
    if (!host) return;
    if (store.allowlist.includes(host)) { store.allowlist = store.allowlist.filter((h) => h !== host); saveStore(); }
    else if (isPrivate(w)) privateAllow.has(host) ? privateAllow.delete(host) : privateAllow.add(host); // forgotten with the private windows
    else { store.allowlist = [...store.allowlist, host]; saveStore(); }
    reloadKeepingPanel(w);
  },
};
// Reload the page after a Guard change. The reload pulls focus into the page twice (when it starts, and when the new
// page commits); give it back both times so the panel's keys (ui/app.js) keep working.
function reloadKeepingPanel(w) {
  const wc = active(w);
  if (!wc) return;
  if (w.win.webContents.isFocused()) {
    const back = () => { if (live(w) && wc.isFocused()) w.win.webContents.focus(); };
    wc.once('focus', back);
    wc.once('did-navigate', () => { wc.off('focus', back); back(); }); // so a later click into the page isn't undone
  }
  wc.reload();
}
// Only a window's own UI and overlays may send commands, and they act on that window.
ipcMain.on('cmd', (e, name, arg) => {
  const w = [...windows].find((x) => live(x) && [x.win.webContents, x.suggestView?.webContents, x.editView?.webContents, x.dlView?.webContents, x.findView?.webContents, x.toastView?.webContents, x.tabSearchView?.webContents].includes(e.sender));
  if (w) commands[name]?.(arg, w);
  else if (settingsWin && !settingsWin.isDestroyed() && e.sender === settingsWin.webContents) settingsCommands[name]?.(arg); // it can only change settings
});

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
  const host = hostOf(url);
  const data = favicons[host];
  if (!data) return undefined;
  if (menuIcons.has(host)) return menuIcons.get(host) || undefined;
  const ui = [...windows].find(live)?.win.webContents;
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
    ...(closedTabs.length ? [{ label: 'Recently Closed Tabs', enabled: false }] : []),
    ...closedTabs.map((t, i) => [t, i]).reverse().slice(0, 15).map(([t, i]) => ({
      label: pageLabel(t), icon: menuIcon(t), click: () => { const w = getW(); if (w) commands.reopenTab(i, w); },
    })),
    ...(closedWindows.length ? [...(closedTabs.length ? [{ type: 'separator' }] : []), { label: 'Recently Closed Windows', enabled: false }] : []),
    ...closedWindows.map((s, i) => [s, i]).reverse().map(([s, i]) => {
      const tabs = s.tabs.filter(Boolean);
      const first = tabs[Math.max(0, s.tabs.slice(0, s.active).filter(Boolean).length)] || tabs[0]; // its active tab, else the first
      const more = tabs.length > 1 ? ` and ${tabs.length - 1} more tab${tabs.length > 2 ? 's' : ''}` : '';
      return { label: pageLabel(first, 40) + more, icon: menuIcon(first), click: () => commands.reopenWindow(i) };
    }),
  ];
}

// Bookmarks as menu items, folders as submenus, in bar order; getW gives the window a bookmark opens in.
function bookmarkItems(getW) {
  const level = (parent) => [
    ...folders.filter((f) => f.parent === parent).map((f) => {
      const sub = level(f.id);
      return { label: f.name, submenu: sub.length ? sub : [{ label: '(empty folder)', enabled: false }] };
    }),
    ...bookmarks.filter((b) => b.folder === parent).map((b) => ({
      label: pageLabel({ entries: [b], index: 0 }),
      icon: urlIcon(b.url),
      click: () => { const w = getW(); if (w) commands.open(b.url, w); },
    })),
  ];
  const items = level('');
  return items.length ? [{ type: 'separator' }, ...items] : [];
}

// ⇧⌥⌘B: the Bookmarks menu as a pop-up under the toolbar's Bookmarks button.
function showBookmarksMenu(w) {
  if (!live(w)) return;
  const [width] = w.win.getContentSize();
  Menu.buildFromTemplate([
    { label: 'Bookmark This Page', accelerator: 'CmdOrCtrl+D', click: () => commands.bookmarkPage(null, w) },
    { label: 'Show Bookmarks', accelerator: 'CmdOrCtrl+Alt+B', click: () => commands.togglePanel('bookmarks', w) },
    { label: 'Toggle Bookmarks Bar', accelerator: 'CmdOrCtrl+Shift+B', click: () => commands.toggleBar() },
    ...bookmarkItems(() => (live(w) ? w : focusedW())),
  ]).popup({ window: w.win, x: width - 70, y: uiTop() - 4 });
}

// The File menu's commands, acting on the window getW gives.
function fileItems(getW) {
  const run = (name, arg) => () => { const w = getW(); if (w) commands[name](arg, w); };
  return [
    { label: 'New Tab', accelerator: 'CmdOrCtrl+T', click: run('newTab') },
    { label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => createWindow(besides(getW())) },
    { label: 'New Private Window', accelerator: 'Shift+CmdOrCtrl+N', click: () => createWindow(besides(getW()), false, 'private') },
    { label: 'New Private Window with Tor', accelerator: 'Alt+Shift+CmdOrCtrl+N', click: () => openTorWindow(getW()) },
    { label: 'New Tor Identity', accelerator: 'Shift+CmdOrCtrl+U', click: () => newTorIdentity(getW()) }, // does nothing without Tor windows
    { label: 'Close All Private Windows', accelerator: 'Alt+Shift+CmdOrCtrl+W', click: () => closeWindowsOf('private') }, // Tor windows stay open
    { label: 'Close All Tor Windows', accelerator: 'Ctrl+Shift+CmdOrCtrl+W', click: () => closeWindowsOf('tor') },
    { label: 'Close All Private and Tor Windows', accelerator: 'Ctrl+Alt+Shift+CmdOrCtrl+W', click: () => closeWindowsOf('private', 'tor') },
    { label: 'Close All Normal Windows', accelerator: 'Ctrl+Alt+CmdOrCtrl+W', click: closeNormalWindows }, // Reopen Closed Window brings them back
    { label: 'Close All Windows', accelerator: 'Ctrl+CmdOrCtrl+W', click: closeAllWindows }, // then Bastion quits
    { label: 'Close Tab', accelerator: 'CmdOrCtrl+W', click: run('closeTab') },
    { label: 'Reopen Closed Tab', accelerator: 'Shift+CmdOrCtrl+T', click: run('reopenTab') },
    { label: 'Reopen All Closed Tabs', accelerator: 'Alt+Shift+CmdOrCtrl+T', click: run('reopenAllTabs') },
    { label: 'Clear Closed Tabs…', accelerator: 'Ctrl+Alt+Shift+CmdOrCtrl+T', click: run('clearClosedTabs') },
    { label: 'Downloads', accelerator: 'Alt+CmdOrCtrl+L', click: () => showActiveDownloadsMenu(getW()) },
    { label: 'Download Addresses…', accelerator: 'Shift+CmdOrCtrl+L', click: () => showDownloadPanel(getW()) },
    { label: 'Passwords & Autofill', accelerator: 'Alt+CmdOrCtrl+P', click: () => { const w = getW(); if (w && w.panel !== 'passwords') commands.togglePanel('passwords', w); } },
    { label: 'Open Location', accelerator: 'CmdOrCtrl+L', click: () => { const w = getW(); if (!w) return; w.win.webContents.focus(); w.win.webContents.send('focus-url'); } },
    { label: 'Import Bookmarks and History…', click: () => importBrowserData(getW()) },
    { label: 'Import Passwords…', click: () => importPasswords(getW()) },
    { label: 'Print…', accelerator: 'CmdOrCtrl+P', click: () => active(getW())?.print({}, () => {}) }, // the macOS dialog's PDF menu saves as PDF
  ];
}

// ⌥⌘F: the File menu as a pop-up at the left of the toolbar.
function showFileMenu(w) {
  if (!live(w)) return;
  Menu.buildFromTemplate(fileItems(() => (live(w) ? w : focusedW()))).popup({ window: w.win, x: 8, y: uiTop() - 4 });
}

// The Edit menu's commands; they act on whatever page or field has focus.
function editItems() {
  return [
    // ⌘Z / ⇧⌘Z act on the Undo / Redo bar while it shows; otherwise they undo / redo typing as usual.
    { label: 'Undo', accelerator: 'CmdOrCtrl+Z', click: () => runPending('undo') || webContents.getFocusedWebContents()?.undo() },
    { label: 'Redo', accelerator: 'Shift+CmdOrCtrl+Z', click: () => runPending('redo') || webContents.getFocusedWebContents()?.redo() },
    { type: 'separator' },
    { role: 'cut' },
    { role: 'copy' },
    { role: 'paste' },
    { role: 'pasteAndMatchStyle' },
    { role: 'delete' },
    { role: 'selectAll' },
    { type: 'separator' },
    { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: () => showFind(focusedW()) },
    { label: 'Find Next', accelerator: 'CmdOrCtrl+G', click: () => showFind(focusedW(), 1) },
    { label: 'Find Previous', accelerator: 'Shift+CmdOrCtrl+G', click: () => showFind(focusedW(), -1) },
  ];
}

// ⌥⌘E: the Edit menu as a pop-up at the left of the toolbar.
function showEditMenu(w) {
  if (!live(w)) return;
  Menu.buildFromTemplate(editItems()).popup({ window: w.win, x: 8, y: uiTop() - 4 });
}

// The Window menu's commands; they act on the focused window.
function windowItems() {
  return [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }];
}

// ⌥⌘W: the Window menu as a pop-up at the left of the toolbar, with every open window (named by its active tab) to switch to.
function showWindowMenu(w) {
  if (!live(w)) return;
  const list = [...windows].filter(live).map((x) => {
    const t = x.tabs.get(x.activeId);
    const title = (t?.later ? t.later.entries[t.later.index]?.title : t?.view.webContents.getTitle()) || 'New Tab';
    const n = x.tabs.size;
    return {
      label: ({ private: 'Private: ', tor: 'Tor: ' }[x.kind] || '') + (title.length > 50 ? title.slice(0, 49) + '…' : title) + (n > 1 ? ` (${n} tabs)` : ''),
      icon: urlIcon(t?.later ? t.later.entries[t.later.index]?.url || '' : t?.view.webContents.getURL() || ''),
      type: 'checkbox',
      checked: x === w,
      click: () => { if (!live(x)) return; if (x.win.isMinimized()) x.win.restore(); x.win.focus(); },
    };
  });
  Menu.buildFromTemplate([...windowItems(), { type: 'separator' }, ...list]).popup({ window: w.win, x: 8, y: uiTop() - 4 });
}

// The app menu's commands (macOS). Services only works in the menu bar, so the pop-up leaves it out.
function appItems(withServices) {
  return [
    { role: 'about' },
    { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: showSettings },
    // macOS asks the user to confirm; the menu is rebuilt when the app becomes active again.
    app.isDefaultProtocolClient('https')
      ? { label: 'Bastion Is Your Default Browser', enabled: false }
      : { label: 'Make Bastion Your Default Browser…', click: () => { app.setAsDefaultProtocolClient('http'); app.setAsDefaultProtocolClient('https'); } },
    ...(UPDATE_REPO ? [
      { label: 'Check for Updates…', click: () => checkForUpdates(true) },
      { label: 'Check for Updates Automatically', type: 'checkbox', checked: store.updateChecks, click: (item) => { store.updateChecks = item.checked; saveStore(); } },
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
  if (!live(w)) return;
  Menu.buildFromTemplate(appItems(false)).popup({ window: w.win, x: 8, y: uiTop() - 4 });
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
      if (live(w)) dialog.showMessageBox(w.win, opts); else dialog.showMessageBox(opts);
    },
  },
  // What Bastion keeps and sends, its terms, and the licenses of the code it ships (in the app's Resources; beside main.js unpackaged).
  ...[['Privacy Notice', 'PRIVACY.md', app.getAppPath()], ['Terms of Use', 'TERMS.md', app.getAppPath()], ['Licenses', 'LICENSES.chromium.html', path.join(app.getAppPath(), 'node_modules/electron/dist')]]
    .map(([label, name, dev]) => ({ label, click: () => { const w = live(getW()) ? getW() : frontWindow(); if (w) createTab(w, pathToFileURL(path.join(app.isPackaged ? process.resourcesPath : dev, name)).href); } })),
  ];
}

// ⇧⌥⌘H (⌥⌘H is macOS's Hide Others): the Help menu as a pop-up at the left of the toolbar.
function showHelpMenu(w) {
  if (!live(w)) return;
  Menu.buildFromTemplate(helpItems(() => (live(w) ? w : focusedW()))).popup({ window: w.win, x: 8, y: uiTop() - 4 });
}

// The View menu's commands, acting on the window getW gives.
function viewItems(getW) {
  const run = (name, arg) => () => { const w = getW(); if (w) commands[name](arg, w); };
  const zoom = (by) => () => { const wc = active(getW()); if (wc) wc.setZoomLevel(by ? wc.getZoomLevel() + by : 0); };
  return [
    { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: run('reload') },
    { label: 'Back', accelerator: 'CmdOrCtrl+[', click: run('back') },
    { label: 'Forward', accelerator: 'CmdOrCtrl+]', click: run('forward') },
    { label: 'Next Tab', accelerator: 'Ctrl+Tab', click: run('cycle', 1) },
    { label: 'Previous Tab', accelerator: 'Ctrl+Shift+Tab', click: run('cycle', -1) },
    { label: 'Search Tabs…', accelerator: 'Shift+CmdOrCtrl+A', click: run('tabSearch') },
    { label: 'Guard Panel', accelerator: 'CmdOrCtrl+Shift+S', click: run('togglePanel', 'shields') },
    { label: 'Reading Mode', accelerator: 'CmdOrCtrl+Shift+R', click: run('reader') },
    { label: 'YouTube Videos', submenu: [ // store.ytPlayer: true = Bastion Player, 'ask' = ask each time, false = YouTube
      ...[['Open in Bastion Player', true], ['Ask Each Time', 'ask'], ['Open on YouTube', false]].map(([label, v]) => (
        { label, type: 'radio', checked: store.ytPlayer === v, click: () => { store.ytPlayer = v; saveStore(); } })),
    ] },
    { label: 'Vertical Tabs', type: 'checkbox', checked: store.verticalTabs, click: () => commands.toggleVerticalTabs() },
    { type: 'separator' },
    { label: 'Zoom In', accelerator: 'CmdOrCtrl+=', click: zoom(0.5) },
    { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: zoom(-0.5) },
    { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: zoom(0) },
    { label: 'New Tab Wallpaper', submenu: wallpaperItems(getW) },
    { label: 'Developer Tools', accelerator: 'Alt+CmdOrCtrl+I', click: () => active(getW())?.openDevTools({ mode: 'detach' }) },
  ];
}

// ⌥⌘V: the View menu as a pop-up at the left of the toolbar (there's no View button to put it under).
function showViewMenu(w) {
  if (!live(w)) return;
  Menu.buildFromTemplate(viewItems(() => (live(w) ? w : focusedW()))).popup({ window: w.win, x: 8, y: uiTop() - 4 });
}

// ⌥⌘Y: the History menu as a pop-up under the toolbar's History button (the menu bar's own menus can't be opened from code).
function showHistoryMenu(w) {
  if (!live(w)) return;
  const [width] = w.win.getContentSize();
  Menu.buildFromTemplate([
    { label: 'Show History', accelerator: 'CmdOrCtrl+Y', click: () => commands.togglePanel('history', w) },
    { label: 'Reopen Closed Window', accelerator: 'Ctrl+Shift+CmdOrCtrl+N', click: () => commands.reopenWindow() },
    { label: 'Reopen All Closed Windows', accelerator: 'Ctrl+Alt+Shift+CmdOrCtrl+N', click: () => commands.reopenAllWindows() },
    { label: 'Clear Closed Windows…', accelerator: 'Ctrl+Alt+CmdOrCtrl+N', click: () => { const w = focusedW(); if (w) commands.clearClosedWindows(null, w); } },
    { label: 'Clear Closed Tabs and Windows…', accelerator: 'Ctrl+Alt+CmdOrCtrl+Backspace', click: () => { const w = focusedW(); if (w) commands.clearClosedAll(null, w); } },
    { label: 'Clear Browsing History…', accelerator: 'Shift+CmdOrCtrl+Backspace', click: () => { const w = focusedW(); if (w) commands.clearHistory(null, w); } },
    { label: 'Clear History and Bookmarks…', accelerator: 'Ctrl+Alt+Shift+CmdOrCtrl+Backspace', click: () => { const w = focusedW(); if (w) commands.clearHistoryAndBookmarks(null, w); } },
    { label: 'Clear Site Data…', accelerator: 'Alt+CmdOrCtrl+Backspace', click: () => { const w = focusedW(); if (w) commands.clearSiteData(null, w); } },
    { label: 'Clear Data for This Site…', accelerator: 'Alt+Shift+CmdOrCtrl+S', click: () => { const w = focusedW(); if (w) commands.clearSiteDataHere(null, w); } },
    { label: 'Clear Cookies for This Site…', accelerator: 'Ctrl+Shift+CmdOrCtrl+S', click: () => { const w = focusedW(); if (w) commands.clearCookiesHere(null, w); } },
    { label: 'Clear Cookies…', accelerator: 'Ctrl+CmdOrCtrl+Backspace', click: () => { const w = focusedW(); if (w) commands.clearCookies(null, w); } },
    { label: 'Clear Cache', accelerator: 'Ctrl+Shift+CmdOrCtrl+Backspace', click: () => { const w = focusedW(); if (w) commands.clearCache(null, w); } },
    ...recentlyClosed(() => (live(w) ? w : focusedW())),
  ]).popup({ window: w.win, x: width - 38, y: uiTop() - 4 });
}

function buildMenu() {
  const cmd = (name, arg) => () => { const w = focusedW(); if (w) commands[name](arg, w); };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{
      role: 'appMenu',
      submenu: [
        ...appItems(true),
        { type: 'separator' },
        { label: 'Show App Menu', accelerator: 'Alt+CmdOrCtrl+A', click: () => showAppMenu(focusedW()) },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        ...fileItems(focusedW),
        { type: 'separator' },
        { label: 'Show File Menu', accelerator: 'Alt+CmdOrCtrl+F', click: () => showFileMenu(focusedW()) },
        { label: 'Show Tab Menu', accelerator: 'Alt+CmdOrCtrl+T', click: () => showActiveTabMenu(focusedW()) },
        { label: 'Show Private / Tor Menu', accelerator: 'Alt+Shift+CmdOrCtrl+U', click: () => showActiveModeMenu(focusedW()) },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        ...editItems(),
        { type: 'separator' },
        { label: 'Show Edit Menu', accelerator: 'Alt+CmdOrCtrl+E', click: () => showEditMenu(focusedW()) },
      ],
    },
    {
      label: 'Bookmarks',
      submenu: [
        { label: 'Bookmark This Page', accelerator: 'CmdOrCtrl+D', click: cmd('bookmarkPage') },
        { label: 'Show Bookmarks', accelerator: 'CmdOrCtrl+Alt+B', click: cmd('togglePanel', 'bookmarks') },
        { label: 'Toggle Bookmarks Bar', accelerator: 'CmdOrCtrl+Shift+B', click: cmd('toggleBar') },
        { label: 'Open Bookmarks Bar Folder', accelerator: 'Ctrl+CmdOrCtrl+B', click: () => cycleBarFolder(focusedW()) },
        { label: 'Show Bookmarks Menu', accelerator: 'Alt+Shift+CmdOrCtrl+B', click: () => showBookmarksMenu(focusedW()) },
        { label: 'Delete All Bookmarks…', accelerator: 'Alt+Shift+CmdOrCtrl+Backspace', click: () => { const w = focusedW(); if (w) commands.clearBookmarks(null, w); } },
        ...bookmarkItems(focusedW),
      ],
    },
    {
      label: 'History',
      submenu: [
        { label: 'Show History', accelerator: 'CmdOrCtrl+Y', click: cmd('togglePanel', 'history') },
        { label: 'Reopen Closed Window', accelerator: 'Ctrl+Shift+CmdOrCtrl+N', click: () => commands.reopenWindow() },
        { label: 'Reopen All Closed Windows', accelerator: 'Ctrl+Alt+Shift+CmdOrCtrl+N', click: () => commands.reopenAllWindows() },
        { label: 'Clear Closed Windows…', accelerator: 'Ctrl+Alt+CmdOrCtrl+N', click: () => { const w = focusedW(); if (w) commands.clearClosedWindows(null, w); } },
        { label: 'Clear Closed Tabs and Windows…', accelerator: 'Ctrl+Alt+CmdOrCtrl+Backspace', click: () => { const w = focusedW(); if (w) commands.clearClosedAll(null, w); } },
        { label: 'Clear Browsing History…', accelerator: 'Shift+CmdOrCtrl+Backspace', click: () => { const w = focusedW(); if (w) commands.clearHistory(null, w); } },
        { label: 'Clear History and Bookmarks…', accelerator: 'Ctrl+Alt+Shift+CmdOrCtrl+Backspace', click: () => { const w = focusedW(); if (w) commands.clearHistoryAndBookmarks(null, w); } },
        { label: 'Clear Site Data…', accelerator: 'Alt+CmdOrCtrl+Backspace', click: () => { const w = focusedW(); if (w) commands.clearSiteData(null, w); } },
        { label: 'Clear Data for This Site…', accelerator: 'Alt+Shift+CmdOrCtrl+S', click: () => { const w = focusedW(); if (w) commands.clearSiteDataHere(null, w); } },
        { label: 'Clear Cookies for This Site…', accelerator: 'Ctrl+Shift+CmdOrCtrl+S', click: () => { const w = focusedW(); if (w) commands.clearCookiesHere(null, w); } },
        { label: 'Clear Cookies…', accelerator: 'Ctrl+CmdOrCtrl+Backspace', click: () => { const w = focusedW(); if (w) commands.clearCookies(null, w); } },
        { label: 'Clear Cache', accelerator: 'Ctrl+Shift+CmdOrCtrl+Backspace', click: () => { const w = focusedW(); if (w) commands.clearCache(null, w); } },
        { label: 'Show History Menu', accelerator: 'Alt+CmdOrCtrl+Y', click: () => showHistoryMenu(focusedW()) },
        ...recentlyClosed(focusedW),
      ],
    },
    {
      label: 'View',
      submenu: [
        ...viewItems(focusedW),
        { type: 'separator' },
        { label: 'Show View Menu', accelerator: 'Alt+CmdOrCtrl+V', click: () => showViewMenu(focusedW()) },
      ],
    },
    { label: 'Profiles', submenu: profileItems(focusedW) },
    {
      role: 'windowMenu', // macOS adds the list of open windows below these
      submenu: [
        ...windowItems(),
        { type: 'separator' },
        { label: 'Show Window Menu', accelerator: 'Alt+CmdOrCtrl+W', click: () => showWindowMenu(focusedW()) },
      ],
    },
    {
      role: 'help', // macOS adds its menu search box here
      submenu: [
        ...helpItems(focusedW),
        { type: 'separator' },
        { label: 'Show Help Menu', accelerator: 'Alt+Shift+CmdOrCtrl+H', click: () => showHelpMenu(focusedW()) },
      ],
    },
  ]));
  // Right-click on the Dock icon, like Chrome's: open any profile or a new window without bringing Bastion forward first.
  app.dock?.setMenu(Menu.buildFromTemplate([
    { label: 'Profiles', enabled: false },
    ...profiles().map((p) => ({ label: p.name, click: () => openProfile(p.id, focusedW()) })),
    { type: 'separator' },
    { label: 'New Window', click: () => createWindow(besides(focusedW())) },
    { label: 'New Private Window', click: () => createWindow(besides(focusedW()), false, 'private') },
  ]));
}

// saved: { tabs, active, bounds } from session.json. `empty`: no tabs yet (a tab is about to be moved in).
// kind: 'normal', 'private' or 'tor' (a Tor window must come from openTorWindow, which starts tor first).
// The window's own color (seen while it opens and behind the UI) matches the light or dark chrome in ui/style.css.
const windowColor = (kind) => (nativeTheme.shouldUseDarkColors
  ? { private: '#1d1730', tor: '#1a1428' }[kind] || '#18191c'
  : { private: '#e4dff2', tor: '#e7deee' }[kind] || '#e8e9ec');
app.whenReady().then(() => nativeTheme.on('updated', () => { for (const w of windows) if (live(w)) w.win.setBackgroundColor(windowColor(w.kind)); }));

function createWindow(saved = {}, empty = false, kind = 'normal') {
  const groups = Object.entries(saved.groups && typeof saved.groups === 'object' ? saved.groups : {})
    .filter(([, g]) => g && typeof g === 'object').map(([id, g]) => [id, { name: String(g.name || '').slice(0, 40), color: g.color in GROUP_COLORS ? g.color : 'grey', collapsed: !!g.collapsed }]);
  const w = { kind, ses: sessionFor(kind), closed: [], tabs: new Map(), groups: new Map(groups), activeId: null, panel: null, suggestions: [], openFolder: null, folderRect: null, lastSuggest: null, pending: false };
  w.win = new BrowserWindow({
    width: 1280,
    height: 820,
    ...saved.bounds,
    minWidth: 600,
    minHeight: 400,
    enableLargerThanScreen: true, // a fullscreen video's window covers the menu bar too (coverScreen)
    backgroundColor: windowColor(kind),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: store.verticalTabs ? { x: 14, y: 16 } : { x: 14, y: 13 },
    webPreferences: { preload: path.join(__dirname, 'ui', 'preload.js'), sandbox: true, contextIsolation: true },
  });
  windows.add(w);
  lastW = w;
  w.win.loadFile(path.join(__dirname, 'ui', 'index.html'), { query: { platform: process.platform } });
  w.win.webContents.on('did-finish-load', () => { // bookmarks bar needs the list at startup
    sendLists();
    sendState(w);
    buildMenu(); // menu icons need a window to draw them
    sendDownloads();
  });
  w.win.on('focus', () => { lastW = w; if (w.coverBounds) w.win.setAlwaysOnTop(true, 'screen-saver'); });
  w.win.on('blur', () => { if (w.coverBounds) w.win.setAlwaysOnTop(false); }); // a fullscreen video doesn't sit over other apps
  // The green button or ⌃⌘F ends the window's fullscreen but not the page's: end that too, so the tabs and toolbar come back.
  w.win.on('leave-full-screen', () => {
    if (w.htmlExit) endHtmlFull(w); // the page already left: show the tabs now the animation is done
    else if (w.htmlFull) active(w)?.executeJavaScript('document.exitFullscreen()', true).catch(() => {});
  });
  w.win.on('resize', () => { layout(w); hideOverlays(w); hideView(w, w.toastView); hideView(w, w.tabSearchView); if (w.findView.getVisible()) placeFind(w); });
  w.win.on('close', () => { // tabs are still there; closing the last tab saves an empty session
    if (quitting || isPrivate(w)) return; // private and Tor windows can't be reopened
    if ([...windows].filter((x) => !isPrivate(x)).length === 1) return saveSession();
    const snap = snapshot(w);
    if (!snap.tabs.some(Boolean)) return; // nothing worth reopening
    closedWindows.push(snap);
    if (closedWindows.length > 10) closedWindows.shift();
    saveClosedWindows();
  });
  w.win.on('closed', () => {
    windows.delete(w);
    for (const t of w.tabs.values()) t.view.webContents.close(); // stop its pages, sound included
    for (const v of [w.suggestView, w.editView, w.dlView, w.findView, w.toastView, w.tabSearchView]) v?.webContents.close();
    w.tabs.clear();
    if (toastOffer?.w === w) { clearTimeout(toastTimer); toastOffer = null; }
    if (lastW === w) lastW = [...windows].pop() || null;
    if (!quitting && windows.size) saveSession();
    if (isPrivate(w) && ![...windows].some((x) => x.kind === w.kind)) endPrivate(w.kind);
  });
  createSuggestView(w);
  if (!empty) {
    const ids = (Array.isArray(saved.tabs) ? saved.tabs : []).map((t) => (t?.entries?.length ? createTab(w, null, t, true) : createTab(w)));
    sortPinned(w);
    if (ids.length) activate(ids[saved.active] ?? ids[0]);
    else createTab(w);
  }
  return w;
}

// ---------- passwords & autofill ----------
// Logins are kept in passwords.json, each password encrypted with a key from the macOS Keychain (safeStorage), so the
// file alone reveals nothing. Addresses and cards are kept the same way in autofill.json (each whole entry encrypted;
// card security codes are never kept). ui/pwfill.js runs in pages: it reports a login when one is submitted, or when
// the page moves on after a password was typed (offered for saving in a toast, never from private or Tor windows), and
// an address or card submitted in a form; and it fills what you pick from the key button in the address bar. Filling
// only happens when you ask. A login fills its own site, or a related one (www. or not, a subdomain or parent domain),
// never an https login into an http page; cards only fill secure (https) pages. Showing or copying a password, and
// filling or copying a card, asks for Touch ID, or the Mac's login password on Macs without it.
let passwords = []; // { id, origin, username, enc (base64), created, used }
let addresses = []; // { id, data: { name, organization, street, city, state, zip, country, phone, email }, created, used }
let cards = []; // { id, data: { name, number, exp ('MM/YY' or '') }, created, used }; data is decrypted in memory only
let pendingUser = new Map(); // webContents id -> { username, at }: two-step logins give the username a page before
const typed = new Map(); // webContents id -> { origin, username, password }: typed, not submitted yet
let authUntil = 0;
const watchedPw = new Set();
const ADDRESS_KEYS = ['name', 'organization', 'street', 'city', 'state', 'zip', 'country', 'phone', 'email'];
const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const seal = (s) => safeStorage.encryptString(s).toString('base64');
const unseal = (enc) => { try { return safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch { return null; } };
const savePasswords = () => writeJson(dataFile('passwords.json'), passwords);
// An entry that couldn't be decrypted (Keychain refused) keeps its old `enc`, so saving never loses it.
const sealAll = (list) => list.map(({ data, enc, ...e }) => ({ ...e, enc: data ? seal(JSON.stringify(data)) : enc }));
const saveAutofill = () => writeJson(dataFile('autofill.json'), { addresses: sealAll(addresses), cards: sealAll(cards) });
function loadAutofill() {
  let f = {};
  f = loadJson(dataFile('autofill.json'), {}) || {};
  const open = (list) => (Array.isArray(list) ? list : []).map((e) => {
    try { return { ...e, data: JSON.parse(unseal(e.enc)) || null }; } catch { return { ...e, data: null }; }
  });
  addresses = open(f.addresses);
  cards = open(f.cards);
}
const originOf = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.origin : ''; } catch { return ''; } };
const reveal = (p) => unseal(p.enc);
const hostLabel = (origin) => { try { return new URL(origin).host; } catch { return origin; } };
const loginsFor = (url) => { const o = originOf(url); return o ? passwords.filter((p) => p.origin === o) : []; };
const relatedFor = (url) => { const o = originOf(url); return o ? passwords.filter((p) => related(p.origin, o)) : []; };
const usable = (list) => list.filter((e) => e.data);
const firstLine = (s) => String(s || '').split('\n')[0];
const addressLabel = (a) => [a.data.name, firstLine(a.data.street), a.data.city].filter(Boolean).join(', ') || '(address)';
const cardBrand = (n) => (/^4/.test(n) ? 'Visa' : /^(5[1-5]|2[2-7])/.test(n) ? 'Mastercard' : /^3[47]/.test(n) ? 'Amex' : /^6(011|5)/.test(n) ? 'Discover' : 'Card');
const cardLabel = (c) => `${cardBrand(c.data.number)} •••• ${c.data.number.slice(-4)}${c.data.exp ? ` · ${c.data.exp}` : ''}`;
const luhn = (n) => /^\d{12,19}$/.test(n) && [...n].reverse().reduce((sum, d, i) => sum + (i % 2 ? [0, 2, 4, 6, 8, 1, 3, 5, 7, 9][d] : +d), 0) % 10 === 0;
// Cards fill only pages whose connection is secure (localhost counts, as browsers treat it).
const secureFor = (url) => { try { const u = new URL(url); return u.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || u.hostname.endsWith('.localhost'); } catch { return false; } };
// 'MM/YY' from '3/27', '03/2027', '0327' and the like; '' if it isn't a date.
function normalExp(x) {
  const m = String(x || '').replace(/\s/g, '').match(/^(\d{1,2})[/-]?(\d{2}|\d{4})$/);
  if (!m || +m[1] < 1 || +m[1] > 12) return '';
  return `${m[1].padStart(2, '0')}/${m[2].slice(-2)}`;
}
function cleanAddress(x) {
  if (!x || typeof x !== 'object') return null;
  const a = Object.fromEntries(ADDRESS_KEYS.map((k) => [k, typeof x[k] === 'string' ? x[k].trim().slice(0, 500) : '']));
  return a.name || a.street ? a : null;
}
function cleanCard(x, keepNumber) {
  if (!x || typeof x !== 'object') return null;
  const number = String(x.number || '').replace(/[\s-]/g, '') || keepNumber || '';
  if (!luhn(number)) return null;
  return { name: String(x.name || '').trim().slice(0, 200), number, exp: normalExp(x.exp) };
}
const sameAddress = (a, b) => ['street', 'zip'].every((k) => (a[k] || '').toLowerCase().replace(/\s+/g, ' ') === (b[k] || '').toLowerCase().replace(/\s+/g, ' '));

// Touch ID, or the login password on Macs without it, before a password is shown or copied or a card is used; then
// not again for a minute. The prompt is the system's own (LocalAuthentication). It gives up after two minutes.
const OWNER_AUTH = `ObjC.import('LocalAuthentication');
function run(argv) {
  const c = $.LAContext.alloc.init;
  if (!c.canEvaluatePolicyError(2, Ref())) return 'none';
  let done = null;
  c.evaluatePolicyLocalizedReasonReply(2, argv[0], (ok) => { done = ok ? 'ok' : 'no'; });
  const wait = () => $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1));
  const limit = Date.now() + 120000;
  while (done === null && Date.now() < limit) wait();
  if (done === null) { c.invalidate; while (done === null) wait(); }
  return done;
}`;
function ownerAuth(reason) {
  return new Promise((resolve) => {
    const p = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', OWNER_AUTH, `${reason} in Bastion`]);
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => resolve(false));
    p.on('close', () => resolve(['ok', 'none'].includes(out.trim()))); // 'none': the Mac has no login password to ask for
  });
}
// The usual prompt: BastionAuth.app (native/auth.swift), an app bundle named Bastion, so the system prompt names Bastion
// and offers Touch ID with the password as fallback. Without it (a dev run before `npm run helper`), Electron's Touch
// ID prompt or the osascript one below.
const AUTH_HELPER = path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, 'native'), 'BastionAuth.app', 'Contents', 'MacOS', 'Bastion');
function helperAuth(reason) {
  return new Promise((resolve) => {
    const p = spawn(AUTH_HELPER, [reason]);
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => resolve(null)); // couldn't start: fall back
    p.on('close', () => { const r = out.trim(); resolve(r === 'ok' || r === 'none' ? true : r === 'no' ? false : null); });
  });
}
async function authorize(reason) {
  if (Date.now() < authUntil) return true;
  const viaHelper = fs.existsSync(AUTH_HELPER) ? await helperAuth(reason) : null;
  const ok = viaHelper !== null ? viaHelper : systemPreferences.canPromptTouchID()
    ? await systemPreferences.promptTouchID(reason).then(() => true, () => false)
    : await ownerAuth(reason);
  if (ok) authUntil = Date.now() + 60_000;
  return ok;
}
function watchPasswords(s) {
  s.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'ui', 'pwfill.js') });
}
// From ui/pwfill.js, in any frame of a tab: the page, or an iframe in it (an embedded sign-in form, payment fields).
// What it reports is tied to that frame's own origin (e.senderFrame.url), never the page's.
const pwTab = (e) => (e.senderFrame ? tabOf(e.sender.id) || null : null);
const CC_KINDS = ['ccnumber', 'ccname', 'ccexp', 'ccmonth', 'ccyear'];
const frameKey = (f) => `${f.processId}:${f.routingId}`;
const alive = (f) => { try { return !!f && !f.detached && !!f.url; } catch { return false; } };
// The tab's frames that have a form Bastion can fill ({ frame, address, cc: [card field kinds], pw }), the page first.
function formFrames(tab) {
  if (!tab?.frames) return [];
  const out = [];
  for (const [k, x] of tab.frames) { if (alive(x.frame)) out.push(x); else tab.frames.delete(k); }
  const top = frameKey(tab.view.webContents.mainFrame);
  return out.sort((a, b) => (frameKey(b.frame) === top) - (frameKey(a.frame) === top));
}
const addressFrames = (tab) => formFrames(tab).filter((x) => x.address);
// Cards only go to a secure page, and only into secure frames of it.
const cardFrames = (tab) => (tab && secureFor(tab.view.webContents.getURL()) ? formFrames(tab).filter((x) => x.cc.length && secureFor(x.frame.url)) : []);
// The frame with a sign-up (or change-password) form, the page's own first.
const signupFrame = (tab) => formFrames(tab).find((x) => x.newpw)?.frame;
const hasCardForm = (tab) => cardFrames(tab).some((x) => x.cc.includes('ccnumber'));
// Sign-in forms embedded from another site than the page's: [{ frame, origin, logins }], one per site.
function embeddedLogins(tab) {
  const top = originOf(tab?.view.webContents.getURL() || '');
  const seen = new Set();
  return formFrames(tab).filter((x) => x.pw).flatMap((x) => {
    const origin = originOf(x.frame.url);
    if (!origin || origin === top || seen.has(origin)) return [];
    seen.add(origin);
    return [{ frame: x.frame, origin, logins: passwords.filter((p) => p.origin === origin || related(p.origin, origin)) }];
  });
}
ipcMain.on('pw-user', (e, username) => {
  if (pwTab(e) && typeof username === 'string') pendingUser.set(e.sender.id, { username: username.slice(0, 500), at: Date.now() });
});
ipcMain.on('pw-typed', (e, login) => {
  const tab = pwTab(e);
  if (!tab || isPrivate(tab.w)) return;
  if (typeof login?.password !== 'string' || !login.password) { typed.delete(e.sender.id); return; }
  typed.set(e.sender.id, { origin: originOf(e.senderFrame.url), username: String(login.username || '').slice(0, 500), password: login.password.slice(0, 1000) });
});
ipcMain.on('pw-submit', (e, login) => {
  const tab = pwTab(e);
  typed.delete(e.sender.id);
  if (!tab || isPrivate(tab.w) || typeof login?.password !== 'string' || !login.password) return;
  offerLogin(tab, originOf(e.senderFrame.url), typeof login.username === 'string' ? login.username : '', login.password, e.sender.id);
});
// A page navigating away after a password was typed: many sites sign in from script, without a form submit.
function pwLeaving(tab, id) {
  const t = typed.get(id);
  typed.delete(id);
  if (t && !isPrivate(tab.w)) offerLogin(tab, t.origin, t.username, t.password, id);
}
function pwForget(id) { typed.delete(id); pendingUser.delete(id); }
function offerLogin(tab, origin, username, password, id) {
  if (!origin || (store.pwNever || []).includes(origin)) return;
  const earlier = pendingUser.get(id);
  if (!username && earlier && Date.now() - earlier.at < 10 * 60_000) username = earlier.username;
  pendingUser.delete(id);
  const same = passwords.find((p) => p.origin === origin && p.username === username);
  if (same && reveal(same) === password) { same.used = Date.now(); savePasswords(); return; } // already saved
  if (!safeStorage.isEncryptionAvailable()) return; // never store a password unencrypted
  const who = username || 'this login';
  offer(tab.w, 'save', same ? `Update the password for ${who} on ${hostLabel(origin)}?` : `Save password for ${who} on ${hostLabel(origin)}?`, () => {
    const enc = seal(password);
    const now = Date.now();
    const cur = passwords.find((p) => p.origin === origin && p.username === username);
    if (cur) Object.assign(cur, { enc, used: now });
    else passwords.push({ id: newId(), origin, username, enc, created: now, used: now });
    savePasswords();
    sendLists();
    sendState();
  }, same ? 'Update' : 'Save', 15_000);
}
// Which kinds of form a frame shows ({ address, cc, pw }), for the key button.
ipcMain.on('af-fields', (e, f) => {
  const tab = pwTab(e);
  if (!tab) return;
  tab.frames ??= new Map();
  const cc = Array.isArray(f?.cc) ? CC_KINDS.filter((k) => f.cc.includes(k)) : [];
  const x = { frame: e.senderFrame, address: !!f?.address, cc, pw: !!f?.pw, newpw: !!f?.newpw };
  if (x.address || cc.length || x.pw || x.newpw) tab.frames.set(frameKey(x.frame), x);
  else tab.frames.delete(frameKey(x.frame));
  sendState(tab.w);
});
// Payment widgets put each card field in its own iframe, where the page's submit can't be seen: those frames report
// their field when it changes, and the page's submit then offers the card put together from the parts.
ipcMain.on('af-part', (e, part) => {
  const tab = pwTab(e);
  if (!tab || isPrivate(tab.w) || !secureFor(e.senderFrame.url) || !CC_KINDS.includes(part?.kind)) return;
  tab.cardParts = { ...tab.cardParts, [part.kind]: String(part.value || '').slice(0, 100), at: Date.now() };
});
// An address or card submitted in a form: offer to keep it, unless it's kept already.
ipcMain.on('af-submit', (e, got) => {
  const tab = pwTab(e);
  if (!tab || isPrivate(tab.w) || !safeStorage.isEncryptionAvailable()) return;
  let address = cleanAddress(got?.address);
  let card = cleanCard(got?.card);
  const parts = tab.cardParts;
  if (!card && parts && Date.now() - parts.at < 30 * 60_000) {
    const here = got?.card || {}; // the page's own card fields, if it has some
    card = cleanCard({ number: parts.ccnumber, name: here.name || parts.ccname, exp: here.exp || parts.ccexp || (parts.ccmonth && parts.ccyear ? `${parts.ccmonth}/${parts.ccyear}` : '') });
    if (card) tab.cardParts = null;
  }
  if (address && (!address.street || addresses.some((a) => a.data && sameAddress(a.data, address)))) address = null;
  if (card && cards.some((c) => c.data?.number === card.number)) card = null;
  if (!address && !card) return;
  const cardText = card && `this card (${cardLabel({ data: card })})`;
  offer(tab.w, 'save', `Save ${card && address ? `${cardText} and address` : card ? cardText : 'this address'} for autofill?`, () => {
    const now = Date.now();
    if (address) addresses.push({ id: newId(), data: address, created: now, used: now });
    if (card) cards.push({ id: newId(), data: card, created: now, used: now });
    saveAutofill();
    sendLists();
    sendState();
  }, 'Save', 15_000);
});
// Into the page, or into `frame` (an embedded sign-in form), only if it's still on the login's site or a related one.
function fillLogin(w, p, frame) {
  frame = frame || active(w)?.mainFrame;
  if (!alive(frame)) return;
  const o = originOf(frame.url);
  if (!o || (o !== p.origin && !related(p.origin, o))) return; // moved on to another site
  const password = reveal(p);
  if (password === null) return;
  frame.send('pw-fill', { username: p.username, password });
  p.used = Date.now();
  savePasswords();
}
async function fillEntry(w, kind, e) {
  const tab = w.tabs.get(w.activeId);
  const wc = tab?.view.webContents;
  const url = wc?.getURL() || '';
  const targets = () => (kind === 'card' ? cardFrames(tab) : addressFrames(tab));
  if (!e?.data || !originOf(url) || !targets().length) return;
  if (kind === 'card' && !(await authorize('fill a saved card'))) return;
  if (!live(w) || w.tabs.get(w.activeId) !== tab || wc.isDestroyed() || wc.getURL() !== url) return; // moved on while asking
  for (const x of targets()) {
    // Each frame gets only what it has fields for: a payment widget's expiry frame never sees the card number.
    const data = kind !== 'card' ? e.data : {
      number: x.cc.includes('ccnumber') ? e.data.number : '',
      name: x.cc.includes('ccname') ? e.data.name : '',
      exp: x.cc.some((k) => k !== 'ccnumber' && k !== 'ccname') ? e.data.exp : '',
    };
    x.frame.send('af-fill', { kind, data });
  }
  e.used = Date.now();
  saveAutofill();
}
// The key button: fill a login (this site's, then related sites'), an address or a card, or open the panel.
function showLoginsMenu(w, at) {
  if (!live(w)) return;
  const url = active(w)?.getURL() || '';
  const tab = w.tabs.get(w.activeId);
  const byUse = (a, b) => b.used - a.used;
  const mine = loginsFor(url).sort(byUse);
  const near = relatedFor(url).sort(byUse);
  const host = hostLabel(originOf(url)) || 'this page';
  const addrs = addressFrames(tab).length ? usable(addresses).sort(byUse) : [];
  const cardList = hasCardForm(tab) ? usable(cards).sort(byUse) : [];
  const embedded = embeddedLogins(tab).filter((x) => x.logins.length);
  const heading = (label) => ({ label, enabled: false });
  const signup = signupFrame(tab);
  const signupHost = signup && originOf(signup.url) !== originOf(url) ? ` for ${hostLabel(originOf(signup.url))}` : '';
  const who = (p, origin) => (p.origin === origin ? p.username || '(no username)' : `${p.username || '(no username)'} — ${hostLabel(p.origin)}`);
  Menu.buildFromTemplate([
    ...(signup ? [{ label: `Suggest Strong Password${signupHost}`, click: () => { if (alive(signup)) signup.send('pw-generate'); } }, { type: 'separator' }] : []),
    ...(mine.length
      ? [heading(`Fill a login for ${host}`), ...mine.map((p) => ({ label: p.username || '(no username)', click: () => fillLogin(w, p) }))]
      : [heading(`No saved passwords for ${host}`)]),
    ...(near.length ? [heading('From related sites'), ...near.map((p) => ({ label: `${p.username || '(no username)'} — ${hostLabel(p.origin)}`, click: () => fillLogin(w, p) }))] : []),
    ...embedded.flatMap(({ frame, origin, logins }) => [{ type: 'separator' }, heading(`Fill a login for ${hostLabel(origin)} (embedded in this page)`),
      ...logins.sort(byUse).map((p) => ({ label: who(p, origin), click: () => fillLogin(w, p, frame) }))]),
    ...(addrs.length ? [{ type: 'separator' }, heading('Fill an address'), ...addrs.map((a) => ({ label: addressLabel(a), click: () => fillEntry(w, 'address', a) }))] : []),
    ...(cardList.length ? [{ type: 'separator' }, heading('Fill a card'), ...cardList.map((c) => ({ label: cardLabel(c), click: () => fillEntry(w, 'card', c) }))] : []),
    { type: 'separator' },
    { label: 'Manage Passwords & Autofill…', click: () => { if (w.panel !== 'passwords') commands.togglePanel('passwords', w); } },
    ...(originOf(url) ? [(store.pwNever || []).includes(originOf(url))
      ? { label: `Offer to Save Passwords on ${host}`, click: () => { store.pwNever = store.pwNever.filter((o) => o !== originOf(url)); saveStore(); } }
      : { label: `Never Save Passwords on ${host}`, click: () => { store.pwNever = [...(store.pwNever || []), originOf(url)]; saveStore(); } }] : []),
  ]).popup({ window: w.win, x: Math.round(at?.x ?? 100), y: Math.round(at?.y ?? 80) });
}
const editEntry = (w, x) => { if (live(w)) w.win.webContents.send('af-edit', x); };
// A login row in the panel.
function showLoginMenu(w, id) {
  const p = passwords.find((x) => x.id === id);
  if (!p || !live(w)) return;
  const o = originOf(active(w)?.getURL() || '');
  const fits = (origin) => origin === p.origin || related(p.origin, origin);
  // The page itself, or a sign-in form embedded in it.
  const target = fits(o) ? undefined : embeddedLogins(w.tabs.get(w.activeId)).find((x) => fits(x.origin))?.frame;
  const here = fits(o) || !!target;
  Menu.buildFromTemplate([
    { label: `${p.username || '(no username)'} — ${hostLabel(p.origin)}`, enabled: false },
    { type: 'separator' },
    { label: 'Fill on This Page', enabled: here, click: () => fillLogin(w, p, target) },
    { label: 'Open Site', click: () => commands.open(p.origin, w) },
    { type: 'separator' },
    { label: 'Copy Username', enabled: !!p.username, click: () => clipboard.writeText(p.username) },
    { label: 'Copy Password', click: async () => {
      if (!(await authorize('copy a saved password'))) return;
      const pw = reveal(p);
      if (pw === null) return;
      copySecret(w, pw, 'Password');
    } },
    { label: 'Show Password', click: async () => {
      if (!(await authorize('show a saved password'))) return;
      const pw = reveal(p);
      if (pw !== null && live(w)) dialog.showMessageBox(w.win, { message: `${p.username || '(no username)'} on ${hostLabel(p.origin)}`, detail: pw, buttons: ['Done'] });
    } },
    { label: 'Edit…', click: () => editEntry(w, { kind: 'login', id, fields: { site: p.origin, username: p.username } }) },
    { type: 'separator' },
    { label: 'Delete', click: () => commands.removeLogin(id, w) },
  ]).popup({ window: w.win });
}
function copySecret(w, secret, what) {
  clipboard.writeText(secret);
  setTimeout(async () => { if (await clipboard.readText() === secret) clipboard.clear(); }, 60_000); // don't leave it on the clipboard
  showToast(w, `${what} copied; cleared from the clipboard in a minute`);
}
// An address or card row in the panel.
function showEntryMenu(w, kind, id) {
  const e = (kind === 'card' ? cards : addresses).find((x) => x.id === id);
  if (!e?.data || !live(w)) return;
  const tab = w.tabs.get(w.activeId);
  const fits = kind === 'card' ? hasCardForm(tab) : addressFrames(tab).length > 0;
  Menu.buildFromTemplate([
    { label: kind === 'card' ? cardLabel(e) : addressLabel(e), enabled: false },
    { type: 'separator' },
    { label: 'Fill on This Page', enabled: fits, click: () => fillEntry(w, kind, e) },
    ...(kind === 'card' ? [{ label: 'Copy Card Number', click: async () => {
      if (await authorize('copy a saved card number')) copySecret(w, e.data.number, 'Card number');
    } }] : []),
    { label: 'Edit…', click: () => editEntry(w, { kind, id, fields: kind === 'card' ? { name: e.data.name, exp: e.data.exp, last4: e.data.number.slice(-4) } : e.data }) },
    { type: 'separator' },
    { label: 'Delete', click: () => commands.removeEntry({ kind, id }, w) },
  ]).popup({ window: w.win });
}
// Add or edit from the panel's form. Replies on 'af-result' ({ ok } or { error }) so the form stays open on a mistake.
function saveEntry(w, x) {
  const reply = (r) => { if (live(w)) w.win.webContents.send('af-result', r); };
  if (!safeStorage.isEncryptionAvailable()) return reply({ error: "Can't encrypt: the macOS Keychain isn't available." });
  const f = x?.fields && typeof x.fields === 'object' ? x.fields : {};
  const now = Date.now();
  if (x?.kind === 'login') {
    const site = String(f.site || '').trim();
    const origin = originOf(/^[a-z][a-z\d+.-]*:\/\//i.test(site) ? site : `https://${site}`);
    if (!origin) return reply({ error: 'Enter the site, like example.com.' });
    const username = String(f.username || '').trim().slice(0, 500);
    const password = typeof f.password === 'string' ? f.password.slice(0, 1000) : '';
    const p = x.id ? passwords.find((q) => q.id === x.id) : null;
    if (x.id && !p) return reply({ error: 'That login was deleted.' });
    if (!p && !password) return reply({ error: 'Enter the password.' });
    if (passwords.some((q) => q !== p && q.origin === origin && q.username === username)) return reply({ error: `A login for ${username || '(no username)'} on ${hostLabel(origin)} is already saved.` });
    if (p) Object.assign(p, { origin, username }, password ? { enc: seal(password) } : {});
    else passwords.push({ id: newId(), origin, username, enc: seal(password), created: now, used: now });
    savePasswords();
  } else if (x?.kind === 'address' || x?.kind === 'card') {
    const list = x.kind === 'card' ? cards : addresses;
    const e = x.id ? list.find((q) => q.id === x.id) : null;
    if (x.id && !e?.data) return reply({ error: 'That entry was deleted.' });
    let data;
    if (x.kind === 'address') {
      data = cleanAddress(f);
      if (!data) return reply({ error: 'Enter at least a name or a street address.' });
    } else {
      data = cleanCard(f, e?.data.number);
      if (!data) return reply({ error: "That card number isn't valid." });
      if (f.exp && !data.exp) return reply({ error: 'Enter the expiry as MM/YY.' });
      if (cards.some((c) => c !== e && c.data?.number === data.number)) return reply({ error: 'That card is already saved.' });
    }
    if (e) e.data = data;
    else list.push({ id: newId(), data, created: now, used: now });
    saveAutofill();
  } else return;
  reply({ ok: true });
  sendLists();
  sendState();
}

// ---------- downloads ----------
// Files go straight to ~/Downloads. The toolbar's download button appears with the first download (or while the tab
// shows a PDF, to save it), shows progress while any runs, and lists them (click or ⌥⌘L). Each window
// lists only its own session's downloads, so private and Tor ones never show in a normal window; those lists, and any
// of their downloads still running, go when the last private / Tor window closes. Not kept after quitting.
// While anything downloads, the Mac is kept from idle sleep. Closing the lid still sleeps it (no app can stop that,
// short of clamshell mode on power with an external display), so a download cut off by sleep resumes on wake.
let downloads = []; // { id, ses, name, path, received, total, state: 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted', item (while running), dl (always) }
let awakeBlocker = null;
let downloadSeq = 0;
let downloadsTimer = null;
const watchedSessions = new Set();
function freeDownloadPath(dir, name) {
  const taken = (p) => fs.existsSync(p) || downloads.some((d) => d.path === p);
  const ext = path.extname(name), base = path.basename(name, ext) || 'download';
  let p = path.join(dir, base + ext);
  for (let i = 1; taken(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}
function watchDownloads(s) {
  if (watchedSessions.has(s)) return;
  watchedSessions.add(s);
  s.on('will-download', (_, item) => {
    let d = resuming.get(item.getSavePath()); // Resume from Copied Address: the same entry carries on, in the same file
    if (d) {
      resuming.delete(d.path);
      Object.assign(d, { item, dl: item, state: 'progressing' });
    } else {
      item.setSavePath(freeDownloadPath(app.getPath('downloads'), item.getFilename() || 'download'));
      d = { id: ++downloadSeq, ses: s, name: path.basename(item.getSavePath()), path: item.getSavePath(), received: 0, total: item.getTotalBytes(), state: 'progressing', item, dl: item };
      downloads.push(d);
      const finished = downloads.filter((x) => !x.item);
      if (finished.length > 30) downloads = downloads.filter((x) => x !== finished[0]);
    }
    d.url = item.getURL();
    item.on('updated', (_, state) => {
      d.received = item.getReceivedBytes();
      d.total = item.getTotalBytes();
      d.state = state === 'interrupted' ? 'interrupted' : item.isPaused() ? 'paused' : 'progressing';
      if (!downloadsTimer) downloadsTimer = setTimeout(sendDownloads, 250);
    });
    item.on('done', (_, state) => { // 'on': a download resumed after an interruption finishes again
      d.received = item.getReceivedBytes();
      d.state = state; // completed | cancelled | interrupted
      d.item = null;
      if (state === 'completed') app.dock?.downloadFinished(d.path); // bounces the Dock's Downloads stack
      if (state !== 'interrupted') d.dl = null; // only an interrupted one can be resumed
      sendDownloads();
    });
    if (item.getState() === 'interrupted') item.resume(); // createInterruptedDownload's item waits for resume()
    sendDownloads();
  });
}
// The toolbar button's state, per window: how many downloads, how many running, and their overall progress (0..1, or -1 if unknown).
function sendDownloads() {
  clearTimeout(downloadsTimer);
  downloadsTimer = null;
  const busy = downloads.some((d) => d.item && d.state === 'progressing');
  if (busy && awakeBlocker === null) awakeBlocker = powerSaveBlocker.start('prevent-app-suspension');
  else if (!busy && awakeBlocker !== null) { powerSaveBlocker.stop(awakeBlocker); awakeBlocker = null; }
  for (const w of windows) {
    if (!live(w)) continue;
    const mine = downloads.filter((d) => d.ses === w.ses);
    const running = mine.filter((d) => d.item);
    const total = running.reduce((n, d) => n + d.total, 0);
    const progress = !running.length ? 1 : running.some((d) => !d.total) ? -1 : running.reduce((n, d) => n + d.received, 0) / total;
    w.win.webContents.send('downloads', { count: mine.length, running: running.length, progress });
  }
}
const fmtBytes = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
function downloadStatus(d) {
  if (d.state === 'completed') return fmtBytes(d.received);
  if (d.state === 'cancelled') return 'Cancelled';
  if (d.state === 'interrupted') return 'Failed';
  const pct = d.total ? `${Math.floor((d.received / d.total) * 100)}%` : fmtBytes(d.received);
  return d.state === 'paused' ? `Paused, ${pct}` : pct;
}
// ⌥⌘L or the download button: Save PDF when the tab shows one, then the downloads, newest first; a finished file
// opens on click, a running one offers Pause / Cancel.
async function showDownloadsMenu(w, at) {
  const copied = await copiedAddress();
  if (!live(w)) return;
  const mine = downloads.filter((d) => d.ses === w.ses).reverse();
  const items = mine.map((d) => {
    const label = `${d.name}  —  ${downloadStatus(d)}`;
    const there = d.state === 'completed' && fs.existsSync(d.path);
    const copyLink = { label: 'Copy Download Address', enabled: /^https?:/i.test(d.url || ''), click: () => clipboard.writeText(d.url) };
    if (d.item) return { label, submenu: [
      d.item.isPaused() ? { label: 'Resume', click: () => d.item?.canResume() && d.item.resume() } : { label: 'Pause', click: () => d.item?.pause() },
      { label: 'Cancel', click: () => d.item?.cancel() },
      { type: 'separator' },
      copyLink,
    ] };
    if (d.state === 'interrupted' && d.dl) return { label, submenu: [
      { label: 'Resume', enabled: d.dl.canResume(), click: () => resumeDownload(d) },
      { label: 'Resume from Copied Address', enabled: !!copied && fs.existsSync(d.path), click: () => resumeFromAddress(d, copied) },
      { type: 'separator' },
      copyLink,
      { label: 'Remove from List', click: () => { downloads = downloads.filter((x) => x !== d); sendDownloads(); } },
    ] };
    return { label, submenu: [
      { label: 'Open', enabled: there, click: () => shell.openPath(d.path) },
      { label: 'Show in Finder', enabled: there, click: () => shell.showItemInFolder(d.path) },
      { type: 'separator' },
      copyLink,
      { label: 'Remove from List', click: () => { downloads = downloads.filter((x) => x !== d); sendDownloads(); } },
    ] };
  });
  const pdf = w.tabs.get(w.activeId)?.pdf && active(w);
  Menu.buildFromTemplate([
    ...(pdf ? [{ label: 'Save PDF to Downloads', click: () => pdf.isDestroyed() || pdf.downloadURL(pdf.getURL()) }, { type: 'separator' }] : []),
    ...(items.length ? items : [{ label: 'No downloads', enabled: false }]),
    { type: 'separator' },
    { label: 'Download Addresses…', accelerator: 'Shift+CmdOrCtrl+L', click: () => showDownloadPanel(w) },
    { label: 'Open Downloads Folder', click: () => shell.openPath(app.getPath('downloads')) },
    { label: 'Clear Finished Downloads', enabled: mine.some((d) => !d.item), click: () => { downloads = downloads.filter((d) => d.ses !== w.ses || d.item); sendDownloads(); } },
  ]).popup({ window: w.win, x: Math.round(at?.x ?? 100), y: Math.round(at?.y ?? 80) });
}
// Download Addresses (⇧⌘L), like a download manager's link grabber: a panel under the toolbar takes one or more
// addresses, pasted from another browser, a chat or a text file, filled in from the clipboard when it holds some.
// Each http(s) address downloads in this window's session, so a private window's downloads stay private.
// The requests carry Bastion's cookies, not another browser's, so an address that needs that browser's sign-in fails here.
const DL_W = 380;
const DL_H = 236; // must fit ui/dl-address.html
const addressesIn = (text) => [...new Set(text.match(/https?:\/\/[^\s"'<>]+/gi) || [])];
async function showDownloadPanel(w) {
  const text = addressesIn(await clipboard.readText()).join('\n'); // Electron's clipboard reads are async
  if (!live(w)) return;
  hideOverlays(w);
  const [width] = w.win.getContentSize();
  w.win.contentView.addChildView(w.dlView);
  w.dlView.setBounds({ x: Math.max(8, Math.round((width - DL_W) / 2)), y: uiTop() - 4, width: DL_W, height: DL_H });
  w.dlView.webContents.send('edit', { text });
  w.dlView.setVisible(true);
  w.dlView.webContents.focus();
}
function downloadAddresses(w, text) {
  if (!live(w)) return;
  const addresses = addressesIn(text);
  if (!addresses.length) return showToast(w, 'No download addresses found');
  if (addresses.length > 5 && !ask(w, `Download ${addresses.length} addresses?`, addresses.slice(0, 5).join('\n') + '\n…', 'Download')) return;
  for (const u of addresses) w.ses.downloadURL(u);
  showToast(w, addresses.length === 1 ? 'Downloading 1 address' : `Downloading ${addresses.length} addresses`);
}
function resumeDownload(d) {
  if (d.state !== 'interrupted' || !d.dl?.canResume()) return;
  d.item = d.dl;
  d.state = 'progressing';
  d.dl.resume();
  sendDownloads();
}
// Resume from Copied Address: a failed download (its address expired, say) carries on from the bytes already in its file,
// fetched from a new address for the same file. The server is asked for the rest only if the file is unchanged
// (its ETag / Last-Modified); a different file, or a server that can't send part of one, starts over from zero.
const resuming = new Map(); // path -> download entry, until will-download picks the new item up
const copiedAddress = async () => { const t = (await clipboard.readText()).trim(); return /^https?:\/\/\S+$/i.test(t) ? t : ''; };
function resumeFromAddress(d, url) {
  const old = d.dl;
  if (d.state !== 'interrupted' || !old || !fs.existsSync(d.path)) return;
  resuming.set(d.path, d);
  d.ses.createInterruptedDownload({
    path: d.path, urlChain: [url], offset: fs.statSync(d.path).size, length: d.total || 0,
    lastModified: old.getLastModifiedTime(), eTag: old.getETag(), startTime: old.getStartTime(),
  });
}
// After sleep the network takes a moment to come back; then pick up whatever sleep cut off (tried twice).
function resumeAfterWake() {
  for (const delay of [5000, 20000]) setTimeout(() => downloads.forEach(resumeDownload), delay);
}

// Keyboard: under the download button if it shows, else at the right of the toolbar.
async function showActiveDownloadsMenu(w) {
  if (!live(w)) return;
  const r = await w.win.webContents.executeJavaScript("(() => { const b = document.getElementById('downloads-btn'); if (!b || b.hidden) return null; const r = b.getBoundingClientRect(); return [r.left, r.bottom + 4]; })()").catch(() => null);
  const [width] = w.win.getContentSize();
  if (live(w)) showDownloadsMenu(w, r ? { x: r[0], y: r[1] } : { x: width - 220, y: uiTop() - 4 });
}

// ---------- private & Tor windows ----------
// Private windows share one in-memory session ('bastion-private', no "persist:"), Tor windows another ('bastion-tor') that
// goes through a tor process Bastion runs. Neither records history, closed tabs/windows, favicons or session restore,
// and each session's cookies, cache and storage are wiped when its last window closes.
const isPrivate = (w) => w.kind !== 'normal';
function sessionFor(kind) {
  if (kind === 'normal') return watchFullscreen(ses);
  const s = watchFullscreen(session.fromPartition(kind === 'tor' ? 'bastion-tor' : 'bastion-private'));
  watchDownloads(s);
  if (!watchedPw.has(s)) { watchedPw.add(s); watchPasswords(s); }
  if (shields && !shieldedSessions.has(s)) { shieldSession(s); shieldedSessions.add(s); }
  servePlayer(s);
  return s;
}
// A page asks for fullscreen just before the window would go fullscreen (enter-html-full-screen comes later): cover the
// tabs now, and on macOS make the window non-fullscreenable for the moment, so Electron keeps the page fullscreen inside the
// window (Esc still works) and coverScreen fills the screen instead. A window already in macOS fullscreen stays as it is.
// Site permissions, like Chrome: harmless ones are granted, the ones that reach your camera, microphone, location, clipboard,
// screen or other apps are asked for in a prompt (the answer kept for that site until Bastion quits, or until a private
// session ends), and the rest are refused. Tor windows refuse those too, without asking: they'd identify you.
const SITE_ALLOW = new Set(['fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-sanitized-write', 'mediaKeySystem', 'speaker-selection']);
const SITE_ASK = {
  media: (d) => [d.mediaTypes?.includes('video') && 'your camera', d.mediaTypes?.includes('audio') && 'your microphone'].filter(Boolean).join(' and ') || 'your camera and microphone',
  geolocation: () => 'your location',
  notifications: () => 'show notifications',
  'clipboard-read': () => 'see what you copy (read the clipboard)',
  'display-capture': () => 'share your screen',
  midiSysex: () => 'control your MIDI devices',
  openExternal: (d) => `open ${d.externalURL ? `“${String(d.externalURL).split(':')[0]}:” links in another app` : 'another app'}`,
};
const siteAnswers = new WeakMap(); // session -> Map(`${origin} ${permission}` -> true | false | Promise while asking)
const answersOf = (s) => siteAnswers.get(s) || siteAnswers.set(s, new Map()).get(s);
// shortcut: a media answer covers camera and microphone together; ask per device if sites need finer control.
function askSite(s, wc, permission, details) {
  const t = tabOf(wc.id);
  const origin = originOf(details.requestingUrl || wc.getURL());
  if (!t || !origin || t.w.kind === 'tor') return Promise.resolve(false);
  const key = `${origin} ${permission}`, answers = answersOf(s);
  if (answers.has(key)) return Promise.resolve(answers.get(key));
  const asking = dialog.showMessageBox(t.w.win, { type: 'question', message: `Allow ${hostLabel(origin)} to ${SITE_ASK[permission](details)}?`,
    buttons: ['Allow', 'Don’t Allow'], defaultId: 1, cancelId: 1 }).then(({ response }) => response === 0, () => false)
    .then((ok) => { answers.set(key, ok); return ok; });
  answers.set(key, asking); // a second request while the prompt is up waits for the same answer
  return asking;
}
const fullscreenWatched = new WeakSet();
function watchFullscreen(s) {
  if (fullscreenWatched.has(s)) return s;
  fullscreenWatched.add(s);
  s.setPermissionRequestHandler((wc, permission, cb, details) => {
    const t = permission === 'fullscreen' && tabOf(wc.id);
    if (t) {
      if (process.platform === 'darwin' && !t.w.win.isFullScreen() && !t.w.htmlFull) { t.w.videoCover = true; t.w.win.setFullScreenable(false); }
      startHtmlFull(t.w, wc.id);
      setTimeout(() => { if (t.w.htmlFull === wc.id && !t.w.htmlEntered) endHtmlFull(t.w); }, 2000); // asked but never went fullscreen
    }
    if (SITE_ALLOW.has(permission)) return cb(true);
    if (!SITE_ASK[permission]) return cb(false);
    askSite(s, wc, permission, details || {}).then(cb);
  });
  // What pages see when they check first (Notification.permission, navigator.permissions): only what's really granted.
  s.setPermissionCheckHandler((wc, permission, origin) => {
    if (SITE_ALLOW.has(permission)) return true;
    if (!SITE_ASK[permission] || !wc) return false;
    return answersOf(s).get(`${originOf(origin) || origin} ${permission}`) === true;
  });
  return s;
}
const shieldedSessions = new Set();
// enableBlockingInSession can only be used once: it also registers app-wide IPC handlers, which already serve every
// session. So for these sessions add just its per-session parts: the cosmetic-filter preload and the request hooks.
function shieldSession(s) {
  s.registerPreloadScript({ type: 'frame', filePath: require.resolve('@ghostery/adblocker-electron-preload') });
  s.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (d, cb) => shields.onHeadersReceived(d, cb));
  shieldExtras(s);
}
// Guard's own parts, beyond the engine: cookie stripping on requests, and the in-page protections (ui/shields.js).
function shieldExtras(s) {
  hookRequests(s); // replaces the engine's own request hook with one that also opens Bastion Player
  s.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'ui', 'shields.js') });
}

// ⌥⇧⌘W / ⌃⇧⌘W / ⌃⌥⇧⌘W / ⌃⌥⌘W: close every private, Tor, private and Tor, or normal
// window; the last private or Tor window to close wipes that session (and stops tor).
// With only normal windows open, closing them all quits, so quit outright: the
// session is kept and they come back on the next launch.
function closeNormalWindows() {
  if ([...windows].every((w) => !isPrivate(w))) return app.quit();
  closeWindowsOf('normal');
}
// One at a time, like closing them by hand: each 'close' handler sees the windows that are
// really still open, so the last normal window goes to the session, not Reopen Closed Window.
// ⌃⌘W: close every window by hand, private and Tor first, so the last normal window is
// the one kept for the next launch and the others go to Reopen Closed Window. Bastion
// quits after the last one, like closing them all yourself (⌘Q keeps them all instead).
async function closeAllWindows() {
  await closeWindowsOf('private', 'tor');
  await closeWindowsOf('normal');
}

async function closeWindowsOf(...kinds) {
  for (const w of [...windows]) {
    if (!live(w) || !kinds.includes(w.kind)) continue;
    await new Promise((done) => { w.win.once('closed', done); w.win.close(); });
  }
}

function endPrivate(kind) {
  const s = sessionFor(kind);
  for (const d of downloads) if (d.ses === s) d.item?.cancel(); // like Chrome: a private download stops with its windows
  downloads = downloads.filter((d) => d.ses !== s);
  closePopupsOf(s);
  s.clearStorageData().catch(() => {});
  s.clearCache().catch(() => {});
  s.clearAuthCache().catch(() => {});
  siteAnswers.delete(s); // its permission answers go with it
  if (![...windows].some(isPrivate)) { privateAllow.clear(); privateSites.clear(); }
  if (kind === 'tor') stopTor();
}

// A private tab's icon is fetched through its own session (Tor for Tor windows) and kept only in memory,
// so the UI never loads it from the site itself.
async function privateFavicon(tab, iconUrl) {
  const pageUrl = tab.view.webContents.getURL();
  let data = iconUrl?.startsWith('data:image/') ? iconUrl : '';
  if (!data && /^https?:/.test(iconUrl || '')) {
    try {
      const res = await tab.w.ses.fetch(iconUrl);
      const type = (res.headers.get('content-type') || '').split(';')[0];
      if (res.ok && type.startsWith('image/')) data = `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString('base64')}`;
    } catch {}
  }
  if (tab.view.webContents.isDestroyed() || tab.view.webContents.getURL() !== pageUrl || data.length > 64e3) return;
  tab.favicon = data;
  sendState(tab.w);
}

// tor: { proc, port, progress (0-100), failed } while it runs. Bastion starts it for the first Tor window and stops it
// with the last one (and on quit). Its data folder only holds Tor's network cache, not browsing data.
let tor = null;
const TOR_PATHS = ['/opt/homebrew/bin/tor', '/usr/local/bin/tor'];
const torBinary = () => [...TOR_PATHS, ...(process.env.PATH || '').split(':').map((d) => path.join(d, 'tor'))].find((p) => p && fs.existsSync(p));
const torStatus = () => (!tor ? 'Tor is not running' : tor.failed ? 'Tor failed to start'
  : tor.progress >= 100 ? 'Connected to Tor'
  : tor.stuck ? `Can’t reach Tor (${tor.progress}%): this network may block it` // tor keeps retrying
  : `Connecting to Tor… ${tor.progress}%`);
const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
});

function torChanged() {
  for (const w of windows) {
    if (w.kind !== 'tor' || !live(w)) continue;
    sendState(w);
    for (const t of w.tabs.values()) if (isNewTab(t.view.webContents.getURL())) t.view.webContents.executeJavaScript(`setTor(${JSON.stringify(torStatus())})`).catch(() => {});
  }
}

let torStarting = null; // two quick ⌥⇧⌘N presses share one start
function startTor() {
  if (tor) return Promise.resolve(tor);
  return (torStarting ||= launchTor().finally(() => { torStarting = null; }));
}
async function launchTor() {
  const bin = torBinary();
  if (!bin) return null;
  const port = await freePort();
  const dir = dataFile('tor');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const proc = spawn(bin, [
    '--SocksPort', `127.0.0.1:${port}`,
    '--DataDirectory', dir,
    '--ClientOnly', '1',
    '--__OwningControllerProcess', String(process.pid), // tor exits by itself if Bastion crashes
    '--Log', 'notice stdout',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const t = { proc, port, progress: 0, failed: false, stuck: false };
  tor = t;
  let buf = '';
  proc.stdout.on('data', (d) => {
    buf += d;
    for (let n; (n = buf.indexOf('\n')) >= 0; buf = buf.slice(n + 1)) {
      const line = buf.slice(0, n);
      const m = /Bootstrapped (\d+)%/.exec(line);
      if (tor !== t) continue;
      if (m) { t.progress = Number(m[1]); t.stuck = false; torChanged(); }
      else if (/Problem bootstrapping/.test(line) && !t.stuck) { t.stuck = true; torChanged(); }
    }
  });
  proc.on('error', () => { t.failed = true; torChanged(); });
  proc.on('exit', () => { if (tor === t) { t.failed = t.progress < 100 || !quitting; torChanged(); tor = null; } });
  // Every request from Tor windows goes through tor's SOCKS port (host names are resolved by Tor too), localhost included.
  await sessionFor('tor').setProxy({ proxyRules: `socks5://127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' });
  return t;
}

function stopTor() {
  if (!tor) return;
  const { proc } = tor;
  tor = null;
  proc.kill();
}

// ⌥⇧⌘N. The proxy is in place before the window exists, so a Tor window never sends anything outside Tor.
async function openTorWindow(from) {
  if (!torBinary()) {
    dialog.showMessageBox(live(from) ? from.win : undefined, { type: 'info', message: 'Tor isn’t installed', detail: 'Tor windows need the tor program. Install it with Homebrew:\n\nbrew install tor\n\nthen try again.', buttons: ['OK'] });
    return;
  }
  try { await startTor(); } catch (e) { console.error('Tor failed to start:', e); return; }
  createWindow(besides(from), false, 'tor');
}

// ⇧⌘U (as in Tor Browser): close every Tor window, wipe the Tor session, restart tor (all new circuits) and open a
// fresh Tor window where the old one was. The new window opens before the old ones close, so the app doesn't quit.
async function newTorIdentity(from) {
  const old = [...windows].filter((w) => w.kind === 'tor' && live(w));
  if (!old.length) return;
  const here = live(from) && from.kind === 'tor' ? from : old[0];
  if (!ask(here, 'New Tor identity?', 'All Tor windows and tabs will close, their cookies and site data will be wiped, and Tor will reconnect with new circuits.', 'New Identity')) return;
  const bounds = here.win.getBounds();
  for (const w of old) { // stop their pages first, so nothing can set cookies again after the wipe
    w.win.hide();
    for (const t of w.tabs.values()) t.view.webContents.close();
    w.tabs.clear();
  }
  stopTor();
  const s = sessionFor('tor');
  closePopupsOf(s);
  await Promise.all([s.clearStorageData(), s.clearCache(), s.clearAuthCache(), s.closeAllConnections()].map((p) => p.catch(() => {})));
  try { await startTor(); } catch (e) { console.error('Tor failed to start:', e); }
  createWindow({ bounds }, false, 'tor');
  for (const w of old) w.win.close();
}

// Clicking the Private / Tor badge: Tor windows get their status and New Tor Identity,
// private windows a reminder and the private window commands.
function showModeMenu(w, at) {
  if (!live(w) || !isPrivate(w)) return;
  Menu.buildFromTemplate(w.kind === 'tor' ? [
    { label: torStatus(), enabled: false },
    { type: 'separator' },
    { label: 'New Tor Identity', accelerator: 'Shift+CmdOrCtrl+U', click: () => newTorIdentity(w) },
    { type: 'separator' },
    { label: 'Close All Tor Windows', accelerator: 'Ctrl+Shift+CmdOrCtrl+W', click: () => closeWindowsOf('tor') },
  ] : [
    { label: 'Private window: nothing is kept', enabled: false },
    { type: 'separator' },
    { label: 'New Private Window', accelerator: 'Shift+CmdOrCtrl+N', click: () => createWindow(besides(w), false, 'private') },
    { label: 'New Private Window with Tor', accelerator: 'Alt+Shift+CmdOrCtrl+N', click: () => openTorWindow(w) },
    { type: 'separator' },
    { label: 'Close All Private Windows', accelerator: 'Alt+Shift+CmdOrCtrl+W', click: () => closeWindowsOf('private') },
  ]).popup({ window: w.win, x: Math.round(at?.x ?? 100), y: Math.round(at?.y ?? 80) });
}

// ---------- profiles: switching, adding, editing, deleting (see the top of this file) ----------
// Opening another profile starts its process, or (single-instance lock) has its running process open a window.
function openProfile(id, from) {
  if (id === PROFILE) return createWindow(besides(from));
  // shortcut: each open profile is its own process, so it gets its own Dock icon; one process for all would mean per-profile state everywhere
  const args = [...(process.defaultApp ? [app.getAppPath()] : []), ...process.argv.filter((a) => a.startsWith('--user-data-dir=')), `--profile=${id}`];
  spawn(process.execPath, args, { detached: true, stdio: 'ignore' }).unref();
}
function addProfile(from) {
  const list = profiles();
  let n = list.length + 1;
  while (list.some((p) => p.name === `Person ${n}`)) n++;
  const used = new Set(list.map((p) => p.color));
  const id = Date.now().toString(36);
  saveProfiles([...list, { id, name: `Person ${n}`, color: Object.values(PROFILE_COLORS).find((c) => !used.has(c)) || PROFILE_COLORS.Grey }]);
  buildMenu();
  openProfile(id, from);
}
// A running profile's process holds Chromium's SingletonLock link in its folder, pointing at "<host>-<pid>".
function profileRunning(id) {
  try { process.kill(+fs.readlinkSync(path.join(profileDir(id), 'SingletonLock')).split('-').pop(), 0); return true; } catch { return false; }
}
function deleteProfile(id, w) {
  const p = profiles().find((x) => x.id === id);
  if (!p || id === 'default' || id === PROFILE || !live(w)) return;
  if (profileRunning(id)) return dialog.showMessageBox(w.win, { message: `${p.name} is open`, detail: 'Close its windows, then delete it.' });
  if (!ask(w, `Delete ${p.name}?`, 'Its history, bookmarks, passwords, cookies and settings are removed from this Mac. This can’t be undone.', 'Delete')) return;
  saveProfiles(profiles().filter((x) => x.id !== id));
  fs.rm(profileDir(id), { recursive: true, force: true }, () => {});
  buildMenu();
}
function showProfileEditor(w) {
  if (!live(w)) return;
  const p = thisProfile();
  hideOverlays(w);
  const [width] = w.win.getContentSize();
  w.win.contentView.addChildView(w.editView);
  w.editView.setBounds({ x: Math.max(8, width - EDIT_W - 8), y: uiTop() - 4, width: EDIT_W, height: EDIT_H });
  w.editView.webContents.send('edit', { profile: true, title: p.name, folder: p.color, tree: Object.entries(PROFILE_COLORS).map(([name, id]) => ({ name, id, depth: 0 })) });
  w.editView.setVisible(true);
  w.editView.webContents.focus();
}
function profileItems(getW) {
  const list = profiles();
  const others = list.filter((p) => p.id !== 'default' && p.id !== PROFILE);
  return [
    ...list.map((p) => ({ label: p.name, type: 'checkbox', checked: p.id === PROFILE, click: () => { buildMenu(); openProfile(p.id, getW()); } })),
    { type: 'separator' },
    { label: 'Edit Profile…', click: () => showProfileEditor(getW()) },
    { label: 'Add Profile', click: () => addProfile(getW()) },
    { label: 'Delete Profile', submenu: others.length ? others.map((p) => ({ label: `${p.name}…`, click: () => deleteProfile(p.id, getW()) })) : [{ label: 'No other profiles', enabled: false }] },
  ];
}
// Links and files from other apps (macOS sends these to the default browser), possibly before the first window exists.
let pendingOpens = [];
const whenWindows = (open) => (pendingOpens ? pendingOpens.push(open) : open());
function frontWindow() {
  const w = [...windows].find((x) => live(x) && x.kind === 'normal') || createWindow({ tabs: [] }, true);
  w.win.show();
  w.win.focus();
  return w;
}
const openExternal = (url) => whenWindows(() => createTab(frontWindow(), url));
app.on('open-url', (e, url) => { e.preventDefault(); if (/^https?:/i.test(url)) openExternal(url); });
app.on('open-file', (e, file) => { e.preventDefault(); if (/\.webarchive$/i.test(file)) openWebarchive(file); else openExternal(pathToFileURL(file).href); });

// Chromium can't read Safari's .webarchive. Show its main page from a copy in Archives/, with the page's original address
// as the base so links work. The images, styles and fonts saved in the archive go in <page>.json beside it, and the tab
// answers its requests for them from there (serveArchive), so the page works offline, also after a restart.
// The copy keeps its own file: origin, so the archive's scripts can't act as the site it was saved from.
const ARCHIVES = path.join(app.getPath('userData'), 'Archives');
function openWebarchive(file) {
  whenWindows(() => {
    let page;
    try {
      const xml = execFileSync('plutil', ['-convert', 'xml1', '-o', '-', file], { encoding: 'utf8', maxBuffer: 2 ** 31 - 1 });
      const text = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
      const field = (d, key, type) => { const m = d.match(new RegExp(`<key>${key}</key>\\s*<${type}>([^<]*)</${type}>`)); return m && (type === 'data' ? m[1].replace(/\s+/g, '') : text(m[1])); };
      // Each saved file is a flat <dict>, also those of frames (WebSubframeArchives, which hold their own page and files).
      const files = [...xml.matchAll(/<dict>((?:(?!<dict>)[\s\S])*?)<\/dict>/g)].map(([, d]) => ({ url: field(d, 'WebResourceURL', 'string'), body: field(d, 'WebResourceData', 'data'),
        mime: field(d, 'WebResourceMIMEType', 'string') || 'application/octet-stream', encoding: field(d, 'WebResourceTextEncodingName', 'string') })).filter((f) => f.url && f.body);
      const mainUrl = execFileSync('plutil', ['-extract', 'WebMainResource.WebResourceURL', 'raw', '-o', '-', file], { encoding: 'utf8' }).trim();
      const main = files.find((f) => f.url === mainUrl) || files[0];
      if (!main) throw new Error('no main page');
      let html;
      try { html = new TextDecoder(main.encoding || 'utf-8').decode(Buffer.from(main.body, 'base64')); } catch { html = Buffer.from(main.body, 'base64').toString('utf8'); }
      if (/^https?:\/\//i.test(main.url)) {
        const base = `<base href="${main.url.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`;
        html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + base) : base + html; // after <head>, so a doctype stays first
      }
      fs.mkdirSync(ARCHIVES, { recursive: true });
      page = path.join(ARCHIVES, `${path.basename(file, path.extname(file)).replace(/[^\w.-]+/g, '_')}-${Date.now()}.html`);
      const saved = {};
      for (const f of files) if (f !== main && /^https?:\/\//i.test(f.url) && !saved[f.url]) saved[f.url] = { mime: f.encoding ? `${f.mime}; charset=${f.encoding}` : f.mime, body: f.body };
      // YouTube pages in the archive (a saved watch page, or one saved in a frame) name each video's title, channel and
      // length: kept as its YouTube info, so the stand-in player knows the length even if the archive is never opened online.
      for (const f of [main, ...files]) {
        if (!/html|javascript|json/i.test(f.mime)) continue;
        const t = Buffer.from(f.body, 'base64').toString('utf8');
        for (const m of t.matchAll(/"videoDetails":\{"videoId":"([\w-]{11})"/g)) {
          const near = t.slice(m.index, m.index + 20000); // title and length come first; the channel (author) after the picture
          const get = (k) => { const v = new RegExp(`"${k}":"((?:[^"\\\\]|\\\\.)*)"`).exec(near)?.[1]; try { return v && JSON.parse(`"${v}"`); } catch { return v; } };
          const seconds = get('lengthSeconds');
          if (seconds && !saved[`youtube:${m[1]}`]) saved[`youtube:${m[1]}`] = { title: String(get('title') || '').slice(0, 300), author: String(get('author') || '').slice(0, 100), seconds: +seconds };
        }
      }
      fs.writeFileSync(`${page}.json`, JSON.stringify(saved)); // before the page, so the tab finds it when the page loads
      fs.writeFileSync(page, html);
    } catch (e) {
      console.error('Could not read web archive:', file, e.message);
      return dialog.showMessageBox(frontWindow().win, { type: 'warning', message: `Bastion can't open “${path.basename(file)}”.`, detail: 'The web archive is damaged or in a format Bastion doesn’t read.' });
    }
    createTab(frontWindow(), pathToFileURL(page).href);
  });
}
// Every tab: while it shows an archive page, answer its requests for the archive's saved files (the debugger is attached
// in guardWorkers, which also attaches to frames from other sites); everything else goes to the network as usual.
// A saved frame page comes with the address of the site it was saved from, so it gets a sandbox (an opaque origin):
// an archive someone sends can't read or use that site's cookies and storage.
// Images, fonts and styles the archive lacks (Safari leaves out lazy-loaded images, and files a page fetched late) are
// added to <page>.json the first time the page loads them online, so they work offline from then on.
// Missing videos and audio are too big for that file: they're downloaded whole into <page>.files/ (keepMedia) and
// served back in pieces, as players ask for them (servePart).
// Streaming players (HLS, DASH) fetch their playlist and video pieces from script: the page's scripts and its GET
// requests from script are kept too, each piece as fetched (by address, and byte range if it asked for one), so the
// parts watched online play offline. Pieces fetched by POST or with per-visit addresses (YouTube) can't be replayed:
// offline, an embedded YouTube player is replaced by a box with the video's title and picture (kept while online,
// see keepYouTube) and a link to watch it on YouTube. "Lite" embeds only load that player when clicked, so the info for
// every YouTube video the page names is kept as soon as it opens online. Offline, other kinds of lite player get the
// box too: a link to the video opens it as a page (offlineYouTube), and YouTube's player script is replaced by a
// stand-in (youTubeStandIn) whose players are embedded players, which get the box as above.
function serveArchive(tab) {
  const wc = tab.view.webContents, dbg = wc.debugger;
  let saved = null, sidecar = null;
  let shown = null; // `saved` of the page on screen: a navigation away has already cleared `saved` by will-navigate
  tab.archive = () => shown; // for offlineYouTube
  wc.on('did-navigate', () => { shown = saved; });
  wc.on('will-navigate', (e, url) => { const box = offlineYouTube(tab, url); if (box) { e.preventDefault(); wc.loadURL(box); } });
  const writes = new Map(); // sidecar -> its pending write
  const keeping = new Set(); // media being downloaded
  const remember = (into, file, url, entry) => {
    into[url] = entry;
    if (!writes.has(file)) writes.set(file, setTimeout(() => { writes.delete(file); fs.writeFile(`${file}.json`, JSON.stringify(into), () => {}); }, 1000)); // one write per burst
  };
  const keepYouTubeInfo = (into, file, id) => {
    const key = `youtube:${id}`;
    const had = into[key];
    // Fetch again with no length or picture yet (kept offline, older info, fetch failed, read from the archive), and for
    // a live stream (length 0): once it has ended, YouTube gives its real length. Info still missing something is asked
    // for again at most hourly. Info kept by an older Bastion (before v 2, which also reads the title from the watch page)
    // is asked for again at once.
    if ((had && had.v === 2 && ((had.seconds && had.thumb) || Date.now() - (had.checked || 0) < 3600e3)) || keeping.has(key)) return;
    keeping.add(key);
    keepYouTube(tab.w.ses, id).then((entry) => entry && remember(into, file, key, { ...entry, seconds: entry.seconds ?? had?.seconds ?? null, checked: Date.now(), v: 2 }), () => {}).finally(() => keeping.delete(key));
  };
  const FETCH = { patterns: [{ urlPattern: '*' }, ...['Image', 'Font', 'Stylesheet', 'Script', 'XHR', 'Fetch'].map((resourceType) => ({ urlPattern: '*', resourceType, requestStage: 'Response' }))] };
  const header = (list, name) => (Array.isArray(list) ? list.map((h) => [h.name, h.value]) : Object.entries(list || {})).find(([k]) => k.toLowerCase() === name)?.[1];
  const keyOf = (req) => { const range = header(req.headers, 'range'); return range ? `${req.url}#${range}` : req.url; };
  dbg.on('message', async (_, method, p, sessionId) => {
    if (method === 'Target.attachedToTarget' && saved && p.targetInfo.type === 'iframe') return void dbg.sendCommand('Fetch.enable', FETCH, p.sessionId).catch(() => {});
    if (method !== 'Fetch.requestPaused') return;
    const sid = sessionId || undefined; // the page's own target comes with an empty id
    if (p.responseStatusCode !== undefined) { // an image, font, style, script or script's fetch from the web, paused before the page gets it
      const into = saved, file = sidecar, url = p.request.url, status = p.responseStatusCode;
      const key = status === 206 ? keyOf(p.request) : url;
      const type = header(p.responseHeaders, 'content-type') || 'application/octet-stream';
      const fits = p.resourceType !== 'Image' || /^image\//i.test(type); // not an error page served in an image's place
      if (into && (status === 200 || status === 206) && p.request.method === 'GET' && /^https?:/i.test(url) && fits && !into[key]) {
        const r = await dbg.sendCommand('Fetch.getResponseBody', { requestId: p.requestId }, sid).catch(() => null);
        const body = r && (r.base64Encoded ? r.body : Buffer.from(r.body).toString('base64'));
        const entry = { mime: type, ...(status === 206 && { status, range: header(p.responseHeaders, 'content-range') }) };
        if (body && body.length > 256e3 && body.length < 300e6) { // a video piece: its own file, not in the .json
          const name = require('crypto').createHash('sha1').update(key).digest('hex');
          try {
            fs.mkdirSync(`${file}.files`, { recursive: true });
            fs.writeFileSync(path.join(`${file}.files`, name), Buffer.from(body, 'base64'));
            remember(into, file, key, { ...entry, file: name, whole: true });
          } catch {}
        } else if (body) remember(into, file, key, { ...entry, body });
      }
      return void dbg.sendCommand('Fetch.continueResponse', { requestId: p.requestId }, sid).catch(() => dbg.sendCommand('Fetch.continueRequest', { requestId: p.requestId }, sid).catch(() => {}));
    }
    if (saved && !electronNet.isOnline() && /^https:\/\/www\.youtube\.com\/(iframe|player)_api\b/.test(p.request.url)) return void dbg.sendCommand('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'text/javascript' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: Buffer.from(youTubeStandIn(saved)).toString('base64') }, sid).catch(() => {});
    const yt = p.resourceType === 'Document' && /^https:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([\w-]{11})/.exec(p.request.url);
    if (yt && saved) {
      const id = yt[1], key = `youtube:${id}`, into = saved, file = sidecar;
      if (!electronNet.isOnline()) return void dbg.sendCommand('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, body: Buffer.from(youTubeBox(id, boxInfo(saved, id))).toString('base64'),
        responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }, { name: 'Content-Security-Policy', value: 'sandbox allow-popups allow-popups-to-escape-sandbox' }] }, sid).catch(() => {});
      keepYouTubeInfo(into, file, id);
    }
    const f = saved?.[keyOf(p.request)] || saved?.[p.request.url];
    if (f?.file && !f.whole) {
      let part = null;
      try { part = servePart(`${sidecar}.files`, f, p.request.headers); } catch {} // file gone: try the web
      return void dbg.sendCommand(part ? 'Fetch.fulfillRequest' : 'Fetch.continueRequest', { requestId: p.requestId, ...part }, sid).catch(() => {});
    }
    let body = f?.body;
    if (f?.whole) try { body = fs.readFileSync(path.join(`${sidecar}.files`, f.file)).toString('base64'); } catch { body = null; } // file gone: try the web
    const url = p.request.url, into = saved, file = sidecar;
    if (!f && into && p.resourceType === 'Media' && p.request.method === 'GET' && /^https?:/i.test(url) && !keeping.has(url)) {
      keeping.add(url);
      keepMedia(tab.w.ses, url, `${file}.files`).then((entry) => entry && remember(into, file, url, entry), () => {}).finally(() => keeping.delete(url));
    }
    const headers = body != null && [{ name: 'Content-Type', value: f.mime }, { name: 'Access-Control-Allow-Origin', value: '*' }, ...(f.range ? [{ name: 'Content-Range', value: f.range }] : []),
      ...(/^(text\/html|application\/xhtml|image\/svg)/i.test(f.mime) ? [{ name: 'Content-Security-Policy', value: 'sandbox allow-scripts allow-forms allow-popups' }] : [])];
    dbg.sendCommand(headers ? 'Fetch.fulfillRequest' : 'Fetch.continueRequest', headers ? { requestId: p.requestId, responseCode: f.status || 200, responseHeaders: headers, body } : { requestId: p.requestId }, sid).catch(() => {});
  });
  wc.on('did-start-navigation', (d) => {
    if (!d.isMainFrame || d.isSameDocument) return;
    let file = null;
    try { file = d.url.startsWith('file:') && fileURLToPath(d.url); } catch {}
    const was = saved;
    saved = null;
    if (file && path.dirname(file) === ARCHIVES) try { saved = JSON.parse(fs.readFileSync(`${file}.json`, 'utf8')); sidecar = file; } catch {}
    if (saved && !was) dbg.sendCommand('Fetch.enable', FETCH).catch(() => {});
    if (saved && electronNet.isOnline()) {
      let html = '';
      try { html = fs.readFileSync(file, 'utf8'); } catch {}
      const ids = new Set([...html.matchAll(/(?:youtube(?:-nocookie)?\.com\/(?:embed\/|watch\?v=|shorts\/)|youtu\.be\/|ytimg\.com\/vi(?:_webp)?\/|(?:video-?id|data-youtube-id|data-yt-id)["']?\s*[:=]\s*["']?)([\w-]{11})(?![\w-])/gi)].map((m) => m[1]));
      for (const id of [...ids].slice(0, 30)) keepYouTubeInfo(saved, file, id);
    }
    if (!saved && was) dbg.sendCommand('Fetch.disable').catch(() => {});
  });
}
// A YouTube video's title and picture, from YouTube's public oEmbed address.
async function keepYouTube(ses, id) {
  // Without the user's cookies: YouTube needn't learn which archived videos they open.
  const info = await (await ses.fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`, { credentials: 'omit' })).json().catch(() => ({}));
  const pic = info.thumbnail_url && await ses.fetch(info.thumbnail_url, { credentials: 'omit' }).catch(() => null);
  // The length isn't in oEmbed; the watch page has it (0: live). SOCS=CAI is YouTube's "reject all" consent answer, so
  // the page comes instead of a consent page. null: unknown, so the next online visit tries again.
  const page = await ses.fetch(`https://www.youtube.com/watch?v=${id}&hl=en`, { headers: { Cookie: 'SOCS=CAI' }, credentials: 'omit' }).then((r) => r.text()).catch(() => '');
  const found = /"lengthSeconds":"(\d+)"/.exec(page);
  const seconds = found ? +found[1] : null;
  // oEmbed has no title for some ended streams: the watch page's own then.
  const at = page.indexOf(`"videoDetails":{"videoId":"${id}"`);
  const text = (k) => { const m = at >= 0 && new RegExp(`"${k}":"((?:[^"\\\\]|\\\\.)*)"`).exec(page.slice(at, at + 20000)); try { return m && JSON.parse(`"${m[1]}"`); } catch { return null; } };
  return { title: String(info.title || text('title') || '').slice(0, 300), author: String(info.author_name || text('author') || '').slice(0, 100), seconds,
    ...(pic?.ok && { mime: pic.headers.get('content-type') || 'image/jpeg', thumb: Buffer.from(await pic.arrayBuffer()).toString('base64') }) };
}
// Offline, from an archive page: a link to a YouTube video opens the offline box as a page instead (a file beside the archives).
function offlineYouTube(tab, url) {
  const saved = tab.archive?.();
  const id = saved && /^https:\/\/(?:(?:www\.|m\.)?youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/.exec(url)?.[1];
  if (!id || electronNet.isOnline()) return null;
  const page = path.join(ARCHIVES, `youtube-${id}.html`);
  try { fs.writeFileSync(page, youTubeBox(id, boxInfo(saved, id))); } catch { return null; }
  return pathToFileURL(page).href;
}
// Offline stand-in for YouTube's player script (www.youtube.com/iframe_api): each YT.Player becomes an embedded player
// (which shows the offline box). Nothing can play, but the player behaves as the real one would, so a page's own
// controls still work: play/pause/stop change getPlayerState() and fire onStateChange, and while "playing" the time
// advances up to the video's length (kept with the archive's YouTube info), where it ends.
function youTubeStandIn(saved = {}) {
  const kept = Object.entries(saved).filter(([k, v]) => k.startsWith('youtube:') && v && typeof v.seconds === 'number');
  const lengths = Object.fromEntries(kept.filter(([, v]) => v.seconds).map(([k, v]) => [k.slice(8), v.seconds]));
  const live = kept.filter(([, v]) => v.seconds === 0).map(([k]) => k.slice(8)); // YouTube gives live streams a length of 0
  return `(() => {
  const LENGTHS = ${JSON.stringify(lengths)}, LIVE = ${JSON.stringify(live)};
  const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const S = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
  window.YT = { loaded: 1, PlayerState: S, ready: (f) => f(),
    Player: function (el, o = {}) {
      let f = typeof el === 'string' ? document.getElementById(el) : el;
      const embed = (id) => 'https://www.youtube.com/embed/' + encodeURIComponent(id || '');
      if (f && f.tagName !== 'IFRAME') {
        const frame = document.createElement('iframe');
        frame.src = embed(o.videoId);
        frame.width = o.width || 640;
        frame.height = o.height || 360;
        frame.style.border = '0';
        f.replaceWith(frame);
        f = frame;
      }
      let state = S.UNSTARTED, muted = false, volume = 100, id = o.videoId || (/embed\\/([\\w-]{11})/.exec(f && f.src) || [])[1] || '';
      let at = 0, since = null, end = null, rate = 1; // time is at + rate × seconds since \`since\` while playing
      const length = () => LENGTHS[id] || 0;
      const time = () => (since === null ? at : Math.min(at + rate * (performance.now() - since) / 1000, length() || Infinity));
      const listeners = {};
      const player = {};
      const emit = (name, data) => {
        const e = { target: player, data };
        const own = o.events && o.events[name];
        if (typeof own === 'function') own(e);
        for (const l of listeners[name] || []) (typeof l === 'function' ? l : window[l])?.(e);
      };
      const clock = () => { // start or stop time with the state
        clearTimeout(end);
        if (since !== null) { at = time(); since = null; }
        if (state !== S.PLAYING) return;
        if (length() && at >= length()) at = 0; // playing again after the end starts over
        since = performance.now();
        if (length()) end = setTimeout(() => { at = length(); since = null; to(S.ENDED); }, (length() - at) * 1000 / rate);
      };
      const to = (s) => { if (state === s) return; state = s; clock(); emit('onStateChange', s); };
      const load = (v, start, cue) => {
        const vid = typeof v === 'object' ? v.videoId : v;
        if (vid) { id = vid; f.src = embed(vid); }
        at = Math.max(0, +(typeof v === 'object' ? v.startSeconds : start) || 0);
        since = null;
        state = null; // so the next state always fires
        to(cue ? S.CUED : S.PLAYING);
      };
      Object.assign(player, {
        playVideo: () => to(S.PLAYING), pauseVideo: () => { if (state === S.PLAYING || state === S.BUFFERING) to(S.PAUSED); },
        stopVideo: () => { since = null; at = 0; to(S.CUED); },
        seekTo: (t) => { at = Math.min(Math.max(0, +t || 0), length() || Infinity); if (since !== null) since = performance.now(); clock(); },
        getCurrentTime: time, getDuration: () => (LIVE.includes(id) ? time() : length()), getPlayerState: () => state, // live: time watched so far, as the real player gives
        getPlaybackRate: () => rate, getAvailablePlaybackRates: () => RATES,
        setPlaybackRate: (r) => { // nearest rate YouTube offers, as the real player does
          const next = RATES.reduce((a, b) => (Math.abs(b - r) < Math.abs(a - r) ? b : a));
          if (next === rate) return;
          clock(); rate = next; clock(); // re-time from now at the new rate
          emit('onPlaybackRateChange', rate);
        },
        loadVideoById: (v, t) => load(v, t, false), cueVideoById: (v, t) => load(v, t, true), getVideoData: () => ({ video_id: id, title: '', author: '' }),
        getVideoUrl: () => 'https://www.youtube.com/watch?v=' + id, getVideoLoadedFraction: () => 0,
        mute: () => { muted = true; }, unMute: () => { muted = false; }, isMuted: () => muted, setVolume: (v) => { volume = v; }, getVolume: () => volume,
        setSize: (w, h) => { f.width = w; f.height = h; }, getIframe: () => f, destroy: () => { clearTimeout(end); f && f.remove(); },
        addEventListener: (name, l) => { (listeners[name] ||= []).push(l); }, removeEventListener: (name, l) => { listeners[name] = (listeners[name] || []).filter((x) => x !== l); },
      });
      setTimeout(() => { emit('onReady'); if (o.playerVars && o.playerVars.autoplay) player.playVideo(); });
      return player;
    } };
  setTimeout(() => window.onYouTubeIframeAPIReady && window.onYouTubeIframeAPIReady());
})();`;
}
// What an embedded YouTube player shows offline.
// A video's kept YouTube info for its offline box. With no picture kept with it, a picture of the video the archive
// itself holds (a lite player's, or one the page showed online) is used: the largest one.
// shortcut: pictures over 256 KB (kept in <page>.files) aren't looked at; thumbnails are far smaller.
function boxInfo(saved, id) {
  const info = saved[`youtube:${id}`] || {};
  if (info.thumb) return info;
  const pic = Object.entries(saved).filter(([url, f]) => f?.body && /^image\//i.test(f.mime || '') && url.startsWith('https://')
    && new RegExp(`^https://(?:i\\d?\\.ytimg\\.com|img\\.youtube\\.com)/vi(?:_webp)?/${id}/`).test(url)).sort(([, a], [, b]) => b.body.length - a.body.length)[0];
  return pic ? { ...info, mime: pic[1].mime, thumb: pic[1].body } : info;
}
function youTubeBox(id, info = {}) {
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // No picture (YouTube has none for some ended streams, or it couldn't be kept): a stand-in, a play mark on a colour
  // picked from the video's id, so each video still looks different.
  const hue = [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 0);
  const standIn = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice"><rect width="160" height="90" fill="hsl(${hue} 45% 45%)"/><path d="M116 31v28l24-14z" fill="#fff"/></svg>`;
  const pic = info.thumb ? `<img src="data:${esc(info.mime)};base64,${info.thumb}" alt="">` : `<img src="data:image/svg+xml;base64,${Buffer.from(standIn).toString('base64')}" alt="">`;
  const t = info.seconds, length = t && [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60].map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':').replace(/^0:0?/, ''); // 4:12, 1:02:03
  return `<!DOCTYPE html><meta charset="utf-8"><title>${esc(info.title || `YouTube video ${id}`)}</title><style>
html,body{margin:0;height:100%;background:#0f0f0f;color:#f1f1f1;font:14px -apple-system,system-ui,sans-serif;overflow:hidden}
img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.22}
div{position:relative;height:100%;display:flex;flex-direction:column;justify-content:center;gap:8px;padding:0 24px;box-sizing:border-box}
h1{margin:0;font-size:18px;font-weight:500;line-height:1.3}p{margin:0;color:#aaa}a{color:#f1f1f1;font-weight:500}
</style>${pic}<div><h1>${esc(info.title || `YouTube video ${id}`)}</h1><p>${info.author ? `${esc(info.author)} · ` : ''}${length ? `${length} · ` : ''}This video can't play offline.</p>
<p><a href="https://www.youtube.com/watch?v=${id}" target="_blank" rel="noopener">Watch on YouTube</a></p></div>`;
}
// Downloads a video or audio file an archive page plays (with the browsing session's cookies and blocking) into dir.
const MEDIA_MAX = 2 ** 30; // 1 GB
async function keepMedia(ses, url, dir) {
  const res = await ses.fetch(url);
  if (!res.ok || res.status !== 200 || +res.headers.get('content-length') > MEDIA_MAX) return void res.body?.cancel().catch(() => {});
  fs.mkdirSync(dir, { recursive: true });
  const name = require('crypto').createHash('sha1').update(url).digest('hex');
  const part = path.join(dir, `${name}.part`);
  const out = fs.createWriteStream(part);
  try {
    let size = 0;
    for await (const chunk of res.body) {
      if ((size += chunk.length) > MEDIA_MAX) throw new Error('too big');
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    }
    await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
    fs.renameSync(part, path.join(dir, name));
    return { mime: res.headers.get('content-type') || 'application/octet-stream', file: name };
  } catch {
    out.destroy();
    fs.rmSync(part, { force: true });
  }
}
// One piece of a kept media file, for the byte range the player asks for (at most 4 MB; it asks again for the rest).
function servePart(dir, f, headers) {
  const file = path.join(dir, f.file);
  const size = fs.statSync(file).size;
  const range = Object.entries(headers || {}).find(([k]) => k.toLowerCase() === 'range')?.[1] || '';
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  let start = m?.[1] ? +m[1] : 0, end = m?.[2] ? +m[2] : size - 1;
  if (m && !m[1] && m[2]) [start, end] = [Math.max(0, size - +m[2]), size - 1]; // the last n bytes
  if (start >= size) return { responseCode: 416, responseHeaders: [{ name: 'Content-Range', value: `bytes */${size}` }] };
  end = Math.min(end, size - 1, start + 4 * 2 ** 20 - 1);
  const buf = Buffer.alloc(end - start + 1);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, buf.length, start); } finally { fs.closeSync(fd); }
  return { responseCode: 206, body: buf.toString('base64'), responseHeaders: [{ name: 'Content-Type', value: f.mime }, { name: 'Accept-Ranges', value: 'bytes' },
    { name: 'Content-Range', value: `bytes ${start}-${end}/${size}` }, { name: 'Content-Length', value: String(buf.length) }, { name: 'Access-Control-Allow-Origin', value: '*' }] };
}
// Archive pages no open, closed or restorable tab still shows (with their .json and .files/).
function pruneArchives(...states) {
  const kept = JSON.stringify(states);
  try {
    for (const name of fs.readdirSync(ARCHIVES)) {
      const page = path.join(ARCHIVES, name.replace(/\.(json|files)$/, ''));
      if (!kept.includes(pathToFileURL(page).href)) fs.rmSync(path.join(ARCHIVES, name), { recursive: true, force: true });
    }
  } catch {}
}
// ---------- YouTube player ----------
// Like DuckDuckGo's Duck Player: a YouTube video, Short or playlist opens in a page of Bastion's own,
// bastion://player/<id> (bastion://player/?list=<id> for a playlist alone), which plays it in YouTube's
// privacy-enhanced embedded player (youtube-nocookie.com), with no comments or recommendations around it; a live
// stream gets its live chat beside it. Bastion sends YouTube no cookies from this page, whatever Guard is set to, so
// YouTube can't tie what you watch here to your account. "Watch on YouTube" opens it on YouTube itself, and View ›
// YouTube Videos picks Bastion Player, Ask Each Time or Open on YouTube; the page has its own remembered speed control. Offline, archive pages keep their own YouTube box instead.
const PLAYER_REFERRER = `${require('./package.json').homepage || 'https://github.com/'}`.replace(/\/?$/, '/');
const YT_HOST = /^https:\/\/(?:(?:www\.|m\.)?youtube\.com|youtu\.be)\//;
const YT_WATCH = /^https:\/\/(?:(?:www\.|m\.)?youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/)|youtu\.be\/)([\w-]{11})(?![\w-])/;
// What a YouTube address plays: { id, list, t } (a video, a playlist, or a video in a playlist), or null.
function ytTarget(url) {
  if (!YT_HOST.test(url)) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  const id = YT_WATCH.exec(url)?.[1] || null;
  const list = /^\/(watch|playlist)$/.test(u.pathname) || u.hostname === 'youtu.be' ? (/^[\w-]{2,64}$/.exec(u.searchParams.get('list') || '')?.[0] || null) : null;
  if (!id && !(list && u.pathname === '/playlist')) return null;
  const t = u.searchParams.get('t') || u.searchParams.get('start') || '';
  const secs = /^\d+$/.test(t) ? +t : (+(/(\d+)h/.exec(t)?.[1] || 0) * 3600) + (+(/(\d+)m/.exec(t)?.[1] || 0) * 60) + (+(/(\d+)s/.exec(t)?.[1] || 0));
  return { id, list, t: secs, short: /^\/shorts\//.test(u.pathname) };
}
const playerUrl = ({ id, list, t, short }) => { const q = [list && `list=${list}`, t && `t=${t}`, short && 'short=1'].filter(Boolean).join('&'); return `bastion://player/${id || ''}${q ? `?${q}` : ''}`; };
const ytKey = (x) => (x ? x.id || `list:${x.list}` : null);
const ytBypass = new Map(); // webContents id → the video (or playlist) the user chose to watch on YouTube itself
function playerRedirect(d) {
  if (!store.ytPlayer || d.resourceType !== 'mainFrame' || d.method !== 'GET' || !electronNet.isOnline()) return null;
  const x = ytTarget(d.url);
  return x && ytBypass.get(d.webContentsId) !== ytKey(x) ? playerUrl(x) : null;
}
// Every session's request hooks, the same functions whatever order they're set in (a session has one of each): the
// player's redirect first, then Guard's engine when it's loaded.
const onBeforeRequest = (d, cb) => { const to = playerRedirect(d); if (to) cb({ redirectURL: to }); else if (shields) shields.onBeforeRequest(d, cb); else cb({}); };
function hookRequests(s) {
  s.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, onBeforeRequest);
  s.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, onBeforeSendHeaders);
}
// Title, channel and whether it's live now, without cookies; kept for the run.
const ytInfos = new Map();
async function ytInfo(ses, { id, list }) {
  const key = `${id}|${list}`;
  if (!ytInfos.has(key)) {
    const page = id ? `https://www.youtube.com/watch?v=${id}` : `https://www.youtube.com/playlist?list=${list}`;
    const opts = { credentials: 'omit', signal: AbortSignal.timeout(5000) };
    const [o, watch, privateList] = await Promise.all([
      ses.fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(page)}`, opts).then((r) => r.json()).catch(() => ({})),
      id ? ses.fetch(`${page}&hl=en`, { ...opts, headers: { Cookie: 'SOCS=CAI' } }).then((r) => r.text()).catch(() => '') : '',
      // Watch Later, Liked videos and private playlists exist only for their signed-in owner. Mixes (RD…) have no page
      // of their own but play fine.
      !list || /^RD/.test(list) ? false : /^(WL|LL|LM)$/.test(list) || ses.fetch(`https://www.youtube.com/playlist?list=${list}&hl=en`, { ...opts, headers: { Cookie: 'SOCS=CAI' } })
        .then((r) => r.text()).then((t) => /The playlist does not exist|This playlist is private/.test(t) && !/"playlistSidebarPrimaryInfoRenderer"/.test(t)).catch(() => false),
    ]);
    const text = (k) => { const m = new RegExp(`"${k}":"((?:[^"\\\\]|\\\\.)*)"`).exec(watch); try { return m && JSON.parse(`"${m[1]}"`); } catch { return null; } };
    ytInfos.set(key, { title: String(o.title || text('title') || ''), author: String(o.author_name || text('author') || ''), live: /"isLiveNow":true/.test(watch),
      // Its owner turned off other players, or it needs a sign-in (age-restricted, private): only YouTube can play it.
      embeddable: !/"playableInEmbed":false|"playabilityStatus":\{"status":"(?!OK")/.test(watch), privateList });
  }
  return ytInfos.get(key);
}
// The player page's own buttons change its settings through bastion://player/set, with a key only Bastion's pages know
// this run, so no other site can change them by linking there.
const PLAYER_KEY = require('crypto').randomBytes(16).toString('hex');
const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
function playerSet(u) {
  if (u.searchParams.get('k') !== PLAYER_KEY) return new Response('Forbidden', { status: 403 });
  const yt = u.searchParams.get('yt'), rate = +u.searchParams.get('rate');
  if (yt) { store.ytPlayer = yt === 'ask' ? 'ask' : yt === 'on'; buildMenu(); }
  if (RATES.includes(rate)) store.ytRate = rate;
  saveStore();
  const to = u.searchParams.get('to') || '';
  return /^bastion:\/\/player\/|^https:\/\/www\.youtube\.com\//.test(to) ? new Response(null, { status: 302, headers: { Location: to } }) : new Response(null, { status: 204 });
}
function servePlayer(s) {
  hookRequests(s);
  if (s.protocol.isProtocolHandled('bastion')) return;
  s.protocol.handle('bastion', async (req) => {
    const u = new URL(req.url);
    if (u.host === 'player' && u.pathname === '/set') return playerSet(u);
    const id = /^\/([\w-]{11})?$/.exec(u.pathname);
    const list = /^[\w-]{2,64}$/.exec(u.searchParams.get('list') || '')?.[0] || null;
    if (u.host !== 'player' || !id || (!id[1] && !list)) return new Response('Not found', { status: 404 });
    const x = { id: id[1] || null, list, t: Math.max(0, Math.floor(+u.searchParams.get('t') || 0)), short: u.searchParams.has('short') };
    const info = await ytInfo(s, x);
    const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const title = info.title || (x.id ? `YouTube video ${x.id}` : 'YouTube playlist');
    const watch = x.id ? `https://www.youtube.com/watch?v=${x.id}${x.list ? `&list=${x.list}` : ''}${x.t ? `&t=${x.t}s` : ''}` : `https://www.youtube.com/playlist?list=${x.list}`;
    if (info.embeddable === false || info.privateList) { // straight on to YouTube (leaving the player lets it through: see watchPlayer)
      return new Response(`<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${esc(watch)}"><title>${esc(title)}</title>
<body style="background:#0f0f0f;color:#aaa;font:14px -apple-system,system-ui,sans-serif;padding:24px">Opening on YouTube: ${info.privateList ? 'only YouTube can show this list, to the account it belongs to' : 'this video plays only there'}.`, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    const nonce = require('crypto').randomBytes(12).toString('base64');
    const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': `default-src 'none'; frame-src https://www.youtube-nocookie.com https://www.youtube.com; style-src 'unsafe-inline'; img-src https://i.ytimg.com; script-src 'nonce-${nonce}'; connect-src bastion:` };
    const style = `html,body{margin:0;min-height:100%;background:#0f0f0f;color:#f1f1f1;font:14px -apple-system,system-ui,sans-serif}
h1{margin:16px 0 4px;font-size:20px;font-weight:500;line-height:1.3}p{margin:0;color:#aaa;display:flex;gap:16px;flex-wrap:wrap;align-items:center}
a,button,select,label{color:#f1f1f1;font:inherit}a:focus-visible,button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid #f1f1f1;outline-offset:2px}
select{background:#272727;border:1px solid #3f3f3f;border-radius:8px;padding:4px 8px}`;
    const set = (q, to) => `bastion://player/set?k=${PLAYER_KEY}&${q}${to ? `&to=${encodeURIComponent(to)}` : ''}`;
    if (store.ytPlayer === 'ask' && !u.searchParams.has('play')) { // View › YouTube Videos › Ask Each Time
      const here = new URL(req.url); here.searchParams.set('play', '1');
      return new Response(`<!DOCTYPE html><meta charset="utf-8"><title>${esc(title)}</title><style>${style}
main{max-width:640px;margin:0 auto;padding:48px 24px}.thumb{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:12px;background:#181818;display:block}
.choices{display:flex;gap:12px;margin:24px 0 12px}.choices a{padding:10px 16px;border-radius:10px;background:#272727;text-decoration:none}
.choices a:first-child{background:#f1f1f1;color:#0f0f0f}label{color:#aaa;display:flex;gap:8px;align-items:center}
</style><main>${x.id ? `<img class="thumb" src="https://i.ytimg.com/vi/${x.id}/hqdefault.jpg" alt="">` : ''}<h1>${esc(title)}</h1>${info.author ? `<p>${esc(info.author)}</p>` : ''}
<div class="choices"><a id="here" href="${esc(here.href)}">Watch in Bastion Player</a><a id="yt" href="${esc(watch)}">Watch on YouTube</a></div>
<label><input type="checkbox" id="remember"> Remember my choice</label>
<p style="margin-top:16px">Bastion Player plays it in YouTube's privacy-enhanced player, and YouTube gets no cookies from it</p></main>
<script nonce="${nonce}">for (const [id, yt] of [['here', 'on'], ['yt', 'off']]) document.getElementById(id).addEventListener('click', (e) => {
  if (!document.getElementById('remember').checked) return;
  e.preventDefault(); location.href = ${JSON.stringify(set('yt='))}.replace('yt=', 'yt=' + yt + '&to=' + encodeURIComponent(e.currentTarget.href));
});</script>`, { headers });
    }
    const embed = `https://www.youtube-nocookie.com/embed/${x.id || 'videoseries'}?autoplay=1&rel=0&enablejsapi=1${x.list ? `&list=${x.list}` : ''}${x.t ? `&start=${x.t}` : ''}`;
    // The chat is framed only for the site named as referrer (embed_domain), the homepage the player names.
    const chat = info.live && x.id ? `<iframe class="chat" src="https://www.youtube.com/live_chat?v=${x.id}&embed_domain=${new URL(PLAYER_REFERRER).hostname}&dark_theme=1" title="Live chat"></iframe>` : '';
    // Speed: the page's own control, remembered for every video (YouTube's player forgets it on the next one).
    const speed = info.live ? '' : `<label>Speed <select id="rate">${RATES.map((r) => `<option value="${r}"${r === store.ytRate ? ' selected' : ''}>${r === 1 ? 'Normal' : `${r}×`}</option>`).join('')}</select></label>`;
    const script = info.live ? '' : `<script nonce="${nonce}">
const frame = document.querySelector('.frame iframe'), sel = document.getElementById('rate');
const send = (func, args) => frame.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args }), 'https://www.youtube-nocookie.com');
const save = (r) => fetch(${JSON.stringify(set('rate='))} + r).catch(() => {});
let video = null, first = ${JSON.stringify(x.list && x.id)};
frame.addEventListener('load', () => { // ask the player to report its state, then set the speed once it's ready
  for (const ms of [300, 1000, 2500]) setTimeout(() => { frame.contentWindow.postMessage(JSON.stringify({ event: 'listening' }), 'https://www.youtube-nocookie.com'); send('setPlaybackRate', [+sel.value]); }, ms);
});
addEventListener('message', (e) => {
  if (e.origin !== 'https://www.youtube-nocookie.com') return;
  let m; try { m = JSON.parse(e.data); } catch { return; }
  const i = m.info || {};
  const id = i.videoData && i.videoData.video_id;
  // A linked video that isn't in its playlist: the player starts at the list's first video, YouTube at the linked one.
  if (id && first && id !== first) { send('loadVideoById', [first, ${x.t}]); first = null; return; }
  if (id) first = null;
  if (id && id !== video) { video = id; send('setPlaybackRate', [+sel.value]); return; } // the next video in a playlist starts at Normal
  if (typeof i.playbackRate === 'number' && String(i.playbackRate) !== sel.value && [...sel.options].some((o) => +o.value === i.playbackRate)) {
    sel.value = String(i.playbackRate); save(i.playbackRate); // changed in YouTube's own settings menu
  }
});
sel.addEventListener('change', () => { send('setPlaybackRate', [+sel.value]); save(sel.value); });
</script>`;
    const html = `<!DOCTYPE html><meta charset="utf-8"><title>${esc(title)}</title><style>${style}
main{max-width:${x.short ? '720px' : `min(${chat ? 1680 : 1280}px,calc((100vh - 140px) * 16 / 9${chat ? ' + 376px' : ''}))`};margin:0 auto;padding:24px}
.row{display:flex;gap:16px}.frame{position:relative;${x.short ? 'flex:none;width:min(100%,calc((100vh - 170px) * 9 / 16));margin:0 auto;aspect-ratio:9/16' : 'flex:1;aspect-ratio:16/9'};background:#000;border-radius:12px;overflow:hidden}
iframe{border:0}.frame iframe{position:absolute;inset:0;width:100%;height:100%}.chat{width:360px;flex:none;border-radius:12px;background:#181818}
</style><main><div class="row"><div class="frame"><iframe src="${esc(embed)}" title="${esc(title)}"
allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></div>${chat}</div>
<h1>${esc(title)}</h1><p>${info.author ? `<span>${esc(info.author)}</span>` : ''}${info.live ? '<span>Live</span>' : ''}<span>Bastion Player: YouTube gets no cookies from this page</span>
<a href="${esc(watch)}">Watch on YouTube</a>${speed}</p></main>${script}`;
    return new Response(html, { headers });
  });
}
// A tab: Watch on YouTube in the player lets that video through to YouTube; YouTube's own in-page moves to another video
// (it changes videos without loading a page) open it in the player too, replacing the page in the tab's history.
function watchPlayer(tab) {
  const wc = tab.view.webContents;
  wc.on('will-navigate', (e) => {
    const x = ytTarget(e.url);
    if (x && wc.getURL().startsWith('bastion://player/')) ytBypass.set(wc.id, ytKey(x));
  });
  // Leaving for another site or video ends it (not the player itself: Back from there returns to that YouTube page).
  wc.on('did-navigate', (_, url) => { if (ytBypass.has(wc.id) && /^https?:/.test(url) && ytKey(ytTarget(url)) !== ytBypass.get(wc.id)) ytBypass.delete(wc.id); });
  wc.on('did-navigate-in-page', (_, url, isMainFrame) => {
    const x = isMainFrame && ytTarget(url);
    if (!x || !store.ytPlayer || ytBypass.get(wc.id) === ytKey(x) || !electronNet.isOnline()) return;
    wc.executeJavaScript(`location.replace(${JSON.stringify(url)})`).catch(() => {}); // a real load, which the redirect catches
  });
  wc.once('destroyed', () => ytBypass.delete(wc.id));
}

// ---------- updates ----------
// New versions are published as GitHub releases of the repository named in package.json ("repository"). Bastion asks
// GitHub's API for the latest release: when you choose Check for Updates, and (unless turned off) at launch and daily,
// in the default profile only. The request carries no cookies; GitHub sees the IP address and Bastion's version.
// Bastion only tells you, and opens the release page: nothing is downloaded or installed by itself.
const UPDATE_REPO = (() => {
  const r = require('./package.json').repository;
  const m = /github(?:\.com\/|:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(typeof r === 'string' ? r : r?.url || '');
  return m && !/OWNER/.test(m[1]) ? m[1] : null; // the placeholder: no checks until a real repository is set
})();
const newer = (a, b) => { // is version a newer than b? ("1.2.0" > "1.10.0" is false)
  const x = String(a).replace(/^v/, '').split(/[.-]/).map(Number), y = String(b).split(/[.-]/).map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
const UPDATE_API = process.env.BASTION_UPDATE_API || (UPDATE_REPO && `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`); // env var only to test against a local server
async function checkForUpdates(asked) {
  if (!UPDATE_API) return;
  let release;
  try {
    const res = await electronNet.fetch(UPDATE_API, { credentials: 'omit', headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    release = await res.json();
  } catch (e) {
    if (asked) dialog.showMessageBox({ type: 'warning', message: "Bastion couldn't check for updates.", detail: e.message });
    return;
  }
  const version = String(release.tag_name || '').replace(/^v/, '');
  if (!newer(version, app.getVersion())) {
    if (asked) dialog.showMessageBox({ type: 'info', message: 'Bastion is up to date.', detail: `You have version ${app.getVersion()}, the latest.` });
    return;
  }
  if (!asked && store.updateSkipped === version) return; // told once already
  const self = canSelfInstall(release);
  const buttons = self ? ['Install and Restart', 'Open Release Page', 'Later'] : ['Open Release Page', 'Later'];
  const { response } = await dialog.showMessageBox({ type: 'info', message: `Bastion ${version} is available.`, detail: `You have version ${app.getVersion()}.`,
    buttons, defaultId: 0, cancelId: buttons.length - 1 });
  if (buttons[response] === 'Install and Restart') installUpdate(release, version);
  else if (buttons[response] === 'Open Release Page' && /^https:\/\/github\.com\//.test(release.html_url || '')) { const w = frontWindow(); if (w) createTab(w, release.html_url); else shell.openExternal(release.html_url); }
  else { store.updateSkipped = version; saveStore(); }
}
// Install and Restart: see update.js. Only for the packaged app, with the release key inside it, in a folder Bastion may
// write to (Applications is, for an admin user); otherwise the release page.
const updateKey = () => { try { return fs.readFileSync(path.join(__dirname, 'update-key.pem'), 'utf8'); } catch { return null; } };
const appBundle = () => (app.isPackaged ? path.resolve(process.execPath, '..', '..', '..') : null);
function canSelfInstall(release) {
  const bundle = appBundle();
  if (!bundle?.endsWith('.app') || !updateKey() || !U.releaseAssets(release)) return false;
  try { fs.accessSync(path.dirname(bundle), fs.constants.W_OK); return true; } catch { return false; }
}
const plistValue = (app, key) => execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
async function installUpdate(release, version) {
  const bundle = appBundle(), assets = U.releaseAssets(release), w = frontWindow();
  // Another profile running from this app would lose its files mid-run when the app is swapped.
  let others = [];
  try { others = execFileSync('pgrep', ['-f', `^${bundle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/Contents/MacOS/Bastion( |$)`], { encoding: 'utf8' }).split('\n').filter((p) => p && Number(p) !== process.pid); } catch {} // pgrep exits 1 when none match
  if (others.length) return dialog.showMessageBox({ type: 'info', message: "Quit Bastion's other profiles first.", detail: 'Bastion is open in another profile. Close its windows, then choose Check for Updates… again.' });
  let work = null;
  try {
    if (w) showToast(w, `Downloading Bastion ${version}…`, null, 10 * 60_000);
    const get = async (url) => { const r = await electronNet.fetch(url, { credentials: 'omit' }); if (!r.ok) throw new Error(`The download failed (${r.status}).`); return r; };
    const sig = await (await get(assets.sig)).text();
    const zip = Buffer.from(await (await get(assets.zip)).arrayBuffer());
    if (!U.verifyZip(zip, sig, updateKey())) throw new Error("The download's signature doesn't match Bastion's release key, so Bastion didn't install it.");
    work = fs.mkdtempSync(path.join(app.getPath('temp'), 'bastion-update-'));
    fs.writeFileSync(path.join(work, U.ZIP), zip);
    execFileSync('ditto', ['-x', '-k', path.join(work, U.ZIP), path.join(work, 'x')]);
    const fresh = path.join(work, 'x', 'Bastion.app');
    if (plistValue(fresh, 'CFBundleIdentifier') !== plistValue(bundle, 'CFBundleIdentifier')) throw new Error("The download isn't Bastion.");
    if (plistValue(fresh, 'CFBundleShortVersionString') !== version) throw new Error(`The download isn't version ${version}.`);
    execFileSync('codesign', ['--verify', '--deep', '--strict', fresh]); // complete, unmodified since it was built
    try { execFileSync('xattr', ['-dr', 'com.apple.quarantine', fresh]); } catch {} // not downloaded by a browser, so normally none
    spawn('/bin/sh', ['-c', U.swapScript, 'sh', ...process.argv.slice(1).filter((x) => x.startsWith('--'))], { detached: true, stdio: 'ignore', // reopens with them
      env: { ...process.env, PID: String(process.pid), APP: bundle, NEW: fresh, WORK: work, OLDVER: app.getVersion() } }).unref();
    app.quit(); // the script swaps the app once this process has gone, then opens it
  } catch (e) {
    if (work) fs.rmSync(work, { recursive: true, force: true });
    if (live(w)) hideView(w, w.toastView);
    dialog.showMessageBox({ type: 'warning', message: "Bastion couldn't install the update.", detail: e.message });
  }
}
const autoUpdateCheck = () => { if (store.updateChecks && PROFILE === 'default') checkForUpdates(false); };

app.on('second-instance', () => app.whenReady().then(() => openProfile(PROFILE, focusedW())));
app.on('did-become-active', () => { if (app.isReady()) buildMenu(); }); // another profile may have added or renamed one

// ⌥⇧⌘U: the Private / Tor badge menu, under the badge.
async function showActiveModeMenu(w) {
  if (!live(w) || !isPrivate(w)) return;
  const r = await w.win.webContents.executeJavaScript("(() => { const r = document.getElementById('mode')?.getBoundingClientRect(); return r && [r.left, r.bottom + 4]; })()").catch(() => null);
  if (live(w)) showModeMenu(w, r ? { x: r[0], y: r[1] } : null);
}

// ---------- Settings window (⌘,) ----------
// One place for the app-wide settings that also sit in menus and the Guard panel's "All sites". A change applies at once.
let settingsWin = null;
const settingsState = () => ({
  isDefault: app.isDefaultProtocolClient('https'), canUpdate: !!UPDATE_REPO, updateChecks: store.updateChecks,
  verticalTabs: store.verticalTabs, showBar: store.showBar, ytPlayer: store.ytPlayer, shields: { ...SHIELD_DEFAULTS, ...store.shieldDefaults },
});
const sendSettings = () => { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send('edit', settingsState()); };
function showSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) return settingsWin.show();
  settingsWin = new BrowserWindow({ width: 560, height: 640, minWidth: 460, minHeight: 360, title: 'Settings', show: false, fullscreenable: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1d20' : '#f2f2f4',
    webPreferences: { preload: path.join(__dirname, 'ui', 'preload.js'), sandbox: true, contextIsolation: true } });
  settingsWin.setMenuBarVisibility(false);
  settingsWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  settingsWin.webContents.on('will-navigate', (e) => e.preventDefault()); // it only ever shows settings.html
  settingsWin.loadFile(path.join(__dirname, 'ui', 'settings.html'));
  settingsWin.webContents.once('did-finish-load', () => { sendSettings(); settingsWin.show(); });
  settingsWin.on('focus', sendSettings); // a menu may have changed something meanwhile
  settingsWin.on('closed', () => { settingsWin = null; });
}
const YT_VALUES = [true, 'ask', false];
const settingsCommands = {
  set: ({ key, value } = {}) => {
    if (key === 'updateChecks' && typeof value === 'boolean') { store.updateChecks = value; saveStore(); }
    else if (key === 'showBar' && typeof value === 'boolean') { if (value !== store.showBar) commands.toggleBar(); }
    else if (key === 'verticalTabs' && typeof value === 'boolean') { if (value !== store.verticalTabs) commands.toggleVerticalTabs(); }
    else if (key === 'ytPlayer' && YT_VALUES.includes(value)) { store.ytPlayer = value; saveStore(); }
    else return;
    buildMenu(); // its checkboxes show these too
    sendSettings();
  },
  setShield: ({ key, value } = {}) => {
    if (!(key in SHIELD_DEFAULTS) || typeof value !== typeof SHIELD_DEFAULTS[key]) return;
    if ({ ads: ['aggressive', 'standard', 'allow'], cookies: ['cross', 'all', 'allow'] }[key]?.includes(value) === false) return;
    store.shieldDefaults = { ...store.shieldDefaults, [key]: value };
    saveStore();
    sendState(); // the Guard panel shows the defaults
    sendSettings();
  },
  makeDefault: () => { app.setAsDefaultProtocolClient('http'); app.setAsDefaultProtocolClient('https'); setTimeout(() => { buildMenu(); sendSettings(); }, 1500); }, // macOS asks first
  checkForUpdates: () => checkForUpdates(true),
  importBrowserData: () => importBrowserData(frontWindow()),
  importPasswords: () => importPasswords(frontWindow()),
};

// ---------- import (see importers.js) ----------
// Bookmarks go into a new "Imported from …" folder; history merges in, newest first (not in private windows' profiles,
// which keep none). Another browser's history is read from a copy, so it can stay open.
async function importBrowserData(w) {
  const parent = live(w) ? w.win : undefined;
  const found = I.findBrowsers();
  const buttons = [...found.map((b) => b.name), 'Bookmarks HTML File…', 'Cancel'];
  const { response } = await dialog.showMessageBox(parent, { type: 'question', message: 'Import bookmarks and history from:', buttons, cancelId: buttons.length - 1,
    detail: `${found.length ? '' : 'No other browser found on this Mac. '}For Safari, first choose File › Export › Bookmarks in Safari, then choose Bookmarks HTML File here.` });
  if (response === buttons.length - 1) return;
  let name, tree, imported = [];
  try {
    if (response < found.length) {
      ({ name } = found[response]);
      ({ tree, history: imported } = I.readBrowser(found[response], HISTORY_LIMIT));
    } else {
      const pick = await dialog.showOpenDialog(parent, { title: 'Choose a Bookmarks HTML File', properties: ['openFile'], filters: [{ name: 'Bookmarks', extensions: ['html', 'htm'] }] });
      if (pick.canceled || !pick.filePaths[0]) return;
      name = path.basename(pick.filePaths[0]).replace(/\.html?$/i, '');
      tree = I.parseBookmarksHtml(fs.readFileSync(pick.filePaths[0], 'utf8'));
    }
  } catch (e) {
    return dialog.showMessageBox(parent, { type: 'warning', message: `Bastion couldn't read ${name || 'that file'}.`, detail: e.message });
  }
  const b = I.mergeTree(bmState(), tree, `Imported from ${name}`);
  if (b.added) applyBookmarks(b.state);
  const h = I.mergeHistory(history, imported, HISTORY_LIMIT);
  if (h.added) { history = h.history; saveHistory(); sendLists(); }
  const n = (k, one, many) => `${k.toLocaleString()} ${k === 1 ? one : many}`;
  dialog.showMessageBox(parent, { type: 'info', message: `Imported ${n(b.added, 'bookmark', 'bookmarks')} and ${n(h.added, 'history entry', 'history entries')} from ${name}.`,
    detail: [b.added && `The bookmarks are in the "Imported from ${name}" folder.`, b.skipped && `${n(b.skipped, 'bookmark was', 'bookmarks were')} already saved.`].filter(Boolean).join(' ') });
}

// Passwords come from the CSV file browsers export. It holds them in plain text, so Bastion offers to trash it after.
// A login already saved for the same site and username is kept as it is.
async function importPasswords(w) {
  const parent = live(w) ? w.win : undefined;
  const intro = await dialog.showMessageBox(parent, { type: 'info', message: 'Import passwords from a CSV file', buttons: ['Choose CSV File…', 'Cancel'], cancelId: 1,
    detail: 'First export your passwords from the other browser:\n• Chrome, Brave, Edge: Settings › Passwords (or Password Manager) › Export passwords\n• Safari: File › Export › Passwords\n• Firefox: Passwords › ⋯ › Export Passwords' });
  if (intro.response !== 0) return;
  const pick = await dialog.showOpenDialog(parent, { title: 'Choose the Password CSV File', properties: ['openFile'], filters: [{ name: 'CSV', extensions: ['csv'] }] });
  const file = pick.filePaths?.[0];
  if (pick.canceled || !file) return;
  let logins;
  try { logins = I.loginsFromCsv(fs.readFileSync(file, 'utf8')); } catch (e) { return dialog.showMessageBox(parent, { type: 'warning', message: "Bastion couldn't read that file.", detail: e.message }); }
  if (!logins) return dialog.showMessageBox(parent, { type: 'warning', message: "That file isn't a password export.", detail: 'It needs url and password columns, like the CSV files Chrome, Safari and Firefox export.' });
  if (!safeStorage.isEncryptionAvailable()) return dialog.showMessageBox(parent, { type: 'warning', message: "Bastion can't encrypt passwords right now.", detail: 'macOS Keychain is unavailable. Nothing was imported.' });
  let added = 0, kept = 0;
  const now = Date.now();
  for (const l of logins) {
    const origin = originOf(l.url);
    if (!origin) continue;
    if (passwords.some((p) => p.origin === origin && p.username === l.username)) { kept++; continue; }
    passwords.push({ id: newId(), origin, username: l.username.slice(0, 500), enc: seal(l.password.slice(0, 1000)), created: now, used: 0 });
    added++;
  }
  if (added) { savePasswords(); sendLists(); sendState(); }
  const { response } = await dialog.showMessageBox(parent, { type: 'info', buttons: ['Move CSV to Trash', 'Keep It'], defaultId: 0, cancelId: 1,
    message: `Imported ${added.toLocaleString()} password${added === 1 ? '' : 's'}.`,
    detail: `${kept ? `${kept.toLocaleString()} ${kept === 1 ? 'was' : 'were'} already saved and left as they are. ` : ''}The CSV file holds your passwords in plain text, so anyone who opens it can read them. Move it to the Trash, then empty the Trash.` });
  if (response === 0) shell.trashItem(file).catch(() => {});
}

// ---------- app ----------
// Present as plain Chrome so sites don't serve "unsupported browser" pages.
app.userAgentFallback = app.userAgentFallback.replace(/ (Electron|bastion-browser)\/\S+/g, '');

app.whenReady().then(async () => {
  loadStore();
  bookmarks = readJson('bookmarks.json');
  folders = B.migrateFolders(readJson('folders.json'));
  history = readJson('history.json');
  closedTabs = readJson('closed-tabs.json');
  closedWindows = readJson('closed-windows.json');
  favicons = { ...readJson('favicons.json') };
  ses = session.fromPartition('persist:browsing');
  watchDownloads(ses);
  servePlayer(ses);
  watchPasswords(ses);
  passwords = readJson('passwords.json');
  loadAutofill();
  setTimeout(autoUpdateCheck, 10e3); // after the windows are back
  setInterval(autoUpdateCheck, 864e5);
  powerMonitor.on('resume', resumeAfterWake);
  try { await setupShields(); } catch (e) { console.error('Guard failed to load, browsing unprotected:', e); }

  buildMenu();
  const lastSession = readJson('session.json');
  // Older versions saved one window as { active, tabs }.
  const saved = Array.isArray(lastSession.windows) ? lastSession.windows : Array.isArray(lastSession.tabs) ? [lastSession] : [];
  pruneArchives(lastSession, closedTabs, closedWindows);
  const opened = saved.filter((s) => s?.tabs?.some(Boolean)).map((s) => createWindow(s));
  const urls = process.argv.filter((a) => /^https?:\/\//.test(a));
  const opens = pendingOpens;
  pendingOpens = null;
  if (!opened.length) createWindow({ tabs: [] }, urls.length + opens.length > 0);
  for (const u of urls) createTab([...windows][0], u);
  for (const open of opens) open();
});

// Save all windows before they start closing, so quitting brings every window back.
app.on('before-quit', () => { saveSession(); quitting = true; saveStore(); saveHistory(); for (const d of downloads) d.item?.cancel(); }); // a cancelled download's partial file is deleted
app.on('window-all-closed', () => app.quit());
app.on('will-quit', stopTor);
