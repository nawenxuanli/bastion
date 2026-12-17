const { cmd } = window.bastion;
const $ = (id) => document.getElementById(id);
// The count is a preview; main.js picks the addresses out again (the same pattern) before downloading.
const count = () => new Set($('text').value.match(/https?:\/\/[^\s"'<>]+/gi) || []).size;
const update = () => {
  const n = count();
  $('count').textContent = n === 0 ? 'No addresses yet' : n === 1 ? '1 address' : `${n} addresses`;
  $('go').disabled = n === 0;
};

window.bastion.onEdit((d) => { // shown: filled in from the clipboard when it holds addresses
  $('text').value = d.text || '';
  update();
  $('text').focus();
  $('text').select();
});
$('text').oninput = update;
$('form').onsubmit = (e) => { e.preventDefault(); if (count()) cmd('downloadAddresses', $('text').value); };
$('cancel').onclick = () => cmd('closeDownloadPanel');
document.onkeydown = (e) => {
  if (e.key === 'Escape') cmd('closeDownloadPanel');
  else if (e.key === 'Enter' && !e.shiftKey && e.target === $('text')) { e.preventDefault(); $('form').requestSubmit(); } // Shift+Return: new line
};
