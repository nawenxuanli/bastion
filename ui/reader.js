// Reading mode: shows the article main.js pulled out of the page (with Mozilla Readability), on its own, in a quiet
// layout. main.js calls render(); the Close button asks main.js to leave by changing the address's # (it watches it).
// Theme, font and size are kept in localStorage.

const $ = (id) => document.getElementById(id);
const prefs = { theme: 'auto', font: 'serif', size: 20, ...JSON.parse(localStorage.getItem('reader') || '{}') };
const SIZES = [16, 18, 20, 22, 24, 28];

function apply() {
  document.body.dataset.theme = prefs.theme;
  document.body.dataset.font = prefs.font;
  document.documentElement.style.setProperty('--size', `${prefs.size}px`);
  for (const b of document.querySelectorAll('[data-theme]')) b.setAttribute('aria-pressed', b.dataset.theme === prefs.theme);
  for (const b of document.querySelectorAll('[data-font]')) b.setAttribute('aria-pressed', b.dataset.font === prefs.font);
  $('smaller').disabled = prefs.size <= SIZES[0];
  $('larger').disabled = prefs.size >= SIZES[SIZES.length - 1];
  localStorage.setItem('reader', JSON.stringify(prefs));
}
const step = (dir) => { const i = SIZES.indexOf(prefs.size); prefs.size = SIZES[Math.min(SIZES.length - 1, Math.max(0, (i < 0 ? 2 : i) + dir))]; apply(); };
for (const b of document.querySelectorAll('[data-theme]')) b.onclick = () => { prefs.theme = b.dataset.theme; apply(); };
for (const b of document.querySelectorAll('[data-font]')) b.onclick = () => { prefs.font = b.dataset.font; apply(); };
$('smaller').onclick = () => step(-1);
$('larger').onclick = () => step(1);
$('close').onclick = () => { location.replace('#close'); history.replaceState(null, '', location.href.split('#')[0]); };
document.addEventListener('keydown', (e) => {
  if (!e.metaKey && !e.ctrlKey) return;
  if (e.key === '-') { e.preventDefault(); step(-1); }
  if (e.key === '=' || e.key === '+') { e.preventDefault(); step(1); }
});
apply();

// Only plain content survives: no scripts, frames, forms or styles, no event handlers, and links and images only to
// http(s) (images also data:), plus jump links within the article. The page's CSP would stop scripts anyway; this keeps the markup clean as well.
const DROP = 'script, style, link, meta, iframe, frame, object, embed, form, input, button, select, textarea, noscript, template, base, svg foreignObject';
const KEEP_ATTRS = new Set(['id', 'href', 'src', 'srcset', 'alt', 'title', 'colspan', 'rowspan', 'width', 'height', 'datetime', 'cite', 'lang', 'dir', 'start', 'reversed']);
const safeUrl = (v, img) => { if (!img && /^#[^\s]*$/.test(v)) return true; // in-article jump links
  try { const u = new URL(v, location.href); return /^https?:$/.test(u.protocol) || (img && u.protocol === 'data:' && /^data:image\//i.test(v)); } catch { return false; } };
function clean(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  for (const el of doc.body.querySelectorAll(DROP)) el.remove();
  for (const el of doc.body.querySelectorAll('*')) {
    for (const { name, value } of [...el.attributes]) {
      if (!KEEP_ATTRS.has(name) || ((name === 'href' || name === 'src' || name === 'cite') && !safeUrl(value, name === 'src'))) el.removeAttribute(name);
      if (name === 'srcset' && /javascript:/i.test(value)) el.removeAttribute(name);
    }
  }
  return doc.body.childNodes;
}

// data: { title, byline, siteName, content, minutes }
function render(data) {
  document.title = data.title || 'Reader';
  $('title').textContent = data.title || '';
  $('byline').textContent = data.byline || '';
  $('site').textContent = data.siteName || '';
  $('meta').textContent = data.minutes ? `${data.minutes} min read` : '';
  $('content').replaceChildren(...clean(data.content || ''));
  // An article that opens with its own title repeats it: keep ours.
  const first = $('content').querySelector('h1');
  if (first && first.textContent.trim() === (data.title || '').trim()) first.remove();
  scrollTo(0, 0);
}
