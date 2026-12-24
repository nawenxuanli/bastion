const $ = (id) => document.getElementById(id);
const { cmd } = window.bastion;
const url = $('url');

if (new URLSearchParams(location.search).get('platform') === 'darwin') document.body.classList.add('mac');

$('newtab').onclick = () => cmd('newTab');
$('collapse').onclick = () => cmd('toggleTabsCollapsed');
$('tabsearch').onclick = () => cmd('tabSearch');
$('back').onclick = () => cmd('back');
$('forward').onclick = () => cmd('forward');
$('home').onclick = () => cmd('home');
$('reload').onclick = () => cmd(document.body.classList.contains('loading') ? 'stop' : 'reload');
$('shield').onclick = () => cmd('togglePanel');
for (const b of document.querySelectorAll('.p-close')) b.onclick = () => cmd('togglePanel', last.panel);
$('star').onclick = () => cmd('bookmarkPage');
$('bookmarks-btn').onclick = () => cmd('togglePanel', 'bookmarks');
$('history-btn').onclick = () => cmd('togglePanel', 'history');
$('profile').onclick = () => { const r = $('profile').getBoundingClientRect(); cmd('profileMenu', { x: r.left, y: r.bottom + 4 }); };
$('h-clear').onclick = () => cmd('clearHistory'); // main.js asks first
$('p-toggle').onclick = () => cmd('toggleShields');
// Guard controls edit this site, or (All sites) the defaults every site without its own settings follows.
let shieldScope = 'site';
const setScope = (scope) => { shieldScope = scope; showShieldControls(); };
$('p-scope-site').onclick = () => setScope('site');
$('p-scope-all').onclick = () => setScope('all');
for (const el of document.querySelectorAll('#p-controls [data-key]')) {
  if (el.tagName === 'SELECT') el.onchange = () => cmd('setShield', { scope: shieldScope, key: el.dataset.key, value: el.value });
  else el.onclick = () => cmd('setShield', { scope: shieldScope, key: el.dataset.key, value: el.getAttribute('aria-checked') !== 'true' });
}
$('p-reset').onclick = () => cmd('resetShields');
// Download button: shows once anything downloads; while files download the arrow bobs and a bar under it fills.
$('downloads-btn').onclick = () => { const r = $('downloads-btn').getBoundingClientRect(); cmd('downloadsMenu', { x: r.left, y: r.bottom + 4 }); };
let dlCount = 0, tabPdf = false; // the button shows for any download, or to save the PDF the tab shows
const showDlBtn = () => { $('downloads-btn').hidden = !dlCount && !tabPdf; };
window.bastion.onDownloads(({ count, running, progress }) => {
  const b = $('downloads-btn');
  dlCount = count;
  showDlBtn();
  b.classList.toggle('busy', running > 0);
  b.classList.toggle('unknown', running > 0 && progress < 0);
  b.style.setProperty('--p', Math.max(0, progress));
  b.title = running ? `Downloading ${running} file${running > 1 ? 's' : ''}${progress >= 0 ? `, ${Math.floor(progress * 100)}%` : ''} (⌥⌘L)` : 'Downloads (⌥⌘L)';
});
$('reader').onclick = () => cmd('reader');
$('key').onclick = () => { const r = $('key').getBoundingClientRect(); cmd('loginsMenu', { x: r.left, y: r.bottom + 4 }); };
$('mode').onclick = () => { const r = $('mode').getBoundingClientRect(); cmd('modeMenu', { x: r.left, y: r.bottom + 4 }); }; // Tor: status + New Tor Identity; private: new private windows
$('omnibox').onsubmit = (e) => { e.preventDefault(); if (url.value.trim()) { cmd('go', url.value); url.blur(); } };
url.onfocus = () => url.select();
url.onkeydown = (e) => { if (e.key === 'Escape') { url.value = last.url; url.blur(); } };
window.bastion.onFocusUrl(() => { url.focus(); url.select(); });

// Address bar suggestions: main ranks them and shows them in an overlay above the page.
let sugg = [];
let sel = -1;
let typed = '';
const omniRect = () => { const r = $('omnibox').getBoundingClientRect(); return { x: r.x, y: r.bottom + 4, width: r.width }; };
url.oninput = () => { typed = url.value; sel = -1; cmd('suggest', { query: url.value, rect: omniRect() }); };
window.bastion.onSuggestions((items) => { sugg = items; sel = -1; });
url.addEventListener('keydown', (e) => {
  if (!sugg.length || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
  e.preventDefault();
  sel = e.key === 'ArrowDown' ? Math.min(sel + 1, sugg.length - 1) : Math.max(sel - 1, -1);
  url.value = sel < 0 ? typed : sugg[sel].url;
  cmd('suggestSelect', sel);
});
// Delay so a mousedown on a suggestion lands before the overlay hides.
url.onblur = () => setTimeout(() => { if (document.activeElement !== url && sugg.length) cmd('suggest', null); }, 200);

// Tabs: delegated handlers, so re-rendering never loses a click.
$('tabs').addEventListener('mousedown', (e) => {
  const tab = e.target.closest('.tab');
  if (!tab) return;
  if (e.button === 1) return cmd('closeTab', +tab.dataset.id);
  if (e.button === 2 || e.ctrlKey) return; // right-click (or ctrl-click) opens the tab menu without switching tabs
  if (!e.target.closest('.close')) cmd('activate', +tab.dataset.id);
});
$('tabs').addEventListener('contextmenu', (e) => {
  const tab = e.target.closest('.tab');
  if (tab) { e.preventDefault(); cmd('tabMenu', +tab.dataset.id); }
  const chip = e.target.closest('.group-chip');
  if (chip && !editingGroup) { e.preventDefault(); cmd('groupMenu', chip.dataset.group); }
});
$('tabs').addEventListener('click', (e) => {
  const close = e.target.closest('.close');
  if (close) cmd('closeTab', +close.parentElement.dataset.id);
  const chip = e.target.closest('.group-chip');
  if (chip && !editingGroup) cmd('toggleGroup', chip.dataset.group); // collapse or expand
});

// Dragging a tab: it follows the pointer and the others slide aside to make room. Where it sits decides
// its group: between two of a group's tabs, or just after its label, it's in the group; just after a group's last tab,
// it's in if it leans toward the group and out if it leans away. Dropped well outside the strip, it gets a window of its own.
let tabDrag = null; // { id, x, y, pid, moved, el, gx, gy, tx, ty }
$('tabs').addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.tab');
  if (el && !e.button && !e.ctrlKey && !editingGroup) tabDrag = { id: +el.dataset.id, x: e.clientX, y: e.clientY, pid: e.pointerId, moved: false };
});
const vertical = () => document.body.classList.contains('vertical');
const groupOf = (el) => el?.dataset.group ? (last.groups || []).find((g) => g.id === el.dataset.group) : null;
// Move the dragged tab's element; the others glide from where they were to where they are now.
function slide(change) {
  const kids = [...$('tabs').children].filter((k) => k !== tabDrag.el);
  const was = new Map(kids.map((k) => [k, k.getBoundingClientRect()]));
  change();
  for (const k of kids) {
    const a = was.get(k), b = k.getBoundingClientRect();
    if (a.left === b.left && a.top === b.top) continue;
    k.style.transition = 'none';
    k.style.transform = `translate(${a.left - b.left}px, ${a.top - b.top}px)`;
    k.offsetWidth; // apply the jump before animating it away
    k.style.transition = 'transform .15s ease';
    k.style.transform = '';
  }
}
// The group the dragged tab would land in, from its neighbours (and, just after a group, which way it leans).
function dropGroup(d) {
  if (d.el.classList.contains('pinned')) return null;
  const prev = d.el.previousElementSibling, next = d.el.nextElementSibling, g = groupOf(prev);
  if (!g || g.collapsed) return null;
  if (prev.classList.contains('group-chip') || next?.dataset.group === g.id) return g;
  return (vertical() ? d.ty : d.tx) < 0 ? g : null;
}
function far(e) { // released this far outside the strip: new window
  const r = $('tabstrip').getBoundingClientRect();
  return vertical() ? e.clientX > r.right + 60 : e.clientY > r.bottom + 60 || e.clientY < r.top - 20;
}
addEventListener('pointermove', (e) => {
  const d = tabDrag;
  if (!d) return;
  if (!d.moved) {
    if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 5) return;
    d.el = $('tabs').querySelector(`.tab[data-id="${d.id}"]`); // pressing the tab activated it, so it may be a new element
    if (!d.el) { tabDrag = null; return; }
    d.moved = true;
    const r = d.el.getBoundingClientRect();
    d.gx = d.x - r.left; d.gy = d.y - r.top; d.tx = d.ty = 0;
    d.el.setPointerCapture(d.pid);
    d.el.classList.add('dragged');
    document.body.classList.add('dragging');
  }
  const pinned = d.el.classList.contains('pinned'), across = vertical() && !pinned; // across: tabs are rows
  // Swap past a neighbour once the pointer crosses its middle.
  for (const k of $('tabs').children) {
    if (k === d.el || k.classList.contains('pinned') !== pinned) continue;
    const r = k.getBoundingClientRect();
    const over = across ? e.clientY >= r.top && e.clientY < r.bottom
      : e.clientX >= r.left && e.clientX < r.right && (!vertical() || (e.clientY >= r.top && e.clientY < r.bottom));
    if (!over) continue;
    const after = d.el.compareDocumentPosition(k) & Node.DOCUMENT_POSITION_FOLLOWING;
    const mid = across ? e.clientY > r.top + r.height / 2 : e.clientX > r.left + r.width / 2;
    // Move the ones in between to the other side, not the dragged tab: taking that out of the page would end its pointer capture.
    const hop = (side, put) => { let n; do { n = d.el[side]; d.el[put](n); } while (n !== k); };
    if (after && mid) slide(() => hop('nextElementSibling', 'before'));
    else if (!after && !mid) slide(() => hop('previousElementSibling', 'after'));
    break;
  }
  // Follow the pointer: from where the element sits now (without our shift) to under the pointer.
  const r = d.el.getBoundingClientRect(), x0 = r.left - d.tx, y0 = r.top - d.ty;
  d.tx = across ? 0 : e.clientX - d.gx - x0;
  d.ty = vertical() ? e.clientY - d.gy - y0 : 0;
  d.el.style.transform = `translate(${d.tx}px, ${d.ty}px)`;
  const g = dropGroup(d);
  d.el.classList.toggle('in-group', !!g);
  if (g) d.el.dataset.color = g.color; else delete d.el.dataset.color;
  d.el.classList.toggle('leaving', far(e) && last.tabs.length > 1);
});
function endTabDrag(e) {
  const d = tabDrag;
  if (!d?.moved) { tabDrag = null; return; }
  document.body.classList.remove('dragging');
  // Where it sits now, as an index into all the tabs (a collapsed group's hidden tabs included), without the dragged one.
  let index = 0;
  for (const k of $('tabs').children) {
    if (k === d.el) break;
    if (k.classList.contains('tab')) index++;
    else if (groupOf(k)?.collapsed) index += last.tabs.filter((t) => t.group === k.dataset.group).length;
  }
  const move = { id: d.id, index, group: dropGroup(d)?.id ?? null, detach: e.type === 'pointerup' && far(e) && last.tabs.length > 1 };
  // Settle into its slot, then let the new state redraw the strip.
  d.el.style.transition = 'transform .12s ease';
  d.el.style.transform = '';
  setTimeout(() => { tabDrag = null; tabsKey = ''; if (e.type === 'pointerup') cmd('moveTab', move); renderTabs(last); }, 120);
  // Swallow the click that follows the drag so it doesn't close the tab or toggle a group.
  const kill = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
  addEventListener('click', kill, true);
  setTimeout(() => removeEventListener('click', kill, true));
}
addEventListener('pointerup', endTabDrag);
addEventListener('pointercancel', endTabDrag);

// Tab groups: the label before a group's tabs. Renaming turns it into a text field (main.js calls editGroupName for a
// new group, or Rename Group…); Return or leaving it saves, Esc keeps the old name.
let editingGroup = null, pendingEdit = null;
function editGroupName(id) {
  const chip = document.querySelector(`.group-chip[data-group="${CSS.escape(id)}"]`);
  if (!chip) { pendingEdit = id; return; } // not drawn yet: right after the next state
  pendingEdit = null;
  editingGroup = id;
  const g = (last.groups || []).find((x) => x.id === id);
  const input = Object.assign(document.createElement('input'), { value: g?.name || '', placeholder: 'Name this group', maxLength: 40, spellcheck: false });
  chip.classList.add('editing');
  chip.replaceChildren(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (save) => {
    if (done) return;
    done = true;
    editingGroup = null;
    if (save) cmd('renameGroup', { id, name: input.value });
    tabsKey = '';
    renderTabs(last);
  };
  input.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); };
  input.onblur = () => finish(true);
  input.onclick = (e) => e.stopPropagation();
}

const closeSvg = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const mutedSvg = '<svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4V5zM23 9l-6 6M17 9l6 6"/></svg>';
let last = { url: '' };
let tabsKey = '';

function groupChip(g, count) {
  const el = document.createElement('div');
  el.className = 'group-chip' + (g.name ? '' : ' unnamed') + (g.collapsed ? ' collapsed' : '');
  el.dataset.group = g.id;
  el.dataset.color = g.color;
  el.title = `${g.name || 'Unnamed group'}, ${count} tab${count === 1 ? '' : 's'}: click to ${g.collapsed ? 'expand' : 'collapse'}, right-click for more`;
  el.append(Object.assign(document.createElement('span'), { className: 'name', textContent: g.name || `${count} tab${count === 1 ? '' : 's'}` }));
  if (g.collapsed && g.name) el.append(Object.assign(document.createElement('span'), { className: 'count', textContent: count }));
  return el;
}

function renderTabs(s) {
  const key = JSON.stringify([s.tabs, s.activeId, s.groups]);
  if (key === tabsKey || editingGroup || tabDrag?.moved) return; // skip DOM rebuild on counter-only updates, while a group is renamed or a tab dragged
  tabsKey = key;
  const box = $('tabs');
  const groups = new Map((s.groups || []).map((g) => [g.id, g]));
  const items = [];
  let cur = null;
  for (const t of s.tabs) {
    const g = groups.get(t.group);
    if ((g?.id ?? null) !== cur) { cur = g?.id ?? null; if (g) items.push(groupChip(g, s.tabs.filter((x) => x.group === g.id).length)); }
    if (!g?.collapsed) items.push(tabEl(t, s, g));
  }
  box.replaceChildren(...items);
  box.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest' }); // a long list in the sidebar
  if (pendingEdit) editGroupName(pendingEdit);
}
function tabEl(t, s, g) {
  const el = document.createElement('div');
  el.className = 'tab' + (t.id === s.activeId ? ' active' : '') + (t.asleep ? ' asleep' : '') + (t.pinned ? ' pinned' : '') + (g ? ' in-group' : '');
  if (g) { el.dataset.color = g.color; el.dataset.group = g.id; }
  el.dataset.id = t.id;
  el.title = t.title;
  let icon;
  if (t.loading) { icon = document.createElement('div'); icon.className = 'spinner'; }
  else if (t.favicon) { icon = document.createElement('img'); icon.alt = ''; icon.src = t.favicon; icon.onerror = () => icon.replaceWith(Object.assign(document.createElement('div'), { className: 'dot' })); }
  else { icon = document.createElement('div'); icon.className = 'dot'; }
  const title = Object.assign(document.createElement('span'), { className: 'title', textContent: t.title });
  const close = Object.assign(document.createElement('button'), { className: 'icon close', title: 'Close tab', innerHTML: closeSvg });
  el.append(icon, title);
  if (t.muted) el.append(Object.assign(document.createElement('span'), { className: 'muted', title: 'Muted', innerHTML: mutedSvg }));
  el.append(close);
  return el;
}

window.bastion.onState((s) => {
  tabPdf = !!s.pdf;
  showDlBtn();
  const opened = s.panel !== last.panel ? s.panel : null;
  last = s;
  renderTabs(s);
  const b = document.body.classList;
  b.toggle('private', s.kind === 'private');
  b.toggle('tor', s.kind === 'tor');
  $('mode').hidden = s.kind === 'normal';
  // Short badge text; the full Tor status is in its tooltip and on the new tab page.
  const pct = /(\d+)%/.exec(s.tor || '')?.[1];
  $('mode').textContent = s.kind === 'private' ? 'Private'
    : s.tor === 'Connected to Tor' ? 'Tor'
    : /^Can/.test(s.tor) ? 'Tor: no connection'
    : pct ? `Tor ${pct}%` : 'Tor off';
  $('mode').title = s.kind === 'private' ? 'Private window: no history, cookies wiped when the last private window closes' : s.tor;
  if (s.profile) { $('profile').textContent = [...s.profile.name][0].toUpperCase(); $('profile').style.background = s.profile.color; $('profile').title = `Profile: ${s.profile.name}`; }
  b.toggle('loading', s.loading);
  b.toggle('secure', s.secure);
  b.toggle('shields-down', !s.shieldsUp);
  b.toggle('panel-shields', s.panel === 'shields');
  b.toggle('vertical', s.vertical);
  b.toggle('collapsed', s.vertical && s.collapsed);
  $('collapse').title = s.collapsed ? 'Expand tabs' : 'Collapse tabs';
  b.toggle('bookmarked', s.bookmarked);
  if (b.contains('show-bar') !== s.showBar) { b.toggle('show-bar', s.showBar); updateBarOverflow(); }
  $('star').hidden = !s.host;
  $('key').hidden = !/^https?:/.test(s.url);
  b.toggle('has-logins', s.logins > 0 || s.fillable);
  $('reader').hidden = !s.reader;
  b.toggle('reading', s.reader === 'on');
  $('reader').title = s.reader === 'on' ? 'Leave reading mode (⇧⌘R)' : 'Reading mode (⇧⌘R)';
  $('key').title = s.logins ? `Fill a saved password (${s.logins} for this site)` : s.signup ? 'Suggest a strong password' : s.fillable ? 'Fill a saved address or card' : 'Passwords and autofill for this site';
  $('bookmarks-btn').classList.toggle('on', s.panel === 'bookmarks');
  $('history-btn').classList.toggle('on', s.panel === 'history');
  $('back').disabled = !s.canBack;
  $('forward').disabled = !s.canForward;
  if (document.activeElement !== url) url.value = s.url;
  $('badge').textContent = s.blocked ? (s.blocked > 99 ? '99+' : s.blocked) : '';

  $('panel').hidden = !s.panel;
  for (const sec of document.querySelectorAll('#panel section')) sec.classList.toggle('shown', sec.dataset.panel === s.panel);
  ({ history: historyKeys, bookmarks: bookmarkKeys, passwords: passwordKeys, shields: shieldsKeys })[opened]?.open(); // ready for typing and arrow keys
  if (s.panel !== 'shields') return;
  $('p-host').textContent = s.host || 'New Tab';
  $('p-status').textContent = !s.host ? 'Nothing to protect here' : s.shieldsUp ? 'Guard is on for this site' : 'Guard is off for this site';
  $('p-sub').textContent = !s.host ? '' : s.shieldsUp ? 'Blocking ads & trackers on this site' : 'This site is allowed to load ads & trackers';
  const t = $('p-toggle');
  t.setAttribute('aria-checked', String(s.shieldsUp));
  t.disabled = !s.host;
  $('p-count').textContent = s.blocked;
  showShieldControls();
  $('p-total').textContent = s.totalBlocked.toLocaleString();
  const logFocus = [...$('p-log').children].indexOf(document.activeElement); // keep keyboard focus through updates
  $('p-log').replaceChildren(...s.log.map((u) => Object.assign(document.createElement('li'), { textContent: u, tabIndex: -1 })));
  if (logFocus >= 0) $('p-log').children[Math.min(logFocus, s.log.length - 1)]?.focus();
});

function showShieldControls() {
  const s = last;
  if (!s || s.panel !== 'shields') return;
  $('p-controls').hidden = !s.host || !s.shieldsUp;
  const v = shieldScope === 'all' ? s.shieldDefaults : s.shieldSite;
  $('p-scope-site').setAttribute('aria-pressed', String(shieldScope === 'site'));
  $('p-scope-all').setAttribute('aria-pressed', String(shieldScope === 'all'));
  for (const el of document.querySelectorAll('#p-controls [data-key]')) {
    if (el.tagName === 'SELECT') { if (document.activeElement !== el) el.value = v[el.dataset.key]; }
    else el.setAttribute('aria-checked', String(v[el.dataset.key]));
  }
  $('p-scope-note').textContent = shieldScope === 'all' ? 'Defaults for every site without its own settings'
    : s.shieldCustom ? `Settings for ${s.host} only` : `${s.host} follows the defaults`;
  $('p-reset').hidden = shieldScope === 'all' || !s.shieldCustom;
}

// ---------- bookmarks & history panels ----------
let lists = { bookmarks: [], folders: [], tree: [], history: [] };
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
// Site icon from the local favicon cache, or the site's first letter if none cached yet.
function siteIcon(tag, className, url) {
  const el = Object.assign(document.createElement(tag), { className });
  let host = '';
  try { host = new URL(url).hostname; } catch {}
  const src = lists.favicons?.[host];
  if (src) { el.classList.add('has-img'); el.append(Object.assign(new Image(), { src, alt: '' })); }
  else el.textContent = hostOf(url)[0] || '?';
  return el;
}
const matches = (e, q) => !q || (e.title + ' ' + e.url).toLowerCase().includes(q);

function itemEl(entry, sub, onRemove, extra) {
  const li = document.createElement('li');
  li.className = 'item';
  li.title = entry.url;
  const letter = siteIcon('div', 'letter', entry.url);
  const text = document.createElement('div');
  text.className = 'text';
  text.append(
    Object.assign(document.createElement('div'), { textContent: entry.title || entry.url }),
    Object.assign(document.createElement('div'), { className: 'sub', textContent: sub }),
  );
  const del = Object.assign(document.createElement('button'), { className: 'icon', title: 'Remove', innerHTML: closeSvg });
  del.onclick = (e) => { e.stopPropagation(); onRemove(); };
  li.onclick = () => cmd('open', entry.url);
  li.tabIndex = 0; // keyboard: Tab to it, Return or Space opens it
  li.setAttribute('role', 'link');
  li.onkeydown = (e) => { if (e.target === li && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); li.click(); } };
  li.append(letter, text, ...(extra ? [extra] : []), del);
  return li;
}

// ---------- drag & drop (panel and bar) ----------
// Pointer events, not HTML5 drag: native drags get lost over the stacked tab/overlay views in Electron.
const drops = new WeakMap();
let drag = null; // { data, el, x, y, moved, over }
function dragSource(el, data) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button || e.target.closest('input, select')) return;
    drag = { data, el, x: e.clientX, y: e.clientY, moved: false, over: null };
  });
}
// onDrop gets { type: 'bm', url } or { type: 'folder', id }. Innermost target wins.
function dropTarget(el, onDrop) { drops.set(el, onDrop); }
function dropAt(x, y) {
  for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) if (drops.has(el)) return el;
  return null;
}
function endDrag() {
  document.body.classList.remove('dragging');
  drag?.over?.classList.remove('drop');
  drag = null;
}
addEventListener('pointermove', (e) => {
  if (!drag || (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5)) return;
  if (!drag.moved) drag.el.setPointerCapture(e.pointerId); // only once dragging, so clicks on inner buttons still land
  drag.moved = true;
  document.body.classList.add('dragging');
  const over = dropAt(e.clientX, e.clientY);
  if (over !== drag.over) { drag.over?.classList.remove('drop'); over?.classList.add('drop'); drag.over = over; }
});
addEventListener('pointerup', () => {
  if (!drag?.moved) { drag = null; return; }
  const { over, el, data } = drag;
  endDrag();
  if (over && over !== el) drops.get(over)(data);
  // Swallow the click that follows the drag so it doesn't open the dragged item.
  const kill = (e) => { e.stopPropagation(); e.preventDefault(); };
  addEventListener('click', kill, true);
  setTimeout(() => removeEventListener('click', kill, true));
});
addEventListener('pointercancel', endDrag);
// Drop on a bookmark: bookmarks go before it (same folder); folders are ignored.
const dropOnBookmark = (bm) => (d) => { if (d.type === 'bm') cmd('moveBookmark', { url: d.url, folder: bm.folder || '', before: bm.url }); };
// Drop on a folder (or '' = top level): bookmarks go in at the end; folders become its child.
const dropInFolder = (id) => (d) => {
  if (d.type === 'bm') cmd('moveBookmark', { url: d.url, folder: id });
  else if (d.id !== id) cmd('moveFolder', { id: d.id, parent: id });
};

// Folder options, indented by depth.
const folderOptions = (topLabel) => [new Option(topLabel, ''), ...(lists.tree || []).map((f) => new Option(`${' '.repeat(f.depth)}${f.name}`, f.id))];

// Folder picker shown on each bookmark row in the panel.
function folderSelect(bm) {
  const sel = Object.assign(document.createElement('select'), { className: 'folder-select', title: 'Move to folder' });
  sel.append(...folderOptions('No folder'));
  sel.value = bm.folder || '';
  sel.onclick = (e) => e.stopPropagation();
  sel.onchange = () => cmd('moveBookmark', { url: bm.url, folder: sel.value });
  return sel;
}

const FOLDER_SVG = '<svg viewBox="0 0 24 24"><path d="M3 6h7l2 2h9v11H3z"/></svg>';
const PENCIL_SVG = '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4"/></svg>';
const collapsed = new Set(); // folder ids collapsed in the panel (this session only)

function folderHeader(f, count, depth) {
  const li = Object.assign(document.createElement('li'), { className: 'folder-head' + (collapsed.has(f.id) ? ' collapsed' : '') });
  li.style.paddingLeft = `${8 + depth * 16}px`;
  li.dataset.key = 'folder:' + f.id;
  li.innerHTML = '<span class="caret"></span>' + FOLDER_SVG;
  const name = Object.assign(document.createElement('span'), { className: 'name', textContent: `${f.name} (${count})` });
  const rename = Object.assign(document.createElement('button'), { className: 'icon', title: 'Rename folder', innerHTML: PENCIL_SVG });
  const del = Object.assign(document.createElement('button'), { className: 'icon', title: 'Delete folder (contents are kept)', innerHTML: closeSvg });
  li.onclick = () => { collapsed.has(f.id) ? collapsed.delete(f.id) : collapsed.add(f.id); renderLists(); };
  li.tabIndex = 0; // keyboard: Return or Space opens or closes the folder
  li.setAttribute('role', 'button');
  li.setAttribute('aria-expanded', String(!collapsed.has(f.id)));
  li.onkeydown = (e) => { if (e.target === li && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); li.click(); document.querySelector(`[data-key="folder:${f.id}"]`)?.focus(); } };
  rename.onclick = (e) => {
    e.stopPropagation();
    const input = Object.assign(document.createElement('input'), { className: 'rename', value: f.name, maxLength: 60 });
    let done = false;
    const finish = (save) => { if (done) return; done = true; if (save && input.value.trim() && input.value.trim() !== f.name) cmd('renameFolder', { id: f.id, name: input.value }); else renderLists(); };
    input.onclick = (ev) => ev.stopPropagation();
    input.onkeydown = (ev) => { if (ev.key === 'Enter') finish(true); if (ev.key === 'Escape') finish(false); };
    input.onblur = () => finish(true);
    name.replaceWith(input);
    input.focus();
    input.select();
  };
  del.onclick = (e) => {
    e.stopPropagation();
    cmd('removeFolder', f.id); // main.js asks first
  };
  li.append(name, rename, del);
  dragSource(li, { type: 'folder', id: f.id });
  dropTarget(li, dropInFolder(f.id));
  return li;
}

function fillFolderParent() {
  const sel = $('folder-parent');
  const keep = sel.value;
  sel.replaceChildren(...folderOptions('Top level'));
  sel.value = [...sel.options].some((o) => o.value === keep) ? keep : '';
}

$('folder-form').onsubmit = (e) => {
  e.preventDefault();
  cmd('addFolder', { name: $('folder-name').value, parent: $('folder-parent').value });
  $('folder-name').value = '';
};

// Panel tree: bookmarks of a folder, then its subfolders. While searching, only branches with matches show.
function folderRows(id, depth, q) {
  const rows = [];
  for (const bm of lists.bookmarks.filter((b) => (b.folder || '') === id && matches(b, q))) {
    const li = itemEl(bm, hostOf(bm.url), () => cmd('removeBookmark', bm.url), folderSelect(bm));
    li.oncontextmenu = (e) => { e.preventDefault(); cmd('bookmarkMenu', bm.url); };
    li.style.paddingLeft = `${8 + depth * 16}px`;
    li.dataset.key = bm.url;
    dragSource(li, { type: 'bm', url: bm.url });
    dropTarget(li, dropOnBookmark(bm));
    rows.push(li);
  }
  for (const f of lists.folders.filter((x) => x.parent === id)) {
    const inner = folderRows(f.id, depth + 1, q);
    const count = lists.bookmarks.filter((b) => b.folder === f.id).length;
    if (q && !inner.length) continue;
    rows.push(folderHeader(f, count, depth));
    if (q || !collapsed.has(f.id)) rows.push(...inner);
  }
  return rows;
}

const emptyEl = (text) => Object.assign(document.createElement('li'), { className: 'empty', textContent: text });

function renderLists() {
  const bq = $('bm-search').value.trim().toLowerCase();
  fillFolderParent();
  const bmRows = folderRows('', 0, bq);
  if (lists.folders.length && !bq) {
    // Drop zone for moving things back out of folders.
    const top = Object.assign(document.createElement('li'), { className: 'top-drop', textContent: 'Drop here to move to top level' });
    dropTarget(top, dropInFolder(''));
    bmRows.unshift(top);
  }
  $('bm-list').replaceChildren(...(bmRows.length
    ? bmRows
    : [emptyEl(bq ? 'No matching bookmarks' : 'No bookmarks yet. Click the star in the address bar to add one.')]));
  bookmarkKeys.mark();

  const hq = $('h-search').value.trim().toLowerCase();
  const rows = [];
  let day = '', shown = 0;
  for (const e of lists.history) {
    if (!matches(e, hq)) continue;
    if (++shown > 1000) { rows.push(emptyEl(hq ? 'Type more to narrow it down' : 'Search to find older visits')); break; }
    const d = new Date(e.time);
    const label = d.toDateString() === new Date().toDateString() ? 'Today' : d.toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' });
    if (label !== day) { day = label; rows.push(Object.assign(document.createElement('li'), { className: 'day', textContent: label })); }
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const li = itemEl(e, `${time} · ${hostOf(e.url)}`, () => cmd('removeHistory', { time: e.time, url: e.url }));
    li.dataset.key = `${e.time} ${e.url}`; // imported visits can share a time
    li.oncontextmenu = (ev) => { ev.preventDefault(); cmd('historyMenu', { time: e.time, url: e.url }); };
    rows.push(li);
  }
  $('h-list').replaceChildren(...(rows.length ? rows : [emptyEl(hq ? 'No matching history' : 'No history yet')]));
  historyKeys.mark();
  $('h-clear').disabled = !lists.history.length;

  const pq = $('pw-search').value.trim().toLowerCase();
  const logins = (lists.passwords || [])
    .filter((p) => !pq || (p.origin + ' ' + p.username).toLowerCase().includes(pq))
    .sort((a, b) => hostOf(a.origin).localeCompare(hostOf(b.origin)) || a.username.localeCompare(b.username));
  $('pw-list').replaceChildren(...(logins.length ? logins.map((p) => {
    const li = itemEl({ title: hostOf(p.origin), url: p.origin }, p.username || '(no username)', () => cmd('removeLogin', p.id));
    li.dataset.key = p.id;
    li.title = `${p.origin} — click to fill, copy or show`;
    li.onclick = () => cmd('loginMenu', p.id);
    return li;
  }) : [emptyEl(pq ? 'No matching passwords' : 'No saved passwords yet. Sign in to a site and Bastion offers to save the login.')]));
  // Addresses and cards, each under its own heading, when there are any (or any match the search).
  for (const [kind, heading, icon] of [['address', 'Addresses', pinSvg], ['card', 'Cards', cardSvg]]) {
    const rows = (lists[kind === 'card' ? 'cards' : 'addresses'] || [])
      .filter((e) => !pq || (e.title + ' ' + e.sub).toLowerCase().includes(pq))
      .map((e) => {
        const li = itemEl({ title: e.title, url: '' }, e.sub, () => cmd('removeEntry', { kind, id: e.id }));
        li.querySelector('.letter').innerHTML = icon;
        li.dataset.key = `${kind}:${e.id}`;
        li.title = 'Click to fill or edit';
        li.onclick = () => cmd('entryMenu', { kind, id: e.id });
        return li;
      });
    if (rows.length) $('pw-list').append(Object.assign(document.createElement('li'), { className: 'day', textContent: heading }), ...rows);
  }
  passwordKeys.mark();
}

// Bookmarks bar: top-level folders, then top-level bookmarks in saved order. Drag to reorder or into a folder.
// Overflow goes to the panel (» button).
function renderBar() {
  const folderBtns = lists.folders.filter((f) => f.parent === '').map((f) => {
    const btn = Object.assign(document.createElement('button'), { className: 'bar-folder', title: f.name, innerHTML: FOLDER_SVG });
    btn.dataset.folder = f.id;
    btn.append(Object.assign(document.createElement('span'), { textContent: f.name }));
    btn.onclick = () => {
      const r = btn.getBoundingClientRect();
      cmd('folderMenu', { id: f.id, rect: { x: r.x, y: r.bottom + 2, width: 300 } });
    };
    dragSource(btn, { type: 'folder', id: f.id });
    dropTarget(btn, dropInFolder(f.id));
    return btn;
  });
  const items = folderBtns.concat(lists.bookmarks.filter((bm) => !bm.folder).map((bm) => {
    const btn = document.createElement('button');
    btn.title = `${bm.title}\n${bm.url}`;
    btn.append(
      siteIcon('b', '', bm.url),
      Object.assign(document.createElement('span'), { textContent: bm.title || hostOf(bm.url) }),
    );
    btn.onclick = () => cmd('open', bm.url);
    btn.onauxclick = (e) => { if (e.button === 1) cmd('newTab', bm.url); };
    btn.oncontextmenu = (e) => { e.preventDefault(); cmd('bookmarkMenu', bm.url); };
    dragSource(btn, { type: 'bm', url: bm.url });
    dropTarget(btn, dropOnBookmark(bm));
    return btn;
  }));
  $('bar-items').replaceChildren(...(items.length ? items
    : [Object.assign(document.createElement('div'), { className: 'hint', textContent: 'Click the star in the address bar to add bookmarks here' })]));
  updateBarOverflow();
}
dropTarget($('bar-items'), dropInFolder('')); // empty bar space = end of top level
function updateBarOverflow() { const el = $('bar-items'); $('bar-more').hidden = el.scrollWidth <= el.clientWidth; }
$('bar-more').onclick = () => cmd('togglePanel', 'bookmarks');
window.addEventListener('resize', updateBarOverflow);

window.bastion.onLists((l) => { lists = l; renderLists(); renderBar(); });
// Panel keyboard, from the panel's search box: ↑/↓ move a highlight through the rows (headings skipped), Return opens it
// (or the first row; on a folder it collapses/expands), ←/→ collapse/expand a highlighted folder, Esc closes the panel.
// Rows carry data-key, so the highlight stays on the same row when the list re-renders (new visits, folder toggles).
function panelKeys(panel, searchId, listId) {
  let sel = null;
  const rows = () => [...$(listId).querySelectorAll('[data-key]')];
  const index = (r) => r.findIndex((li) => li.dataset.key === sel);
  const mark = (scroll) => {
    const r = rows();
    const i = index(r);
    if (i < 0) sel = null; // removed, or filtered out by the search
    r.forEach((li, j) => li.classList.toggle('sel', j === i));
    if (scroll) r[i]?.scrollIntoView({ block: 'nearest' });
  };
  $(searchId).addEventListener('input', () => { sel = null; renderLists(); });
  $(searchId).addEventListener('keydown', (e) => {
    const r = rows();
    const i = index(r);
    const folder = r[i]?.classList.contains('folder-head') ? r[i] : null;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!r.length) return;
      const j = e.key === 'ArrowDown' ? Math.min(i + 1, r.length - 1) : i - 1; // ↑ from the first row: none
      sel = r[j]?.dataset.key ?? null;
      mark(true);
    } else if (e.key === 'Enter') {
      r[Math.max(i, 0)]?.click();
    } else if (folder && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      if (folder.classList.contains('collapsed') === (e.key === 'ArrowRight')) folder.click(); // only when it changes something
    } else if (e.key === 'Escape') {
      cmd('togglePanel', panel);
    } else return;
    e.preventDefault();
  });
  return { mark, open: () => { sel = null; mark(); $(searchId).focus(); } };
}
const historyKeys = panelKeys('history', 'h-search', 'h-list');
const bookmarkKeys = panelKeys('bookmarks', 'bm-search', 'bm-list');
const passwordKeys = panelKeys('passwords', 'pw-search', 'pw-list');

// ---------- Passwords & Autofill: add / edit form ----------
// [field, label, placeholder, input type]. Saving goes to the main process, which checks it and answers on af-result.
const pinSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>';
const cardSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 10h18"/></svg>';
const AF_FIELDS = {
  login: [['site', 'Site', 'example.com'], ['username', 'Username or email'], ['password', 'Password', '', 'password']],
  address: [['name', 'Full name'], ['organization', 'Company'], ['street', 'Street address', '', 'textarea'], ['city', 'City'],
    ['state', 'State / province'], ['zip', 'ZIP / postal code'], ['country', 'Country'], ['phone', 'Phone', '', 'tel'], ['email', 'Email', '', 'email']],
  card: [['number', 'Card number', '', 'text'], ['name', 'Name on card'], ['exp', 'Expiry', 'MM/YY']],
};
const AF_TITLES = { login: 'Login', address: 'Address', card: 'Card' };
let afEditing = null; // { kind, id }
function openAfForm(kind, id, values = {}) {
  afEditing = { kind, id };
  $('af-title').textContent = `${id ? 'Edit' : 'Add'} ${AF_TITLES[kind]}`;
  $('af-error').textContent = '';
  $('af-fields').replaceChildren(...AF_FIELDS[kind].map(([key, label, placeholder, type]) => {
    const input = document.createElement(type === 'textarea' ? 'textarea' : 'input');
    if (type !== 'textarea') input.type = type || 'text';
    Object.assign(input, { name: key, className: 'search', spellcheck: false, value: values[key] || '', placeholder: placeholder || '' });
    if (id && key === 'password') input.placeholder = 'Leave blank to keep the saved password';
    if (id && kind === 'card' && key === 'number') input.placeholder = `•••• ${values.last4 || ''} (leave blank to keep)`;
    if (kind === 'card' && key === 'number') input.inputMode = 'numeric';
    const row = Object.assign(document.createElement('label'), { className: 'af-row' });
    row.append(Object.assign(document.createElement('span'), { textContent: label }), input);
    return row;
  }));
  $('af-form').hidden = false;
  document.querySelector('.af-add').hidden = true;
  $('pw-list').hidden = true;
  $('af-fields').querySelector('input, textarea').focus();
}
function closeAfForm() {
  afEditing = null;
  $('af-form').hidden = true;
  $('af-fields').replaceChildren(); // don't keep a typed password in the page
  document.querySelector('.af-add').hidden = false;
  $('pw-list').hidden = false;
}
for (const b of document.querySelectorAll('[data-add]')) b.onclick = () => openAfForm(b.dataset.add);
$('af-cancel').onclick = closeAfForm;
$('af-form').onsubmit = (e) => {
  e.preventDefault();
  if (!afEditing) return;
  const fields = Object.fromEntries([...$('af-fields').querySelectorAll('[name]')].map((i) => [i.name, i.value]));
  cmd('saveEntry', { ...afEditing, fields });
};
$('af-form').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeAfForm(); $('pw-search').focus(); } });
window.bastion.onAfEdit(({ kind, id, fields }) => {
  if (!document.querySelector('[data-panel="passwords"]').classList.contains('shown')) cmd('togglePanel', 'passwords');
  openAfForm(kind, id, fields);
});
window.bastion.onAfResult((r) => { if (r.ok) closeAfForm(); else $('af-error').textContent = r.error || "Couldn't save."; });

// Guard panel keyboard: ↑/↓ move between the switches, menus and buttons, "Blocked requests" and (when open) its entries;
// ←/→ turn the focused switch off/on; Return/Space work the focused control as usual; Esc closes the panel.
const shieldsStops = () => [$('p-toggle'), ...($('p-controls').hidden ? [] : $('p-controls').querySelectorAll('button:not([hidden]), select')),
  $('p-details').querySelector('summary'), ...($('p-details').open ? $('p-log').children : [])]
  .filter((el) => !el.disabled);
const shieldsKeys = { open: () => shieldsStops()[0]?.focus() };
document.querySelector('[data-panel="shields"]').addEventListener('keydown', (e) => {
  const stops = shieldsStops();
  const i = stops.indexOf(document.activeElement);
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    const next = stops[i < 0 ? 0 : Math.max(0, Math.min(stops.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
    next?.focus();
    next?.scrollIntoView({ block: 'nearest' });
  } else if (document.activeElement?.classList.contains('switch') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    if ((e.key === 'ArrowRight') !== (document.activeElement.getAttribute('aria-checked') === 'true')) document.activeElement.click(); // only when it changes
  } else if (e.key === 'Escape') {
    cmd('togglePanel', 'shields');
  } else return;
  e.preventDefault();
});
