// Desktop extras: tray icon, desktop widget, start with Windows. The app keeps playing in the background.
const { app, BrowserWindow, Menu, Tray, ipcMain, nativeImage, screen } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const SIZES = { card: [280, 380], bar: [350, 96] };

module.exports = function setupExtras({ getWindow, showMain, trusted }) {
  const file = path.join(app.getPath('userData'), 'desktop-settings.json');
  const settings = { widget: 'off', onTop: false, autoStart: false, x: null, y: null };
  try { Object.assign(settings, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* first run */ }
  const save = () => { try { fs.writeFileSync(file, JSON.stringify(settings)); } catch { /* read-only disk */ } };

  let widget = null, tray = null, quitting = false;
  let state = { playing: false, hasTrack: false, title: '', artist: '', art: '' };
  app.on('before-quit', () => { quitting = true; });

  const transport = (cmd) => { const w = getWindow(); if (w && !w.isDestroyed()) w.webContents.send('transport', cmd); };
  const push = () => { if (widget && !widget.isDestroyed()) widget.webContents.send('widget-state', { ...state, size: settings.widget }); };

  function syncWidget() {
    if (widget && !widget.isDestroyed()) widget.destroy();
    widget = null;
    if (!SIZES[settings.widget]) return;
    const [width, height] = SIZES[settings.widget];
    const area = screen.getPrimaryDisplay().workArea;
    const visible = screen.getAllDisplays().some(({ workArea: a }) => settings.x >= a.x && settings.y >= a.y && settings.x < a.x + a.width - 40 && settings.y < a.y + a.height - 40);
    widget = new BrowserWindow({
      width, height, useContentSize: true, x: visible ? settings.x : area.x + area.width - width - 24, y: visible ? settings.y : area.y + area.height - height - 24,
      frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: settings.onTop,
      webPreferences: { preload: path.join(__dirname, 'widget-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
    });
    widget.loadFile(path.join(__dirname, 'widget.html'));
    widget.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    widget.webContents.on('will-navigate', (e) => e.preventDefault());
    widget.webContents.on('did-finish-load', push);
    widget.on('moved', () => { [settings.x, settings.y] = widget.getPosition(); save(); });
  }

  // Portable builds run from a temporary folder, so register the original .exe.
  const login = () => ({ path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath, args: app.isPackaged ? ['--hidden'] : [`"${app.getAppPath()}"`, '--hidden'] });
  function set(patch = {}) {
    if (['off', 'card', 'bar'].includes(patch.widget)) settings.widget = patch.widget;
    if (typeof patch.onTop === 'boolean') settings.onTop = patch.onTop;
    if (typeof patch.autoStart === 'boolean') { settings.autoStart = patch.autoStart; app.setLoginItemSettings({ openAtLogin: patch.autoStart, ...login() }); }
    save();
    if ('widget' in patch) syncWidget(); else if (widget) widget.setAlwaysOnTop(settings.onTop);
    buildMenu();
    return get();
  }
  const get = () => ({ widget: settings.widget, onTop: settings.onTop, autoStart: settings.autoStart });
  const quit = () => { quitting = true; app.quit(); };

  function buildMenu() {
    if (!tray) return;
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Open Rune', click: showMain },
      { type: 'separator' },
      { label: 'Previous', enabled: state.hasTrack, click: () => transport('prev') },
      { label: state.playing ? 'Pause' : 'Play', enabled: state.hasTrack, click: () => transport('toggle') },
      { label: 'Next', enabled: state.hasTrack, click: () => transport('next') },
      { type: 'separator' },
      { label: 'Widget', submenu: [['off', 'Off'], ['card', 'Card'], ['bar', 'Bar']].map(([v, label]) => ({ label, type: 'radio', checked: settings.widget === v, click: () => set({ widget: v }) })) },
      { label: 'Keep widget on top', type: 'checkbox', checked: settings.onTop, click: (i) => set({ onTop: i.checked }) },
      { label: 'Start with Windows', type: 'checkbox', checked: settings.autoStart, click: (i) => set({ autoStart: i.checked }) },
      { type: 'separator' },
      { label: 'Quit Rune', click: quit },
    ]));
  }

  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'build', 'icon.png')).resize({ width: 16, height: 16 }));
  tray.setToolTip('Rune');
  tray.on('click', showMain);
  buildMenu();
  syncWidget();

  ipcMain.handle('desktop:get', (e) => (trusted(e) ? get() : null));
  ipcMain.handle('desktop:set', (e, patch) => (trusted(e) ? set(patch || {}) : null));
  ipcMain.on('widget-cmd', (e, cmd, value) => {
    if (!widget || e.sender !== widget.webContents) return;
    if (['prev', 'toggle', 'next'].includes(cmd)) transport(cmd);
    else if (cmd === 'seek' && Number.isFinite(value) && value >= 0) transport(`seek:${value}`);
    else if (cmd === 'size') set({ widget: settings.widget === 'card' ? 'bar' : 'card' });
    else if (cmd === 'open') showMain();
    else if (cmd === 'close') set({ widget: 'off' });
  });

  return {
    update(next) { state = { ...state, ...next }; buildMenu(); push(); },
    progress(time, duration) { state = { ...state, time, duration }; push(); },
    // With a widget on screen, closing the window keeps the music going in the background.
    keepRunning: () => !quitting && !!widget,
  };
};
