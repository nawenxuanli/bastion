// New tab wallpapers: landscapes drawn as SVG (nothing downloaded), soft gradients, or the user's own image. Scenes and
// gradients have a night version (dark appearance) and a day version (light appearance), with the same hills.
// The names here must match WALLPAPERS in wallpaper.js. A wallpaper is 'scene:<id>', 'gradient:<id>', 'image:<file URL>' or 'none'.

const SCENES = {
  // A fortress wall on the middle ridge with one lit window: Bastion's lantern.
  rampart: { sky: ['#0d121c', '#26303f'], stars: 140, ridges: ['#2a3442', '#1d2530', '#141a22', '#0c1016'], wall: ['#1d2530', '#1a212b'],
    day: { sky: ['#c3d0dc', '#eef1f4'], ridges: ['#d2dae2', '#b9c4cf', '#a1aebb', '#8896a4'], wall: ['#aab5c1', '#9eaab7'] } },
  dusk: { sky: ['#17131f', '#5b3b36'], stars: 30, ridges: ['#3d2c35', '#2a2029', '#1b151c', '#0f0c11'],
    day: { sky: ['#ead9d3', '#f7eee8'], ridges: ['#e4d3d0', '#d2bfbe', '#bfaaac', '#a9949a'] } },
  fog: { sky: ['#24282d', '#434950'], stars: 0, ridges: ['#474d53', '#363b40', '#272a2e', '#1a1c1f'], haze: true,
    day: { sky: ['#dfe2e5', '#f3f4f5'], ridges: ['#e6e8ea', '#d4d7da', '#c1c5c9', '#adb2b7'] } },
  moonrise: { sky: ['#0a0e16', '#1c2838'], stars: 180, moon: '#dfe4ea', ridges: ['#243041', '#19222f', '#11171f', '#0a0d12'],
    day: { sky: ['#b7c8da', '#e9eff5'], moon: '#f6f8fa', ridges: ['#cbd5e0', '#b1bfcd', '#97a7b8', '#7f90a3'] } },
};
const GRADIENTS = {
  slate: { night: ['#2c3139', '#111215'], day: ['#dde2e8', '#f6f7f9'] },
  ember: { night: ['#3b2519', '#121214'], day: ['#f2dfd2', '#faf6f3'] },
  harbor: { night: ['#1b2a33', '#0e1215'], day: ['#d6e5ec', '#f4f8fa'] },
  moss: { night: ['#232a20', '#101210'], day: ['#dfe7d8', '#f6f8f3'] },
};

// Same picture every time: a small seeded random number generator.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}
const hash = (str) => [...str].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

const W = 1600;
const H = 1000;
// A ridge line across the width: a few overlapping waves around a base height.
function ridge(rand, base, amp) {
  const waves = [0, 1, 2].map((i) => ({ f: (1 + rand() * 2) * (i + 1), p: rand() * Math.PI * 2, a: amp / (i + 1) }));
  const pts = [];
  for (let x = 0; x <= W; x += 20) pts.push([x, base + waves.reduce((y, w) => y + Math.sin((x / W) * Math.PI * w.f + w.p) * w.a, 0)]);
  return pts;
}
const path = (pts) => `M0 ${H} L${pts.map(([x, y]) => `${x} ${y.toFixed(1)}`).join(' L')} L${W} ${H} Z`;

function sceneSvg(id, day) {
  const base = SCENES[id] || SCENES.rampart;
  const s = day ? { ...base, ...base.day } : base;
  const rand = rng(hash(id));
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice">`,
    `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.sky[0]}"/><stop offset=".75" stop-color="${s.sky[1]}"/></linearGradient>`,
    '<radialGradient id="glow"><stop offset="0" stop-color="#fb6a2c" stop-opacity=".4"/><stop offset="1" stop-color="#fb6a2c" stop-opacity="0"/></radialGradient>',
    '<radialGradient id="halo"><stop offset="0" stop-color="#e9edf2" stop-opacity=".25"/><stop offset="1" stop-color="#e9edf2" stop-opacity="0"/></radialGradient></defs>',
    `<rect width="${W}" height="${H}" fill="url(#sky)"/>`];
  for (let i = 0; i < s.stars; i++) { // drawn at night only, but always drawn from rand so the hills come out the same
    const star = `<circle cx="${(rand() * W).toFixed(0)}" cy="${(rand() * H * 0.55).toFixed(0)}" r="${(0.6 + rand() * 1.1).toFixed(1)}" fill="#e9edf2" opacity="${(0.2 + rand() * 0.6).toFixed(2)}"/>`;
    if (!day) out.push(star);
  }
  if (s.moon) out.push(`${day ? '' : '<circle cx="1180" cy="250" r="180" fill="url(#halo)"/>'}<circle cx="1180" cy="250" r="46" fill="${s.moon}"/>`);
  const bases = [610, 690, 780, 870];
  s.ridges.forEach((color, i) => {
    const pts = ridge(rand, bases[i], 50 - i * 8);
    out.push(`<path d="${path(pts)}" fill="${color}"${s.haze && i < 3 ? ' opacity=".92"' : ''}/>`);
    if (s.wall && i === 1) out.push(wall(pts, s.wall, day));
  });
  out.push('</svg>');
  return out.join('');
}

// A stretch of crenellated wall and a tower, standing on the ridge, with one warm window (lit at night).
function wall(pts, [wallColor, towerColor], day) {
  const at = (x) => pts.reduce((a, b) => (Math.abs(b[0] - x) < Math.abs(a[0] - x) ? b : a))[1];
  const x0 = 980;
  const x1 = 1340;
  const ground = Math.min(at(x0), at(x1), at((x0 + x1) / 2)) + 6;
  const top = ground - 46;
  const parts = [`<rect x="${x0}" y="${top}" width="${x1 - x0}" height="${H - top}" fill="${wallColor}"/>`];
  for (let x = x0; x < x1; x += 24) parts.push(`<rect x="${x}" y="${top - 12}" width="12" height="12" fill="${wallColor}"/>`);
  const tx = 1220;
  const tt = top - 90;
  parts.push(`<rect x="${tx}" y="${tt}" width="64" height="${H - tt}" fill="${towerColor}"/>`);
  for (let x = tx; x < tx + 64; x += 16) parts.push(`<rect x="${x}" y="${tt - 12}" width="8" height="12" fill="${towerColor}"/>`);
  if (!day) parts.push(`<circle cx="${tx + 32}" cy="${tt + 40}" r="36" fill="url(#glow)"/>`);
  parts.push(`<rect x="${tx + 27}" y="${tt + 30}" width="10" height="16" rx="2" fill="${day ? '#7d6a62' : '#fb8a4c'}"/>`);
  return parts.join('');
}

// Fill `el` with the wallpaper (the day version when `day`); returns whether it is an image (which gets a scrim so the
// text stays readable, and keeps the light-on-dark text in either appearance).
function drawWallpaper(el, spec, day) {
  const [kind, ...rest] = String(spec || '').split(':');
  const id = rest.join(':');
  el.replaceChildren();
  el.style.background = '';
  if (kind === 'scene') el.innerHTML = sceneSvg(id, day);
  else if (kind === 'gradient') { const [a, b] = (GRADIENTS[id] || GRADIENTS.slate)[day ? 'day' : 'night']; el.style.background = `linear-gradient(160deg, ${a}, ${b})`; }
  else if (kind === 'image' && id.startsWith('file:')) el.append(Object.assign(new Image(), { src: id, alt: '' }));
  return kind === 'image';
}
