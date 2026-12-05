'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
function electronNet() { try { return require('electron').net; } catch { return null; } }

const VIDEO_EXT = new Set(['.mp4', '.mkv', '.mov', '.avi', '.webm', '.flv', '.ts', '.m2ts', '.m4v']);
const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.avif', '.heic']);
const SOURCE_ROOT = 'F:\\抖音工具x64\\作品\\作者作品';
function isInside(root, file) {
  const r = path.resolve(root).toLowerCase();
  const f = path.resolve(file).toLowerCase();
  return f.startsWith(r + path.sep) || f === r;
}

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
    this.avatarDir = path.join(dataDir, 'cache', 'avatars');
    this.dbPath = path.join(dataDir, 'library.db');
    fs.mkdirSync(this.thumbDir, { recursive: true });
    fs.mkdirSync(this.avatarDir, { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.thumbQueue = [];
    this.thumbRunning = 0;
    this.thumbWaiters = new Map();
    this.feeds = new Map();
    this.initSchema();
  }

  // 老库平滑升级：补列，不重建
  ensureColumns(table, cols) {
    const have = new Set(this.db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    for (const [name, type] of cols) {
      if (!have.has(name)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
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
        title, author_name, filename, dy_desc, content='work', content_rowid='rowid',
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

      CREATE TABLE IF NOT EXISTS collection(
        id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT DEFAULT 'collection', created_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS collection_item(
        collection_id TEXT NOT NULL, work_id TEXT NOT NULL, added_at INTEGER,
        PRIMARY KEY(collection_id, work_id)
      );
    `);

    this.ensureColumns('author', [
      ['sec_uid', 'TEXT'], ['dy_nickname', 'TEXT'], ['dy_signature', 'TEXT'],
      ['dy_work_count', 'INTEGER DEFAULT 0'], ['dy_like_count', 'INTEGER DEFAULT 0'],
      ['dy_follower_count', 'INTEGER DEFAULT 0'], ['dy_following_count', 'INTEGER DEFAULT 0'],
      ['avatar_url', 'TEXT'], ['last_aweme_id', 'TEXT'], ['dy_synced_at', 'INTEGER'],
      ['subscribed', 'INTEGER DEFAULT 0'], ['dy_new_count', 'INTEGER DEFAULT 0'], ['pin_work_id', 'TEXT'],
      ['pin_synced_at', 'INTEGER']
    ]);
    this.ensureColumns('work', [
      ['dy_desc', 'TEXT'], ['dy_likes', 'INTEGER DEFAULT 0'], ['dy_comments', 'INTEGER DEFAULT 0'],
      ['dy_collects', 'INTEGER DEFAULT 0'], ['dy_shares', 'INTEGER DEFAULT 0'], ['dy_plays', 'INTEGER DEFAULT 0'],
      ['dy_cover_url', 'TEXT'], ['dy_duration_ms', 'INTEGER DEFAULT 0'], ['dy_synced_at', 'INTEGER'],
      ['cover_from', 'TEXT'], ['dy_checked', 'INTEGER'],
      ['music_path', 'TEXT'], ['music_title', 'TEXT'], ['music_author', 'TEXT'],
      ['music_duration_ms', 'INTEGER DEFAULT 0'], ['music_at', 'INTEGER'], ['music_state', 'TEXT'],
      ['shown_at', 'INTEGER'], ['shown_count', 'INTEGER DEFAULT 0'], ['dy_top', 'INTEGER DEFAULT 0'],
      ['pin_at', 'INTEGER DEFAULT 0'], ['dy_create_time', 'INTEGER DEFAULT 0']
    ]);
    // FTS 老表没有 dy_desc 列，重建一次（trigram 分词，3 字以上中文可直接 MATCH）
    const fts = this.db.prepare("SELECT sql FROM sqlite_master WHERE name='work_fts'").get();
    if (fts && !String(fts.sql).includes('dy_desc')) {
      this.db.exec("DROP TABLE IF EXISTS work_fts");
      this.db.exec(`CREATE VIRTUAL TABLE work_fts USING fts5(title, author_name, filename, dy_desc, content='work', content_rowid='rowid', tokenize='trigram')`);
      this.db.exec("INSERT INTO work_fts(work_fts) VALUES('rebuild')");
    }
    // 旧的单条 pin_work_id 迁移成本地置顶标记（新逻辑用 work.pin_at，每位作者最多 10 条）
    this.db.exec("UPDATE work SET pin_at=1 WHERE pin_at=0 AND id IN (SELECT pin_work_id FROM author WHERE pin_work_id IS NOT NULL AND pin_work_id<>'')");
    // 纯数字文件名标题没有意义，清掉（一次性，代价很小）
    this.db.exec("UPDATE work SET title='' WHERE length(title)>0 AND title NOT GLOB '*[^0-9]*'");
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
          sec_uid: info['作者SEC_UID'] || '', avatar_url: info['头像地址'] || '',
          dy_work_count: Number(info['作品数'] || 0), last_aweme_id: info['最后作品ID'] || '',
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
    // 重扫会清表，订阅状态要保住；顺手算出本次新增量给订阅作者
    const subs = new Map(db.prepare('SELECT id,subscribed,dy_new_count FROM author WHERE subscribed=1').all().map((a) => [a.id, a]));
    const prevScan = Date.parse(this.meta('last_scan') || '') || 0;
    const newBy = new Map();
    if (prevScan) for (const w of works) if ((w.created_at || 0) > prevScan) newBy.set(w.author_id, (newBy.get(w.author_id) || 0) + 1);
    // 抖音置顶与作者手动置顶同样不能被重扫清掉
    const tops = db.prepare("SELECT douyin_id FROM work WHERE dy_top=1 AND douyin_id<>''").all().map((r) => r.douyin_id);
    const pins = db.prepare('SELECT id,pin_at FROM work WHERE pin_at>0').all();
    // 抖音真实发布时间/置顶一样要跨重扫保留
    const dates = db.prepare('SELECT id,dy_create_time FROM work WHERE dy_create_time>0').all();
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec("INSERT INTO work_fts(work_fts) VALUES('delete-all')");
      db.exec('DELETE FROM work_image; DELETE FROM work; DELETE FROM mix; DELETE FROM author;');
      const insA = db.prepare(`INSERT INTO author(id,name,dir_rel,avatar_path,uid,douyin_id,signature,work_count,like_count,follower_count,following_count,sec_uid,avatar_url,dy_work_count,last_aweme_id,last_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const a of authors) insA.run(a.id, a.name, a.dir_rel, a.avatar_path, a.uid, a.douyin_id, a.signature, 0, a.like_count, a.follower_count, a.following_count, a.sec_uid, a.avatar_url, a.dy_work_count, a.last_aweme_id, a.last_at);

      const insW = db.prepare(`INSERT INTO work(id,author_id,author_name,douyin_id,kind,title,filename,rel_path,abs_path,size,mtime,duration_ms,width,height,cover_path,mix_id,year,quarter,created_at,status)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      const counts = new Map();
      for (const w of works) {
        insW.run(w.id, w.author_id, w.author_name, w.douyin_id, w.kind, w.title, w.filename, w.rel_path, w.abs_path, w.size, w.mtime, w.duration_ms, w.width, w.height, w.cover_path, w.mix_id, w.year, w.quarter, w.created_at, w.status);
        counts.set(w.author_id, (counts.get(w.author_id) || 0) + 1);
      }
      const updA = db.prepare('UPDATE author SET work_count=? WHERE id=?');
      for (const [id, n] of counts) updA.run(n, id);
      const subA = db.prepare('UPDATE author SET subscribed=1, dy_new_count=? WHERE id=?');
      for (const [id, a] of subs) if (counts.has(id)) subA.run((a.dy_new_count || 0) + (newBy.get(id) || 0), id);
      if (pins.length) {
        const setPin = db.prepare('UPDATE work SET pin_at=? WHERE id=?');
        for (const p of pins) setPin.run(p.pin_at, p.id);
      }
      if (tops.length) {
        const setTop = db.prepare('UPDATE work SET dy_top=1 WHERE douyin_id=?');
        for (const t of tops) setTop.run(t);
      }
      if (dates.length) {
        const setDate = db.prepare('UPDATE work SET dy_create_time=? WHERE id=?');
        for (const d of dates) setDate.run(d.dy_create_time, d.id);
      }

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
    const order = authorId
      ? `(w.pin_at>0 OR w.dy_top=1) DESC, w.pin_at DESC, COALESCE(NULLIF(w.dy_create_time,0),w.created_at) ${sort === 'old' ? 'ASC' : 'DESC'}, w.id`
      : (sort === 'old' ? 'COALESCE(NULLIF(w.dy_create_time,0),w.created_at) ASC, w.id' : 'COALESCE(NULLIF(w.dy_create_time,0),w.created_at) DESC, w.id');
    const rows = this.db.prepare(`SELECT w.* FROM work w WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...args, limit, offset);
    return rows.map((w) => ({ ...mapWork(w), pinned: !!(w.dy_top || w.pin_at > 0), dyTop: !!w.dy_top, userPin: !!w.pin_at }));
  }

  listFeatured(limit = 40, offset = 0) {
    const rows = this.db.prepare(`
      WITH ranked AS (
        SELECT w.*, ROW_NUMBER() OVER (PARTITION BY w.author_id ORDER BY COALESCE(NULLIF(w.dy_create_time,0),w.created_at) DESC) rn
        FROM work w WHERE w.status='ok'
      )
      SELECT * FROM ranked WHERE rn<=4 ORDER BY COALESCE(NULLIF(dy_create_time,0),created_at) DESC LIMIT ? OFFSET ?`).all(limit, offset);
    return rows.map(mapWork);
  }

  // 首页信息流：每次进入重新洗牌。没展示过的优先，24h 内展示过的、看过（尤其看完的）降权
  startFeed({ mode = 'home', kind = null, limit = 60 } = {}) {
    const wt = `(CASE WHEN h.finished=1 THEN 0.10
                      WHEN h.work_id IS NOT NULL AND h.updated_at > ? THEN 0.45
                      WHEN h.work_id IS NOT NULL THEN 0.9 ELSE 1 END)
                * (CASE WHEN w.shown_count IS NULL OR w.shown_count=0 THEN 1.0
                        WHEN w.shown_at > ? THEN 0.35 ELSE 0.8 END)`;
    const now = Date.now();
    const args = [now - 72 * 3600 * 1000, now - 24 * 3600 * 1000];
    let sql;
    if (mode === 'featured') {
      sql = `WITH ranked AS (SELECT w.*, ROW_NUMBER() OVER (PARTITION BY w.author_id ORDER BY COALESCE(NULLIF(w.dy_create_time,0),w.created_at) DESC) rn
        FROM work w WHERE w.status='ok'${kind ? ' AND w.kind=?' : ''})
        SELECT w.id AS id, ${wt} AS wt FROM ranked w LEFT JOIN watch h ON h.work_id=w.id WHERE w.rn<=4`;
      if (kind) args.push(kind);
    } else {
      sql = `SELECT w.id AS id, ${wt} AS wt FROM work w LEFT JOIN watch h ON h.work_id=w.id
        WHERE w.status='ok'${kind ? ' AND w.kind=?' : ''}`;
      if (kind) args.push(kind);
    }
    const rows = this.db.prepare(sql).all(...args);
    const keyed = rows.map((r) => [Math.pow(Math.random(), 1 / Math.max(r.wt, 0.001)), r.id]);
    keyed.sort((a, b) => b[0] - a[0]);
    const feedId = 'f' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    this.feeds.set(feedId, { ids: keyed.map((k) => k[1]), at: now });
    for (const [k, v] of this.feeds) if (this.feeds.size > 6 || now - v.at > 900000) this.feeds.delete(k);
    return { feedId, total: rows.length, items: this.feedPage(feedId, 0, limit) };
  }

  feedPage(feedId, offset = 0, limit = 60) {
    const f = this.feeds.get(feedId);
    if (!f) return [];
    const ids = f.ids.slice(offset, offset + limit);
    if (!ids.length) return [];
    const rows = this.db.prepare(`SELECT * FROM work WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
    const byId = new Map(rows.map((r) => [r.id, r]));
    this.db.prepare(`UPDATE work SET shown_at=?, shown_count=COALESCE(shown_count,0)+1
      WHERE id IN (${ids.map(() => '?').join(',')})`).run(Date.now(), ...ids);
    return ids.map((i) => byId.get(i)).filter(Boolean).map(mapWork);
  }

  getWork(id) {
    const row = this.db.prepare('SELECT * FROM work WHERE id=?').get(id);
    if (!row) return null;
    const work = mapWork(row);
    work.dyTop = !!row.dy_top;
    work.userPin = !!row.pin_at;
    work.pinned = !!(row.dy_top || row.pin_at);
    work.images = this.db.prepare('SELECT idx,abs_path FROM work_image WHERE work_id=? ORDER BY idx').all(id);
    return work;
  }

  listAuthors({ offset = 0, limit = 80 } = {}) {
    return this.db.prepare('SELECT * FROM author ORDER BY last_at DESC LIMIT ? OFFSET ?').all(limit, offset).map(mapAuthor);
  }

  getAuthor(id) {
    const a = this.db.prepare('SELECT * FROM author WHERE id=?').get(id);
    if (!a) return null;
    return {
      ...mapAuthor(a),
      pinCount: this.db.prepare("SELECT COUNT(*) c FROM work WHERE author_id=? AND status='ok' AND (pin_at>0 OR dy_top=1)").get(id).c,
      userPinCount: this.db.prepare('SELECT COUNT(*) c FROM work WHERE author_id=? AND status=\'ok\' AND pin_at>0').get(id).c,
      pins: this.db.prepare(`SELECT w.* FROM work w
        WHERE w.author_id=? AND w.status='ok' AND (w.pin_at>0 OR w.dy_top=1)
        ORDER BY w.pin_at DESC, w.dy_top DESC, COALESCE(NULLIF(w.dy_create_time,0),w.created_at) DESC LIMIT 12`)
        .all(id)
        .map((w) => ({ ...mapWork(w), pinned: true, userPin: !!w.pin_at })),
      mixes: this.db.prepare('SELECT * FROM mix WHERE author_id=? ORDER BY item_count DESC').all(id).map((m) => ({
        id: m.id, authorId: m.author_id, title: m.title, itemCount: m.item_count, cover: m.cover_path
      }))
    };
  }

  // 本地置顶：每位作者最多 10 条，on=false 取消
  setAuthorPin(authorId, workId, on) {
    const w = this.db.prepare('SELECT id,author_id,pin_at FROM work WHERE id=?').get(workId);
    if (!w || w.author_id !== authorId) return { ok: false, msg: '作品不属于该作者' };
    const count = this.db.prepare('SELECT COUNT(*) c FROM work WHERE author_id=? AND pin_at>0').get(authorId).c;
    const want = on === undefined ? !w.pin_at : !!on;
    if (want && !w.pin_at && count >= 10) return { ok: false, msg: '每位作者最多置顶 10 条' };
    this.db.prepare('UPDATE work SET pin_at=? WHERE id=?').run(want ? Date.now() : 0, workId);
    const n = this.db.prepare('SELECT COUNT(*) c FROM work WHERE author_id=? AND pin_at>0').get(authorId).c;
    return { ok: true, pinned: want, count: n };
  }

  // 作者时间线：按月聚合，供右侧时间轴快速跳转（cum 为比该月新的作品数）
  timeline(authorId) {
    const rows = this.db.prepare(`SELECT CAST(strftime('%Y', COALESCE(NULLIF(dy_create_time,0),created_at)/1000,'unixepoch','localtime') AS INTEGER) y,
      CAST(strftime('%m', COALESCE(NULLIF(dy_create_time,0),created_at)/1000,'unixepoch','localtime') AS INTEGER) m, COUNT(*) n,
      SUM(CASE WHEN pin_at>0 OR dy_top=1 THEN 1 ELSE 0 END) pins,
      MAX(COALESCE(NULLIF(dy_create_time,0),created_at)) ts
      FROM work WHERE author_id=? AND status='ok' AND COALESCE(NULLIF(dy_create_time,0),created_at)>0
      GROUP BY y,m ORDER BY y DESC,m DESC`).all(authorId);
    let cum = 0;
    return rows.map((r) => { const out = { year: r.y, month: r.m, n: r.n, pins: r.pins, cum, ts: r.ts }; cum += r.n - r.pins; return out; });
  }

  search(text, { limit = 60, kind = null, authorId = null } = {}) {
    const s = String(text || '').trim();
    if (!s) return { total: 0, items: [], authors: [], collections: [] };
    const like = '%' + s + '%';
    const order = 'COALESCE(NULLIF(w.dy_create_time,0),w.created_at) DESC';
    const scope = authorId ? 'AND w.author_id=?' : '';
    const scArgs = authorId ? [authorId] : [];
    try {
      let rows;
      // 3 字以上走 FTS5 trigram（标题/文案/文件名/作者），短词退化 LIKE，且不再 JOIN 合集避免重复行
      if ([...s].length >= 3) {
        const q = '"' + s.replace(/"/g, '""') + '"';
        rows = this.db.prepare(`SELECT w.* FROM work_fts f JOIN work w ON w.rowid=f.rowid
          WHERE f.work_fts MATCH ? AND w.status='ok' ${kind ? 'AND w.kind=?' : ''} ${scope}
          ORDER BY ${order} LIMIT ?`)
          .all(q, ...(kind ? [kind] : []), ...scArgs, limit);
      } else {
        rows = this.db.prepare(`SELECT w.* FROM work w WHERE w.status='ok'
          AND (w.title LIKE ? OR w.dy_desc LIKE ? OR w.filename LIKE ? OR w.author_name LIKE ?
            OR EXISTS(SELECT 1 FROM collection_item ci JOIN collection c ON c.id=ci.collection_id
                      WHERE ci.work_id=w.id AND c.name LIKE ?))
          ${kind ? 'AND w.kind=?' : ''} ${scope} ORDER BY ${order} LIMIT ?`)
          .all(like, like, like, like, like, ...(kind ? [kind] : []), ...scArgs, limit);
      }
      const authors = authorId ? [] : this.db.prepare('SELECT * FROM author WHERE name LIKE ? OR dy_nickname LIKE ? LIMIT 12')
        .all(like, like).map((a) => ({ id: a.id, name: a.name, dyName: a.dy_nickname || '', avatar: a.avatar_path, workCount: a.work_count }));
      const collections = authorId ? [] : this.db.prepare(`SELECT c.id,c.name,c.kind,(SELECT COUNT(*) FROM collection_item i WHERE i.collection_id=c.id) n
        FROM collection c WHERE c.name LIKE ? LIMIT 12`).all(like)
        .map((c) => ({ id: c.id, name: c.name, kind: c.kind, count: c.n }));
      return { total: rows.length, items: rows.map(mapWork), authors, collections };
    } catch (e) {
      return { total: 0, items: [], error: e.message, authors: [], collections: [] };
    }
  }

  // 把外部文件夹（拖入的目录）里的视频/图集按“子目录=作者”入库
  async importPaths(paths) {
    const out = { authors: 0, works: 0, skipped: 0 };
    const roots = paths.filter((p) => fs.existsSync(p));
    const upsert = this.db.prepare(`INSERT INTO work(id,author_id,author_name,douyin_id,kind,title,filename,rel_path,abs_path,size,mtime,duration_ms,width,height,cover_path,mix_id,year,quarter,created_at,status)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET abs_path=excluded.abs_path,size=excluded.size,mtime=excluded.mtime,title=excluded.title`);
    const upsertA = this.db.prepare(`INSERT INTO author(id,name,dir_rel,avatar_path,uid,douyin_id,signature,work_count,like_count,follower_count,following_count,sec_uid,avatar_url,dy_work_count,last_aweme_id,last_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,last_at=excluded.last_at`);
    const walk = async (dir, depth) => {
      let ents = [];
      try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      const vids = [], imgs = [];
      for (const e of ents) if (e.isFile()) {
        const ext = path.extname(e.name).toLowerCase();
        if (VIDEO_EXT.has(ext)) vids.push(e.name); else if (IMAGE_EXT.has(ext)) imgs.push(e.name);
      }
      if (vids.length || imgs.length >= 2) {
        const authorName = path.basename(dir) || '导入';
        const aid = idOf('author:' + authorName);
        const st = await fsp.stat(dir).catch(() => ({ mtimeMs: Date.now() }));
        upsertA.run(aid, authorName, path.basename(dir), null, '', '', '', 0, 0, 0, 0, '', '', 0, '', st.mtimeMs || Date.now());
        out.authors++;
        if (vids.length) {
          const name = vids[0];
          const w = await fsp.stat(path.join(dir, name)).catch(() => ({ size: 0, mtimeMs: Date.now() }));
          upsert.run(idOf('import:' + dir + '/' + name), aid, authorName, '', 'video', cleanTitle(path.basename(dir)), name, name,
            path.join(dir, name), w.size || 0, w.mtimeMs || Date.now(), 0, 0, 0, null, null, 0, 0, w.mtimeMs || Date.now(), 'ok');
          out.works++;
        }
        if (imgs.length >= 2) {
          const name = imgs[0];
          const w = await fsp.stat(path.join(dir, name)).catch(() => ({ size: 0, mtimeMs: Date.now() }));
          upsert.run(idOf('import:' + dir + '/' + name), aid, authorName, '', 'album', cleanTitle(path.basename(dir)), name, name,
            path.join(dir, name), 0, w.mtimeMs || Date.now(), 0, 0, 0, null, null, 0, 0, w.mtimeMs || Date.now(), 'ok');
          out.works++;
        }
      }
      if (depth < 3) for (const e of ents) if (e.isDirectory()) await walk(path.join(dir, e.name), depth + 1);
    };
    for (const p of roots) {
      const st = await fsp.stat(p).catch(() => null);
      if (!st) { out.skipped++; continue; }
      if (st.isDirectory()) await walk(p, 0);
      else {
        const dir = path.dirname(p);
        await walk(dir, 0);
      }
    }
    try { this.db.exec("INSERT INTO work_fts(work_fts) VALUES('rebuild')"); } catch { }
    return out;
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

  async ensureThumb(workId) {
    const row = this.db.prepare('SELECT id,kind,abs_path,cover_path,cover_from,dy_cover_url,douyin_id,dy_checked FROM work WHERE id=?').get(workId);
    if (!row) return null;
    if (row.cover_path && fs.existsSync(row.cover_path) && row.cover_from === 'dy') return row.cover_path;
    if (row.kind === 'album') {
      this.db.prepare('UPDATE work SET cover_path=?,cover_from=? WHERE id=?').run(row.abs_path, 'album', workId);
      return row.abs_path;
    }
    const out = path.join(this.thumbDir, workId + '.jpg');
    // 抖音原封面优先；没有就详情接口补一次，失败才退回视频抽帧
    let coverUrl = row.dy_cover_url;
    if (!coverUrl && row.douyin_id && !row.dy_checked) {
      const detail = await this.fetchDetail(row.douyin_id);
      if (detail) coverUrl = detail.coverUrl;
      this.db.prepare('UPDATE work SET dy_checked=? WHERE id=?').run(1, workId);
    }
    if (coverUrl && await this.download(coverUrl, out)) {
      this.db.prepare('UPDATE work SET cover_path=?,cover_from=?,dy_cover_url=? WHERE id=?').run(out, 'dy', coverUrl, workId);
      return out;
    }
    // 旧版抓帧（固定第 1 秒）视为过期，重抓
    if (fs.existsSync(out) && row.cover_from === 'auto') {
      this.db.prepare('UPDATE work SET cover_path=?,cover_from=? WHERE id=?').run(out, 'auto', workId);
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

  // 单条作品详情补数据（封面/文案/互动数/SEC_UID），结果落库
  async fetchDetail(awemeId) {
    try {
      const dy = require('./douyin').default;
      const d = await dy.detail(awemeId);
      if (!d) return null;
      this.db.prepare(`UPDATE work SET dy_desc=CASE WHEN length(?)>0 THEN ? ELSE dy_desc END,
        dy_likes=?, dy_comments=?, dy_collects=?, dy_shares=?, dy_plays=?, dy_cover_url=?, dy_duration_ms=?, dy_synced_at=?
        WHERE douyin_id=?`)
        .run(d.desc, d.desc, d.likes, d.comments, d.collects, d.shares, d.plays, d.coverUrl || '', d.durationMs || 0, Date.now(), awemeId);
      if (d.secUid) {
        this.db.prepare("UPDATE author SET sec_uid=?, dy_nickname=CASE WHEN length(?)>0 THEN ? ELSE dy_nickname END WHERE id=(SELECT author_id FROM work WHERE douyin_id=? LIMIT 1)")
          .run(d.secUid, d.nickname, d.nickname, awemeId);
      }
      try {
        const { BrowserWindow } = require('electron');
        for (const w of BrowserWindow.getAllWindows()) {
          if (!w.isDestroyed()) w.webContents.send('work:dy', { awemeId, likes: d.likes, desc: d.desc });
        }
      } catch { }
      return d;
    } catch { return null; }
  }

  async download(url, out) {
    const net = electronNet();
    if (!net) return false;
    try {
      const res = await net.fetch(url, {
        headers: { 'User-Agent': UA, Referer: 'https://www.douyin.com/' },
        signal: AbortSignal.timeout(20000)
      });
      if (!res.ok) return false;
      const buf = Buffer.from(await res.arrayBuffer());
      if (!buf.length) return false;
      fs.writeFileSync(out, buf);
      return true;
    } catch { return false; }
  }

  // 没写进库的图集，抖音 id 就在文件夹名里（"图集<awemeId>"）
  dyIdOf(row) {
    if (row.douyin_id) return row.douyin_id;
    const m = String(path.basename(path.dirname(row.abs_path))).match(/\d{15,}/);
    return m ? m[0] : '';
  }

  musicFile(row) {
    const dir = path.dirname(row.abs_path);
    return path.join(dir, 'bgm_' + (this.dyIdOf(row) || row.id) + '.mp3');
  }

  // 图集背景音乐：从图文页 SSR 里取 mp3，存到图集目录里，之后离线也能响
  async albumMusic(workId) {
    const row = this.db.prepare('SELECT id,kind,abs_path,douyin_id,music_path,music_title,music_author,music_duration_ms FROM work WHERE id=?').get(workId);
    if (!row || row.kind !== 'album') return null;
    if (row.music_path && fs.existsSync(row.music_path)) {
      return { file: row.music_path, title: row.music_title || '', author: row.music_author || '', durationMs: row.music_duration_ms || 0 };
    }
    if (!row.douyin_id) { row.douyin_id = this.dyIdOf(row); if (row.douyin_id) this.db.prepare('UPDATE work SET douyin_id=? WHERE id=?').run(row.douyin_id, row.id); }
    if (!row.douyin_id) return null;
    const res = await require('./douyin').default.noteMusic(row.douyin_id).catch(() => null);
    if (!res || !res.mu) {
      this.markMusic(row.id, res && res.gone ? 'gone' : res && res.nopay ? 'nopay' : 'fail');
      return null;
    }
    const out = this.musicFile(row);
    if (!isInside(SOURCE_ROOT, out) || !await this.download(res.mu, out)) { this.markMusic(row.id, 'fail'); return null; }
    this.db.prepare(`UPDATE work SET music_path=?, music_title=?, music_author=?, music_duration_ms=?,
      music_at=?, music_state='ok' WHERE id=?`)
      .run(out, res.title || '', '', 0, Date.now(), row.id);
    return { file: out, title: res.title || '', author: '', durationMs: 0 };
  }

  markMusic(rowId, state) {
    this.db.prepare('UPDATE work SET music_state=?, music_at=? WHERE id=?').run(state, Date.now(), rowId);
  }

  // 手动给图集指定本地音频（复制进 data/music，避免原文件被移动后失效）
  setMusicFile(workId, srcFile) {
    const row = this.db.prepare('SELECT id,kind FROM work WHERE id=?').get(workId);
    if (!row || !srcFile || !fs.existsSync(srcFile)) return { ok: false, msg: '文件不存在' };
    const dir = path.join(this.dataDir, 'music');
    fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, workId + path.extname(srcFile).toLowerCase());
    fs.copyFileSync(srcFile, out);
    this.db.prepare(`UPDATE work SET music_path=?, music_title=?, music_author='本地', music_at=?, music_state='ok' WHERE id=?`)
      .run(out, path.basename(srcFile, path.extname(srcFile)), Date.now(), workId);
    return { ok: true, file: out, title: path.basename(srcFile) };
  }

  // 图文背景音乐：aweme/detail 被签名校验拦了，改走图文页 HTML 里的 SSR 音乐路径，
  // 单条约 0.8s，先把已有音乐状态为空的图集补齐
  async collectAlbumMusic(onProgress) {
    const dy = require('./douyin').default;
    const rows = this.db.prepare(`SELECT id, abs_path, douyin_id FROM work
      WHERE kind='album' AND (music_state IS NULL OR music_state='fail')`).all();
    const total = rows.length;
    let done = 0, ok = 0, fail = 0, shells = 0;
    for (const r of rows) {
      if (!r.douyin_id) {
        r.douyin_id = this.dyIdOf(r);
        if (r.douyin_id) this.db.prepare('UPDATE work SET douyin_id=? WHERE id=?').run(r.douyin_id, r.id);
      }
      if (!r.douyin_id) { this.markMusic(r.id, 'noid'); continue; }
      done++;
      const res = await Promise.race([
        dy.noteMusic(r.douyin_id).catch(() => null),
        new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 25000))
      ]);
      if (!res || !res.mu) {
        this.markMusic(r.id, res && res.gone ? 'gone' : res && res.nopay ? 'nopay' : 'fail');
        fail++;
        // 返回的只是几百 KB 的页面空壳，说明被限速了，歇一会儿再重建页面
        if (res && res.len && res.len < 300000) {
          if (++shells >= 3) { shells = 0; await dy.resetSession().catch(() => { }); }
        }
      } else {
        shells = 0;
        const out = this.musicFile(r);
        if (isInside(SOURCE_ROOT, out) && await this.download(res.mu, out)) {
          this.db.prepare(`UPDATE work SET music_path=?, music_title=?, music_duration_ms=?, music_at=?,
            music_state='ok' WHERE id=?`).run(out, res.title || '', 0, Date.now(), r.id);
          ok++;
        } else { this.markMusic(r.id, 'fail'); fail++; }
      }
      if (onProgress && (done % 20 === 0 || done === total)) onProgress({ done, total, ok, fail });
    }
    return { total, ok, fail };
  }

  async ensureAvatar(authorId) {
    const row = this.db.prepare('SELECT id,avatar_path,avatar_url,sec_uid FROM author WHERE id=?').get(authorId);
    if (!row) return null;
    if (row.avatar_path && fs.existsSync(row.avatar_path)) return row.avatar_path;
    let url = row.avatar_url;
    if (!url && row.sec_uid) {
      const p = await require('./douyin').default.profile(row.sec_uid).catch(() => null);
      if (p) {
        url = p.avatar || '';
        if (url) this.db.prepare('UPDATE author SET avatar_url=? WHERE id=?').run(url, authorId);
        if (p.signature || p.douyinId) this.db.prepare(`UPDATE author SET
          dy_signature=CASE WHEN length(?)>0 THEN ? ELSE dy_signature END,
          douyin_id=CASE WHEN length(douyin_id)>0 THEN douyin_id ELSE ? END WHERE id=?`)
          .run(p.signature || '', p.signature || '', p.douyinId || '', authorId);
      }
    }
    if (!url) return null;
    const out = path.join(this.avatarDir, authorId + '.jpg');
    if (fs.existsSync(out) || await this.download(url, out)) {
      this.db.prepare('UPDATE author SET avatar_path=? WHERE id=?').run(out, authorId);
      return out;
    }
    return null;
  }

  pumpThumbs() {
    while (this.thumbRunning < 3 && this.thumbQueue.length) {
      const job = this.thumbQueue.shift();
      this.thumbRunning++;
      // thumbnail 滤镜在前 10 秒里挑最具代表性的一帧，避开黑场/转场
      const args = ['-y', '-v', 'error', '-ss', '2', '-t', '10', '-i', job.src, '-map', '0:v:0',
        '-vf', 'thumbnail=100,scale=360:-2', '-frames:v', '1', '-q:v', '4', job.out];
      const retry = ['-y', '-v', 'error', '-i', job.src, '-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', job.out];
      const run = (a, next) => execFile('ffmpeg', a, { timeout: 30000, windowsHide: true }, (err) => {
        if (!err && fs.existsSync(job.out)) return finish(true);
        if (next) return run(next, null);
        finish(false);
      });
      const finish = (ok) => {
        this.thumbRunning--;
        this.thumbWaiters.delete(job.workId);
        if (ok) {
          try { this.db.prepare('UPDATE work SET cover_path=?,cover_from=? WHERE id=?').run(job.out, 'auto', job.workId); } catch { }
          job.resolve(job.out);
        } else {
          job.resolve(null);
        }
        this.pumpThumbs();
      };
      run(args, retry);
    }
  }

  // 老库回填作者资料（作者信息.txt 里的 SEC_UID / 头像地址 / 抖音作品数）
  async backfillAuthors() {
    const rows = this.db.prepare("SELECT id,dir_rel,sec_uid,avatar_url,avatar_path FROM author WHERE sec_uid IS NULL OR sec_uid='' OR avatar_url IS NULL OR avatar_path IS NULL").all();
    let n = 0;
    for (const a of rows) {
      const dir = path.join(SOURCE_ROOT, a.dir_rel);
      const info = await this.readAuthorInfo(path.join(dir, '作者信息.txt'));
      const avatar = a.avatar_path || await this.pickFile(dir, ['作者头像.jpg', '作者头像.png', 'avatar.jpg']);
      if (!Object.keys(info).length) continue;
      this.db.prepare(`UPDATE author SET sec_uid=?, avatar_url=?, dy_work_count=?, last_aweme_id=?, avatar_path=?,
        signature=CASE WHEN length(signature)>0 THEN signature ELSE ? END WHERE id=?`)
        .run(info['作者SEC_UID'] || a.sec_uid || '', info['头像地址'] || a.avatar_url || '',
          Number(info['作品数'] || 0), info['最后作品ID'] || '', avatar, info['签名'] || '', a.id);
      n++;
    }
    if (n) this.meta('author_backfill', new Date().toISOString());
    return n;
  }

  authorsForSync() {
    return this.db.prepare('SELECT id,name,sec_uid FROM author ORDER BY last_at DESC').all();
  }

  // 拉一位作者的抖音资料 + 最近若干页作品，并回填到本地同名作品上
  async syncAuthor(authorId, dy, pages = 2) {
    const a = this.db.prepare('SELECT id,name,sec_uid,avatar_url FROM author WHERE id=?').get(authorId);
    if (!a) return { skipped: 'no-author' };
    const out = { author: 0, works: 0 };
    let sec = a.sec_uid;
    // 没有 SEC_UID 的作者：拿最近几条作品 id 逐条反查（私密作品会空，最多试 5 条）
    if (!sec) {
      const cands = this.db.prepare("SELECT douyin_id FROM work WHERE author_id=? AND douyin_id<>'' ORDER BY mtime DESC LIMIT 5").all(authorId);
      for (const lw of cands) {
        const d = await dy.detail(lw.douyin_id).catch(() => null);
        if (d && d.secUid) {
          sec = d.secUid;
          this.db.prepare(`UPDATE author SET sec_uid=?,
            dy_nickname=CASE WHEN length(?)>0 THEN ? ELSE dy_nickname END,
            avatar_url=CASE WHEN length(?)>0 THEN ? ELSE avatar_url END WHERE id=?`)
            .run(d.secUid, d.nickname || '', d.nickname || '', d.avatar || '', d.avatar || '', a.id);
          out.author++;
          break;
        }
      }
      if (!sec) return { skipped: 'detail-miss' };
    }
    const p = await dy.profile(sec).catch(() => null);
    if (p) {
      this.db.prepare(`UPDATE author SET dy_nickname=?, dy_signature=?, dy_work_count=?, dy_like_count=?,
        dy_follower_count=?, dy_following_count=?,
        avatar_url=CASE WHEN length(?)>0 THEN ? ELSE avatar_url END, dy_synced_at=?,
        douyin_id=CASE WHEN length(douyin_id)>0 THEN douyin_id ELSE ? END,
        uid=CASE WHEN length(uid)>0 THEN uid ELSE ? END
        WHERE id=?`)
        .run(p.nickname || '', p.signature || '', p.workCount || 0, p.likeCount || 0,
          p.followerCount || 0, p.followingCount || 0, p.avatar || '', p.avatar || '', Date.now(),
          p.douyinId || '', String(p.uid || ''), a.id);
      out.author++;
      await this.ensureAvatar(a.id).catch(() => null);
    }
    let cursor = 0;
    for (let i = 0; i < pages; i++) {
      const page = await dy.posts(sec, cursor).catch(() => null);
      if (!page || !page.items.length) break;
      const upd = this.db.prepare(`UPDATE work SET dy_desc=?, dy_likes=?, dy_comments=?, dy_collects=?,
        dy_shares=?, dy_plays=?, dy_cover_url=?, dy_duration_ms=?, dy_synced_at=?, dy_top=?, dy_create_time=?
        WHERE author_id=? AND douyin_id=?`);
      for (const w of page.items) {
        const r = upd.run(w.desc, w.likes, w.comments, w.collects, w.shares, w.plays,
          w.coverUrl || '', w.durationMs || 0, Date.now(), w.isTop ? 1 : 0, w.createTime || 0, a.id, w.awemeId);
        if (r.changes) out.works += r.changes;
      }
      if (!page.hasMore) break;
      cursor = page.cursor;
    }
    return out;
  }

  // 批量补 SEC_UID：粘一堆主页链接，按抖音昵称自动对号入座
  async setSecBulk(dy, raw) {
    const secs = [...new Set((String(raw || '').match(/MS4w[A-Za-z0-9_-]{20,}/g) || []))];
    if (!secs.length) return { ok: false, error: '没识别到 SEC_UID 链接' };
    const all = this.db.prepare("SELECT id,name,dy_nickname FROM author").all();
    const matched = [], unmatched = [];
    for (const sec of secs) {
      const p = await dy.profile(sec).catch(() => null);
      if (!p) { unmatched.push({ sec: sec.slice(0, 20) + '…', nick: '资料读取失败' }); continue; }
      const n = String(p.nickname || '').trim();
      const a = all.find((x) => x.name === n) || all.find((x) => (x.dy_nickname || '') === n)
        || all.find((x) => x.dy_nickname && n && (x.dy_nickname.includes(n) || n.includes(x.dy_nickname)));
      if (!a) { unmatched.push({ sec: sec.slice(0, 20) + '…', nick: n }); continue; }
      this.db.prepare('UPDATE author SET sec_uid=?, pin_synced_at=NULL WHERE id=?').run(sec, a.id);
      matched.push(a.name);
      await new Promise((r) => setTimeout(r, 1500));
    }
    return { ok: true, matched, unmatched };
  }

  // 手动补 SEC_UID：接受主页链接或纯 SEC_UID，写入后立即只补这一位的置顶
  async setSecAndSync(dy, authorId, raw) {
    const text = String(raw || '').trim();
    const sec = (text.match(/MS4w[A-Za-z0-9_-]{20,}/) || [])[0] || '';
    if (!sec) return { ok: false, error: '没识别到 SEC_UID（主页链接里应有 /user/MS4w... 这段）' };
    this.db.prepare('UPDATE author SET sec_uid=?, pin_synced_at=NULL WHERE id=?').run(sec, authorId);
    return this.syncPins(dy, { delay: 1200, force: true, onlyId: authorId });
  }

  // 只补齐所有作者的置顶标记：每位作者拉第一页作品，按 isTop 重写 dy_top
  // 慢速补齐所有作者置顶：每位作者单独记录失败原因，支持中断续跑
  async syncPins(dy, { delay = 4000, onProgress = () => { }, shouldStop = () => false, force = false, onlyId = null } = {}) {
    const authors = onlyId
      ? this.db.prepare("SELECT id,name,sec_uid,pin_synced_at FROM author WHERE id=?").all(onlyId)
      : this.db.prepare("SELECT id,name,sec_uid,pin_synced_at FROM author ORDER BY (length(coalesce(sec_uid,''))>0) DESC, pin_synced_at IS NOT NULL, name").all();
    const failures = [];
    let done = 0, ok = 0, tops = 0, failed = 0, skipped = 0, blockedStreak = 0, detailBlocked = false, avatars = 0;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const withT = (p, ms = 20000) => Promise.race([
      Promise.resolve(p).catch((e) => ({ __err: e.message })),
      new Promise((r) => setTimeout(() => r({ __timeout: true }), ms)),
    ]);
    for (const a of authors) {
      if (shouldStop()) { failures.push({ name: a.name, reason: '手动停止' }); break; }
      if (a.pin_synced_at && !force) { skipped++; continue; }
      let sec = a.sec_uid;
      let reason = '';
      if (!sec) {
        const lw = this.db.prepare("SELECT douyin_id FROM work WHERE author_id=? AND douyin_id<>'' ORDER BY mtime DESC LIMIT 1").get(a.id);
        if (lw && !detailBlocked) {
          // 用作品详情反查作者 SEC_UID；详情接口被风控时是空返回，连试两条就放弃并记住，后面作者直接走搜索
          const cands = this.db.prepare("SELECT douyin_id FROM work WHERE author_id=? AND douyin_id<>'' ORDER BY mtime DESC LIMIT 5").all(a.id);
          let blank = 0;
          for (const c of cands) {
            const d = await withT(dy.detail(c.douyin_id), 20000);
            if (d && !d.__timeout && !d.__err && d.secUid) { sec = d.secUid; break; }
            if (d && d.__timeout) { reason = '作品详情请求超时'; break; }
            if (!d) { blank++; if (blank >= 2) { detailBlocked = true; break; } }
            await sleep(2000);
          }
          if (sec) this.db.prepare('UPDATE author SET sec_uid=? WHERE id=?').run(sec, a.id);
        }
        if (!sec) {
          // 详情拿不到就走系统浏览器（抖音窗口）按昵称搜作者主页，昵称对不上的一律不采用
          const byName = await withT(dy.secByName(a.name), 30000);
          if (byName && byName.sec) {
            sec = byName.sec;
            this.db.prepare('UPDATE author SET sec_uid=? WHERE id=?').run(sec, a.id);
            onProgress({ done, total: authors.length, ok, failed, tops, name: a.name, reason: '按昵称定位到账号 ' + (byName.nickname || '') });
            await dy.home();   // 搜索页里接口会返回 HTML，先回普通页
          } else if (byName && byName.candidate) {
            reason = '搜到的是「' + byName.candidate + '」，昵称对不上，未采用';
          } else reason = reason || '作品详情和昵称搜索都没定位到账号';
        }
        await sleep(delay);
      }
      let page = null;
      if (sec) {
        const gotPage = await withT(dy.posts(sec, 0), 20000);
        page = gotPage && !gotPage.__timeout && !gotPage.__err ? gotPage : null;
        if (gotPage && gotPage.__timeout) reason = '列表请求超时（20 秒）';
        if (!page || !page.items || !page.items.length) {
          // 签名接口空响应时用页面内无签名兜底
          const gotRaw = await withT(dy.postsRaw(sec, 0), 20000);
          let raw = gotRaw && !gotRaw.__timeout && !gotRaw.__err ? gotRaw : null;
          if (raw && raw.items && raw.items.length) { page = raw; reason = ''; }
          else {
            // 空列表不一定是风控：账号可能已公开作品清零，用资料页核对
            const prof = await withT(dy.profile(sec), 15000);
            if (prof && !prof.__timeout && !prof.__err && prof.workCount === 0) {
              page = { items: [] }; reason = '';
            } else {
              // 命中验证时先冷却 30 秒再试一次，仍空则记为风控
              reason = reason || '作品列表为空（疑似触发验证/风控）';
              await sleep(30000);
              const got2 = await withT(dy.postsRaw(sec, 0), 20000);
              raw = got2 && !got2.__timeout && !got2.__err ? got2 : null;
              if (raw && raw.items && raw.items.length) { page = raw; reason = ''; }
            }
          }
        }
        if (page && page.error) reason = '作品列表请求失败：' + page.error;
      }
      if (page && page.items) {
        this.db.prepare('UPDATE work SET dy_top=0 WHERE author_id=? AND dy_top=1').run(a.id);
        const upd = this.db.prepare('UPDATE work SET dy_top=1 WHERE author_id=? AND douyin_id=?');
        const updDate = this.db.prepare('UPDATE work SET dy_create_time=? WHERE author_id=? AND douyin_id=? AND dy_create_time=0');
        let got = 0;
        for (const w of page.items) {
          if (w.isTop && upd.run(a.id, w.awemeId).changes) { tops++; got++; }
          if (w.createTime) updDate.run(w.createTime, a.id, w.awemeId);
        }
        ok++; blockedStreak = 0;
        this.db.prepare('UPDATE author SET pin_synced_at=? WHERE id=?').run(Date.now(), a.id);
        reason = '';
        if (got) reason = '';
      } else {
        failed++;
        const apiBlocked = /列表为空|请求失败|风控/.test(reason);
        blockedStreak = apiBlocked ? blockedStreak + 1 : 0;
        if (!reason) reason = '未取到作品列表';
        // 连续 3 位作者都被平台拦截就提前结束，等冷却后再续跑
        if (blockedStreak >= 3) {
          failures.push({ name: a.name, reason });
          onProgress({ done: done + 1, total: authors.length, ok, failed, tops, name: a.name, reason, blocked: true });
          break;
        }
      }
      if (reason) failures.push({ name: a.name, reason });
      done++;
      onProgress({ done, total: authors.length, ok, failed, tops, name: a.name, reason });
      await sleep(delay);
    }
    // 收尾：顺手补缺的头像（有 SEC_UID 就能取）
    try {
      const miss = this.db.prepare("SELECT id,name,avatar_path FROM author WHERE sec_uid IS NOT NULL AND sec_uid<>''").all()
        .filter((r) => !r.avatar_path || !fs.existsSync(r.avatar_path));
      for (const r of miss) {
        if (shouldStop()) break;
        const got = await this.ensureAvatar(r.id).catch(() => null);
        if (got) { avatars++; onProgress({ done, total: authors.length, ok, failed, tops, name: r.name, reason: '补头像' }); }
        await sleep(1200);
      }
    } catch { }
    try {
      if (dy.win && !dy.win.isDestroyed() && dy.win.webContents.getURL().includes('/search/')) {
        dy.win.webContents.loadURL('https://www.douyin.com/jingxuan');
      }
    } catch { }
    // 结果落盘，失败原因可回溯
    try {
      fs.writeFileSync(path.join(this.dataDir, 'pins-log.json'), JSON.stringify({
        at: new Date().toISOString(), total: authors.length, ok, failed, tops, skipped, avatars, failures,
      }, null, 2));
    } catch { }
    return { total: authors.length, ok, failed, tops, skipped, avatars, failures, stopped: done < authors.length };
  }

  // ---------- 合集 / 标签 ----------
  listCollections() {
    return this.db.prepare(`SELECT c.id, c.name, c.kind, c.created_at,
      (SELECT COUNT(*) FROM collection_item i WHERE i.collection_id=c.id) n
      FROM collection c ORDER BY c.created_at DESC`).all()
      .map((c) => ({ id: c.id, name: c.name, kind: c.kind || 'collection', count: c.n, at: c.created_at }));
  }

  saveCollection(name, id = null, kind = 'collection') {
    const text = String(name || '').trim();
    if (!text) return null;
    if (id) { this.db.prepare('UPDATE collection SET name=? WHERE id=?').run(text, id); return { id, name: text }; }
    const nid = idOf('col:' + text + Date.now());
    this.db.prepare('INSERT INTO collection(id, name, kind, created_at) VALUES(?,?,?,?)').run(nid, text, kind, Date.now());
    return { id: nid, name: text, kind };
  }

  deleteCollection(id) {
    this.db.prepare('DELETE FROM collection_item WHERE collection_id=?').run(id);
    this.db.prepare('DELETE FROM collection WHERE id=?').run(id);
    return true;
  }

  collectionAdd(colId, workId) {
    this.db.prepare('INSERT INTO collection_item(collection_id, work_id, added_at) VALUES(?,?,?) ON CONFLICT DO NOTHING').run(colId, workId, Date.now());
    return this.db.prepare('SELECT COUNT(*) n FROM collection_item WHERE collection_id=?').get(colId).n;
  }

  collectionRemove(colId, workId) {
    this.db.prepare('DELETE FROM collection_item WHERE collection_id=? AND work_id=?').run(colId, workId);
    return true;
  }

  collectionWorks(colId, offset = 0, limit = 60) {
    const rows = this.db.prepare(`SELECT w.* FROM collection_item i JOIN work w ON w.id=i.work_id
      WHERE i.collection_id=? ORDER BY i.added_at DESC LIMIT ? OFFSET ?`).all(colId, limit, offset);
    return rows.map(mapWork);
  }

  collectionsOfWork(workId) {
    return this.db.prepare(`SELECT c.id, c.name FROM collection_item i JOIN collection c ON c.id=i.collection_id
      WHERE i.work_id=?`).all(workId);
  }

  // ---------- 订阅 ----------
  toggleSubscribe(authorId) {
    const a = this.db.prepare('SELECT subscribed FROM author WHERE id=?').get(authorId);
    const v = a && a.subscribed ? 0 : 1;
    this.db.prepare('UPDATE author SET subscribed=?, dy_new_count=? WHERE id=?').run(v, 0, authorId);
    return !!v;
  }

  clearUpdates() {
    this.db.prepare('UPDATE author SET dy_new_count=0').run();
    return true;
  }

  subscribedUpdates() {
    return this.db.prepare(`SELECT id,name,dy_new_count FROM author WHERE subscribed=1 AND dy_new_count>0 ORDER BY dy_new_count DESC`).all();
  }

  // ---------- 统计 ----------
  statsOverview() {
    const watch_rows = this.db.prepare('SELECT work_id, dur_ms, finished FROM watch').all();
    const days = this.db.prepare(`SELECT CAST(updated_at/86400000 AS INTEGER) d, COUNT(*) n,
      COALESCE(SUM(dur_ms),0) ms FROM watch WHERE updated_at>0 GROUP BY d ORDER BY d DESC LIMIT 14`).all();
    const top = this.db.prepare(`SELECT w.author_name a, COUNT(*) n, AVG(w.dy_likes) likes
      FROM watch h JOIN work w ON w.id=h.work_id GROUP BY a ORDER BY n DESC LIMIT 10`).all();
    const kinds = this.db.prepare(`SELECT w.kind k, COUNT(*) n FROM watch h JOIN work w ON w.id=h.work_id GROUP BY k`).all();
    const tot = watch_rows.length;
    return {
      watched: tot,
      finished: watch_rows.filter((r) => r.finished).length,
      totalMs: watch_rows.reduce((s, r) => s + (r.dur_ms || 0), 0),
      days: days.map((d) => ({ day: d.d * 86400000, n: d.n, ms: d.ms })),
      topAuthors: top.map((t) => ({ name: t.a, n: t.n, likes: Math.round(t.likes || 0) })),
      kinds: kinds.reduce((o, k) => { o[k.k] = k.n; return o; }, {})
    };
  }

  // ---------- 导出 ----------
  exportRows(kind) {
    if (kind === 'authors') {
      return this.db.prepare('SELECT name, work_count, follower_count, sec_uid, dy_nickname FROM author ORDER BY last_at DESC').all();
    }
    if (kind === 'watch') {
      return this.db.prepare(`SELECT w.author_name, w.title, w.kind, h.pos_ms, h.dur_ms, h.finished, h.updated_at
        FROM watch h JOIN work w ON w.id=h.work_id ORDER BY h.updated_at DESC`).all();
    }
    return this.db.prepare(`SELECT author_name, kind, title, filename, douyin_id, size, created_at, dy_likes,
      dy_desc FROM work WHERE status='ok' ORDER BY created_at DESC`).all();
  }

  // ---------- 缩略图预热 ----------
  thumbPending(limit = 300) {
    return this.db.prepare(`SELECT id FROM work WHERE kind='video' AND status='ok'
      AND (cover_path IS NULL OR cover_path='') LIMIT ?`).all(limit).map((r) => r.id);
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

function mapAuthor(a) {
  return {
    id: a.id, name: a.name, localName: a.name, dyName: a.dy_nickname || '', avatar: a.avatar_path,
    uid: a.uid, douyin_id: a.douyin_id, secUid: a.sec_uid, signature: a.dy_signature || a.signature,
    workCount: a.work_count, likeCount: a.like_count, followerCount: a.follower_count, followingCount: a.following_count,
    dyWorkCount: a.dy_work_count, dyLikeCount: a.dy_like_count, dyFollowerCount: a.dy_follower_count,
    dyFollowingCount: a.dy_following_count, avatarUrl: a.avatar_url, syncedAt: a.dy_synced_at, lastAt: a.last_at,
    subscribed: !!a.subscribed, dyNewCount: a.dy_new_count || 0
  };
}

function mapWork(w) {
  return {
    id: w.id, authorId: w.author_id, author: w.author_name, douyinId: w.douyin_id,
    kind: w.kind, title: w.title, desc: w.dy_desc || '', dyId: w.douyin_id,
    filename: w.filename, relPath: w.rel_path, absPath: w.abs_path,
    size: w.size, mtime: w.mtime, durationMs: w.duration_ms || w.dy_duration_ms || 0, width: w.width, height: w.height,
    likes: w.dy_likes || 0, commentsCount: w.dy_comments || 0, collects: w.dy_collects || 0,
    shares: w.dy_shares || 0, plays: w.dy_plays || 0, syncedAt: w.dy_synced_at,
    mixId: w.mix_id, year: w.year, quarter: w.quarter,
    createdAt: w.dy_create_time || w.created_at,
    dyCreatedAt: w.dy_create_time || 0, fileCreatedAt: w.created_at,
    cover: 'idy://thumb/' + w.id, media: 'idy://media/' + w.id
  };
}

module.exports = { Library, SOURCE_ROOT };
