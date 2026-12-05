'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let STATE = { stats: {}, scanning: false, sourceRoot: '', dataDir: '' };
let renderSeq = 0;
let feed = null;
let playerWork = null;
let playerQueue = [];
let albumIndex = 0;
let saveAt = 0;
let autoScan = false;

const DENSITY_KEY = 'idy-density';
function density() { return localStorage.getItem(DENSITY_KEY) || 'std'; }
function setDensity(v) { localStorage.setItem(DENSITY_KEY, v); }
function setDensityUI() {
  $$('[data-density]').forEach((b) => b.classList.toggle('on', b.dataset.density === density()));
}

function fmtCount(n) {
  n = Number(n || 0);
  if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
  if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万';
  return String(n);
}
function fmtDur(ms) {
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  return String(m).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}
function fmtTime(sec) {
  if (!Number.isFinite(sec)) return '00:00';
  const s = Math.floor(sec);
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}
function fmtBytes(b) {
  b = Number(b || 0);
  if (b >= 1e12) return (b / 1e12).toFixed(2) + ' TB';
  if (b >= 1e9) return (b / 1e9).toFixed(1) + ' GB';
  if (b >= 1e6) return (b / 1e6).toFixed(0) + ' MB';
  return (b / 1e3).toFixed(0) + ' KB';
}
function fmtDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function fmtYmd(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), 2400);
}
function avatarHTML(name, cls = '', id = '') {
  const ch = esc((name || '?').slice(0, 1));
  return `<div class="avatar ${cls}">${id ? `<img src="idy://avatar/${esc(id)}" onerror="this.remove()">` : ch}</div>`;
}
function authorAvatar(authorId) {
  return authorId ? `idy://avatar/${authorId}` : '';
}

let HY = '';
function hy(s) {
  const e = esc(s);
  if (!HY) return e;
  const q = esc(HY).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return e.replace(new RegExp(q, 'gi'), (m) => `<mark class="hl">${m}</mark>`);
}
function cardHTML(w) {
  const badge = w.kind === 'album' ? '<span class="badge album">图集</span>' : (w.mixId ? '<span class="badge mix">合集</span>' : '');
  const pin = w.pinned ? '<span class="badge pin">置顶</span>' : '';
  const text = w.desc || w.title || '无文案';
  const likes = w.likes > 0 ? `<span class="lk">♥ ${fmtCount(w.likes)}</span>` : '';
  return `<div class="card" data-work="${w.id}" data-dy="${w.dyId || ''}">
    <div class="cover">
      <div class="ph">▶</div>
      <img src="idy://thumb/${w.id}" loading="lazy" decoding="async" onload="this.previousElementSibling.style.display='none'" onerror="this.style.display='none'">
      <div class="cov-top">${badge}${pin}</div>
      <div class="cov-bot">${likes}${w.durationMs ? `<span class="dur">${fmtDur(w.durationMs)}</span>` : ''}</div>
    </div>
    <div class="card-info">
      <div class="card-desc">${hy(text)}</div>
      <div class="card-author"><span class="avatar" style="width:20px;height:20px;font-size:9px"><img src="idy://avatar/${w.authorId}" loading="lazy" onerror="this.remove()">${esc((w.author || '?')[0])}</span><span data-author="${w.authorId}">${hy(w.author)}</span><span class="date">${fmtDate(w.createdAt)}</span></div>
    </div>
  </div>`;
}

async function loadWorksPage(opt, offset, limit) {
  if (opt.mode === 'featured') return window.idy.featured(limit, offset);
  return window.idy.works({ ...opt, offset, limit });
}

class VirtualFeed {
  constructor(pageEl, opt) {
    this.page = pageEl;
    this.opt = opt;
    this.items = [];
    this.feedId = null;
    this.loading = false;
    this.done = false;
    this.cols = 4;
    this.rowH = 380;
    this.startRow = -1;
    this.onScroll = () => this.scroll();
    pageEl.addEventListener('scroll', this.onScroll, { passive: true });
    this.loadMore().then(() => this.layout());
  }
  destroy() { this.page.removeEventListener('scroll', this.onScroll); }

  async loadMore() {
    if (this.loading || this.done) return;
    this.loading = true;
    let rows;
    if (this.opt.mode === 'featured' || this.opt.mode === 'home' || this.opt.mode === 'new') {
      if (!this.feedId) {
        const r = await window.idy.feedStart({ mode: this.opt.mode === 'new' ? 'home' : this.opt.mode, kind: this.opt.kind || null, limit: 60 });
        this.feedId = r.feedId;
        rows = r.items;
      } else {
        rows = await window.idy.feedPage(this.feedId, this.items.length, 60);
      }
    } else {
      rows = await loadWorksPage(this.opt, this.items.length, 60);
    }
    this.items.push(...rows);
    if (rows.length < 60) this.done = true;
    this.loading = false;
    this.layout();
  }

  // 时间线跳转：把 index 之前的页先拉下来，再滚到那一行
  async jumpTo(index) {
    let guard = 60;
    while (this.items.length <= index && !this.done && guard-- > 0) await this.loadMore();
    if (this.startRow === -1) this.layout();
    const row = Math.floor(index / this.cols);
    const vspace = $('#vspace');
    const vTop = vspace ? vspace.getBoundingClientRect().top - this.page.getBoundingClientRect().top + this.page.scrollTop : 0;
    this.page.scrollTop = vTop + row * this.rowH;
    this.scroll(true);
  }

  async jumpToDate(y, m) {
    const hit = (w) => !w.pinned && (() => { const d = new Date(w.createdAt || 0); return d.getFullYear() === y && d.getMonth() + 1 === m; })();
    let guard = 60;
    let idx = this.items.findIndex(hit);
    while (idx < 0 && !this.done && guard-- > 0) { await this.loadMore(); idx = this.items.findIndex(hit); }
    if (idx < 0) return;
    await this.jumpTo(idx);
    // 用实际渲染出的首卡反推真实顶端索引，逐次校正
    for (let k = 0; k < 4; k++) {
      await new Promise((r) => setTimeout(r, 120));
      const first = document.querySelector('#vgrid .card');
      const realIdx = first ? this.items.findIndex((w) => w.id === first.dataset.work) : -1;
      if (realIdx < 0 || Math.abs(realIdx - idx) < this.cols) break;
      this.page.scrollTop += Math.floor((idx - realIdx) / this.cols) * this.rowH;
      this.scroll(true);
    }
  }

  layout() {
    const vspace = $('#vspace');
    const vgrid = $('#vgrid');
    if (!vspace || !vgrid) return;
    const width = vspace.clientWidth || 900;
    let cols = width >= 1500 ? 5 : width >= 1180 ? 4 : width >= 900 ? 3 : 2;
    const d = density();
    if (d === 'dense') cols += 1;
    if (d === 'loose') cols = Math.max(2, cols - 1);
    this.cols = cols;
    const gap = 16;
    this.cellW = (width - gap * (this.cols - 1)) / this.cols;
    this.coverH = this.cellW * 4 / 3;
    this.rowH = this.coverH + 72 + 22;
    const rows = Math.ceil(this.items.length / this.cols);
    vspace.style.height = Math.max(600, rows * this.rowH + 40) + 'px';
    vgrid.style.gridTemplateColumns = `repeat(${this.cols},minmax(0,1fr))`;
    vgrid.style.rowGap = '22px';
    vgrid.style.columnGap = gap + 'px';
    this.startRow = -1;
    this.scroll(true);
  }

  scroll(force = false) {
    const page = this.page;
    const vspace = $('#vspace');
    const vgrid = $('#vgrid');
    if (!vspace || !vgrid) return;
    const viewport = page.clientHeight;
    const vTop = vspace.getBoundingClientRect().top - page.getBoundingClientRect().top + page.scrollTop;
    const top = Math.max(0, page.scrollTop - vTop);
    const visible = Math.ceil(viewport / this.rowH) + 2;
    let start = Math.max(0, Math.floor(top / this.rowH) - 2);
    if (!force && start === this.startRow) return;
    this.startRow = start;
    const end = start + visible + 2;
    const slice = this.items.slice(start * this.cols, end * this.cols);
    vgrid.style.top = start * this.rowH + 'px';
    vgrid.innerHTML = slice.length ? slice.map(cardHTML).join('') : '';
    if (typeof SEL !== 'undefined' && SEL.ids.size) vgrid.querySelectorAll('.card').forEach((c) => c.classList.toggle('sel', SEL.ids.has(c.dataset.work)));
    if (page.scrollTop + viewport > vTop + (this.items.length / this.cols) * this.rowH - 700) this.loadMore();
  }
}

function pageShell(title, sub, extra = '') {
  return `<div class="feed-head"><div class="feed-title"><h2>${esc(title)}</h2><div class="desc">${esc(sub || '')}</div><div class="right-tools">${extra}</div></div></div>`;
}

function feedPage(mode) {
  const title = mode === 'featured' ? '精选' : '推荐';
  const sub = mode === 'featured' ? '每位作者取最新 4 条，每次进入重新洗牌' : '每次进入重新洗牌 · 没看过的优先 · 看完的降权';
  return `<div class="feed-head"><div class="feed-title"><h2>${title}</h2><div class="desc">${sub}</div>
    <div class="right-tools"><span class="muted" id="feedCount"></span>
      <div class="seg"><button data-density="dense">密</button><button data-density="std">标准</button><button data-density="loose">疏</button></div>
      <button class="btn sm ghost" id="selMode">多选</button></div></div>
    <div class="chips"><div class="chip active" data-kind="">全部</div><div class="chip" data-kind="video">视频</div><div class="chip" data-kind="album">图集</div></div></div>
    <div class="vwrap"><div class="vspace" id="vspace"><div class="vgrid" id="vgrid"></div></div></div>
    <button class="fab" id="feedRefresh" title="换一批">↻</button>`;
}

function startFeed(mode) {
  const build = () => {
    const kind = $('.chip.active')?.dataset.kind || '';
    if (feed) feed.destroy();
    $('#page').scrollTop = 0;
    feed = new VirtualFeed($('#page'), { mode, sort: 'new', kind: kind || null });
  };
  $$('.chip').forEach((c) => c.onclick = () => {
    $$('.chip').forEach((x) => x.classList.toggle('active', x === c));
    build();
  });
  const rf = $('#feedRefresh');
  if (rf) rf.onclick = () => build();
  const sm = $('#selMode');
  if (sm) sm.onclick = () => {
    SEL.on = !SEL.on;
    sm.textContent = SEL.on ? '退出多选' : '多选';
    if (!SEL.on) { SEL.ids.clear(); selBar(); $$('#vgrid .card.sel').forEach((c) => c.classList.remove('sel')); }
    toast(SEL.on ? '点卡片多选 · 再点一次取消' : '已退出多选');
  };
  $$('[data-density]').forEach((b) => b.onclick = () => {
    setDensity(b.dataset.density); setDensityUI();
    if (feed) feed.layout();
  });
  setDensityUI();
  build();
  const c = $('#feedCount');
  if (c) c.textContent = `${fmtCount(STATE.stats.works || 0)} 条本地作品`;
}

async function renderHome(mode) {
  $('#page').innerHTML = feedPage(mode);
  startFeed(mode);
  if (mode !== 'featured') {
    const ups = await window.idy.subUpdates().catch(() => []);
    if (ups.length) {
      const bar = document.createElement('div');
      bar.innerHTML = `<div class="sub-bar"><b>${ups.length} 位关注作者有新作品</b><span>${ups.slice(0, 4).map((u) => esc(u.name) + ' +' + u.dy_new_count).join(' · ')}</span><button class="btn sm" id="subGo">去看</button></div>`;
      $('.feed-head').prepend(bar.firstChild);
      $('#subGo').onclick = () => { window.idy.clearUpdates().catch(() => {}); location.hash = '#/authors'; };
    }
  }
}

async function renderAuthors() {
  const authors = await window.idy.authors({ limit: 200 });
  const page = $('#page');
  page.innerHTML = pageShell('关注', '本地作者库 · 关注状态为本地预留', `<span class="muted">${authors.length} 位作者</span>`) +
    `<div class="vwrap"><div class="author-list">${authors.map((a) => `
      <div class="author-row-card" data-author="${a.id}">
        ${avatarHTML(a.name, '', a.id)}
        <div style="min-width:0;flex:1"><div style="font-weight:600">${esc(a.name)}</div>
        <div class="muted" style="font-size:11px">${fmtCount(a.workCount)} 作品 · ${fmtCount(a.followerCount)} 粉丝</div></div>
        <button class="btn sm ghost">关注</button>
      </div>`).join('')}</div></div>`;
}

async function renderAuthor(id) {
  const a = await window.idy.author(id);
  if (!a) { toast('作者不存在'); return location.hash = '#/authors'; }
  const si = $('#searchInput');
  if (si) si.placeholder = '搜索 ' + a.name + ' 的作品';
  const tl = await window.idy.authorTimeline(id).catch(() => []);
  const page = $('#page');
  page.innerHTML = `
    <div class="banner">${a.avatar ? `<img src="idy://avatar/${a.id}" onerror="this.remove()">` : ''}</div>
    <div class="author-head">
      <div class="author-row">${avatarHTML(a.name, 'big-avatar', a.id)}
        <div style="flex:1"><div class="author-name">${esc(a.name)}</div>
          <div class="author-sub">${a.dyName && a.dyName !== a.name ? `抖音当前昵称：${esc(a.dyName)} · ` : ''}抖音号：${esc(a.douyin_id || '--')} · UID：${esc(a.uid || '--')}${a.secUid ? ` · SEC_UID：${esc(a.secUid.slice(0, 18))}…` : ''}</div>
          <div class="mini-stats">
            <span><b>${fmtCount(a.dyWorkCount || a.workCount)}</b> 抖音作品</span>
            <span><b>${fmtCount(a.dyLikeCount || a.likeCount)}</b> 获赞</span>
            <span><b>${fmtCount(a.dyFollowerCount || a.followerCount)}</b> 粉丝</span>
            <span><b>${fmtCount(a.dyFollowingCount || a.followingCount)}</b> 关注</span>
            <span class="muted">本地 ${fmtCount(a.workCount)} 条</span>
          </div>
        </div><button class="btn sm ghost" id="dySyncOne">${a.syncedAt ? '刷新抖音数据' : '同步抖音数据'}</button>
        <button class="btn sm ${a.subscribed ? '' : 'ghost'}" id="subBtn" style="margin-left:8px">${a.subscribed ? '已订阅更新' : '订阅更新'}</button>
        ${a.secUid ? '' : '<button class="btn sm ghost" id="secBtn" style="margin-left:8px">粘主页链接补置顶</button>'}</div>
      ${a.signature ? `<div class="muted" style="margin-top:10px;font-size:12px;white-space:pre-line">${esc(a.signature)}</div>` : ''}
      ${a.syncedAt ? `<div class="muted" style="margin-top:6px;font-size:11px">抖音数据同步于 ${new Date(a.syncedAt).toLocaleString()}</div>` : ''}
    </div>
    <div class="author-tabs"><div class="t on" data-atab="works">本地作品 ${a.workCount}</div><div class="t" data-atab="mixes">合集 ${a.mixes.length}</div></div>
    <div class="a-timeline" id="aTimeline">${tl.length ? `<div class="atl-items">${tl.map((t, i) => `${i === 0 || tl[i - 1].year !== t.year ? `<div class="atl-year">${t.year}</div>` : ''}<div class="atl-item" data-tl="${i}"><span class="atl-date">${fmtYmd(t.ts)}</span><i class="atl-dot" style="width:${5 + Math.min(5, Math.ceil(t.n / 8))}px;height:${5 + Math.min(5, Math.ceil(t.n / 8))}px"></i></div>`).join('')}</div>` : ''}</div>
    <div id="authorBody"></div>`;

  $('#subBtn').onclick = async () => {
    const v = await window.idy.subAuthor(a.id);
    toast(v ? '已订阅，首页会提示该作者新作品' : '已取消订阅');
    renderAuthor(id);
  };
  if ($('#secBtn')) $('#secBtn').onclick = async () => {
    const url = prompt('把这位作者在抖音的主页链接粘进来（形如 https://www.douyin.com/user/MS4wLjAB...）');
    if (!url) return;
    const r = await window.idy.dySetSec(a.id, url).catch((e) => ({ error: e.message }));
    if (!r || r.error) return toast(r && r.error ? r.error : '没识别到 SEC_UID');
    toast(`已定位账号，补到 ${r.tops || 0} 条置顶`);
    renderAuthor(id);
  };
  $('#dySyncOne').onclick = async () => {
    const btn = $('#dySyncOne');
    btn.textContent = '同步中…'; btn.disabled = true;
    await window.idy.dySyncAuthor(a.id);
    toast('抖音数据已同步（含置顶）');
    renderAuthor(id);
  };

  const body = $('#authorBody');
  let curFeed = null;
  const showWorks = () => {
    body.innerHTML = `<div class="vwrap" style="padding-right:${tl.length ? 34 : 0}px"><div class="vspace" id="vspace"><div class="vgrid" id="vgrid"></div></div></div>`;
    feed = new VirtualFeed(page, { authorId: a.id, sort: 'new' });
    curFeed = feed;
    markTl(0);
  };
  const showMixes = () => {
    if (feed) { feed.destroy(); feed = null; }
    $('#aTimeline').classList.add('hidden');
    body.innerHTML = a.mixes.length ? `<div class="mix-row" style="flex-wrap:wrap">${a.mixes.map((m) => `
      <div class="mix-card" data-mix="${m.id}" style="flex:0 0 220px"><div class="cover"><div class="ph">▤</div>
      <img src="${m.cover ? 'idy://thumb/' + m.id : ''}" onerror="this.style.display='none'"></div>
      <div class="mt">${esc(m.title)} · ${m.itemCount}</div></div>`).join('')}</div>` : `<div class="empty"><div class="big">▤</div>暂无合集</div>`;
  };
  $$('[data-atab]', page).forEach((t) => t.onclick = () => {
    $$('[data-atab]', page).forEach((x) => x.classList.toggle('on', x === t));
    t.dataset.atab === 'works' ? showWorks() : showMixes();
  });
  // 时间线：当前所在月份实心点，其余空心点
  let tlActive = -1;
  const markTl = (i) => {
    if (i === tlActive) return;
    tlActive = i;
    $$('.atl-item', page).forEach((x) => x.classList.toggle('on', Number(x.dataset.tl) === i));
  };
  const tlByScroll = () => {
    const d = document.querySelector('#vgrid .card .date')?.textContent || '';
    const m = d.match(/^(\d{4})-(\d{2})/);
    if (!m) return;
    const i = tl.findIndex((t) => t.year === Number(m[1]) && t.month === Number(m[2]));
    if (i >= 0) markTl(i);
  };  if (window._tlScroll) page.removeEventListener('scroll', window._tlScroll);
  window._tlScroll = tlByScroll;
  page.addEventListener('scroll', tlByScroll, { passive: true });
  const markTop = () => {
    const d = document.querySelector('#vgrid .card .date')?.textContent || '';
    const m = d.match(/^(\d{4})-(\d{2})/);
    if (!m) return;
    const i = tl.findIndex((t) => t.year === Number(m[1]) && t.month === Number(m[2]));
    if (i >= 0) markTl(i);
  };
  $$('[data-tl]', page).forEach((el) => el.onclick = async () => {
    const t = tl[Number(el.dataset.tl)];
    if (!curFeed || !t) return;
    markTl(Number(el.dataset.tl));
    toast(`跳到 ${fmtYmd(t.ts)} 起的作品`);
    await curFeed.jumpToDate(t.year, t.month);
    markTop();
  });
  showWorks();
}

async function renderMix(id) {
  const works = await window.idy.works({ mixId: id, limit: 200 });
  $('#page').innerHTML = pageShell('合集', `${works.length} 条`, `<button class="btn sm ghost" onclick="history.back()">返回</button>`) +
    `<div class="vwrap"><div class="grid">${works.map(cardHTML).join('')}</div></div>`;
}

async function renderSearch(query, tab = 'all', authorId = null, authorName = '') {
  HY = query;
  const res = await window.idy.search(query, { limit: 80, authorId: authorId || null });
  const page = $('#page');
  const works = tab === 'author' ? [] : res.items.filter((w) => tab === 'video' ? w.kind === 'video' : tab === 'album' ? w.kind === 'album' : true);
  page.innerHTML = `<div class="search-page">
    <div class="search-head">“${esc(query)}” · ${authorId ? `仅在 <b>${esc(authorName || '该作者')}</b> 的作品中搜索 · ` : ''}找到 ${res.total} 条作品${res.authors.length ? `、${res.authors.length} 位作者` : ''}${res.error ? ' · ' + esc(res.error) : ''}${authorId ? ` <span class="tag-pill" data-scope-clear>× 取消限定</span>` : ''}</div>
    <div class="search-tabs">${[['all', '综合'], ['video', '视频'], ['album', '图集'], ...(authorId ? [] : [['author', '作者']])].map(([k, v]) => `<div class="t ${tab === k ? 'on' : ''}" data-stab="${k}">${v}</div>`).join('')}</div>
    ${tab === 'author' || tab === 'all' ? `<div class="author-list">${res.authors.map((a) => `<div class="author-row-card" data-author="${a.id}">${avatarHTML(a.name, '', a.id)}<div><div style="font-weight:600">${esc(a.name)}</div><div class="muted" style="font-size:11px">${a.workCount} 作品</div></div></div>`).join('')}</div>` : ''}
    ${(res.collections || []).length && tab === 'all' ? `<div class="tag-row" style="margin:8px 0">${res.collections.map((c) => `<span class="tag-pill" data-col="${c.id}">⊞ ${esc(c.name)} ${c.count}</span>`).join('')}</div>` : ''}
    ${tab !== 'author' ? (works.length ? `<div class="grid">${works.map(cardHTML).join('')}</div>` : `<div class="empty"><div class="big">⌕</div>没有匹配的作品</div>`) : ''}
  </div>`;
  $$('[data-stab]', page).forEach((t) => t.onclick = () => renderSearch(query, t.dataset.stab, authorId, authorName));
  $$('[data-col]', page).forEach((t) => t.onclick = () => location.hash = '#/col/' + t.dataset.col);
  if (authorId) {
    const x = $('[data-scope-clear]', page);
    if (x) x.onclick = () => { location.hash = '#/search?q=' + encodeURIComponent(query); };
  }
}

async function renderMe() {
  const stats = STATE.stats;
  const his = await window.idy.history();
  const favs = await window.idy.favs();
  const dy = await window.idy.dyStatus().catch(() => ({ loggedIn: false, syncedAt: 0 }));
  const mine = await window.idy.dyMine().catch(() => ({ loggedIn: false }));
  const me = mine.user || null;
  const name = me ? me.nickname : '本地用户';
  const head = me && me.avatar
    ? `<div class="avatar" style="width:78px;height:78px"><img src="${esc(me.avatar)}" onerror="this.remove()"></div>`
    : avatarHTML('我', '');
  $('#page').innerHTML = `<div class="me-wrap">
    <div class="me-head">${head}<div><div style="font-size:22px;font-weight:600">${esc(name)}</div>
      <div class="muted" style="font-size:12px">${me ? `抖音号：${esc(me.douyinId || '--')}${me.signature ? ' · ' + esc(me.signature.slice(0, 34)) : ''}` : (dy.loggedIn ? '抖音已登录' : '未登录 · 数据仅保存在本机')}</div></div></div>
    <div class="login-card">${avatarHTML('抖', '')}<div><div class="lc-t">${dy.loggedIn ? '抖音账号已登录' : '登录抖音，同步点赞 · 收藏 · 关注'}</div>
      <div class="lc-d">${dy.loggedIn ? '点赞/收藏/关注已可直接打开，数据实时取自抖音' : '扫码登录后可拉取自己的点赞、收藏、关注；不登录也能同步作者公开数据'}</div></div>
      ${dy.loggedIn ? `<button class="btn ghost" id="meLogout">退出登录</button><button class="btn" id="meLogin">重新登录</button>` : `<button class="btn" id="meLogin">登录</button>`}</div>
    <div class="stat-grid">
      ${me ? `<div class="stat-cell" data-dylist="liked"><b>${fmtCount(me.favoritingCount)}</b><span>我的喜欢</span></div>
      <div class="stat-cell" data-dylist="following"><b>${fmtCount(me.followingCount)}</b><span>关注</span></div>
      <div class="stat-cell"><b>${fmtCount(me.followerCount)}</b><span>粉丝</span></div>
      <div class="stat-cell" data-dylist="collections" id="dyColCell"><b>…</b><span>我的收藏</span></div>` : ''}
      <div class="stat-cell"><b>${fmtCount(his.length)}</b><span>观看过</span></div><div class="stat-cell"><b>${fmtCount(favs.length)}</b><span>本地收藏</span></div>
      <div class="stat-cell"><b>${fmtCount(stats.works)}</b><span>本地视频</span></div><div class="stat-cell"><b>${fmtCount(stats.authors)}</b><span>作者</span></div></div>
    <div class="panel" style="margin-top:20px"><div class="panel-row"><span class="k">抖音数据同步</span><span class="v" id="dySyncVal">${dy.syncedAt ? '上次 ' + new Date(dy.syncedAt).toLocaleString() : '尚未同步'} · ${dy.authors} 位作者可用</span><button class="btn sm" id="meDySync">同步</button></div>
    <div class="panel-row"><span class="k">继续观看</span><span class="v">${his.length ? esc(his[0].title) : '暂无记录'}</span>${his.length ? `<button class="btn sm" data-work="${his[0].id}">继续</button>` : ''}</div>
    <div class="panel-row"><span class="k">最近收藏</span><span class="v">${favs.length ? esc(favs[0].title) : '暂无收藏'}</span>${favs.length ? `<button class="btn sm ghost" data-work="${favs[0].id}">查看</button>` : ''}</div></div>
  </div>`;
  $('#meLogin').onclick = async () => {
    const btn = $('#meLogin');
    btn.disabled = true; btn.textContent = '等待扫码…';
    toast('请在弹出的窗口扫码登录抖音');
    const r = await window.idy.dyLogin();
    toast(r.loggedIn ? `登录成功：${(r.user && r.user.nickname) || ''}` : (r.cancelled ? '已取消登录' : '未完成登录'));
    renderRoute();
  };
  const lo = $('#meLogout');
  if (lo) lo.onclick = async () => { await window.idy.dyLogout(); toast('已退出抖音账号，本地数据不受影响'); renderRoute(); };
  $$('[data-dylist]').forEach((c) => {
    c.style.cursor = 'pointer';
    c.onclick = () => { location.hash = '#/dy/' + c.dataset.dylist; };
  });
  const col = $('#dyColCell');
  if (col) window.idy.dyCollections(0, 20).then((r) => {
    const n = (r && r.items) ? r.items.length : 0;
    col.querySelector('b').textContent = n ? `${n}${r.hasMore ? '+' : ''}` : '0';
  }).catch(() => { col.querySelector('b').textContent = '0'; });
  $('#meDySync').onclick = async () => { $('#meDySync').disabled = true; $('#meDySync').textContent = '同步中…'; await window.idy.dySync(); toast('已开始同步抖音数据'); };
}

async function renderDyList(kind) {
  const title = { liked: '我的点赞', collections: '我的收藏', following: '我的关注' }[kind] || '抖音列表';
  const page = $('#page');
  const cacheKey = 'idy-dy-' + kind;
  const cached = (() => { try { return JSON.parse(localStorage.getItem(cacheKey) || '{}'); } catch { return {}; } })();
  page.innerHTML = pageShell(title, '数据实时取自抖音（需登录）', '<span class="muted" id="dyListCount">加载中…</span>') +
    `<div class="vwrap" id="dyListBody"><div class="empty"><div class="big">…</div>正在拉取</div></div>`;
  const st = await window.idy.dyStatus().catch(() => ({ loggedIn: false }));
  if (!st.loggedIn) {
    if ((cached.items || []).length) {
      $('#dyListCount').textContent = `离线镜像 · ${cached.items.length} 条 · ${cached.at ? fmtDate(cached.at) : ''}`;
      renderDyGrid(cached.items, kind);
      return;
    }
    $('#dyListBody').innerHTML = `<div class="empty"><div class="big">🔒</div>需要先登录抖音<div style="margin-top:12px"><button class="btn" id="dyListLogin">登录</button></div></div>`;
    $('#dyListLogin').onclick = async () => { const r = await window.idy.dyLogin(); if (r.loggedIn) renderRoute(); };
    $('#dyListCount').textContent = '未登录';
    return;
  }
  if (kind === 'following') {
    const r = await window.idy.dyFollowing(0, 40).catch(() => null);
    const items = (r && r.items) || [];
    $('#dyListCount').textContent = `${fmtCount((r && r.total) || items.length)} 位`;
    $('#dyListBody').innerHTML = items.length ? `<div class="author-list">${items.map((u) => `
      <div class="author-row-card" data-sec="${esc(u.secUid || '')}">
        <span class="avatar" style="width:44px;height:44px"><img src="${esc(u.avatar)}" onerror="this.remove()">${esc((u.nickname || '?')[0])}</span>
        <div style="min-width:0;flex:1"><div style="font-weight:600">${esc(u.nickname)}</div>
        <div class="muted" style="font-size:11px">${fmtCount(u.followerCount)} 粉丝 · ${esc((u.signature || '').slice(0, 30) || '--')}</div></div>
        <button class="btn sm ghost">抖音打开</button></div>`).join('')}</div>`
      : `<div class="empty"><div class="big">◌</div>没有关注任何账号</div>`;
    $$('.author-row-card[data-sec]').forEach((el) => {
      el.onclick = () => window.idy.openExternal('https://www.douyin.com/user/' + el.dataset.sec);
    });
    return;
  }
  const r = kind === 'liked'
    ? await window.idy.dyLiked(0, 20).catch(() => null)
    : await window.idy.dyCollections(0, 20).catch(() => null);
  const items = (r && r.items) || [];
  if (items.length) { try { localStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), items })); } catch { } }
  $('#dyListCount').textContent = `已拉取 ${items.length} 条${r && r.hasMore ? '（更多请到抖音查看）' : ''}`;
  renderDyGrid(items, kind);
}

function renderDyGrid(items, kind) {
  $('#dyListBody').innerHTML = items.length ? `<div class="grid">${items.map((w) => `
    <div class="card" data-dyopen="${esc(w.awemeId || '')}">
      <div class="cover">
        <img src="${esc(w.coverUrl)}" loading="lazy" onerror="this.style.display='none'">
        <div class="cov-top">${w.imageCount ? '<span class="badge album">图集</span>' : ''}</div>
        <div class="cov-bot"><span class="lk">♥ ${fmtCount(w.likes || 0)}</span></div></div>
      <div class="card-info"><div class="card-desc">${esc(w.desc || '无文案')}</div>
      <div class="card-author"><span>${esc(w.nickname || '')}</span><span class="date">${fmtDate(w.createTime)}</span></div></div>
    </div>`).join('')}</div>`
    : `<div class="empty"><div class="big">◌</div>${kind === 'liked' ? '还没有点赞的作品' : '还没有收藏的作品'}</div>`;
  $$('.card[data-dyopen]').forEach((el) => {
    el.onclick = () => window.idy.openExternal('https://www.douyin.com/video/' + el.dataset.dyopen);
  });
}

async function renderFavs() {
  const favs = await window.idy.favs();
  $('#page').innerHTML = pageShell('收藏', '本地收藏 · 云端收藏待登录', `<span class="muted">${favs.length} 条</span>`) +
    `<div class="vwrap">${favs.length ? `<div class="grid">${favs.map(cardHTML).join('')}</div>` : `<div class="empty"><div class="big">♡</div>还没有收藏，去视频页点星号</div>`}</div>`;
}

async function renderHistory() {
  const his = await window.idy.history();
  $('#page').innerHTML = pageShell('观看历史', '本地进度记忆', `<span class="muted">${his.length} 条</span>`) +
    `<div class="vwrap">${his.length ? his.map((w) => `<div class="panel-row" style="cursor:pointer" data-work="${w.id}">
      <div style="width:72px;height:96px;border-radius:5px;overflow:hidden;background:var(--card);flex:0 0 72px"><img src="idy://thumb/${w.id}" style="width:100%;height:100%;object-fit:cover" onerror="this.style.display='none'"></div>
      <div style="flex:1;min-width:0"><div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(w.title)}</div>
      <div class="muted" style="font-size:12px;margin-top:4px">${esc(w.author)} · ${fmtTime(w.posMs / 1000)} / ${fmtTime(w.durMs / 1000)}</div></div>
      <button class="btn sm">继续播放</button></div>`).join('') : `<div class="empty"><div class="big">◷</div>暂无观看记录</div>`}</div>`;
}

async function renderSettings() {
  const s = STATE.stats;
  const dy = await window.idy.dyStatus().catch(() => ({ loggedIn: false, syncedAt: 0, authors: 0 }));
  $('#page').innerHTML = `<div class="me-wrap" style="max-width:900px">
    <div class="feed-title"><h2>设置</h2></div>
    <div class="panel" style="margin-top:18px">
      <div class="panel-row"><span class="k">主题</span><span class="v" id="themeVal">${document.documentElement.dataset.theme === 'dark' ? '深色' : '浅色'}</span><button class="btn sm ghost" id="themeRow">切换</button></div>
      <div class="panel-row"><span class="k">界面缩放</span><span class="v" id="scaleVal">100%</span><button class="btn sm ghost" id="scaleDown">−</button><button class="btn sm ghost" id="scaleUp">＋</button></div>
      <div class="panel-row"><span class="k">数据目录</span><span class="v">${esc(STATE.dataDir)}</span><button class="btn sm ghost" onclick="window.idy.reveal('${STATE.dataDir.replace(/\\/g, '\\\\')}')">打开</button></div>
      <div class="panel-row"><span class="k">素材根（只读）</span><span class="v">${esc(STATE.sourceRoot)}</span></div>
      <div class="panel-row"><span class="k">素材体积</span><span class="v">${fmtBytes((s.bytes || 0))}</span></div>
      <div class="panel-row"><span class="k">数据库</span><span class="v">${esc(s.dbPath || '')}</span></div>
      <div class="panel-row"><span class="k">索引</span><span class="v">${s.authors} 作者 / ${fmtCount(s.works)} 视频 / ${fmtCount(s.albums)} 图集 / ${s.mixes} 合集</span><button class="btn sm" id="rebuildBtn">重建索引</button></div>
      <div class="panel-row"><span class="k">作者资料采集</span><span class="v" id="setDyVal">${dy.syncedAt ? '上次采集 ' + new Date(dy.syncedAt).toLocaleString() : '尚未采集'} · 头像/简介/抖音号按需补齐，作者姓名保持本地名不变</span><button class="btn sm" id="dySyncAll">采集/更新</button><button class="btn sm ghost hidden" id="dyStop" style="margin-left:6px">停止</button></div>
      <div class="panel-row"><span class="k">图集背景音乐</span><span class="v" id="musicVal">--</span><button class="btn sm" id="musicBtn">采集音乐</button></div>
      <div class="panel-row"><span class="k">作者置顶补齐</span><span class="v" id="pinsVal">慢速逐位作者拉取，失败会给出原因</span><button class="btn sm" id="pinsBtn">补齐置顶</button><button class="btn sm ghost hidden" id="pinsStop" style="margin-left:6px">停止</button><button class="btn sm ghost" id="pinsBulk" style="margin-left:6px">批量粘链接</button></div>
      <div class="panel-row"><span class="k">账号与安全</span><span class="v">${dy.loggedIn ? '抖音已登录（可拉取我的点赞/收藏/关注）' : '未登录'}</span><button class="btn sm ghost" id="setLogin">${dy.loggedIn ? '退出登录' : '登录抖音'}</button></div>
      <div class="panel-row"><span class="k">自动重扫</span><span class="v" id="autoVal">--</span><button class="btn sm ghost" id="autoBtn">切换</button></div>
      <div class="panel-row"><span class="k">缩略图预热</span><span class="v" id="thumbVal">未运行</span><button class="btn sm" id="thumbBtn">开始预热</button></div>
      <div class="panel-row"><span class="k">导出 CSV</span><span class="v">作品 / 作者 / 观看记录</span><button class="btn sm ghost" data-csv="works">作品</button><button class="btn sm ghost" data-csv="authors">作者</button><button class="btn sm ghost" data-csv="watch">观看</button></div>
      <div class="panel-row"><span class="k">运行错误</span><span class="v" id="errVal">--</span><button class="btn sm ghost" id="errBtn">刷新</button></div>
      <div id="errList" style="padding:0 18px 12px"></div>
    </div>
    <div class="panel"><div class="panel-row"><span class="k">播放内核</span><span class="v">Chromium 原生 video（临时）；libmpv 将在 M0 接入</span></div>
    <div class="panel-row"><span class="k">版本</span><span class="v">0.1.0-dev · schema v1</span></div></div>
    <div class="panel" style="margin-top:16px"><div class="panel-row"><span class="k">抖音接口自检</span><span class="v" id="probeVal">未检测</span><button class="btn sm" id="probeBtn">开始检测</button></div>
    <div id="probeList" style="padding:2px 18px 12px"></div></div>
  </div>`;
  $('#themeRow').onclick = toggleTheme;
  $('#setLogin').onclick = async () => {
    if (dy.loggedIn) { await window.idy.dyLogout(); toast('已退出抖音账号'); return renderRoute(); }
    const btn = $('#setLogin');
    btn.disabled = true; btn.textContent = '等待扫码…';
    const r = await window.idy.dyLogin();
    toast(r.loggedIn ? `登录成功：${(r.user && r.user.nickname) || ''}` : (r.cancelled ? '已取消登录' : '未完成登录'));
    renderRoute();
  };
  let scale = Number(localStorage.getItem('idy-scale') || 1);
  const apply = () => { $('#scaleVal').textContent = Math.round(scale * 100) + '%'; document.documentElement.style.zoom = scale; localStorage.setItem('idy-scale', scale); };
  apply();
  $('#scaleUp').onclick = () => { scale = Math.min(2, scale + 0.1); apply(); };
  $('#scaleDown').onclick = () => { scale = Math.max(0.6, scale - 0.1); apply(); };
  $('#probeBtn').onclick = async () => {
    const btn = $('#probeBtn');
    btn.disabled = true; btn.textContent = '检测中…';
    $('#probeVal').textContent = '正在逐项请求抖音接口';
    const rows = await window.idy.dyProbe();
    const okN = rows.filter((r) => r.ok).length;
    $('#probeVal').textContent = `${okN} / ${rows.length} 可用`;
    $('#probeList').innerHTML = rows.map((r) => `<div class="probe-row">
      <span class="probe-dot ${r.ok ? 'ok' : r.needsLogin ? 'lock' : 'bad'}"></span>
      <span style="flex:0 0 210px">${esc(r.label)}</span>
      <span class="${r.ok ? '' : 'muted'}" style="flex:1">${esc(r.note || (r.ok ? '可用' : r.needsLogin ? '需登录' : '失败'))}</span>
      <span class="muted">${r.ok ? '已通' : r.needsLogin ? '待登录' : '异常'}</span></div>`).join('');
    btn.disabled = false; btn.textContent = '重新检测';
  };
  $('#dySyncAll').onclick = async () => {
    $('#dySyncAll').disabled = true;
    $('#dySyncAll').textContent = '同步中…';
    $('#dyStop').classList.remove('hidden');
    await window.idy.dySync();
    toast('已开始同步抖音数据，可在后台运行');
  };
  $('#dyStop').onclick = async () => {
    await window.idy.dySyncStop();
    $('#dyStop').classList.add('hidden');
    toast('已请求停止，处理完当前作者即停');
  };
  const showMusicStats = async () => {
    const st = await window.idy.musicStats().catch(() => null);
    if (!st) return;
    $('#musicVal').textContent = `${st.ok} / ${st.withId} 个图集已有音乐（${st.nopay} 个原声版权受限、${st.gone} 个作品已删、${st.nomusic} 个模板无音频）`;
  };
  showMusicStats();
  $('#musicBtn').onclick = async () => {
    const btn = $('#musicBtn');
    btn.disabled = true; btn.textContent = '采集中…';
    $('#musicVal').textContent = '正在逐个拉取图集原声…';
    const onProg = (p) => { $('#musicVal').textContent = `已处理 ${p.done}/${p.total} · 成功 ${p.ok} · 跳过 ${p.fail}`; };
    window.idy.onMusicProgress(onProg);
    await window.idy.musicCollect().catch(() => null);
    btn.disabled = false; btn.textContent = '重新采集';
    await showMusicStats();
  };
  $('#pinsBtn').onclick = async () => {
    const btn = $('#pinsBtn');
    btn.disabled = true; btn.textContent = '补齐中…';
    $('#pinsStop').classList.remove('hidden');
    $('#pinsVal').textContent = '准备中…（每位作者间隔 8 秒，已完成的自动跳过）';
    window.idy.onPinsProgress((p) => {
      $('#pinsVal').textContent = `${p.done}/${p.total} · ${p.name || ''}${p.reason ? ' · ' + p.reason : ''} · 已补 ${p.tops} 条置顶${p.failed ? ' · 失败 ' + p.failed : ''}`;
    });
    const r = await window.idy.dySyncPins().catch((e) => ({ error: e.message }));
    btn.disabled = false; btn.textContent = '补齐置顶';
    $('#pinsStop').classList.add('hidden');
    if (!r || r.error) return toast('补齐失败：' + ((r && r.error) || ''));
    const fails = (r.failures || []).slice(0, 4).map((f) => f.name + '：' + f.reason).join('；');
    $('#pinsVal').textContent = `完成 ${r.ok}/${r.total} 位作者，共 ${r.tops} 条置顶${r.failed ? `；失败 ${r.failed} 位` : ''}${fails ? '。原因：' + fails : ''}`;
    toast(r.failed ? `有 ${r.failed} 位作者失败，详情见设置页` : '作者置顶已补齐');
    STATE = await window.idy.state();
    renderRoute();
  };
  $('#pinsBulk').onclick = async () => {
    const txt = prompt('把无法自动定位的作者主页链接粘进来，可多行：\n（抖音 App 里作者主页 → 分享 → 复制链接，或在网页版复制地址栏）');
    if (!txt) return;
    $('#pinsVal').textContent = '正在按昵称对号入座…';
    const r = await window.idy.dySetSecBulk(txt).catch((e) => ({ ok: false, error: e.message }));
    if (!r || !r.ok) return toast((r && r.error) || '没识别到链接');
    const un = (r.unmatched || []).map((x) => x.nick).join('、');
    $('#pinsVal').textContent = `已认领 ${r.matched.length} 位作者${un ? '，对不上名字：' + un : ''}。点了「补齐置顶」才会写入。`;
    toast(`认领 ${r.matched.length} 位`);
  };
  $('#pinsStop').onclick = async () => { await window.idy.dyPinsStop(); toast('已请求停止，当前作者处理完即停'); };
  $('#rebuildBtn').onclick = async () => {    if (!confirm('重建索引会重新扫描素材目录，期间可继续浏览。继续？')) return;
    await window.idy.scan();
    toast('已开始重建索引');
  };
  const showAuto = async () => {
    const r = await window.idy.autoScan().catch(() => null);
    autoScan = !!(r && r.on);
    $('#autoVal').textContent = autoScan ? '每 30 分钟自动扫一次新文件' : '关闭';
  };
  showAuto();
  $('#autoBtn').onclick = async () => {
    autoScan = await window.idy.setAutoScan(!autoScan);
    await showAuto();
    toast(autoScan ? '已开启自动重扫' : '已关闭自动重扫');
  };
  $('#thumbBtn').onclick = async () => {
    $('#thumbVal').textContent = '预热中…';
    window.idy.onThumbs((p) => { $('#thumbVal').textContent = `${p.done} / ${p.total}`; });
    await window.idy.prewarmThumbs().catch(() => null);
  };
  $$('[data-csv]').forEach((b) => b.onclick = async () => {
    const r = await window.idy.exportCsv(b.dataset.csv);
    toast(!r ? '已取消导出' : '已导出 ' + r.n + ' 条：' + r.path);
  });
  const showErrs = async () => {
    const e = await window.idy.errorsRecent().catch(() => ({ last: [], blocked: 0 }));
    const last = (e.last || []).slice(-6).reverse();
    $('#errVal').textContent = `主进程错误 ${e.runtime || '0 条'} · 深链拦截 ${e.blocked || 0} 次`;
    $('#errList').innerHTML = last.length ? last.map((m) => `<div class="probe-row"><span class="probe-dot bad"></span>
      <span style="flex:1;word-break:break-all" class="muted">${esc(m).slice(0, 240)}</span></div>`).join('') : '<div class="muted" style="padding:6px 0">没有崩溃或异常记录</div>';
  };
  showErrs();
  $('#errBtn').onclick = showErrs;
}

async function renderSource() {
  const s = STATE.stats;
  $('#page').innerHTML = `<div class="me-wrap" style="max-width:900px"><div class="feed-title"><h2>数据源</h2><div class="desc">本地 Provider · 只读</div></div>
    <div class="panel"><div class="panel-row"><span class="k">状态</span><span class="v">${STATE.scanning ? '<span class="spin"></span> 扫描中' : '已就绪'}</span></div>
    <div class="panel-row"><span class="k">根目录</span><span class="v">${esc(STATE.sourceRoot)}</span></div>
    <div class="panel-row"><span class="k">最近扫描</span><span class="v">${esc(s.lastScan || '尚未扫描')}</span></div>
    <div class="panel-row"><span class="k">统计</span><span class="v">${s.authors} 作者 / ${fmtCount(s.works)} 视频 / ${fmtCount(s.albums)} 图集 / ${s.mixes} 合集 / ${fmtBytes(s.bytes)}</span></div>
    <div class="panel-row"><span class="k">操作</span><button class="btn sm" id="scanNow">立即扫描</button></div></div></div>`;
  $('#scanNow').onclick = async () => { await window.idy.scan(); toast('已开始扫描'); };
}

/* ---------- 合集 / 标签 ---------- */
async function renderCollections() {
  const list = await window.idy.colList();
  const cols = list.filter((c) => c.kind !== 'tag');
  const tags = list.filter((c) => c.kind === 'tag');
  $('#page').innerHTML = pageShell('合集', '本地整理 · 合集给整本，标签给单条', `<button class="btn sm" id="colNew">＋ 新建合集</button><button class="btn sm ghost" id="tagNew">＋ 新建标签</button>`) +
    `<div class="vwrap"><div class="col-sec"><h3>合集 ${cols.length}</h3><div class="mix-row" style="flex-wrap:wrap">${cols.map((c) => `
      <div class="mix-card" data-col="${c.id}" style="flex:0 0 200px"><div class="cover"><div class="ph">⊞</div></div>
      <div class="mt">${esc(c.name)} · ${c.count}</div></div>`).join('') || '<div class="muted">还没有合集</div>'}</div></div>
    <div class="col-sec"><h3>标签 ${tags.length}</h3><div class="tag-row">${tags.map((c) => `<span class="tag-pill" data-col="${c.id}">${esc(c.name)} ${c.count}</span>`).join('') || '<div class="muted">还没有标签</div>'}</div></div></div>`;
  $('#colNew').onclick = async () => {
    const name = prompt('合集名称');
    if (!name) return;
    await window.idy.colSave(name, null, 'collection');
    renderCollections();
  };
  $('#tagNew').onclick = async () => {
    const name = prompt('标签名称（可给单条作品打）');
    if (!name) return;
    await window.idy.colSave(name, null, 'tag');
    renderCollections();
  };
  $$('[data-col]').forEach((el) => el.onclick = () => location.hash = '#/col/' + el.dataset.col);
}

async function renderCol(id) {
  const list = await window.idy.colList();
  const c = list.find((x) => x.id === id);
  if (!c) { toast('合集不存在'); return location.hash = '#/collections'; }
  if (feed) { feed.destroy(); feed = null; }
  const works = await window.idy.colWorks(id, 0, 300);
  $('#page').innerHTML = pageShell(c.name, `${c.count} 条作品`, `<button class="btn sm ghost" id="colRename">重命名</button><button class="btn sm ghost" id="colDel">删除</button><button class="btn sm ghost" onclick="history.back()">返回</button>`) +
    (works.length ? `<div class="vwrap"><div class="grid">${works.map(cardHTML).join('')}</div></div>` : `<div class="empty"><div class="big">⊞</div>空合集</div>`);
  $('#colRename').onclick = async () => { const name = prompt('新名称', c.name); if (name) { await window.idy.colSave(name, id); renderCol(id); } };
  $('#colDel').onclick = async () => { if (!confirm(`删除合集「${c.name}」？（作品文件不受影响）`)) return; await window.idy.colDel(id); location.hash = '#/collections'; };
}

async function openCollectionPicker(workId) {
  const list = await window.idy.colList();
  const hasRows = await window.idy.colOfWork(workId) || [];
  const has = hasRows.map((x) => x.id);
  showCtx(Math.round(window.innerWidth / 2 - 100), 180, [
    ...list.map((c) => ({
      label: (has.includes(c.id) ? '✓ ' : '') + c.name, hint: c.kind === 'tag' ? '标签' : `${c.count} 条`,
      run: async () => { has.includes(c.id) ? await window.idy.colRemove(c.id, workId) : await window.idy.colAdd(c.id, workId); toast('已更新合集'); }
    })),
    { sep: true },
    { label: '＋ 新建合集', run: async () => { const name = prompt('合集名称'); if (name) { const r = await window.idy.colSave(name, null); if (r) await window.idy.colAdd(r.id, workId); toast('已加入新合集'); } } }
  ]);
}

/* ---------- 统计 ---------- */
async function renderStats() {
  const s = await window.idy.statsOverview();
  const days = (s.days || []).slice().reverse();
  const maxN = Math.max(1, ...days.map((d) => d.n));
  const kinds = s.kinds || {};
  const kN = Math.max(1, ...Object.values(kinds));
  $('#page').innerHTML = pageShell('观看统计', '本地累计 · 记录来自实际播放', `<button class="btn sm ghost" id="stCsv">导出 CSV</button>`) +
    `<div class="me-wrap" style="max-width:960px">
      <div class="stat-grid-lg">
        <div class="cell"><b>${fmtCount(s.watched)}</b><span>看过作品</span></div>
        <div class="cell"><b>${fmtCount(s.finished)}</b><span>完整看完</span></div>
        <div class="cell"><b>${Math.round((s.totalMs || 0) / 60000)}</b><span>累计分钟</span></div>
        <div class="cell"><b>${days.length}</b><span>最近天数</span></div>
      </div>
      <div class="panel"><div class="panel-row"><span class="k">按天观看</span><span class="v">${days.length ? '最近 ' + days.length + ' 天有记录' : ''}</span></div>
        <div class="bars" style="padding:0 18px 14px">
          ${days.slice(-10).map((d) => `<div class="bar-row"><span>${new Date(d.day).toLocaleDateString()}</span><div class="bar-track"><div class="bar-fill" style="width:${Math.round(d.n / maxN * 100)}%"></div></div><span>${d.n} 条</span></div>`).join('') || '<div class="muted">暂无记录</div>'}
        </div>
      </div>
      <div class="panel"><div class="panel-row"><span class="k">类型分布</span></div><div class="bars" style="padding:0 18px 14px">
        ${['video', 'album'].map((k) => `<div class="bar-row"><span>${k === 'video' ? '视频' : '图集'}</span><div class="bar-track"><div class="bar-fill" style="width:${Math.round((kinds[k] || 0) / kN * 100)}%"></div></div><span>${kinds[k] || 0}</span></div>`).join('')}
      </div></div>
      <div class="panel"><div class="panel-row"><span class="k">看得最多的作者</span></div><div class="bars" style="padding:0 18px 14px">
        ${(s.topAuthors || []).map((a) => `<div class="bar-row"><span data-author-link="${1}" class="muted" style="overflow:hidden;text-overflow:ellipsis">${esc(a.name)}</span><div class="bar-track"><div class="bar-fill" style="width:${Math.round(a.n / Math.max(1, s.topAuthors[0].n) * 100)}%"></div></div><span>${a.n}</span></div>`).join('') || '<div class="muted">暂无</div>'}
      </div></div>
    </div>`;
  $('#stCsv').onclick = async () => { const r = await window.idy.exportCsv('watch'); toast(!r ? '已取消导出' : '已导出 ' + r.n + ' 条：' + r.path); };
}

async function renderRoute() {
  if (feed) { feed.destroy(); feed = null; }
  const token = ++renderSeq;
  const hash = location.hash || '#/home';
  const route = hash.split('?')[0];
  HY = '';
  const si = $('#searchInput');
  if (si) si.placeholder = '搜索作品、作者';
  $$('.rail-item').forEach((r) => r.classList.toggle('active', r.dataset.route === route));

  let fn;
  if (route === '#/featured') fn = () => renderHome('featured');
  else if (route === '#/home' || route === '#/') fn = () => renderHome('new');
  else if (route === '#/authors') fn = renderAuthors;
  else if (route.startsWith('#/author/')) fn = () => renderAuthor(decodeURIComponent(route.split('/')[2]));
  else if (route.startsWith('#/mix/')) fn = () => renderMix(decodeURIComponent(route.split('/')[2]));
  else if (route.startsWith('#/search')) {
    const sp = new URLSearchParams(hash.split('?')[1] || '');
    const q = sp.get('q') || '';
    const aid = sp.get('author') || '';
    const aname = sp.get('aname') || '';
    fn = () => renderSearch(q, 'all', aid || null, aname);
  } else if (route === '#/me') fn = renderMe;
  else if (route.startsWith('#/dy/')) fn = () => renderDyList(route.split('/')[2]);
  else if (route === '#/fav') fn = renderFavs;
  else if (route === '#/history') fn = renderHistory;
  else if (route === '#/settings') fn = renderSettings;
  else if (route === '#/collections') fn = renderCollections;
  else if (route.startsWith('#/col/')) fn = () => renderCol(decodeURIComponent(route.split('/')[2]));
  else if (route === '#/stats') fn = renderStats;
  else if (route === '#/source') fn = renderSource;
  else fn = () => renderHome('new');
  try {
    await fn();
  } catch (e) {
    if (token !== renderSeq) return;
    $('#page').innerHTML = `<div class="empty"><div class="big">!</div>页面加载失败：${esc(e.message)}</div>`;
  }
}

/* ---------- player ---------- */
const VOL_KEY = 'idy-volume';
function savedVolume() {
  const raw = localStorage.getItem(VOL_KEY);
  const v = Number(raw);
  if (raw === null || !Number.isFinite(v)) return 0.3;
  return Math.min(1, Math.max(0, v));
}
function setVolume(v) {
  const n = Math.min(1, Math.max(0, Number(v) || 0));
  localStorage.setItem(VOL_KEY, String(n));
  const vid = $('#vid');
  if (vid) vid.volume = n;
  const bgm = $('#bgm');
  if (bgm) bgm.volume = n;
  const slider = $('#vol');
  if (slider) slider.value = n;
  const mb = $('#muteBtn');
  if (mb) mb.textContent = n === 0 ? '🔇' : '🔊';
}

function openWork(id) {
  playerQueue = feed && feed.items.length && feed.items.some((x) => x.id === id) ? feed.items : [];
  const w = playerQueue.find((x) => x.id === id);
  if (w) return openPlayer(w);
  window.idy.work(id).then(async (full) => {
    if (!full) return;
    if (!playerQueue.length) await restoreQueue(id);
    openPlayer(full);
  });
}

function saveQueueLS() {
  try { localStorage.setItem('idy-queue', JSON.stringify(playerQueue.slice(0, 100).map((x) => x.id))); } catch { }
}
async function restoreQueue(keepId) {
  try {
    const ids = JSON.parse(localStorage.getItem('idy-queue') || '[]');
    if (!ids.length || !ids.includes(keepId)) return;
    const rows = await Promise.all(ids.map((i) => window.idy.work(i).catch(() => null)));
    playerQueue = rows.filter(Boolean);
  } catch { }
}

function switchWork(dir) {
  if (!playerWork) return;
  if (feed && feed.items.length) playerQueue = feed.items;
  const i = playerQueue.findIndex((x) => x.id === playerWork.id);
  if (i >= 0 && playerQueue[i + dir]) { bumpStage(dir); return openPlayer(playerQueue[i + dir], true); }
  if (dir > 0 && feed && !feed.done) {
    feed.loadMore().then(() => { playerQueue = feed.items; switchWork(dir); });
    return;
  }
  toast(dir > 0 ? '已经是最后一条了' : '已经是第一条了');
}

function bumpStage(dir) {
  const st = $('#stage');
  if (!st) return;
  st.classList.remove('sw-up', 'sw-down');
  void st.offsetWidth;
  st.classList.add(dir > 0 ? 'sw-up' : 'sw-down');
  setTimeout(() => st.classList.remove('sw-up', 'sw-down'), 280);
}

/* 图集背景音乐 */
let bgmOn = true;
let albumTimer = 0;
let albumPaused = false;
let transcoding = false;
function stopAlbumAuto() {
  if (albumTimer) { clearInterval(albumTimer); albumTimer = 0; }
}
function setAlbumPaused(v) {
  albumPaused = v;
}
function toggleAlbumPause() {
  if (!playerWork || playerWork.kind !== 'album') return;
  const a = $('#bgm');
  if (albumPaused) {
    setAlbumPaused(false);
    startAlbumAuto();
    if (bgmOn && a && a.src) a.play().catch(() => { });
    toast('继续播放');
  } else {
    setAlbumPaused(true);
    stopAlbumAuto();
    if (a) a.pause();
    toast('已暂停');
  }
}
function startAlbumAuto() {
  stopAlbumAuto();
  if (albumPaused) return;
  albumTimer = setInterval(() => {
    const imgs = (playerWork && playerWork.images) || [];
    if (playerWork && playerWork.kind === 'album' && imgs.length > 1) {
      // 一轮看到最后一张 → 记「看完」，这类图集在首页会被降权
      if (albumIndex >= imgs.length - 1) window.idy.saveWatch(playerWork.id, imgs.length, imgs.length, true);
      albumIndex = (albumIndex + 1) % imgs.length;
      showAlbumImage();
    }
  }, 4000);
}
function stopBgm() {
  stopAlbumAuto();
  const a = $('#bgm');
  if (!a) return;
  a.pause();
  a.removeAttribute('src');
  a.load();
  $('#bgmBtn').classList.add('hidden');
}
let bgmMissing = false;
async function playAlbumBgm(w) {
  const a = $('#bgm');
  const btn = $('#bgmBtn');
  bgmMissing = false;
  const m = await window.idy.albumMusic(w.id).catch(() => null);
  if (!m || !playerWork || playerWork.id !== w.id) {
    // 没音乐也把按钮显示出来：点一下可以手动选本地音频
    bgmMissing = true;
    btn.classList.remove('hidden', 'on');
    btn.title = '这条图集没有背景音乐，点击手动选择本地音频';
    $('#bgmName').textContent = '无BGM';
    return;
  }
  a.src = m.url;
  a.volume = savedVolume();
  a.muted = !bgmOn;
  btn.classList.remove('hidden');
  btn.classList.toggle('on', bgmOn);
  btn.title = [m.title || '原声', m.author].filter(Boolean).join(' · ');
  $('#bgmName').textContent = m.title ? (m.title.length > 10 ? m.title.slice(0, 10) + '…' : m.title) : '原声';
  a.play().catch(() => { });
}
$('#albumImg').onclick = () => toggleAlbumPause();
$('#bgmBtn').onclick = async () => {
  if (bgmMissing && playerWork) {
    const r = await window.idy.pickMusic(playerWork.id).catch(() => null);
    if (!r || !r.url) return;
    bgmMissing = false;
    const a = $('#bgm');
    a.src = r.url;
    a.muted = !bgmOn;
    a.play().catch(() => { });
    $('#bgmBtn').classList.add('on');
    $('#bgmName').textContent = (r.title || '本地音频').slice(0, 10);
    toast('已换上本地背景音乐');
    return;
  }
  bgmOn = !bgmOn;
  const a = $('#bgm');
  a.muted = !bgmOn;
  $('#bgmBtn').classList.toggle('on', bgmOn);
  if (bgmOn) a.play().catch(() => { });
};

/* 队列可视化 */
function renderQueue() {
  const list = $('#pqList');
  if (!list) return;
  const q = playerQueue || [];
  $('#pqCount').textContent = q.length ? `第 ${q.findIndex((x) => x.id === playerWork?.id) + 1} / ${q.length}` : '空';
  list.innerHTML = q.slice(0, 120).map((x) => `<div class="pq-item ${playerWork && x.id === playerWork.id ? 'on' : ''}" data-qi="${x.id}">
    <img src="idy://thumb/${x.id}" loading="lazy" onerror="this.style.visibility='hidden'">
    <span>${esc(x.desc || x.title || x.filename || '无文案')}</span></div>`).join('');
  list.querySelectorAll('[data-qi]').forEach((el) => el.onclick = () => {
    const it = playerQueue.find((x) => x.id === el.dataset.qi);
    if (it) openPlayer(it, true);
  });
}
$('#queueBtn').onclick = () => {
  const qp = $('#queuePanel');
  qp.classList.toggle('hidden');
  if (!qp.classList.contains('hidden')) renderQueue();
};
$('#colBtn').onclick = () => playerWork && openCollectionPicker(playerWork.id);
$('#dyJumpBtn').onclick = () => playerWork && playerWork.dyId && window.idy.openExternal('https://www.douyin.com/video/' + playerWork.dyId);
$('#shotBtn').onclick = async () => {
  if (!playerWork) return;
  if (playerWork.kind === 'album') {
    const r = await window.idy.saveAlbumImage(playerWork.id, albumIndex);
    return toast(!r ? '已取消' : (r.path ? '已保存原图：' + r.path : '保存失败'));
  }
  const v = $('#vid');
  if (!v.videoWidth) return toast('画面还没就绪');
  const c = document.createElement('canvas');
  c.width = v.videoWidth; c.height = v.videoHeight;
  c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
  const r = await window.idy.saveFrame(`${playerWork.id}-${Math.round((v.currentTime || 0) * 1000)}`, c.toDataURL('image/png'));
  toast(!r ? '已取消' : '已保存截帧：' + r.path);
};
$('#gifBtn').onclick = async () => {
  if (!playerWork || playerWork.kind === 'album') return;
  toast('正在生成 2 秒 GIF…');
  const r = await window.idy.makeGif(playerWork.id, $('#vid').currentTime || 0);
  toast(!r ? '已取消' : (r.path ? '已生成：' + r.path : 'GIF 失败：' + (r.error || '')));
};

function renderPlayerInfo(w) {
  $('#pInfoName').textContent = w.author || '';
  $('#pInfoDate').textContent = w.createdAt ? '发布于 ' + fmtDate(w.createdAt) : '';
  $('#pInfoAvatar').innerHTML = w.authorId
    ? `<img src="idy://avatar/${w.authorId}" onerror="this.parentElement.textContent='${esc((w.author || 'A')[0])}'">`
    : 'A';
  const cleanDesc = (w.desc || w.title || '').replace(/#[\u4e00-\u9fa5A-Za-z0-9_]+/g, ' ').replace(/\s+/g, ' ').trim();
  $('#pInfoDesc').textContent = cleanDesc || (w.desc || w.title || '');
  const text = (w.desc || w.title || '') + ' ' + (w.title || '');
  const tags = [...new Set((text.match(/#[\u4e00-\u9fa5A-Za-z0-9_]+/g) || []).map((t) => t.slice(1)))];
  $('#pInfoTags').innerHTML = tags.slice(0, 6).map((t) => `<span class="pi-tag" data-tag="${esc(t)}">#${esc(t)}</span>`).join('');
  $$('#pInfoTags .pi-tag').forEach((el) => el.onclick = () => {
    const q = el.dataset.tag;
    closePlayer();
    location.hash = '#/search?q=' + encodeURIComponent(q);
  });
  $('#pInfoAuthor').onclick = () => { const aid = playerWork && playerWork.authorId; if (aid) { closePlayer(); location.hash = '#/author/' + aid; } };
}
$('#pSearchInput').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const q = e.target.value.trim();
  if (!q) return;
  e.target.blur();
  closePlayer();
  location.hash = '#/search?q=' + encodeURIComponent(q);
});
$('#pSearchBox').onclick = () => $('#pSearchInput').focus();

function openPlayer(w, keepPos = false, refetched = false) {
  if (w.kind === 'album' && !(w.images || []).length && !refetched) {
    return window.idy.work(w.id).then((full) => {
      if (full) openPlayer(full, keepPos, true);
      else toast('图集数据缺失');
    });
  }
  if (playerWork && playerWork.id !== w.id) saveProgress(true);
  stopBgm();
  playerWork = w;
  if (!keepPos) playerQueue = playerQueue.length ? playerQueue : [w];
  $('#player').classList.remove('hidden');
  document.body.classList.add('playing');
  $('#queuePanel').classList.add('hidden');
  $('#dyJumpBtn').classList.toggle('hidden', !w.dyId);
  $('#gifBtn').classList.toggle('hidden', w.kind === 'album');
  $('#vid').playbackRate = 1;
  renderQueue();
  renderPlayerInfo(w);
  $('#pAuthorName').textContent = w.author;
  $('#pAvatar').innerHTML = w.author ? `<img src="idy://avatar/${w.authorId}" onerror="this.textContent='${esc(w.author[0] || 'A')}'">` : 'A';
  $('#pAvatar').onclick = () => { closePlayer(); location.hash = '#/author/' + w.authorId; };
  $('#likeCount').textContent = '--';
  $('#likeBtn').classList.remove('on');
  window.idy.isLiked(w.id).then((v) => $('#likeBtn').classList.toggle('on', v));
  $('#favBtn').classList.toggle('on', false);
  $('#albumImg').classList.add('hidden');
  $('#vid').classList.remove('hidden');
  $('#miniBtn').classList.toggle('hidden', w.kind === 'album');
  $('#nextBtn').classList.toggle('hidden', w.kind !== 'album');
  $('.p-controls').style.display = w.kind === 'album' ? 'none' : 'flex';
  $('#likeCount').textContent = w.likes ? fmtCount(w.likes) : '--';

  if (w.kind === 'album') {
    albumIndex = Math.min(Number(localStorage.getItem('idy-alb-' + w.id) || 0) || 0, Math.max(0, (w.images || []).length - 1));
    setAlbumPaused(false);
    $('#vid').pause();
    $('#vid').removeAttribute('src');
    $('#vid').load();
    $('#albumImg').classList.remove('hidden');
    showAlbumImage();
    playAlbumBgm(w);
    startAlbumAuto();
  } else {
    setAlbumPaused(false);
    $('#vid').src = w.media;
    $('#vid').currentTime = 0;
    setVolume(savedVolume());
    window.idy.watch(w.id).then((st) => {
      if (st && st.pos_ms && !st.finished) {
        $('#vid').addEventListener('loadedmetadata', () => { try { $('#vid').currentTime = st.pos_ms / 1000; } catch { } }, { once: true });
        toast('已恢复上次进度 ' + fmtTime(st.pos_ms / 1000));
      }
    });
    $('#vid').play().catch(() => toast('点击播放开始'));
  }
  $('#vid').onerror = async () => {
    if (!playerWork || playerWork.kind !== 'video' || transcoding) return;
    const w = playerWork;
    transcoding = true;
    toast('该编码内置播放器不支持，正在用 ffmpeg 转码…');
    const r = await window.idy.transcode(w.id).catch((e) => ({ error: e.message }));
    transcoding = false;
    if (!r || !r.url) return toast('转码失败：' + ((r && r.error) || '未找到 ffmpeg'));
    if (!playerWork || playerWork.id !== w.id) return;
    const v = $('#vid');
    const pos = v.currentTime || 0;
    v.src = r.url;
    v.addEventListener('loadedmetadata', () => { try { v.currentTime = pos; } catch { } }, { once: true });
    v.play().catch(() => { });
    toast('已转码为 H.264，可正常播放');
  };
  window.idy.isFav(w.id).then((v) => $('#favBtn').classList.toggle('on', v));
}

function showAlbumImage() {
  if (!playerWork || playerWork.kind !== 'album') return;
  const imgs = playerWork.images || [];
  const img = $('#albumImg');
  if (imgs.length) {
    img.src = `idy://image/${playerWork.id}?i=${albumIndex}`;
    try { localStorage.setItem('idy-alb-' + playerWork.id, String(albumIndex)); } catch { }
    $('#pInfoDesc').textContent = `${playerWork.title || ''} · ${albumIndex + 1}/${imgs.length}`;
  } else {
    img.src = '';
    $('#pInfoDesc').textContent = '图集为空';
  }
}

function closePlayer() {
  stopBgm();
  saveQueueLS();
  const v = $('#vid');
  v.pause();
  if (playerWork && playerWork.kind === 'video') saveProgress(true);
  $('#player').classList.add('hidden');
  $('#queuePanel').classList.add('hidden');
  document.body.classList.remove('playing');
  playerWork = null;
  playerQueue = [];
  $('#vid').removeAttribute('src');
  $('#vid').load();
}

function saveProgress(force = false) {
  if (!playerWork || playerWork.kind !== 'video') return;
  const v = $('#vid');
  if (!v.duration) return;
  const now = Date.now();
  if (!force && now - saveAt < 1000) return;
  saveAt = now;
  window.idy.saveWatch(playerWork.id, v.currentTime * 1000, v.duration * 1000, v.ended);
}

/* ---------- events ---------- */
$('#searchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    const q = e.target.value.trim();
    if (!q) return;
    try {
      const h = JSON.parse(localStorage.getItem('idy-search-hist') || '[]').filter((x) => x !== q);
      h.unshift(q);
      localStorage.setItem('idy-search-hist', JSON.stringify(h.slice(0, 10)));
      loadSearchHist();
    } catch { }
    const scope = authorScope();
    location.hash = '#/search?q=' + encodeURIComponent(q) + (scope ? '&author=' + encodeURIComponent(scope.id) + '&aname=' + encodeURIComponent(scope.name) : '');
  }
});
function authorScope() {
  const m = location.hash.match(/#\/author\/([^?]+)/);
  if (!m) return null;
  return { id: decodeURIComponent(m[1]), name: (document.querySelector('.author-name')?.textContent || '').trim() };
}
function loadSearchHist() {
  try {
    const h = JSON.parse(localStorage.getItem('idy-search-hist') || '[]');
    $('#searchHist').innerHTML = h.map((q) => `<option value="${esc(q)}"></option>`).join('');
  } catch { }
}
loadSearchHist();
$('#searchBox').addEventListener('click', () => $('#searchInput').focus());
$('#themeBtn').onclick = toggleTheme;
$('#loginBtn').onclick = async () => {
  $('#loginBtn').textContent = '等待扫码…';
  const r = await window.idy.dyLogin();
  $('#loginBtn').textContent = r.loggedIn ? '已登录' : '登录';
  toast(r.loggedIn ? `登录成功：${(r.user && r.user.nickname) || ''}` : (r.cancelled ? '已取消登录' : '未完成登录'));
  if (location.hash === '#/me' || location.hash === '#/settings') renderRoute();
};
$('#winMin').onclick = () => window.idy.winMin();
$('#winMax').onclick = () => window.idy.winMax();
$('#winClose').onclick = () => window.idy.winClose();

/* 窗口拖动：整个顶栏空白处按住就能移动（原生 app-region 在无边框窗口下不总是生效） */
let winDrag = null;
const tb = document.querySelector('.titlebar');
const tbInteractive = (t) => t.closest('input,button,a,select,.tb-btn,.search');
tb.addEventListener('mousedown', async (e) => {
  if (e.button !== 0 || tbInteractive(e.target)) return;
  const pos = await window.idy.winPos();
  winDrag = { sx: e.screenX, sy: e.screenY, x: pos[0], y: pos[1] };
  e.preventDefault();
});
window.addEventListener('mousemove', (e) => {
  if (!winDrag) return;
  window.idy.winMove(winDrag.x + e.screenX - winDrag.sx, winDrag.y + e.screenY - winDrag.sy);
});
window.addEventListener('mouseup', () => { winDrag = null; });
tb.addEventListener('dblclick', (e) => { if (!tbInteractive(e.target)) window.idy.winMax(); });
$$('.rail-item').forEach((r) => r.onclick = () => { if (playerWork) closePlayer(); location.hash = r.dataset.route; });

function toggleTheme() {
  const html = document.documentElement;
  const next = html.dataset.theme === 'dark' ? 'light' : 'dark';
  html.dataset.theme = next;
  localStorage.setItem('idy-theme', next);
  const v = $('#themeVal');
  if (v) v.textContent = next === 'dark' ? '深色' : '浅色';
}

document.addEventListener('click', (e) => {
  const author = e.target.closest('[data-author]');
  const work = e.target.closest('[data-work]');
  const mix = e.target.closest('[data-mix]');
  if (mix) { e.preventDefault(); location.hash = '#/mix/' + mix.dataset.mix; return; }
  if (author) { e.preventDefault(); location.hash = '#/author/' + (author.dataset.author || author.closest('[data-author]').dataset.author); return; }
  if (work) {
    if (e.ctrlKey || e.metaKey || SEL.on) { e.preventDefault(); toggleSel(work.dataset.work); return; }
    e.preventDefault(); openWork(work.dataset.work); return;
  }
  if (e.target.id === 'backBtn') closePlayer();
});

/* ---------- 多选批量操作 ---------- */
const SEL = { ids: new Set(), on: false };
function selBar() {
  let bar = $('#selBar');
  if (!SEL.ids.size && !SEL.on) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'selBar';
    bar.className = 'sel-bar';
    document.body.appendChild(bar);
  }
  bar.innerHTML = `<b>已选 ${SEL.ids.size}</b>
    <button data-sa="pin">置顶</button><button data-sa="unpin">取消置顶</button>
    <button data-sa="seen">标记已看过</button><button data-sa="col">加入合集</button>
    <button data-sa="trans">批量转码</button><button data-sa="csv">导出 CSV</button>
    <button data-sa="clear">清空</button>`;
  $$('[data-sa]', bar).forEach((b) => b.onclick = () => selAction(b.dataset.sa));
}
function toggleSel(id) {
  SEL.ids.has(id) ? SEL.ids.delete(id) : SEL.ids.add(id);
  SEL.on = true;
  document.querySelectorAll('#vgrid .card').forEach((c) => c.classList.toggle('sel', SEL.ids.has(c.dataset.work)));
  selBar();
}
async function selAction(act) {
  const ids = [...SEL.ids];
  if (act === 'clear') { SEL.ids.clear(); SEL.on = false; selBar(); $$('#vgrid .card.sel').forEach((c) => c.classList.remove('sel')); return; }
  if (!ids.length) return toast('先选作品');
  if (act === 'pin' || act === 'unpin') {
    let ok = 0, fail = 0;
    for (const id of ids) {
      const w = await window.idy.work(id).catch(() => null);
      if (!w) continue;
      const r = await window.idy.pinWork(w.authorId, id, act === 'pin').catch(() => null);
      r && r.ok ? ok++ : fail++;
    }
    toast(`置顶成功 ${ok}${fail ? ` · 失败 ${fail}（每作者上限 10）` : ''}`);
  } else if (act === 'seen') {
    for (const id of ids) await window.idy.saveWatch(id, 1000, 1000, true).catch(() => { });
    toast(`已标记 ${ids.length} 条看过，首页会降权`);
  } else if (act === 'col') {
    const name = prompt('合集名称（选中作品都会加入）', '批量合集');
    if (!name) return;
    const c = await window.idy.colSave(name, null, 'collection');
    if (c) { for (const id of ids) await window.idy.colAdd(c.id, id).catch(() => { }); toast(`已加入合集「${name}」`); }
  } else if (act === 'trans') {
    let ok = 0;
    for (let i = 0; i < ids.length; i++) {
      toast(`批量转码 ${i + 1}/${ids.length}…`);
      const r = await window.idy.transcode(ids[i]).catch(() => null);
      if (r && r.url) ok++;
    }
    toast(`转码完成 ${ok}/${ids.length}（已存在的直接跳过）`);
  } else if (act === 'csv') {
    const rows = [['id', '作者', '日期', '文案', '路径']];
    for (const id of ids) {
      const w = await window.idy.work(id).catch(() => null);
      if (w) rows.push([w.id, w.author, fmtDate(w.createdAt), (w.desc || w.title || '').replace(/\n/g, ' '), w.absPath]);
    }
    const csv = rows.map((r) => r.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv' }));
    a.download = `IDY_选中_${ids.length}条.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('已导出 CSV');
  }
}

/* 列表页右键菜单 */
document.addEventListener('contextmenu', async (e) => {
  const card = e.target.closest('#page .card');
  if (!card) return;
  e.preventDefault();
  const id = card.dataset.work;
  const w = await window.idy.work(id).catch(() => null);
  if (!w) return;
  const authorId = w.authorId || card.dataset.author;
  const inAuthor = location.hash.startsWith('#/author/') && decodeURIComponent(location.hash.split('/')[2]) === authorId;
  const a = await window.idy.author(authorId).catch(() => null);
  const pinHint = w.userPin ? '点一次取消' : `${(a && a.userPinCount) || 0}/10`;
  showCtx(e.clientX, e.clientY, [
    { label: '打开文件所在位置', run: () => window.idy.reveal(w.absPath) },
    { label: '播放这一条', run: () => openWork(id) },
    { sep: true },
    { label: '复制完整路径', run: () => navigator.clipboard.writeText(w.absPath).then(() => toast('已复制路径')) },
    { label: '复制作品文案', run: () => navigator.clipboard.writeText(w.desc || w.title || '').then(() => toast('已复制文案')) },
    { label: '复制抖音链接', run: () => navigator.clipboard.writeText('https://www.douyin.com/' + (w.kind === 'album' ? 'note/' : 'video/') + w.dyId).then(() => toast('已复制链接')) },
    ...(w.dyId ? [{ label: '在浏览器打开抖音原片', run: () => window.idy.openExternal('https://www.douyin.com/' + (w.kind === 'album' ? 'note/' : 'video/') + w.dyId) }] : []),
    { sep: true },
    { label: '加入合集 / 标签', run: () => openCollectionPicker(id) },
    { label: w.userPin ? '取消本地置顶' : '设为本地置顶', hint: pinHint, run: async () => {
      const r = await window.idy.pinWork(authorId, id, !w.userPin);
      if (!r || !r.ok) return toast((r && r.msg) || '置顶失败');
      toast(r.pinned ? `已置顶（${r.count}/10）` : '已取消置顶');
      renderRoute();
    } },
    { label: '标记为已看过', hint: '推荐降权', run: async () => { await window.idy.saveWatch(id, 1000, 1000, true); toast('已标记，首页会更少出现'); } },
    ...(inAuthor ? [] : [{ label: '去该作者主页', run: () => { location.hash = '#/author/' + authorId; } }])
  ]);
});

let ctxEl = null;
function closeCtx() { if (ctxEl) { ctxEl.remove(); ctxEl = null; } }
function showCtx(x, y, items) {
  closeCtx();
  const el = document.createElement('div');
  el.className = 'ctx-menu';
  el.innerHTML = items.map((it, i) => it.sep ? '<div class="ctx-sep"></div>' : `<button class="ctx-item" data-i="${i}">${esc(it.label)}${it.hint ? `<span class="ctx-hint">${esc(it.hint)}</span>` : ''}</button>`).join('');
  document.body.appendChild(el);
  el.style.left = Math.min(x, window.innerWidth - el.offsetWidth - 8) + 'px';
  el.style.top = Math.min(y, window.innerHeight - el.offsetHeight - 8) + 'px';
  el.querySelectorAll('.ctx-item').forEach((b) => { b.onclick = () => { const it = items[Number(b.dataset.i)]; closeCtx(); if (it.run) it.run(); }; });
  ctxEl = el;
}
document.addEventListener('pointerdown', (e) => { if (ctxEl && !e.target.closest('.ctx-menu')) closeCtx(); }, true);
window.addEventListener('blur', closeCtx);
window.addEventListener('resize', closeCtx);

$('#player').addEventListener('contextmenu', (e) => {
  if (!playerWork) return;
  e.preventDefault();
  const w = playerWork;
  showCtx(e.clientX, e.clientY, [
    { label: '打开文件所在位置', run: () => window.idy.reveal(w.absPath) },
    { label: '复制完整路径', run: () => navigator.clipboard.writeText(w.absPath).then(() => toast('已复制路径')) },
    { sep: true },
    { label: '复制作品文案', run: () => navigator.clipboard.writeText(w.desc || w.title || '').then(() => toast('已复制文案')) },
    { label: '复制抖音链接', run: () => navigator.clipboard.writeText('https://www.douyin.com/video/' + w.dyId).then(() => toast('已复制链接')) },
    { label: '用浏览器打开抖音原视频', run: () => window.idy.openExternal('https://www.douyin.com/video/' + w.dyId) },
    { sep: true },
    {
      label: '重新抓取抖音数据', run: async () => {
        toast('抓取中…');
        const r = await window.idy.dyRefreshWork(w.id);
        if (r) {
          playerWork = { ...playerWork, ...r };
          $('#pInfoDesc').textContent = r.desc || r.title || $('#pInfoDesc').textContent;
          $('#likeCount').textContent = r.likes ? fmtCount(r.likes) : $('#likeCount').textContent;
          toast('已更新：' + fmtCount(r.likes || 0) + ' 赞');
        } else toast('该作品无抖音数据（私密或已删）');
      }
    },
    { label: '切到小窗播放', run: () => $('#miniBtn').click() },
    ...(w.kind === 'album' ? [{ label: '导出整本图集', run: async () => { toast('正在导出…'); const r = await window.idy.albumExport(w.id); toast(!r ? '已取消导出' : (r.dir ? '已导出 ' + r.n + ' 张到 ' + r.dir : '导出失败：' + (r.error || ''))); } }] : []),
    { label: '去作者主页', run: () => { closePlayer(); location.hash = '#/author/' + w.authorId; } }
  ]);
});

$('#backBtn').onclick = closePlayer;
/* 滚轮切换：上下滑动看下一条，和抖音一致 */
let wheelAcc = 0, wheelAt = 0, wheelLock = 0;
$('#player').addEventListener('wheel', (e) => {
  if (!playerWork) return;
  if (e.target.closest('.p-drawer,.p-controls')) return;
  e.preventDefault();
  const now = Date.now();
  if (now < wheelLock) return;
  if (now - wheelAt > 420) wheelAcc = 0;
  wheelAt = now;
  wheelAcc += e.deltaY;
  if (Math.abs(wheelAcc) < 70) return;
  const dir = wheelAcc > 0 ? 1 : -1;
  wheelAcc = 0;
  wheelLock = now + 480;
  switchWork(dir);
}, { passive: false });
setVolume(savedVolume());
// 兜底：万一 click 被别的层吞掉，按下就退出
$('#backBtn').addEventListener('pointerdown', (e) => { e.stopPropagation(); closePlayer(); });
$('#playBtn').onclick = () => { const v = $('#vid'); v.paused ? v.play() : v.pause(); };
$('#vid').onclick = () => { const v = $('#vid'); v.paused ? v.play() : v.pause(); };
$('#vid').onplay = () => { $('#playBtn').textContent = '❚❚'; };
$('#vid').onpause = () => { $('#playBtn').textContent = '▶'; };
$('#vid').ontimeupdate = () => {
  const v = $('#vid');
  if (!Number.isFinite(v.duration)) return;
  $('#seek').value = String(Math.round(v.currentTime / v.duration * 1000));
  $('#curTime').textContent = fmtTime(v.currentTime);
  $('#durTime').textContent = fmtTime(v.duration);
  saveProgress();
};
$('#vid').onended = () => { saveProgress(true); };
$('#seek').oninput = () => {
  const v = $('#vid');
  if (Number.isFinite(v.duration)) v.currentTime = Number($('#seek').value) / 1000 * v.duration;
};
$('#muteBtn').onclick = () => { const v = $('#vid'); v.muted = !v.muted; $('#muteBtn').textContent = v.muted ? '🔇' : '🔊'; };
$('#vol').oninput = () => setVolume($('#vol').value);
function cycleSpeed() {
  const rates = [1, 1.25, 1.5, 2, 3, 0.75, 0.5];
  const cur = $('#vid').playbackRate || 1;
  const next = rates[(rates.indexOf(cur) + 1) % rates.length] || 1;
  $('#vid').playbackRate = next;
  $('#speedBtn').textContent = String(next).replace(/0$/, '') + 'x';
  toast('倍速 ' + next + 'x');
}
$('#speedBtn').onclick = cycleSpeed;
$('#fullBtn').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen(); };
$('#favBtn').onclick = async () => {
  if (!playerWork) return;
  const r = await window.idy.toggleFav(playerWork.id);
  $('#favBtn').classList.toggle('on', r.liked);
  toast(r.liked ? '已收藏' : '已取消收藏');
};
$('#likeBtn').onclick = async () => {
  if (!playerWork) return;
  const r = await window.idy.toggleLike(playerWork.id);
  $('#likeBtn').classList.toggle('on', r.liked);
  toast(r.liked ? '已点赞（本地）' : '已取消点赞');
};
$('#shareBtn').onclick = () => { if (playerWork) { navigator.clipboard.writeText(playerWork.relPath || '').then(() => toast('已复制素材路径')); } };
$('#miniBtn').onclick = () => {
  if (!playerWork) return;
  const id = playerWork.id;
  closePlayer();
  window.idy.miniOpen(id);
  toast('已切换到小窗播放');
};
window.idy.onMiniExpand((id) => { window.idy.work(id).then((w) => w && openPlayer(w)); });
$('#prevBtn').onclick = () => { if (playerWork && playerWork.images && playerWork.images.length) { albumIndex = (albumIndex - 1 + playerWork.images.length) % playerWork.images.length; showAlbumImage(); startAlbumAuto(); } };
$('#nextBtn').onclick = () => { if (playerWork && playerWork.images && playerWork.images.length) { albumIndex = (albumIndex + 1) % playerWork.images.length; showAlbumImage(); startAlbumAuto(); } };

document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (t && t.matches && t.matches('input,textarea')) return;
  if (e.key === '?' || (e.key === '/' && e.shiftKey)) { e.preventDefault(); showHelp(); return; }
  if (!playerWork) return;
  if (e.key === 'Escape') closePlayer();
  if (e.key === ' ') {
    e.preventDefault();
    if (playerWork.kind === 'album') toggleAlbumPause();
    else $('#playBtn').click();
  }
  if (e.key === 'ArrowLeft') {
    if (playerWork.kind === 'album') $('#prevBtn').click();
    else $('#vid').currentTime -= 5;
  }
  if (e.key === 'ArrowRight') {
    if (playerWork.kind === 'album') $('#nextBtn').click();
    else $('#vid').currentTime += 5;
  }
  if (e.key === ',') { e.preventDefault(); stepFrame(-1); }
  if (e.key === '.') { e.preventDefault(); stepFrame(1); }
  if (e.key === 's' || e.key === 'S') cycleSpeed();
  if (e.key === 'c' || e.key === 'C') playerWork && openCollectionPicker(playerWork.id);
  if (e.key === 'f' || e.key === 'F') $('#fullBtn').click();
  if (e.key === 'm' || e.key === 'M') $('#muteBtn').click();
  if (e.key === 'ArrowUp') setVolume(savedVolume() + 0.05);
  if (e.key === 'ArrowDown') setVolume(savedVolume() - 0.05);
  if (e.key === 'PageDown') switchWork(1);
  if (e.key === 'PageUp') switchWork(-1);
});

/* 逐帧 */
function stepFrame(n) {
  if (!playerWork || playerWork.kind === 'album') return;
  const v = $('#vid');
  v.pause();
  const step = 1 / 30;
  v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + n * step));
  const ms = Math.round(v.currentTime * 1000);
  $('#curTime').textContent = fmtTime(v.currentTime) + '.' + String(ms % 1000).padStart(3, '0');
}

/* 快捷键面板 */
const KEYS = [
  ['空格', '播放 / 暂停'], ['← / →', '后退 / 前进 5 秒'], [', / .', '逐帧后退 / 前进'],
  ['↑ / ↓', '音量 ±5%'], ['m', '静音切换'], ['s', '循环倍速（0.5x–3x）'],
  ['f', '全屏'], ['c', '加入合集 / 标签'], ['PgUp / PgDn', '上一条 / 下一条'],
  ['Esc', '关闭播放器'], ['?', '本面板']
];
function showHelp() {
  const list = $('#keyList');
  if (!list.innerHTML) list.innerHTML = KEYS.map(([k, v]) => `<div class="key-row"><span>${esc(v)}</span><kbd>${esc(k)}</kbd></div>`).join('');
  $('#helpModal').classList.remove('hidden');
}
$('#helpClose').onclick = () => $('#helpModal').classList.add('hidden');
$('#helpBtn').onclick = showHelp;
$('#helpModal').onclick = (e) => { if (e.target.id === 'helpModal') $('#helpModal').classList.add('hidden'); };

window.addEventListener('hashchange', renderRoute);
window.addEventListener('resize', () => { if (feed) feed.layout(); });
window.idy.onDyLogin((p) => {
  if ($('#loginBtn')) $('#loginBtn').textContent = p.loggedIn ? '已登录' : '登录';
  if (location.hash === '#/me' || location.hash.startsWith('#/dy/') || location.hash === '#/settings') renderRoute();
});
// 启动就把顶栏登录按钮刷成真实状态
window.idy.dyMine().then((m) => {
  const b = $('#loginBtn');
  if (b && m && m.loggedIn) b.textContent = (m.user && m.user.nickname) ? m.user.nickname.slice(0, 6) : '已登录';
}).catch(() => { });

window.idy.onScan((p) => {
  if (p.phase === 'scan') {
    const c = $('#feedCount');
    if (c) c.textContent = `扫描中 ${p.current || ''} · ${fmtCount(p.works)}`;
  }
  if (p.phase === 'done') {
    toast(`索引完成：${p.authors} 位作者 / ${fmtCount(p.works)} 条作品`);
    window.idy.state().then((s) => { STATE = s; });
    if (feed && feed.items.length === 0 && (location.hash === '#/home' || location.hash === '#/featured' || location.hash === '')) renderRoute();
    else if (location.hash === '#/source' || location.hash === '#/settings') renderRoute();
  }
  if (p.phase === 'error') toast('扫描失败：' + p.message);
});

window.idy.onDyProgress((p) => {
  if (p.phase === 'progress') {
    const left = Math.max(0, p.total - p.done);
    const eta = left * 0.3 < 60 ? Math.round(left * 0.3) + ' 秒' : Math.round(left * 0.3 / 60) + ' 分钟';
    const lc = $('.login-card .lc-d');
    if (lc) lc.textContent = `同步中 ${p.done}/${p.total} · 预计还需 ${eta}`;
    const sv = $('#dySyncVal');
    if (sv) sv.textContent = `同步中 ${p.done}/${p.total} · 已回填 ${p.works} 条 · 预计还需 ${eta}`;
    const st = $('#dyStop');
    if (st) st.classList.remove('hidden');
  }
  if (p.phase === 'done') toast(`抖音同步完成：${p.authors} 位作者资料 / ${p.works} 条作品数据`);
  if (p.phase === 'error') toast('抖音同步失败：' + p.message);
  if (p.phase === 'done' || p.phase === 'error') {
    const sb = $('#dySyncAll');
    if (sb) { sb.disabled = false; sb.textContent = '采集/更新'; }
    const st = $('#dyStop');
    if (st) st.classList.add('hidden');
  }
});

// 封面懒加载时顺带拿回的抖音互动数，直接补到卡片和播放器上
window.idy.onWorkDy((p) => {
  if (!p) return;
  $$('.card').forEach((c) => { if (c.dataset.dy === p.awemeId) applyDy(c, p); });
  if (playerWork && playerWork.dyId === p.awemeId && p.likes) $('#likeCount').textContent = fmtCount(p.likes);
});
function applyDy(card, p) {
  const bot = $('.cov-bot', card);
  if (bot && p.likes && !$('.lk', bot)) {
    const s = document.createElement('span');
    s.className = 'lk';
    s.textContent = '♥ ' + fmtCount(p.likes);
    bot.insertBefore(s, bot.firstChild);
  }
  if (p.desc) $('.card-desc', card).textContent = p.desc;
}

/* 拖入文件 / 文件夹直接入库 */
let dragOver = false;
window.addEventListener('dragover', (e) => {
  if (!e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  if (!dragOver) { dragOver = true; document.body.classList.add('dropping'); }
});
window.addEventListener('dragleave', (e) => {
  if (e.clientX <= 0 || e.clientY <= 0) { dragOver = false; document.body.classList.remove('dropping'); }
});
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragOver = false;
  document.body.classList.remove('dropping');
  const files = [...((e.dataTransfer && e.dataTransfer.files) || [])];
  const paths = files.map((f) => window.idy.getFilePath(f)).filter(Boolean);
  if (!paths.length) return toast('没有识别到文件路径');
  toast(`正在导入 ${paths.length} 项…`);
  const r = await window.idy.importPaths(paths).catch((err) => ({ error: err.message }));
  if (!r || r.error) return toast('导入失败：' + ((r && r.error) || ''));
  toast(`已导入 ${r.works} 条作品 / ${r.authors} 个作者`);
  window.idy.state().then((s) => { STATE = s; });
  renderRoute();
});

(async function boot() {
  const saved = localStorage.getItem('idy-theme');
  if (saved) document.documentElement.dataset.theme = saved;
  STATE = await window.idy.state();
  const scale = Number(localStorage.getItem('idy-scale') || 1);
  if (scale !== 1) document.documentElement.style.zoom = scale;
  if (!location.hash) location.hash = '#/home';
  else renderRoute();
  // 后台静默预热缩略图，首屏滚动不再现算
  window.idy.onThumbs((p) => {
    const c = $('#feedCount');
    if (c) c.textContent = `缩略图预热 ${p.done}/${p.total}`;
    if (p.done >= p.total) window.idy.state().then((s) => { STATE = s; if (c) c.textContent = `${fmtCount(s.stats.works || 0)} 条本地作品`; }).catch(() => { });
  });
  setTimeout(() => window.idy.prewarmThumbs().catch(() => { }), 1500);
})();
