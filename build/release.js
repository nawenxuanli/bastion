// Makes the release files from the packaged app: dist/Bastion-mac.zip and dist/Bastion-mac.zip.sig (see update.js).
//   node build/release.js            zip and sign dist/Bastion-darwin-universal/Bastion.app (run `npm run package` first)
//   node build/release.js --new-key  create the release key, once: the private half in ~/.config/bastion/, the public
//                                    half in update-key.pem (commit it; it ships in the app)
// Keep a copy of the private key somewhere safe, like a password manager. Without it, no later release can install
// itself: everyone would have to download it by hand once.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { ZIP, verifyZip } = require('../update');

const root = path.join(__dirname, '..');
const keyFile = process.env.BASTION_RELEASE_KEY || path.join(os.homedir(), '.config', 'bastion', 'release-key.pem');
const pubFile = path.join(root, 'update-key.pem');

if (process.argv.includes('--new-key')) {
  if (fs.existsSync(keyFile)) throw new Error(`${keyFile} already exists; it signs every release, so it isn't replaced.`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(pubFile, publicKey.export({ type: 'spki', format: 'pem' }));
  console.log(`Private key: ${keyFile} (back it up)\nPublic key: ${pubFile} (commit it)`);
  process.exit(0);
}

const appPath = path.join(root, 'dist', 'Bastion-darwin-universal', 'Bastion.app');
const zip = path.join(root, 'dist', ZIP);
const version = require('../package.json').version;
const built = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(appPath, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
if (built !== version) throw new Error(`The packaged app is ${built}, package.json says ${version}: run npm run package.`);
if (!fs.existsSync(pubFile)) throw new Error('No update-key.pem: run node build/release.js --new-key first, then npm run package.');
fs.rmSync(zip, { force: true });
execFileSync('ditto', ['-c', '-k', '--keepParent', appPath, zip]);
const data = fs.readFileSync(zip);
const sig = crypto.sign(null, data, crypto.createPrivateKey(fs.readFileSync(keyFile))).toString('base64');
if (!verifyZip(data, sig, fs.readFileSync(pubFile, 'utf8'))) throw new Error("The release key doesn't match update-key.pem.");
fs.writeFileSync(`${zip}.sig`, sig + '\n');
console.log(`${zip}\n${zip}.sig\nAttach both to the v${version} release.`);
