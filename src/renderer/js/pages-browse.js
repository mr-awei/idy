'use strict';

// 批量采集、作者列表、作者页、合集、搜索、我的、抖音列表
// 由 app.js 按原顺序拆出，加载顺序不可调换（见 index.html）。
/* ---------- 批量采集：作者主页 / 单个作品 ---------- */
async function renderCollect() {
  const page = $('#page');
  const st = await window.idy.collectSettings().catch(() => ({}));
  const ck = (k) => (st[k] ? 'checked' : '');
  page.innerHTML = pageShell('采集', '粘贴作者主页链接或作品链接，一行一个 · 作者会按作品全量采集', '<span class="muted" id="collectState">空闲</span>') +
    `<div class="me-wrap" style="max-width:920px">
      <div class="panel">
        <div style="padding:14px 18px 4px">
          <textarea id="collectInput" class="collect-input" rows="5" spellcheck="false" placeholder="https://www.douyin.com/user/MS4wLjAB...   ← 作者主页，整号采集&#10;https://www.douyin.com/video/7603908267895387569   ← 单个作品&#10;也支持 v.douyin.com 短链和整段分享文案"></textarea>
          <div class="muted" style="font-size:11px;margin-top:6px">链接里带 sec_uid 或作品 ID 即可识别；同一行多余文字会自动忽略</div>
        </div>
        <div class="panel-row"><span class="k">每位作者最多新采</span>
          <span class="v"><input id="cMaxNew" type="number" min="0" step="1" value="${Number(st.maxNew) || 0}" style="width:84px"> 条 · 0 表示不限（已下载的不计数）</span></div>
        <div class="panel-row"><span class="k">发布时间范围</span>
          <span class="v"><input id="cStart" type="date" value="${esc(st.startDate || '')}"> 至 <input id="cEnd" type="date" value="${esc(st.endDate || '')}"> <span class="muted">留空不限</span></span></div>
        <div class="panel-row"><span class="k">作品类型</span>
          <span class="v"><select id="cKind" class="select">
              ${[[0, '横竖均采 + 图集'], [1, '仅横屏视频'], [2, '仅竖屏视频'], [3, '只采图集']].map(([v, t]) => `<option value="${v}" ${Number(st.videoKind) === v ? 'selected' : ''}>${t}</option>`).join('')}
            </select>
            <label style="margin-left:10px"><input id="cAlbums" type="checkbox" ${ck('albums')}> 下载图集</label>
            <label style="margin-left:10px">视频最长 <input id="cMaxDur" type="number" min="0" value="${Number(st.maxDur) || 0}" style="width:64px"> 秒（0 不限）</label></span></div>
        <div class="panel-row"><span class="k">保存方式</span>
          <span class="v"><label><input id="cByYear" type="checkbox" ${ck('byYear')}> 分年度</label>
            <label style="margin-left:10px"><input id="cByQuarter" type="checkbox" ${ck('byQuarter')}> 分季度</label>
            <label style="margin-left:10px"><input id="cSetTime" type="checkbox" ${ck('setFileTime')}> 文件时间=发布时间</label>
            <label style="margin-left:10px"><input id="cCover" type="checkbox" ${ck('cover')}> 存封面</label>
            <label style="margin-left:10px"><input id="cMusic" type="checkbox" ${ck('music')}> 存原声</label></span></div>
        <div class="panel-row"><span class="k">文件名模板</span>
          <span class="v"><input id="cTpl" value="${esc(st.tpl || '%ID_%Desc')}" style="width:190px"> 文案保留 <input id="cDescLen" type="number" min="0" max="200" value="${st.descLen === undefined ? 88 : Number(st.descLen) || 0}" style="width:60px"> 字
            <label style="margin-left:10px"><input id="cStrip" type="checkbox" ${ck('strip')}> 去掉 # @ 符号</label></span></div>
        <div class="panel-row"><span class="k">采集节奏</span>
          <span class="v">请求间隔 <input id="cGap" type="number" min="300" max="8000" step="100" value="${Number(st.gap) || 1200}" style="width:80px"> 毫秒（越大越慢越稳）
            <label style="margin-left:10px"><input id="cSkip" type="checkbox" ${ck('skipExisting')}> 已下载跳过</label>
            <label style="margin-left:10px"><input id="cForce" type="checkbox" ${ck('forceAll')}> 强制翻完所有作品</label></span></div>
        <div class="muted" style="font-size:11px;padding:0 18px 8px">模板标签：%ID %Desc %Author %Date %Year %Month %Day %Time %Ratio %Digg %Comment %Collect %Share · 分年/季目录与旧工具一致：作者/2026年/第4季度/</div>
        <div class="panel-row"><span class="k">开始</span>
          <span class="v"><button class="btn" id="collectGo">开始采集</button>
          <button class="btn ghost" id="collectStop">停止</button>
          <span class="muted" id="collectSum" style="margin-left:8px"></span></span></div>
      </div>
      <div class="panel" style="margin-top:14px">
        <div class="panel-row"><span class="k">采集列表（作者）</span><span class="v muted" id="caSum">加载中…</span>
          <button class="btn sm" id="caAll">开始采集全部</button>
          <button class="btn sm ghost" id="caPending" style="margin-left:6px">续采未完成</button>
          <button class="btn sm ghost" id="caStop" style="margin-left:6px">停止</button>
          <button class="btn sm ghost" id="caReset" style="margin-left:6px">重置状态</button></div>
        <div class="muted" style="font-size:11px;padding:0 18px 6px">对列表里每位作者翻完所有作品：本地已有（按作品 ID 或现有文件去重）自动跳过，新作品按上面「保存方式」分年/季存进该作者现有目录</div>
        <div class="collect-log" id="caList" style="max-height:300px;overflow:auto"><div class="muted" style="padding:2px 0">加载中…</div></div>
      </div>
      <div class="panel" style="margin-top:14px">
        <div class="panel-row"><span class="k">下载列表</span><span class="v muted" id="collectListSum">最近 400 条</span><button class="btn sm ghost" id="collectListClear">清空记录</button></div>
        <div class="collect-log" id="collectList" style="max-height:260px;overflow:auto"><div class="muted" style="padding:2px 0">还没有记录</div></div>
      </div>
      <div class="panel" style="margin-top:14px">
        <div class="panel-row"><span class="k">采集记录</span><span class="v muted">按时间倒序，最多显示 300 条</span></div>
        <div class="collect-log" id="collectLog"><div class="muted" style="padding:2px 0">还没有记录</div></div>
      </div>
    </div>`;

  const log = $('#collectLog');
  const line = (txt, cls) => {
    if (!log) return;
    const first = log.querySelector('.muted');
    if (first) first.remove();
    const d = document.createElement('div');
    d.className = 'collect-line ' + (cls || '');
    d.textContent = txt;
    log.prepend(d);
    while (log.children.length > 300) log.lastElementChild.remove();
  };
  const formValues = () => ({
    maxNew: Math.max(0, Number($('#cMaxNew').value) || 0),
    startDate: $('#cStart').value || '',
    endDate: $('#cEnd').value || '',
    videoKind: Number($('#cKind').value) || 0,
    albums: $('#cAlbums').checked,
    maxDur: Math.max(0, Number($('#cMaxDur').value) || 0),
    byYear: $('#cByYear').checked,
    byQuarter: $('#cByQuarter').checked,
    setFileTime: $('#cSetTime').checked,
    cover: $('#cCover').checked,
    music: $('#cMusic').checked,
    tpl: $('#cTpl').value.trim() || '%ID_%Desc',
    descLen: Math.max(0, Math.min(200, Number($('#cDescLen').value) || 0)),
    strip: $('#cStrip').checked,
    gap: Math.max(300, Math.min(8000, Number($('#cGap').value) || 1200)),
    skipExisting: $('#cSkip').checked,
    forceAll: $('#cForce').checked,
  });
  // 任何一项改动即保存，下次打开/重启沿用
  let saveTimer = 0;
  $('#page').querySelectorAll('.panel input, .panel select').forEach((el) => {
    if (el.id === 'collectInput') return;
    el.addEventListener('change', () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => window.idy.collectSettings(formValues()).catch(() => { }), 150);
    });
  });

  const fmtDur = (ms) => {
    const sec = Math.round((Number(ms) || 0) / 1000);
    if (!sec) return '图集';
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  };
  const paintList = async () => {
    const box = $('#collectList');
    if (!box) return;
    const rows = await window.idy.collectRecent().catch(() => []);
    const sum = $('#collectListSum');
    if (sum) sum.textContent = rows.length ? `${rows.length} 条 · 成功 ${rows.filter((r) => r.status === 'done').length} · 失败 ${rows.filter((r) => r.status === 'fail').length}` : '最近 400 条';
    if (!rows.length) { box.innerHTML = '<div class="muted" style="padding:2px 0">还没有记录</div>'; return; }
    box.innerHTML = '';
    for (const r of rows) {
      const d = document.createElement('div');
      d.className = 'collect-line ' + (r.status === 'done' ? 'ok' : 'bad');
      const t = new Date(r.at || Date.now());
      const hm = String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0');
      const head = `${hm} ${r.status === 'done' ? '✓' : '✕'} ${r.author || ''} · ${fmtDur(r.durationMs)} · `;
      d.textContent = head + String(r.desc || '').slice(0, 56) + (r.status === 'done' ? '' : ' · ' + (r.reason || '失败'));
      box.appendChild(d);
    }
  };
  paintList();

  window.idy.onCollect((p) => {
    if (!$('#collectLog')) return;
    const sum = $('#collectSum');
    if (sum) sum.textContent = `下载 ${p.downloaded || 0} · 跳过 ${p.skipped || 0} · 失败 ${p.failed || 0}`;
    if (p.type === 'done') return;
    if (p.ok === false) line(`✕ ${p.author || p.target || ''} ${p.reason || '失败'}`, 'bad');
    else if (p.skipped) line(`· 已存在 ${p.author || ''} ${String(p.title || '').slice(0, 40)}`);
    else if (p.summary) line(`✓ ${p.author || p.target} ${p.summary}`, 'ok');
    else line(`✓ ${p.author || ''} ${String(p.title || p.target || '').slice(0, 46)}`, 'ok');
  });

  const running = (on) => {
    $('#collectGo').disabled = on;
    $('#collectStop').disabled = !on;
    $('#collectState').textContent = on ? '采集中…' : '空闲';
  };
  running(false);

  $('#collectGo').onclick = async () => {
    const text = $('#collectInput').value.trim();
    if (!text) return toast('先粘贴链接');
    const sv = formValues();
    await window.idy.collectSettings(sv).catch(() => { });
    running(true);
    $('#collectSum').textContent = '正在识别链接…';
    const r = await window.idy.dyCollect({ text, limit: sv.maxNew, skipExisting: sv.skipExisting }).catch((err) => ({ ok: false, error: err.message }));
    running(false);
    paintList();
    if (!r || !r.ok) {
      $('#collectSum').textContent = '';
      return toast('采集失败：' + ((r && r.error) || '未知原因'));
    }
    $('#collectSum').textContent = `下载 ${r.downloaded} · 跳过 ${r.skipped} · 失败 ${r.failed}`;
    toast(`采集完成：下载 ${r.downloaded} 条`);
    await refreshState();
  };
  $('#collectStop').onclick = async () => { await window.idy.dyCollectStop(); toast('已请求停止，当前这条下完就收手'); };
  $('#collectListClear').onclick = async () => { await window.idy.collectRecentClear().catch(() => { }); paintList(); toast('已清空下载列表'); };

  // —— 采集列表（作者）全量采集：状态来自主进程 collect-authors.json，轮询刷新 ——
  const caState = { items: [], running: false };
  const caDetail = (a) => {
    if (a.group && !a.dirRel) return ['', '虚拟分组，跳过'];
    if (!a.secUid) return ['✕', '缺 SEC_UID，跳过'];
    if (a.status === 'running') return ['…', '采集中'];
    if (a.status === 'wait') return ['', '等待采集'];
    if (a.status === 'done') return ['✓', a.fresh ? `新采 ${a.fresh} · 跳过 ${a.skipped || 0}` + (a.failed ? ` · 失败 ${a.failed}` : '') : '已是最新'];
    if (a.status === 'fail') return ['✕', String(a.reason || '失败').slice(0, 60)];
    return ['', '未采集'];
  };
  const paintAuthors = () => {
    const box = $('#caList');
    if (!box) return;
    const items = caState.items || [];
    const avail = items.filter((a) => a.secUid && a.dirRel);
    const sum = $('#caSum');
    if (sum) sum.textContent = `共 ${items.length} 位 · 可采 ${avail.length} · 完成 ${avail.filter((a) => a.status === 'done').length} · 失败 ${avail.filter((a) => a.status === 'fail').length}`;
    box.innerHTML = '';
    for (const a of items) {
      const [icon, txt] = caDetail(a);
      const d = document.createElement('div');
      d.className = 'collect-line ' + (icon === '✕' ? 'bad' : icon === '✓' ? 'ok' : '');
      d.textContent = `${icon ? icon + ' ' : ''}${a.name} · 本地 ${a.workCount || 0} 条${a.dirRel ? ' → ' + a.dirRel : ''} · ${txt}`;
      box.appendChild(d);
    }
  };
  const refreshAuthors = async () => {
    const r = await window.idy.collectList().catch(() => null);
    if (!r || !$('#caList')) return;
    caState.items = r.items || [];
    caState.running = !!r.running;
    $('#caAll').disabled = caState.running;
    $('#caPending').disabled = caState.running;
    $('#caStop').disabled = !caState.running;
    paintAuthors();
  };
  let pollTimer = 0;
  const ensurePoll = () => {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => { if (!$('#caList')) clearInterval(pollTimer); else if (caState.running) refreshAuthors(); }, 2500);
  };
  refreshAuthors().then(ensurePoll);
  window.idy.onCollect((p) => { if ($('#caList') && (p.type === 'done' || p.summary)) refreshAuthors(); });

  $('#caAll').onclick = async () => {
    const total = (caState.items || []).filter((a) => a.secUid && a.dirRel).length;
    if (!total) return toast('采集列表里没有带 SEC_UID 的作者');
    const sv = formValues();
    if (!confirm(`采集列表里全部 ${total} 位作者的所有作品？\n\n· 已下载的自动跳过（按作品 ID / 现有文件去重）\n· 新作品按当前保存方式（${sv.byYear ? '分年' : '不分年'}${sv.byQuarter ? '、分季度' : ''}）存进各自现有目录\n· 按当前请求间隔慢速翻页，可随时停止；下次点「续采未完成」接着采`)) return;
    await window.idy.collectSettings(sv).catch(() => { });
    const r = await window.idy.collectAll({ onlyPending: false }).catch((e) => ({ ok: false, error: e.message }));
    if (!r || !r.ok) return toast('启动失败：' + ((r && r.error) || '未知原因'));
    toast(`已开始采集 ${r.started} 位作者`);
    await refreshAuthors();
    ensurePoll();
  };
  $('#caPending').onclick = async () => {
    const sv = formValues();
    await window.idy.collectSettings(sv).catch(() => { });
    const r = await window.idy.collectAll({ onlyPending: true }).catch((e) => ({ ok: false, error: e.message }));
    if (!r || !r.ok) return toast((r && r.error) || '启动失败');
    toast(`继续采集 ${r.started} 位未完成作者`);
    await refreshAuthors();
    ensurePoll();
  };
  $('#caStop').onclick = async () => { await window.idy.dyCollectStop(); toast('已请求停止，当前这条下完就收手'); };
  $('#caReset').onclick = async () => { await window.idy.collectStateReset().catch(() => { }); await refreshAuthors(); toast('已重置采集状态'); };
}

let authorFilter = { q: '', sort: 'recent', subscribedOnly: false, hasNew: false };
// 多选采集：选中集合在当前页面内保留，换筛选不丢
let authorPickOn = false;
let authorPick = new Set();
let authorCollecting = false;
let collectStopped = false;

async function renderAuthors() {
  const page = $('#page');
  const head = await window.idy.authors({ ...authorFilter, limit: 1 }).catch(() => ({ total: 0, items: [] }));
  page.innerHTML = pageShell('关注', '本地作者库 · 可多选作者批量采集其全部作品', `<span class="muted" id="authorTotal">${fmtCount(head.total || 0)} 位作者</span>
    <button class="btn sm ghost" id="authorCatchUp">检查更新</button>
    <button class="btn sm ghost" id="authorPickMode">多选采集</button>`) +
    `<div class="search-toolbar">
      <input id="authorQ" placeholder="搜索作者名 / 抖音号 / SEC_UID" value="${esc(authorFilter.q)}" style="flex:1;min-width:200px">
      <select class="mini-sel" id="authorSort">
        ${[['recent', '最近更新'], ['works', '作品最多'], ['fans', '粉丝最多'], ['name', '按名字']].map(([k, v]) => `<option value="${k}" ${authorFilter.sort === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select>
      <div class="chip ${authorFilter.subscribedOnly ? 'active' : ''}" id="authorSubOnly">只看已关注</div>
      <div class="chip ${authorFilter.hasNew ? 'active' : ''}" id="authorNewOnly">有新作品</div>
    </div>
    <div class="pick-bar hidden" id="pickBar">
      <span class="pb-info">已选 <b id="pickCount">0</b> 位作者</span>
      <button class="btn sm ghost" id="pickAll">全选当前筛选</button>
      <button class="btn sm ghost" id="pickNone">清空</button>
      <span style="flex:1"></span>
      <label class="pb-limit">每位最多 <input id="pickLimit" type="number" min="0" step="1" value="0"> 条（0 = 全部）</label>
      <button class="btn sm" id="pickCollect">开始采集</button>
      <button class="btn sm ghost hidden" id="pickStop">停止</button>
      <button class="btn sm ghost" id="pickExit">退出多选</button>
    </div>
    <div class="collect-log hidden" id="pickLog"></div>
    <div class="vwrap"><div class="author-list" id="authorList"></div></div>`;
  let timer = 0;
  const mountList = () => {
    if (paged) { paged.destroy(); paged = null; }
    const box = $('#authorList');
    if (!box) return;
    box.innerHTML = '';
    paged = new PagedList(page, box, (o, l) => window.idy.authors({ ...authorFilter, offset: o, limit: l }), renderAuthorRows);
  };
  $('#authorQ').oninput = (e) => {
    clearTimeout(timer);
    const v = e.target.value.trim();
    timer = setTimeout(async () => {
      authorFilter.q = v;
      const h = await window.idy.authors({ ...authorFilter, limit: 1 }).catch(() => ({ total: 0 }));
      const n = $('#authorTotal');
      if (n) n.textContent = `${fmtCount(h.total || 0)} 位作者`;
      mountList();
    }, 280);
  };
  $('#authorSort').onchange = (e) => { authorFilter.sort = e.target.value; mountList(); };
  $('#authorSubOnly').onclick = (e) => {
    authorFilter.subscribedOnly = !authorFilter.subscribedOnly;
    e.currentTarget.classList.toggle('active', authorFilter.subscribedOnly);
    mountList();
  };
  $('#authorNewOnly').onclick = (e) => {
    authorFilter.hasNew = !authorFilter.hasNew;
    e.currentTarget.classList.toggle('active', authorFilter.hasNew);
    mountList();
  };
  $('#authorCatchUp').onclick = async (e) => {
    const b = e.currentTarget;
    b.disabled = true; b.textContent = '检查中…';
    const r = await window.idy.dyCatchUp().catch((err) => ({ ok: false, error: err.message }));
    b.disabled = false; b.textContent = '检查更新';
    toast(r.ok ? `新作品 ${r.found} 条，下载 ${r.downloaded} 条` : '检查失败：' + (r.error || ''));
    if (r.ok && r.found) mountList();
  };

  const renderAuthorRows = (arr) => (arr.length ? arr.map((a) => {
    const picked = authorPick.has(a.id);
    return `<div class="author-row-card${authorPickOn ? ' selectable' : ''}${picked ? ' picked' : ''}" data-author="${a.id}">
        ${authorPickOn ? `<span class="pick-box" data-pickbox="${a.id}">${picked ? '✓' : ''}</span>` : ''}
        ${avatarHTML(a.name, '', a.id)}
        <div style="min-width:0;flex:1"><div style="font-weight:600">${esc(a.name)}${a.group ? ` <span class="badge gray">${esc(a.group)}</span>` : ''}${a.dyNewCount ? ` <span class="badge">+${a.dyNewCount}</span>` : ''}</div>
        <div class="muted" style="font-size:11px">${a.group ? `${fmtCount(a.workCount)} 本地作品 · 本地分组` : `${fmtCount(a.workCount)} 作品 · ${fmtCount(a.followerCount)} 粉丝`}${a.lastAt ? ' · ' + fmtDate(a.lastAt) : ''}</div></div>
        ${a.group ? '' : `<button class="btn sm ${a.subscribed ? '' : 'ghost'}" data-sub="${a.id}">${a.subscribed ? '已关注' : '关注'}</button>`}
        <button class="btn sm ghost" data-ahide="${a.id}" title="从库中移除该作者">移除</button>
      </div>`;
  }).join('') : '<div class="empty"><div class="big">◎</div>没有匹配的作者</div>');

  const paintPick = () => {
    const bar = $('#pickBar');
    if (!bar || !$('#pickCollect')) return;
    bar.classList.toggle('hidden', !authorPickOn);
    const modeBtn = $('#authorPickMode');
    if (modeBtn) modeBtn.textContent = authorPickOn ? '退出多选' : '多选采集';
    $('#pickCount').textContent = String(authorPick.size);
    $('#pickCollect').disabled = authorCollecting || !authorPick.size;
    $('#pickAll').disabled = authorCollecting;
    $('#pickNone').disabled = authorCollecting;
    $$('#authorList .author-row-card').forEach((card) => {
      const id = card.dataset.author;
      const on = authorPick.has(id);
      card.classList.toggle('picked', on);
      card.classList.toggle('selectable', authorPickOn);
      let box = card.querySelector('.pick-box');
      if (authorPickOn && !box) {
        box = document.createElement('span');
        box.className = 'pick-box';
        card.prepend(box);
      }
      if (!authorPickOn && box) box.remove();
      if (box) box.textContent = on ? '✓' : '';
    });
  };
  const setPickMode = (on) => {
    authorPickOn = on;
    paintPick();
    mountList();
    if (on) toast('勾选作者后点「开始采集」，会采集这些作者的全部作品');
  };
  const pickLog = (txt, cls) => {
    const box = $('#pickLog');
    if (!box) return;
    box.classList.remove('hidden');
    const d = document.createElement('div');
    d.className = 'collect-line ' + (cls || '');
    d.textContent = txt;
    box.prepend(d);
    while (box.children.length > 200) box.lastElementChild.remove();
  };

  $('#authorPickMode').onclick = () => setPickMode(!authorPickOn);
  $('#pickExit').onclick = () => setPickMode(false);
  $('#pickNone').onclick = () => { authorPick.clear(); paintPick(); };
  $('#pickAll').onclick = async () => {
    $('#pickAll').disabled = true;
    const ids = await window.idy.authorIds({ ...authorFilter }).catch(() => []);
    ids.forEach((id) => authorPick.add(id));
    paintPick();
    toast(`已选中 ${authorPick.size} 位作者`);
  };
  $('#pickCollect').onclick = async () => {
    if (authorCollecting || !authorPick.size) return;
    const ids = [...authorPick];
    const limit = Math.max(0, Number($('#pickLimit').value) || 0);
    if (!confirm(`采集选中的 ${ids.length} 位作者的全部作品？\n\n· 已下载过的作品会自动跳过\n· 采集会放慢请求节奏，避免触发抖音风控\n· 可随时点「停止」`)) return;
    authorCollecting = true;
    collectStopped = false;
    paintPick();
    $('#pickStop').classList.remove('hidden');
    $('#pickLog').innerHTML = '';
    window.idy.onCollect((p) => {
      if (!$('#pickLog')) return;
      if (p.ok === false) pickLog(`✕ ${p.author || p.target || ''} ${p.reason || '失败'}`, 'bad');
      else if (p.skipped) pickLog(`· 已存在 ${p.author || ''} ${String(p.title || '').slice(0, 36)}`);
      else if (p.summary) pickLog(`✓ ${p.author || p.target} ${p.summary}`, 'ok');
      else pickLog(`✓ ${p.author || ''} ${String(p.title || p.target || '').slice(0, 42)}`, 'ok');
    });
    // 分批发给主进程：一次太多作者会做很久，分批才能让「停止」及时生效
    const CHUNK = 150;
    const sum = { downloaded: 0, skipped: 0, failed: 0 };
    const noSec = [];
    let err = '';
    for (let i = 0; i < ids.length && !collectStopped; i += CHUNK) {
      const part = ids.slice(i, i + CHUNK);
      if (ids.length > CHUNK) pickLog(`— 第 ${Math.floor(i / CHUNK) + 1}/${Math.ceil(ids.length / CHUNK)} 批（${part.length} 位作者）`);
      const r = await window.idy.dyCollectAuthors({ authorIds: part, limit, skipExisting: true }).catch((e) => ({ ok: false, error: e.message }));
      if (!r || !r.ok) {
        err = (r && r.error) || '未知原因';
        if (/风控|已有采集任务/.test(err)) break;      // 风控/重入就别继续下一批了
        continue;
      }
      sum.downloaded += r.downloaded || 0;
      sum.skipped += r.skipped || 0;
      sum.failed += r.failed || 0;
      if (r.missingSecUid && r.missingSecUid.length) noSec.push(...r.missingSecUid);
    }
    authorCollecting = false;
    if (!$('#pickBar')) {                                   // 采集期间已经离开作者页，只给一句结论
      toast(`采集结束：下载 ${sum.downloaded} 条`);
      return;
    }
    $('#pickStop').classList.add('hidden');
    paintPick();
    if (err && !sum.downloaded) {
      toast('采集失败：' + err);
      pickLog('✕ ' + err, 'bad');
      return;
    }
    if (err) pickLog('✕ ' + err, 'bad');
    toast(`采集结束：下载 ${sum.downloaded} 条 · 跳过 ${sum.skipped} 条 · 失败 ${sum.failed} 条`);
    pickLog(`— 完成：下载 ${sum.downloaded} · 跳过 ${sum.skipped} · 失败 ${sum.failed}`, 'ok');
    if (noSec.length) pickLog(`· 跳过缺 SEC_UID 的作者：${noSec.join('、')}`);
    await refreshState();
    mountList();
  };
  $('#pickStop').onclick = async () => {
    collectStopped = true;
    await window.idy.dyCollectStop();
    toast('已请求停止，当前这条下完就收手');
  };

  mountList();
  paintPick();
  // 关注 = 本地订阅：会统计新作品数并在首页顶部提示
  $('#authorList').onclick = async (e) => {
    // 多选模式下整行就是勾选框，不触发关注/移除/进主页
    if (authorPickOn) {
      const card = e.target.closest('.author-row-card');
      if (!card) return;
      e.preventDefault(); e.stopPropagation();
      if (authorCollecting) return;
      const id = card.dataset.author;
      if (authorPick.has(id)) authorPick.delete(id); else authorPick.add(id);
      paintPick();
      return;
    }
    const s = e.target.closest('[data-sub]');
    if (s) {
      e.preventDefault(); e.stopPropagation();
      const on = await window.idy.subAuthor(s.dataset.sub);
      s.textContent = on ? '已关注' : '关注';
      s.classList.toggle('ghost', !on);
      toast(on ? '已关注，新作品会在首页提示' : '已取消关注');
      return;
    }
    const h = e.target.closest('[data-ahide]');
    if (h) {
      e.preventDefault(); e.stopPropagation();
      if (!confirm('从库里移除这位作者？作品会进回收站，磁盘文件不动，重新扫描也不会再收录。')) return;
      await window.idy.authorHide(h.dataset.ahide, true);
      toast('已移除，可在回收站恢复');
      renderAuthors();
    }
  };
}

async function renderAuthor(id) {
  const a = await window.idy.author(id);
  if (!a) { toast('作者不存在'); return location.hash = '#/authors'; }
  const si = $('#searchInput');
  if (si) si.placeholder = '搜索 ' + a.name + ' 的作品';
  const tl = await window.idy.authorTimeline(id).catch(() => []);
  const page = $('#page');
  // 我的点赞/收藏是本地分组，不是抖音作者，不能拿本地条数冒充「抖音作品」
  const group = a.group || '';
  const subHTML = group
    ? `<div class="author-sub">本地分组 · 作品只保存在本机</div>`
    : `<div class="author-sub">${a.dyName && a.dyName !== a.name ? `抖音当前昵称：${esc(a.dyName)} · ` : ''}抖音号：${esc(a.douyin_id || '--')} · UID：${esc(a.uid || '--')}${a.secUid ? ` · SEC_UID：${esc(a.secUid.slice(0, 18))}…` : ''}</div>`;
  const statsHTML = group
    ? `<div class="mini-stats">
        <span><b>${fmtCount(a.workCount)}</b> 本地作品</span>
        <span><b id="groupCloudCount">--</b> ${group === '我的点赞' ? '抖音点赞' : '抖音收藏'}</span>
        <span><b>${a.mixes.length}</b> 合集</span>
      </div>`
    : `<div class="mini-stats">
        <span><b>${fmtCount(a.dyWorkCount || a.workCount)}</b> 抖音作品</span>
        <span><b>${fmtCount(a.dyLikeCount || a.likeCount)}</b> 获赞</span>
        <span><b>${fmtCount(a.dyFollowerCount || a.followerCount)}</b> 粉丝</span>
        <span><b>${fmtCount(a.dyFollowingCount || a.followingCount)}</b> 关注</span>
        <span class="muted">本地 ${fmtCount(a.workCount)} 条</span>
      </div>`;
  const actionsHTML = group ? '' : `<button class="btn sm ghost" id="dySyncOne">${a.syncedAt ? '刷新抖音数据' : '同步抖音数据'}</button>
    <button class="btn sm ${a.subscribed ? '' : 'ghost'}" id="subBtn" style="margin-left:8px">${a.subscribed ? '已订阅更新' : '订阅更新'}</button>
    ${a.secUid ? '' : '<button class="btn sm ghost" id="secBtn" style="margin-left:8px">粘主页链接补置顶</button>'}`;
  page.innerHTML = `
    <div class="banner">${a.avatar ? `<img src="idy://avatar/${a.id}" onerror="this.remove()">` : ''}<button class="btn sm ghost back-float" onclick="goBack()">← 返回</button></div>
    <div class="author-head">
      <div class="author-row">${avatarHTML(a.name, 'big-avatar', a.id)}
        <div style="flex:1"><div class="author-name">${esc(a.name)}</div>
          ${subHTML}
          ${statsHTML}
        </div>${actionsHTML}</div>
      ${!group && a.signature ? `<div class="muted" style="margin-top:10px;font-size:12px;white-space:pre-line">${esc(a.signature)}</div>` : ''}
      ${!group && a.syncedAt ? `<div class="muted" style="margin-top:6px;font-size:11px">抖音数据同步于 ${new Date(a.syncedAt).toLocaleString()}</div>` : ''}
    </div>
    <div class="author-tabs"><div class="t on" data-atab="works">本地作品 ${fmtCount(a.workCount)}</div><div class="t" data-atab="mixes">合集 ${a.mixes.length}</div></div>
    <div class="a-timeline" id="aTimeline">${tl.length ? `<div class="atl-items">${tl.map((t, i) => `${i === 0 || tl[i - 1].year !== t.year ? `<div class="atl-year">${t.year}</div>` : ''}<div class="atl-item" data-tl="${i}"><span class="atl-date">${fmtYmd(t.ts)}</span><i class="atl-dot" style="width:${5 + Math.min(5, Math.ceil(t.n / 8))}px;height:${5 + Math.min(5, Math.ceil(t.n / 8))}px"></i></div>`).join('')}</div>` : ''}</div>
    <div id="authorBody"></div>`;

  if (group) {
    const cloud = $('#groupCloudCount');
    const put = (v) => { if (cloud) cloud.textContent = v; };
    if (group === '我的点赞') {
      window.idy.dyMine().then((r) => {
        const n = r && r.user ? Number(r.user.favoritingCount) : NaN;
        put(Number.isFinite(n) ? fmtCount(n) : '--');
      }).catch(() => put('--'));
    } else {
      window.idy.dyCollections(0, 1).then((r) => {
        if (!r || !Array.isArray(r.items)) return put('--');
        put(`${r.items.length}${r.hasMore ? '+' : ''}`);
      }).catch(() => put('--'));
    }
  } else {
    $('#subBtn').onclick = async () => {
      const v = await window.idy.subAuthor(a.id);
      toast(v ? '已订阅，首页会提示该作者新作品' : '已取消订阅');
      renderAuthor(id);
    };
    if ($('#secBtn')) $('#secBtn').onclick = async () => {
      const url = await askText('粘贴抖音主页链接', { placeholder: 'https://www.douyin.com/user/MS4wLjAB...', hint: '用来补 SEC_UID，补齐后才能拉取置顶与新作品' });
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
  }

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
  pageQueue = works.slice();
  $('#page').innerHTML = pageShell('合集', `${works.length} 条`, '', true) +
    `<div class="vwrap"><div class="grid">${works.map(cardHTML).join('')}</div></div>`;
}

async function renderSearch(query, tab = 'all', authorId = null, authorName = '', opt = {}) {
  HY = query;
  const sort = opt.sort || 'new';
  const only = opt.only || null;
  const page = $('#page');
  const kind = tab === 'video' ? 'video' : tab === 'album' ? 'album' : null;
  const res = await window.idy.search(query, { limit: 1, authorId: authorId || null, kind, sort, only })
    .catch((e) => ({ total: 0, items: [], authors: [], collections: [], error: e.message }));
  pageQueue = [];
  page.innerHTML = `<div class="search-page">
    <div class="page-back"><button class="btn sm ghost" onclick="goBack()">← 返回</button></div>
    <div class="search-head">“${esc(query)}” · ${authorId ? `仅在 <b>${esc(authorName || '该作者')}</b> 的作品中搜索 · ` : ''}找到 <b>${fmtCount(res.total || 0)}</b> 条作品${(res.authors || []).length ? `、${res.authors.length} 位作者` : ''}${res.error ? ' · ' + esc(res.error) : ''}${authorId ? ` <span class="tag-pill" data-scope-clear>× 取消限定</span>` : ''}</div>
    <div class="search-tabs">${[['all', '综合'], ['video', '视频'], ['album', '图集'], ...(authorId ? [] : [['author', '作者']])].map(([k, v]) => `<div class="t ${tab === k ? 'on' : ''}" data-stab="${k}">${v}</div>`).join('')}
      <span style="flex:1"></span>
      <select class="mini-sel" id="searchSort">
        ${[['new', '最新发布'], ['old', '最早发布'], ['like', '点赞最多'], ['size', '体积最大']].map(([k, v]) => `<option value="${k}" ${sort === k ? 'selected' : ''}>${v}</option>`).join('')}
      </select>
    </div>
    ${tab === 'all' ? `<div class="chips" style="margin:4px 0 8px">
      ${[['', '全部'], ['fav', '已收藏'], ['watched', '看过'], ['pinned', '置顶']].map(([k, v]) => `<div class="chip ${(!only && !k) || only === k ? 'active' : ''}" data-sonly="${k}">${v}</div>`).join('')}
    </div>` : ''}
    ${tab === 'author' || tab === 'all' ? `<div class="author-list">${(res.authors || []).map((a) => `<div class="author-row-card" data-author="${a.id}">${avatarHTML(a.name, '', a.id)}<div><div style="font-weight:600">${esc(a.name)}</div><div class="muted" style="font-size:11px">${a.workCount} 作品</div></div></div>`).join('')}</div>` : ''}
    ${(res.collections || []).length && tab === 'all' ? `<div class="tag-row" style="margin:8px 0">${res.collections.map((c) => `<span class="tag-pill" data-col="${c.id}">⊞ ${esc(c.name)} ${c.count}</span>`).join('')}</div>` : ''}
    ${tab !== 'author' ? `<div class="grid" id="searchGrid"></div>` : ''}
  </div>`;
  $$('[data-stab]', page).forEach((t) => t.onclick = () => renderSearch(query, t.dataset.stab, authorId, authorName, { sort, only }));
  $$('[data-col]', page).forEach((t) => t.onclick = () => location.hash = '#/col/' + t.dataset.col);
  const ss = $('#searchSort');
  if (ss) ss.onchange = () => renderSearch(query, tab, authorId, authorName, { sort: ss.value, only });
  $$('[data-sonly]', page).forEach((c) => c.onclick = () => renderSearch(query, tab, authorId, authorName, { sort, only: c.dataset.sonly || null }));
  if (authorId) {
    const x = $('[data-scope-clear]', page);
    if (x) x.onclick = () => { location.hash = '#/search?q=' + encodeURIComponent(query); };
  }
  if (tab === 'author') return;
  // 结果分批渲染：一次只取 60 条，滚到底再取，播放器顺序跟着累积
  paged = new PagedList(page, $('#searchGrid'),
    (o, l) => window.idy.search(query, { offset: o, limit: l, authorId: authorId || null, kind, sort, only }),
    (arr) => (arr.length ? arr.map(cardHTML).join('')
      : `<div class="empty" style="grid-column:1/-1"><div class="big">⌕</div>没有匹配的作品${only ? '（当前有筛选条件）' : ''}</div>`),
    { onItems: (arr) => pageQueue.push(...arr) });
}

async function renderMe() {
  const stats = STATE.stats;
  const his = (await window.idy.history(0, 6).catch(() => ({ items: [] }))).items || [];
  const favs = (await window.idy.favs(0, 6).catch(() => ({ items: [] }))).items || [];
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

// 点赞/收藏里的一条：本地有就放本地文件，没有就用抖音播放地址在软件内直接播
async function openDyItem(it) {
  const awemeId = String((it && it.awemeId) || '').replace(/\D/g, '');
  if (!awemeId) return;
  const localId = await window.idy.dyLocalWork(awemeId).catch(() => null);
  if (localId) return openWork(localId);
  const noteUrl = 'https://www.douyin.com/' + (it.imageCount ? 'note/' : 'video/') + awemeId;
  if (!it.videoUrl) {
    window.idy.openExternal(noteUrl);
    return toast('这条还没有播放地址，已用浏览器打开');
  }
  playerQueue = [];
  openPlayer({
    id: 'dy:' + awemeId,
    kind: 'video',
    remote: true,
    media: it.videoUrl,
    author: it.nickname || '抖音',
    authorId: '',
    desc: it.desc || '',
    title: it.desc || '',
    createdAt: it.createTime || 0,
    likes: it.likes || 0,
    dyId: awemeId,
    absPath: '',
  });
}

async function renderDyList(kind) {
  const title = { liked: '我的点赞', collections: '我的收藏', following: '我的关注' }[kind] || '抖音列表';
  const page = $('#page');
  const cacheKey = 'idy-dy-' + kind;
  const cached = (() => { try { return JSON.parse(localStorage.getItem(cacheKey) || '{}'); } catch { return {}; } })();
  const subHint = kind === 'following' ? '数据实时取自抖音（需登录）'
    : `数据实时取自抖音（需登录） · 直接存进「${kind === 'liked' ? '我的点赞' : '我的收藏'}」目录，图集连同原声一起落盘`;
  page.innerHTML = pageShell(title, subHint, '<span class="muted" id="dyListCount">加载中…</span>', true) +
    `<div class="vwrap" id="dyListBody"><div class="empty"><div class="big">…</div>正在拉取</div></div>`;
  const st = await window.idy.dyStatus().catch(() => ({ loggedIn: false }));
  if (!st.loggedIn) {
    if ((cached.items || []).length) {
      $('#dyListCount').textContent = `离线镜像 · ${cached.items.length} 条 · ${cached.at ? fmtDate(cached.at) : ''}`;
      $('#dyListBody').innerHTML = `<div class="grid">${cached.items.map((w) => `
        <div class="card" data-dyopen="${esc(w.awemeId || '')}">
          <div class="cover"><img src="${esc(w.coverUrl)}" loading="lazy" onerror="this.style.display='none'">
            <div class="cov-bot"><span class="lk">♥ ${fmtCount(w.likes || 0)}</span></div></div>
          <div class="card-info"><div class="card-desc">${esc(w.desc || '无文案')}</div>
          <div class="card-author"><span>${esc(w.nickname || '')}</span><span class="date">${fmtDate(w.createTime)}</span></div></div>
        </div>`).join('')}</div>`;
      $$('[data-dyopen]').forEach((el) => {
        el.onclick = () => openDyItem((cached.items || []).find((x) => String(x.awemeId) === el.dataset.dyopen) || { awemeId: el.dataset.dyopen });
      });
      return;
    }
    $('#dyListBody').innerHTML = `<div class="empty"><div class="big">🔒</div>需要先登录抖音<div style="margin-top:12px"><button class="btn" id="dyListLogin">登录</button></div></div>`;
    $('#dyListLogin').onclick = async () => { const r = await window.idy.dyLogin(); if (r.loggedIn) renderRoute(); };
    $('#dyListCount').textContent = '未登录';
    return;
  }
  if (kind === 'following') {
    let offset = 0, total = 0;
    const load = async (reset) => {
      const r = await window.idy.dyFollowing(offset, 40).catch(() => null);
      const items = (r && r.items) || [];
      offset += items.length;
      total = (r && r.total) || total || offset;
      $('#dyListCount').textContent = `${fmtCount(total)} 位 · 已显示 ${offset}`;
      const html = items.map((u) => `
        <div class="author-row-card" data-sec="${esc(u.secUid || '')}">
          <span class="avatar" style="width:44px;height:44px"><img src="${esc(u.avatar)}" onerror="this.remove()">${esc((u.nickname || '?')[0])}</span>
          <div style="min-width:0;flex:1"><div style="font-weight:600">${esc(u.nickname)}</div>
          <div class="muted" style="font-size:11px">${fmtCount(u.followerCount)} 粉丝 · ${esc((u.signature || '').slice(0, 30) || '--')}</div></div>
          <button class="btn sm ghost">抖音打开</button></div>`).join('');
      if (reset) $('#dyListBody').innerHTML = `<div class="author-list" id="dyFollowList"></div>`;
      const box = $('#dyFollowList');
      if (!box) return;
      if (!items.length && !box.children.length) {
        box.innerHTML = `<div class="empty"><div class="big">◌</div>没有关注任何账号</div>`;
        return;
      }
      box.insertAdjacentHTML('beforeend', html);
      $$('.author-row-card[data-sec]', box).forEach((el) => {
        el.onclick = () => window.idy.openExternal('https://www.douyin.com/user/' + el.dataset.sec);
      });
      const more = $('#dyFollowMore');
      if (more) more.remove();
      if (!r || !r.hasMore) return;
      box.insertAdjacentHTML('beforeend', '<div style="padding:10px 0"><button class="btn ghost" id="dyFollowMore" style="width:100%">加载更多</button></div>');
      $('#dyFollowMore').onclick = (ev) => { ev.currentTarget.remove(); load(false); };
    };
    await load(true);
    return;
  }

  // 点赞 / 收藏：按 cursor 翻页，滑到底自动续，支持一键下载到本地
  // 下载落到 素材根/我的点赞/作者、素材根/我的收藏/作者，与扫描规则一致
  const dlGroup = kind === 'liked' ? '我的点赞' : '我的收藏';
  let cursor = 0, hasMore = true, busy = false, all = [];
  $('#dyListBody').innerHTML = '<div class="grid" id="dyGrid"></div>';
  const grid = $('#dyGrid');
  const append = (items) => {
    if (!items.length) return;
    all = all.concat(items);
    grid.insertAdjacentHTML('beforeend', items.map((w) => `
      <div class="card" data-dyopen="${esc(w.awemeId || '')}">
        <div class="cover">
          <img src="${esc(w.coverUrl)}" loading="lazy" onerror="this.style.display='none'">
          <div class="cov-top">${w.imageCount ? '<span class="badge album">图集</span>' : ''}</div>
          <div class="cov-bot"><span class="lk">♥ ${fmtCount(w.likes || 0)}</span></div></div>
        <div class="card-info"><div class="card-desc">${esc(w.desc || '无文案')}</div>
        <div class="card-author"><span>${esc(w.nickname || '')}</span><span class="date">${fmtDate(w.createTime)}</span>
          <button class="btn sm ghost" data-dydl="${esc(w.awemeId || '')}" style="margin-left:auto">下载</button></div></div>
      </div>`).join(''));
  };
  const load = async () => {
    if (busy || !hasMore) return;
    busy = true;
    try {
      const r = kind === 'liked'
        ? await window.idy.dyLiked(cursor, 30).catch(() => null)
        : await window.idy.dyCollections(cursor, 30).catch(() => null);
      const items = (r && r.items) || [];
      append(items);
      cursor = (r && r.cursor) || cursor + items.length;
      hasMore = !!(r && r.hasMore) && items.length > 0;
      $('#dyListCount').textContent = `已加载 ${all.length} 条${hasMore ? ' · 继续下滑加载更多' : ''}`;
      try { localStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), items: all.slice(-80) })); } catch { }
      if (!items.length && !all.length) {
        grid.innerHTML = `<div class="empty" style="grid-column:1/-1"><div class="big">◌</div>${kind === 'liked' ? '还没有点赞的作品' : '还没有收藏的作品'}</div>`;
      }
    } finally { busy = false; }
  };
  await load();
  $('#page').addEventListener('scroll', () => {
    const near = $('#page').scrollHeight - $('#page').scrollTop - $('#page').clientHeight < 700;
    if (near) load();
  }, { passive: true });
  $('#dyGrid').onclick = async (e) => {
    const dl = e.target.closest('[data-dydl]');
    if (dl) {
      e.preventDefault(); e.stopPropagation();
      const it = all.find((x) => String(x.awemeId) === dl.dataset.dydl);
      if (!it) return;
      dl.disabled = true; dl.textContent = '下载中';
      const r = await window.idy.dyDownload([it], dlGroup);
      toast(r && r.okCount ? '已下载到素材根' : '下载失败：' + ((r && (r.failures && r.failures[0] && r.failures[0].reason || r.error)) || ''));
      dl.disabled = false; dl.textContent = '下载';
      return;
    }
    const card = e.target.closest('[data-dyopen]');
    if (card) openDyItem(all.find((x) => String(x.awemeId) === card.dataset.dyopen) || { awemeId: card.dataset.dyopen });
  };
  const bar = document.createElement('div');
  bar.style.cssText = 'padding:12px 0;display:flex;gap:8px';
  bar.innerHTML = '<button class="btn ghost" id="dyDlAll">下载已加载的 ' + all.length + ' 条</button>';
  grid.after(bar);
  $('#dyDlAll').onclick = async () => {
    if (!all.length) return;
    const b = $('#dyDlAll');
    b.disabled = true; b.textContent = '下载中…（可到任务中心看进度）';
    const r = await window.idy.dyDownload(all, dlGroup);
    b.disabled = false; b.textContent = `下载已加载的 ${all.length} 条`;
    toast(r.ok ? `成功 ${r.okCount} 条，失败 ${r.fail}` : '下载失败：' + (r.error || ''));
  };
}

