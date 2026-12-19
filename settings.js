// Settings window (⌘,): the app-wide settings in one place, and the commands it may send.
const { app, BrowserWindow, nativeTheme } = require('electron');
const path = require('path');
const S = require('./state');
const Files = require('./files');
const Win = require('./windows');
const Guard = require('./guard');
const Commands = require('./commands');
const Menus = require('./menus');
const Updater = require('./updater');
const Import = require('./import');

// One place for the app-wide settings that also sit in menus and the Guard panel's "All sites". A change applies at once.
const settingsState = () => ({
  isDefault: app.isDefaultProtocolClient('https'), canUpdate: !!Updater.UPDATE_REPO, updateChecks: S.store.updateChecks,
  verticalTabs: S.store.verticalTabs, showBar: S.store.showBar, ytPlayer: S.store.ytPlayer, shields: { ...Guard.SHIELD_DEFAULTS, ...S.store.shieldDefaults },
});
const sendSettings = () => { if (S.settingsWin && !S.settingsWin.isDestroyed()) S.settingsWin.webContents.send('edit', settingsState()); };
// page: 'settings', or 'welcome' (the first-run window: the same commands, fewer choices). Both use this one window.
let page = null;
function showSettings(want = 'settings') {
  const title = want === 'welcome' ? 'Welcome to Bastion' : 'Settings';
  if (S.settingsWin && !S.settingsWin.isDestroyed()) {
    if (page !== want) { page = want; S.settingsWin.setTitle(title); S.settingsWin.loadFile(path.join(__dirname, 'ui', `${page}.html`)); }
    return S.settingsWin.show();
  }
  page = want;
  S.settingsWin = new BrowserWindow({ width: 560, height: 640, minWidth: 460, minHeight: 360, title, show: false, fullscreenable: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1d20' : '#f2f2f4',
    webPreferences: { preload: path.join(__dirname, 'ui', 'preload.js'), sandbox: true, contextIsolation: true } });
  S.settingsWin.setMenuBarVisibility(false);
  S.settingsWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  S.settingsWin.webContents.on('will-navigate', (e) => e.preventDefault()); // it only ever shows settings.html or welcome.html
  S.settingsWin.on('page-title-updated', (e) => e.preventDefault()); // keep the title set above
  S.settingsWin.loadFile(path.join(__dirname, 'ui', `${page}.html`));
  S.settingsWin.webContents.on('did-finish-load', () => { sendSettings(); S.settingsWin.show(); });
  S.settingsWin.on('focus', sendSettings); // a menu may have changed something meanwhile
  S.settingsWin.on('closed', () => { S.settingsWin = null; page = null; });
}
const YT_VALUES = [true, 'ask', false];
const settingsCommands = {
  set: ({ key, value } = {}) => {
    if (key === 'updateChecks' && typeof value === 'boolean') { S.store.updateChecks = value; Files.saveStore(); }
    else if (key === 'showBar' && typeof value === 'boolean') { if (value !== S.store.showBar) Commands.commands.toggleBar(); }
    else if (key === 'verticalTabs' && typeof value === 'boolean') { if (value !== S.store.verticalTabs) Commands.commands.toggleVerticalTabs(); }
    else if (key === 'ytPlayer' && YT_VALUES.includes(value)) { S.store.ytPlayer = value; Files.saveStore(); }
    else return;
    Menus.buildMenu(); // its checkboxes show these too
    sendSettings();
  },
  setShield: ({ key, value } = {}) => {
    if (!(key in Guard.SHIELD_DEFAULTS) || typeof value !== typeof Guard.SHIELD_DEFAULTS[key]) return;
    if ({ ads: ['aggressive', 'standard', 'allow'], cookies: ['cross', 'all', 'allow'] }[key]?.includes(value) === false) return;
    S.store.shieldDefaults = { ...S.store.shieldDefaults, [key]: value };
    Files.saveStore();
    Commands.sendState(); // the Guard panel shows the defaults
    sendSettings();
  },
  makeDefault: () => { app.setAsDefaultProtocolClient('http'); app.setAsDefaultProtocolClient('https'); setTimeout(() => { Menus.buildMenu(); sendSettings(); }, 1500); }, // macOS asks first
  checkForUpdates: () => Updater.checkForUpdates(true),
  openSettings: () => showSettings('settings'),
  importBrowserData: () => Import.importBrowserData(Win.frontWindow()),
  importPasswords: () => Import.importPasswords(Win.frontWindow()),
};

Object.assign(module.exports, { showSettings, settingsCommands });
