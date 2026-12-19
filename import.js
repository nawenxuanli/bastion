// Import: brings in bookmarks, history and passwords from other browsers (the file reading is in importers.js).
const path = require('path');
const fs = require('fs');
const { dialog, safeStorage, shell } = require('electron');
const I = require('./importers');
const S = require('./state');
const Win = require('./windows');
const Data = require('./data');
const Commands = require('./commands');
const Autofill = require('./autofill');

// Bookmarks go into a new "Imported from …" folder; history merges in, newest first (not in private windows' profiles,
// which keep none). Another browser's history is read from a copy, so it can stay open.
async function importBrowserData(w) {
  const parent = Win.live(w) ? w.win : undefined;
  const found = I.findBrowsers();
  const buttons = [...found.map((b) => b.name), 'Bookmarks HTML File…', 'Cancel'];
  const { response } = await dialog.showMessageBox(parent, { type: 'question', message: 'Import bookmarks and history from:', buttons, cancelId: buttons.length - 1,
    detail: `${found.length ? '' : 'No other browser found on this Mac. '}For Safari, first choose File › Export › Bookmarks in Safari, then choose Bookmarks HTML File here.` });
  if (response === buttons.length - 1) return;
  let name, tree, imported = [];
  try {
    if (response < found.length) {
      ({ name } = found[response]);
      ({ tree, history: imported } = I.readBrowser(found[response], Data.HISTORY_LIMIT));
    } else {
      const pick = await dialog.showOpenDialog(parent, { title: 'Choose a Bookmarks HTML File', properties: ['openFile'], filters: [{ name: 'Bookmarks', extensions: ['html', 'htm'] }] });
      if (pick.canceled || !pick.filePaths[0]) return;
      name = path.basename(pick.filePaths[0]).replace(/\.html?$/i, '');
      tree = I.parseBookmarksHtml(fs.readFileSync(pick.filePaths[0], 'utf8'));
    }
  } catch (e) {
    return dialog.showMessageBox(parent, { type: 'warning', message: `Bastion couldn't read ${name || 'that file'}.`, detail: e.message });
  }
  const b = I.mergeTree(Data.bmState(), tree, `Imported from ${name}`);
  if (b.added) Data.applyBookmarks(b.state);
  const h = I.mergeHistory(S.history, imported, Data.HISTORY_LIMIT);
  if (h.added) { S.history = h.history; Data.saveHistory(); Data.sendLists(); }
  const n = (k, one, many) => `${k.toLocaleString()} ${k === 1 ? one : many}`;
  dialog.showMessageBox(parent, { type: 'info', message: `Imported ${n(b.added, 'bookmark', 'bookmarks')} and ${n(h.added, 'history entry', 'history entries')} from ${name}.`,
    detail: [b.added && `The bookmarks are in the "Imported from ${name}" folder.`, b.skipped && `${n(b.skipped, 'bookmark was', 'bookmarks were')} already saved.`].filter(Boolean).join(' ') });
}

// Passwords come from the CSV file browsers export. It holds them in plain text, so Bastion offers to trash it after.
// A login already saved for the same site and username is kept as it is.
async function importPasswords(w) {
  const parent = Win.live(w) ? w.win : undefined;
  const intro = await dialog.showMessageBox(parent, { type: 'info', message: 'Import passwords from a CSV file', buttons: ['Choose CSV File…', 'Cancel'], cancelId: 1,
    detail: 'First export your passwords from the other browser:\n• Chrome, Brave, Edge: Settings › Passwords (or Password Manager) › Export passwords\n• Safari: File › Export › Passwords\n• Firefox: Passwords › ⋯ › Export Passwords' });
  if (intro.response !== 0) return;
  const pick = await dialog.showOpenDialog(parent, { title: 'Choose the Password CSV File', properties: ['openFile'], filters: [{ name: 'CSV', extensions: ['csv'] }] });
  const file = pick.filePaths?.[0];
  if (pick.canceled || !file) return;
  let logins;
  try { logins = I.loginsFromCsv(fs.readFileSync(file, 'utf8')); } catch (e) { return dialog.showMessageBox(parent, { type: 'warning', message: "Bastion couldn't read that file.", detail: e.message }); }
  if (!logins) return dialog.showMessageBox(parent, { type: 'warning', message: "That file isn't a password export.", detail: 'It needs url and password columns, like the CSV files Chrome, Safari and Firefox export.' });
  if (!safeStorage.isEncryptionAvailable()) return dialog.showMessageBox(parent, { type: 'warning', message: "Bastion can't encrypt passwords right now.", detail: 'macOS Keychain is unavailable. Nothing was imported.' });
  let added = 0, kept = 0;
  const now = Date.now();
  for (const l of logins) {
    const origin = Autofill.originOf(l.url);
    if (!origin) continue;
    if (S.passwords.some((p) => p.origin === origin && p.username === l.username)) { kept++; continue; }
    S.passwords.push({ id: Autofill.newId(), origin, username: l.username.slice(0, 500), enc: Autofill.seal(l.password.slice(0, 1000)), created: now, used: 0 });
    added++;
  }
  if (added) { Autofill.savePasswords(); Data.sendLists(); Commands.sendState(); }
  const { response } = await dialog.showMessageBox(parent, { type: 'info', buttons: ['Move CSV to Trash', 'Keep It'], defaultId: 0, cancelId: 1,
    message: `Imported ${added.toLocaleString()} password${added === 1 ? '' : 's'}.`,
    detail: `${kept ? `${kept.toLocaleString()} ${kept === 1 ? 'was' : 'were'} already saved and left as they are. ` : ''}The CSV file holds your passwords in plain text, so anyone who opens it can read them. Move it to the Trash, then empty the Trash.` });
  if (response === 0) shell.trashItem(file).catch(() => {});
}

Object.assign(module.exports, { importBrowserData, importPasswords });
