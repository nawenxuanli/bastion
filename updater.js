// Updates: checks GitHub for a newer release and installs it (Install and Restart; the signature check is in update.js).
const { app, dialog, shell, net: electronNet } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFileSync } = require('child_process');
const U = require('./update');
const Boot = require('./boot');
const S = require('./state');
const Files = require('./files');
const Win = require('./windows');
const Tabs = require('./tabs');
const Overlays = require('./overlays');
const Toast = require('./toast');
const Downloads = require('./downloads');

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
  if (!asked && S.store.updateSkipped === version) return; // told once already
  const self = canSelfInstall(release);
  const buttons = self ? ['Install and Restart', 'Open Release Page', 'Later'] : ['Open Release Page', 'Later'];
  const { response } = await dialog.showMessageBox({ type: 'info', message: `Bastion ${version} is available.`, detail: `You have version ${app.getVersion()}.`,
    buttons, defaultId: 0, cancelId: buttons.length - 1 });
  if (buttons[response] === 'Install and Restart') installUpdate(release, version);
  else if (buttons[response] === 'Open Release Page' && /^https:\/\/github\.com\//.test(release.html_url || '')) { const w = Win.frontWindow(); if (w) Tabs.createTab(w, release.html_url); else shell.openExternal(release.html_url); }
  else { S.store.updateSkipped = version; Files.saveStore(); }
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
  const bundle = appBundle(), assets = U.releaseAssets(release), w = Win.frontWindow();
  // Another profile running from this app would lose its files mid-run when the app is swapped.
  let others = [];
  try { others = execFileSync('pgrep', ['-f', `^${bundle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/Contents/MacOS/Bastion( |$)`], { encoding: 'utf8' }).split('\n').filter((p) => p && Number(p) !== process.pid); } catch {} // pgrep exits 1 when none match
  if (others.length) return dialog.showMessageBox({ type: 'info', message: "Quit Bastion's other profiles first.", detail: 'Bastion is open in another profile. Close its windows, then choose Check for Updates… again.' });
  if (!Downloads.okToQuit()) return; // before the script below, which waits for Bastion to quit
  let work = null;
  try {
    if (w) Toast.showToast(w, `Downloading Bastion ${version}…`, null, 10 * 60_000);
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
    if (!await Tabs.okToLose(Win.openPages(), 'Quit Bastion to install the update?', 'Quit and Install')) { // before the script, which waits for Bastion to quit
      fs.rmSync(work, { recursive: true, force: true });
      if (Win.live(w)) Overlays.hideView(w, w.toastView);
      return;
    }
    S.quitAgreed = true;
    spawn('/bin/sh', ['-c', U.swapScript, 'sh', ...process.argv.slice(1).filter((x) => x.startsWith('--'))], { detached: true, stdio: 'ignore', // reopens with them
      env: { ...process.env, PID: String(process.pid), APP: bundle, NEW: fresh, WORK: work, OLDVER: app.getVersion() } }).unref();
    app.quit(); // the script swaps the app once this process has gone, then opens it
  } catch (e) {
    if (work) fs.rmSync(work, { recursive: true, force: true });
    if (Win.live(w)) Overlays.hideView(w, w.toastView);
    dialog.showMessageBox({ type: 'warning', message: "Bastion couldn't install the update.", detail: e.message });
  }
}
const autoUpdateCheck = () => { if (S.store.updateChecks && Boot.PROFILE === 'default') checkForUpdates(false); };

Object.assign(module.exports, { UPDATE_REPO, checkForUpdates, autoUpdateCheck });
