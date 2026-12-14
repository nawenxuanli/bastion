// Pure bookmark/folder operations. State: { bookmarks: [{ url, title, added, folder }], folders: [{ id, name, parent }] }.
// folder / parent '' means top level. Bookmark array order is display order. Every op returns new state (or the same on bad input).

const newId = () => 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const cleanName = (name) => String(name || '').trim().slice(0, 60);
const exists = (folders, id) => !id || folders.some((f) => f.id === id);

// Older versions stored folders as plain names, with bookmark.folder = that name.
const migrateFolders = (folders) => folders.map((f) => (typeof f === 'string' ? { id: f, name: f, parent: '' } : f));

// True if `id` is `ancestor` or nested anywhere below it.
function isInside(folders, id, ancestor) {
  const seen = new Set();
  for (let cur = id; cur && !seen.has(cur); cur = folders.find((f) => f.id === cur)?.parent) {
    if (cur === ancestor) return true;
    seen.add(cur);
  }
  return false;
}

// Depth-first list for pickers and the panel: [{ id, name, depth }].
function folderTree(folders, parent = '', depth = 0) {
  return folders.filter((f) => f.parent === parent)
    .flatMap((f) => [{ id: f.id, name: f.name, depth }, ...folderTree(folders, f.id, depth + 1)]);
}

function addBookmark(s, url, title) {
  if (s.bookmarks.some((b) => b.url === url)) return s;
  return { ...s, bookmarks: [...s.bookmarks, { url, title: title || url, added: Date.now(), folder: '' }] };
}

function editBookmark(s, url, title, folder) {
  if (!exists(s.folders, folder)) return s;
  const t = String(title || '').trim();
  return { ...s, bookmarks: s.bookmarks.map((b) => (b.url === url ? { ...b, title: t || b.title, folder } : b)) };
}

// Move into `folder`, placed before bookmark `before` (or at the end).
function moveBookmark(s, url, folder, before) {
  const bm = s.bookmarks.find((b) => b.url === url);
  if (!bm || before === url || !exists(s.folders, folder)) return s;
  const rest = s.bookmarks.filter((b) => b.url !== url);
  const i = before ? rest.findIndex((b) => b.url === before) : -1;
  rest.splice(i < 0 ? rest.length : i, 0, { ...bm, folder });
  return { ...s, bookmarks: rest };
}

function addFolder(s, name, parent = '') {
  name = cleanName(name);
  if (!name || !exists(s.folders, parent)) return s;
  return { ...s, folders: [...s.folders, { id: newId(), name, parent }] };
}

function renameFolder(s, id, name) {
  name = cleanName(name);
  if (!name) return s;
  return { ...s, folders: s.folders.map((f) => (f.id === id ? { ...f, name } : f)) };
}

// Refuses to move a folder into itself or one of its own subfolders.
function moveFolder(s, id, parent) {
  if (id === parent || !exists(s.folders, parent) || (parent && isInside(s.folders, parent, id))) return s;
  return { ...s, folders: s.folders.map((f) => (f.id === id ? { ...f, parent } : f)) };
}

// Deleting a folder keeps its contents: subfolders and bookmarks move up to its parent.
function removeFolder(s, id) {
  const f = s.folders.find((x) => x.id === id);
  if (!f) return s;
  return {
    folders: s.folders.filter((x) => x.id !== id).map((x) => (x.parent === id ? { ...x, parent: f.parent } : x)),
    bookmarks: s.bookmarks.map((b) => (b.folder === id ? { ...b, folder: f.parent } : b)),
  };
}

module.exports = { migrateFolders, isInside, folderTree, addBookmark, editBookmark, moveBookmark, addFolder, renameFolder, moveFolder, removeFolder };
