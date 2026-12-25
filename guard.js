// Guard: Bastion's tracker and ad blocking, per-site controls, cookie and referrer trimming, and fingerprint noise.
const { app, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { ElectronBlocker, Request, adsAndTrackingLists } = require('@ghostery/adblocker-electron');
const { getDomain } = require('tldts-experimental');
const S = require('./state');
const Win = require('./windows');
const Commands = require('./commands');
const Private = require('./private');
const Player = require('./player');

const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
// Guard turned off in a private or Tor window only last until those windows close (privateAllow), so they leave no trace.
const privateAllow = new Set();
const shieldsDown = (u, w) => S.store.allowlist.includes(hostOf(u)) || (!!w && Private.isPrivate(w) && privateAllow.has(hostOf(u)));
// Guard's controls, per site (store.sites[host]) over defaults for all sites (store.shieldDefaults) over these.
// ads: 'aggressive' blocks every listed request, 'standard' lets the site's own (same-site) requests through, 'allow' blocks none.
// cookies: 'cross' strips cookies from and to other sites' requests in the page, 'all' strips every cookie, 'allow' none.
const SHIELD_DEFAULTS = { ads: 'aggressive', https: true, scripts: false, fp: true, cookies: 'cross', social: true, forget: false, referrer: true };
const privateSites = new Map(); // a private or Tor window's per-site changes: forgotten with those windows, like privateAllow
const siteOf = (u) => { try { const h = new URL(u).hostname; return getDomain(h) || h; } catch { return ''; } };
const shieldsFor = (u, w) => ({ ...SHIELD_DEFAULTS, ...S.store.shieldDefaults, ...S.store.sites[hostOf(u)], ...(w && Private.isPrivate(w) ? privateSites.get(hostOf(u)) : null) });
// The page a request belongs to: the request itself for a top-level navigation, else what the tab or popup shows
// (for a blank popup that a page fills in, that page).
const pageOf = (d, tab) => {
  if (d.resourceType === 'mainFrame') return d.url;
  const url = tab?.view.webContents.getURL() || '';
  return tab?.popupOf && !/^https?:/.test(url) ? tab.popupOf.view.webContents?.getURL() || '' : url;
};
// Tracking parameters removed from links you open (ones used on every site).
const TRACKING_PARAMS = new Set(`__hsfp __hssc __hstc __s _bhlid _branch_match_id _branch_referrer _gl _hsenc _openstat at_recipient_id
  at_recipient_list bbeml bsft_clkid bsft_uid dclid et_rid fb_action_ids fb_comment_id fbclid gclid guce_referrer guce_referrer_sig hsCtaTracking
  irclickid mc_eid ml_subscriber ml_subscriber_hash msclkid mtm_cid oft_c oft_ck oft_d oft_id oft_ids oft_k oft_lk oft_sk oly_anon_id oly_enc_id
  pk_cid rb_clickid s_cid sc_customer sc_eh sc_uid sfmc_activityid sfmc_id sms_click sms_source sms_uph srsltid ss_email_id syclid ttclid twclid
  unicorn_click_id vero_conv vero_id vgo_ee wbraid wickedid yclid ymclid ysclid`.split(/\s+/));
// Hosts whose https failed this run: they load over http again (see did-fail-load in createTab).
const httpOnly = new Set();
const upgradable = (u) => !u.port && u.hostname.includes('.') && !/^[\d.]+$|:|\.(local|localhost|test|onion|internal|lan|home\.arpa)$/.test(u.hostname) && !httpOnly.has(u.hostname);
// A top-level navigation's new address with Guard applied (https, no tracking parameters), or null if unchanged.
function cleanNavigation(url, set, tab) {
  let u; try { u = new URL(url); } catch { return null; }
  let changed = false;
  if (set.https && u.protocol === 'http:' && upgradable(u)) { u.protocol = 'https:'; changed = true; }
  if (set.ads !== 'allow') for (const k of [...u.searchParams.keys()]) if (TRACKING_PARAMS.has(k)) { u.searchParams.delete(k); changed = true; }
  if (changed && tab && url.startsWith('http:') && u.protocol === 'https:') tab.upgraded = { from: url, to: u.href };
  return changed ? u.href : null;
}
// Social embeds (social: true): Facebook, X and LinkedIn widgets, buttons and embedded posts in other sites.
const SOCIAL_FILTERS = ElectronBlocker.parse(`
||connect.facebook.net^$third-party,domain=~facebook.com|~facebook.net|~fb.com|~fbcdn.net|~fbsbx.com|~instagram.com|~messenger.com|~whatsapp.com
||connect.facebook.com^$third-party,domain=~facebook.com|~facebook.net|~fb.com|~fbcdn.net|~fbsbx.com|~instagram.com|~messenger.com|~whatsapp.com
||facebook.com/plugins/$third-party,domain=~facebook.com|~facebook.net|~fb.com|~fbcdn.net|~fbsbx.com|~instagram.com|~messenger.com|~whatsapp.com
||api.twitter.com^$third-party,domain=~twitter.com|~x.com|~tweetdeck.com
||platform.twitter.com^$third-party,domain=~twitter.com|~x.com|~tweetdeck.com
||api.x.com^$third-party,domain=~twitter.com|~x.com|~tweetdeck.com
||platform.x.com^$third-party,domain=~twitter.com|~x.com|~tweetdeck.com
||licdn.com^$third-party,domain=~linkedin.com|~lnkd.in
||linkedin.com^$third-party,domain=~lnkd.in
`);
const socialEmbed = (url, page) => SOCIAL_FILTERS.match(Request.fromRawDetails({ url, sourceUrl: page, type: 'script' })).match;
const isCookie = (k) => /^(set-)?cookie$/i.test(k);
// Sign in with Google buttons and prompts on other sites need Google's cookies, so they keep them.
const GOOGLE_SIGNIN = /^https:\/\/accounts\.google\.com\//;
const stripCookies = (set, url, page) => set.cookies === 'all' || (set.cookies === 'cross' && siteOf(url) !== siteOf(page) && !GOOGLE_SIGNIN.test(url));
function onBeforeSendHeaders(d, cb) {
  // Bastion Player's embedded YouTube player: YouTube refuses to play (error 153) without a web address as the referrer,
  // which a bastion:// page doesn't send. The player names Bastion's own homepage, as a site embedding it would.
  const tab = Win.pageTab(d.webContentsId);
  if (tab?.view.webContents.getURL().startsWith('bastion://player/')) { // Bastion Player: no cookies to anyone, ever
    const headers = Object.fromEntries(Object.entries(d.requestHeaders).filter(([k]) => !isCookie(k)));
    // YouTube's players refuse to play (error 153) without a web address as referrer, which a bastion:// page doesn't send:
    // the player names Bastion's homepage, as a site embedding them would.
    if (d.resourceType === 'subFrame' && d.frame?.parent?.url.startsWith('bastion://player/')) headers.Referer = Player.PLAYER_REFERRER;
    return cb({ requestHeaders: headers });
  }
  const page = pageOf(d, tab);
  if (!tab || shieldsDown(page, tab.w)) return cb({});
  const set = shieldsFor(page, tab.w);
  let headers = d.requestHeaders;
  if (stripCookies(set, d.url, page) && Object.keys(headers).some(isCookie)) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !isCookie(k)));
  const ref = set.referrer && trimReferrer(headers.Referer, d.url);
  if (ref) headers = { ...headers, Referer: ref };
  cb(headers === d.requestHeaders ? {} : { requestHeaders: headers });
}
// Referrer privacy (referrer: true): a request to another site gets only the origin of the page it came from
// (https://site.com/), even when that page asks to send its full address. Same-site requests keep the full referrer.
// shortcut: rewrites the Referer header only; the page's document.referrer is set by Chromium, upgrade via a preload if needed.
function trimReferrer(ref, url) {
  if (!ref || siteOf(ref) === siteOf(url)) return '';
  try { const o = `${new URL(ref).origin}/`; return o === ref ? '' : o; } catch { return ''; }
}
// "Forget me when I close this site" (forget: true): once no tab in that window's session shows the site any more,
// its cookies and storage are deleted, so it doesn't remember you next time.
const forgetting = new Set(); // deletions under way, and closing pages that may start one: Bastion waits for them before it quits
function beforeQuit(work) {
  const p = work.catch(() => {}).finally(() => forgetting.delete(p));
  forgetting.add(p);
}
const forgetSite = (...args) => beforeQuit(forgetNow(...args));
async function forgotten() { while (forgetting.size) await Promise.all(forgetting); }
async function forgetNow(tab, url, origins) {
  const w = tab.w, site = siteOf(url);
  if (!site || S.quitting || shieldsDown(url, w) || !shieldsFor(url, w).forget) return;
  const siteIn = (t) => t.site ?? (t.later ? siteOf(t.later.entries[t.later.index]?.url || '') : ''); // a restored tab not loaded yet counts
  if ([...Win.windows].some((x) => x.ses === w.ses && [...x.tabs.values()].some((t) => t !== tab && siteIn(t) === site))) return;
  const ofSite = (d) => { d = d.replace(/^\./, ''); return d === site || d.endsWith('.' + site); };
  const cookies = (await w.ses.cookies.get({}).catch(() => [])).filter((c) => ofSite(c.domain || ''));
  await Promise.all([
    ...cookies.map((c) => w.ses.cookies.remove(`${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}${c.path || '/'}`, c.name).catch(() => {})),
    ...[...origins].map((origin) => w.ses.clearStorageData({ origin, storages: ['filesystem', 'indexdb', 'localstorage', 'shadercache', 'websql', 'serviceworkers', 'cachestorage'] }).catch(() => {})),
  ]);
  await w.ses.cookies.flushStore();
}
// Web workers get no preload, so the fingerprinting protection reaches them through the tab's debugger instead: every
// worker (of the page or its frames) starts paused, gets the same protection as the page (ui/shields.js), then runs.
const PROTECT = require('./ui/shields.js').toString();
function guardWorkers(tab) {
  const wc = tab.view.webContents, dbg = wc.debugger;
  try { dbg.attach('1.3'); } catch { return; }
  const autoAttach = (sessionId) => dbg.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId).catch(() => {});
  autoAttach();
  dbg.on('message', async (_, method, params, sessionId) => {
    if (method !== 'Target.attachedToTarget') return;
    const { sessionId: sid, targetInfo: t } = params;
    if (/worker/.test(t.type)) {
      const top = wc.getURL();
      const set = /^https?:/.test(top) && !shieldsDown(top, tab.w) && shieldsFor(top, tab.w);
      if (set?.fp) await dbg.sendCommand('Runtime.evaluate', { expression: `(${PROTECT})(${JSON.stringify({ seed: noiseSeed(siteOf(top)), noCookies: false })})` }, sid).catch(() => {});
    } else await autoAttach(sid); // another site's frame: watch its workers too
    dbg.sendCommand('Runtime.runIfWaitingForDebugger', {}, sid).catch(() => {});
  });
}
// Per-launch secret: fingerprinting noise is the same for a site all session, different per site and per launch.
const NOISE_KEY = require('crypto').randomBytes(16).toString('hex');
const noiseSeed = (site) => require('crypto').createHash('sha256').update(NOISE_KEY + site).digest().readUInt32LE(0) || 1;
// From ui/shields.js, before any script runs in a frame: what to protect there.
ipcMain.on('shields-frame', (e, href) => {
  const tab = Win.pageTab(e.sender.id);
  const top = e.senderFrame?.parent ? e.sender.getURL() : href;
  if (!S.shields || !tab || !/^https?:/.test(top) || shieldsDown(top, tab.w)) return (e.returnValue = null);
  const set = shieldsFor(top, tab.w);
  e.returnValue = { seed: set.fp ? noiseSeed(siteOf(top)) : 0, noCookies: /^https?:/.test(href) && stripCookies(set, href, top), scripts: set.ads === 'allow' ? [] : scriptletsFor(href),
    ytSkip: set.ads !== 'allow' && !e.senderFrame?.parent && YOUTUBE.test(hostOf(href)) };
});

// The filter lists' scriptlets for a frame (e.g. YouTube's set-constant and json-prune, which take the ads out of the
// player's data). ui/shields.js runs them before the page's own scripts: run any later and the ad has already loaded.
// On YouTube, leave out the ones that delete the ads from the player's data: videos streamed with SABR have the ads
// in the stream itself, which then waits forever for the deleted ad ("Something went wrong", stuck loading).
// ui/shields.js skips YouTube's ads in the player instead (ytSkip).
const YOUTUBE = /(^|\.)youtube\.com$/;
function scriptletsFor(href) {
  let u;
  try { u = new URL(href); } catch { return []; }
  if (!/^https?:$/.test(u.protocol)) return [];
  const { scripts } = S.shields.getCosmeticsFilters({ url: href, hostname: u.hostname, domain: getDomain(u.hostname) || u.hostname,
    getBaseRules: false, getInjectionRules: true, getExtendedRules: false, getRulesFromHostname: true, getRulesFromDOM: false });
  return YOUTUBE.test(u.hostname) ? scripts.filter((s) => !/adPlacements|adSlots|playerAds/.test(s)) : scripts;
}

// Ad, tracker and cookie-notice lists, plus AdGuard's DNS filter for ad, tracker and device-telemetry hosts.
const GHOSTERY_ASSETS = 'https://raw.githubusercontent.com/ghostery/adblocker/master/packages/adblocker/assets/';
const FILTER_LISTS = [
  ...adsAndTrackingLists, // EasyList, EasyPrivacy, Peter Lowe's, uBlock Origin's filters, badware, privacy, unbreak
  `${GHOSTERY_ASSETS}easylist/easylist-cookie.txt`, // cookie notices
  `${GHOSTERY_ASSETS}ublock-origin/annoyances-cookies.txt`,
  'https://adguardteam.github.io/AdGuardSDNSFilter/Filters/filter.txt',
];
async function setupShields() {
  const cache = path.join(app.getPath('userData'), 'engine-v3.bin');
  for (const old of ['engine.bin', 'engine-v2.bin']) fs.rm(path.join(app.getPath('userData'), old), { force: true }, () => {}); // built from older sets of lists
  // Refresh filter lists daily: YouTube changes its ad delivery often.
  try { if (Date.now() - fs.statSync(cache).mtimeMs > 864e5) fs.unlinkSync(cache); } catch {}
  // A list that fails to download is left out (until tomorrow's refresh) rather than leaving every site unprotected.
  const listFetch = (u, o) => (FILTER_LISTS.includes(u)
    ? fetch(u, o).then((r) => (r.ok ? r : new Response(''))).catch(() => new Response(''))
    : fetch(u, o));
  const blocker = await ElectronBlocker.fromLists(listFetch, FILTER_LISTS, {}, {
    path: cache,
    read: fs.promises.readFile,
    write: fs.promises.writeFile,
  });

  // Per-site Guard controls and blocked counters, layered over the engine's own handlers.
  const count = (tab, url) => {
    if (!tab) return;
    tab.blocked++;
    S.store.totalBlocked++;
    tab.log.unshift(url);
    tab.log.length = Math.min(tab.log.length, 200);
    Commands.sendState(tab.w);
  };
  const onBeforeRequest = blocker.onBeforeRequest;
  blocker.onBeforeRequest = (details, cb) => {
    const tab = Win.pageTab(details.webContentsId);
    const page = pageOf(details, tab);
    if (tab && shieldsDown(page, tab.w)) return cb({});
    const set = shieldsFor(page, tab?.w);
    const to = details.resourceType === 'mainFrame' && cleanNavigation(details.url, set, tab);
    if (to) return cb({ redirectURL: to });
    if (tab && set.scripts && details.resourceType === 'script') { count(tab, details.url); return cb({ cancel: true }); }
    if (set.social && details.resourceType !== 'mainFrame' && socialEmbed(details.url, page)) { count(tab, details.url); return cb({ cancel: true }); }
    if (set.ads === 'allow' || (set.ads === 'standard' && details.resourceType !== 'mainFrame' && siteOf(details.url) === siteOf(page))) return cb({});
    onBeforeRequest(details, (res) => {
      if (res.cancel || res.redirectURL) count(tab, details.url);
      cb(res);
    });
  };
  // After the engine's own changes (its CSP rules): strip cookies, and forbid every script when scripts are blocked.
  const onHeadersReceived = blocker.onHeadersReceived;
  blocker.onHeadersReceived = (details, cb) => onHeadersReceived(details, (res) => {
    const tab = Win.pageTab(details.webContentsId);
    const page = pageOf(details, tab);
    if (!tab || shieldsDown(page, tab.w)) return cb(res);
    const set = shieldsFor(page, tab.w);
    const headers = { ...(res.responseHeaders || details.responseHeaders) };
    let changed = false;
    if (stripCookies(set, details.url, page)) for (const k of Object.keys(headers)) if (isCookie(k)) { delete headers[k]; changed = true; }
    if (set.scripts && (details.resourceType === 'mainFrame' || details.resourceType === 'subFrame')) {
      const k = Object.keys(headers).find((h) => /^content-security-policy$/i.test(h)) || 'Content-Security-Policy';
      headers[k] = [...(headers[k] || []), "script-src 'none'"]; // inline scripts and event handlers too
      changed = true;
    }
    cb(changed ? { ...res, responseHeaders: headers } : res);
  });
  const onInjectCosmetic = blocker.onInjectCosmeticFilters;
  blocker.onInjectCosmeticFilters = (event, url, msg) => {
    const wc = event.sender;
    if (shieldsDown(wc.getURL(), Win.pageTab(wc.id)?.w) || shieldsFor(wc.getURL(), Win.pageTab(wc.id)?.w).ads === 'allow') return;
    // Only the CSS from here: scriptlets already ran at document start in every frame (scriptletsFor, ui/shields.js).
    // This async path is too late for them, and a second copy patching the player mid-load breaks playback.
    const sender = { insertCSS: (css, opts) => wc.insertCSS(css, opts).catch(() => {}), executeJavaScript: () => {} };
    return onInjectCosmetic(Object.create(event, { sender: { value: sender } }), url, msg);
  };

  blocker.enableBlockingInSession(S.ses);
  Private.shieldExtras(S.ses);
  S.shields = blocker; // private and Tor sessions turn it on when first used (sessionFor)
}

Object.assign(module.exports, {
  hostOf, privateAllow, shieldsDown, SHIELD_DEFAULTS, privateSites, siteOf, shieldsFor, httpOnly, onBeforeSendHeaders,
  forgetSite, beforeQuit, forgotten, guardWorkers, setupShields
});
