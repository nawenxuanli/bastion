// Guard inside the page, in every frame, before any of the page's own scripts run:
// - Block fingerprinting: canvas, WebGL, audio and CPU-count readings get small changes that are the same for a site
//   all session but different per site and per launch, so trackers can't use them to recognise you across sites.
// - Cookies: a frame from another site than the page (or any frame, with cookies blocked for all) can't use
//   document.cookie. main.js strips the same cookies from the frame's requests.
// main.js says what applies (null: nothing, e.g. Guard is off or it's Bastion's own page).
// guard.js also requires this file, for protect(), which it runs in web workers the same way (they get no preload).
if (process.type === 'browser') module.exports = protect;
else {
  const { ipcRenderer, contextBridge, webFrame } = require('electron');
  const cfg = ipcRenderer.sendSync('shields-frame', location.href);
  if (cfg && (cfg.seed || cfg.noCookies)) contextBridge.executeInMainWorld({ func: protect, args: [cfg] });
  // The ad blocker's scriptlets, in the page's world before its scripts (and past its CSP, like an extension's).
  // Scriptlets (e.g. json-prune) all declare top-level `class JSONPath`: a block scope each stops redeclaration errors.
  for (const code of cfg?.scripts || []) webFrame.executeJavaScript(`{\n${code}\n}`).catch(() => {});
  if (cfg?.ytSkip) contextBridge.executeInMainWorld({ func: skipYouTubeAds });
}

// YouTube: when an ad starts, reload the video at the same spot: the fresh load usually comes without the ad, at once.
// If YouTube serves one again, hide and mute it, jump to its end (or play it at 16x) and press Skip; the video's sound
// and speed come back after. YouTube can hold the player a few seconds after that jump: "Skipping ad…" shows then.
function skipYouTubeAds() {
  const css = new CSSStyleSheet(); // not an inline <style>: YouTube's CSP would block that
  css.replaceSync(`#movie_player.ad-showing video { visibility: hidden }
    .ytp-ad-module, .ytp-ad-player-overlay-layout { display: none !important }
    #movie_player.ad-showing::after { content: 'Skipping ad…'; position: absolute; inset: 0; z-index: 100; display: grid; place-items: center;
      color: #fff; font: 500 15px -apple-system, system-ui, sans-serif; pointer-events: none }`);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, css];
  let before = null; // { muted, rate } before the ad, while one plays
  let at = { id: '', t: 0 }; // which video played outside ads, and where it was
  const reloads = new Map(); // video id -> reloads for ads so far
  setInterval(() => {
    const p = document.getElementById('movie_player');
    const v = p?.querySelector('video');
    if (!v) return;
    const id = new URLSearchParams(location.search).get('v'); // the page's video: during an ad the player reports the ad's
    if (p.classList.contains('ad-showing')) {
      if (id && (reloads.get(id) || 0) < 6 && typeof p.loadVideoById === 'function') {
        reloads.set(id, (reloads.get(id) || 0) + 1);
        return p.loadVideoById({ videoId: id, startSeconds: at.id === id ? at.t : 0 });
      }
      before ??= { muted: v.muted, rate: v.playbackRate };
      v.muted = true;
      v.playbackRate = 16;
      if (Number.isFinite(v.duration) && v.duration > 0 && v.currentTime < v.duration - 0.1) v.currentTime = v.duration;
      p.querySelector('.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern')?.click();
    } else {
      if (before) {
        v.muted = before.muted;
        v.playbackRate = before.rate;
        before = null;
      }
      if (id && p.getVideoData?.().video_id === id) at = { id, t: v.currentTime };
    }
  }, 200);
}

// Runs in the page's own world (or a worker's), so it can't use anything from this file outside itself.
function protect({ seed, noCookies }) {
  const native = new WeakMap(); // our replacement function -> the source text of the one it replaces
  const done = new WeakSet(); // windows already protected
  const prng = (salt) => {
    let s = (seed ^ Math.imul(salt | 0, 2654435761)) >>> 0 || 1;
    return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
  };

  function install(win) {
    if (done.has(win)) return;
    done.add(win);
    const fnToString = win.Function.prototype.toString;
    // Replace obj[name] (or its getter/setter), looking native to the page: same name, length and toString text.
    const patch = (obj, name, make, kind = 'value') => {
      const d = obj && Object.getOwnPropertyDescriptor(obj, name);
      const orig = d?.[kind];
      if (typeof orig !== 'function') return;
      const fn = make(orig);
      Object.defineProperty(fn, 'name', { value: orig.name });
      Object.defineProperty(fn, 'length', { value: orig.length });
      native.set(fn, fnToString.call(orig));
      Object.defineProperty(obj, name, { ...d, [kind]: fn });
    };
    patch(win.Function.prototype, 'toString', (orig) => function () { return native.has(this) ? native.get(this) : orig.call(this); });

    // Frames the page makes itself (about:blank) get no preload: protect them when the page reaches into them.
    const child = (w) => { try { if (w) install(w); } catch {} return w; }; // another site's frame: not ours to change
    patch(win.HTMLIFrameElement?.prototype, 'contentWindow', (orig) => function () { return child(orig.call(this)); }, 'get');
    patch(win.HTMLIFrameElement?.prototype, 'contentDocument', (orig) => function () { const d = orig.call(this); child(d?.defaultView); return d; }, 'get');

    if (noCookies) {
      patch(win.Document?.prototype, 'cookie', () => function () { return ''; }, 'get');
      patch(win.Document?.prototype, 'cookie', () => function () {}, 'set');
      patch(win, 'cookieStore', () => function () { return undefined; }, 'get');
    }
    if (!seed) return;

    // Canvas: flip the lowest bit of a few pixels, at places fixed by the site's seed and the canvas size.
    const perturb = (data, w, h) => {
      const r = prng(w * 65599 + h);
      for (let k = Math.min(16, w * h); k > 0; k--) data[Math.floor(r() * w * h) * 4 + Math.floor(r() * 3)] ^= 1;
    };
    // Canvases on the page, and OffscreenCanvas (in the page or a worker).
    const onPage = win.CanvasRenderingContext2D?.prototype.getImageData, offscreen = win.OffscreenCanvasRenderingContext2D?.prototype.getImageData;
    for (const C2D of [win.CanvasRenderingContext2D?.prototype, win.OffscreenCanvasRenderingContext2D?.prototype]) {
      patch(C2D, 'getImageData', (orig) => function (...a) { const img = orig.apply(this, a); perturb(img.data, img.width, img.height); return img; });
    }
    // toDataURL / toBlob / convertToBlob read the canvas: give them a copy with the same changes.
    const copy = (canvas) => {
      const c = canvas.ownerDocument ? canvas.ownerDocument.createElement('canvas') : new win.OffscreenCanvas(canvas.width, canvas.height);
      c.width = canvas.width;
      c.height = canvas.height;
      const x = c.getContext('2d');
      x.drawImage(canvas, 0, 0);
      const img = (canvas.ownerDocument ? onPage : offscreen).call(x, 0, 0, c.width, c.height); // throws for a canvas with another site's images, as the original would
      perturb(img.data, c.width, c.height);
      x.putImageData(img, 0, 0);
      return c;
    };
    for (const [proto, name] of [[win.HTMLCanvasElement?.prototype, 'toDataURL'], [win.HTMLCanvasElement?.prototype, 'toBlob'], [win.OffscreenCanvas?.prototype, 'convertToBlob']]) {
      patch(proto, name, (orig) => function (...a) {
        let c = this;
        if (this.width && this.height) try { c = copy(this); } catch {}
        return orig.apply(c, a);
      });
    }

    // WebGL: the graphics card's make and model become generic.
    for (const proto of [win.WebGLRenderingContext?.prototype, win.WebGL2RenderingContext?.prototype]) {
      patch(proto, 'getParameter', (orig) => function (p) {
        if (p === 0x9245) return 'Google Inc.'; // UNMASKED_VENDOR_WEBGL
        if (p === 0x9246) return 'ANGLE (Generic GPU)'; // UNMASKED_RENDERER_WEBGL
        return orig.call(this, p);
      });
    }

    // Audio: scale rendered samples by a factor a hair off 1, once per buffer.
    const factor = 1 + (prng(3)() - 0.5) * 2e-5;
    const scaled = new WeakSet();
    patch(win.AudioBuffer?.prototype, 'getChannelData', (orig) => function (...a) {
      const d = orig.apply(this, a);
      if (!scaled.has(d)) { scaled.add(d); for (let i = 0; i < d.length; i++) d[i] *= factor; }
      return d;
    });
    patch(win.AnalyserNode?.prototype, 'getFloatFrequencyData', (orig) => function (arr) {
      orig.call(this, arr);
      for (let i = 0; i < arr.length; i++) arr[i] *= factor;
    });

    // CPU count: somewhere between 2 and the real one.
    for (const proto of [win.Navigator?.prototype, win.WorkerNavigator?.prototype]) {
      patch(proto, 'hardwareConcurrency', (orig) => function () {
        const n = orig.call(this);
        return n > 2 ? 2 + Math.floor(prng(5)() * (n - 1)) : n;
      }, 'get');
    }
  }
  install(globalThis);
}
