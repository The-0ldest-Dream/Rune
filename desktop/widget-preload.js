const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('widget', {
  send: (cmd) => ipcRenderer.send('widget-cmd', String(cmd)),
  onState: (cb) => ipcRenderer.on('widget-state', (_e, s) => cb(s)),
});
