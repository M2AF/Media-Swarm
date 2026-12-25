const {contextBridge, ipcRenderer} = require('electron');

const listen = channel => handler => { ipcRenderer.on(channel, (_event, value) => handler(value)); };
contextBridge.exposeInMainWorld('mediaSwarm', {
  request: (method, ...args) => ipcRenderer.invoke('media-swarm:request', method, args),
  onUpdate: listen('media-swarm:update'),
  onLibrary: listen('media-swarm:library'),
  onTv: listen('media-swarm:tv'),
  onStopped: listen('media-swarm:stopped'),
  onOpen: listen('media-swarm:open'),
  onAppUpdate: listen('media-swarm:app-update'),
  ready: () => ipcRenderer.send('media-swarm:ready')
});
