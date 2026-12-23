// Ranks address bar suggestions from bookmarks and history.
const bare = (url) => url.replace(/^https?:\/\/(www\.)?/, '');

function rankSuggestions(query, bookmarks, history, limit = 6) {
  const q = bare(query.trim().toLowerCase()).replace(/^www\./, ''); // compared with addresses cut the same way
  if (!q) return [];
  const byUrl = new Map(); // url -> { url, title, bookmarked, visits, last }
  for (const b of bookmarks) byUrl.set(b.url, { url: b.url, title: b.title, bookmarked: true, visits: 0, last: b.added || 0 });
  for (const h of history) {
    const e = byUrl.get(h.url) || byUrl.set(h.url, { url: h.url, title: h.title, bookmarked: false, visits: 0, last: 0 }).get(h.url);
    e.visits++;
    if (h.time > e.last) { e.last = h.time; if (!e.bookmarked) e.title = h.title; }
  }
  const scored = [];
  for (const e of byUrl.values()) {
    const u = bare(e.url).toLowerCase();
    const t = (e.title || '').toLowerCase();
    let score;
    if (u.startsWith(q)) score = 100;
    else if (u.includes(q)) score = 40;
    else if (t.includes(q)) score = 30;
    else continue;
    score += (e.bookmarked ? 50 : 0) + Math.min(e.visits, 20) * 2 - u.length / 50;
    scored.push({ url: e.url, title: e.title || e.url, bookmarked: e.bookmarked, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, limit).map(({ score, ...rest }) => rest);
}

module.exports = { rankSuggestions };
