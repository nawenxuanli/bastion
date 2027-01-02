// node errorpage.test.js
const assert = require('assert');
const { errorText } = require('./errorpage');

assert.equal(errorText(-105, 'ERR_NAME_NOT_RESOLVED', 'https://nope.example/x').title, "Can't find this site");
assert.match(errorText(-105, 'ERR_NAME_NOT_RESOLVED', 'https://nope.example/x').text, /nope\.example/);
const cert = errorText(-201, 'ERR_CERT_DATE_INVALID', 'https://bad.example/');
assert.equal(cert.title, "This connection isn't private");
assert.equal(cert.code, 'ERR_CERT_DATE_INVALID');
assert.equal(errorText(-106, '', 'https://a.example/').title, "You're offline");
assert.equal(errorText(-106, '', 'https://a.example/').game, true, 'offline: the game');
assert.equal(errorText(-105, '', 'https://a.example/').game, false, 'other errors: no game');
assert.equal(errorText(-106, '', 'https://a.example/').code, 'Error -106', 'no description: the number');
assert.equal(errorText(-102, '', 'https://a.example/').title, "a.example isn't answering");
assert.equal(errorText(-102, '', 'https://a.example/', true).title, "Can't reach the Tor network", 'Tor windows');
assert.equal(errorText(-20, '', 'https://ads.example/').title, 'Guard blocked this page');
assert.equal(errorText(-999, '', 'not a url').title, "This page couldn't load");
assert.match(errorText(-999, '', 'not a url').text, /not a url/, 'an address without a host is shown whole');
console.log('errorpage.test.js: all passed');
