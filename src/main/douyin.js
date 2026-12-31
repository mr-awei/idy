'use strict';

// 抖音 Web 数据通道：在隐藏窗口的页内上下文里发请求，
// 复用 douyin.com 自己的 cookie / ttwid / __ac_signature，不需要自己算 a_bogus。
const { BrowserWindow, session } = require('electron');
const path = require('node:path');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = 15000;
const BOOT_TIMEOUT_MS = 12000;
const EVAL_TIMEOUT_MS = 20000;
const AUTH_TIMEOUT_MS = 10000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const COMMON_TAIL = '&cookie_enabled=true&screen_width=1280&screen_height=900&browser_language=zh-CN&browser_platform=Win32' +
  '&browser_name=Chrome&browser_version=131.0.0.0&platform=PC&downlink=10&effective_type=4g&round_trip_time=50';
// 优先使用实测 PC 版本，空壳时自动回退旧版本，避免版本号过期导致整条链路失效
const VERSIONS = [
  { code: '290100', name: '29.1.0' },
  { code: '190500', name: '19.5.0' }
];
// 抖音的风控/游客降级主要绑定在匿名设备标识上（ttwid/UIFID），登录态则保存在 sessionid 等 cookie 里。
// 只清这些设备指纹类 cookie、不动登录 cookie，站点会重新签发一套设备标识，常用于把“空响应/旧列表”原地恢复成正常列表。
const DEVICE_COOKIES = new Set([
  'ttwid', 'UIFID', 'UIFID_TEMP', 'odin_tt', 'msToken', 's_v_web_id', '__ac_nonce', '__ac_signature', 'IsDouyinActive'
]);
// 与 PC 主页真实 aweme/post 请求对齐；缺这些参数时抖音可能在深分页返回重复游标或降级列表。
const POST_QUERY = {
  channel: 'channel_pc_web',
  locate_query: 'false',
  show_live_replay_strategy: '1',
  need_time_list: '1',
  time_list_query: '0',
  whale_cut_token: '',
  cut_version: '1',
  publish_video_strategy_type: '2',
  from_user_page: '1',
  update_version_code: '170400',
};
const POST_EXTRA_QS = new URLSearchParams(POST_QUERY).toString();
function commonFor(ver = VERSIONS[0]) {
  return `aid=6383&device_platform=web&pc_client_type=1&version_code=${ver.code}&version_name=${ver.name}${COMMON_TAIL}`;
}
// 置顶标记口径必须全链路一致：is_top / is_top_aweme / isTop 都认，兼容数字 1 / 字符串 '1' / true
// 同一份逻辑同时注入页内上下文（postsRaw）和 Node 侧（normalizeAweme），避免两条路径判定分叉
const IS_TOP_JS = `(a) => {
  if (!a) return 0;
  const vals = [a.is_top, a.is_top_aweme, a.isTop, a.top, a.is_stick, a.isStick];
  for (const v of vals) if (v === true || v === 1 || v === '1' || v === 'true') return 1;
  const lab = a.label_text || a.video_label || a.top_label || '';
  if (typeof lab === 'string' && /置顶/.test(lab)) return 1;
  return 0;
}`;
const isTopOf = new Function('return ' + IS_TOP_JS)();

const DOUYIN_HOST_RE = '(?:[a-z0-9-]+\\.)*(?:douyin|iesdouyin)\\.com';
const SEC_UID_RE = /MS4w[A-Za-z0-9_-]{20,}/;

// 从整段分享文案里抠 URL；允许没有 http 前缀，也不把中文标点/右括号带进路径。
function extractDouyinUrl(line) {
  const s = String(line || '').trim();
  if (!s) return '';
  const m = s.match(new RegExp(
    '(?:https?://)?' + DOUYIN_HOST_RE + '/[^\\s，,。、；：！？“”‘’（）()【】\\[\\]《》"\']+',
    'i'
  ));
  if (m) return m[0].replace(/[.,!?;:，。、；：！？]+$/, '');
  return s;
}

function parseDouyinTarget(line) {
  const raw = String(line || '');
  const url = extractDouyinUrl(raw);
  if (!url) return null;

  const video = url.match(new RegExp(DOUYIN_HOST_RE + '/(?:share/)?(?:video|note|slides)/(\\d{6,25})', 'i'));
  if (video) return { type: 'video', awemeId: video[1], raw };

  const modal = url.match(/[?&](?:modal_id|item_id|aweme_id)=(\d{6,25})/i);
  if (modal) return { type: 'video', awemeId: modal[1], raw };

  const user = url.match(new RegExp(DOUYIN_HOST_RE + '/(?:share/)?user/([A-Za-z0-9_-]+)', 'i'));
  if (user) return { type: 'author', secUid: user[1], raw };

  const sec = url.match(SEC_UID_RE);
  if (sec) return { type: 'author', secUid: sec[0], raw };

  if (/^\d{15,25}$/.test(url.trim())) return { type: 'video', awemeId: url.trim(), raw };
  if (/v\.douyin\.com\//i.test(url)) return { type: 'short', url, raw };
  return { type: 'unknown', raw };
}

// 命中过的可用版本，下次优先用它，减少一半无效请求
let GOOD_VERSION = VERSIONS[0];

class Douyin {
  constructor() {
    this.win = null;
    this.ready = false;
    this.chain = Promise.resolve();
    this.lastAt = 0;
    this.waiters = [];
    this.ensuring = null;
    this.pending = 0;      // 网关里排队/执行中的操作数，供任务中心展示
    this.paused = false;   // 登录/重建窗口期间独占，其他任务在队列里等
    this.version = GOOD_VERSION;
    this.badStreak = 0;
    this.minGap = 260;     // 两次请求之间的最小间隔，批量采集时会被临时调大
    this.riskBackoff = 0;  // 200 空响应 / 403 / 429 后的指数退避毫秒数
    this.cooldownUntil = 0;
    this.rotating = null;
    this.lastRotateAt = 0; // 上次重置设备标识的时间，避免短时间内反复换身份
    this.rotateCount = 0;
    this.authAt = 0;
    this.authCache = null;
    this.authPromise = null;
    this.cancelGate = null;
  }

  // 用户点停止时立即中断页内 fetch；排队中的请求由 enqueue 的 cancelGate 拒绝。
  abortFetches() {
    try {
      const wc = this.win && !this.win.isDestroyed() ? this.win.webContents : null;
      if (wc) {
        wc.executeJavaScript(`(() => {
          for (const c of (window.__idyACs || [])) { try { c.abort(); } catch { } }
          return true;
        })()`).catch(() => { });
      }
    } catch { }
  }

  // 批量采集时把节奏放慢：连发是最容易触发风控的行为
  setPacing(gap) {
    const n = Number(gap) || 0;
    this.minGap = Math.max(260, Math.min(8000, n));
    return this.minGap;
  }

  // 200 空壳 / 403 / 429 都是站点要求降速或会话被拦；队列统一等待，避免多作者并发继续撞墙。
  // 冷却窗口内不重复翻倍：并发作者在同一窗口里连续撞墙时，不该把退避瞬间拉满。
  noteRisk(status) {
    const code = Number(status) || 0;
    const hard = code === 403 || code === 429;
    const emptyShell = code === 200;
    if (!hard && !emptyShell) return;
    if (Date.now() < this.cooldownUntil) return;
    const base = emptyShell ? 20000 : 15000;
    const max = 180000;
    this.riskBackoff = Math.min(max, Math.max(base, (this.riskBackoff || base / 2) * 2));
    this.cooldownUntil = Date.now() + this.riskBackoff;
  }

  cooldownLeft() {
    return Math.max(0, this.cooldownUntil - Date.now());
  }

  // 不清除登录 Cookie，只重建隐藏页面和登录态缓存，让后续请求重新生成页面环境。
  recoverSession() {
    this.ready = false;
    this.authAt = 0;
    this.authCache = null;
    this.authPromise = null;
    return this.ensure().catch(() => false);
  }

  // 风控自愈：只清匿名设备 cookie（ttwid/UIFID 等），保留登录态，重载页面让站点重新签发设备标识。
  // 同一时间窗口内只允许一次，且必须排在串行队列里执行，避免和正在进行的请求抢页面。
  rotateSession() {
    return this.enqueue(() => this._rotateSession());
  }

  async _rotateSession() {
    const now = Date.now();
    if (now - this.lastRotateAt < 60000) return false;
    if (this.rotating) return this.rotating;
    this.rotating = (async () => {
      try {
        const cookies = await this.ses.cookies.get({ domain: '.douyin.com' }).catch(() => []);
        for (const c of cookies) {
          if (!DEVICE_COOKIES.has(c.name)) continue;
          const host = String(c.domain || 'www.douyin.com').replace(/^\./, '');
          await this.ses.cookies.remove('https://' + host + (c.path || '/'), c.name).catch(() => { });
        }
        this.lastRotateAt = Date.now();
        this.rotateCount++;
        this.riskBackoff = 0;
        this.cooldownUntil = 0;
        this.ready = false;
        await this.boot();
        return !!this.ready;
      } catch {
        return false;
      }
    })().finally(() => { this.rotating = null; });
    return this.rotating;
  }

  noteHealthy() {
    if (Date.now() >= this.cooldownUntil) this.riskBackoff = 0;
  }

  get ses() { return session.fromPartition('persist:douyin'); }

  // 抖音操作串行网关：窗口只有一个，导航和 fetch 必须排队，
  // 否则「搜索作者」会把正在跑的列表请求切走，两边互相打断。
  get busy() { return this.pending > 0; }

  idle() { return this.chain.catch(() => { }); }

  // 连抓太多页面会被降级成只回 HTML 空壳，换个新 ttwid 身份再来
  resetSession() { return this.enqueue(() => this._resetSession()); }

  async _resetSession() {
    try {
      const wc = this.win && !this.win.isDestroyed() ? this.win.webContents : null;
      if (wc) await wc.session.clearStorageData({ storages: ['cookies', 'localstorage', 'indexdb'] });
    } catch { }
    this.ready = false;
    await this.ensure();
  }

  async ensure() {
    if (this.ready && this.win && !this.win.isDestroyed()) return true;
    // 并发调用必须共用同一次加载，否则两个 loadURL 会互相中断
    if (this.ensuring) return this.ensuring;
    this.ensuring = this.boot().finally(() => { this.ensuring = null; });
    return this.ensuring;
  }

  async boot() {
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
      await Promise.race([
        this.win.loadURL('https://www.douyin.com/jingxuan', { userAgent: UA }).catch(() => { }),
        sleep(BOOT_TIMEOUT_MS).then(() => { try { this.win && !this.win.isDestroyed() && this.win.webContents.stop(); } catch { } }),
      ]);
    } catch { /* 反爬页会 reload，忽略 loadURL 的 abort */ }
    await sleep(2500);
    this.ready = !!this.win && !this.win.isDestroyed();
    return this.ready;
  }

  async evaluate(expr, timeoutMs = EVAL_TIMEOUT_MS) {
    if (!this.ready) await this.ensure();
    if (!this.win || this.win.isDestroyed()) throw new Error('douyin session gone');
    let timer;
    const work = this.win.webContents.executeJavaScript(expr, true);
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const e = new Error('抖音页面脚本执行超时');
        e.dyTimeout = true;
        reject(e);
      }, timeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  // 串行 + 限速，避免触发风控
  enqueue(fn) {
    this.pending++;
    const p = this.chain.then(async () => {
      const cancelled = () => typeof this.cancelGate === 'function' && this.cancelGate();
      // 登录独占期间排队等待，绝不和扫码窗抢同一个分区
      while (this.paused && !cancelled()) await sleep(300);
      if (cancelled()) {
        const e = new Error('采集已停止');
        e.cancelled = true;
        throw e;
      }
      // 固定节拍本身也像脚本；给最小间隔加 ±20% 抖动，冷却时间不受影响
      const pace = this.minGap * (0.8 + Math.random() * 0.4);
      const gap = Math.max(
        pace - (Date.now() - this.lastAt),
        this.cooldownUntil - Date.now(),
      );
      const until = Date.now() + Math.max(0, gap);
      while (Date.now() < until && !cancelled()) await sleep(250);
      if (cancelled()) {
        const e = new Error('采集已停止');
        e.cancelled = true;
        throw e;
      }
      this.lastAt = Date.now();
      return fn();
    }).finally(() => { this.pending = Math.max(0, this.pending - 1); });
    this.chain = p.catch(() => { });
    return p;
  }

  // 优先用上次成功的版本，其余作为回退，保证「接口版本回退」走全，不留死角
  versions() {
    return [this.version].concat(VERSIONS.filter((v) => v.code !== this.version.code));
  }

  // 空 body 既可能是私密/已删作品，也可能是反爬把整页 fetch 拦了。
  // 连挂若干次后拿热搜接口做探针，探针也空才重建页面刷新 uifid。
  async alive() {
    for (const ver of this.versions()) {
      try {
        const ok = await this.evaluate(`(async () => {
          const r = await fetch('/aweme/v1/web/hot/search/list/?${commonFor(ver)}', { credentials: 'include', headers: { referer: 'https://www.douyin.com/' } });
          const t = await r.text();
          return !!(t && t[0] === '{' && t.length > 20);
        })()`);
        if (ok) { this.version = ver; return true; }
      } catch { }
    }
    return false;
  }

  // 版本相关的 JSON 错误码：参数过期/签名不符，换版本才有意义。
  // 注意非 JSON 空响应（out._bad，如 200 空壳 / 403 / 429）是风控或降级，不是版本问题：
  // 换版本重发只会把请求数翻倍、把风控撞得更死，交给 noteRisk 全局冷却处理。
  static versionBad(out) {
    if (!out || typeof out !== 'object' || out._bad) return false;
    const code = Number(out.status_code || 0);
    return code === 2154 || code === 8 || code === 9 || code === 15;
  }

  async api(pathName, params = {}) {
    const extra = new URLSearchParams(params).toString();
    const order = this.versions();
    let lastBad = null;
    let lastErr = null;
    for (let vi = 0; vi < order.length; vi++) {
      const qs = commonFor(order[vi]) + (extra ? '&' + extra : '');
      let out;
      try {
        out = await this.evaluate(`(async () => {
          const ac = new AbortController();
          window.__idyACs = window.__idyACs || new Set();
          window.__idyACs.add(ac);
          const tm = setTimeout(() => ac.abort(), ${REQUEST_TIMEOUT_MS});
          try {
            const r = await fetch(${JSON.stringify(pathName)} + '?' + ${JSON.stringify(qs)}, {
              credentials: 'include', headers: { referer: 'https://www.douyin.com/' }, signal: ac.signal
            });
            const text = await r.text();
            const body = String(text || '').replace(/^\uFEFF/, '');
            if (!body.trim() || body.trimStart()[0] !== '{') return { _bad: r.status || 0, _head: body.slice(0, 120) };
            return JSON.parse(body);
          } finally {
            clearTimeout(tm);
            window.__idyACs.delete(ac);
          }
        })()`);
      } catch (e) {
        lastErr = e;
        if (this.cancelGate && this.cancelGate()) { e.cancelled = true; throw e; }
        if (e && e.name === 'AbortError') { e.dyTimeout = true; throw e; }
        this.badStreak++;
        this.ready = false;
        if (vi + 1 < order.length) continue;
        await this.ensure().catch(() => { });
        throw e;
      }
      if (out && out._bad) {
        // 200 空壳 / 403 / 429 是风控或降级信号：直接交给全局冷却，不再换版本立刻重发
        this.noteRisk(out._bad);
        lastBad = out;
        break;
      }
      if (Douyin.versionBad(out)) { lastBad = out; continue; }
      this.badStreak = 0;
      this.noteHealthy();
      this.version = GOOD_VERSION = order[vi];
      return out;
    }
    this.badStreak++;
    const blockedBad = !!(lastBad && lastBad._bad);
    if (!blockedBad && lastErr && this.badStreak >= 5) {
      // 只有非风控的连续异常（页面环境损坏等）才做存活探测/重建，避免风控期间多打请求
      this.badStreak = 0;
      const alive = await this.alive();
      if (!alive) { this.ready = false; await this.ensure().catch(() => { }); }
    }
    if (!lastBad && lastErr) throw lastErr;
    return lastBad;
  }

  // 供任务中心/诊断用的一行状态
  state() {
    return {
      busy: this.busy, pending: this.pending, version: this.version.name, badStreak: this.badStreak,
      cooldownLeft: this.cooldownLeft(), rotateCount: this.rotateCount,
    };
  }

  detail(awemeId) {
    return this.enqueue(() => this.api('/aweme/v1/web/aweme/detail/', { aweme_id: awemeId })).then((r) => {
      const d = r && r.aweme_detail;
      return d ? normalizeAweme(d) : null;
    });
  }

  // 用公开作品页 HTML 判断某条作品是否仍可见：true=仍公开 / false=已删除或不可见 / null=无法确认。
  // 不用 aweme/detail 接口，因为详情接口本身经常受签名校验/风控返回空，会把“被拦”误判成“已删除”。
  awemeAlive(awemeId) {
    return this.enqueue(() => this._awemeAlive(awemeId));
  }

  async _awemeAlive(awemeId) {
    try {
      await this.ensure();
      const r = await this.evaluate(`(async () => {
        try {
          const ac = new AbortController();
          const tm = setTimeout(() => ac.abort(), 8000);
          const r = await fetch('/video/' + encodeURIComponent(${JSON.stringify(String(awemeId))}), { credentials: 'include', headers: { accept: 'text/html' }, signal: ac.signal });
          const t = await r.text();
          clearTimeout(tm);
          if (!t || t.length < 400) return 'unknown';
          if (/作品不存在|该作品已删除|作品已删除|作品已失效|内容无法查看|该作品暂时无法播放|暂不支持查看/.test(t)) return 'gone';
          if (/MS4wLjABAAAA|"aweme_id"|\\\\"aweme_id\\\\"/.test(t)) return 'alive';
          return 'unknown';
        } catch (e) { return 'unknown'; }
      })()`);
      if (r === 'gone') return false;
      if (r === 'alive') return true;
      return null;
    } catch { return null; }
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

  posts(secUid, cursor = 0, count = 18, extra = {}) {
    const query = { sec_user_id: secUid, max_cursor: cursor, count, ...POST_QUERY };
    if (extra.locateItemId) {
      query.locate_item_id = String(extra.locateItemId);
      query.locate_query = 'false';
    }
    return this.enqueue(() => this.api('/aweme/v1/web/aweme/post/', query))
      .then((r) => {
        if (!r) return null;
        // HTTP 200 空 body / 非 0 状态码是风控或登录态降级，不能当成“作者 0 作品”。
        if (r._bad || (r.status_code !== undefined && Number(r.status_code) !== 0)) {
          const code = r._bad || r.status_code;
          const head = String(r._head || '').replace(/\s+/g, ' ').trim().slice(0, 80);
          const base = r.status_msg || r.message || (r._bad ? '作品接口返回空响应' : '作品接口返回错误');
          const e = new Error(`${base}（${code}）${head ? '：' + head : ''}`);
          e.dyBlocked = true;
          e.dyCode = code;
          e.dyHead = head;
          throw e;
        }
        return { items: (r.aweme_list || []).map(normalizeAweme), hasMore: !!r.has_more, cursor: r.max_cursor || 0 };
      });
  }

  // 登录态接口，供后续"我的点赞/收藏/关注"使用；未登录时返回 null
  async self() {
    const r = await this.enqueue(() => this.api('/aweme/v1/web/user/profile/self/', {})).catch(() => null);
    return r && r.user ? normalizeUser(r.user) : null;
  }

  // 队列内部/独占期（登录）专用：直接发请求，不再入队，避免自己等自己
  async _self() {
    const r = await this.api('/aweme/v1/web/user/profile/self/', {}).catch(() => null);
    return r && r.user ? normalizeUser(r.user) : null;
  }

  async loginState() {
    const cookies = await this.ses.cookies.get({ domain: '.douyin.com' });
    const has = cookies.some((c) => c.name === 'sessionid' || c.name === 'sessionid_ss' || c.name === 'sid_tt');
    return { loggedIn: has, cookies: cookies.length };
  }

  resetAuth() {
    this.authAt = 0;
    this.authCache = null;
    this.authPromise = null;
  }

  // 本地存在 session cookie 不等于服务端仍认；status_code=8/2483 才是明确未登录。
  // 网络/风控失败返回 valid=null，避免把临时故障误判成退出登录。
  authState(opt = {}) {
    if (this.authPromise) return this.authPromise;
    if (!opt.force && this.authCache && Date.now() - this.authAt < 60000) {
      return Promise.resolve(this.authCache);
    }
    const timeoutMs = opt.timeout ?? AUTH_TIMEOUT_MS;
    const pending = (async () => {
      const local = await this.loginState().catch(() => ({ loggedIn: false, cookies: 0 }));
      if (!local.loggedIn) {
        return { ...local, checked: true, valid: false, invalid: false, user: null, reason: '未登录抖音' };
      }
      let raw = null;
      let error = null;
      try {
        raw = await this.enqueue(() => this.api('/aweme/v1/web/user/profile/self/', {}));
      } catch (e) {
        error = e;
      }
      const user = raw && raw.user ? normalizeUser(raw.user) : null;
      const code = Number((raw && raw.status_code) || (error && error.dyCode) || 0);
      const invalid = !user && [8, 2483].includes(code);
      const result = {
        ...local,
        checked: true,
        valid: user ? true : (invalid ? false : null),
        invalid,
        code,
        user,
        reason: user
          ? ''
          : invalid
            ? '抖音登录态已失效，请重新登录'
            : (error ? `登录态校验失败：${error.message}` : '暂时无法确认抖音登录态，请稍后重试'),
      };
      this.authAt = Date.now();
      this.authCache = result;
      return result;
    })();
    const bounded = timeoutMs > 0
      ? Promise.race([pending, sleep(timeoutMs).then(() => {
        const result = {
          loggedIn: false, cookies: 0, checked: false, valid: null, invalid: false, timeout: true,
          reason: '抖音登录态检测超时，将直接尝试采集',
        };
        this.authAt = Date.now();
        this.authCache = result;
        return result;
      })])
      : pending;
    this.authPromise = bounded;
    bounded.finally(() => { if (this.authPromise === bounded) this.authPromise = null; }).catch(() => { });
    pending.catch(() => { });
    return bounded;
  }

  // 无签名的兜底抓取：直接在抖音页面里 fetch，只回传精简字段，避开签名参数导致的空响应
  // 作品详情失效（作品已删）时，用搜索页 DOM 按昵称定位作者主页，拿 SEC_UID
  // 必须昵称严格命中，宁缺勿错（防止把别的作者 SEC_UID 挂到本作者名下）
  secByName(name) {
    return this.enqueue(async () => {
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
        // 昵称只比字：去掉空格、下划线、点、连字符，大小写不敏感
        const norm = (s) => String(s || '').replace(/[\s_\-·.．]+/g, '').toLowerCase();
        const n = norm(name);
        const tail = /(已关注|关注|认证徽章|抖音号|私密账号|获赞|粉丝|互相关注)/;
        const nickOf = (t) => String(t || '').split(tail)[0].trim();
        const hit = list.find((x) => {
          const nn = norm(nickOf(x.t));
          if (!nn) return false;
          const t2 = norm(x.t);
          // 昵称一致，或短的包含在长的里（至少 4 个字，避免「小兔」这类误配）
          const same = nn === n;
          const contains = n.length >= 4 && nn.length >= 4 && (nn.startsWith(n) || n.startsWith(nn));
          return (same || contains) && tail.test(String(x.t).slice(nickOf(x.t).length, nickOf(x.t).length + 8));
        });
        const cands = list.map((x) => {
          const s = (x.h.match(/\/user\/(MS4w[A-Za-z0-9_-]+)/) || [])[1];
          return { secUid: s || '', nickname: nickOf(x.t) };
        }).filter((x) => x.secUid).slice(0, 8);
        if (!hit) {
          if (i >= 3) return { sec: null, candidate: String(nickOf(list[0].t) || list[0].t).slice(0, 24), candidates: cands };
          continue;
        }
        const sec = (hit.h.match(/\/user\/(MS4w[A-Za-z0-9_-]+)/) || [])[1];
        if (sec) return { sec, nickname: nickOf(hit.t), candidates: cands };
      }
    } catch { }
    return null;
    });
  }

  // 搜索页里直接 fetch 接口会被当成爬虫返回整页 HTML，接口调用前必须回到普通页
  home() { return this.enqueue(() => this._home()); }

  async _home() {
    const w = this.win;
    if (!w || w.isDestroyed()) return;
    try {
      if (String(w.webContents.getURL()).includes('/search/')) {
        await w.webContents.loadURL('https://www.douyin.com/jingxuan');
        await new Promise((r) => setTimeout(r, 2200));
      }
    } catch { }
  }

  // 搜索用户并返回候选账号（昵称/头像/粉丝数/作品数），供人工确认后再绑定，避免挂错作者
  async searchUsers(keyword) {
    const kw = String(keyword || '').trim();
    if (!kw) return [];
    // 导航类操作也必须进串行队列，否则会把正在跑的置顶/头像请求切走
    const found = await this.enqueue(async () => {
      await this.ensure();
      const w = this.win;
      if (!w || w.isDestroyed()) return [];
      const out = [];
      try {
        await w.webContents.loadURL('https://www.douyin.com/search/' + encodeURIComponent(kw) + '?type=user');
        for (let i = 0; i < 6; i++) {
          await new Promise((r) => setTimeout(r, 1800));
          const list = await this.evaluate(`(() => Array.from(document.querySelectorAll('a[href*="/user/MS4w"]')).slice(0, 12)
            .map(a => ({ h: a.getAttribute('href') || '', t: (a.innerText || '').replace(/\\s+/g, ' ').slice(0, 120) })))()`).catch(() => []);
          for (const x of list) {
            const sec = (x.h.match(/\/user\/(MS4w[A-Za-z0-9_-]+)/) || [])[1];
            if (!sec || out.some((o) => o.secUid === sec)) continue;
            const nick = String(x.t || '').split(/(已关注|关注|认证徽章|抖音号|私密账号|获赞|粉丝|互相关注)/)[0].trim();
            out.push({ secUid: sec, nickname: nick });
          }
          if (out.length >= 6) break;
        }
      } catch { }
      await this._home().catch(() => { });
      return out;
    });
    // 资料补全放在导航任务之后，避免在队列内部再入队造成死锁
    const enriched = [];
    for (const c of found.slice(0, 8)) {
      const p = await this.profile(c.secUid).catch(() => null);
      enriched.push({
        secUid: c.secUid,
        nickname: (p && p.nickname) || c.nickname,
        avatar: (p && p.avatar) || '',
        followerCount: (p && p.followerCount) || 0,
        workCount: (p && p.workCount) || 0
      });
    }
    return enriched;
  }

  // 无签名兜底通道：逐个版本试，返回合法 JSON 才算命中；
  // 全部版本只拿到反爬空壳时返回 null，拿到合法但无作品的响应则返回空列表（别让上层误判成风控）
  postsRaw(secUid, cursor = 0, count = 18, extra = {}) {
    return this.enqueue(() => this._postsRaw(secUid, cursor, count, extra));
  }

  async _postsRaw(secUid, cursor, count, extra = {}) {
    const extraQs = POST_EXTRA_QS + (extra.locateItemId
      ? '&locate_item_id=' + encodeURIComponent(String(extra.locateItemId)) + '&locate_query=false'
      : '');
    let empty = null;
    let blocked = null;
    for (const ver of this.versions()) {
      try {
        const out = await this.evaluate(`(async () => {
          const __isTop = ${IS_TOP_JS};
          const ac = new AbortController();
          window.__idyACs = window.__idyACs || new Set();
          window.__idyACs.add(ac);
          const tm = setTimeout(() => ac.abort(), ${REQUEST_TIMEOUT_MS});
          try {
            const u = '/aweme/v1/web/aweme/post/?' + ${JSON.stringify(commonFor(ver))} +
              '&sec_user_id=' + encodeURIComponent(${JSON.stringify(secUid)}) +
              '&max_cursor=' + ${Number(cursor)} + '&count=' + ${Number(count)} +
              '&' + ${JSON.stringify(extraQs)};
            const r = await fetch(u, { credentials: 'include', headers: { referer: 'https://www.douyin.com/' }, signal: ac.signal });
            const t = await r.text();
            const body = String(t || '').replace(/^\uFEFF/, '');
            if (!body.trim() || body.trimStart()[0] !== '{') return { items: [], hasMore: false, bad: r.status, bodyLen: body.length, head: body.slice(0, 80) };
            const j = JSON.parse(body);
            const items = (j.aweme_list || []).map((a) => ({
              awemeId: a.aweme_id, desc: a.desc || '', isTop: __isTop(a),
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
            return { items, hasMore: !!j.has_more, cursor: j.max_cursor || 0, statusCode: j.status_code, statusMsg: j.status_msg || '' };
          } finally {
            clearTimeout(tm);
            window.__idyACs.delete(ac);
          }
        })()`);
        if (out && (out.bad || (out.statusCode !== undefined && Number(out.statusCode) !== 0))) {
          const code = out.bad || out.statusCode;
          if (out.bad) { this.noteRisk(out.bad); blocked = new Error('作品接口返回空响应' + `（${code}）` + (out.head ? '：' + String(out.head).replace(/\s+/g, ' ').trim() : '')); }
          else blocked = new Error((out.statusMsg || '作品接口返回错误') + `（${code}）`);
          blocked.dyBlocked = true;
          blocked.dyCode = code;
          // 非 JSON 空壳/403/429 是风控信号，换版本重发只会加倍触发风控；JSON 版本错误码才回退下一版本
          if (out.bad || !Douyin.versionBad({ status_code: out.statusCode })) break;
          continue;
        }
        if (out && !out.bad && out.items) {
          // 合法 JSON（含空列表）即为权威结果，不再为了“空列表可能被裁剪”多打一个版本
          if (out.items.length) this.version = GOOD_VERSION = ver;
          return { items: out.items, hasMore: !!out.hasMore, cursor: out.cursor || 0 };
        }
        if (!empty) empty = { items: [], hasMore: false, cursor: 0 };
      } catch (e) {
        if (typeof this.cancelGate === 'function' && this.cancelGate()) { e.cancelled = true; throw e; }
      }
    }
    if (blocked) throw blocked;
    return empty;
  }

  // 从作品页 SSR 里提取作者 SEC_UID（详情 API 需要签名，页面 HTML 不需要）
  secFromVideo(awemeId) { return this.enqueue(() => this._secFromVideo(awemeId)); }

  async _secFromVideo(awemeId) {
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
    const extra = new URLSearchParams({ count, cursor, source: 'channel_pc_web' }).toString();
    // POST 的公共参数同样要按版本回退，不能只用写死的 COMMON
    const r = await this.enqueue(async () => {
      for (const ver of this.versions()) {
        const body = commonFor(ver) + '&' + extra;
        const out = await this.evaluate(`(async () => {
          const r = await fetch('/aweme/v1/web/aweme/listcollection/', {
            method: 'POST', credentials: 'include',
            headers: { 'content-type': 'application/x-www-form-urlencoded', referer: 'https://www.douyin.com/' },
            body: ${JSON.stringify(body)}
          });
          const t = await r.text();
          if (!t || t[0] !== '{') return { _bad: r.status || 0 };
          return JSON.parse(t);
        })()`).catch(() => null);
        if (out && !Douyin.versionBad(out)) { this.version = GOOD_VERSION = ver; return out; }
      }
      return null;
    });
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

  // 查看任意用户的关注 / 粉丝列表（多数情况需要登录态）
  async _relationOf(secUid, kind, offset = 0, count = 20) {
    const prof = await this.profile(secUid).catch(() => null);
    if (!prof) return { items: [], hasMore: false, total: 0, error: '拿不到用户资料（可能需要登录，或 SEC_UID 无效）' };
    const isFans = kind === 'fans';
    const r = await this.enqueue(() => this.api(isFans ? '/aweme/v1/web/user/follower/list/' : '/aweme/v1/web/user/following/list/', {
      sec_user_id: secUid, user_id: prof.uid || '', count, offset, source: 'channel_pc_web', scene: 1
    })).catch(() => null);
    if (!r) return { items: [], hasMore: false, total: 0, error: '接口无返回（关注/粉丝列表通常需要先登录抖音）' };
    if (r.status_code && r.status_code !== 0) return { items: [], hasMore: false, total: 0, error: '抖音返回错误 ' + r.status_code + '（可能需要登录或触发风控）' };
    const raw = (isFans ? r.followers : r.followings) || [];
    return { items: raw.map(normalizeUser), hasMore: !!r.has_more, total: r.total || 0 };
  }
  followingsOf(secUid, offset = 0, count = 20) { return this._relationOf(secUid, 'following', offset, count); }
  followersOf(secUid, offset = 0, count = 20) { return this._relationOf(secUid, 'fans', offset, count); }

  // 登录：抖音对被抓狠的身份不给登录入口，所以先清身份再在同一分区扫码；
  // 清之前把旧 cookie 存一份，扫码取消/超时就还回去，别把已登录的人踢下线
  // 先等队列排空再独占窗口（期间 paused 会挡住新任务），避免把抓取任务打断
  login() {
    return this.idle().then(async () => {
      this.paused = true;
      try { return await this._login(); } finally { this.paused = false; }
    });
  }

  async _login() {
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
      const user = await this._self().catch(() => null);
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

  logout() {
    return this.idle().then(async () => {
      this.paused = true;
      try { return await this._logout(); } finally { this.paused = false; }
    });
  }

  async _logout() {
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

// 优先取最高清晰度：4K/2K/1080p... 逐级降级；同分辨率再比码率、体积和画质档位。
function pickVideoSources(video) {
  const cands = [];
  const inferHeight = (...texts) => {
    const text = texts.filter(Boolean).join(' ').toLowerCase();
    const explicit = text.match(/(\d{3,4})\s*p?\b/);
    if (explicit) return Number(explicit[1]);
    if (/4k|2160/.test(text)) return 2160;
    if (/2k|1440/.test(text)) return 1440;
    return 0;
  };
  const addAddr = (addr, meta = {}) => {
    if (!addr || !Array.isArray(addr.url_list)) return;
    const urls = addr.url_list.filter((u) => typeof u === 'string' && /^https?:\/\//.test(u));
    if (!urls.length) return;
    const firstUrl = urls[0];
    let urlRatio = '';
    try { urlRatio = new URL(firstUrl).searchParams.get('ratio') || ''; } catch { }
    const w = Number(addr.width || addr.width_size || meta.width || 0);
    const h = Number(addr.height || addr.height_size || meta.height || 0)
      || inferHeight(addr.height, meta.height, addr.gear_name, meta.gearName, addr.ratio, urlRatio);
    const bitrate = Number(meta.bitrate || addr.bit_rate || 0);
    const size = Number(addr.data_size || 0);
    const quality = Number(meta.quality || addr.quality_type || 0);
    cands.push({ urls, w, h, area: w && h ? w * h : 0, bitrate, size, quality });
  };
  const list = Array.isArray(video.bit_rate) ? video.bit_rate : [];
  for (const b of list) {
    if (!b) continue;
    const meta = {
      bitrate: Number(b.bit_rate) || 0,
      quality: Number(b.quality_type) || 0,
      gearName: b.gear_name || '',
      width: Number(b.width) || 0,
      height: Number(b.height) || 0,
    };
    for (const k of ['play_addr', 'play_addr_h264', 'play_addr_265', 'play_addr_bytevc1']) addAddr(b[k], meta);
  }
  for (const k of ['play_addr_h264', 'play_addr_265', 'play_addr_bytevc1', 'play_addr']) {
    const a = video[k];
    if (a) {
      addAddr(a, {
        bitrate: Number(a.bit_rate) || 0,
        quality: Number(a.quality_type) || 0,
        gearName: a.gear_name || video.gear_name || '',
        width: Number(video.width) || 0,
        height: Number(video.height) || 0,
      });
    }
  }
  cands.sort((a, b) =>
    (b.h - a.h) || (b.area - a.area) || (b.bitrate - a.bitrate) || (b.size - a.size) || (b.quality - a.quality));
  const urls = [], seen = new Set();
  for (const c of cands) for (const u of c.urls) { if (!seen.has(u)) { seen.add(u); urls.push(u); } }
  const top = cands[0] || null;
  return { urls: urls.slice(0, 12), url: urls[0] || '', width: top ? top.w : 0, height: top ? top.h : 0 };
}

function normalizeAweme(a) {
  const st = a.statistics || {};
  const video = a.video || {};
  const mu = a.music || {};
  const bestVideo = pickVideoSources(video);
  const musicUrls = (mu.play_url && Array.isArray(mu.play_url.url_list) ? mu.play_url.url_list : [])
    .filter((u) => typeof u === 'string' && /^https?:\/\//.test(u));
  const musicUrl = musicUrls[0] || '';
  const imageUrlSets = (a.images || []).map((im) => (Array.isArray(im.url_list) ? im.url_list : [])
    .filter((u) => typeof u === 'string' && /^https?:\/\//.test(u)));
  const cover = (video.cover && video.cover.url_list) || (a.cover && a.cover.url_list) || [];
  const dyn = (video.dynamic_cover && video.dynamic_cover.url_list) || [];
  return {
    awemeId: a.aweme_id,
    desc: a.desc || '',
    createTime: a.create_time ? a.create_time * 1000 : 0,
    durationMs: video.duration || 0,
    width: Number(video.width || bestVideo.width || 0),
    height: Number(video.height || bestVideo.height || 0),
    coverUrl: cover[0] || '',
    dynamicCoverUrl: dyn[0] || '',
    likes: st.digg_count || 0,
    comments: st.comment_count || 0,
    collects: st.collect_count || 0,
    shares: st.share_count || 0,
    plays: st.play_count || 0,
    secUid: (a.author && a.author.sec_uid) || '',
    uid: String((a.author && (a.author.uid || a.author.id)) || ''),
    douyinId: String((a.author && (a.author.unique_id || a.author.account || a.author.douyin_id)) || ''),
    shortId: String((a.author && a.author.short_id) || ''),
    nickname: (a.author && a.author.nickname) || '',
    avatar: (a.author && a.author.avatar_larger && a.author.avatar_larger.url_list && a.author.avatar_larger.url_list[0]) || '',
    mixId: (a.mix_info && a.mix_info.mix_id) || '',
    mixTitle: (a.mix_info && a.mix_info.mix_name) || '',
    musicUrl,
    musicUrls,
    musicTitle: mu.title || '',
    musicAuthor: mu.author || '',
    musicDurationMs: mu.duration || 0,
    imageCount: (a.images && a.images.length) || 0,
    // 下载用：按清晰度从高到低排列的全部可用地址（首选最高清，失败时依次回退）
    videoUrls: bestVideo.urls,
    videoUrl: bestVideo.url,
    imageUrls: imageUrlSets.map((urls) => urls[urls.length - 1] || ''),
    imageUrlSets,
    isTop: isTopOf(a)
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

// 游客降级时接口可能仍返回 status_code=0，但首页整体停在旧游标，漏掉最新作品。
// 用本地确认下载过的最新 ID 做哨兵；该 ID 仍公开却不在首页时，不能把响应当成“没有更新”。
function feedMissingKnownLatest(local, items, toleranceMs = 6 * 3600 * 1000) {
  if (!local || !local.id || !Number(local.createTime) || !Array.isArray(items) || !items.length) return false;
  const localId = String(local.id);
  if (items.some((a) => String(a && a.awemeId) === localId)) return false;
  const remoteNewest = items.reduce((max, a) => Math.max(max, Number(a && a.createTime) || 0), 0);
  return Number(local.createTime) - remoteNewest > toleranceMs;
}

// 游标不动时先退避重试；全量补漏再用最近处理到的作品 ID 做一次定位续翻。
// 仍失败就明确标记未扫完，不能把抖音提前断页解释成“已到最后一页”。
function cursorRecoveryAction({ attempt = 0, locateResets = 0, fullScan = false, canLocate = false } = {}) {
  if (attempt < 2) return 'backoff';
  if (fullScan && canLocate && locateResets < 1) return 'locate';
  return 'fail';
}

function isAuthDyCode(code) {
  return [8, 2483].includes(Number(code) || 0);
}

function isRetryablePostError(err) {
  if (!err) return true;
  if (err.cancelled || isAuthDyCode(err.dyCode)) return false;
  const code = Number(err.dyCode) || 0;
  if (!code || code === 200 || code === 403 || code === 429 || code >= 500) return true;
  if ([9, 15, 2154].includes(code)) return true;
  return !!err.dyTimeout || /timeout|abort|network|failed to fetch|load failed/i.test(String(err.message || ''));
}

function riskBackoffMs(streak = 1) {
  const n = Math.max(1, Number(streak) || 1);
  return Math.min(90000, 8000 * (2 ** Math.min(n - 1, 4)));
}

module.exports = {
  Douyin, UA, isTopOf, VERSIONS, commonFor, feedMissingKnownLatest, cursorRecoveryAction,
  isAuthDyCode, isRetryablePostError, riskBackoffMs, parseDouyinTarget, extractDouyinUrl, pickVideoSources,
};
module.exports.default = new Douyin();
