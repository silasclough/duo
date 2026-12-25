'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
contextBridge.exposeInMainWorld('duo', {
  call: (name, ...args) => ipcRenderer.invoke('duo', name, args),
  on: (fn) => ipcRenderer.on('push', (_e, m) => fn(m)),
  pathOf: (file) => webUtils.getPathForFile(file),
});
