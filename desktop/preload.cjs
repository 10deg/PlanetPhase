'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('planetsDesktop', {
  changeSource: (operation, planet) => ipcRenderer.invoke('planets:source', operation, planet),
});
