// Reading mode: shows the page's article in a clean layout, using Mozilla Readability.
const path = require('path');
const fs = require('fs');
const { WebContentsView } = require('electron');
const Win = require('./windows');
const Tabs = require('./tabs');
const Toast = require('./toast');
const Commands = require('./commands');

// Mozilla Readability (as in Firefox's Reader View) reads a copy of the page, inside a function so it leaves nothing
// behind there. (Not in an isolated world: Electron holds those calls until every image has loaded.) The article then
// shows in a reader view laid over the tab (one per window, for its active tab), so the tab keeps its page, address and
// history underneath. Whatever the page puts in it is cleaned in ui/reader.js and can't run there.
const readerLib = (file) => fs.readFileSync(require.resolve(`@mozilla/readability/${file}`), 'utf8');
let READERABLE = null;
let READABILITY = null;
async function checkReadable(tab) {
  const wc = tab.view.webContents;
  const url = wc.getURL();
  let ok = false;
  if (/^https?:/.test(url) && !tab.pdf) {
    READERABLE ??= readerLib('Readability-readerable.js');
    ok = (await wc.mainFrame.executeJavaScript(`(() => { ${READERABLE}\n; return isProbablyReaderable(document); })()`).catch(() => false)) === true;
  }
  if (ok !== !!tab.readable) { tab.readable = ok; Commands.sendState(tab.w); }
}
// What you see in a window: the article in reading mode, else the active tab's page.
function shownPage(w) {
  const tab = w?.tabs.get(w.activeId);
  return tab?.reading && w.readerView ? w.readerView.webContents : tab?.view.webContents;
}
async function toggleReader(w) {
  const tab = w?.tabs.get(w.activeId);
  if (!tab) return;
  if (tab.reading) return leaveReader(tab);
  const wc = tab.view.webContents;
  if (!/^https?:/.test(wc.getURL())) return;
  READABILITY ??= readerLib('Readability.js');
  const a = await wc.mainFrame.executeJavaScript(`(() => { ${READABILITY}
; const a = new Readability(document.cloneNode(true)).parse();
  return a && { title: String(a.title || ''), byline: String(a.byline || ''), siteName: String(a.siteName || ''), content: String(a.content || ''), length: +a.length || 0 }; })()`).catch(() => null);
  if (!a?.content || Win.tabOf(wc.id) !== tab) return Toast.showToast(tab.w, 'No article found on this page', '');
  if (tab.w.activeId === wc.id) Tabs.closeFind(tab.w); // it was searching the page underneath
  tab.reading = { ...a, minutes: Math.max(1, Math.round((a.length || 0) / 1300)) }; // ~5.5 characters a word, 230 words a minute
  showReader(tab.w);
  Commands.sendState(tab.w);
}
function leaveReader(tab) {
  if (shownPage(tab.w) === tab.w.readerView?.webContents) Tabs.closeFind(tab.w);
  tab.reading = null;
  if (Win.live(tab.w)) { showReader(tab.w); Commands.sendState(tab.w); }
}
function readerView(w) {
  if (w.readerView) return w.readerView;
  const view = new WebContentsView({ webPreferences: { session: w.ses, sandbox: true, contextIsolation: true } }); // the tab's session: shields block its images too
  const wc = view.webContents;
  w.readerReady = new Promise((r) => wc.once('did-finish-load', r));
  wc.loadFile(path.join(__dirname, 'ui', 'reader.html'));
  wc.on('found-in-page', (_, r) => w.findView.webContents.send('edit', { matches: r.matches, active: r.activeMatchOrdinal }));
  // A link in the article opens in the tab (leaving reading mode), or in a new tab.
  wc.on('will-navigate', (e, url) => {
    e.preventDefault();
    const tab = w.tabs.get(w.activeId);
    if (tab && /^https?:/.test(url)) { leaveReader(tab); tab.view.webContents.loadURL(url); }
  });
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) Tabs.createTab(w, url); return { action: 'deny' }; });
  wc.on('did-navigate-in-page', (_, url) => { if (url.endsWith('#close')) { const tab = w.tabs.get(w.activeId); if (tab?.reading) leaveReader(tab); } }); // its Close button
  view.setVisible(false);
  w.win.contentView.addChildView(view);
  return (w.readerView = view);
}
// Show the active tab's article over it, or hide the reader view.
async function showReader(w) {
  if (!Win.live(w)) return;
  const tab = w.tabs.get(w.activeId);
  if (!tab?.reading) {
    if (w.readerView) { w.readerView.setVisible(false); w.readerFor = null; tab?.view.webContents.focus(); }
    return;
  }
  const view = readerView(w);
  w.win.contentView.removeChildView(view);
  w.win.contentView.addChildView(view); // re-adding raises it above tabs opened since
  view.setBounds(tab.view.getBounds());
  if (w.readerFor !== tab.reading) {
    w.readerFor = tab.reading;
    await w.readerReady;
    await view.webContents.executeJavaScript(`render(${JSON.stringify(tab.reading)})`).catch(() => {});
  }
  if (w.tabs.get(w.activeId) !== tab || !tab.reading) return; // switched away meanwhile
  view.setVisible(true);
  view.webContents.focus();
}

Object.assign(module.exports, { checkReadable, shownPage, toggleReader, leaveReader, showReader });
