// node offline-game.test.js
const assert = require('assert');
const { start, step, score, X } = require('./offline-game').rules();
const DT = 1 / 120;
function seeded(seed) { let s = seed; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }

// Standing still loses at the first tracker.
let g = start();
for (let i = 0; i < 120 * 10 && !g.over; i++) step(g, DT, { jump: false, duck: false }, seeded(1));
assert(g.over && score(g) > 0, 'the first tracker stops a runner that stands still');
const at = score(g); step(g, DT, { jump: true, duck: false }, Math.random);
assert.equal(score(g), at, 'nothing moves after the end');

// Every run can go on: a simple player (jump just before a thing, duck under a high pop-up) lasts five minutes, to top speed.
const seen = new Set();
for (let seed = 1; seed <= 40; seed++) {
  const random = seeded(seed);
  g = start();
  for (let i = 0; i < 120 * 300 && !g.over; i++) {
    const t = g.things.find((x) => x.x + x.w > X);
    const near = t && t.x - X - 28 < g.speed * (t.kind === 'high' ? 0.15 : 0.09);
    if (t) seen.add(t.kind);
    step(g, DT, { jump: !!g.y || !!(near && t.kind !== 'high'), duck: !!(near && t.kind === 'high') }, random);
  }
  assert(!g.over, `run ${seed} ended at ${score(g)} by ${JSON.stringify(g.things[0])} at speed ${g.speed}`);
}
assert.equal(seen.size, 5, 'every kind of thing appeared');
assert.equal(g.speed, 660, 'top speed');

// A short press jumps lower than a long one.
const height = (held) => { const h = start(); let top = 0; for (let i = 0; i < 120; i++) { step(h, DT, { jump: i < held, duck: false }, Math.random); top = Math.max(top, h.y); } return top; };
assert(height(4) < height(60) * 0.7, 'a tap is a short hop');
console.log('offline-game.test.js: all passed');
