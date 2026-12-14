// Tab search popup (⇧⌘A): open tabs, then recently closed ones, filtered as you type.
const { cmd } = window.bastion;
const q = document.getElementById('q');
const list = document.getElementById('list');
const X = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
let data = { tabs: [], closed: [] };
let rows = []; // what Return / ↑↓ act on, in screen order
let sel = 0;

// Every word typed must appear in the title or the address.
const matches = (s, words) => words.every((wd) => (s.title + ' ' + s.url).toLowerCase().includes(wd));

function row(s, open) {
  const li = document.createElement('li');
  if (s.active) li.className = 'active';
  li.append(s.icon ? Object.assign(new Image(), { src: s.icon, alt: '', className: 'fav' }) : Object.assign(document.createElement('span'), { className: 'dot' }));
  const text = document.createElement('div');
  text.className = 'text';
  text.append(
    Object.assign(document.createElement('div'), { className: 'title', textContent: s.title }),
    Object.assign(document.createElement('div'), { className: 'url', textContent: s.url }),
  );
  li.append(text);
  if (open) {
    const b = Object.assign(document.createElement('button'), { title: 'Close tab', innerHTML: X });
    b.onclick = (e) => { e.stopPropagation(); cmd('tabSearchClose', s.id); };
    li.append(b);
  }
  li.onclick = () => pick(s);
  return li;
}

const pick = (s) => (s.id !== undefined ? cmd('tabSearchPick', s.id) : cmd('tabSearchReopen', s.i));

function draw() {
  const words = q.value.toLowerCase().split(/\s+/).filter(Boolean);
  const tabs = data.tabs.filter((s) => matches(s, words));
  const closed = data.closed.filter((s) => matches(s, words));
  rows = [...tabs, ...closed];
  sel = Math.min(sel, Math.max(rows.length - 1, 0));
  const head = (t) => Object.assign(document.createElement('h2'), { textContent: t });
  list.replaceChildren(
    ...(tabs.length ? [head(`Open tabs (${tabs.length})`), ...tabs.map((s) => row(s, true))] : []),
    ...(closed.length ? [head('Recently closed'), ...closed.map((s) => row(s, false))] : []),
    ...(rows.length ? [] : [Object.assign(document.createElement('li'), { className: 'empty', textContent: 'No tabs found' })]),
  );
  list.querySelectorAll('li:not(.empty)').forEach((li, i) => {
    li.classList.toggle('sel', i === sel);
    li.onmouseenter = () => { sel = i; list.querySelectorAll('li').forEach((x, j) => x.classList.toggle('sel', j === i)); };
  });
}

window.bastion.onTabSearch((d) => {
  const fresh = !data.tabs.length && !data.closed.length;
  data = d;
  if (d.reset) { q.value = ''; sel = 0; }
  draw();
  if (d.reset || fresh) { q.focus(); list.scrollTop = 0; }
});
q.oninput = () => { sel = 0; draw(); };

document.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!rows.length) return;
    sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    const lis = list.querySelectorAll('li');
    lis.forEach((li, i) => li.classList.toggle('sel', i === sel));
    lis[sel]?.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') {
    if (rows[sel]) pick(rows[sel]);
  } else if (e.key === 'Escape') {
    cmd('tabSearchHide');
  } else return;
  e.preventDefault();
});
