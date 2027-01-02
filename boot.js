// Startup: picks this process's profile and points Electron's data folder at it. Loaded before every other module.
const { app } = require('electron');
const path = require('path');

// Each profile runs as its own Bastion process with its own data folder, so history, bookmarks, cookies, passwords and settings never mix.
// The first profile keeps the original folder; the others live in Profiles/<id> inside it, and profiles.json there lists them all.
const BASE_DATA = app.getPath('userData');
// Menus say "Bastion" (About, Hide, Quit), not the package name; the data folder stays the one named after the package.
app.setPath('userData', BASE_DATA);
app.setName('Bastion');
if (process.env.BASTION_DOWNLOAD_DIR) app.setPath('downloads', process.env.BASTION_DOWNLOAD_DIR); // env var only for tests (test/smoke.mjs)
const PROFILE_ID = /^[a-z0-9]{1,20}$/;
const PROFILE = (process.argv.find((a) => a.startsWith('--profile=')) || '').slice(10).match(PROFILE_ID)?.[0] || 'default';
if (PROFILE !== 'default') app.setPath('userData', path.join(BASE_DATA, 'Profiles', PROFILE));
if (!app.requestSingleInstanceLock()) process.exit(0); // this profile is already open: its process comes forward instead (second-instance)
if (process.argv.some((a) => a.startsWith('--bring='))) process.exit(0); // it was to come forward, but has just quit: don't start it

Object.assign(module.exports, { BASE_DATA, PROFILE_ID, PROFILE });
