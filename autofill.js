// Passwords and autofill: saving and filling logins, addresses and cards, encrypted with the macOS keychain, behind Touch ID or the Mac password.
const { app, ipcMain, Menu, dialog, clipboard, safeStorage, systemPreferences } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { related } = require('./logins');
const S = require('./state');
const Files = require('./files');
const Win = require('./windows');
const Data = require('./data');
const Tabs = require('./tabs');
const Toast = require('./toast');
const Commands = require('./commands');
const Private = require('./private');

// Logins are kept in passwords.json, each password encrypted with a key from the macOS Keychain (safeStorage), so the
// file alone reveals nothing. Addresses and cards are kept the same way in autofill.json (each whole entry encrypted;
// card security codes are never kept). ui/pwfill.js runs in pages: it reports a login when one is submitted, or when
// the page moves on after a password was typed (offered for saving in a toast, never from private or Tor windows), and
// an address or card submitted in a form; and it fills what you pick from the key button in the address bar. Filling
// only happens when you ask. A login fills its own site, or a related one (www. or not, a subdomain or parent domain),
// never an https login into an http page; cards only fill secure (https) pages. Showing or copying a password, and
// filling or copying a card, asks for Touch ID, or the Mac's login password on Macs without it.
let pendingUser = new Map(); // webContents id -> { username, at, origin }: two-step logins give the username a page before
const typed = new Map(); // webContents id -> { origin, username, password }: typed, not submitted yet
let authUntil = 0;
const watchedPw = new Set();
const ADDRESS_KEYS = ['name', 'organization', 'street', 'city', 'state', 'zip', 'country', 'phone', 'email'];
const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const seal = (s) => safeStorage.encryptString(s).toString('base64');
const unseal = (enc) => { try { return safeStorage.decryptString(Buffer.from(enc, 'base64')); } catch { return null; } };
const savePasswords = () => Files.writeJson(Files.dataFile('passwords.json'), S.passwords);
// An entry that couldn't be decrypted (Keychain refused) keeps its old `enc`, so saving never loses it.
const sealAll = (list) => list.map(({ data, enc, ...e }) => ({ ...e, enc: data ? seal(JSON.stringify(data)) : enc }));
const saveAutofill = () => Files.writeJson(Files.dataFile('autofill.json'), { addresses: sealAll(S.addresses), cards: sealAll(S.cards) });
function loadAutofill() {
  let f = {};
  f = Files.loadJson(Files.dataFile('autofill.json'), {}) || {};
  const open = (list) => (Array.isArray(list) ? list : []).map((e) => {
    try { return { ...e, data: JSON.parse(unseal(e.enc)) || null }; } catch { return { ...e, data: null }; }
  });
  S.addresses = open(f.addresses);
  S.cards = open(f.cards);
}
const originOf = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.origin : ''; } catch { return ''; } };
const reveal = (p) => unseal(p.enc);
const hostLabel = (origin) => { try { return new URL(origin).host; } catch { return origin; } };
const loginsFor = (url) => { const o = originOf(url); return o ? S.passwords.filter((p) => p.origin === o) : []; };
const relatedFor = (url) => { const o = originOf(url); return o ? S.passwords.filter((p) => related(p.origin, o)) : []; };
const usable = (list) => list.filter((e) => e.data);
const firstLine = (s) => String(s || '').split('\n')[0];
const addressLabel = (a) => [a.data.name, firstLine(a.data.street), a.data.city].filter(Boolean).join(', ') || '(address)';
const cardBrand = (n) => (/^4/.test(n) ? 'Visa' : /^(5[1-5]|2[2-7])/.test(n) ? 'Mastercard' : /^3[47]/.test(n) ? 'Amex' : /^6(011|5)/.test(n) ? 'Discover' : 'Card');
const cardLabel = (c) => `${cardBrand(c.data.number)} •••• ${c.data.number.slice(-4)}${c.data.exp ? ` · ${c.data.exp}` : ''}`;
const luhn = (n) => /^\d{12,19}$/.test(n) && [...n].reverse().reduce((sum, d, i) => sum + (i % 2 ? [0, 2, 4, 6, 8, 1, 3, 5, 7, 9][d] : +d), 0) % 10 === 0;
// Cards fill only pages whose connection is secure (localhost counts, as browsers treat it).
const secureFor = (url) => { try { const u = new URL(url); return u.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || u.hostname.endsWith('.localhost'); } catch { return false; } };
// 'MM/YY' from '3/27', '03/2027', '0327' and the like; '' if it isn't a date.
function normalExp(x) {
  const m = String(x || '').replace(/\s/g, '').match(/^(\d{1,2})[/-]?(\d{2}|\d{4})$/);
  if (!m || +m[1] < 1 || +m[1] > 12) return '';
  return `${m[1].padStart(2, '0')}/${m[2].slice(-2)}`;
}
function cleanAddress(x) {
  if (!x || typeof x !== 'object') return null;
  const a = Object.fromEntries(ADDRESS_KEYS.map((k) => [k, typeof x[k] === 'string' ? x[k].trim().slice(0, 500) : '']));
  return a.name || a.street ? a : null;
}
function cleanCard(x, keepNumber) {
  if (!x || typeof x !== 'object') return null;
  const number = String(x.number || '').replace(/[\s-]/g, '') || keepNumber || '';
  if (!luhn(number)) return null;
  return { name: String(x.name || '').trim().slice(0, 200), number, exp: normalExp(x.exp) };
}
const sameAddress = (a, b) => ['street', 'zip'].every((k) => (a[k] || '').toLowerCase().replace(/\s+/g, ' ') === (b[k] || '').toLowerCase().replace(/\s+/g, ' '));

// Touch ID, or the login password on Macs without it, before a password is shown or copied or a card is used; then
// not again for a minute. The prompt is the system's own (LocalAuthentication). It gives up after two minutes.
const OWNER_AUTH = `ObjC.import('LocalAuthentication');
function run(argv) {
  const c = $.LAContext.alloc.init;
  if (!c.canEvaluatePolicyError(2, Ref())) return 'none';
  let done = null;
  c.evaluatePolicyLocalizedReasonReply(2, argv[0], (ok) => { done = ok ? 'ok' : 'no'; });
  const wait = () => $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1));
  const limit = Date.now() + 120000;
  while (done === null && Date.now() < limit) wait();
  if (done === null) { c.invalidate; while (done === null) wait(); }
  return done;
}`;
function ownerAuth(reason) {
  return new Promise((resolve) => {
    const p = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', OWNER_AUTH, `${reason} in Bastion`]);
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => resolve(false));
    p.on('close', () => resolve(['ok', 'none'].includes(out.trim()))); // 'none': the Mac has no login password to ask for
  });
}
// The usual prompt: BastionAuth.app (native/auth.swift), an app bundle named Bastion, so the system prompt names Bastion
// and offers Touch ID with the password as fallback. Without it (a dev run before `npm run helper`), Electron's Touch
// ID prompt or the osascript one below.
const AUTH_HELPER = path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, 'native'), 'BastionAuth.app', 'Contents', 'MacOS', 'Bastion');
function helperAuth(reason) {
  return new Promise((resolve) => {
    const p = spawn(AUTH_HELPER, [reason]);
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => resolve(null)); // couldn't start: fall back
    p.on('close', () => { const r = out.trim(); resolve(r === 'ok' || r === 'none' ? true : r === 'no' ? false : null); });
  });
}
async function authorize(reason) {
  if (Date.now() < authUntil) return true;
  const viaHelper = fs.existsSync(AUTH_HELPER) ? await helperAuth(reason) : null;
  const ok = viaHelper !== null ? viaHelper : systemPreferences.canPromptTouchID()
    ? await systemPreferences.promptTouchID(reason).then(() => true, () => false)
    : await ownerAuth(reason);
  if (ok) authUntil = Date.now() + 60_000;
  return ok;
}
function watchPasswords(s) {
  s.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'ui', 'pwfill.js') });
}
// From ui/pwfill.js, in any frame of a tab: the page, or an iframe in it (an embedded sign-in form, payment fields).
// What it reports is tied to that frame's own origin (e.senderFrame.url), never the page's.
const pwTab = (e) => (e.senderFrame ? Win.tabOf(e.sender.id) || null : null);
const CC_KINDS = ['ccnumber', 'ccname', 'ccexp', 'ccmonth', 'ccyear'];
const frameKey = (f) => `${f.processId}:${f.routingId}`;
const alive = (f) => { try { return !!f && !f.detached && !!f.url; } catch { return false; } };
// The tab's frames that have a form Bastion can fill ({ frame, address, cc: [card field kinds], pw }), the page first.
function formFrames(tab) {
  if (!tab?.frames) return [];
  const out = [];
  for (const [k, x] of tab.frames) { if (alive(x.frame)) out.push(x); else tab.frames.delete(k); }
  const top = frameKey(tab.view.webContents.mainFrame);
  return out.sort((a, b) => (frameKey(b.frame) === top) - (frameKey(a.frame) === top));
}
const addressFrames = (tab) => formFrames(tab).filter((x) => x.address);
// Cards only go to a secure page, and only into secure frames of it.
const cardFrames = (tab) => (tab && secureFor(tab.view.webContents.getURL()) ? formFrames(tab).filter((x) => x.cc.length && secureFor(x.frame.url)) : []);
// The frame with a sign-up (or change-password) form, the page's own first.
const signupFrame = (tab) => formFrames(tab).find((x) => x.newpw)?.frame;
const hasCardForm = (tab) => cardFrames(tab).some((x) => x.cc.includes('ccnumber'));
// Sign-in forms embedded from another site than the page's: [{ frame, origin, logins }], one per site.
function embeddedLogins(tab) {
  const top = originOf(tab?.view.webContents.getURL() || '');
  const seen = new Set();
  return formFrames(tab).filter((x) => x.pw).flatMap((x) => {
    const origin = originOf(x.frame.url);
    if (!origin || origin === top || seen.has(origin)) return [];
    seen.add(origin);
    return [{ frame: x.frame, origin, logins: S.passwords.filter((p) => p.origin === origin || related(p.origin, origin)) }];
  });
}
ipcMain.on('pw-user', (e, username) => {
  if (pwTab(e) && typeof username === 'string') pendingUser.set(e.sender.id, { username: username.slice(0, 500), at: Date.now(), origin: originOf(e.senderFrame.url) });
});
ipcMain.on('pw-typed', (e, login) => {
  const tab = pwTab(e);
  if (!tab || Private.isPrivate(tab.w)) return;
  if (typeof login?.password !== 'string' || !login.password) { typed.delete(e.sender.id); return; }
  typed.set(e.sender.id, { origin: originOf(e.senderFrame.url), username: String(login.username || '').slice(0, 500), password: login.password.slice(0, 1000) });
});
ipcMain.on('pw-submit', (e, login) => {
  const tab = pwTab(e);
  typed.delete(e.sender.id);
  if (!tab || Private.isPrivate(tab.w) || typeof login?.password !== 'string' || !login.password) return;
  offerLogin(tab, originOf(e.senderFrame.url), typeof login.username === 'string' ? login.username : '', login.password, e.sender.id);
});
// A page navigating away after a password was typed: many sites sign in from script, without a form submit.
function pwLeaving(tab, id) {
  const t = typed.get(id);
  typed.delete(id);
  if (t && !Private.isPrivate(tab.w)) offerLogin(tab, t.origin, t.username, t.password, id);
}
function pwForget(id) { typed.delete(id); pendingUser.delete(id); }
function offerLogin(tab, origin, username, password, id) {
  if (!origin || (S.store.pwNever || []).includes(origin)) return;
  const earlier = pendingUser.get(id);
  if (!username && earlier && Date.now() - earlier.at < 10 * 60_000 && (earlier.origin === origin || related(earlier.origin, origin))) username = earlier.username; // only on the site it was typed on
  pendingUser.delete(id);
  const same = S.passwords.find((p) => p.origin === origin && p.username === username);
  if (same && reveal(same) === password) { same.used = Date.now(); savePasswords(); return; } // already saved
  if (!safeStorage.isEncryptionAvailable()) return; // never store a password unencrypted
  const who = username || 'this login';
  Toast.offer(tab.w, 'save', same ? `Update the password for ${who} on ${hostLabel(origin)}?` : `Save password for ${who} on ${hostLabel(origin)}?`, () => {
    const enc = seal(password);
    const now = Date.now();
    const cur = S.passwords.find((p) => p.origin === origin && p.username === username);
    if (cur) Object.assign(cur, { enc, used: now });
    else S.passwords.push({ id: newId(), origin, username, enc, created: now, used: now });
    savePasswords();
    Data.sendLists();
    Commands.sendState();
  }, same ? 'Update' : 'Save', 15_000);
}
// Which kinds of form a frame shows ({ address, cc, pw }), for the key button.
ipcMain.on('af-fields', (e, f) => {
  const tab = pwTab(e);
  if (!tab) return;
  tab.frames ??= new Map();
  const cc = Array.isArray(f?.cc) ? CC_KINDS.filter((k) => f.cc.includes(k)) : [];
  const x = { frame: e.senderFrame, address: !!f?.address, cc, pw: !!f?.pw, newpw: !!f?.newpw };
  if (x.address || cc.length || x.pw || x.newpw) tab.frames.set(frameKey(x.frame), x);
  else tab.frames.delete(frameKey(x.frame));
  Commands.sendState(tab.w);
});
// Payment widgets put each card field in its own iframe, where the page's submit can't be seen: those frames report
// their field when it changes, and the page's submit then offers the card put together from the parts.
ipcMain.on('af-part', (e, part) => {
  const tab = pwTab(e);
  if (!tab || Private.isPrivate(tab.w) || !secureFor(e.senderFrame.url) || !CC_KINDS.includes(part?.kind)) return;
  tab.cardParts = { ...tab.cardParts, [part.kind]: String(part.value || '').slice(0, 100), at: Date.now() };
});
// An address or card submitted in a form: offer to keep it, unless it's kept already.
ipcMain.on('af-submit', (e, got) => {
  const tab = pwTab(e);
  if (!tab || Private.isPrivate(tab.w) || !safeStorage.isEncryptionAvailable()) return;
  let address = cleanAddress(got?.address);
  let card = cleanCard(got?.card);
  const parts = tab.cardParts;
  if (!card && parts && Date.now() - parts.at < 30 * 60_000) {
    const here = got?.card || {}; // the page's own card fields, if it has some
    card = cleanCard({ number: parts.ccnumber, name: here.name || parts.ccname, exp: here.exp || parts.ccexp || (parts.ccmonth && parts.ccyear ? `${parts.ccmonth}/${parts.ccyear}` : '') });
    if (card) tab.cardParts = null;
  }
  if (address && (!address.street || S.addresses.some((a) => a.data && sameAddress(a.data, address)))) address = null;
  if (card && S.cards.some((c) => c.data?.number === card.number)) card = null;
  if (!address && !card) return;
  const cardText = card && `this card (${cardLabel({ data: card })})`;
  Toast.offer(tab.w, 'save', `Save ${card && address ? `${cardText} and address` : card ? cardText : 'this address'} for autofill?`, () => {
    const now = Date.now();
    if (address) S.addresses.push({ id: newId(), data: address, created: now, used: now });
    if (card) S.cards.push({ id: newId(), data: card, created: now, used: now });
    saveAutofill();
    Data.sendLists();
    Commands.sendState();
  }, 'Save', 15_000);
});
// Into the page, or into `frame` (an embedded sign-in form), only if it's still on the login's site or a related one.
function fillLogin(w, p, frame) {
  frame = frame || Tabs.active(w)?.mainFrame;
  if (!alive(frame)) return;
  const o = originOf(frame.url);
  if (!o || (o !== p.origin && !related(p.origin, o))) return; // moved on to another site
  const password = reveal(p);
  if (password === null) return;
  frame.send('pw-fill', { username: p.username, password });
  p.used = Date.now();
  savePasswords();
}
async function fillEntry(w, kind, e) {
  const tab = w.tabs.get(w.activeId);
  const wc = tab?.view.webContents;
  const url = wc?.getURL() || '';
  const targets = () => (kind === 'card' ? cardFrames(tab) : addressFrames(tab));
  if (!e?.data || !originOf(url) || !targets().length) return;
  if (kind === 'card' && !(await authorize('fill a saved card'))) return;
  if (!Win.live(w) || w.tabs.get(w.activeId) !== tab || wc.isDestroyed() || wc.getURL() !== url) return; // moved on while asking
  for (const x of targets()) {
    // Each frame gets only what it has fields for: a payment widget's expiry frame never sees the card number.
    const data = kind !== 'card' ? e.data : {
      number: x.cc.includes('ccnumber') ? e.data.number : '',
      name: x.cc.includes('ccname') ? e.data.name : '',
      exp: x.cc.some((k) => k !== 'ccnumber' && k !== 'ccname') ? e.data.exp : '',
    };
    x.frame.send('af-fill', { kind, data });
  }
  e.used = Date.now();
  saveAutofill();
}
// The key button: fill a login (this site's, then related sites'), an address or a card, or open the panel.
function showLoginsMenu(w, at) {
  if (!Win.live(w)) return;
  const url = Tabs.active(w)?.getURL() || '';
  const tab = w.tabs.get(w.activeId);
  const byUse = (a, b) => b.used - a.used;
  const mine = loginsFor(url).sort(byUse);
  const near = relatedFor(url).sort(byUse);
  const host = hostLabel(originOf(url)) || 'this page';
  const addrs = addressFrames(tab).length ? usable(S.addresses).sort(byUse) : [];
  const cardList = hasCardForm(tab) ? usable(S.cards).sort(byUse) : [];
  const embedded = embeddedLogins(tab).filter((x) => x.logins.length);
  const heading = (label) => ({ label, enabled: false });
  const signup = signupFrame(tab);
  const signupHost = signup && originOf(signup.url) !== originOf(url) ? ` for ${hostLabel(originOf(signup.url))}` : '';
  const who = (p, origin) => (p.origin === origin ? p.username || '(no username)' : `${p.username || '(no username)'} — ${hostLabel(p.origin)}`);
  Menu.buildFromTemplate([
    ...(signup ? [{ label: `Suggest Strong Password${signupHost}`, click: () => { if (alive(signup)) signup.send('pw-generate'); } }, { type: 'separator' }] : []),
    ...(mine.length
      ? [heading(`Fill a login for ${host}`), ...mine.map((p) => ({ label: p.username || '(no username)', click: () => fillLogin(w, p) }))]
      : [heading(`No saved passwords for ${host}`)]),
    ...(near.length ? [heading('From related sites'), ...near.map((p) => ({ label: `${p.username || '(no username)'} — ${hostLabel(p.origin)}`, click: () => fillLogin(w, p) }))] : []),
    ...embedded.flatMap(({ frame, origin, logins }) => [{ type: 'separator' }, heading(`Fill a login for ${hostLabel(origin)} (embedded in this page)`),
      ...logins.sort(byUse).map((p) => ({ label: who(p, origin), click: () => fillLogin(w, p, frame) }))]),
    ...(addrs.length ? [{ type: 'separator' }, heading('Fill an address'), ...addrs.map((a) => ({ label: addressLabel(a), click: () => fillEntry(w, 'address', a) }))] : []),
    ...(cardList.length ? [{ type: 'separator' }, heading('Fill a card'), ...cardList.map((c) => ({ label: cardLabel(c), click: () => fillEntry(w, 'card', c) }))] : []),
    { type: 'separator' },
    { label: 'Manage Passwords & Autofill…', click: () => { if (w.panel !== 'passwords') Commands.commands.togglePanel('passwords', w); } },
    ...(originOf(url) ? [(S.store.pwNever || []).includes(originOf(url))
      ? { label: `Offer to Save Passwords on ${host}`, click: () => { S.store.pwNever = S.store.pwNever.filter((o) => o !== originOf(url)); Files.saveStore(); } }
      : { label: `Never Save Passwords on ${host}`, click: () => { S.store.pwNever = [...(S.store.pwNever || []), originOf(url)]; Files.saveStore(); } }] : []),
  ]).popup({ window: w.win, x: Math.round(at?.x ?? 100), y: Math.round(at?.y ?? 80) });
}
const editEntry = (w, x) => { if (Win.live(w)) w.win.webContents.send('af-edit', x); };
// A login row in the panel.
function showLoginMenu(w, id) {
  const p = S.passwords.find((x) => x.id === id);
  if (!p || !Win.live(w)) return;
  const o = originOf(Tabs.active(w)?.getURL() || '');
  const fits = (origin) => origin === p.origin || related(p.origin, origin);
  // The page itself, or a sign-in form embedded in it.
  const target = fits(o) ? undefined : embeddedLogins(w.tabs.get(w.activeId)).find((x) => fits(x.origin))?.frame;
  const here = fits(o) || !!target;
  Menu.buildFromTemplate([
    { label: `${p.username || '(no username)'} — ${hostLabel(p.origin)}`, enabled: false },
    { type: 'separator' },
    { label: 'Fill on This Page', enabled: here, click: () => fillLogin(w, p, target) },
    { label: 'Open Site', click: () => Commands.commands.open(p.origin, w) },
    { type: 'separator' },
    { label: 'Copy Username', enabled: !!p.username, click: () => clipboard.writeText(p.username) },
    { label: 'Copy Password', click: async () => {
      if (!(await authorize('copy a saved password'))) return;
      const pw = reveal(p);
      if (pw === null) return;
      copySecret(w, pw, 'Password');
    } },
    { label: 'Show Password', click: async () => {
      if (!(await authorize('show a saved password'))) return;
      const pw = reveal(p);
      if (pw !== null && Win.live(w)) dialog.showMessageBox(w.win, { message: `${p.username || '(no username)'} on ${hostLabel(p.origin)}`, detail: pw, buttons: ['Done'] });
    } },
    { label: 'Edit…', click: () => editEntry(w, { kind: 'login', id, fields: { site: p.origin, username: p.username } }) },
    { type: 'separator' },
    { label: 'Delete', click: () => Commands.commands.removeLogin(id, w) },
  ]).popup({ window: w.win });
}
function copySecret(w, secret, what) {
  clipboard.writeText(secret);
  setTimeout(async () => { if (await clipboard.readText() === secret) clipboard.clear(); }, 60_000); // don't leave it on the clipboard
  Toast.showToast(w, `${what} copied; cleared from the clipboard in a minute`);
}
// An address or card row in the panel.
function showEntryMenu(w, kind, id) {
  const e = (kind === 'card' ? S.cards : S.addresses).find((x) => x.id === id);
  if (!e?.data || !Win.live(w)) return;
  const tab = w.tabs.get(w.activeId);
  const fits = kind === 'card' ? hasCardForm(tab) : addressFrames(tab).length > 0;
  Menu.buildFromTemplate([
    { label: kind === 'card' ? cardLabel(e) : addressLabel(e), enabled: false },
    { type: 'separator' },
    { label: 'Fill on This Page', enabled: fits, click: () => fillEntry(w, kind, e) },
    ...(kind === 'card' ? [{ label: 'Copy Card Number', click: async () => {
      if (await authorize('copy a saved card number')) copySecret(w, e.data.number, 'Card number');
    } }] : []),
    { label: 'Edit…', click: () => editEntry(w, { kind, id, fields: kind === 'card' ? { name: e.data.name, exp: e.data.exp, last4: e.data.number.slice(-4) } : e.data }) },
    { type: 'separator' },
    { label: 'Delete', click: () => Commands.commands.removeEntry({ kind, id }, w) },
  ]).popup({ window: w.win });
}
// Add or edit from the panel's form. Replies on 'af-result' ({ ok } or { error }) so the form stays open on a mistake.
function saveEntry(w, x) {
  const reply = (r) => { if (Win.live(w)) w.win.webContents.send('af-result', r); };
  if (!safeStorage.isEncryptionAvailable()) return reply({ error: "Can't encrypt: the macOS Keychain isn't available." });
  const f = x?.fields && typeof x.fields === 'object' ? x.fields : {};
  const now = Date.now();
  if (x?.kind === 'login') {
    const site = String(f.site || '').trim();
    const origin = originOf(/^[a-z][a-z\d+.-]*:\/\//i.test(site) ? site : `https://${site}`);
    if (!origin) return reply({ error: 'Enter the site, like example.com.' });
    const username = String(f.username || '').trim().slice(0, 500);
    const password = typeof f.password === 'string' ? f.password.slice(0, 1000) : '';
    const p = x.id ? S.passwords.find((q) => q.id === x.id) : null;
    if (x.id && !p) return reply({ error: 'That login was deleted.' });
    if (!p && !password) return reply({ error: 'Enter the password.' });
    if (S.passwords.some((q) => q !== p && q.origin === origin && q.username === username)) return reply({ error: `A login for ${username || '(no username)'} on ${hostLabel(origin)} is already saved.` });
    if (p) Object.assign(p, { origin, username }, password ? { enc: seal(password) } : {});
    else S.passwords.push({ id: newId(), origin, username, enc: seal(password), created: now, used: now });
    savePasswords();
  } else if (x?.kind === 'address' || x?.kind === 'card') {
    const list = x.kind === 'card' ? S.cards : S.addresses;
    const e = x.id ? list.find((q) => q.id === x.id) : null;
    if (x.id && !e?.data) return reply({ error: 'That entry was deleted.' });
    let data;
    if (x.kind === 'address') {
      data = cleanAddress(f);
      if (!data) return reply({ error: 'Enter at least a name or a street address.' });
    } else {
      data = cleanCard(f, e?.data.number);
      if (!data) return reply({ error: "That card number isn't valid." });
      if (f.exp && !data.exp) return reply({ error: 'Enter the expiry as MM/YY.' });
      if (S.cards.some((c) => c !== e && c.data?.number === data.number)) return reply({ error: 'That card is already saved.' });
    }
    if (e) e.data = data;
    else list.push({ id: newId(), data, created: now, used: now });
    saveAutofill();
  } else return;
  reply({ ok: true });
  Data.sendLists();
  Commands.sendState();
}

Object.assign(module.exports, {
  watchedPw, newId, seal, savePasswords, saveAutofill, loadAutofill, originOf, hostLabel, loginsFor, relatedFor,
  usable, addressLabel, cardLabel, watchPasswords, addressFrames, signupFrame, hasCardForm, embeddedLogins, pwLeaving,
  pwForget, showLoginsMenu, showLoginMenu, showEntryMenu, saveEntry
});
