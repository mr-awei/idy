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
let thumbWarming = false;
let autoScanTimer = 0;
let syncStop = false;

function ffmpegPath() {
  const cands = ['ffmpeg', 'D:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\ffmpeg\\bin\\ffmpeg.exe'];
  for (const c of cands) {
    if (c === 'ffmpeg') {
      const p = process.env.PATH || '';
      if (p.toLowerCase().includes('ffmpeg')) return 'ffmpeg';
      continue;
    }
    if (fs.existsSync(c)) return c;
  }
  return null;
}

// 定时增量重扫（默认关，设置页开关）
function armAutoScan() {
  if (autoScanTimer) { clearInterval(autoScanTimer); autoScanTimer = 0; }
  if (!lib || lib.meta('autoscan') !== '1') return;
  autoScanTimer = setInterval(() => {
    if (scanning || !win || win.isDestroyed()) return;
    lib.meta('autoscan_at', Date.now());
    startScan(win.webContents);
  }, 30 * 60 * 1000);
}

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
  syncStop = false;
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
      if (syncStop) { send({ phase: 'done', stopped: true, ...sum }); break; }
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

  // 抖音登录态：cookie 额外备份一份，session 被清/升级后自动回灌
  const COOKIE_FILE = path.join(DATA_DIR, 'douyin-cookies.json');
  const saveCookies = async () => {
    try {
      const cs = await session.defaultSession.cookies.get({ domain: '.douyin.com' });
      fs.writeFileSync(COOKIE_FILE, JSON.stringify(cs.map((c) => ({ name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly, expirationDate: c.expirationDate }))));
    } catch { }
  };
  const restoreCookies = async () => {
    try {
      if (!fs.existsSync(COOKIE_FILE)) return;
      const list = JSON.parse(fs.readFileSync(COOKIE_FILE, 'utf8'));
      for (const c of list) {
        await session.defaultSession.cookies.set({ url: 'https://' + (c.domain || '.douyin.com').replace(/^\./, ''), name: c.name, value: c.value, domain: c.domain, path: c.path || '/', secure: !!c.secure, httpOnly: !!c.httpOnly, expirationDate: c.expirationDate }).catch(() => { });
      }
    } catch { }
  };
  await restoreCookies();
  global.__idySaveCookies = saveCookies;
  global.__idyClearCookies = () => { try { fs.unlinkSync(COOKIE_FILE); } catch { } };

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
      if (u.host === 'cache') {
        // 只放行 data/transcode 里的文件（HEVC/AV1 转码产物）
        const file = path.join(DATA_DIR, 'transcode', id.replace(/[^\w.-]/g, ''));
        if (!fs.existsSync(file)) return new Response('not found', { status: 404 });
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
    if (s.loggedIn && global.__idySaveCookies) await global.__idySaveCookies();
    return { ...s, syncing, syncedAt: Number(lib.meta('dy_synced_at') || 0), authors: lib.authorsForSync().length };
  });
  ipcMain.handle('dy:sync', (e) => { syncAll(e.sender); return true; });
  ipcMain.handle('dy:syncStop', () => { syncStop = true; return true; });
  let pinsStop = false;
  ipcMain.handle('author:syncPins', async (e) => {
    pinsStop = false;
    const r = await lib.syncPins(dy, {
      delay: 8000,
      onProgress: (p) => { try { e.sender.send('pins:progress', p); } catch { } },
      shouldStop: () => pinsStop,
    });
    return r;
  });
  ipcMain.handle('author:pinsStop', () => { pinsStop = true; return true; });
  ipcMain.handle('author:setSec', async (e, id, text) => lib.setSecAndSync(dy, id, text));
  ipcMain.handle('author:setSecBulk', async (e, text) => lib.setSecBulk(dy, text));
  ipcMain.handle('dy:showWindow', async () => {
    try {
      await dy.ensure();
      if (dy.win && !dy.win.isDestroyed()) { dy.win.show(); dy.win.focus(); return { shown: true, url: dy.win.webContents.getURL() }; }
    } catch (err) { return { shown: false, error: err.message }; }
    return { shown: false };
  });
  ipcMain.handle('dy:syncAuthor', async (_e, id) => lib.syncAuthor(id, dy, 2));
  ipcMain.handle('dy:login', async (e) => {
    const r = await dy.login().catch((err) => ({ loggedIn: false, error: err.message }));
    if (r && r.loggedIn) {
      const user = r.user || await dy.self().catch(() => null);
      lib.meta('dy_login_at', String(Date.now()));
      if (global.__idySaveCookies) await global.__idySaveCookies();
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send('dy:login:done', { loggedIn: true, user });
      return { ...r, user };
    }
    return r;
  });
  ipcMain.handle('dy:logout', async () => {
    await dy.logout().catch(() => { });
    if (global.__idyClearCookies) global.__idyClearCookies();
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
  ipcMain.handle('music:pick', async (_e, id) => {
    const { dialog } = require('electron');
    const r = await dialog.showOpenDialog(win, {
      title: '选择图集背景音乐', properties: ['openFile'],
      filters: [{ name: '音频', extensions: ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg'] }]
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const out = lib.setMusicFile(id, r.filePaths[0]);
    return out && out.ok ? { url: 'idy://music/' + encodeURIComponent(id), title: out.title, author: '本地' } : out;
  });
  ipcMain.handle('library:import', async (_e, paths) => lib.importPaths(Array.isArray(paths) ? paths : []));
  ipcMain.handle('mini:open', (_e, id) => { createMini(id); return true; });

  // ---------- 合集 / 标签 ----------
  ipcMain.handle('col:list', () => lib.listCollections());
  ipcMain.handle('col:save', (_e, name, id, kind) => lib.saveCollection(name, id, kind || 'collection'));
  ipcMain.handle('col:del', (_e, id) => lib.deleteCollection(id));
  ipcMain.handle('col:add', (_e, colId, workId) => lib.collectionAdd(colId, workId));
  ipcMain.handle('col:remove', (_e, colId, workId) => lib.collectionRemove(colId, workId));
  ipcMain.handle('col:works', (_e, id, offset, limit) => lib.collectionWorks(id, offset || 0, limit || 60));
  ipcMain.handle('col:ofWork', (_e, workId) => lib.collectionsOfWork(workId));

  // ---------- 订阅 / 统计 ----------
  ipcMain.handle('author:sub', (_e, id) => lib.toggleSubscribe(id));
  ipcMain.handle('author:pin', (_e, id, workId, on) => lib.setAuthorPin(id, workId, on));
  ipcMain.handle('author:timeline', (_e, id) => lib.timeline(id));
  ipcMain.handle('author:updates', () => lib.subscribedUpdates());
  ipcMain.handle('author:updatesClear', () => lib.clearUpdates());
  ipcMain.handle('stats:overview', () => lib.statsOverview());

  // ---------- 导出 ----------
  ipcMain.handle('export:csv', async (_e, kind) => {
    const { dialog } = require('electron');
    const nameMap = { works: '作品列表', authors: '作者列表', watch: '观看记录' };
    const r = await dialog.showSaveDialog(win, {
      title: '导出 CSV', defaultPath: `IDY-${nameMap[kind] || kind}.csv`,
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    });
    if (r.canceled || !r.filePath) return null;
    const rows = lib.exportRows(kind);
    if (!rows.length) return { path: r.filePath, n: 0 };
    const cols = Object.keys(rows[0]);
    const esc = (v) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const csv = '\ufeff' + cols.join(',') + '\n' + rows.map((row) => cols.map((c) => esc(row[c])).join(',')).join('\n');
    await require('node:fs/promises').writeFile(r.filePath, csv, 'utf8');
    return { path: r.filePath, n: rows.length };
  });

  // ---------- 图集整本导出 ----------
  ipcMain.handle('album:export', async (_e, id) => {
    const { dialog } = require('electron');
    const row = lib.db.prepare('SELECT title,douyin_id FROM work WHERE id=?').get(id);
    const imgs = lib.db.prepare('SELECT abs_path,idx FROM work_image WHERE work_id=? ORDER BY idx').all(id);
    if (!imgs.length) return { error: 'no-images' };
    const r = await dialog.showOpenDialog(win, { title: '选择导出目录', properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    const base = path.join(r.filePaths[0], `IDY_${row.douyin_id || id}_${String(row.title || '').slice(0, 20).replace(/[\\/:*?"<>|]/g, '_')}`);
    await require('node:fs/promises').mkdir(base, { recursive: true });
    let n = 0;
    for (const im of imgs) {
      const ext = path.extname(im.abs_path) || '.jpg';
      await require('node:fs/promises').copyFile(im.abs_path, path.join(base, String(im.idx + 1).padStart(3, '0') + ext)).then(() => n++).catch(() => { });
    }
    return { dir: base, n };
  });

  // ---------- 截帧 / GIF ----------
  ipcMain.handle('frame:save', async (_e, name, dataUrl) => {
    const { dialog } = require('electron');
    const r = await dialog.showSaveDialog(win, { title: '保存这一帧', defaultPath: name + '.png', filters: [{ name: 'PNG', extensions: ['png'] }] });
    if (r.canceled || !r.filePath) return null;
    const buf = Buffer.from(String(dataUrl).split(',')[1] || '', 'base64');
    await require('node:fs/promises').writeFile(r.filePath, buf);
    return { path: r.filePath };
  });
  ipcMain.handle('frame:album', async (_e, id, idx) => {
    const { dialog } = require('electron');
    const row = lib.db.prepare('SELECT abs_path FROM work_image WHERE work_id=? AND idx=?').get(id, idx || 0);
    if (!row) return null;
    const ext = path.extname(row.abs_path) || '.jpg';
    const r = await dialog.showSaveDialog(win, { title: '保存这张原图', defaultPath: `IDY_${id}_${idx + 1}${ext}`, filters: [{ name: '图片', extensions: [ext.replace('.', '')] }] });
    if (r.canceled || !r.filePath) return null;
    await require('node:fs/promises').copyFile(row.abs_path, r.filePath);
    return { path: r.filePath };
  });
  ipcMain.handle('gif:make', async (_e, id, fromSec) => {
    const row = lib.db.prepare('SELECT abs_path,title,douyin_id FROM work WHERE id=?').get(id);
    if (!row) return null;
    const { dialog } = require('electron');
    const r = await dialog.showSaveDialog(win, { title: '导出 GIF', defaultPath: `IDY_${row.douyin_id || id}.gif`, filters: [{ name: 'GIF', extensions: ['gif'] }] });
    if (r.canceled || !r.filePath) return null;
    const ff = ffmpegPath();
    if (!ff) return { error: 'no-ffmpeg' };
    await new Promise((res) => {
      require('node:child_process').execFile(ff, ['-y', '-v', 'error', '-ss', String(Math.max(0, fromSec || 0)), '-t', '2',
        '-i', row.abs_path, '-vf', 'fps=10,scale=480:-1:flags=lanczos', '-loop', '0', r.filePath],
      { timeout: 90000, windowsHide: true }, () => res());
    });
    return fs.existsSync(r.filePath) ? { path: r.filePath } : { error: 'failed' };
  });

  // ---------- HEVC / AV1 转码 ----------
  ipcMain.handle('video:transcode', async (_e, id) => {
    const row = lib.db.prepare('SELECT abs_path,douyin_id FROM work WHERE id=?').get(id);
    if (!row || !fs.existsSync(row.abs_path)) return null;
    const outDir = path.join(DATA_DIR, 'transcode');
    fs.mkdirSync(outDir, { recursive: true });
    const out = path.join(outDir, id + '.mp4');
    if (fs.existsSync(out) && fs.statSync(out).size > 0) return { url: 'idy://cache/' + id + '.mp4' };
    const ff = ffmpegPath();
    if (!ff) return { error: 'no-ffmpeg' };
    await new Promise((res) => {
      require('node:child_process').execFile(ff, ['-y', '-v', 'error', '-i', row.abs_path,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-movflags', '+faststart', out],
      { timeout: 600000, windowsHide: true }, () => res());
    });
    if (!fs.existsSync(out) || fs.statSync(out).size === 0) { try { fs.unlinkSync(out); } catch { } return { error: 'failed' }; }
    return { url: 'idy://cache/' + id + '.mp4' };
  });

  // ---------- 缩略图预热 ----------
  ipcMain.handle('thumbs:prewarm', async (e) => {
    if (thumbWarming) return { running: true };
    thumbWarming = true;
    const sender = e.sender;
    try {
      const pendingAll = lib.db.prepare("SELECT COUNT(*) n FROM work WHERE kind='video' AND (cover_path IS NULL OR cover_path='')").get().n;
      const total = Math.min(pendingAll, 1200);
      let done = 0;
      while (true) {
        const ids = lib.thumbPending(40);
        if (!ids.length) break;
        for (const id of ids) { await lib.ensureThumb(id).catch(() => null); done++; if (done >= total) break; }
        try { if (!sender.isDestroyed()) sender.send('thumbs:progress', { done, total }); } catch { }
        if (done >= total) break;
      }
      return { done, total };
    } finally { thumbWarming = false; }
  });

  // ---------- 错误可视化 ----------
  ipcMain.handle('errors:recent', () => {
    const out = { runtime: '', blocked: 0, thumbs: 0, last: [] };
    try {
      const f = path.join(DATA_DIR, 'error.log');
      if (fs.existsSync(f)) {
        const all = fs.readFileSync(f, 'utf8').trim().split('\n');
        out.last = all.slice(-40);
        out.runtime = all.length + ' 条';
      }
    } catch { }
    try {
      const f = path.join(DATA_DIR, 'nav-block.log');
      if (fs.existsSync(f)) out.blocked = fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).length;
    } catch { }
    return out;
  });

  // ---------- 定时自动重扫 ----------
  ipcMain.handle('autoscan:get', () => ({ on: lib.meta('autoscan') === '1', at: Number(lib.meta('autoscan_at') || 0) }));
  ipcMain.handle('autoscan:set', (_e, on) => { lib.meta('autoscan', on ? '1' : '0'); armAutoScan(); return !!on; });
  ipcMain.on('mini:close', () => { if (miniWin) miniWin.close(); });
  ipcMain.on('mini:expand', (_e, id) => {
    if (miniWin) miniWin.close();
    if (win) { win.show(); win.focus(); win.webContents.send('mini:expand', id); }
  });
  ipcMain.on('win:min', () => win && win.minimize());
  ipcMain.on('win:max', () => { if (win) win.isMaximized() ? win.unmaximize() : win.maximize(); });
  ipcMain.on('win:close', () => win && win.close());
  ipcMain.handle('win:pos', () => (win && !win.isDestroyed() ? win.getPosition() : [0, 0]));
  ipcMain.on('win:move', (_e, x, y) => {
    if (!win || win.isDestroyed() || win.isMaximized()) return;
    win.setPosition(Math.round(x), Math.round(y));
  });

  createWindow();
  armAutoScan();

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

