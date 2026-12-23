// Import bookmarks, history and passwords from other browsers.
// A source gives a tree, { name, children: [{ url, title } | { name, children }] }, and history, [{ url, title, time }].
//   Chrome, Brave, Edge, Arc, Vivaldi, Chromium: their profile's Bookmarks (JSON) and History (SQLite) files.
//   Firefox: places.sqlite (bookmarks and history).
//   Safari, or any browser: a bookmarks HTML file (File › Export Bookmarks). Safari's own files need Full Disk Access.
//   Passwords: the CSV file every browser exports (Chrome, Safari, Firefox, Edge, Brave, Bitwarden, 1Password...).
const fs = require('fs');
const os = require('os');
const path = require('path');
const B = require('./bookmarks');

const web = (u) => /^https?:\/\//i.test(String(u || ''));
const decode = (s) => String(s).replace(/&(?:(amp|lt|gt|quot|apos)|#x([\da-f]+)|#(\d+));/gi, (all, name, hex, dec) => {
  if (name) return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name.toLowerCase()];
  const n = hex ? parseInt(hex, 16) : Number(dec);
  return n <= 0x10ffff ? String.fromCodePoint(n) : all; // no such character: leave it as written
});

// Netscape bookmarks HTML: <DT><H3>Folder</H3><DL><p> ... </DL>, <DT><A HREF="...">Title</A>.
function parseBookmarksHtml(html) {
  const root = { name: '', children: [] };
  const stack = [root];
  let pending = null; // a folder whose <DL> hasn't opened yet
  for (const m of String(html).matchAll(/<h3[^>]*>([\s\S]*?)<\/h3>|<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>|<dl[^>]*>|<\/dl>/gi)) {
    const tag = m[0].slice(0, 3).toLowerCase();
    if (m[1] !== undefined) { pending = { name: decode(m[1].replace(/<[^>]+>/g, '').trim()) || 'Folder', children: [] }; stack.at(-1).children.push(pending); }
    else if (m[2] !== undefined) { if (web(decode(m[2]))) stack.at(-1).children.push({ url: decode(m[2]), title: decode(m[3].replace(/<[^>]+>/g, '').trim()) }); }
    else if (tag === '<dl') { if (pending) { stack.push(pending); pending = null; } }
    else if (stack.length > 1) stack.pop();
  }
  return root;
}

// Chrome's Bookmarks file: { roots: { bookmark_bar, other, synced } }, each { type: 'folder', name, children }.
function chromeTree(json) {
  const walk = (n) => (n.type === 'url' ? (web(n.url) ? { url: n.url, title: n.name || n.url } : null)
    : { name: n.name || 'Folder', children: (n.children || []).map(walk).filter(Boolean) });
  const r = json?.roots || {};
  const names = { bookmark_bar: 'Bookmarks Bar', other: 'Other Bookmarks', synced: 'Mobile Bookmarks' };
  return { name: '', children: Object.keys(names).filter((k) => r[k]?.children?.length).map((k) => ({ ...walk(r[k]), name: names[k] })) };
}

// Firefox: rows of moz_bookmarks joined to moz_places ({ id, type, parent, position, title, guid, url }).
function firefoxTree(rows) {
  const kids = new Map();
  for (const r of rows) { if (!kids.has(r.parent)) kids.set(r.parent, []); kids.get(r.parent).push(r); }
  const names = { toolbar_____: 'Bookmarks Toolbar', menu________: 'Bookmarks Menu', unfiled_____: 'Other Bookmarks', mobile______: 'Mobile Bookmarks' };
  const walk = (r) => (r.type === 1 ? (web(r.url) ? { url: r.url, title: r.title || r.url } : null)
    : { name: names[r.guid] || r.title || 'Folder', children: (kids.get(r.id) || []).sort((a, b) => a.position - b.position).map(walk).filter(Boolean) });
  const root = rows.find((r) => r.guid === 'root________');
  const tops = root ? (kids.get(root.id) || []).filter((r) => names[r.guid]) : [];
  return { name: '', children: tops.sort((a, b) => Object.keys(names).indexOf(a.guid) - Object.keys(names).indexOf(b.guid)).map(walk).filter((f) => f.children.length) };
}

// Add `tree` under a new top-level folder `rootName`. Addresses already bookmarked are skipped (each is saved once),
// and so are folders left with nothing new.
function mergeTree(s, tree, rootName) {
  const seen = new Set(s.bookmarks.map((b) => b.url));
  let added = 0, skipped = 0;
  const hasNew = (n) => n.children.some((c) => (c.children ? hasNew(c) : !seen.has(c.url)));
  const into = (state, node, parent) => {
    state = B.addFolder(state, String(node.name || '').trim() || 'Folder', parent);
    const id = state.folders.at(-1).id;
    const now = Date.now();
    for (const c of node.children) {
      if (c.children) { if (hasNew(c)) state = into(state, c, id); else skipped += countUrls(c); }
      else if (seen.has(c.url)) skipped++;
      else { seen.add(c.url); added++; state = { ...state, bookmarks: [...state.bookmarks, { url: c.url, title: c.title || c.url, added: now, folder: id }] }; }
    }
    return state;
  };
  if (!hasNew(tree)) return { state: s, added: 0, skipped: countUrls(tree) };
  return { state: into(s, { ...tree, name: rootName }, ''), added, skipped };
}
const countUrls = (n) => n.children.reduce((k, c) => k + (c.children ? countUrls(c) : 1), 0);

// Newest first, at most `limit`; an address already in history is skipped.
function mergeHistory(history, imported, limit) {
  const have = new Set(history.map((h) => h.url));
  const fresh = imported.filter((h) => web(h.url) && !have.has(h.url) && have.add(h.url));
  const all = [...history, ...fresh].sort((a, b) => b.time - a.time).slice(0, limit);
  return { history: all, added: fresh.filter((h) => all.includes(h)).length };
}

// RFC 4180 CSV: quoted fields may hold commas, quotes ("") and line breaks.
function parseCsv(text) {
  const rows = []; let row = [], field = '', quoted = false;
  const s = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((f) => f !== ''));
}

// Logins from a password CSV, whichever browser wrote it: [{ url, username, password }].
function loginsFromCsv(text) {
  const [head, ...rows] = parseCsv(text);
  if (!head) return null;
  const col = (...names) => head.findIndex((h) => names.includes(h.trim().toLowerCase()));
  const u = col('url', 'login_uri', 'website', 'web site', 'origin'), n = col('username', 'login_username', 'login', 'user name', 'email'), p = col('password', 'login_password');
  if (u < 0 || p < 0) return null; // not a password export
  const site = (s) => (/^[^\s/:@]+\.[^\s/:@]+(:\d+)?(\/|$)/.test(s) ? `https://${s}` : s); // some exports leave https:// out
  return rows.map((r) => ({ url: site((r[u] || '').trim()), username: n < 0 ? '' : (r[n] || '').trim(), password: r[p] || '' })).filter((x) => web(x.url) && x.password);
}

// ---------- reading another browser's files ----------
const SUPPORT = path.join(os.homedir(), 'Library', 'Application Support');
const CHROMIUMS = [['Chrome', 'Google/Chrome'], ['Brave', 'BraveSoftware/Brave-Browser'], ['Edge', 'Microsoft Edge'], ['Arc', 'Arc/User Data'], ['Vivaldi', 'Vivaldi'], ['Chromium', 'Chromium']];

// SQLite files of a running browser are locked and may have recent rows in their -wal file: read a copy of both.
function readSqlite(file, sql) {
  const { DatabaseSync } = require('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bastion-import-'));
  try {
    const copy = path.join(dir, 'db');
    fs.copyFileSync(file, copy);
    if (fs.existsSync(`${file}-wal`)) fs.copyFileSync(`${file}-wal`, `${copy}-wal`);
    const db = new DatabaseSync(copy, { readOnly: false }); // the -wal needs write access to be merged in
    try { return db.prepare(sql).all(); } finally { db.close(); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// The browsers found on this Mac: [{ name, kind, dir }].
function findBrowsers(support = SUPPORT) {
  const found = [];
  for (const [name, rel] of CHROMIUMS) {
    const base = path.join(support, rel);
    let profile = 'Default';
    try { profile = JSON.parse(fs.readFileSync(path.join(base, 'Local State'), 'utf8')).profile?.last_used || profile; } catch {}
    const dir = path.join(base, profile);
    if (fs.existsSync(path.join(dir, 'Bookmarks')) || fs.existsSync(path.join(dir, 'History'))) found.push({ name, kind: 'chromium', dir });
  }
  const ff = path.join(support, 'Firefox', 'Profiles');
  try {
    const places = fs.readdirSync(ff).map((d) => path.join(ff, d, 'places.sqlite')).filter((f) => fs.existsSync(f))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
    if (places) found.push({ name: 'Firefox', kind: 'firefox', dir: path.dirname(places) });
  } catch {}
  return found;
}

// { tree, history } from a found browser. History: the latest `limit` addresses visited.
function readBrowser(b, limit) {
  if (b.kind === 'chromium') {
    const bm = path.join(b.dir, 'Bookmarks'), hist = path.join(b.dir, 'History');
    const tree = fs.existsSync(bm) ? chromeTree(JSON.parse(fs.readFileSync(bm, 'utf8'))) : { name: '', children: [] };
    const history = fs.existsSync(hist) ? readSqlite(hist, `SELECT url, title, last_visit_time / 1000 - 11644473600000 t FROM urls WHERE hidden = 0 ORDER BY last_visit_time DESC LIMIT ${Number(limit)}`)
      .map((r) => ({ url: r.url, title: r.title || r.url, time: r.t })) : []; // stored in microseconds since 1601, too big for a JS number: converted in SQL
    return { tree, history };
  }
  const file = path.join(b.dir, 'places.sqlite');
  const tree = firefoxTree(readSqlite(file, 'SELECT b.id, b.type, b.parent, b.position, b.title, b.guid, p.url FROM moz_bookmarks b LEFT JOIN moz_places p ON p.id = b.fk'));
  const history = readSqlite(file, `SELECT url, title, last_visit_date / 1000 t FROM moz_places WHERE last_visit_date IS NOT NULL AND hidden = 0 ORDER BY last_visit_date DESC LIMIT ${Number(limit)}`)
    .map((r) => ({ url: r.url, title: r.title || r.url, time: r.t })); // microseconds since 1970, converted in SQL
  return { tree, history };
}

module.exports = { parseBookmarksHtml, chromeTree, firefoxTree, mergeTree, mergeHistory, parseCsv, loginsFromCsv, findBrowsers, readBrowser, readSqlite };
