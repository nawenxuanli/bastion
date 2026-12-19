// Tab groups: naming, colouring, collapsing and closing groups of tabs.
const { Menu, nativeImage } = require('electron');
const Win = require('./windows');
const Tabs = require('./tabs');
const Commands = require('./commands');

// Tabs side by side under a named, coloured label; clicking the label collapses or expands the group.
// tab.group = the group's id; w.groups: id -> { name, color, collapsed }. Saved with the window's session.
// Colours must match the [data-color] rules in ui/style.css.
const GROUP_COLORS = { grey: '#9a9ba2', blue: '#5b8def', red: '#e5534b', yellow: '#d4a72c', green: '#4fbf8a', pink: '#e06ca5', purple: '#a371f7', cyan: '#39c5cf', orange: '#fb6a2c' };
let groupSeq = 0;
const groupTabIds = (w, g) => [...w.tabs].filter(([, t]) => t.group === g).map(([id]) => id);
const groupLabel = (w, g) => w.groups.get(g)?.name || `Unnamed group (${groupTabIds(w, g).length} tab${groupTabIds(w, g).length === 1 ? '' : 's'})`;
// Put tab `id` back in the strip at `pos`.
function placeTab(w, id, t, pos) {
  const all = [...w.tabs].filter(([k]) => k !== id);
  all.splice(Math.max(0, Math.min(pos, all.length)), 0, [id, t]);
  w.tabs.clear();
  for (const [k, v] of all) w.tabs.set(k, v);
}
// Into group g (as its last tab), or out of any group (null: just after the one it was in).
function setTabGroup(id, g) {
  const t = Win.tabOf(id);
  if (!t || t.pinned || (g && !t.w.groups.has(g))) return;
  const { w } = t, from = t.group;
  const anchor = groupTabIds(w, g || from).filter((x) => x !== id).at(-1);
  t.group = g || undefined;
  if (anchor !== undefined) placeTab(w, id, t, [...w.tabs.keys()].filter((k) => k !== id).indexOf(anchor) + 1);
  Tabs.sortPinned(w);
  Commands.sendState(w);
}
function newGroup(id) {
  const t = Win.tabOf(id);
  if (!t || t.pinned) return;
  const used = new Set([...t.w.groups.values()].map((x) => x.color));
  const g = `g${Date.now().toString(36)}${(groupSeq++).toString(36)}`;
  t.w.groups.set(g, { name: '', color: Object.keys(GROUP_COLORS).find((c) => !used.has(c)) || 'grey', collapsed: false });
  setTabGroup(id, g);
  renameGroupInline(t.w, g);
}
// The group label turns into a text field in the tab strip (ui/app.js).
const renameGroupInline = (w, g) => { if (Win.live(w)) w.win.webContents.executeJavaScript(`editGroupName(${JSON.stringify(g)})`).catch(() => {}); };
// Collapsing the group the active tab is in moves to the nearest tab outside it (a new one if there's none).
function toggleGroup(w, g) {
  const x = w.groups.get(g);
  if (!x) return;
  x.collapsed = !x.collapsed;
  if (x.collapsed && w.tabs.get(w.activeId)?.group === g) {
    const ids = [...w.tabs.keys()], inside = groupTabIds(w, g);
    const next = ids.slice(ids.indexOf(inside.at(-1)) + 1).find((k) => !w.tabs.get(k).group || !w.groups.get(w.tabs.get(k).group).collapsed)
      ?? ids.slice(0, ids.indexOf(inside[0])).reverse().find((k) => !w.tabs.get(k).group || !w.groups.get(w.tabs.get(k).group).collapsed);
    if (next !== undefined) Tabs.activate(next); else Tabs.createTab(w);
  }
  Commands.sendState(w);
}
function newTabInGroup(w, g) {
  if (!w.groups.has(g)) return;
  w.groups.get(g).collapsed = false;
  const id = Tabs.createTab(w);
  w.tabs.get(id).group = g;
  placeTab(w, id, w.tabs.get(id), [...w.tabs.keys()].filter((k) => k !== id).indexOf(groupTabIds(w, g).filter((k) => k !== id).at(-1)) + 1);
  Tabs.sortPinned(w);
  Commands.sendState(w);
}
function ungroup(w, g) {
  for (const id of groupTabIds(w, g)) w.tabs.get(id).group = undefined;
  w.groups.delete(g);
  Commands.sendState(w);
}
function closeGroup(w, g) {
  const ids = groupTabIds(w, g);
  let keep = [...w.tabs.keys()].find((k) => !ids.includes(k));
  if (keep === undefined) { keep = Tabs.createTab(w); }
  Tabs.closeTabs(keep, ids);
}
// Small coloured dots for the group menus (12pt, drawn at 2x).
const swatches = new Map();
function swatch(color) {
  if (!swatches.has(color)) {
    const hex = GROUP_COLORS[color] || GROUP_COLORS.grey, n = 24, buf = Buffer.alloc(n * n * 4);
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      if (Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) > n / 2 - 1) continue;
      buf.set([b, g, r, 255], (y * n + x) * 4); // BGRA
    }
    swatches.set(color, nativeImage.createFromBitmap(buf, { width: n, height: n, scaleFactor: 2 }));
  }
  return swatches.get(color);
}
// Right-click a group's label.
function groupMenu(w, g, at) {
  const x = w.groups.get(g);
  if (!x || !Win.live(w)) return;
  Menu.buildFromTemplate([
    { label: 'Rename Group…', click: () => renameGroupInline(w, g) },
    { label: 'Color', submenu: Object.keys(GROUP_COLORS).map((c) => ({ label: c[0].toUpperCase() + c.slice(1), icon: swatch(c), type: 'checkbox', checked: x.color === c, click: () => { x.color = c; Commands.sendState(w); } })) },
    { label: 'New Tab in Group', click: () => newTabInGroup(w, g) },
    { label: x.collapsed ? 'Expand Group' : 'Collapse Group', click: () => toggleGroup(w, g) },
    { type: 'separator' },
    { label: 'Ungroup', click: () => ungroup(w, g) },
    { label: 'Close Group', click: () => closeGroup(w, g) },
  ]).popup({ window: w.win, ...at });
}
// The tab menu's group items.
function tabGroupItems(t, id) {
  if (t.pinned) return [];
  const others = [...t.w.groups].filter(([g]) => g !== t.group);
  return [
    { label: 'Add Tab to New Group', click: () => newGroup(id) },
    ...(others.length ? [{ label: 'Add Tab to Group', submenu: others.map(([g, x]) => ({ label: groupLabel(t.w, g), icon: swatch(x.color), click: () => setTabGroup(id, g) })) }] : []),
    ...(t.group ? [{ label: 'Remove from Group', click: () => setTabGroup(id, null) }] : []),
  ];
}

Object.assign(module.exports, { GROUP_COLORS, placeTab, toggleGroup, groupMenu, tabGroupItems });
