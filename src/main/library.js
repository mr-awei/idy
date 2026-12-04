'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const VIDEO_EXT = new Set(['.mp4', '.mkv', '.mov', '.avi', '.webm', '.flv', '.ts', '.m2ts', '.m4v']);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif', '.heic']);
const SOURCE_ROOT = 'F:\\抖音工具x64\\作品\\作者作品';

function idOf(text) {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
}

function q(name) {
  return '"' + String(name).replace(/"/g, '""') + '"';
}

class Library {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.thumbDir = path.join(dataDir, 'cache', 'thumbs');
    this.dbPath = path.join(dataDir, 'library.db');
    fs.mkdirSync(this.thumbDir, { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.thumbQueue = [];
    this.thumbRunning = 0;
    this.thumbWaiters = new Map();
    this.initSchema();
  }

  initSchema() {
    const db = this.db;
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA cache_size = -65536;
      PRAGMA mmap_size = 2147483648;

      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS author(
        id TEXT PRIMARY KEY, name TEXT NOT NULL, dir_rel TEXT NOT NULL UNIQUE,
        avatar_path TEXT, uid TEXT, douyin_id TEXT, signature TEXT,
        work_count INTEGER DEFAULT 0, like_count INTEGER DEFAULT 0,
        follower_count INTEGER DEFAULT 0, following_count INTEGER DEFAULT 0,
        last_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS ix_author_name ON author(name);

      CREATE TABLE IF NOT EXISTS mix(
        id TEXT PRIMARY KEY, author_id TEXT NOT NULL, title TEXT NOT NULL,
        dir_rel TEXT NOT NULL, cover_path TEXT, item_count INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS work(
        id TEXT PRIMARY KEY, author_id TEXT NOT NULL, author_name TEXT NOT NULL,
        douyin_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL, filename TEXT,
        rel_path TEXT NOT NULL, abs_path TEXT NOT NULL, size INTEGER DEFAULT 0,
        mtime INTEGER, duration_ms INTEGER, width INTEGER, height INTEGER,
        cover_path TEXT, mix_id TEXT, year INTEGER, quarter INTEGER,
        created_at INTEGER, status TEXT DEFAULT 'ok'
      );
      CREATE INDEX IF NOT EXISTS ix_work_author_time ON work(author_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS ix_work_time ON work(created_at DESC, id);
      CREATE INDEX IF NOT EXISTS ix_work_title ON work(title);
      CREATE INDEX IF NOT EXISTS ix_work_douyin ON work(douyin_id);

      CREATE TABLE IF NOT EXISTS work_image(
        work_id TEXT NOT NULL, idx INTEGER NOT NULL, rel_path TEXT NOT NULL,
        abs_path TEXT NOT NULL, PRIMARY KEY(work_id, idx)
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS work_fts USING fts5(
        title, author_name, filename, content='work', content_rowid='rowid',
        tokenize='trigram'
      );

      CREATE TABLE IF NOT EXISTS comment(
        id TEXT PRIMARY KEY, work_id TEXT NOT NULL, user_name TEXT,
        text TEXT NOT NULL, like_count INTEGER DEFAULT 0, created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS ix_comment_work ON comment(work_id, created_at);

      CREATE TABLE IF NOT EXISTS fav(work_id TEXT PRIMARY KEY, created_at INTEGER);
      CREATE TABLE IF NOT EXISTS watch(
        work_id TEXT PRIMARY KEY, pos_ms INTEGER DEFAULT 0, dur_ms INTEGER DEFAULT 0,
        updated_at INTEGER, finished INTEGER DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS like_state(work_id TEXT PRIMARY KEY, liked INTEGER DEFAULT 1, updated_at INTEGER);
      CREATE TABLE IF NOT EXISTS scan_run(
        id INTEGER PRIMARY KEY AUTOINCREMENT, root TEXT, started_at INTEGER,
        finished_at INTEGER, files INTEGER, works INTEGER, authors INTEGER, status TEXT
      );
    `);
  }

  meta(key, value) {
    if (value === undefined) {
      const row = this.db.prepare('SELECT value FROM meta WHERE key=?').get(key);
      return row ? row.value : null;
    }
    this.db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
    return value;
  }

  stats() {
    const one = (sql) => this.db.prepare(sql).get().n;
    return {
      authors: one('SELECT COUNT(*) n FROM author'),
      works: one("SELECT COUNT(*) n FROM work WHERE kind='video'"),
      albums: one("SELECT COUNT(*) n FROM work WHERE kind='album'"),
      mixes: one('SELECT COUNT(*) n FROM mix'),
      comments: one('SELECT COUNT(*) n FROM comment'),
      favs: one('SELECT COUNT(*) n FROM fav'),
      bytes: this.db.prepare('SELECT COALESCE(SUM(size),0) s FROM work').get().s,
      root: SOURCE_ROOT,
      lastScan: this.meta('last_scan'),
      dbPath: this.dbPath
    };
  }

  async scan(onProgress = () => {}) {
    const started = Date.now();
    const run = this.db.prepare('INSERT INTO scan_run(root,started_at,status) VALUES(?,?,?)').run(SOURCE_ROOT, started, 'running');
    const runId = run.lastInsertRowid;
    let files = 0;
    try {
      const authors = [];
      const works = [];
      const images = [];
      const mixes = [];

      const rootEntries = await fsp.readdir(SOURCE_ROOT, { withFileTypes: true });
      for (const ae of rootEntries) {
        if (!ae.isDirectory()) continue;
        const authorName = ae.name;
        const authorDir = path.join(SOURCE_ROOT, authorName);
        const info = await this.readAuthorInfo(path.join(authorDir, '作者信息.txt'));
        const avatar = await this.pickFile(authorDir, ['作者头像.jpg', '作者头像.png', 'avatar.jpg']);
        const authorId = idOf('author:' + authorName);
        let authorLastAt = 0;

        const walk = async (dir, rel, ctx) => {
          let entries;
          try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
          const directVideos = [];
          const directImages = [];
          for (const e of entries) {
            if (e.isFile()) {
              const ext = path.extname(e.name).toLowerCase();
              if (VIDEO_EXT.has(ext)) directVideos.push(e.name);
              else if (IMAGE_EXT.has(ext)) directImages.push(e.name);
            }
          }

          if (directImages.length) {
            const first = directImages[0];
            const workRel = path.join(rel, first);
            const workId = idOf('album:' + authorName + '/' + workRel);
            const st = await fsp.stat(path.join(dir, first)).catch(() => null);
            const title = cleanTitle(path.basename(dir));
            const douyinId = (path.basename(dir).match(/^(\d{8,})/) || [])[1] || '';
            const t = st ? st.mtimeMs : Date.now();
            authorLastAt = Math.max(authorLastAt, t);
            works.push({
              id: workId, author_id: authorId, author_name: authorName, douyin_id: douyinId,
              kind: 'album', title, filename: path.basename(dir), rel_path: workRel,
              abs_path: path.join(dir, first), size: 0, mtime: t, duration_ms: 0,
              width: 0, height: 0, cover_path: null, mix_id: ctx.mixId || null,
              year: ctx.year || 0, quarter: ctx.quarter || 0, created_at: t, status: 'ok'
            });
            for (let i = 0; i < directImages.length; i++) {
              images.push({ work_id: workId, idx: i, rel_path: path.join(rel, directImages[i]), abs_path: path.join(dir, directImages[i]) });
            }
            files += directImages.length;
            return;
          }

          for (const v of directVideos) {
            const vRel = path.join(rel, v);
            const vId = idOf('video:' + vRel);
            const st = await fsp.stat(path.join(dir, v)).catch(() => null);
            const meta = parseName(v);
            const t = st ? st.mtimeMs : Date.now();
            authorLastAt = Math.max(authorLastAt, t);
            works.push({
              id: vId, author_id: authorId, author_name: authorName, douyin_id: meta.id,
              kind: 'video', title: meta.title, filename: v, rel_path: vRel,
              abs_path: path.join(dir, v), size: st ? st.size : 0, mtime: t,
              duration_ms: 0, width: 0, height: 0, cover_path: null, mix_id: ctx.mixId || null,
              year: ctx.year || 0, quarter: ctx.quarter || 0, created_at: t, status: 'ok'
            });
            files++;
          }

          for (const e of entries) {
            if (!e.isDirectory()) continue;
            const name = e.name;
            const subRel = path.join(rel, name);
            const year = (name.match(/^(\d{4})年/) || [])[1];
            const quarter = (name.match(/第(\d)季度/) || [])[1];
            if (year) {
              await walk(path.join(dir, name), subRel, { ...ctx, year: Number(year), quarter: Number(quarter || 0) });
            } else if (quarter) {
              await walk(path.join(dir, name), subRel, { ...ctx, quarter: Number(quarter) });
            } else if (path.dirname(rel) === '' && !ctx.isYear) {
              // 作者根下的非年份目录 = 合集
              const mixId = idOf('mix:' + authorName + '/' + subRel);
              mixes.push({ id: mixId, author_id: authorId, title: name, dir_rel: subRel, cover_path: null, item_count: 0 });
              await walk(path.join(dir, name), subRel, { ...ctx, mixId, isYear: false });
            } else {
              await walk(path.join(dir, name), subRel, ctx);
            }
          }
        };

        // 作者根：年份目录按年/季度下钻；非年份目录作为合集
        const authorEntries = await fsp.readdir(authorDir, { withFileTypes: true });
        for (const e of authorEntries) {
          if (e.isDirectory()) {
            const name = e.name;
            const year = (name.match(/^(\d{4})年/) || [])[1];
            if (year) {
              await walk(path.join(authorDir, name), name, { year: Number(year), quarter: 0, isYear: true });
            } else if (name !== '作者头像.jpg') {
              const mixId = idOf('mix:' + authorName + '/' + name);
              mixes.push({ id: mixId, author_id: authorId, title: name, dir_rel: name, cover_path: null, item_count: 0 });
              await walk(path.join(authorDir, name), name, { mixId, isYear: false });
            }
          } else {
            const ext = path.extname(e.name).toLowerCase();
            if (VIDEO_EXT.has(ext)) {
              const st = await fsp.stat(path.join(authorDir, e.name)).catch(() => null);
              const meta = parseName(e.name);
              const t = st ? st.mtimeMs : Date.now();
              authorLastAt = Math.max(authorLastAt, t);
              works.push({
                id: idOf('video:' + authorName + '/' + e.name), author_id: authorId, author_name: authorName,
                douyin_id: meta.id, kind: 'video', title: meta.title, filename: e.name,
                rel_path: e.name, abs_path: path.join(authorDir, e.name), size: st ? st.size : 0,
                mtime: t, duration_ms: 0, width: 0, height: 0, cover_path: null, mix_id: null,
                year: 0, quarter: 0, created_at: t, status: 'ok'
              });
              files++;
            }
          }
        }
        authors.push({
          id: authorId, name: authorName, dir_rel: authorName, avatar_path: avatar,
          uid: info['作者UID'] || '', douyin_id: info['作者抖音号'] || '', signature: info['签名'] || '',
          work_count: 0, like_count: Number(info['获赞数'] || 0),
          follower_count: Number(info['粉丝数'] || 0), following_count: Number(info['关注数'] || 0),
          last_at: authorLastAt
        });
        onProgress({ phase: 'scan', authors: authors.length, works: works.length, current: authorName });
      }

      const deduped = [];
      const byId = new Map();
      for (const w of works) {
        const prev = byId.get(w.id);
        if (prev) {
          if (prev.rel_path === w.rel_path) continue;
          w.id = idOf(w.id + ':' + w.rel_path);
        }
        byId.set(w.id, w);
        deduped.push(w);
      }
      const mixSeen = new Set();
      for (let i = mixes.length - 1; i >= 0; i--) {
        if (mixSeen.has(mixes[i].id)) mixes.splice(i, 1); else mixSeen.add(mixes[i].id);
      }
      works.length = 0;
      works.push(...deduped);
      this.writeAll(authors, works, images, mixes);
      this.db.prepare("UPDATE scan_run SET finished_at=?,files=?,works=?,authors=?,status='ok' WHERE id=?")
        .run(Date.now(), files, works.length, authors.length, runId);
      this.meta('last_scan', new Date().toISOString());
      this.meta('source_root', SOURCE_ROOT);
      onProgress({ phase: 'done', authors: authors.length, works: works.length });
      return this.stats();
    } catch (err) {
      this.db.prepare("UPDATE scan_run SET finished_at=?,status='error' WHERE id=?").run(Date.now(), runId);
      throw err;
    }
  }

  writeAll(authors, works, images, mixes) {
    const db = this.db;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec("INSERT INTO work_fts(work_fts) VALUES('delete-all')");
      db.exec('DELETE FROM work_image; DELETE FROM work; DELETE FROM mix; DELETE FROM author;');
      const insA = db.prepare(`INSERT INTO author(id,name,dir_rel,avatar_path,uid,douyin_id,signature,work_count,like_count,follower_count,following_count,last_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const a of authors) insA.run(a.id, a.name, a.dir_rel, a.avatar_path, a.uid, a.douyin_id, a.signature, 0, a.like_count, a.follower_count, a.following_count, a.last_at);

      const insW = db.prepare(`INSERT INTO work(id,author_id,author_name,douyin_id,kind,title,filename,rel_path,abs_path,size,mtime,duration_ms,width,height,cover_path,mix_id,year,quarter,created_at,status)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      const counts = new Map();
      for (const w of works) {
        insW.run(w.id, w.author_id, w.author_name, w.douyin_id, w.kind, w.title, w.filename, w.rel_path, w.abs_path, w.size, w.mtime, w.duration_ms, w.width, w.height, w.cover_path, w.mix_id, w.year, w.quarter, w.created_at, w.status);
        counts.set(w.author_id, (counts.get(w.author_id) || 0) + 1);
      }
      const updA = db.prepare('UPDATE author SET work_count=? WHERE id=?');
      for (const [id, n] of counts) updA.run(n, id);

      const insI = db.prepare('INSERT INTO work_image(work_id,idx,rel_path,abs_path) VALUES(?,?,?,?)');
      for (const i of images) insI.run(i.work_id, i.idx, i.rel_path, i.abs_path);

      const insM = db.prepare('INSERT INTO mix(id,author_id,title,dir_rel,cover_path,item_count) VALUES(?,?,?,?,?,?)');
      const mixCount = new Map();
      for (const w of works) if (w.mix_id) mixCount.set(w.mix_id, (mixCount.get(w.mix_id) || 0) + 1);
      for (const m of mixes) insM.run(m.id, m.author_id, m.title, m.dir_rel, m.cover_path, mixCount.get(m.id) || 0);

      db.exec("INSERT INTO work_fts(work_fts) VALUES('rebuild')");
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  async readAuthorInfo(file) {
    const out = {};
    let text = '';
    try { text = await fsp.readFile(file, 'utf8'); } catch { return out; }
    let lastKey = null;
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^([^：:]+)[：:](.*)$/);
      if (m) {
        lastKey = m[1].trim();
        out[lastKey] = m[2].trim();
      } else if (lastKey && line.trim()) {
        out[lastKey] = (out[lastKey] ? out[lastKey] + '\n' : '') + line.trim();
      }
    }
    return out;
  }

  async pickFile(dir, names) {
    for (const n of names) {
      try { await fsp.access(path.join(dir, n)); return path.join(dir, n); } catch { }
    }
    return null;
  }

  listWorks({ offset = 0, limit = 40, sort = 'new', authorId = null, kind = null, mixId = null } = {}) {
    const where = ["w.status='ok'"];
    const args = [];
    if (authorId) { where.push('w.author_id=?'); args.push(authorId); }
    if (kind) { where.push('w.kind=?'); args.push(kind); }
    if (mixId) { where.push('w.mix_id=?'); args.push(mixId); }
    const order = sort === 'old' ? 'w.created_at ASC, w.id' : 'w.created_at DESC, w.id';
    const rows = this.db.prepare(`SELECT w.* FROM work w WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, limit, offset);
    return rows.map(mapWork);
  }

  listFeatured(limit = 40, offset = 0) {
    const rows = this.db.prepare(`
      WITH ranked AS (
        SELECT w.*, ROW_NUMBER() OVER (PARTITION BY w.author_id ORDER BY w.created_at DESC) rn
        FROM work w WHERE w.status='ok'
      )
      SELECT * FROM ranked WHERE rn<=4 ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(limit, offset);
    return rows.map(mapWork);
  }

  getWork(id) {
    const row = this.db.prepare('SELECT * FROM work WHERE id=?').get(id);
    if (!row) return null;
    const work = mapWork(row);
    work.images = this.db.prepare('SELECT idx,abs_path FROM work_image WHERE work_id=? ORDER BY idx').all(id);
    work.comments = this.listComments(id);
    return work;
  }

  listAuthors({ offset = 0, limit = 80 } = {}) {
    return this.db.prepare('SELECT * FROM author ORDER BY last_at DESC LIMIT ? OFFSET ?').all(limit, offset).map((a) => ({
      id: a.id, name: a.name, avatar: a.avatar_path, uid: a.uid, douyin_id: a.douyin_id,
      signature: a.signature, workCount: a.work_count, likeCount: a.like_count,
      followerCount: a.follower_count, followingCount: a.following_count, lastAt: a.last_at
    }));
  }

  getAuthor(id) {
    const a = this.db.prepare('SELECT * FROM author WHERE id=?').get(id);
    if (!a) return null;
    return {
      id: a.id, name: a.name, avatar: a.avatar_path, uid: a.uid, douyin_id: a.douyin_id,
      signature: a.signature, workCount: a.work_count, likeCount: a.like_count,
      followerCount: a.follower_count, followingCount: a.following_count, lastAt: a.last_at,
      mixes: this.db.prepare('SELECT * FROM mix WHERE author_id=? ORDER BY item_count DESC').all(id).map((m) => ({
        id: m.id, authorId: m.author_id, title: m.title, itemCount: m.item_count, cover: m.cover_path
      }))
    };
  }

  search(text, { limit = 50, kind = null } = {}) {
    const s = String(text || '').trim();
    if (!s) return { total: 0, items: [] };
    const fence = q(s);
    try {
      let rows;
      if ([...s].length >= 3) {
        rows = this.db.prepare(`SELECT w.* FROM work_fts f JOIN work w ON w.rowid=f.rowid
          WHERE work_fts MATCH ? ${kind ? 'AND w.kind=?' : ''} ORDER BY bm25(work_fts), w.created_at DESC LIMIT ?`)
          .all(...(kind ? [fence, kind, limit] : [fence, limit]));
      } else {
        rows = this.db.prepare(`SELECT * FROM work w WHERE w.status='ok' AND (w.title LIKE ? OR w.author_name LIKE ?)
          ${kind ? 'AND w.kind=?' : ''} ORDER BY w.created_at DESC LIMIT ?`)
          .all(s + '%', s + '%', ...(kind ? [kind, limit] : [limit]));
      }
      if (!rows.length) {
        rows = this.db.prepare(`SELECT * FROM work w WHERE w.status='ok' AND (w.title LIKE ? OR w.author_name LIKE ? OR w.filename LIKE ?) LIMIT ?`)
          .all('%' + s + '%', '%' + s + '%', '%' + s + '%', limit);
      }
      const authors = this.db.prepare('SELECT * FROM author WHERE name LIKE ? LIMIT 12').all('%' + s + '%').map((a) => ({
        id: a.id, name: a.name, avatar: a.avatar_path, workCount: a.work_count
      }));
      return { total: rows.length, items: rows.map(mapWork), authors };
    } catch (e) {
      return { total: 0, items: [], error: e.message, authors: [] };
    }
  }

  toggleFav(workId) {
    const row = this.db.prepare('SELECT work_id FROM fav WHERE work_id=?').get(workId);
    if (row) { this.db.prepare('DELETE FROM fav WHERE work_id=?').run(workId); return false; }
    this.db.prepare('INSERT INTO fav(work_id,created_at) VALUES(?,?)').run(workId, Date.now());
    return true;
  }

  isFav(workId) { return !!this.db.prepare('SELECT 1 FROM fav WHERE work_id=?').get(workId); }

  toggleLike(workId) {
    const row = this.db.prepare('SELECT liked FROM like_state WHERE work_id=?').get(workId);
    const liked = row ? !row.liked : 1;
    this.db.prepare(`INSERT INTO like_state(work_id,liked,updated_at) VALUES(?,?,?)
      ON CONFLICT(work_id) DO UPDATE SET liked=excluded.liked,updated_at=excluded.updated_at`)
      .run(workId, liked, Date.now());
    return !!liked;
  }

  isLiked(workId) { const r = this.db.prepare('SELECT liked FROM like_state WHERE work_id=?').get(workId); return !!(r && r.liked); }

  listFavs(limit = 200) {
    return this.db.prepare('SELECT w.* FROM fav f JOIN work w ON w.id=f.work_id ORDER BY f.created_at DESC LIMIT ?').all(limit).map(mapWork);
  }

  saveWatch(workId, posMs, durMs, finished = false) {
    this.db.prepare(`INSERT INTO watch(work_id,pos_ms,dur_ms,updated_at,finished) VALUES(?,?,?,?,?)
      ON CONFLICT(work_id) DO UPDATE SET pos_ms=excluded.pos_ms,dur_ms=excluded.dur_ms,updated_at=excluded.updated_at,finished=excluded.finished`)
      .run(workId, Math.max(0, Math.round(posMs)), Math.round(durMs || 0), Date.now(), finished ? 1 : 0);
    return true;
  }

  getWatch(workId) {
    return this.db.prepare('SELECT * FROM watch WHERE work_id=?').get(workId) || null;
  }

  listHistory(limit = 200) {
    return this.db.prepare('SELECT w.*, h.pos_ms, h.dur_ms, h.updated_at FROM watch h JOIN work w ON w.id=h.work_id ORDER BY h.updated_at DESC LIMIT ?').all(limit)
      .map((r) => ({ ...mapWork(r), posMs: r.pos_ms, durMs: r.dur_ms, watchedAt: r.updated_at }));
  }

  listComments(workId) {
    return this.db.prepare('SELECT * FROM comment WHERE work_id=? ORDER BY created_at DESC LIMIT 100').all(workId).map((c) => ({
      id: c.id, user: c.user_name || '我', text: c.text, likes: c.like_count, at: c.created_at
    }));
  }

  addComment(workId, text) {
    const clean = String(text || '').trim().slice(0, 500);
    if (!clean) return null;
    const id = idOf('c:' + workId + ':' + Date.now() + ':' + Math.random());
    this.db.prepare('INSERT INTO comment(id,work_id,user_name,text,like_count,created_at) VALUES(?,?,?,?,?,?)').run(id, workId, '我', clean, 0, Date.now());
    return { id, user: '我', text: clean, likes: 0, at: Date.now() };
  }

  async ensureThumb(workId) {
    const row = this.db.prepare('SELECT id,kind,abs_path,cover_path FROM work WHERE id=?').get(workId);
    if (!row) return null;
    if (row.cover_path && fs.existsSync(row.cover_path)) return row.cover_path;
    if (row.kind === 'album') {
      this.db.prepare('UPDATE work SET cover_path=? WHERE id=?').run(row.abs_path, workId);
      return row.abs_path;
    }
    const out = path.join(this.thumbDir, workId + '.jpg');
    if (fs.existsSync(out)) {
      this.db.prepare('UPDATE work SET cover_path=? WHERE id=?').run(out, workId);
      return out;
    }
    if (this.thumbWaiters.has(workId)) return this.thumbWaiters.get(workId);
    const p = new Promise((resolve) => {
      this.thumbQueue.push({ workId, src: row.abs_path, out, resolve });
      this.pumpThumbs();
    });
    this.thumbWaiters.set(workId, p);
    return p;
  }

  pumpThumbs() {
    while (this.thumbRunning < 3 && this.thumbQueue.length) {
      const job = this.thumbQueue.shift();
      this.thumbRunning++;
      const args = ['-y', '-ss', '1', '-i', job.src, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', job.out];
      execFile('ffmpeg', args, { timeout: 30000, windowsHide: true }, (err) => {
        this.thumbRunning--;
        this.thumbWaiters.delete(job.workId);
        if (!err && fs.existsSync(job.out)) {
          try { this.db.prepare('UPDATE work SET cover_path=? WHERE id=?').run(job.out, job.workId); } catch { }
          job.resolve(job.out);
        } else {
          job.resolve(null);
        }
        this.pumpThumbs();
      });
    }
  }

  close() { try { this.db.close(); } catch { } }
}

function parseName(filename) {
  const base = path.basename(filename, path.extname(filename));
  const m = base.match(/^(\d{8,})[_\s-]+(.+)$/);
  if (m) return { id: m[1], title: m[2].trim() || m[1] };
  const pure = base.match(/^(\d{8,})$/);
  if (pure) return { id: pure[1], title: '' };
  return { id: '', title: base };
}

function cleanTitle(name) {
  const m = name.match(/^(\d{8,})[_\s-]+(.+)$/);
  if (m) return m[2].trim() || m[1];
  return name.replace(/^(\d{8,})/, '').trim() || name;
}

function mapWork(w) {
  return {
    id: w.id, authorId: w.author_id, author: w.author_name, douyinId: w.douyin_id,
    kind: w.kind, title: w.title, filename: w.filename, relPath: w.rel_path, absPath: w.abs_path,
    size: w.size, mtime: w.mtime, durationMs: w.duration_ms, width: w.width, height: w.height,
    mixId: w.mix_id, year: w.year, quarter: w.quarter, createdAt: w.created_at,
    cover: 'idy://thumb/' + w.id, media: 'idy://media/' + w.id
  };
}

module.exports = { Library, SOURCE_ROOT };
