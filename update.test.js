// node update.test.js
const assert = require('assert');
const crypto = require('crypto');
const { releaseAssets, verifyZip } = require('./update');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const pem = publicKey.export({ type: 'spki', format: 'pem' });
const zip = crypto.randomBytes(5000);
const sig = crypto.sign(null, zip, privateKey).toString('base64');

assert.equal(verifyZip(zip, sig, pem), true, 'a signed zip passes');
assert.equal(verifyZip(zip, sig + '\n', pem), true, 'a trailing newline in the .sig file is fine');
const changed = Buffer.from(zip); changed[100] ^= 1;
assert.equal(verifyZip(changed, sig, pem), false, 'one changed byte fails');
const other = crypto.generateKeyPairSync('ed25519').privateKey;
assert.equal(verifyZip(zip, crypto.sign(null, zip, other).toString('base64'), pem), false, 'another key fails');
assert.equal(verifyZip(zip, '', pem), false, 'an empty signature fails');
assert.equal(verifyZip(zip, 'not base64 at all!', pem), false, 'garbage fails');
assert.equal(verifyZip(zip, sig, 'not a key'), false, 'a broken key fails without throwing');

const asset = (name) => ({ name, browser_download_url: `https://github.com/o/r/releases/download/v1/${name}` });
assert.deepEqual(releaseAssets({ assets: [asset('Bastion-mac.zip'), asset('Bastion-mac.zip.sig')] }),
  { zip: 'https://github.com/o/r/releases/download/v1/Bastion-mac.zip', sig: 'https://github.com/o/r/releases/download/v1/Bastion-mac.zip.sig' });
assert.equal(releaseAssets({ assets: [asset('Bastion-mac.zip')] }), null, 'no signature: no self-install');
assert.equal(releaseAssets({ assets: [asset('Bastion-arm64.zip'), asset('Bastion-arm64.zip.sig')] }), null, 'old asset names: no self-install');
assert.equal(releaseAssets({}), null);
assert.equal(releaseAssets(null), null);
console.log('update.test.js: all passed');
