const params = new URLSearchParams(location.search);
const total = Number(params.get('total')) || 0;
document.getElementById('blocked').textContent = total.toLocaleString();

// Rough estimate: ~50ms of load time saved per blocked request.
const secs = Math.round(total * 0.05);
document.getElementById('saved').textContent =
  secs < 60 ? `${secs}s` : secs < 3600 ? `${Math.round(secs / 60)}m` : `${(secs / 3600).toFixed(1)}h`;

// Private and Tor windows say what they do and don't protect (mode / tor come from main.js).
const mode = params.get('mode');
const NOTES = {
  private: ['Private window', 'Bastion won’t keep history, closed tabs or site icons from this window. Cookies, cache and site data are wiped when you close the last private window. Sites, your network and your ISP can still see what you visit.'],
  tor: ['Private window with Tor', 'Pages load through the Tor network, so sites see a Tor address instead of yours, and your network only sees that you use Tor. Nothing from this window is kept. This is not Tor Browser: sites can still fingerprint Bastion, so don’t rely on it for strong anonymity.'],
};
if (NOTES[mode]) {
  document.body.classList.add(mode);
  document.getElementById('note').hidden = false;
  [document.getElementById('note-title').textContent, document.getElementById('note-text').textContent] = NOTES[mode];
}
function setTor(text) { document.getElementById('tor-status').textContent = mode === 'tor' ? text : ''; } // main.js calls this as Tor connects
setTor(params.get('tor') || '');

// Wallpaper (wallpapers.js). main.js passes it in, and calls setWallpaper when it changes. Private and Tor windows keep
// their own plain tint. The Wallpaper button asks main.js for its menu by changing the address's #, which main.js watches.
const light = matchMedia('(prefers-color-scheme: light)');
let wallpaper = '';
function setWallpaper(spec) {
  if (NOTES[mode]) return;
  wallpaper = spec;
  document.body.classList.toggle('photo', drawWallpaper(document.getElementById('wall'), spec, light.matches));
}
light.addEventListener('change', () => setWallpaper(wallpaper)); // macOS switched between light and dark
setWallpaper(params.get('wp') || 'scene:rampart');
document.getElementById('customize').onclick = () => {
  location.replace('#wallpaper');
  history.replaceState(null, '', location.href.split('#')[0]);
};

const clock = document.getElementById('clock');
const tick = () => { clock.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
tick();
setInterval(tick, 10000);

// Bookmark tiles (first 8 bookmarks, passed in by main.js; main.js also calls renderTiles when they change).
function renderTiles(bookmarks) {
  document.getElementById('tiles').replaceChildren(...bookmarks.filter((b) => /^https?:/.test(b.url)).map((b) => {
    const host = new URL(b.url).hostname.replace(/^www\./, '');
    const a = Object.assign(document.createElement('a'), { href: b.url, title: b.title });
    const icon = document.createElement('b');
    if (b.icon) icon.append(Object.assign(new Image(), { src: b.icon, alt: '' }));
    else icon.textContent = host[0];
    a.append(
      icon,
      Object.assign(document.createElement('span'), { textContent: b.title || host }),
    );
    return a;
  }));
}
let initial = [];
try { initial = JSON.parse(params.get('bm') || '[]'); } catch {}
renderTiles(initial);

// Keyboard: ↓ from the search box goes to the tiles; ←/→ move along a row, ↑/↓ between rows (to the tile nearest
// straight above/below); ↑ from the top row or Esc goes back to the search box. Return opens a tile (it's a link).
const search = document.querySelector('input[name="q"]');
const tiles = () => [...document.querySelectorAll('#tiles a')];
function tileBelowOrAbove(from, dir) {
  const r = from.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const rows = tiles().filter((t) => (t.getBoundingClientRect().top - r.top) * dir > 1); // strictly below (1) / above (-1)
  if (!rows.length) return null;
  const rowTop = dir > 0 ? Math.min(...rows.map((t) => t.getBoundingClientRect().top)) : Math.max(...rows.map((t) => t.getBoundingClientRect().top));
  const row = rows.filter((t) => Math.abs(t.getBoundingClientRect().top - rowTop) < 1);
  const mid = (t) => { const b = t.getBoundingClientRect(); return b.left + b.width / 2; };
  return row.reduce((a, b) => (Math.abs(mid(b) - x) < Math.abs(mid(a) - x) ? b : a));
}
document.addEventListener('keydown', (e) => {
  const all = tiles();
  const i = all.indexOf(document.activeElement);
  let next;
  if (document.activeElement === search) {
    if (e.key === 'ArrowDown') next = all[0];
  } else if (i >= 0) {
    if (e.key === 'ArrowLeft') next = all[i - 1];
    else if (e.key === 'ArrowRight') next = all[i + 1];
    else if (e.key === 'ArrowDown') next = tileBelowOrAbove(all[i], 1);
    else if (e.key === 'ArrowUp') next = tileBelowOrAbove(all[i], -1) || search;
    else if (e.key === 'Escape') next = search;
  }
  if (!next) return;
  e.preventDefault();
  next.focus();
});
