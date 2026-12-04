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
      const gap = 400 - (Date.now() - this.lastAt);
      if (gap > 0) await new Promise((r) => setTimeout(r, gap));
      this.lastAt = Date.now();
      return fn();
    }).catch((e) => { throw e; });
    this.chain = p.catch(() => { });
    return p;
  }

  async api(pathName, params = {}, retried = false) {
    const qs = COMMON + '&' + new URLSearchParams(params).toString();
    try {
      const out = await this.evaluate(`(async () => {
        const r = await fetch(${JSON.stringify(pathName)} + '?' + ${JSON.stringify(qs)}, {
          credentials: 'include', headers: { referer: location.href }
        });
        const text = await r.text();
        if (!text || text[0] !== '{') return { _bad: r.status, _head: text.slice(0, 120) };
        return JSON.parse(text);
      })()`);
      if (out && out._bad && !retried) {
        this.ready = false;
        await this.ensure();
        return this.api(pathName, params, true);
      }
      return out;
    } catch (e) {
      if (!retried) {
        this.ready = false;
        await this.ensure();
        return this.api(pathName, params, true);
      }
      throw e;
    }
  }

  detail(awemeId) {
    return this.enqueue(() => this.api('/aweme/v1/web/aweme/detail/', { aweme_id: awemeId })).then((r) => {
      const d = r && r.aweme_detail;
      return d ? normalizeAweme(d) : null;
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

  destroy() {
    try { if (this.win && !this.win.isDestroyed()) this.win.destroy(); } catch { }
    this.win = null; this.ready = false;
  }
}

function normalizeAweme(a) {
  const st = a.statistics || {};
  const video = a.video || {};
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
    avatar: (a.author && a.author.avatar_larger && a.author.avatar_larger.url_list && a.author.avatar_larger.url_list[0]) || ''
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
