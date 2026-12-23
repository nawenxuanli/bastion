// The sign-in panel (signin.js): a site asking for a username and password through the browser.
const $ = (id) => document.getElementById(id);
const cancel = () => bastion.cmd('signIn', null);
bastion.onEdit(({ host, realm, proxy, secure, again }) => {
  $('title').textContent = `Sign in to ${proxy ? 'the proxy ' : ''}${host}`;
  $('why').textContent = again ? 'That username or password wasn\u2019t accepted.' : !secure ? 'This connection isn\u2019t encrypted.' : realm ? `The site says: ${realm}` : '';
  $('password').value = '';
  if (!again) $('username').value = '';
  $(again ? 'password' : 'username').focus();
});
$('form').onsubmit = (e) => {
  e.preventDefault();
  bastion.cmd('signIn', { username: $('username').value, password: $('password').value });
  $('password').value = '';
};
$('cancel').onclick = cancel;
addEventListener('keydown', (e) => { if (e.key === 'Escape') cancel(); });
