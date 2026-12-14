const button = document.getElementById('action');
window.bastion.onToast(({ text, action }) => {
  document.getElementById('text').textContent = text;
  button.hidden = !action; // a plain notice has no button
  button.textContent = action || '';
  button.title = action === 'Undo' ? 'Undo (⌘Z)' : action === 'Redo' ? 'Redo (⇧⌘Z)' : action || '';
});
button.onclick = () => window.bastion.cmd('toastAction');
