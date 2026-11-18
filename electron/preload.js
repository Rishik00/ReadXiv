const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electron', {
  apiUrl: `http://127.0.0.1:${process.env.READXIV_SERVER_PORT || '7474'}`,
  isElectron: true,
  openExternal: (url) => ipcRenderer.send('open-external-browser', url),
  showNotification: (title, body, data = {}) => ipcRenderer.send('notification-show', { title, body, data }),
  windowControls: {
    minimize: () => ipcRenderer.send('window-minimize'),
    toggleMaximize: () => ipcRenderer.send('window-toggle-maximize'),
    close: () => ipcRenderer.send('window-close'),
    setFullScreen: (on) => ipcRenderer.send('window-set-fullscreen', Boolean(on)),
    toggleFullScreen: () => ipcRenderer.send('window-toggle-fullscreen'),
  },
  // F11 is caught in main (so the hidden default menu can't also act on it) and passed here.
  onF11: (callback) => {
    const handler = () => callback();
    ipcRenderer.on('shortcut-f11', handler);
    return () => ipcRenderer.removeListener('shortcut-f11', handler);
  },
  onNotificationActivated: (callback) => {
    const handler = (_, data) => callback(data);
    ipcRenderer.on('notification-activated', handler);
    return () => ipcRenderer.removeListener('notification-activated', handler);
  },
  // Before the window closes, main asks the page to send unsaved notes; we answer when that's done.
  onFlushBeforeClose: (callback) => {
    const handler = async () => {
      try {
        await callback();
      } finally {
        ipcRenderer.send('flush-done');
      }
    };
    ipcRenderer.on('flush-before-close', handler);
    return () => ipcRenderer.removeListener('flush-before-close', handler);
  },
  onOpenExternalTab: (callback) => {
    const handler = (_, url) => callback(url);
    ipcRenderer.on('open-external-tab', handler);
    return () => ipcRenderer.removeListener('open-external-tab', handler);
  },
});
