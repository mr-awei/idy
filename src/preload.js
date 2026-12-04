'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('idy', {
  state: () => ipcRenderer.invoke('app:state'),
  works: (opt) => ipcRenderer.invoke('works:list', opt),
  featured: (limit, offset) => ipcRenderer.invoke('works:featured', limit, offset),
  authors: (opt) => ipcRenderer.invoke('authors:list', opt),
  author: (id) => ipcRenderer.invoke('authors:get', id),
  work: (id) => ipcRenderer.invoke('works:get', id),
  search: (text, opt) => ipcRenderer.invoke('works:search', text, opt),
  addComment: (id, text) => ipcRenderer.invoke('comment:add', id, text),
  comments: (id) => ipcRenderer.invoke('comment:list', id),
  toggleFav: (id) => ipcRenderer.invoke('fav:toggle', id),
  favs: () => ipcRenderer.invoke('fav:list'),
  isFav: (id) => ipcRenderer.invoke('fav:is', id),
  toggleLike: (id) => ipcRenderer.invoke('like:toggle', id),
  isLiked: (id) => ipcRenderer.invoke('like:is', id),
  saveWatch: (id, pos, dur, done) => ipcRenderer.invoke('watch:save', id, pos, dur, done),
  watch: (id) => ipcRenderer.invoke('watch:get', id),
  history: () => ipcRenderer.invoke('history:list'),
  scan: () => ipcRenderer.invoke('scan:start'),
  scanStatus: () => ipcRenderer.invoke('scan:status'),
  dyStatus: () => ipcRenderer.invoke('dy:status'),
  dySync: () => ipcRenderer.invoke('dy:sync'),
  dySyncAuthor: (id) => ipcRenderer.invoke('dy:syncAuthor', id),
  onDyProgress: (cb) => ipcRenderer.on('dy:progress', (_e, p) => cb(p)),
  onWorkDy: (cb) => ipcRenderer.on('work:dy', (_e, p) => cb(p)),
  reveal: (p) => ipcRenderer.invoke('shell:reveal', p),
  miniOpen: (id) => ipcRenderer.invoke('mini:open', id),
  onMiniExpand: (cb) => ipcRenderer.on('mini:expand', (_e, id) => cb(id)),
  onScan: (cb) => ipcRenderer.on('scan:progress', (_e, p) => cb(p)),
  onWinState: (cb) => ipcRenderer.on('win:state', (_e, s) => cb(s)),
  winMin: () => ipcRenderer.send('win:min'),
  winMax: () => ipcRenderer.send('win:max'),
  winClose: () => ipcRenderer.send('win:close')
});
