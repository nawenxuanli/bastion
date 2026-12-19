const { cmd } = window.bastion;
const $ = (id) => document.getElementById(id) || {}; // welcome.html has only some of the controls
const all = (sel) => [...document.querySelectorAll(sel)];
const YT = { on: true, ask: 'ask', off: false };

window.bastion.onEdit((s) => { // the current settings, sent on open and after every change
  $('default-text').textContent = s.isDefault ? 'Bastion is your default browser' : 'Default browser';
  $('make-default').hidden = s.isDefault;
  $('updates-row').hidden = !s.canUpdate;
  for (const el of all('[data-set]')) el.setAttribute('aria-checked', String(!!s[el.dataset.set]));
  $('yt').value = Object.keys(YT).find((k) => YT[k] === s.ytPlayer) || 'on';
  for (const el of all('[data-shield]')) {
    const v = s.shields[el.dataset.shield];
    if (el.tagName === 'SELECT') el.value = v; else el.setAttribute('aria-checked', String(v));
  }
});
for (const el of all('[data-set]')) el.onclick = () => cmd('set', { key: el.dataset.set, value: el.getAttribute('aria-checked') !== 'true' });
$('yt').onchange = () => cmd('set', { key: 'ytPlayer', value: YT[$('yt').value] });
for (const el of all('[data-shield]')) {
  if (el.tagName === 'SELECT') el.onchange = () => cmd('setShield', { key: el.dataset.shield, value: el.value });
  else el.onclick = () => cmd('setShield', { key: el.dataset.shield, value: el.getAttribute('aria-checked') !== 'true' });
}
$('make-default').onclick = () => cmd('makeDefault');
$('check-now').onclick = () => cmd('checkForUpdates');
$('import-data').onclick = () => cmd('importBrowserData');
$('import-passwords').onclick = () => cmd('importPasswords');
if ($('start').onclick !== undefined) $('start').onclick = () => window.close();
if ($('more').onclick !== undefined) $('more').onclick = () => cmd('openSettings');
document.onkeydown = (e) => { if (e.key === 'Escape') window.close(); };
