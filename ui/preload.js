const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bastion', {
  cmd: (name, arg) => ipcRenderer.send('cmd', name, arg),
  onState: (fn) => ipcRenderer.on('state', (_, s) => fn(s)),
  onLists: (fn) => ipcRenderer.on('lists', (_, l) => fn(l)),
  onSuggestions: (fn) => ipcRenderer.on('suggestions', (_, x) => fn(x)),
  onEdit: (fn) => ipcRenderer.on('edit', (_, x) => fn(x)),
  onToast: (fn) => ipcRenderer.on('toast', (_, x) => fn(x)),
  onDownloads: (fn) => ipcRenderer.on('downloads', (_, x) => fn(x)),
  onAfEdit: (fn) => ipcRenderer.on('af-edit', (_, x) => fn(x)),
  onAfResult: (fn) => ipcRenderer.on('af-result', (_, x) => fn(x)),
  onTabSearch: (fn) => ipcRenderer.on('tab-search', (_, x) => fn(x)),
  onFocusUrl: (fn) => ipcRenderer.on('focus-url', () => fn()),
});
