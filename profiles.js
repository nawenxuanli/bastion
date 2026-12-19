// Profiles: each profile is its own Bastion process with its own data folder; switching, adding, editing and deleting them.
const { app, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const Boot = require('./boot');
const Files = require('./files');
const Win = require('./windows');
const Tabs = require('./tabs');
const Overlays = require('./overlays');
const Commands = require('./commands');
const Menus = require('./menus');

const PROFILE_COLORS = { Orange: '#e0561a', Blue: '#3b7ddd', Green: '#2e9e6a', Purple: '#8a5cd8', Pink: '#d64f8c', Teal: '#1f9aa5', Yellow: '#b8900f', Grey: '#6f7179' };
const profilesFile = path.join(Boot.BASE_DATA, 'profiles.json');
const profileDir = (id) => (id === 'default' ? Boot.BASE_DATA : path.join(Boot.BASE_DATA, 'Profiles', id));
function profiles() { // read fresh each time: other profiles' processes add and delete too
  let list = [];
  const saved = Files.loadJson(profilesFile, []);
  if (Array.isArray(saved)) list = saved.filter((p) => Boot.PROFILE_ID.test(p?.id) && p.name);
  if (!list.some((p) => p.id === 'default')) list.unshift({ id: 'default', name: 'Person 1', color: PROFILE_COLORS.Orange });
  return list;
}
let myProfile = null; // this process's own entry, cached: the toolbar asks on every state update
const thisProfile = () => (myProfile ||= profiles().find((p) => p.id === Boot.PROFILE) || { id: Boot.PROFILE, name: 'Profile', color: PROFILE_COLORS.Grey });
const saveProfiles = (list) => { Files.writeJson(profilesFile, list); myProfile = null; };

// Opening another profile starts its process, or (single-instance lock) has its running process open a window.
function openProfile(id, from) {
  if (id === Boot.PROFILE) return Win.createWindow(Tabs.besides(from));
  // shortcut: each open profile is its own process, so it gets its own Dock icon; one process for all would mean per-profile state everywhere
  const args = [...(process.defaultApp ? [app.getAppPath()] : []), ...process.argv.filter((a) => a.startsWith('--user-data-dir=')), `--profile=${id}`];
  spawn(process.execPath, args, { detached: true, stdio: 'ignore' }).unref();
}
function addProfile(from) {
  const list = profiles();
  let n = list.length + 1;
  while (list.some((p) => p.name === `Person ${n}`)) n++;
  const used = new Set(list.map((p) => p.color));
  const id = Date.now().toString(36);
  saveProfiles([...list, { id, name: `Person ${n}`, color: Object.values(PROFILE_COLORS).find((c) => !used.has(c)) || PROFILE_COLORS.Grey }]);
  Menus.buildMenu();
  openProfile(id, from);
}
// A running profile's process holds Chromium's SingletonLock link in its folder, pointing at "<host>-<pid>".
function profileRunning(id) {
  try { process.kill(+fs.readlinkSync(path.join(profileDir(id), 'SingletonLock')).split('-').pop(), 0); return true; } catch { return false; }
}
function deleteProfile(id, w) {
  const p = profiles().find((x) => x.id === id);
  if (!p || id === 'default' || id === Boot.PROFILE || !Win.live(w)) return;
  if (profileRunning(id)) return dialog.showMessageBox(w.win, { message: `${p.name} is open`, detail: 'Close its windows, then delete it.' });
  if (!Commands.ask(w, `Delete ${p.name}?`, 'Its history, bookmarks, passwords, cookies and settings are removed from this Mac. This can’t be undone.', 'Delete')) return;
  saveProfiles(profiles().filter((x) => x.id !== id));
  fs.rm(profileDir(id), { recursive: true, force: true }, () => {});
  Menus.buildMenu();
}
function showProfileEditor(w) {
  if (!Win.live(w)) return;
  const p = thisProfile();
  Overlays.hideOverlays(w);
  const [width] = w.win.getContentSize();
  w.win.contentView.addChildView(w.editView);
  w.editView.setBounds({ x: Math.max(8, width - Overlays.EDIT_W - 8), y: Win.uiTop() - 4, width: Overlays.EDIT_W, height: Overlays.EDIT_H });
  w.editView.webContents.send('edit', { profile: true, title: p.name, folder: p.color, tree: Object.entries(PROFILE_COLORS).map(([name, id]) => ({ name, id, depth: 0 })) });
  w.editView.setVisible(true);
  w.editView.webContents.focus();
}
function profileItems(getW) {
  const list = profiles();
  const others = list.filter((p) => p.id !== 'default' && p.id !== Boot.PROFILE);
  return [
    ...list.map((p) => ({ label: p.name, type: 'checkbox', checked: p.id === Boot.PROFILE, click: () => { Menus.buildMenu(); openProfile(p.id, getW()); } })),
    { type: 'separator' },
    { label: 'Edit Profile…', click: () => showProfileEditor(getW()) },
    { label: 'Add Profile', click: () => addProfile(getW()) },
    { label: 'Delete Profile', submenu: others.length ? others.map((p) => ({ label: `${p.name}…`, click: () => deleteProfile(p.id, getW()) })) : [{ label: 'No other profiles', enabled: false }] },
  ];
}

app.on('second-instance', () => app.whenReady().then(() => openProfile(Boot.PROFILE, Win.focusedW())));
app.on('did-become-active', () => { if (app.isReady()) Menus.buildMenu(); }); // another profile may have added or renamed one

Object.assign(module.exports, { PROFILE_COLORS, profiles, thisProfile, saveProfiles, openProfile, profileItems });
