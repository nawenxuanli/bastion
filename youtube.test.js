// node youtube.test.js
const assert = require('assert');
const { ytTarget, playerUrl, ytKey } = require('./youtube');

const v = 'dQw4w9WgXcQ';
assert.deepEqual(ytTarget(`https://www.youtube.com/watch?v=${v}`), { id: v, list: null, t: 0, short: false });
assert.deepEqual(ytTarget(`https://youtu.be/${v}?t=90`), { id: v, list: null, t: 90, short: false });
assert.deepEqual(ytTarget(`https://m.youtube.com/watch?feature=share&v=${v}&t=1h2m3s`), { id: v, list: null, t: 3723, short: false }, 'v not first; h/m/s time');
assert.deepEqual(ytTarget(`https://www.youtube.com/shorts/${v}`), { id: v, list: null, t: 0, short: true });
assert.deepEqual(ytTarget(`https://www.youtube.com/live/${v}?start=5`), { id: v, list: null, t: 5, short: false });
assert.deepEqual(ytTarget(`https://www.youtube.com/watch?v=${v}&list=PLabc_123`), { id: v, list: 'PLabc_123', t: 0, short: false });
assert.deepEqual(ytTarget('https://www.youtube.com/playlist?list=PLabc_123'), { id: null, list: 'PLabc_123', t: 0, short: false });
assert.equal(ytTarget(`https://www.youtube.com/watch?v=${v}x`), null, 'a 12-character id is not a video');
assert.equal(ytTarget('https://www.youtube.com/'), null, 'home page');
assert.equal(ytTarget('https://www.youtube.com/@channel'), null, 'channel page');
assert.equal(ytTarget(`https://notyoutube.com/watch?v=${v}`), null, 'another site');
assert.equal(ytTarget(`http://www.youtube.com/watch?v=${v}`), null, 'http is left alone');
assert.equal(ytTarget(`https://www.youtube.com/results?search_query=x&list=PLabc_123`), null, 'a list on a search page');
assert.equal(ytTarget(`https://www.youtube.com/watch?v=${v}&list=bad<list>`).list, null, 'a malformed list is dropped');

assert.equal(playerUrl({ id: v, list: null, t: 0, short: false }), `bastion://player/${v}`);
assert.equal(playerUrl({ id: v, list: 'PL1', t: 30, short: true }), `bastion://player/${v}?list=PL1&t=30&short=1`);
assert.equal(playerUrl({ id: null, list: 'PL1', t: 0 }), 'bastion://player/?list=PL1');
assert.equal(ytKey({ id: v }), v);
assert.equal(ytKey({ id: null, list: 'PL1' }), 'list:PL1');
assert.equal(ytKey(null), null);
console.log('youtube.test.js: all passed');
