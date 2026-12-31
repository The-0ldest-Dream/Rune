const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('widget', {
  send: (cmd, value) => ipcRenderer.send('widget-cmd', String(cmd), Number(value)),
  onState: (cb) => ipcRenderer.on('widget-state', (_e, s) => cb(s)),
});
