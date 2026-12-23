// Sign-in panel for sites that ask through the browser itself (HTTP authentication: routers, printers, staging sites).
const { app } = require('electron');
const Win = require('./windows');
const Guard = require('./guard');
const Overlays = require('./overlays');

// tab.signIn: { key, host, realm, secure, again, answers: [callback] } while a page waits; shown over its own tab only.
const LOGIN_W = 360, LOGIN_H = 246; // must fit ui/login.html
app.on('login', (e, wc, details, auth, answer) => {
  const tab = wc && Win.tabOf(wc.id);
  // Another site's image or script can't make the page ask for a password.
  if (!tab || (!auth.isProxy && !details.isRequestForNavigation && Guard.siteOf(details.url) !== Guard.siteOf(wc.getURL()))) return;
  e.preventDefault();
  const key = `${auth.scheme} ${auth.host}:${auth.port} ${auth.realm}`;
  if (tab.signIn) return tab.signIn.key === key ? void tab.signIn.answers.push(answer) : answer();
  tab.signIn = { key, host: auth.port === 443 || auth.port === 80 ? auth.host : `${auth.host}:${auth.port}`, realm: auth.realm || '', proxy: auth.isProxy, secure: details.url.startsWith('https:'), again: tab.signedInWith === key, answers: [answer] };
  showSignIn(tab.w);
});
function showSignIn(w) {
  if (!Win.live(w)) return;
  const s = w.tabs.get(w.activeId)?.signIn;
  if (!s) return Overlays.hideView(w, w.loginView);
  const [width] = w.win.getContentSize();
  w.win.contentView.addChildView(w.loginView); // re-adding raises it above tab views
  w.loginView.setBounds({ x: Math.max(8, Math.round((width - LOGIN_W) / 2)), y: Win.uiTop() - 4, width: LOGIN_W, height: LOGIN_H });
  const { host, realm, proxy, secure, again } = s;
  w.loginView.webContents.send('edit', { host, realm, proxy, secure, again });
  w.loginView.setVisible(true);
  w.loginView.webContents.focus();
}
// login: { username, password }, or null to cancel (the page then shows the site's own "not allowed" answer).
function answerSignIn(tab, login) {
  const s = tab?.signIn;
  if (!s) return;
  tab.signIn = null;
  tab.signedInWith = login ? s.key : null;
  for (const answer of s.answers) login ? answer(String(login.username || ''), String(login.password || '')) : answer();
  showSignIn(tab.w);
}

Object.assign(module.exports, { showSignIn, answerSignIn });
