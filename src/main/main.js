'use strict';

const { app, BrowserWindow, ipcMain, protocol, shell, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { Library, SOURCE_ROOT } = require('./library');
const dy = require('./douyin').default;

const isDev = !app.isPackaged;
const DATA_DIR = process.env.IDY_DATA_DIR || (isDev ? path.join(__dirname, '..', '..', 'data') : path.join(app.getPath('userData'), 'data'));

let win = null;
let miniWin = null;
let lib = null;
let scanning = false;
let musicCollecting = false;
let syncing = false;

protocol.registerSchemesAsPrivileged([
  { scheme: 'idy', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, bypassCSP: true } }
]);

// 主进程异常只写日志，不弹 Electron 默认的「A JavaScript error occurred」窗口
process.on('uncaughtException', (e) => {
  try { fs.appendFileSync(path.join(DATA_DIR, 'error.log'), `${new Date().toISOString()} ${e && e.stack || e}\n`); } catch (_) { }
});
process.on('unhandledRejection', () => { });

function createMini(workId) {
  if (miniWin) { miniWin.focus(); return; }
  miniWin = new BrowserWindow({
    width: 360, height: 640, minWidth: 240, minHeight: 420,
    frame: false, alwaysOnTop: true, resizable: true, backgroundColor: '#000',
    webPreferences: { preload: path.join(__dirname, '..', 'mini-preload.js'), contextIsolation: true, nodeIntegration: false }
  });
  miniWin.loadFile(path.join(__dirname, '..', 'renderer', 'mini.html'), { query: { id: workId } });
  miniWin.on('closed', () => { miniWin = null; });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1080, minHeight: 680,
    show: false, frame: false, backgroundColor: '#161823',
    icon: path.join(__dirname, '..', '..', 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false
    }
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.on('maximize', () => win.webContents.send('win:state', { maximized: true }));
  win.on('unmaximize', () => win.webContents.send('win:state', { maximized: false }));
  win.on('closed', () => {
    win = null;
    dy.destroy();
    if (process.platform !== 'darwin') app.quit();
  });
}

function mimeOf(file) {
  const ext = path.extname(file).toLowerCase();
  return ({ '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.mov': 'video/quicktime',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.avif': 'image/avif' })[ext] || 'application/octet-stream';
}

function serveFile(file, rangeHeader) {
  const stat = fs.statSync(file);
  const size = stat.size;
  let start = 0, end = size - 1, status = 200;
  if (rangeHeader) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
    if (m) {
      if (m[1]) start = parseInt(m[1], 10);
      if (m[2]) end = parseInt(m[2], 10);
      if (Number.isNaN(start)) start = 0;
      if (Number.isNaN(end) || end >= size) end = size - 1;
      if (start >= size) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      }
      status = 206;
    }
  }
  const stream = fs.createReadStream(file, { start, end });
  return new Response(Readable.toWeb(stream), {
    status,
    headers: {
      'Content-Type': mimeOf(file),
      'Accept-Ranges': 'bytes',
      'Content-Length': String(end - start + 1),
      ...(status === 206 ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {})
    }
  });
}

function isInside(root, file) {
  const r = path.resolve(root).toLowerCase();
  const f = path.resolve(file).toLowerCase();
  return f.startsWith(r + path.sep) || f === r;
}

async function startScan(sender) {
  if (scanning) return;
  scanning = true;
  try {
    await lib.scan((p) => { if (sender && !sender.isDestroyed()) sender.send('scan:progress', p); });
    const n = await lib.backfillAuthors().catch(() => 0);
    if (n && sender && !sender.isDestroyed()) sender.send('scan:progress', { phase: 'backfill', authors: n });
  } catch (e) {
    if (sender && !sender.isDestroyed()) sender.send('scan:progress', { phase: 'error', message: e.message });
  } finally {
    scanning = false;
  }
}

async function syncAll(sender) {
  if (syncing) return;
  syncing = true;
  const authors = lib.authorsForSync();
  const sum = { authors: 0, works: 0 };
  const send = (p) => { if (sender && !sender.isDestroyed()) sender.send('dy:progress', p); };
  try {
    send({ phase: 'start', total: authors.length, done: 0 });
    for (let i = 0; i < authors.length; i++) {
      const a = authors[i];
      try {
        const r = await lib.syncAuthor(a.id, dy, 2);
        sum.authors += r.author || 0;
        sum.works += r.works || 0;
      } catch (e) { send({ phase: 'item-error', name: a.name, message: e.message }); }
      send({ phase: 'progress', total: authors.length, done: i + 1, current: a.name, works: sum.works });
    }
    lib.meta('dy_synced_at', Date.now());
    send({ phase: 'done', ...sum });
  } catch (e) {
    send({ phase: 'error', message: e.message });
  } finally {
    syncing = false;
  }
}

const BLOCK_LOG = path.join(DATA_DIR, 'nav-block.log');
const OK_SCHEME = /^(https?|file|idy|data|blob|about|devtools|chrome-extension):/i;
let blockCount = 0;
app.on('web-contents-created', (_e, wc) => {
  const deny = (url, kind) => {
    if (!url || OK_SCHEME.test(url)) return false;
    if (blockCount++ < 400) { try { fs.appendFileSync(BLOCK_LOG, `${new Date().toISOString()} ${kind} ${url} from ${wc.getURL().slice(0, 120)}\n`); } catch (e) { } }
    return true;
  };
  wc.on('will-navigate', (e, url) => { if (deny(url, 'will-navigate')) e.preventDefault(); });
  wc.on('will-redirect', (e, url) => { if (deny(url, 'will-redirect')) e.preventDefault(); });
  wc.on('will-frame-navigate', (e) => { if (deny(e.url, 'will-frame-navigate')) e.preventDefault(); });
  // 抖音页面会主动跳自家 App 的自定义协议（bytedance:// / snssdk:// …），
  // 只要有一条漏网，Windows 就会弹「获取打开此链接的应用」。这里兜底全拦。
  wc.setWindowOpenHandler(({ url }) => (deny(url, 'window-open') ? { action: 'deny' } : { action: 'allow' }));
});

app.whenReady().then(async () => {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  lib = new Library(DATA_DIR);

  // 把抖音/AI 客户端爱用的自定义协议直接接管成空响应：
  // 不接管的话，任何一次漏网的跳转都会交给 Windows，弹出「获取打开此链接的应用」
  for (const s of [session.defaultSession, session.fromPartition('persist:douyin')]) {
    for (const sch of ['bytedance', 'snssdk', 'snssdk1128', 'douyin', 'aweme', 'musically', 'bitbrowser', 'wscript']) {
      try { s.protocol.handle(sch, () => new Response('', { status: 204 })); } catch (e) { }
    }
  }

  // 抖音图片（头像/封面）在自家页面之外会被防盗链挡掉，补个 Referer 就能直连显示
  session.defaultSession.webRequest.onBeforeSendHeaders((details, cb) => {
    if (/douyinpic\.com|douyin\.com/.test(details.url)) {
      details.requestHeaders.Referer = 'https://www.douyin.com/';
    }
    cb({ requestHeaders: details.requestHeaders });
  });

  protocol.handle('idy', async (request) => {
    try {
      const u = new URL(request.url);
      const id = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
      if (u.host === 'media') {
        const row = lib.db.prepare('SELECT abs_path FROM work WHERE id=?').get(id);
        if (!row || !fs.existsSync(row.abs_path)) return new Response('not found', { status: 404 });
        if (!isInside(SOURCE_ROOT, row.abs_path)) return new Response('forbidden', { status: 403 });
        return serveFile(row.abs_path, request.headers.get('range'));
      }
      if (u.host === 'thumb') {
        const file = await lib.ensureThumb(id);
        if (!file || !fs.existsSync(file)) return new Response('not found', { status: 404 });
        return serveFile(file, request.headers.get('range'));
      }
      if (u.host === 'image') {
        const row = lib.db.prepare('SELECT abs_path FROM work_image WHERE work_id=? AND idx=?').get(id, Number(u.searchParams.get('i') || 0));
        if (!row || !fs.existsSync(row.abs_path)) return new Response('not found', { status: 404 });
        if (!isInside(SOURCE_ROOT, row.abs_path)) return new Response('forbidden', { status: 403 });
        return serveFile(row.abs_path, request.headers.get('range'));
      }
      if (u.host === 'music') {
        const row = lib.db.prepare('SELECT music_path FROM work WHERE id=?').get(id);
        if (!row || !row.music_path || !fs.existsSync(row.music_path)) return new Response('not found', { status: 404 });
        if (!isInside(SOURCE_ROOT, row.music_path)) return new Response('forbidden', { status: 403 });
        return serveFile(row.music_path, request.headers.get('range'));
      }
      if (u.host === 'avatar') {
        const file = await lib.ensureAvatar(id);
        if (!file || !fs.existsSync(file)) return new Response('not found', { status: 404 });
        return serveFile(file, request.headers.get('range'));
      }
      return new Response('bad request', { status: 400 });
    } catch (e) {
      return new Response('error: ' + e.message, { status: 500 });
    }
  });

  ipcMain.handle('app:state', () => ({ stats: lib.stats(), scanning, isDev, dataDir: DATA_DIR, sourceRoot: SOURCE_ROOT }));
  ipcMain.handle('works:list', (_e, opt) => lib.listWorks(opt || {}));
  ipcMain.handle('works:featured', (_e, limit, offset) => lib.listFeatured(limit || 40, offset || 0));
  ipcMain.handle('authors:list', (_e, opt) => lib.listAuthors(opt || {}));
  ipcMain.handle('authors:get', (_e, id) => lib.getAuthor(id));
  ipcMain.handle('works:get', (_e, id) => lib.getWork(id));
  ipcMain.handle('works:search', (_e, text, opt) => lib.search(text, opt || {}));
  ipcMain.handle('feed:start', (_e, opt) => lib.startFeed(opt || {}));
  ipcMain.handle('feed:page', (_e, feedId, offset, limit) => lib.feedPage(feedId, offset, limit));
  ipcMain.handle('comment:add', (_e, id, text) => lib.addComment(id, text));
  ipcMain.handle('comment:list', (_e, id) => lib.listComments(id));
  ipcMain.handle('fav:toggle', (_e, id) => ({ liked: lib.toggleFav(id) }));
  ipcMain.handle('fav:list', () => lib.listFavs());
  ipcMain.handle('fav:is', (_e, id) => lib.isFav(id));
  ipcMain.handle('like:toggle', (_e, id) => ({ liked: lib.toggleLike(id) }));
  ipcMain.handle('like:is', (_e, id) => lib.isLiked(id));
  ipcMain.handle('watch:save', (_e, id, pos, dur, done) => lib.saveWatch(id, pos, dur, done));
  ipcMain.handle('watch:get', (_e, id) => lib.getWatch(id));
  ipcMain.handle('history:list', () => lib.listHistory());
  ipcMain.handle('scan:start', (e) => { startScan(e.sender); return true; });
  ipcMain.handle('scan:status', () => ({ scanning, stats: lib.stats() }));
  ipcMain.handle('dy:status', async () => {
    const s = await dy.loginState().catch(() => ({ loggedIn: false }));
    return { ...s, syncing, syncedAt: Number(lib.meta('dy_synced_at') || 0), authors: lib.authorsForSync().length };
  });
  ipcMain.handle('dy:sync', (e) => { syncAll(e.sender); return true; });
  ipcMain.handle('dy:syncAuthor', async (_e, id) => lib.syncAuthor(id, dy, 2));
  ipcMain.handle('dy:login', async (e) => {
    const r = await dy.login().catch((err) => ({ loggedIn: false, error: err.message }));
    if (r && r.loggedIn) {
      const user = r.user || await dy.self().catch(() => null);
      lib.meta('dy_login_at', String(Date.now()));
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('dy:login:done', { loggedIn: true, user });
      return { ...r, user };
    }
    return r;
  });
  ipcMain.handle('dy:logout', async () => {
    await dy.logout().catch(() => { });
    lib.meta('dy_login_at', '0');
    return { loggedIn: false };
  });
  ipcMain.handle('dy:liked', async (_e, cursor = 0, count = 20) => dy.liked(cursor, count).catch(() => null));
  ipcMain.handle('dy:collections', async (_e, cursor = 0, count = 20) => dy.collections(cursor, count).catch(() => null));
  ipcMain.handle('dy:following', async (_e, offset = 0, count = 20) => dy.following(offset, count).catch(() => null));
  ipcMain.handle('dy:probe', async () => dy.probe());
  ipcMain.handle('dy:mine', async () => {
    const st = await dy.loginState().catch(() => ({ loggedIn: false }));
    if (!st.loggedIn) return { loggedIn: false };
    const user = await dy.self().catch(() => null);
    return { loggedIn: true, user };
  });
  ipcMain.handle('dy:comments', async (_e, awemeId) => dy.commentList(awemeId).catch(() => null));
  ipcMain.handle('shell:reveal', (_e, p) => {
    if (!p || !fs.existsSync(p)) return;
    if (fs.statSync(p).isDirectory()) shell.openPath(p); else shell.showItemInFolder(p);
  });
  ipcMain.handle('shell:openExternal', (_e, url) => {
    if (!/^https?:/i.test(String(url || ''))) return false;
    shell.openExternal(url);
    return true;
  });
  ipcMain.handle('work:dyRefresh', async (_e, id) => {
    const row = lib.db.prepare('SELECT douyin_id FROM work WHERE id=?').get(id);
    if (!row || !row.douyin_id) return null;
    const d = await lib.fetchDetail(row.douyin_id).catch(() => null);
    if (!d) return null;
    return { likes: d.likes, desc: d.desc, title: d.desc };
  });
  ipcMain.handle('music:get', async (_e, id) => {
    const m = await lib.albumMusic(id).catch(() => null);
    if (!m) return null;
    return { url: 'idy://music/' + encodeURIComponent(id), title: m.title, author: m.author };
  });
  ipcMain.handle('music:stats', () => ({
    album: lib.db.prepare("SELECT count(*) n FROM work WHERE kind='album'").get().n,
    withId: lib.db.prepare("SELECT count(*) n FROM work WHERE kind='album' AND length(douyin_id)>0").get().n,
    ok: lib.db.prepare('SELECT count(*) n FROM work WHERE music_path IS NOT NULL').get().n,
    nopay: lib.db.prepare("SELECT count(*) n FROM work WHERE music_state='nopay'").get().n,
    gone: lib.db.prepare("SELECT count(*) n FROM work WHERE music_state='gone'").get().n,
    nomusic: lib.db.prepare("SELECT count(*) n FROM work WHERE music_state='nomusic'").get().n
  }));
  ipcMain.handle('music:collect', async (e) => {
    if (musicCollecting) return { running: true };
    musicCollecting = true;
    const sender = e.sender;
    try {
      const r = await lib.collectAlbumMusic((p) => {
        try { if (!sender.isDestroyed()) sender.send('music:progress', p); } catch { }
      });
      return r;
    } finally { musicCollecting = false; }
  });
  ipcMain.handle('mini:open', (_e, id) => { createMini(id); return true; });
  ipcMain.on('mini:close', () => { if (miniWin) miniWin.close(); });
  ipcMain.on('mini:expand', (_e, id) => {
    if (miniWin) miniWin.close();
    if (win) { win.show(); win.focus(); win.webContents.send('mini:expand', id); }
  });
  ipcMain.on('win:min', () => win && win.minimize());
  ipcMain.on('win:max', () => { if (win) win.isMaximized() ? win.unmaximize() : win.maximize(); });
  ipcMain.on('win:close', () => win && win.close());

  createWindow();

  const st = lib.stats();
  if (!st.works || !st.lastScan) setTimeout(() => startScan(win.webContents), 300);
  else setTimeout(() => lib.backfillAuthors().catch(() => 0), 800);

  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  dy.destroy();
  if (lib) lib.close();
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => dy.destroy());

