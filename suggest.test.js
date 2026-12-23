// Run: node suggest.test.js
const assert = require('assert');
const { rankSuggestions } = require('./suggest');

const bookmarks = [{ url: 'https://news.ycombinator.com/', title: 'Hacker News', added: 1 }];
const history = [
  { url: 'https://www.youtube.com/', title: 'YouTube', time: 30 },
  { url: 'https://www.youtube.com/', title: 'YouTube', time: 20 },
  { url: 'https://en.wikipedia.org/wiki/YouTube', title: 'YouTube - Wikipedia', time: 25 },
  { url: 'https://news.ycombinator.com/', title: 'Hacker News', time: 10 },
];

// URL prefix beats title match; "www." is ignored.
assert.deepStrictEqual(rankSuggestions('you', bookmarks, history).map((s) => s.url),
  ['https://www.youtube.com/', 'https://en.wikipedia.org/wiki/YouTube']);
// Title match, case-insensitive; bookmark flag kept and history does not duplicate it.
assert.deepStrictEqual(rankSuggestions('HACKER', bookmarks, history),
  [{ url: 'https://news.ycombinator.com/', title: 'Hacker News', bookmarked: true }]);
// Empty and non-matching queries.
assert.deepStrictEqual(rankSuggestions('  ', bookmarks, history), []);
assert.deepStrictEqual(rankSuggestions('zzz', bookmarks, history), []);
// Limit respected.
assert.strictEqual(rankSuggestions('o', bookmarks, history, 1).length, 1);

for (const typed of ['https://git', 'www.git', 'https://www.git']) assert.equal(rankSuggestions(typed, [{ url: 'https://github.com/', title: 'x' }], []).length, 1, typed);
console.log('suggest.test.js: all passed');
