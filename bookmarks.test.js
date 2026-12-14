// Run: node bookmarks.test.js
const assert = require('assert');
const B = require('./bookmarks');

let s = { bookmarks: [], folders: [] };
s = B.addBookmark(s, 'https://a.com/', 'A');
s = B.addBookmark(s, 'https://b.com/', 'B');
s = B.addBookmark(s, 'https://a.com/', 'dup');
assert.deepStrictEqual(s.bookmarks.map((b) => b.url), ['https://a.com/', 'https://b.com/'], 'appends, no duplicates');

s = B.addFolder(s, '  Work  ');
s = B.addFolder(s, '', '');
assert.strictEqual(s.folders.length, 1, 'empty name rejected');
const work = s.folders[0].id;
assert.strictEqual(s.folders[0].name, 'Work');
s = B.addFolder(s, 'Docs', work);
const docs = s.folders[1].id;
s = B.addFolder(s, 'Bad', 'missing-parent');
assert.strictEqual(s.folders.length, 2, 'unknown parent rejected');
assert.deepStrictEqual(B.folderTree(s.folders).map((f) => [f.name, f.depth]), [['Work', 0], ['Docs', 1]]);

// Cycles refused: Work into its own child, or into itself.
assert.strictEqual(B.moveFolder(s, work, docs), s);
assert.strictEqual(B.moveFolder(s, work, work), s);
assert.strictEqual(B.moveFolder(s, docs, '').folders.find((f) => f.id === docs).parent, '');

// Reorder and move into folder.
s = B.moveBookmark(s, 'https://b.com/', '', 'https://a.com/');
assert.deepStrictEqual(s.bookmarks.map((b) => b.url), ['https://b.com/', 'https://a.com/'], 'b moved before a');
s = B.moveBookmark(s, 'https://a.com/', docs);
assert.strictEqual(s.bookmarks.find((b) => b.url === 'https://a.com/').folder, docs);
assert.strictEqual(B.moveBookmark(s, 'https://a.com/', 'nope'), s, 'unknown folder rejected');

// Edit: title + folder; blank title keeps the old one.
s = B.editBookmark(s, 'https://b.com/', '  ', work);
assert.deepStrictEqual(s.bookmarks.find((b) => b.url === 'https://b.com/'), { ...s.bookmarks.find((b) => b.url === 'https://b.com/'), title: 'B', folder: work });

s = B.renameFolder(s, docs, 'Papers');
assert.strictEqual(s.folders.find((f) => f.id === docs).name, 'Papers');

// Removing Work: Papers moves to top level, Work's bookmark moves to top level, nothing deleted.
s = B.removeFolder(s, work);
assert.deepStrictEqual(s.folders.map((f) => [f.name, f.parent]), [['Papers', '']]);
assert.strictEqual(s.bookmarks.length, 2);
assert.strictEqual(s.bookmarks.find((b) => b.url === 'https://b.com/').folder, '');

// Migration from name-only folders.
assert.deepStrictEqual(B.migrateFolders(['Reading']), [{ id: 'Reading', name: 'Reading', parent: '' }]);

console.log('bookmarks.test.js: all passed');
