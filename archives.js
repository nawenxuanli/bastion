// Saved pages: opens Safari .webarchive files and serves saved pages, their files and YouTube stand-ins offline.
const { app, dialog, net: electronNet } = require('electron');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');
const fs = require('fs');
const { execFileSync } = require('child_process');
const Win = require('./windows');
const Tabs = require('./tabs');
const Main = require('./main');

// Chromium can't read Safari's .webarchive. Show its main page from a copy in Archives/, with the page's original address
// as the base so links work. The images, styles and fonts saved in the archive go in <page>.json beside it, and the tab
// answers its requests for them from there (serveArchive), so the page works offline, also after a restart.
// The copy keeps its own file: origin, so the archive's scripts can't act as the site it was saved from.
const ARCHIVES = path.join(app.getPath('userData'), 'Archives');
function openWebarchive(file) {
  Main.whenWindows(() => {
    let page;
    try {
      const xml = execFileSync('plutil', ['-convert', 'xml1', '-o', '-', file], { encoding: 'utf8', maxBuffer: 2 ** 31 - 1 });
      const text = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
      const field = (d, key, type) => { const m = d.match(new RegExp(`<key>${key}</key>\\s*<${type}>([^<]*)</${type}>`)); return m && (type === 'data' ? m[1].replace(/\s+/g, '') : text(m[1])); };
      // Each saved file is a flat <dict>, also those of frames (WebSubframeArchives, which hold their own page and files).
      const files = [...xml.matchAll(/<dict>((?:(?!<dict>)[\s\S])*?)<\/dict>/g)].map(([, d]) => ({ url: field(d, 'WebResourceURL', 'string'), body: field(d, 'WebResourceData', 'data'),
        mime: field(d, 'WebResourceMIMEType', 'string') || 'application/octet-stream', encoding: field(d, 'WebResourceTextEncodingName', 'string') })).filter((f) => f.url && f.body);
      const mainUrl = execFileSync('plutil', ['-extract', 'WebMainResource.WebResourceURL', 'raw', '-o', '-', file], { encoding: 'utf8' }).trim();
      const main = files.find((f) => f.url === mainUrl) || files[0];
      if (!main) throw new Error('no main page');
      let html;
      try { html = new TextDecoder(main.encoding || 'utf-8').decode(Buffer.from(main.body, 'base64')); } catch { html = Buffer.from(main.body, 'base64').toString('utf8'); }
      if (/^https?:\/\//i.test(main.url)) {
        const base = `<base href="${main.url.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`;
        html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + base) : base + html; // after <head>, so a doctype stays first
      }
      fs.mkdirSync(ARCHIVES, { recursive: true });
      page = path.join(ARCHIVES, `${path.basename(file, path.extname(file)).replace(/[^\w.-]+/g, '_')}-${Date.now()}.html`);
      const saved = {};
      for (const f of files) if (f !== main && /^https?:\/\//i.test(f.url) && !saved[f.url]) saved[f.url] = { mime: f.encoding ? `${f.mime}; charset=${f.encoding}` : f.mime, body: f.body };
      // YouTube pages in the archive (a saved watch page, or one saved in a frame) name each video's title, channel and
      // length: kept as its YouTube info, so the stand-in player knows the length even if the archive is never opened online.
      for (const f of [main, ...files]) {
        if (!/html|javascript|json/i.test(f.mime)) continue;
        const t = Buffer.from(f.body, 'base64').toString('utf8');
        for (const m of t.matchAll(/"videoDetails":\{"videoId":"([\w-]{11})"/g)) {
          const near = t.slice(m.index, m.index + 20000); // title and length come first; the channel (author) after the picture
          const get = (k) => { const v = new RegExp(`"${k}":"((?:[^"\\\\]|\\\\.)*)"`).exec(near)?.[1]; try { return v && JSON.parse(`"${v}"`); } catch { return v; } };
          const seconds = get('lengthSeconds');
          if (seconds && !saved[`youtube:${m[1]}`]) saved[`youtube:${m[1]}`] = { title: String(get('title') || '').slice(0, 300), author: String(get('author') || '').slice(0, 100), seconds: +seconds };
        }
      }
      fs.writeFileSync(`${page}.json`, JSON.stringify(saved)); // before the page, so the tab finds it when the page loads
      fs.writeFileSync(page, html);
    } catch (e) {
      console.error('Could not read web archive:', file, e.message);
      return dialog.showMessageBox(Win.frontWindow().win, { type: 'warning', message: `Bastion can't open “${path.basename(file)}”.`, detail: 'The web archive is damaged or in a format Bastion doesn’t read.' });
    }
    Tabs.createTab(Win.frontWindow(), pathToFileURL(page).href);
  });
}
// Every tab: while it shows an archive page, answer its requests for the archive's saved files (the debugger is attached
// in guardWorkers, which also attaches to frames from other sites); everything else goes to the network as usual.
// A saved frame page comes with the address of the site it was saved from, so it gets a sandbox (an opaque origin):
// an archive someone sends can't read or use that site's cookies and storage.
// Images, fonts and styles the archive lacks (Safari leaves out lazy-loaded images, and files a page fetched late) are
// added to <page>.json the first time the page loads them online, so they work offline from then on.
// Missing videos and audio are too big for that file: they're downloaded whole into <page>.files/ (keepMedia) and
// served back in pieces, as players ask for them (servePart).
// Streaming players (HLS, DASH) fetch their playlist and video pieces from script: the page's scripts and its GET
// requests from script are kept too, each piece as fetched (by address, and byte range if it asked for one), so the
// parts watched online play offline. Pieces fetched by POST or with per-visit addresses (YouTube) can't be replayed:
// offline, an embedded YouTube player is replaced by a box with the video's title and picture (kept while online,
// see keepYouTube) and a link to watch it on YouTube. "Lite" embeds only load that player when clicked, so the info for
// every YouTube video the page names is kept as soon as it opens online. Offline, other kinds of lite player get the
// box too: a link to the video opens it as a page (offlineYouTube), and YouTube's player script is replaced by a
// stand-in (youTubeStandIn) whose players are embedded players, which get the box as above.
function serveArchive(tab) {
  const wc = tab.view.webContents, dbg = wc.debugger;
  let saved = null, sidecar = null;
  let shown = null; // `saved` of the page on screen: a navigation away has already cleared `saved` by will-navigate
  tab.archive = () => shown; // for offlineYouTube
  wc.on('did-navigate', () => { shown = saved; });
  wc.on('will-navigate', (e, url) => { const box = offlineYouTube(tab, url); if (box) { e.preventDefault(); wc.loadURL(box); } });
  const writes = new Map(); // sidecar -> its pending write
  const keeping = new Set(); // media being downloaded
  const remember = (into, file, url, entry) => {
    into[url] = entry;
    if (!writes.has(file)) writes.set(file, setTimeout(() => { writes.delete(file); fs.writeFile(`${file}.json`, JSON.stringify(into), () => {}); }, 1000)); // one write per burst
  };
  const keepYouTubeInfo = (into, file, id) => {
    const key = `youtube:${id}`;
    const had = into[key];
    // Fetch again with no length or picture yet (kept offline, older info, fetch failed, read from the archive), and for
    // a live stream (length 0): once it has ended, YouTube gives its real length. Info still missing something is asked
    // for again at most hourly. Info kept by an older Bastion (before v 2, which also reads the title from the watch page)
    // is asked for again at once.
    if ((had && had.v === 2 && ((had.seconds && had.thumb) || Date.now() - (had.checked || 0) < 3600e3)) || keeping.has(key)) return;
    keeping.add(key);
    keepYouTube(tab.w.ses, id).then((entry) => entry && remember(into, file, key, { ...entry, seconds: entry.seconds ?? had?.seconds ?? null, checked: Date.now(), v: 2 }), () => {}).finally(() => keeping.delete(key));
  };
  const FETCH = { patterns: [{ urlPattern: '*' }, ...['Image', 'Font', 'Stylesheet', 'Script', 'XHR', 'Fetch'].map((resourceType) => ({ urlPattern: '*', resourceType, requestStage: 'Response' }))] };
  const header = (list, name) => (Array.isArray(list) ? list.map((h) => [h.name, h.value]) : Object.entries(list || {})).find(([k]) => k.toLowerCase() === name)?.[1];
  const keyOf = (req) => { const range = header(req.headers, 'range'); return range ? `${req.url}#${range}` : req.url; };
  dbg.on('message', async (_, method, p, sessionId) => {
    if (method === 'Target.attachedToTarget' && saved && p.targetInfo.type === 'iframe') return void dbg.sendCommand('Fetch.enable', FETCH, p.sessionId).catch(() => {});
    if (method !== 'Fetch.requestPaused') return;
    const sid = sessionId || undefined; // the page's own target comes with an empty id
    if (p.responseStatusCode !== undefined) { // an image, font, style, script or script's fetch from the web, paused before the page gets it
      const into = saved, file = sidecar, url = p.request.url, status = p.responseStatusCode;
      const key = status === 206 ? keyOf(p.request) : url;
      const type = header(p.responseHeaders, 'content-type') || 'application/octet-stream';
      const fits = p.resourceType !== 'Image' || /^image\//i.test(type); // not an error page served in an image's place
      if (into && (status === 200 || status === 206) && p.request.method === 'GET' && /^https?:/i.test(url) && fits && !into[key]) {
        const r = await dbg.sendCommand('Fetch.getResponseBody', { requestId: p.requestId }, sid).catch(() => null);
        const body = r && (r.base64Encoded ? r.body : Buffer.from(r.body).toString('base64'));
        const entry = { mime: type, ...(status === 206 && { status, range: header(p.responseHeaders, 'content-range') }) };
        if (body && body.length > 256e3 && body.length < 300e6) { // a video piece: its own file, not in the .json
          const name = require('crypto').createHash('sha1').update(key).digest('hex');
          try {
            fs.mkdirSync(`${file}.files`, { recursive: true });
            fs.writeFileSync(path.join(`${file}.files`, name), Buffer.from(body, 'base64'));
            remember(into, file, key, { ...entry, file: name, whole: true });
          } catch {}
        } else if (body) remember(into, file, key, { ...entry, body });
      }
      return void dbg.sendCommand('Fetch.continueResponse', { requestId: p.requestId }, sid).catch(() => dbg.sendCommand('Fetch.continueRequest', { requestId: p.requestId }, sid).catch(() => {}));
    }
    if (saved && !electronNet.isOnline() && /^https:\/\/www\.youtube\.com\/(iframe|player)_api\b/.test(p.request.url)) return void dbg.sendCommand('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'text/javascript' }, { name: 'Access-Control-Allow-Origin', value: '*' }], body: Buffer.from(youTubeStandIn(saved)).toString('base64') }, sid).catch(() => {});
    const yt = p.resourceType === 'Document' && /^https:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([\w-]{11})/.exec(p.request.url);
    if (yt && saved) {
      const id = yt[1], key = `youtube:${id}`, into = saved, file = sidecar;
      if (!electronNet.isOnline()) return void dbg.sendCommand('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, body: Buffer.from(youTubeBox(id, boxInfo(saved, id))).toString('base64'),
        responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }, { name: 'Content-Security-Policy', value: 'sandbox allow-popups allow-popups-to-escape-sandbox' }] }, sid).catch(() => {});
      keepYouTubeInfo(into, file, id);
    }
    const f = saved?.[keyOf(p.request)] || saved?.[p.request.url];
    if (f?.file && !f.whole) {
      let part = null;
      try { part = servePart(`${sidecar}.files`, f, p.request.headers); } catch {} // file gone: try the web
      return void dbg.sendCommand(part ? 'Fetch.fulfillRequest' : 'Fetch.continueRequest', { requestId: p.requestId, ...part }, sid).catch(() => {});
    }
    let body = f?.body;
    if (f?.whole) try { body = fs.readFileSync(path.join(`${sidecar}.files`, f.file)).toString('base64'); } catch { body = null; } // file gone: try the web
    const url = p.request.url, into = saved, file = sidecar;
    if (!f && into && p.resourceType === 'Media' && p.request.method === 'GET' && /^https?:/i.test(url) && !keeping.has(url)) {
      keeping.add(url);
      keepMedia(tab.w.ses, url, `${file}.files`).then((entry) => entry && remember(into, file, url, entry), () => {}).finally(() => keeping.delete(url));
    }
    const headers = body != null && [{ name: 'Content-Type', value: f.mime }, { name: 'Access-Control-Allow-Origin', value: '*' }, ...(f.range ? [{ name: 'Content-Range', value: f.range }] : []),
      ...(/^(text\/html|application\/xhtml|image\/svg)/i.test(f.mime) ? [{ name: 'Content-Security-Policy', value: 'sandbox allow-scripts allow-forms allow-popups' }] : [])];
    dbg.sendCommand(headers ? 'Fetch.fulfillRequest' : 'Fetch.continueRequest', headers ? { requestId: p.requestId, responseCode: f.status || 200, responseHeaders: headers, body } : { requestId: p.requestId }, sid).catch(() => {});
  });
  wc.on('did-start-navigation', (d) => {
    if (!d.isMainFrame || d.isSameDocument) return;
    let file = null;
    try { file = d.url.startsWith('file:') && fileURLToPath(d.url); } catch {}
    const was = saved;
    saved = null;
    if (file && path.dirname(file) === ARCHIVES) try { saved = JSON.parse(fs.readFileSync(`${file}.json`, 'utf8')); sidecar = file; } catch {}
    if (saved && !was) dbg.sendCommand('Fetch.enable', FETCH).catch(() => {});
    if (saved && electronNet.isOnline()) {
      let html = '';
      try { html = fs.readFileSync(file, 'utf8'); } catch {}
      const ids = new Set([...html.matchAll(/(?:youtube(?:-nocookie)?\.com\/(?:embed\/|watch\?v=|shorts\/)|youtu\.be\/|ytimg\.com\/vi(?:_webp)?\/|(?:video-?id|data-youtube-id|data-yt-id)["']?\s*[:=]\s*["']?)([\w-]{11})(?![\w-])/gi)].map((m) => m[1]));
      for (const id of [...ids].slice(0, 30)) keepYouTubeInfo(saved, file, id);
    }
    if (!saved && was) dbg.sendCommand('Fetch.disable').catch(() => {});
  });
}
// A YouTube video's title and picture, from YouTube's public oEmbed address.
async function keepYouTube(ses, id) {
  // Without the user's cookies: YouTube needn't learn which archived videos they open.
  const info = await (await ses.fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`, { credentials: 'omit' })).json().catch(() => ({}));
  const pic = info.thumbnail_url && await ses.fetch(info.thumbnail_url, { credentials: 'omit' }).catch(() => null);
  // The length isn't in oEmbed; the watch page has it (0: live). SOCS=CAI is YouTube's "reject all" consent answer, so
  // the page comes instead of a consent page. null: unknown, so the next online visit tries again.
  const page = await ses.fetch(`https://www.youtube.com/watch?v=${id}&hl=en`, { headers: { Cookie: 'SOCS=CAI' }, credentials: 'omit' }).then((r) => r.text()).catch(() => '');
  const found = /"lengthSeconds":"(\d+)"/.exec(page);
  const seconds = found ? +found[1] : null;
  // oEmbed has no title for some ended streams: the watch page's own then.
  const at = page.indexOf(`"videoDetails":{"videoId":"${id}"`);
  const text = (k) => { const m = at >= 0 && new RegExp(`"${k}":"((?:[^"\\\\]|\\\\.)*)"`).exec(page.slice(at, at + 20000)); try { return m && JSON.parse(`"${m[1]}"`); } catch { return null; } };
  return { title: String(info.title || text('title') || '').slice(0, 300), author: String(info.author_name || text('author') || '').slice(0, 100), seconds,
    ...(pic?.ok && { mime: pic.headers.get('content-type') || 'image/jpeg', thumb: Buffer.from(await pic.arrayBuffer()).toString('base64') }) };
}
// Offline, from an archive page: a link to a YouTube video opens the offline box as a page instead (a file beside the archives).
function offlineYouTube(tab, url) {
  const saved = tab.archive?.();
  const id = saved && /^https:\/\/(?:(?:www\.|m\.)?youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{11})/.exec(url)?.[1];
  if (!id || electronNet.isOnline()) return null;
  const page = path.join(ARCHIVES, `youtube-${id}.html`);
  try { fs.writeFileSync(page, youTubeBox(id, boxInfo(saved, id))); } catch { return null; }
  return pathToFileURL(page).href;
}
// Offline stand-in for YouTube's player script (www.youtube.com/iframe_api): each YT.Player becomes an embedded player
// (which shows the offline box). Nothing can play, but the player behaves as the real one would, so a page's own
// controls still work: play/pause/stop change getPlayerState() and fire onStateChange, and while "playing" the time
// advances up to the video's length (kept with the archive's YouTube info), where it ends.
function youTubeStandIn(saved = {}) {
  const kept = Object.entries(saved).filter(([k, v]) => k.startsWith('youtube:') && v && typeof v.seconds === 'number');
  const lengths = Object.fromEntries(kept.filter(([, v]) => v.seconds).map(([k, v]) => [k.slice(8), v.seconds]));
  const live = kept.filter(([, v]) => v.seconds === 0).map(([k]) => k.slice(8)); // YouTube gives live streams a length of 0
  return `(() => {
  const LENGTHS = ${JSON.stringify(lengths)}, LIVE = ${JSON.stringify(live)};
  const RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  const S = { UNSTARTED: -1, ENDED: 0, PLAYING: 1, PAUSED: 2, BUFFERING: 3, CUED: 5 };
  window.YT = { loaded: 1, PlayerState: S, ready: (f) => f(),
    Player: function (el, o = {}) {
      let f = typeof el === 'string' ? document.getElementById(el) : el;
      const embed = (id) => 'https://www.youtube.com/embed/' + encodeURIComponent(id || '');
      if (f && f.tagName !== 'IFRAME') {
        const frame = document.createElement('iframe');
        frame.src = embed(o.videoId);
        frame.width = o.width || 640;
        frame.height = o.height || 360;
        frame.style.border = '0';
        f.replaceWith(frame);
        f = frame;
      }
      let state = S.UNSTARTED, muted = false, volume = 100, id = o.videoId || (/embed\\/([\\w-]{11})/.exec(f && f.src) || [])[1] || '';
      let at = 0, since = null, end = null, rate = 1; // time is at + rate × seconds since \`since\` while playing
      const length = () => LENGTHS[id] || 0;
      const time = () => (since === null ? at : Math.min(at + rate * (performance.now() - since) / 1000, length() || Infinity));
      const listeners = {};
      const player = {};
      const emit = (name, data) => {
        const e = { target: player, data };
        const own = o.events && o.events[name];
        if (typeof own === 'function') own(e);
        for (const l of listeners[name] || []) (typeof l === 'function' ? l : window[l])?.(e);
      };
      const clock = () => { // start or stop time with the state
        clearTimeout(end);
        if (since !== null) { at = time(); since = null; }
        if (state !== S.PLAYING) return;
        if (length() && at >= length()) at = 0; // playing again after the end starts over
        since = performance.now();
        if (length()) end = setTimeout(() => { at = length(); since = null; to(S.ENDED); }, (length() - at) * 1000 / rate);
      };
      const to = (s) => { if (state === s) return; state = s; clock(); emit('onStateChange', s); };
      const load = (v, start, cue) => {
        const vid = typeof v === 'object' ? v.videoId : v;
        if (vid) { id = vid; f.src = embed(vid); }
        at = Math.max(0, +(typeof v === 'object' ? v.startSeconds : start) || 0);
        since = null;
        state = null; // so the next state always fires
        to(cue ? S.CUED : S.PLAYING);
      };
      Object.assign(player, {
        playVideo: () => to(S.PLAYING), pauseVideo: () => { if (state === S.PLAYING || state === S.BUFFERING) to(S.PAUSED); },
        stopVideo: () => { since = null; at = 0; to(S.CUED); },
        seekTo: (t) => { at = Math.min(Math.max(0, +t || 0), length() || Infinity); if (since !== null) since = performance.now(); clock(); },
        getCurrentTime: time, getDuration: () => (LIVE.includes(id) ? time() : length()), getPlayerState: () => state, // live: time watched so far, as the real player gives
        getPlaybackRate: () => rate, getAvailablePlaybackRates: () => RATES,
        setPlaybackRate: (r) => { // nearest rate YouTube offers, as the real player does
          const next = RATES.reduce((a, b) => (Math.abs(b - r) < Math.abs(a - r) ? b : a));
          if (next === rate) return;
          clock(); rate = next; clock(); // re-time from now at the new rate
          emit('onPlaybackRateChange', rate);
        },
        loadVideoById: (v, t) => load(v, t, false), cueVideoById: (v, t) => load(v, t, true), getVideoData: () => ({ video_id: id, title: '', author: '' }),
        getVideoUrl: () => 'https://www.youtube.com/watch?v=' + id, getVideoLoadedFraction: () => 0,
        mute: () => { muted = true; }, unMute: () => { muted = false; }, isMuted: () => muted, setVolume: (v) => { volume = v; }, getVolume: () => volume,
        setSize: (w, h) => { f.width = w; f.height = h; }, getIframe: () => f, destroy: () => { clearTimeout(end); f && f.remove(); },
        addEventListener: (name, l) => { (listeners[name] ||= []).push(l); }, removeEventListener: (name, l) => { listeners[name] = (listeners[name] || []).filter((x) => x !== l); },
      });
      setTimeout(() => { emit('onReady'); if (o.playerVars && o.playerVars.autoplay) player.playVideo(); });
      return player;
    } };
  setTimeout(() => window.onYouTubeIframeAPIReady && window.onYouTubeIframeAPIReady());
})();`;
}
// What an embedded YouTube player shows offline.
// A video's kept YouTube info for its offline box. With no picture kept with it, a picture of the video the archive
// itself holds (a lite player's, or one the page showed online) is used: the largest one.
// shortcut: pictures over 256 KB (kept in <page>.files) aren't looked at; thumbnails are far smaller.
function boxInfo(saved, id) {
  const info = saved[`youtube:${id}`] || {};
  if (info.thumb) return info;
  const pic = Object.entries(saved).filter(([url, f]) => f?.body && /^image\//i.test(f.mime || '') && url.startsWith('https://')
    && new RegExp(`^https://(?:i\\d?\\.ytimg\\.com|img\\.youtube\\.com)/vi(?:_webp)?/${id}/`).test(url)).sort(([, a], [, b]) => b.body.length - a.body.length)[0];
  return pic ? { ...info, mime: pic[1].mime, thumb: pic[1].body } : info;
}
function youTubeBox(id, info = {}) {
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // No picture (YouTube has none for some ended streams, or it couldn't be kept): a stand-in, a play mark on a colour
  // picked from the video's id, so each video still looks different.
  const hue = [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 0);
  const standIn = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice"><rect width="160" height="90" fill="hsl(${hue} 45% 45%)"/><path d="M116 31v28l24-14z" fill="#fff"/></svg>`;
  const pic = info.thumb ? `<img src="data:${esc(info.mime)};base64,${info.thumb}" alt="">` : `<img src="data:image/svg+xml;base64,${Buffer.from(standIn).toString('base64')}" alt="">`;
  const t = info.seconds, length = t && [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60].map((n, i) => (i ? String(n).padStart(2, '0') : n)).join(':').replace(/^0:0?/, ''); // 4:12, 1:02:03
  return `<!DOCTYPE html><meta charset="utf-8"><title>${esc(info.title || `YouTube video ${id}`)}</title><style>
html,body{margin:0;height:100%;background:#0f0f0f;color:#f1f1f1;font:14px -apple-system,system-ui,sans-serif;overflow:hidden}
img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.22}
div{position:relative;height:100%;display:flex;flex-direction:column;justify-content:center;gap:8px;padding:0 24px;box-sizing:border-box}
h1{margin:0;font-size:18px;font-weight:500;line-height:1.3}p{margin:0;color:#aaa}a{color:#f1f1f1;font-weight:500}
</style>${pic}<div><h1>${esc(info.title || `YouTube video ${id}`)}</h1><p>${info.author ? `${esc(info.author)} · ` : ''}${length ? `${length} · ` : ''}This video can't play offline.</p>
<p><a href="https://www.youtube.com/watch?v=${id}" target="_blank" rel="noopener">Watch on YouTube</a></p></div>`;
}
// Downloads a video or audio file an archive page plays (with the browsing session's cookies and blocking) into dir.
const MEDIA_MAX = 2 ** 30; // 1 GB
async function keepMedia(ses, url, dir) {
  const res = await ses.fetch(url);
  if (!res.ok || res.status !== 200 || +res.headers.get('content-length') > MEDIA_MAX) return void res.body?.cancel().catch(() => {});
  fs.mkdirSync(dir, { recursive: true });
  const name = require('crypto').createHash('sha1').update(url).digest('hex');
  const part = path.join(dir, `${name}.part`);
  const out = fs.createWriteStream(part);
  try {
    let size = 0;
    for await (const chunk of res.body) {
      if ((size += chunk.length) > MEDIA_MAX) throw new Error('too big');
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    }
    await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
    fs.renameSync(part, path.join(dir, name));
    return { mime: res.headers.get('content-type') || 'application/octet-stream', file: name };
  } catch {
    out.destroy();
    fs.rmSync(part, { force: true });
  }
}
// One piece of a kept media file, for the byte range the player asks for (at most 4 MB; it asks again for the rest).
function servePart(dir, f, headers) {
  const file = path.join(dir, f.file);
  const size = fs.statSync(file).size;
  const range = Object.entries(headers || {}).find(([k]) => k.toLowerCase() === 'range')?.[1] || '';
  const m = /bytes=(\d*)-(\d*)/.exec(range);
  let start = m?.[1] ? +m[1] : 0, end = m?.[2] ? +m[2] : size - 1;
  if (m && !m[1] && m[2]) [start, end] = [Math.max(0, size - +m[2]), size - 1]; // the last n bytes
  if (start >= size) return { responseCode: 416, responseHeaders: [{ name: 'Content-Range', value: `bytes */${size}` }] };
  end = Math.min(end, size - 1, start + 4 * 2 ** 20 - 1);
  const buf = Buffer.alloc(end - start + 1);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, buf.length, start); } finally { fs.closeSync(fd); }
  return { responseCode: 206, body: buf.toString('base64'), responseHeaders: [{ name: 'Content-Type', value: f.mime }, { name: 'Accept-Ranges', value: 'bytes' },
    { name: 'Content-Range', value: `bytes ${start}-${end}/${size}` }, { name: 'Content-Length', value: String(buf.length) }, { name: 'Access-Control-Allow-Origin', value: '*' }] };
}
// Archive pages no open, closed or restorable tab still shows (with their .json and .files/).
function pruneArchives(...states) {
  const kept = JSON.stringify(states);
  try {
    for (const name of fs.readdirSync(ARCHIVES)) {
      const page = path.join(ARCHIVES, name.replace(/\.(json|files)$/, ''));
      if (!kept.includes(pathToFileURL(page).href)) fs.rmSync(path.join(ARCHIVES, name), { recursive: true, force: true });
    }
  } catch {}
}

Object.assign(module.exports, { openWebarchive, serveArchive, offlineYouTube, pruneArchives });
