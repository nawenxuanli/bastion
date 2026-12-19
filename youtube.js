// YouTube addresses: which video, Short or playlist one plays, and the bastion://player address that plays it (player.js).
const YT_HOST = /^https:\/\/(?:(?:www\.|m\.)?youtube\.com|youtu\.be)\//;
const YT_WATCH = /^https:\/\/(?:(?:www\.|m\.)?youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|live\/)|youtu\.be\/)([\w-]{11})(?![\w-])/;
// What a YouTube address plays: { id, list, t } (a video, a playlist, or a video in a playlist), or null.
function ytTarget(url) {
  if (!YT_HOST.test(url)) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  const id = YT_WATCH.exec(url)?.[1] || null;
  const list = /^\/(watch|playlist)$/.test(u.pathname) || u.hostname === 'youtu.be' ? (/^[\w-]{2,64}$/.exec(u.searchParams.get('list') || '')?.[0] || null) : null;
  if (!id && !(list && u.pathname === '/playlist')) return null;
  const t = u.searchParams.get('t') || u.searchParams.get('start') || '';
  const secs = /^\d+$/.test(t) ? +t : (+(/(\d+)h/.exec(t)?.[1] || 0) * 3600) + (+(/(\d+)m/.exec(t)?.[1] || 0) * 60) + (+(/(\d+)s/.exec(t)?.[1] || 0));
  return { id, list, t: secs, short: /^\/shorts\//.test(u.pathname) };
}
const playerUrl = ({ id, list, t, short }) => { const q = [list && `list=${list}`, t && `t=${t}`, short && 'short=1'].filter(Boolean).join('&'); return `bastion://player/${id || ''}${q ? `?${q}` : ''}`; };
const ytKey = (x) => (x ? x.id || `list:${x.list}` : null);

module.exports = { YT_HOST, YT_WATCH, ytTarget, playerUrl, ytKey };
