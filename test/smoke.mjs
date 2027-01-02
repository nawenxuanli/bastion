// End-to-end check of the real app: node test/smoke.mjs (npm run smoke). Starts Bastion with a throwaway profile and
// download folder, drives it over the DevTools protocol, and checks a page loads, Guard blocks a tracker, a download
// arrives intact, a failed load shows an error page, and tabs come back after a crash. Needs no network.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bastion-smoke-'));
const dl = path.join(tmp, 'downloads');
fs.mkdirSync(dl);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const file = crypto.randomBytes(300_000);
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failed++; };

const server = http.createServer((req, res) => {
  if (req.url === '/file.bin') { res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="smoke.bin"' }); return res.end(file); }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(`<!doctype html><title>Smoke Page</title><p>needle</p><a id="dl" href="/file.bin">file</a>
    <script src="https://www.google-analytics.com/analytics.js"></script>`); // a known tracker: Guard blocks it before any network
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const site = `http://127.0.0.1:${server.address().port}`;
const port = 9400 + Math.floor(Math.random() * 400);
const closed = await new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); }); // free: nothing listens

// The Electron binary itself: node_modules/.bin/electron is a Node wrapper that starts it as a child, so killing the
// wrapper left the app running (and the crash check never crashed anything).
const electron = createRequire(import.meta.url)('electron');
const start = (...urls) => spawn(electron, ['.', `--user-data-dir=${path.join(tmp, 'profile')}`, `--remote-debugging-port=${port}`, ...urls],
  { cwd: root, env: { ...process.env, BASTION_DOWNLOAD_DIR: dl, BASTION_UPDATE_API: `${site}/no-release` }, stdio: 'ignore' });
async function targets() { try { return await (await fetch(`http://127.0.0.1:${port}/json`)).json(); } catch { return []; } }
async function waitFor(fn, ms = 30_000) { const end = Date.now() + ms; let v; while (Date.now() < end) { if ((v = await fn())) return v; await sleep(300); } return v; }
async function attach(match) {
  const t = await waitFor(async () => (await targets()).find((x) => x.type === 'page' && match(x.url)));
  if (!t) return null;
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const wait = {};
  ws.onmessage = (m) => { const d = JSON.parse(m.data); wait[d.id]?.(d.result); };
  const send = (method, params = {}) => new Promise((r) => { const n = ++id; wait[n] = r; ws.send(JSON.stringify({ id: n, method, params })); });
  const ev = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true }))?.result?.value;
  return { t, send, ev, close: () => ws.close() };
}

let app = start(`${site}/page`);
try {
  const page = await attach((u) => u.startsWith(site));
  check('page loads', (await waitFor(() => page?.ev('document.title'))) === 'Smoke Page');

  const ui = await attach((u) => u.includes('/ui/index.html'));
  const badge = await waitFor(async () => Number(await ui?.ev("document.getElementById('badge').textContent")) || 0, 10_000);
  check('Guard blocks the tracker', badge >= 1, `badge ${badge}`);

  // A plain canvas reads back as two values (0 and 255) unless Guard's fingerprinting protection changed some.
  await page?.send('Runtime.evaluate', { expression: `window.open('${site}/popup', 'p', 'width=400,height=300')`, userGesture: true });
  const popup = await attach((u) => u === `${site}/popup`);
  const values = await waitFor(() => popup?.ev("(() => { const c = document.createElement('canvas'); c.width = c.height = 20; const x = c.getContext('2d'); x.fillRect(0, 0, 20, 20); return new Set(x.getImageData(0, 0, 20, 20).data).size; })()"), 10_000);
  check('Guard protects sign-in popups', values > 2, `${values} values`);
  await popup?.ev('window.close()');
  popup?.close();

  await page.ev("document.getElementById('dl').click()");
  const got = await waitFor(() => fs.existsSync(path.join(dl, 'smoke.bin')) && fs.statSync(path.join(dl, 'smoke.bin')).size === file.length, 15_000);
  check('download arrives intact', got && fs.readFileSync(path.join(dl, 'smoke.bin')).equals(file));

  // A page keeps its link to a tab it opens, and a tab that closes itself leaves the strip.
  const tabs = () => ui.ev("document.querySelectorAll('.tab').length");
  const before = await tabs();
  await page.ev("window.child = window.open('/child'); !!window.child");
  const linked = await waitFor(() => page.ev("window.child?.location.pathname === '/child'"), 10_000);
  const opened = await waitFor(async () => (await tabs()) === before + 1, 5000);
  await page.ev('window.child?.close()');
  check('a tab the page opened stays linked and can close itself', linked && opened && await waitFor(async () => (await tabs()) === before, 5000));
  await page.ev("window.open('/child'); 1");
  const again = await waitFor(async () => (await tabs()) === before + 1, 5000);
  await ui.ev("[...document.querySelectorAll('.tab')].at(-1).querySelector('.close').click()");
  check('a tab closes from its button', again && await waitFor(async () => (await tabs()) === before, 5000));

  await page.send('Page.navigate', { url: `http://127.0.0.1:${closed}/` });
  const errText = await waitFor(async () => { const p = await attach((u) => u.startsWith(`http://127.0.0.1:${closed}`)); const t = await p?.ev('document.body.innerText'); p?.close(); return /isn't answering/.test(t || '') && t; });
  check('failed load shows an error page', !!errText);
  // Offline: the page has the game, Space starts it, and the best score is saved when the first tracker ends the run.
  const offline = (on) => page.send('Network.emulateNetworkConditions', { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await page.send('Network.enable');
  await offline(true);
  await page.send('Page.navigate', { url: `${site}/page` });
  const game = await waitFor(() => page.ev("/offline/.test(document.title) && document.activeElement.tagName === 'CANVAS'"), 10_000);
  for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, code: 'Space', key: ' ', windowsVirtualKeyCode: 32 });
  const best = await waitFor(() => { try { return JSON.parse(fs.readFileSync(path.join(tmp, 'profile', 'shields.json'), 'utf8')).gameBest; } catch { return 0; } }, 15_000);
  check('offline game plays and keeps its best score', game && best > 0, `best ${best}`);
  await offline(false);

  await page.send('Page.navigate', { url: `${site}/page` });
  await waitFor(async () => (await page.ev('document.title')) === 'Smoke Page');
  page.close(); ui?.close();

  // Opening a profile that's already open shows its window instead of adding one; a "come forward" for a closed one starts nothing.
  const windows = async () => (await targets()).filter((t) => t.url.includes('/ui/index.html')).length;
  const exited = (p) => new Promise((r) => { const t = setTimeout(() => { p.kill('SIGKILL'); r(false); }, 10_000); p.on('exit', () => { clearTimeout(t); r(true); }); });
  const had = await windows();
  const handed = await exited(start());
  const none = await exited(start('--profile=closed', '--bring=front'));
  await sleep(1000);
  check('opening an open profile adds no window', had === 1 && handed && none && (await windows()) === 1);

  await sleep(2500); // the session is saved about a second after a change
  app.kill('SIGKILL');
  const crashed = await waitFor(async () => !(await targets()).length, 10_000);
  app = start();
  const back = await attach((u) => u.startsWith(`${site}/page`));
  check('tabs come back after a crash', crashed && !!back, crashed ? '' : 'the app was still running');
  back?.close();
} catch (e) {
  check('no unexpected error', false, e.message);
} finally {
  app.kill('SIGKILL');
  server.close();
  await sleep(500);
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : 'smoke: all passed');
process.exit(failed ? 1 : 0);
