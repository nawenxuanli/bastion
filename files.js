// Saved files: safe JSON writes and reads in this profile's data folder, and the settings file (shields.json).
const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const S = require('./state');

// Saved data: written whole to a .tmp file, then renamed over the old one, so a crash or full disk mid-write never
// leaves half a file. A file that's there but can't be read is set aside as .bad-<time>, so saving the empty fallback
// afterwards never overwrites what's left of it.
const writeJson = (file, data) => { fs.writeFileSync(`${file}.tmp`, JSON.stringify(data)); fs.renameSync(`${file}.tmp`, file); };
function loadJson(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return fallback; } // not there yet
  try { return JSON.parse(text); } catch { try { fs.renameSync(file, `${file}.bad-${Date.now()}`); } catch {} return fallback; }
}
const dataFile = (name) => path.join(app.getPath('userData'), name);
const readJson = (name) => loadJson(dataFile(name), []);

// Guard settings and the other app settings (S.store).
const storePath = () => path.join(app.getPath('userData'), 'shields.json');
const loadStore = () => { S.store = { ...S.store, ...loadJson(storePath(), {}) }; };
const saveStore = () => writeJson(storePath(), S.store);

Object.assign(module.exports, { storePath, writeJson, loadJson, dataFile, readJson, loadStore, saveStore });
