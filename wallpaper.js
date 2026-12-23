// New tab wallpaper: the built-in scenes and your own image (drawn by ui/wallpapers.js; the ids must match it).
const { app, Menu, dialog } = require('electron');
const { pathToFileURL } = require('url');
const path = require('path');
const fs = require('fs');
const S = require('./state');
const Files = require('./files');
const Win = require('./windows');
const Menus = require('./menus');

const WALLPAPERS = {
  scene: { rampart: 'Rampart', moonrise: 'Moonrise', dusk: 'Dusk', fog: 'Fog' },
  gradient: { slate: 'Slate', ember: 'Ember', harbor: 'Harbor', moss: 'Moss' },
};
const WALLPAPER_DIR = () => path.join(app.getPath('userData'), 'wallpaper');
const IMAGE_TYPES = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'];
// What the new tab page draws: the saved choice, with the user's image as a file URL (changed when the file does).
function wallpaperParam() {
  const wp = S.store.wallpaper || 'scene:rampart';
  if (!wp.startsWith('image:')) return wp;
  try {
    const file = path.join(WALLPAPER_DIR(), path.basename(wp.slice(6)));
    return `image:${pathToFileURL(file).href}?v=${Math.round(fs.statSync(file).mtimeMs)}`;
  } catch { return 'scene:rampart'; } // the image is gone
}
function setWallpaper(wp) {
  S.store.wallpaper = wp;
  Files.saveStore();
  Menus.buildMenu(); // the View menu's radio items
  const param = JSON.stringify(wallpaperParam());
  for (const w of Win.windows) if (w.kind === 'normal') for (const t of w.tabs.values()) {
    if (Win.isNewTab(t.view.webContents.getURL())) t.view.webContents.executeJavaScript(`setWallpaper(${param})`).catch(() => {});
  }
}
// Copy a picked image into the profile (so it survives the original moving), replacing the previous one.
async function chooseWallpaperImage(w) {
  const r = await dialog.showOpenDialog(Win.live(w) ? w.win : undefined, { title: 'Choose a New Tab Wallpaper', properties: ['openFile'], filters: [{ name: 'Images', extensions: IMAGE_TYPES }] });
  const src = r.filePaths?.[0];
  if (r.canceled || !src) return;
  const ext = path.extname(src).slice(1).toLowerCase();
  if (!IMAGE_TYPES.includes(ext)) return;
  const warn = (message, detail) => { if (Win.live(w)) dialog.showMessageBox(w.win, { message, detail, buttons: ['OK'] }); };
  try {
    if (fs.statSync(src).size > 40 * 1024 * 1024) return warn('That image is too large', 'Choose an image under 40 MB.');
    const dir = WALLPAPER_DIR();
    fs.mkdirSync(dir, { recursive: true });
    const name = `custom-${Date.now()}.${ext}`;
    fs.copyFileSync(src, path.join(dir, name));
    for (const f of fs.readdirSync(dir)) if (f !== name) fs.rmSync(path.join(dir, f), { force: true });
    setWallpaper(`image:${name}`);
  } catch (e) { warn('Bastion can’t use that image', e.message); }
}
function wallpaperItems(getW) {
  const cur = S.store.wallpaper || 'scene:rampart';
  const pick = (kind) => Object.entries(WALLPAPERS[kind]).map(([id, label]) => ({ label, type: 'radio', checked: cur === `${kind}:${id}`, click: () => setWallpaper(`${kind}:${id}`) }));
  return [
    { label: 'Scenes', enabled: false }, ...pick('scene'),
    { type: 'separator' },
    { label: 'Gradients', enabled: false }, ...pick('gradient'),
    { type: 'separator' },
    ...(cur.startsWith('image:') ? [{ label: 'Your Image', type: 'radio', checked: true }] : []),
    { label: 'Choose Image…', click: () => chooseWallpaperImage(getW()) },
  ];
}
const showWallpaperMenu = (w) => { if (Win.live(w)) Menu.buildFromTemplate(wallpaperItems(() => w)).popup({ window: w.win }); };

Object.assign(module.exports, { wallpaperParam, wallpaperItems, showWallpaperMenu });
