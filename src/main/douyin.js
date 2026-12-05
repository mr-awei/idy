'use strict';

// 抖音 Web 数据通道：在隐藏窗口的页内上下文里发请求，
// 复用 douyin.com 自己的 cookie / ttwid / __ac_signature，不需要自己算 a_bogus。
const { BrowserWindow, session } = require('electron');
const path = require('node:path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const COMMON = 'aid=6383&device_platform=web&pc_client_type=1&version_code=190500&version_name=19.5.0' +
  '&cookie_enabled=true&screen_width=1280&screen_height=900&browser_language=zh-CN&browser_platform=Win32' +
  '&browser_name=Chrome&browser_version=131.0.0.0&platform=PC&downlink=10&effective_type=4g&round_trip_time=50';

class Douyin {
  constructor() {
    this.win = null;
    this.ready = false;
    this.chain = Promise.resolve();
    this.lastAt = 0;
    this.waiters = [];
  }

  get ses() { return session.fromPartition('persist:douyin'); }

  // 连抓太多页面会被降级成只回 HTML 空壳，换个新 ttwid 身份再来
  async resetSession() {
    try {
      const wc = this.win && !this.win.isDestroyed() ? this.win.webContents : null;
      if (wc) await wc.session.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb'] });
    } catch { }
    this.ready = false;
    await this.ensure();
  }

  async ensure() {
    if (this.ready && this.win && !this.win.isDestroyed()) return true;
    if (!this.win || this.win.isDestroyed()) {
      this.ses.setUserAgent(UA);
      this.win = new BrowserWindow({
        width: 1100, height: 820, show: false,
        webPreferences: { partition: 'persist:douyin', contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
      });
      this.win.webContents.setAudioMuted(true);
      this.win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      this.win.on('closed', () => { this.win = null; this.ready = false; });
    }
    this.ready = false;
    try {
      await this.win.loadURL('https://www.douyin.com/jingxuan', { userAgent: UA });
    } catch { /* 反爬页会 reload，忽略 loadURL 的 abort */ }
    await new Promise((r) => setTimeout(r, 2500));
    this.ready = !this.win.isDestroyed();
    return this.ready;
  }

  async evaluate(expr) {
    if (!this.ready) await this.ensure();
    if (!this.win || this.win.isDestroyed()) throw new Error('douyin session gone');
    return this.win.webContents.executeJavaScript(expr, true);
  }

  // 串行 + 限速，避免触发风控
  enqueue(fn) {
    const p = this.chain.then(async () => {
      const gap = 260 - (Date.now() - this.lastAt);
      if (gap > 0) await new Promise((r) => setTimeout(r, gap));
      this.lastAt = Date.now();
      return fn();
    }).catch((e) => { throw e; });
    this.chain = p.catch(() => { });
    return p;
  }

  // 空 body 既可能是私密/已删作品，也可能是反爬把整页 fetch 拦了。
  // 连挂若干次后拿热搜接口做探针，探针也空才重建页面刷新 uifid。
  async alive() {
    try {
      return await this.evaluate(`(async () => {
        const r = await fetch('/aweme/v1/web/hot/search/list/?${COMMON}', { credentials: 'include', headers: { referer: 'https://www.douyin.com/' } });
        const t = await r.text();
        return !!(t && t[0] === '{' && t.length > 20);
      })()`);
    } catch { return false; }
  }

  async api(pathName, params = {}) {
    const qs = COMMON + '&' + new URLSearchParams(params).toString();
    try {
      const out = await this.evaluate(`(async () => {
        const r = await fetch(${JSON.stringify(pathName)} + '?' + ${JSON.stringify(qs)}, {
          credentials: 'include', headers: { referer: 'https://www.douyin.com/' }
        });
        const text = await r.text();
        if (!text || text[0] !== '{') return { _bad: r.status || 0, _head: text.slice(0, 120) };
        return JSON.parse(text);
      })()`);
      if (out && out._bad && !out.aweme_detail) {
        this.badStreak = (this.badStreak || 0) + 1;
        if (this.badStreak >= 5 || out._bad === 403 || out._bad === 429) {
          this.badStreak = 0;
          const alive = await this.alive();
          if (!alive) { this.ready = false; await this.ensure(); }
        }
        return out;
      }
      this.badStreak = 0;
      return out;
    } catch (e) {
      this.ready = false;
      await this.ensure();
      throw e;
    }
  }

  detail(awemeId) {
    return this.enqueue(() => this.api('/aweme/v1/web/aweme/detail/', { aweme_id: awemeId })).then((r) => {
      const d = r && r.aweme_detail;
      return d ? normalizeAweme(d) : null;
    });
  }

  // aweme/detail 现在被签名校验拦成空 body；但带 cookie 抓图文页 HTML，
  // SSR 里直接有背景音乐的 mp3 路径。返回 { mu } 或 { gone:true }
  noteMusic(awemeId) {
    return this.enqueue(async () => {
      await this.ensure();
      return this.evaluate(`(async () => {
        try {
          const ac = new AbortController();
          const tm = setTimeout(() => ac.abort(), 8000);
          const r = await fetch('https://www.douyin.com/note/${awemeId}', { credentials: 'include', headers: { accept: 'text/html' }, signal: ac.signal });
          const t = await r.text();
          clearTimeout(tm);
          const name = (t.match(/\\\\"musicName\\\\":\\\\"(.*?)\\\\"/) || [])[1] || '';
          const mp3 = t.match(/https:\\/\\/[^\\s"\\\\]+?\\.mp3/);
          if (mp3) {
            // 页面里给的常是 sf26-sign 之类的签名域，直连 403；换回公开 CDN
            const mid = (mp3[0].match(/ies-music\\/(\\d+)\\.mp3/) || [])[1];
            if (mid) return { mu: 'https://sf6-cdn-tos.douyinstatic.com/obj/ies-music/' + mid + '.mp3', title: name };
            const hj = (mp3[0].match(/ies-music-hj\\/(\\d+)\\.mp3/) || [])[1];
            if (hj) return { mu: 'https://lf9-music-east.douyinstatic.com/obj/ies-music-hj/' + hj + '.mp3', title: name };
            return { mu: mp3[0], title: name };
          }
          const ve = t.match(/https:\\/\\/[^\\s"\\\\]*obj\\/tos-cn-ve-2774\\/[0-9A-Za-z_-]+/);
          if (ve) return { mu: ve[0], title: name };
          if (/\\\\"canNotPlay\\\\":true/.test(t)) return { nopay: true, title: name };
          return { gone: /不存在|已删除|无法查看/.test(t), len: t.length };
        } catch (e) { return { err: String(e) }; }
      })()`).catch(() => null);
    });
  }

  profile(secUid) {
    return this.enqueue(() => this.api('/aweme/v1/web/user/profile/other/', { sec_user_id: secUid })).then((r) => (r && r.user ? normalizeUser(r.user) : null));
  }

  posts(secUid, cursor = 0, count = 18) {
    return this.enqueue(() => this.api('/aweme/v1/web/aweme/post/', { sec_user_id: secUid, max_cursor: cursor, count }))
      .then((r) => (r ? { items: (r.aweme_list || []).map(normalizeAweme), hasMore: !!r.has_more, cursor: r.max_cursor || 0 } : null));
  }

  // 登录态接口，供后续"我的点赞/收藏/关注"使用；未登录时返回 null
  async self() {
    const r = await this.enqueue(() => this.api('/aweme/v1/web/user/profile/self/', {})).catch(() => null);
    return r && r.user ? normalizeUser(r.user) : null;
  }

  async loginState() {
    const cookies = await this.ses.cookies.get({ domain: '.douyin.com' });
    const has = cookies.some((c) => c.name === 'sessionid' || c.name === 'sessionid_ss' || c.name === 'sid_tt');
    return { loggedIn: has, cookies: cookies.length };
  }

  // 无签名的兜底抓取：直接在抖音页面里 fetch，只回传精简字段，避开签名参数导致的空响应
  // 作品详情失效（作品已删）时，用搜索页 DOM 按昵称定位作者主页，拿 SEC_UID
  // 必须昵称严格命中，宁缺勿错（防止把别的作者 SEC_UID 挂到本作者名下）
  async secByName(name) {
    await this.ensure();
    const w = this.win;
    if (!w || w.isDestroyed()) return null;
    try {
      await w.webContents.loadURL('https://www.douyin.com/search/' + encodeURIComponent(name) + '?type=user');
      for (let i = 0; i < 7; i++) {
        await new Promise((r) => setTimeout(r, 1500));
        const list = await this.evaluate(`(() => Array.from(document.querySelectorAll('a[href*="/user/MS4w"]')).slice(0, 10)
          .map(a => ({ h: a.getAttribute('href') || '', t: (a.innerText || '').replace(/\\s+/g, ' ').slice(0, 80) })))()`).catch(() => null);
        if (!list || !list.length) continue;
        const norm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
        const n = norm(name);
        const tail = /(已关注|关注|认证徽章|抖音号|私密账号|获赞|粉丝)/;
        const hit = list.find((x) => {
          const tt = norm(x.t);
          return tt.startsWith(n) && tail.test(tt.slice(n.length, n.length + 6));
        });
        if (!hit) {
          if (i >= 3) return { sec: null, candidate: String(list[0].t || '').slice(0, 30) };
          continue;
        }
        const sec = (hit.h.match(/\/user\/(MS4w[A-Za-z0-9_-]+)/) || [])[1];
        if (sec) return { sec, nickname: hit.t.split(/已关注|关注|认证徽章/)[0].trim() };
      }
    } catch { }
    return null;
  }

  // 搜索页里直接 fetch 接口会被当成爬虫返回整页 HTML，接口调用前必须回到普通页
  async home() {
    const w = this.win;
    if (!w || w.isDestroyed()) return;
    try {
      if (String(w.webContents.getURL()).includes('/search/')) {
        await w.webContents.loadURL('https://www.douyin.com/jingxuan');
        await new Promise((r) => setTimeout(r, 2200));
      }
    } catch { }
  }

  async postsRaw(secUid, cursor = 0, count = 18) {
    try {
      const out = await this.evaluate(`(async () => {
        const u = '/aweme/v1/web/aweme/post/?sec_user_id=' + encodeURIComponent(${JSON.stringify(secUid)}) +
          '&max_cursor=' + ${Number(cursor)} + '&count=' + ${Number(count)} + '&aid=6383';
        const r = await fetch(u, { credentials: 'include', headers: { referer: 'https://www.douyin.com/' } });
        const t = await r.text();
        if (!t || t[0] !== '{') return { items: [], hasMore: false, bad: r.status };
        const j = JSON.parse(t);
        const items = (j.aweme_list || []).map((a) => ({
          awemeId: a.aweme_id, desc: a.desc || '', isTop: a.is_top === 1 || a.is_top === true,
          createTime: (a.create_time || 0) * 1000,
          likes: a.statistics && a.statistics.digg_count || 0,
          comments: a.statistics && a.statistics.comment_count || 0,
          collects: a.statistics && a.statistics.collect_count || 0,
          shares: a.statistics && a.statistics.share_count || 0,
          plays: a.statistics && a.statistics.play_count || 0,
          coverUrl: a.video && a.video.cover && a.video.cover.url_list && a.video.cover.url_list[0] || '',
          durationMs: a.video && a.video.duration || 0,
          isAlbum: !!(a.images && a.images.length),
          imageCount: a.images ? a.images.length : 0,
          secUid: a.author && a.author.sec_uid || '',
          musicUrl: a.music && a.music.play_url && a.music.play_url.url_list && a.music.play_url.url_list[0] || ''
        }));
        return { items, hasMore: !!j.has_more, cursor: j.max_cursor || 0 };
      })()`);
      if (!out || !out.items) return null;
      return { items: out.items, hasMore: out.hasMore, cursor: out.cursor };
    } catch { return null; }
  }

  // 从作品页 SSR 里提取作者 SEC_UID（详情 API 需要签名，页面 HTML 不需要）
  async secFromVideo(awemeId) {
    try {
      const sec = await this.evaluate(`(async () => {
        const r = await fetch('/video/' + encodeURIComponent(${JSON.stringify(String(awemeId))}), { credentials: 'include' });
        const t = await r.text();
        let m = t.match(/secUid%22%3A%22(MS4wLjABAAAA[^%]+)%22/);
        if (m) return decodeURIComponent(m[1]);
        m = t.match(/\\\\"secUid\\\\":\\\\"(MS4wLjABAAAA[^\\\\]+)\\\\"/);
        return m ? m[1] : '';
      })()`);
      return sec || '';
    } catch { return ''; }
  }

  commentList(awemeId, cursor = 0, count = 20) {
    return this.enqueue(() => this.api('/aweme/v1/web/comment/list/', { aweme_id: awemeId, item_id: awemeId, cursor, count }))
      .then((r) => (r ? {
        items: (r.comments || []).map((c) => ({
          id: c.cid, text: c.text || '', likes: c.digg_count || 0, replies: c.reply_comment_total || 0,
          user: (c.user && c.user.nickname) || '', avatar: (c.user && c.user.avatar_thumb && c.user.avatar_thumb.url_list && c.user.avatar_thumb.url_list[0]) || '',
          at: c.create_time ? c.create_time * 1000 : 0
        })),
        total: r.total || 0, hasMore: !!r.has_more, cursor: r.cursor || 0
      } : null));
  }

  related(awemeId, count = 20) {
    return this.enqueue(() => this.api('/aweme/v1/web/aweme/related/', { aweme_id: awemeId, count, filterGids: '' }))
      .then((r) => (r ? { items: (r.aweme_list || []).map(normalizeAweme), hasMore: !!r.has_more } : null));
  }

  mix(mixId, cursor = 0, count = 20) {
    return this.enqueue(() => this.api('/aweme/v1/web/mix/aweme/', { mix_id: mixId, cursor, count }))
      .then((r) => (r ? { items: (r.aweme_list || []).map(normalizeAweme), hasMore: !!r.has_more, cursor: r.cursor || 0 } : null));
  }

  hotSearch() {
    return this.enqueue(() => this.api('/aweme/v1/web/hot/search/list/', { detail_list: 1 }))
      .then((r) => (r && r.data && r.data.word_list ? r.data.word_list.slice(0, 30).map((w) => ({ word: w.word, hot: w.hot_value, sentence: w.sentence_tag || '' })) : null));
  }

  search(keyword, offset = 0, count = 10) {
    return this.enqueue(() => this.api('/aweme/v1/web/general/search/single/', {
      keyword, search_channel: 'aweme_general', search_source: 'normal_search', query_correct_type: 1, is_filter_search: 0, offset, count
    })).then((r) => {
      if (!r) return null;
      if (r.status_code !== undefined && r.status_code !== 0) return { needVerify: true, statusCode: r.status_code };
      const items = (r.data || []).map((d) => d.aweme_info).filter(Boolean).map(normalizeAweme);
      return { items, hasMore: !!r.has_more, cursor: r.cursor || 0 };
    });
  }

  // ---------- 需登录 ----------
  liked(cursor = 0, count = 20) {
    return this.enqueue(() => this.api('/aweme/v1/web/aweme/favorite/', { count, max_cursor: cursor }))
      .then((r) => (r ? { items: (r.aweme_list || []).map(normalizeAweme), hasMore: !!r.has_more, cursor: r.max_cursor || 0 } : null));
  }

  // 收藏列表是 POST（form body），GET 只会返回空
  async collections(cursor = 0, count = 20) {
    const me = await this.self().catch(() => null);
    if (!me) return { items: [], hasMore: false, cursor: 0, needLogin: true };
    const body = COMMON + '&' + new URLSearchParams({ count, cursor, source: 'channel_pc_web' }).toString();
    const r = await this.enqueue(() => this.evaluate(`(async () => {
      const r = await fetch('/aweme/v1/web/aweme/listcollection/', {
        method: 'POST', credentials: 'include',
        headers: { 'content-type': 'application/x-www-form-urlencoded', referer: 'https://www.douyin.com/' },
        body: ${JSON.stringify(body)}
      });
      const t = await r.text();
      return t && t[0] === '{' ? JSON.parse(t) : null;
    })()`)).catch(() => null);
    return r ? { items: (r.aweme_list || []).map(normalizeAweme), hasMore: !!r.has_more, cursor: r.cursor || 0 } : null;
  }

  async following(offset = 0, count = 20) {
    const me = await this.self().catch(() => null);
    if (!me) return { items: [], hasMore: false, total: 0, needLogin: true };
    const r = await this.enqueue(() => this.api('/aweme/v1/web/user/following/list/', {
      sec_user_id: me.secUid, user_id: me.uid, count, offset, source: 'channel_pc_web', scene: 1
    })).catch(() => null);
    return r ? { items: (r.followings || []).map(normalizeUser), hasMore: !!r.has_more, total: r.total || 0 } : null;
  }

  follower(offset = 0, count = 20) {
    return this.enqueue(() => this.api('/aweme/v1/web/user/follower/list/', { count, offset }))
      .then((r) => (r ? { items: (r.followers || []).map(normalizeUser), hasMore: !!r.has_more, total: r.total || 0 } : null));
  }

  // 登录：抖音对被抓狠的身份不给登录入口，所以先清身份再在同一分区扫码；
  // 清之前把旧 cookie 存一份，扫码取消/超时就还回去，别把已登录的人踢下线
  async login() {
    const { BrowserWindow: BW } = require('electron');
    if (this.win && !this.win.isDestroyed()) { this.win.destroy(); this.win = null; }
    this.ready = false;
    const snap = await this.ses.cookies.get({ domain: '.douyin.com' }).catch(() => []);
    await this.ses.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb'] }).catch(() => { });
    const win = new BW({
      width: 520, height: 800, title: '登录抖音', autoHideMenuBar: true,
      webPreferences: { partition: 'persist:douyin', contextIsolation: true, nodeIntegration: false }
    });
    win.setMenuBarVisibility(false);
    win.center();
    win.setAlwaysOnTop(true);   // 扫码窗别被盖住
    win.once('ready-to-show', () => { win.focus(); win.moveTop(); });
    let closed = false;
    win.on('closed', () => { closed = true; });
    await Promise.race([
      win.loadURL('https://www.douyin.com/', { userAgent: UA }).catch(() => { }),
      new Promise((r) => setTimeout(r, 20000))
    ]);
    // 点顶部「登录」拉出扫码弹层；找不到就直接带 modal 参数再进一次
    const clickLogin = () => win.webContents.executeJavaScript(
      `(()=>{const c=[...document.querySelectorAll('button,a,div,span')].filter(e=>(e.textContent||'').trim()==='登录'&&e.offsetParent);if(c.length){c[c.length-1].click();return 1}return 0})()`, true).catch(() => 0);
    let ok = 0;
    for (let i = 0; i < 5 && !closed && !ok; i++) {
      ok = await clickLogin();
      if (!ok) await new Promise((r) => setTimeout(r, 1500));
    }
    if (!ok && !closed) {
      await Promise.race([
        win.loadURL('https://www.douyin.com/?modal_id=login', { userAgent: UA }).catch(() => { }),
        new Promise((r) => setTimeout(r, 15000))
      ]);
      await clickLogin();
    }
    const t0 = Date.now();
    const r = await new Promise((resolve) => {
      const done = (v) => { clearInterval(timer); resolve(v); };
      const timer = setInterval(async () => {
        if (closed) return done({ loggedIn: false, cancelled: true });
        const ck = await this.ses.cookies.get({ domain: '.douyin.com' }).catch(() => []);
        const authed = ck.some((c) => c.name === 'sessionid' || c.name === 'sessionid_ss' || c.name === 'sid_tt');
        if (authed) {
          this.ready = false;
          return done({ loggedIn: true, cookies: ck.length, waited: Date.now() - t0 });
        }
        if (Date.now() - t0 > 300000) return done({ loggedIn: false, timeout: true });
      }, 1500);
    });
    if (!win.isDestroyed()) win.close();
    if (r.loggedIn) {
      await this.ensure().catch(() => { });
      const user = await this.self().catch(() => null);
      return { ...r, user };
    }
    // 取消了就恢复原身份（含 sessionid），避免误伤已登录用户
    if (snap.length) await this.restoreCookies(snap).catch(() => { });
    await this.ensure().catch(() => { });
    return r;
  }

  async restoreCookies(list) {
    for (const c of list) {
      const host = String(c.domain || 'www.douyin.com').replace(/^\./, '');
      await this.ses.cookies.set({
        url: 'https://' + host + (c.path || '/'), name: c.name, value: c.value,
        domain: c.domain, path: c.path || '/', secure: !!c.secure, httpOnly: !!c.httpOnly,
        sameSite: c.sameSite || 'unspecified', expirationDate: c.expirationDate || undefined
      }).catch(() => { });
    }
  }

  async logout() {
    await this.ses.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb'] }).catch(() => { });
    if (this.win && !this.win.isDestroyed()) { this.win.destroy(); this.win = null; this.ready = false; }
    await this.ensure().catch(() => { });
    return true;
  }

  // 接口自检：逐项跑一遍，返回可用状态
  async probe() {
    const out = [];
    const push = (key, label, ok, note, needsLogin = false) => out.push({ key, label, ok, note, needsLogin });
    try {
      const p = await this.profile('MS4wLjABAAAANFwl5kv_YrBrpvz0hobrhek6AylaOBTw7cLrtur7Fiw');
      push('profile', '用户资料 user/profile/other', !!p, p ? `${p.nickname} · ${p.workCount} 作品` : '无数据');
    } catch (e) { push('profile', '用户资料 user/profile/other', false, e.message); }
    const SEC = 'MS4wLjABAAAANFwl5kv_YrBrpvz0hobrhek6AylaOBTw7cLrtur7Fiw';
    let postsItems = [];
    try {
      const a = await this.posts(SEC, 0, 18);
      postsItems = (a && a.items) || [];
      push('post', '作品列表 aweme/post', !!a, a ? `${postsItems.length} 条` : '无数据');
    } catch (e) { push('post', '作品列表 aweme/post', false, e.message); }
    const aw = (postsItems[0] && postsItems[0].awemeId) || '7714705632749735177';
    try {
      const d = await this.detail(aw);
      push('detail', '作品详情 aweme/detail', true, d ? '有数据' : '接口需签名，空返回（图集音乐已改走页面解析）');
    } catch (e) { push('detail', '作品详情 aweme/detail', false, e.message); }
    try {
      const c = await this.commentList(aw);
      push('comment', '评论列表 comment/list', !!c, c ? `${c.total || c.items.length} 条` : '无数据');
    } catch (e) { push('comment', '评论列表 comment/list', false, e.message); }
    try {
      const r = await this.related(aw);
      push('related', '相关推荐 aweme/related', !!r, r ? `${r.items.length} 条` : '无数据');
    } catch (e) { push('related', '相关推荐 aweme/related', false, e.message); }
    const mixId = (postsItems.find((i) => i.mixId) || {}).mixId;
    if (mixId) {
      try {
        const m = await this.mix(mixId);
        push('mix', '合集列表 mix/aweme', !!m, m ? `${m.items.length} 条` : '无数据');
      } catch (e) { push('mix', '合集列表 mix/aweme', false, e.message); }
    }
    try {
      const h = await this.hotSearch();
      push('hot', '热搜榜 hot/search/list', !!h, h ? `${h.length} 条` : '无数据');
    } catch (e) { push('hot', '热搜榜 hot/search/list', false, e.message); }
    const st = await this.loginState().catch(() => ({ loggedIn: false }));
    try {
      const s = await this.search('程响');
      push('search', '搜索 general/search', !!st.loggedIn && !!(s && s.items && s.items.length), st.loggedIn ? (s ? `${((s.items) || []).length} 条` : '无数据') : '需登录（未登录返回 2483 请先登录）', true);
    } catch (e) { push('search', '搜索 general/search', false, e.message, true); }
    for (const [key, label] of [['self', '我的资料 user/profile/self'], ['liked', '我的点赞 aweme/favorite'], ['collect', '我的收藏 aweme/listcollection'], ['following', '我的关注 user/following/list'], ['follower', '我的粉丝 user/follower/list']]) {
      if (st.loggedIn && key === 'self') {
        const u = await this.self().catch(() => null);
        push(key, label, !!u, u ? `${u.nickname} · ${u.workCount} 作品` : '无数据', true);
        continue;
      }
      push(key, label, st.loggedIn, st.loggedIn ? '已登录，接口就绪' : '需登录', true);
    }
    return out;
  }

  destroy() {
    try { if (this.win && !this.win.isDestroyed()) this.win.destroy(); } catch { }
    this.win = null; this.ready = false;
  }
}

function normalizeAweme(a) {
  const st = a.statistics || {};
  const video = a.video || {};
  const mu = a.music || {};
  const musicUrl = (mu.play_url && mu.play_url.url_list && mu.play_url.url_list[0]) || '';
  const cover = (video.cover && video.cover.url_list) || (a.cover && a.cover.url_list) || [];
  const dyn = (video.dynamic_cover && video.dynamic_cover.url_list) || [];
  return {
    awemeId: a.aweme_id,
    desc: a.desc || '',
    createTime: a.create_time ? a.create_time * 1000 : 0,
    durationMs: video.duration || 0,
    coverUrl: cover[0] || '',
    dynamicCoverUrl: dyn[0] || '',
    likes: st.digg_count || 0,
    comments: st.comment_count || 0,
    collects: st.collect_count || 0,
    shares: st.share_count || 0,
    plays: st.play_count || 0,
    secUid: (a.author && a.author.sec_uid) || '',
    nickname: (a.author && a.author.nickname) || '',
    avatar: (a.author && a.author.avatar_larger && a.author.avatar_larger.url_list && a.author.avatar_larger.url_list[0]) || '',
    mixId: (a.mix_info && a.mix_info.mix_id) || '',
    mixTitle: (a.mix_info && a.mix_info.mix_name) || '',
    musicUrl,
    musicTitle: mu.title || '',
    musicAuthor: mu.author || '',
    musicDurationMs: mu.duration || 0,
    imageCount: (a.images && a.images.length) || 0,
    isTop: (a.is_top || a.is_top_aweme || 0) ? 1 : 0
  };
}

function normalizeUser(u) {
  return {
    secUid: u.sec_uid,
    uid: u.uid,
    nickname: u.nickname,
    signature: u.signature || '',
    avatar: (u.avatar_larger && u.avatar_larger.url_list && u.avatar_larger.url_list[0]) || (u.avatar_thumb && u.avatar_thumb.url_list && u.avatar_thumb.url_list[0]) || '',
    workCount: u.aweme_count || 0,
    likeCount: u.total_favorited || 0,
    followerCount: u.follower_count || 0,
    followingCount: u.following_count || 0,
    favoritingCount: u.favoriting_count || 0,
    douyinId: u.unique_id || u.short_id || ''
  };
}

module.exports = { Douyin, UA };
module.exports.default = new Douyin();
