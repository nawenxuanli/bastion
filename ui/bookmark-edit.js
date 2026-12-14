const { cmd } = window.bastion;
const $ = (id) => document.getElementById(id);
let url = '';
let profile = false; // the same popover edits the profile's name and color

window.bastion.onEdit((d) => {
  url = d.url;
  profile = !!d.profile;
  $('heading').textContent = profile ? 'Profile' : 'Bookmark';
  $('folder-label').textContent = profile ? 'Color' : 'Folder';
  $('remove').hidden = profile;
  $('title').value = d.title;
  $('folder').replaceChildren(...(d.profile ? [] : [new Option('Top level', '')]), ...d.tree.map((f) => new Option(`${' '.repeat(f.depth)}${f.name}`, f.id)));
  $('folder').value = d.folder;
  $('title').focus();
  $('title').select();
});

$('form').onsubmit = (e) => { e.preventDefault(); cmd(profile ? 'editProfile' : 'editBookmark', { url, title: $('title').value, folder: $('folder').value }); };
$('remove').onclick = () => cmd('removeBookmark', url);
document.onkeydown = (e) => { if (e.key === 'Escape') cmd('closeEditor'); };
