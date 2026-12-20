// The only bridge between the page and the rest of the app.
const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = new Set([
  'library:changed',
  'library:progress',
  'theme:changed',
  'room:ui',
  'room:clock',
  'room:nearby',
  'room:invite',
]);

contextBridge.exposeInMainWorld('api', {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  on: (channel, fn) => {
    if (!EVENTS.has(channel)) return () => {};
    const h = (_e, payload) => fn(payload);
    ipcRenderer.on(channel, h);
    return () => ipcRenderer.removeListener(channel, h);
  },
});
