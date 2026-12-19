// Bastion Player: plays YouTube videos on a local page (bastion://player) instead of youtube.com.
const { net: electronNet } = require('electron');
const { ytTarget, playerUrl, ytKey } = require('./youtube');
const S = require('./state');
const Files = require('./files');
const Guard = require('./guard');
const Menus = require('./menus');

// Like DuckDuckGo's Duck Player: a YouTube video, Short or playlist opens in a page of Bastion's own,
// bastion://player/<id> (bastion://player/?list=<id> for a playlist alone), which plays it in YouTube's
// privacy-enhanced embedded player (youtube-nocookie.com), with no comments or recommendations around it; a live
// stream gets its live chat beside it. Bastion sends YouTube no cookies from this page, whatever Guard is set to, so
// YouTube can't tie what you watch here to your account. "Watch on YouTube" opens it on YouTube itself, and View ›
// YouTube Videos picks Bastion Player, Ask Each Time or Open on YouTube; the page has its own remembered speed control. Offline, archive pages keep their own YouTube box instead.
const PLAYER_REFERRER = `${require('./package.json').homepage || 'https://github.com/'}`.replace(/\/?$/, '/');
const ytBypass = new Map(); // webContents id → the video (or playlist) the user chose to watch on YouTube itself
function playerRedirect(d) {
  if (!S.store.ytPlayer || d.resourceType !== 'mainFrame' || d.method !== 'GET' || !electronNet.isOnline()) return null;
  const x = ytTarget(d.url);
  return x && ytBypass.get(d.webContentsId) !== ytKey(x) ? playerUrl(x) : null;
}
// Every session's request hooks, the same functions whatever order they're set in (a session has one of each): the
// player's redirect first, then Guard's engine when it's loaded.
const onBeforeRequest = (d, cb) => { const to = playerRedirect(d); if (to) cb({ redirectURL: to }); else if (S.shields) S.shields.onBeforeRequest(d, cb); else cb({}); };
function hookRequests(s) {
  s.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, onBeforeRequest);
  s.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, Guard.onBeforeSendHeaders);
}
// Title, channel and whether it's live now, without cookies; kept for the run.
const ytInfos = new Map();
async function ytInfo(ses, { id, list }) {
  const key = `${id}|${list}`;
  if (!ytInfos.has(key)) {
    const page = id ? `https://www.youtube.com/watch?v=${id}` : `https://www.youtube.com/playlist?list=${list}`;
    const opts = { credentials: 'omit', signal: AbortSignal.timeout(5000) };
    const [o, watch, privateList] = await Promise.all([
      ses.fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(page)}`, opts).then((r) => r.json()).catch(() => ({})),
      id ? ses.fetch(`${page}&hl=en`, { ...opts, headers: { Cookie: 'SOCS=CAI' } }).then((r) => r.text()).catch(() => '') : '',
      // Watch Later, Liked videos and private playlists exist only for their signed-in owner. Mixes (RD…) have no page
      // of their own but play fine.
      !list || /^RD/.test(list) ? false : /^(WL|LL|LM)$/.test(list) || ses.fetch(`https://www.youtube.com/playlist?list=${list}&hl=en`, { ...opts, headers: { Cookie: 'SOCS=CAI' } })
        .then((r) => r.text()).then((t) => /The playlist does not exist|This playlist is private/.test(t) && !/"playlistSidebarPrimaryInfoRenderer"/.test(t)).catch(() => false),
    ]);
    const text = (k) => { const m = new RegExp(`"${k}":"((?:[^"\\\\]|\\\\.)*)"`).exec(watch); try { return m && JSON.parse(`"${m[1]}"`); } catch { return null; } };
    ytInfos.set(key, { title: String(o.title || text('title') || ''), author: String(o.author_name || text('author') || ''), live: /"isLiveNow":true/.test(watch),
      // Its owner turned off other players, or it needs a sign-in (age-restricted, private): only YouTube can play it.
      embeddable: !/"playableInEmbed":false|"playabilityStatus":\{"status":"(?!OK")/.test(watch), privateList });
  }
  return ytInfos.get(key);
}
// The player page's own buttons change its settings through bastion://player/set, with a key only Bastion's pages know
// this run, so no other site can change them by linking there.
const PLAYER_KEY = require('crypto').randomBytes(16).toString('hex');
const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
function playerSet(u) {
  if (u.searchParams.get('k') !== PLAYER_KEY) return new Response('Forbidden', { status: 403 });
  const yt = u.searchParams.get('yt'), rate = +u.searchParams.get('rate');
  if (yt) { S.store.ytPlayer = yt === 'ask' ? 'ask' : yt === 'on'; Menus.buildMenu(); }
  if (RATES.includes(rate)) S.store.ytRate = rate;
  Files.saveStore();
  const to = u.searchParams.get('to') || '';
  return /^bastion:\/\/player\/|^https:\/\/www\.youtube\.com\//.test(to) ? new Response(null, { status: 302, headers: { Location: to } }) : new Response(null, { status: 204 });
}
function servePlayer(s) {
  hookRequests(s);
  if (s.protocol.isProtocolHandled('bastion')) return;
  s.protocol.handle('bastion', async (req) => {
    const u = new URL(req.url);
    if (u.host === 'player' && u.pathname === '/set') return playerSet(u);
    const id = /^\/([\w-]{11})?$/.exec(u.pathname);
    const list = /^[\w-]{2,64}$/.exec(u.searchParams.get('list') || '')?.[0] || null;
    if (u.host !== 'player' || !id || (!id[1] && !list)) return new Response('Not found', { status: 404 });
    const x = { id: id[1] || null, list, t: Math.max(0, Math.floor(+u.searchParams.get('t') || 0)), short: u.searchParams.has('short') };
    const info = await ytInfo(s, x);
    const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const title = info.title || (x.id ? `YouTube video ${x.id}` : 'YouTube playlist');
    const watch = x.id ? `https://www.youtube.com/watch?v=${x.id}${x.list ? `&list=${x.list}` : ''}${x.t ? `&t=${x.t}s` : ''}` : `https://www.youtube.com/playlist?list=${x.list}`;
    if (info.embeddable === false || info.privateList) { // straight on to YouTube (leaving the player lets it through: see watchPlayer)
      return new Response(`<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${esc(watch)}"><title>${esc(title)}</title>
<body style="background:#0f0f0f;color:#aaa;font:14px -apple-system,system-ui,sans-serif;padding:24px">Opening on YouTube: ${info.privateList ? 'only YouTube can show this list, to the account it belongs to' : 'this video plays only there'}.`, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    }
    const nonce = require('crypto').randomBytes(12).toString('base64');
    const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': `default-src 'none'; frame-src https://www.youtube-nocookie.com https://www.youtube.com; style-src 'unsafe-inline'; img-src https://i.ytimg.com; script-src 'nonce-${nonce}'; connect-src bastion:` };
    const style = `html,body{margin:0;min-height:100%;background:#0f0f0f;color:#f1f1f1;font:14px -apple-system,system-ui,sans-serif}
h1{margin:16px 0 4px;font-size:20px;font-weight:500;line-height:1.3}p{margin:0;color:#aaa;display:flex;gap:16px;flex-wrap:wrap;align-items:center}
a,button,select,label{color:#f1f1f1;font:inherit}a:focus-visible,button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid #f1f1f1;outline-offset:2px}
select{background:#272727;border:1px solid #3f3f3f;border-radius:8px;padding:4px 8px}`;
    const set = (q, to) => `bastion://player/set?k=${PLAYER_KEY}&${q}${to ? `&to=${encodeURIComponent(to)}` : ''}`;
    if (S.store.ytPlayer === 'ask' && !u.searchParams.has('play')) { // View › YouTube Videos › Ask Each Time
      const here = new URL(req.url); here.searchParams.set('play', '1');
      return new Response(`<!DOCTYPE html><meta charset="utf-8"><title>${esc(title)}</title><style>${style}
main{max-width:640px;margin:0 auto;padding:48px 24px}.thumb{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:12px;background:#181818;display:block}
.choices{display:flex;gap:12px;margin:24px 0 12px}.choices a{padding:10px 16px;border-radius:10px;background:#272727;text-decoration:none}
.choices a:first-child{background:#f1f1f1;color:#0f0f0f}label{color:#aaa;display:flex;gap:8px;align-items:center}
</style><main>${x.id ? `<img class="thumb" src="https://i.ytimg.com/vi/${x.id}/hqdefault.jpg" alt="">` : ''}<h1>${esc(title)}</h1>${info.author ? `<p>${esc(info.author)}</p>` : ''}
<div class="choices"><a id="here" href="${esc(here.href)}">Watch in Bastion Player</a><a id="yt" href="${esc(watch)}">Watch on YouTube</a></div>
<label><input type="checkbox" id="remember"> Remember my choice</label>
<p style="margin-top:16px">Bastion Player plays it in YouTube's privacy-enhanced player, and YouTube gets no cookies from it</p></main>
<script nonce="${nonce}">for (const [id, yt] of [['here', 'on'], ['yt', 'off']]) document.getElementById(id).addEventListener('click', (e) => {
  if (!document.getElementById('remember').checked) return;
  e.preventDefault(); location.href = ${JSON.stringify(set('yt='))}.replace('yt=', 'yt=' + yt + '&to=' + encodeURIComponent(e.currentTarget.href));
});</script>`, { headers });
    }
    const embed = `https://www.youtube-nocookie.com/embed/${x.id || 'videoseries'}?autoplay=1&rel=0&enablejsapi=1${x.list ? `&list=${x.list}` : ''}${x.t ? `&start=${x.t}` : ''}`;
    // The chat is framed only for the site named as referrer (embed_domain), the homepage the player names.
    const chat = info.live && x.id ? `<iframe class="chat" src="https://www.youtube.com/live_chat?v=${x.id}&embed_domain=${new URL(PLAYER_REFERRER).hostname}&dark_theme=1" title="Live chat"></iframe>` : '';
    // Speed: the page's own control, remembered for every video (YouTube's player forgets it on the next one).
    const speed = info.live ? '' : `<label>Speed <select id="rate">${RATES.map((r) => `<option value="${r}"${r === S.store.ytRate ? ' selected' : ''}>${r === 1 ? 'Normal' : `${r}×`}</option>`).join('')}</select></label>`;
    const script = info.live ? '' : `<script nonce="${nonce}">
const frame = document.querySelector('.frame iframe'), sel = document.getElementById('rate');
const send = (func, args) => frame.contentWindow.postMessage(JSON.stringify({ event: 'command', func, args }), 'https://www.youtube-nocookie.com');
const save = (r) => fetch(${JSON.stringify(set('rate='))} + r).catch(() => {});
let video = null, first = ${JSON.stringify(x.list && x.id)};
frame.addEventListener('load', () => { // ask the player to report its state, then set the speed once it's ready
  for (const ms of [300, 1000, 2500]) setTimeout(() => { frame.contentWindow.postMessage(JSON.stringify({ event: 'listening' }), 'https://www.youtube-nocookie.com'); send('setPlaybackRate', [+sel.value]); }, ms);
});
addEventListener('message', (e) => {
  if (e.origin !== 'https://www.youtube-nocookie.com') return;
  let m; try { m = JSON.parse(e.data); } catch { return; }
  const i = m.info || {};
  const id = i.videoData && i.videoData.video_id;
  // A linked video that isn't in its playlist: the player starts at the list's first video, YouTube at the linked one.
  if (id && first && id !== first) { send('loadVideoById', [first, ${x.t}]); first = null; return; }
  if (id) first = null;
  if (id && id !== video) { video = id; send('setPlaybackRate', [+sel.value]); return; } // the next video in a playlist starts at Normal
  if (typeof i.playbackRate === 'number' && String(i.playbackRate) !== sel.value && [...sel.options].some((o) => +o.value === i.playbackRate)) {
    sel.value = String(i.playbackRate); save(i.playbackRate); // changed in YouTube's own settings menu
  }
});
sel.addEventListener('change', () => { send('setPlaybackRate', [+sel.value]); save(sel.value); });
</script>`;
    const html = `<!DOCTYPE html><meta charset="utf-8"><title>${esc(title)}</title><style>${style}
main{max-width:${x.short ? '720px' : `min(${chat ? 1680 : 1280}px,calc((100vh - 140px) * 16 / 9${chat ? ' + 376px' : ''}))`};margin:0 auto;padding:24px}
.row{display:flex;gap:16px}.frame{position:relative;${x.short ? 'flex:none;width:min(100%,calc((100vh - 170px) * 9 / 16));margin:0 auto;aspect-ratio:9/16' : 'flex:1;aspect-ratio:16/9'};background:#000;border-radius:12px;overflow:hidden}
iframe{border:0}.frame iframe{position:absolute;inset:0;width:100%;height:100%}.chat{width:360px;flex:none;border-radius:12px;background:#181818}
</style><main><div class="row"><div class="frame"><iframe src="${esc(embed)}" title="${esc(title)}"
allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></div>${chat}</div>
<h1>${esc(title)}</h1><p>${info.author ? `<span>${esc(info.author)}</span>` : ''}${info.live ? '<span>Live</span>' : ''}<span>Bastion Player: YouTube gets no cookies from this page</span>
<a href="${esc(watch)}">Watch on YouTube</a>${speed}</p></main>${script}`;
    return new Response(html, { headers });
  });
}
// A tab: Watch on YouTube in the player lets that video through to YouTube; YouTube's own in-page moves to another video
// (it changes videos without loading a page) open it in the player too, replacing the page in the tab's history.
function watchPlayer(tab) {
  const wc = tab.view.webContents;
  wc.on('will-navigate', (e) => {
    const x = ytTarget(e.url);
    if (x && wc.getURL().startsWith('bastion://player/')) ytBypass.set(wc.id, ytKey(x));
  });
  // Leaving for another site or video ends it (not the player itself: Back from there returns to that YouTube page).
  wc.on('did-navigate', (_, url) => { if (ytBypass.has(wc.id) && /^https?:/.test(url) && ytKey(ytTarget(url)) !== ytBypass.get(wc.id)) ytBypass.delete(wc.id); });
  wc.on('did-navigate-in-page', (_, url, isMainFrame) => {
    const x = isMainFrame && ytTarget(url);
    if (!x || !S.store.ytPlayer || ytBypass.get(wc.id) === ytKey(x) || !electronNet.isOnline()) return;
    wc.executeJavaScript(`location.replace(${JSON.stringify(url)})`).catch(() => {}); // a real load, which the redirect catches
  });
  wc.once('destroyed', () => ytBypass.delete(wc.id));
}

Object.assign(module.exports, { PLAYER_REFERRER, hookRequests, servePlayer, watchPlayer });
