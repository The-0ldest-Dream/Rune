// Bridge between the web app and the Windows shell: taskbar buttons and the audio downloader. Only these named functions are exposed —
// no generic channel, no paths, no flags. The main process re-validates everything it receives.
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel, ...args) => ipcRenderer.invoke(channel, ...args);

contextBridge.exposeInMainWorld('runeDesktop', {
  downloader: {
    forgetAccount: (id) => call('dl:forget', String(id ?? '')),
    setAccount: (id) => call('dl:account', String(id ?? '')),
    status: () => call('dl:status'),
    setKey: (key) => call('dl:setKey', String(key ?? '')),
    clearKey: () => call('dl:clearKey'),
    search: (query) => call('dl:search', String(query ?? '')),
    prepareTool: () => call('dl:prepareTool'),
    start: (videoId) => call('dl:start', String(videoId ?? '')),
    cover: (videoId) => call('dl:cover', String(videoId ?? '')),
    cancel: (jobId) => call('dl:cancel', String(jobId ?? '')),
    take: (jobId) => call('dl:take', String(jobId ?? '')),
    history: () => call('dl:history'),
    onEvent(cb) {
      const handler = (_event, payload) => cb(payload);
      ipcRenderer.on('dl:event', handler);
      return () => ipcRenderer.removeListener('dl:event', handler);
    },
  },
  desktop: {
    get: () => call('desktop:get'),
    set: (patch) => call('desktop:set', patch),
  },
  miniLayout: (compact) => ipcRenderer.send('mini-layout', !!compact),
  /** Calls cb('prev' | 'toggle' | 'next') when a taskbar button is pressed. Returns an unsubscribe function. */
  onTransport(cb) {
    const handler = (_event, cmd) => cb(cmd);
    ipcRenderer.on('transport', handler);
    return () => ipcRenderer.removeListener('transport', handler);
  },
  sendProgress: (time, duration) => ipcRenderer.send('player-progress', Number(time), Number(duration)),
  /** Tells the shell whether music is playing so it can show Play or Pause. */
  sendState(state) {
    ipcRenderer.send('player-state', {
      playing: !!state?.playing, hasTrack: !!state?.hasTrack,
      title: String(state?.title || ''), artist: String(state?.artist || ''), art: String(state?.art || ''), tone: String(state?.tone || ''),
    });
  },
});
