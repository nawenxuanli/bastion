// Rampart Run: the game on the "You're offline" page (errorpage.js). Bastion's shield runs along the castle wall, jumps
// trackers and ad signs, and ducks under pop-ups. Both functions run inside the page (stringified), so they use nothing from here.

// The rules, without drawing (test: node offline-game.test.js). Units are px on a 640 × 200 field, and seconds.
function rules() {
  const W = 640, GROUND = 160, X = 56, GRAVITY = 2000, JUMP = 620;
  const KINDS = { // up: how far its bottom is above the wall
    bug: { w: 24, h: 20, up: 0 }, bugs: { w: 50, h: 20, up: 0 }, sign: { w: 24, h: 40, up: 0 },
    low: { w: 38, h: 24, up: 8 }, // a pop-up to jump
    high: { w: 38, h: 46, up: 23 }, // a pop-up to duck under
  };
  const start = () => ({ y: 0, vy: 0, duck: false, speed: 300, run: 0, next: 420, things: [], over: false });
  const score = (g) => Math.floor(g.run / 20);
  // Hit boxes are a little smaller than the drawings, so a near miss is a miss.
  const hits = (g, t) => X + 5 < t.x + t.w - 3 && X + 23 > t.x + 3 && g.y < t.up + t.h - 3 && g.y + (g.duck && !g.y ? 17 : 32) > t.up + 3;
  // keys: { jump, duck }, held down or not. Letting go of jump early makes a shorter jump; duck in the air drops faster.
  function step(g, dt, keys, random) {
    if (g.over) return;
    if (keys.jump && !g.y && !g.vy) g.vy = JUMP;
    if (g.y || g.vy) {
      g.vy -= GRAVITY * dt * (keys.duck ? 3 : g.vy > 0 && !keys.jump ? 2.2 : 1);
      g.y += g.vy * dt;
      if (g.y <= 0) g.y = g.vy = 0;
    }
    g.duck = keys.duck;
    const dx = g.speed * dt;
    g.speed = Math.min(660, g.speed + 6 * dt);
    g.run += dx;
    g.next -= dx;
    for (const t of g.things) t.x -= dx;
    g.things = g.things.filter((t) => t.x + t.w > -10);
    if (g.next <= 0) {
      const kinds = Object.keys(KINDS).slice(0, score(g) < 100 ? 1 : score(g) < 200 ? 3 : 5); // new kinds join as you go
      const kind = kinds[Math.floor(random() * kinds.length)];
      g.things.push({ kind, x: W + 10, ...KINDS[kind] });
      g.next = KINDS[kind].w + g.speed * (1 + random() * 0.9); // at least a whole jump, and time to see the next one
    }
    g.over = g.things.some((t) => hits(g, t));
  }
  return { W, GROUND, X, start, step, score };
}

// Draws and plays it on `canvas`. Resolves with each new best score: call canvas.nextBest() again for the one after.
function playOffline({ W, GROUND, X, start, step, score }, best) {
  const H = 200, canvas = document.querySelector('canvas'), c = canvas.getContext('2d');
  const light = matchMedia('(prefers-color-scheme: light)');
  const NIGHT = { sky: ['#0d121c', '#2b3646'], moon: '#dfe4ea', far: '#243041', near: '#19222f', wall: '#3a4656', brick: '#2c3645', edge: '#566579', lamp: '#ffb36b',
    shield: '#fb6a2c', mark: '#fff4ec', leg: '#f0c9b2', bug: '#a5d68a', sign: '#f2e3b8', post: '#9c8a66', popup: '#e6e9ee', bar: '#8f9bb0', ink: '#1a1f28', text: '#e8e8ec', dim: '#a9b2c0' };
  const DAY = { sky: ['#c3d0dc', '#f1f4f6'], moon: '#fffaf0', far: '#b9c4cf', near: '#a1aebb', wall: '#7c8a99', brick: '#6b7887', edge: '#98a5b3', lamp: '#4a5563',
    shield: '#d9531a', mark: '#fff4ec', leg: '#6b3a22', bug: '#3f7a2a', sign: '#fff3cd', post: '#6f6047', popup: '#ffffff', bar: '#5d6a80', ink: '#1c1d20', text: '#1c1d20', dim: '#4a4b52' };
  let p, g = start(), state = 'ready', keys = { jump: false, duck: false }, last = 0, spare = 0, ended = 0, tell = null, record = null;

  const box = (color, x, y, w, h, r = 0) => { c.fillStyle = color; c.beginPath(); c.roundRect(x, y, w, h, r); c.fill(); };
  const text = (s, x, y, size, color, align = 'center', weight = 500) => {
    c.font = `${weight} ${size}px -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
    c.fillStyle = color; c.textAlign = align; c.fillText(s, x, y);
  };
  function scenery() {
    const sky = c.createLinearGradient(0, 0, 0, GROUND);
    sky.addColorStop(0, p.sky[0]); sky.addColorStop(1, p.sky[1]);
    box(sky, 0, 0, W, H);
    if (p === NIGHT) for (let i = 0; i < 40; i++) box('rgba(255,255,255,.5)', (i * 197) % W, (i * 61) % 92, i % 5 ? 1 : 1.6, i % 5 ? 1 : 1.6);
    c.fillStyle = p.moon; c.beginPath(); c.arc(520, 46, 17, 0, 7); c.fill();
    for (const [color, base, amp, slow] of [[p.far, 112, 15, 0.06], [p.near, 134, 11, 0.16]]) {
      c.fillStyle = color; c.beginPath(); c.moveTo(0, GROUND);
      for (let x = 0; x <= W; x += 8) { const at = (x + g.run * slow) / 90; c.lineTo(x, base + Math.sin(at) * amp + Math.sin(at * 2.3 + 1) * amp * 0.5); }
      c.lineTo(W, GROUND); c.fill();
    }
    const keep = 760, at = W - ((g.run * 0.16 + 470) % keep); // a far tower with one lit window: Bastion's lantern
    box(p.near, at, 84, 26, 60); for (let i = 0; i < 3; i++) box(p.near, at - 2 + i * 11, 77, 8, 9);
    box(p.lamp, at + 10, 97, 6, 9, 3);
    box(p.wall, 0, GROUND, W, H - GROUND); // the wall, its bricks moving past
    box(p.edge, 0, GROUND, W, 3);
    for (let row = 0; row < 3; row++) {
      const y = GROUND + 3 + row * 13;
      box(p.brick, 0, y + 11, W, 2);
      for (let x = -((g.run + (row % 2) * 24) % 48); x < W; x += 48) box(p.brick, x, y, 2, 11);
    }
  }
  function runner() {
    const low = g.duck && !g.y, h = low ? 17 : 26, w = low ? 32 : 26, x = X + 14 - w / 2, y = GROUND - g.y - h - (low ? 2 : 6);
    const stride = state === 'run' && !g.y ? Math.sin(g.run / 9) * 5 : g.y ? 4 : 0;
    c.strokeStyle = p.leg; c.lineWidth = 3.5; c.lineCap = 'round';
    for (const s of [1, -1]) { c.beginPath(); c.moveTo(X + 14 + s * 4, y + h - 5); c.lineTo(X + 14 + s * 4 + stride * s, GROUND - g.y - 2 - Math.max(0, stride * s) * 0.5); c.stroke(); }
    c.fillStyle = p.shield; c.beginPath(); // the shield
    c.moveTo(x + w / 2, y); c.quadraticCurveTo(x + w * 0.75, y + h * 0.14, x + w, y + h * 0.14); c.lineTo(x + w, y + h * 0.5);
    c.quadraticCurveTo(x + w, y + h * 0.85, x + w / 2, y + h); c.quadraticCurveTo(x, y + h * 0.85, x, y + h * 0.5); c.lineTo(x, y + h * 0.14);
    c.quadraticCurveTo(x + w * 0.25, y + h * 0.14, x + w / 2, y); c.fill();
    c.strokeStyle = p.mark; c.lineWidth = 2.6; c.lineJoin = 'round'; c.beginPath();
    if (g.over) { for (const s of [-1, 1]) { c.moveTo(x + w / 2 - 4, y + h * 0.48 - 4 * s); c.lineTo(x + w / 2 + 4, y + h * 0.48 + 4 * s); } } // a cross
    else { c.moveTo(x + w * 0.3, y + h * 0.5); c.lineTo(x + w * 0.45, y + h * 0.66); c.lineTo(x + w * 0.72, y + h * 0.34); } // its tick
    c.stroke();
  }
  function thing(t) {
    const y = GROUND - t.up - t.h;
    if (t.kind === 'sign') {
      box(p.post, t.x + 10, y + 20, 4, 20);
      box(p.sign, t.x - 1, y, 26, 22, 3);
      text('AD', t.x + 12, y + 15.5, 12, p.ink, 'center', 700);
    } else if (t.up) { // a pop-up window
      box(p.popup, t.x, y, t.w, t.h, 4);
      box(p.bar, t.x, y, t.w, 9, [4, 4, 0, 0]);
      c.strokeStyle = p.popup; c.lineWidth = 1.5; c.beginPath(); c.moveTo(t.x + t.w - 8, y + 2.5); c.lineTo(t.x + t.w - 4, y + 6.5); c.moveTo(t.x + t.w - 4, y + 2.5); c.lineTo(t.x + t.w - 8, y + 6.5); c.stroke();
      for (let ly = y + 13; ly < y + t.h - 4; ly += 6) box(p.bar, t.x + 5, ly, ly % 12 < 6 ? 28 : 20, 2);
    } else for (let x = t.x; x < t.x + t.w - 10; x += 26) { // a tracker: a bug with one big eye
      const wiggle = Math.sin(g.run / 12 + x) * 1.5;
      c.strokeStyle = p.bug; c.lineWidth = 2; c.lineCap = 'round'; c.beginPath();
      for (const i of [0, 1, 2]) { c.moveTo(x + 6 + i * 6, y + 13); c.lineTo(x + 2 + i * 10 + (i - 1) * wiggle, GROUND - 1); }
      c.moveTo(x + 8, y + 5); c.lineTo(x + 4, y); c.moveTo(x + 16, y + 5); c.lineTo(x + 20, y); c.stroke();
      c.fillStyle = p.bug; c.beginPath(); c.ellipse(x + 12, y + 10, 10, 7.5, 0, 0, 7); c.fill();
      c.fillStyle = '#fff'; c.beginPath(); c.arc(x + 9, y + 9, 4, 0, 7); c.fill();
      c.fillStyle = '#1a1f28'; c.beginPath(); c.arc(x + 7.8, y + 9, 1.9, 0, 7); c.fill();
    }
  }
  function draw() {
    const scale = (canvas.clientWidth || W) / W * devicePixelRatio;
    const w = Math.round(W * scale), h = Math.round(H * scale);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    c.setTransform(scale, 0, 0, scale, 0, 0);
    p = light.matches ? DAY : NIGHT;
    scenery();
    for (const t of g.things) thing(t);
    runner();
    if (state !== 'ready') text(String(score(g)), W - 16, 26, 16, p.text, 'right', 600);
    if (best) text(`Best ${best}`, 16, 25, 13, p.dim, 'left');
    const [title, hint] = { ready: ['Rampart Run', 'Space or click to jump, ↓ to duck'], over: [record ? 'New best!' : 'Caught!', 'Space or click to run again'], paused: ['Paused', 'Space or click to go on'] }[state] || [];
    if (title) { text(title, W / 2, 52, 22, p.text, 'center', 600); text(hint, W / 2, 73, 13, p.dim); }
  }
  function frame(now) {
    if (state !== 'run') return;
    spare += Math.min(now - last, 100) / 1000; // a slow moment slows the game instead of skipping ahead
    last = now;
    for (; spare >= 1 / 120 && !g.over; spare -= 1 / 120) step(g, 1 / 120, keys, Math.random);
    if (g.over) {
      state = 'over'; ended = now;
      if (score(g) > best) { record = best = score(g); tell?.(record); tell = null; }
    }
    draw();
    requestAnimationFrame(frame);
  }
  function press() { // jump, or start
    if (state === 'over' && performance.now() - ended < 500) return; // the last jump, pressed too late
    if (state !== 'run') {
      if (state !== 'paused') { g = start(); record = null; }
      state = 'run'; last = performance.now(); spare = 0;
      requestAnimationFrame(frame);
    }
    keys.jump = true;
  }
  const key = (e) => (e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.('button') ? null : { Space: 'jump', ArrowUp: 'jump', ArrowDown: 'duck' }[e.code]);
  addEventListener('keydown', (e) => {
    const k = key(e);
    if (!k) return;
    e.preventDefault(); // no scrolling
    if (e.repeat) return;
    if (k === 'jump') press(); else keys.duck = true;
  });
  addEventListener('keyup', (e) => { const k = { Space: 'jump', ArrowUp: 'jump', ArrowDown: 'duck' }[e.code]; if (k) keys[k] = false; });
  canvas.addEventListener('pointerdown', (e) => { if (e.button === 0) press(); });
  addEventListener('pointerup', () => { keys.jump = false; });
  addEventListener('blur', () => { keys.jump = keys.duck = false; if (state === 'run') { state = 'paused'; draw(); } });
  addEventListener('resize', draw);
  light.addEventListener('change', draw);
  canvas.nextBest = () => new Promise((r) => { tell = r; });
  draw();
  canvas.focus();
  return canvas.nextBest();
}

module.exports = { rules, playOffline };
