const STAR = '<svg viewBox="0 0 24 24"><path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z"/></svg>';
const CLOCK = '<svg viewBox="0 0 24 24"><path d="M12 7v5l3 2M3 12a9 9 0 1 0 3-6.7M3 4v4h4"/></svg>';
const FOLDER = '<svg viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3z"/></svg>';
const list = document.getElementById('list');

const { cmd } = window.bastion;
let shown = {}; // { items, selected } last drawn
// Opens a row; select: 0 when it opens a subfolder from the keyboard, so its first row is highlighted.
function openRow(s, select) {
  if (s.folderId) cmd('folderMenu', { id: s.folderId, keep: true, select }); // open subfolder in place
  else if (!s.empty) cmd('open', s.url);
}

window.bastion.onSuggestions(({ items, selected }) => {
  shown = { items, selected };
  list.replaceChildren(...items.map((s, i) => {
    const li = document.createElement('li');
    li.className = (s.bookmarked ? 'bm' : '') + (i === selected ? ' sel' : '');
    if (s.folderId) { li.className += ' folder'; li.innerHTML = FOLDER; }
    else if (s.empty) li.className += ' empty';
    else if (s.icon) li.append(Object.assign(new Image(), { src: s.icon, alt: '', className: 'fav' }));
    else li.innerHTML = s.bookmarked ? STAR : CLOCK;
    const text = document.createElement('div');
    text.className = 'text';
    text.append(
      Object.assign(document.createElement('div'), { textContent: s.title }),
      Object.assign(document.createElement('div'), { className: 'url', textContent: s.folderId ? 'Folder' : s.url }),
    );
    li.append(text);
    li.onclick = () => openRow(s);
    li.oncontextmenu = (e) => { e.preventDefault(); if (!s.folderId && !s.empty) cmd('suggestMenu', s.url); };
    return li;
  }));
});

// Keyboard, when a bookmarks bar folder menu has focus (address-bar suggestions keep focus in the address bar).
// ↑/↓ move, Return opens, → opens a subfolder (else next bar folder), ← parent folder (else previous bar folder), Esc closes.
document.addEventListener('keydown', (e) => {
  const { items = [], selected = -1 } = shown;
  const cur = items[selected];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!items.length || items[0].empty) return;
    const n = items.length;
    const next = selected < 0 ? (e.key === 'ArrowDown' ? 0 : n - 1) : (selected + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
    shown.selected = next;
    list.querySelectorAll('li').forEach((li, i) => li.classList.toggle('sel', i === next));
    list.children[next]?.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') {
    if (cur) openRow(cur, 0);
  } else if (e.key === 'ArrowRight') {
    if (cur?.folderId) openRow(cur, 0);
    else cmd('folderMenuNext');
  } else if (e.key === 'ArrowLeft') {
    cmd('folderMenuBack');
  } else if (e.key === 'Escape') {
    cmd('closeFolderMenu');
  } else return;
  e.preventDefault();
});
