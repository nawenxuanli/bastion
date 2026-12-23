// The right-click menu on a web page: links, images, selected text, text fields, and the page itself.
const { Menu, clipboard } = require('electron');
const Win = require('./windows');
const Tabs = require('./tabs');

// p: Electron's context-menu parameters.
function showPageMenu(tab, p) {
  const { w } = tab, wc = tab.view.webContents, h = wc.navigationHistory;
  const web = (u) => /^https?:/i.test(u || '');
  const text = (p.selectionText || '').trim();
  const groups = [
    p.misspelledWord ? [
      ...p.dictionarySuggestions.map((s) => ({ label: s, click: () => wc.replaceMisspelling(s) })),
      { label: 'Add to Dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) },
    ] : [],
    web(p.linkURL) ? [
      { label: 'Open Link in New Tab', click: () => Tabs.createTab(w, p.linkURL, null, false, { background: true }) },
      { label: 'Open Link in New Window', click: () => Tabs.createTab(Win.createWindow(Tabs.besides(w), true, w.kind), p.linkURL) },
      { label: 'Download Linked File', click: () => wc.downloadURL(p.linkURL) },
    ] : [],
    p.linkURL ? [{ label: 'Copy Link', click: () => clipboard.writeText(p.linkURL) }] : [],
    p.mediaType === 'image' ? [
      ...(web(p.srcURL) ? [
        { label: 'Open Image in New Tab', click: () => Tabs.createTab(w, p.srcURL, null, false, { background: true }) },
        { label: 'Copy Image Address', click: () => clipboard.writeText(p.srcURL) },
      ] : []),
      { label: 'Save Image to Downloads', enabled: !!p.srcURL, click: () => wc.downloadURL(p.srcURL) },
      { label: 'Copy Image', enabled: p.hasImageContents, click: () => wc.copyImageAt(p.x, p.y) },
    ] : [],
    p.isEditable ? [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'selectAll' }]
      : text ? [
        { role: 'copy' },
        { label: `Search for “${text.length > 30 ? `${text.slice(0, 29)}…` : text}”`, click: () => Tabs.createTab(w, Win.SEARCH + encodeURIComponent(text)) },
      ] : [],
    !p.linkURL && !p.isEditable && !text && p.mediaType === 'none' ? [
      { label: 'Back', enabled: h.canGoBack(), click: () => h.goBack() },
      { label: 'Forward', enabled: h.canGoForward(), click: () => h.goForward() },
      { label: 'Reload', click: () => wc.reload() },
    ] : [],
    [{ label: 'Inspect', click: () => { wc.openDevTools({ mode: 'detach' }); wc.inspectElement(p.x, p.y); } }],
  ].filter((g) => g.length);
  Menu.buildFromTemplate(groups.flatMap((g, i) => (i ? [{ type: 'separator' }, ...g] : g))).popup({ window: w.win });
}

Object.assign(module.exports, { showPageMenu });
