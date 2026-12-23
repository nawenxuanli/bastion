// node importers.test.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const I = require('./importers');

// --- bookmarks HTML (Safari, Firefox, Chrome exports)
const html = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<DL><p>
  <DT><H3 ADD_DATE="1">Favorites</H3>
  <DL><p>
    <DT><A HREF="https://a.example/" ADD_DATE="1">A &amp; B</A>
    <DT><H3>Deep</H3>
    <DL><p><DT><A HREF="https://b.example/x?y=1&amp;z=2">B</A></DL><p>
    <DT><A HREF="javascript:alert(1)">bookmarklet</A>
  </DL><p>
  <DT><A HREF="https://c.example/">C</A>
</DL><p>`;
const t = I.parseBookmarksHtml(html);
assert.equal(t.children.length, 2);
assert.equal(t.children[0].name, 'Favorites');
assert.deepEqual(t.children[0].children[0], { url: 'https://a.example/', title: 'A & B' });
assert.equal(t.children[0].children[1].name, 'Deep');
assert.equal(t.children[0].children[1].children[0].url, 'https://b.example/x?y=1&z=2', 'entities decoded in addresses');
assert.equal(t.children[0].children.length, 2, 'javascript: bookmarklets are left out');
assert.equal(t.children[1].url, 'https://c.example/', 'a bookmark after a nested folder lands back at the top');

assert.equal(I.parseBookmarksHtml('<DL><DT><A HREF="https://a.example/">caf&#xe9; &#233; &apos; &#99999999;</A></DL>').children[0].title, 'café é \' &#99999999;', 'hex codes read; an impossible one is left as written');

// --- Chrome Bookmarks JSON
const chrome = I.chromeTree({ roots: {
  bookmark_bar: { type: 'folder', name: 'Bookmarks bar', children: [{ type: 'url', name: 'A', url: 'https://a.example/' }, { type: 'folder', name: 'Work', children: [{ type: 'url', name: 'W', url: 'https://w.example/' }] }, { type: 'url', name: 'settings', url: 'chrome://settings' }] },
  other: { type: 'folder', name: 'Other', children: [] },
  synced: { type: 'folder', name: 'Mobile', children: [{ type: 'url', name: 'M', url: 'https://m.example/' }] },
} });
assert.deepEqual(chrome.children.map((c) => c.name), ['Bookmarks Bar', 'Mobile Bookmarks'], 'empty roots skipped');
assert.equal(chrome.children[0].children.length, 2, 'chrome:// left out');

// --- merging into Bastion's bookmarks
const s0 = { bookmarks: [{ url: 'https://a.example/', title: 'mine', added: 1, folder: '' }], folders: [] };
const m = I.mergeTree(s0, chrome, 'Imported from Chrome');
assert.equal(m.added, 2);
assert.equal(m.skipped, 1, 'already bookmarked: skipped');
assert.equal(m.state.bookmarks.find((b) => b.url === 'https://a.example/').title, 'mine', 'existing bookmark untouched');
const top = m.state.folders.find((f) => f.name === 'Imported from Chrome');
assert.equal(top.parent, '');
const bar = m.state.folders.find((f) => f.name === 'Bookmarks Bar');
assert.equal(bar.parent, top.id);
assert.equal(m.state.bookmarks.find((b) => b.url === 'https://w.example/').folder, m.state.folders.find((f) => f.name === 'Work').id);
const again = I.mergeTree(m.state, chrome, 'Imported from Chrome');
assert.equal(again.added, 0);
assert.equal(again.state, m.state, 'importing twice adds nothing, not even empty folders');
const partial = I.mergeTree(s0, { name: '', children: [{ name: 'Old', children: [{ url: 'https://a.example/' }] }, { url: 'https://n.example/' }] }, 'X');
assert.ok(!partial.state.folders.some((f) => f.name === 'Old'), 'a folder with nothing new is skipped');
assert.equal(partial.skipped, 1);

const blank = I.mergeTree({ bookmarks: [], folders: [] }, { children: [{ name: 'Real', children: [{ url: 'https://a.example/' }] }, { name: '  ', children: [{ url: 'https://b.example/' }] }] }, 'X');
assert.notEqual(blank.state.bookmarks[0].folder, blank.state.bookmarks[1].folder, 'a folder with a blank name gets its own folder');

// --- history
const h = I.mergeHistory([{ url: 'https://a.example/', title: 'a', time: 50 }], [
  { url: 'https://a.example/', title: 'dup', time: 100 }, { url: 'https://b.example/', title: 'b', time: 80 }, { url: 'https://c.example/', title: 'c', time: 10 }, { url: 'file:///x', title: 'f', time: 90 },
], 3);
assert.deepEqual(h.history.map((x) => x.url), ['https://b.example/', 'https://a.example/', 'https://c.example/'], 'newest first, no duplicates, no file:');
assert.equal(h.added, 2);
assert.equal(I.mergeHistory([], [{ url: 'https://a.example/', time: 1 }, { url: 'https://b.example/', time: 2 }], 1).added, 1, 'over the limit: only what fits counts');

// --- password CSV
assert.deepEqual(I.parseCsv('a,"b,c","d ""q"""\r\n"multi\nline",2,3\n'), [['a', 'b,c', 'd "q"'], ['multi\nline', '2', '3']]);
assert.deepEqual(I.loginsFromCsv('name,url,username,password,note\nX,https://x.example/login,me,p@ss,\nY,android://app,u,p,\nZ,https://z.example,,,\n'),
  [{ url: 'https://x.example/login', username: 'me', password: 'p@ss' }], 'Chrome format; non-web and empty passwords left out');
assert.deepEqual(I.loginsFromCsv('\uFEFFTitle,URL,Username,Password,Notes,OTPAuth\nS,https://s.example/,sam,"pa,ss",,\n'),
  [{ url: 'https://s.example/', username: 'sam', password: 'pa,ss' }], 'Safari format with a BOM');
assert.deepEqual(I.loginsFromCsv('"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\n"https://f.example","fox","pw",,"https://f.example","{1}","1","1","1"\n'),
  [{ url: 'https://f.example', username: 'fox', password: 'pw' }], 'Firefox format');
assert.equal(I.loginsFromCsv('a,b\n1,2\n'), null, 'not a password file');
assert.equal(I.loginsFromCsv(''), null);

assert.deepEqual(I.loginsFromCsv('url,username,password\nexample.com,me,pw\nandroid://com.x.y,u,p\n'), [{ url: 'https://example.com', username: 'me', password: 'pw' }], 'an address without https://');

// --- reading real browser files: a fake Application Support with Chrome and Firefox
const { DatabaseSync } = require('node:sqlite');
const sup = fs.mkdtempSync(path.join(os.tmpdir(), 'bastion-imp-test-'));
try {
  const cdir = path.join(sup, 'Google/Chrome/Profile 1');
  fs.mkdirSync(cdir, { recursive: true });
  fs.writeFileSync(path.join(sup, 'Google/Chrome/Local State'), JSON.stringify({ profile: { last_used: 'Profile 1' } }));
  fs.writeFileSync(path.join(cdir, 'Bookmarks'), JSON.stringify({ roots: { bookmark_bar: { type: 'folder', children: [{ type: 'url', name: 'A', url: 'https://a.example/' }] } } }));
  let db = new DatabaseSync(path.join(cdir, 'History'));
  db.exec('CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, last_visit_time INTEGER, hidden INTEGER DEFAULT 0)');
  const chromeTime = (ms) => (BigInt(ms) + 11644473600000n) * 1000n; // too big for a JS number, like Chrome's real values
  db.prepare('INSERT INTO urls (url, title, last_visit_time) VALUES (?, ?, ?)').run('https://old.example/', 'Old', chromeTime(1_700_000_000_000));
  db.prepare('INSERT INTO urls (url, title, last_visit_time) VALUES (?, ?, ?)').run('https://new.example/', 'New', chromeTime(1_800_000_000_000));
  db.prepare('INSERT INTO urls (url, title, last_visit_time, hidden) VALUES (?, ?, ?, 1)').run('https://hidden.example/', 'H', chromeTime(1_900_000_000_000));
  db.close();
  const fdir = path.join(sup, 'Firefox/Profiles/abc.default-release');
  fs.mkdirSync(fdir, { recursive: true });
  db = new DatabaseSync(path.join(fdir, 'places.sqlite'));
  db.exec(`CREATE TABLE moz_places (id INTEGER PRIMARY KEY, url TEXT, title TEXT, last_visit_date INTEGER, hidden INTEGER DEFAULT 0);
    CREATE TABLE moz_bookmarks (id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title TEXT, guid TEXT);
    INSERT INTO moz_places VALUES (1, 'https://f1.example/', 'F1', 1800000000000000, 0), (2, 'place:sort=8', 'Recent', NULL, 0), (3, 'https://f2.example/', 'F2', NULL, 0);
    INSERT INTO moz_bookmarks VALUES (1, 2, NULL, 0, 0, '', 'root________'), (2, 2, NULL, 1, 0, 'menu', 'menu________'), (3, 2, NULL, 1, 1, 'toolbar', 'toolbar_____'),
      (4, 2, NULL, 1, 2, 'tags', 'tags________'), (5, 1, 3, 3, 1, 'Second', 'b1'), (6, 1, 1, 3, 0, 'First', 'b2'), (7, 1, 2, 2, 0, 'Smart', 'b3');`);
  db.close();
  const found = I.findBrowsers(sup);
  assert.deepEqual(found.map((b) => b.name), ['Chrome', 'Firefox']);
  assert.ok(found[0].dir.endsWith('Profile 1'), "Chrome's last used profile");
  const c = I.readBrowser(found[0], 10);
  assert.equal(c.tree.children[0].children[0].url, 'https://a.example/');
  assert.deepEqual(c.history.map((x) => x.url), ['https://new.example/', 'https://old.example/'], 'hidden left out, newest first');
  assert.equal(c.history[0].time, 1_800_000_000_000, 'Chrome time converted');
  assert.equal(I.readBrowser(found[0], 1).history.length, 1, 'limit');
  const f = I.readBrowser(found[1], 10);
  assert.deepEqual(f.tree.children.map((x) => x.name), ['Bookmarks Toolbar'], 'empty menu (only a place: query) and tags left out');
  assert.deepEqual(f.tree.children[0].children.map((x) => x.title), ['First', 'Second'], 'in position order');
  assert.deepEqual(f.history, [{ url: 'https://f1.example/', title: 'F1', time: 1_800_000_000_000 }]);
  assert.ok(fs.existsSync(path.join(cdir, 'History')), 'the original file is untouched');
} finally { fs.rmSync(sup, { recursive: true, force: true }); }

console.log('importers.test.js: all passed');
