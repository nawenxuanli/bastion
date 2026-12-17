// Run: node logins.test.js
const assert = require('assert');
const { related } = require('./logins');

const yes = [
  ['https://example.com', 'https://www.example.com'],
  ['https://www.example.com', 'https://example.com'],
  ['https://example.com', 'https://login.example.com'],
  ['https://login.example.com', 'https://example.com'],
  ['http://example.com', 'https://example.com'], // an http login may fill the https page
  ['https://bank.co.uk', 'https://login.bank.co.uk'],
  ['http://localhost:3000', 'http://localhost:4000'], // same host, another port
];
const no = [
  ['https://example.com', 'https://example.com'], // same origin is handled before related() is asked
  ['https://example.com', 'http://example.com'], // never an https login into an http page
  ['https://example.com', 'https://evil-example.com'],
  ['https://example.com', 'https://example.com.evil.net'],
  ['https://a.example.com', 'https://b.example.com'], // siblings
  ['https://bank.co.uk', 'https://co.uk'], // a public suffix is no parent site
  ['https://alice.github.io', 'https://bob.github.io'],
  ['https://alice.github.io', 'https://github.io'],
  ['https://192.168.1.10', 'https://192.168.1.11'],
  ['', 'https://example.com'],
];
for (const [s, p] of yes) assert.strictEqual(related(s, p), true, `${s} -> ${p} should match`);
for (const [s, p] of no) assert.strictEqual(related(s, p), false, `${s} -> ${p} should not match`);
console.log('logins.test.js: all passed');
