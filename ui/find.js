const { cmd } = window.bastion;
const $ = (id) => document.getElementById(id);
const find = (forward = true, next = true) => cmd('findInPage', { text: $('text').value, forward, next });

window.bastion.onEdit((d) => {
  if ('matches' in d) { // a result from the page
    const none = !!$('text').value && d.matches === 0;
    $('count').textContent = !$('text').value ? '' : none ? 'No matches' : `${d.active} of ${d.matches}`;
    $('text').classList.toggle('none', none);
    $('prev').disabled = $('next').disabled = !d.matches;
    return;
  }
  if (d.text != null) $('text').value = d.text; // shown: keeps the last search, like other browsers
  $('text').focus();
  $('text').select();
  if ($('text').value) find(true, false);
});
$('text').oninput = () => {
  if (!$('text').value) { $('count').textContent = ''; $('text').classList.remove('none'); $('prev').disabled = $('next').disabled = true; }
  find(true, false);
};
$('form').onsubmit = (e) => e.preventDefault();
$('prev').onclick = () => find(false);
$('next').onclick = () => find(true);
$('close').onclick = () => cmd('closeFind');
document.onkeydown = (e) => {
  if (e.key === 'Escape') cmd('closeFind');
  else if (e.key === 'Enter') { e.preventDefault(); find(!e.shiftKey); } // Return: next, Shift+Return: previous
  else if (e.key.toLowerCase() === 'g' && e.metaKey) { e.preventDefault(); find(!e.shiftKey); }
};
