/**
 * preload: единственный мост между окном и main-процессом.
 * Окно не получает ни fs, ни net, ни ключи — только invoke/on по белому списку каналов.
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const ipc = process.argv.includes('--faircraft-ipc');

const api = {
  /** method: GET|POST, path: '/state', body: {...} */
  async invoke(method, path, body) {
    if (!ipc) return null;                      // в веб-режиме renderer сам делает fetch
    try {
      return await ipcRenderer.invoke('faircraft:invoke', String(method).toUpperCase(), path, body ?? {});
    } catch (err) {
      return { ok: false, error: String(err.message ?? err) };
    }
  },
  on(channel, handler) {
    if (!ipc) return () => {};
    const map = { event: 'faircraft:event', quick: 'faircraft:quick', help: 'faircraft:goto-help' };
    const ch = map[channel] ?? channel;
    const fn = (_e, data) => handler(data);
    ipcRenderer.on(ch, fn);
    return () => ipcRenderer.removeListener(ch, fn);
  },
  transport: ipc ? 'ipc' : 'http',
};

contextBridge.exposeInMainWorld('faircraft', api);
