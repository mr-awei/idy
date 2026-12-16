'use strict';

// 收藏、历史、设置、素材源
// 由 app.js 按原顺序拆出，加载顺序不可调换（见 index.html）。
async function renderFavs() {
  const page = $('#page');
  const head = await window.idy.favs(0, 1).catch(() => ({ total: 0 }));
  pageQueue = [];
  page.innerHTML = pageShell('收藏', '本地收藏 · 云端收藏待登录', `<span class="muted">${fmtCount(head.total || 0)} 条</span>`) +
    `<div class="vwrap"><div class="grid" id="favGrid"></div></div>`;
  paged = new PagedList(page, $('#favGrid'), (o, l) => window.idy.favs(o, l),
    (arr) => (arr.length ? arr.map(cardHTML).join('')
      : '<div class="empty" style="grid-column:1/-1"><div class="big">♡</div>还没有收藏，去视频页点星号</div>'),
    { onItems: (arr) => pageQueue.push(...arr) });
}

async function renderHistory() {
  const page = $('#page');
  const head = await window.idy.history(0, 1).catch(() => ({ total: 0 }));
  pageQueue = [];
  page.innerHTML = pageShell('观看历史', '本地进度记忆 · 可单条删除', `<span class="muted">${fmtCount(head.total || 0)} 条</span><button class="btn sm ghost" id="histClearAll">清空全部</button>`) +
    `<div class="vwrap"><div id="histList"></div></div>`;
  const row = (w) => `<div class="panel-row" style="cursor:pointer" data-work="${w.id}">
      <div style="width:72px;height:96px;border-radius:5px;overflow:hidden;background:var(--card);flex:0 0 72px"><img src="idy://thumb/${w.id}" style="width:100%;height:100%;object-fit:cover" onerror="this.style.display='none'"></div>
      <div style="flex:1;min-width:0"><div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(w.title)}</div>
      <div class="muted" style="font-size:12px;margin-top:4px">${esc(w.author)} · ${fmtTime(w.posMs / 1000)} / ${fmtTime(w.durMs / 1000)}</div></div>
      <button class="btn sm" data-hist-play="${w.id}">继续播放</button>
      <button class="btn sm ghost" data-hist-del="${w.id}" title="从历史中删除">✕</button></div>`;
  paged = new PagedList(page, $('#histList'), (o, l) => window.idy.history(o, l),
    (arr) => (arr.length ? arr.map(row).join('') : '<div class="empty"><div class="big">◷</div>暂无观看记录</div>'),
    { onItems: (arr) => pageQueue.push(...arr) });
  $('#histList').onclick = async (e) => {
    const del = e.target.closest('[data-hist-del]');
    if (del) {
      e.stopPropagation();
      await window.idy.historyRemove(del.dataset.histDel);
      toast('已从历史中删除');
      renderHistory();
      return;
    }
    const play = e.target.closest('[data-hist-play]');
    if (play) { e.stopPropagation(); openWork(play.dataset.histPlay); return; }
  };
  if ($('#histClearAll')) $('#histClearAll').onclick = async () => {
    if (!confirm('清空全部观看记录？（素材文件不受影响）')) return;
    await window.idy.historyClear();
    toast('观看历史已清空');
    renderHistory();
  };
}

// 设置页当前分组（采集页「采集设置」按钮会先把它设成 collect 再跳过来）
let settingsSec = 'look';
async function renderSettings() {
  const s = STATE.stats;
  const dy = await window.idy.dyStatus().catch(() => ({ loggedIn: false, syncedAt: 0, authors: 0 }));
  const cs = await window.idy.collectSettings().catch(() => ({}));
  const csec = (k) => `set-sec${settingsSec === k ? '' : ' hidden'}`;
  const ck = (k) => (cs[k] ? 'checked' : '');
  const mi = window.idy.mpv.infoSync();
  const engine = mi && mi.available
    ? `libmpv · ${String(mi.bin || 'mpv.exe').split(/[\\/]/).pop()}`
    : 'Chromium 原生 video（libmpv 不可用）';
  $('#page').innerHTML = `<div class="me-wrap" style="max-width:960px">
    <div class="feed-title"><h2>设置</h2><div class="desc">按用途分组，常用项前置</div></div>
    <div class="set-tabs" id="setTabs">
      ${[['look', '外观与播放'], ['data', '素材与索引'], ['dy', '抖音与作者'], ['collect', '采集设置'], ['store', '存储与备份'], ['adv', '高级与诊断']]
        .map(([k, t]) => `<button data-sec-btn="${k}" class="${settingsSec === k ? 'on' : ''}">${t}</button>`).join('')}
    </div>

    <div class="${csec('look')}" data-sec="look"><div class="panel" style="margin-top:10px">
      <div class="panel-row"><span class="k">主题</span><span class="v" id="themeVal">${document.documentElement.dataset.theme === 'dark' ? '深色' : '浅色'}</span><button class="btn sm ghost" id="themeRow">切换</button></div>
      <div class="panel-row"><span class="k">主题色</span><span class="v">强调色，影响按钮与高亮</span>
        <span class="palette" id="palette">${['', '#e5484d', '#0d9488', '#7c3aed', '#c2410c', '#2563eb'].map((c) => `<i data-accent="${c}" style="background:${c || 'var(--ink)'}" class="${(localStorage.getItem('idy-accent') || '') === c ? 'on' : ''}"></i>`).join('')}</span>
      </div>
      <div class="panel-row"><span class="k">字号</span><span class="v" id="fontVal">${Number(localStorage.getItem('idy-font') || 100)}%</span>
        <button class="btn sm ghost" data-font="-1">小</button><button class="btn sm ghost" data-font="0">标准</button><button class="btn sm ghost" data-font="1">大</button></div>
      <div class="panel-row"><span class="k">界面缩放</span><span class="v" id="scaleVal">100%</span><button class="btn sm ghost" id="scaleDown">−</button><button class="btn sm ghost" id="scaleUp">＋</button></div>
      <div class="panel-row"><span class="k">自动连播</span><span class="v" id="autoPlayVal">--</span><button class="btn sm ghost" id="autoPlayBtn">切换</button></div>
      <div class="panel-row"><span class="k">快捷键</span><span class="v">播放器快捷键可自定义，按 ? 随时查看</span><button class="btn sm ghost" id="shortcutBtn">打开面板</button></div>
      <div class="panel-row"><span class="k">播放内核</span><span class="v">${esc(engine)}</span></div>
      <div class="panel-row"><span class="k">版本</span><span class="v">0.1.0-dev · schema v1</span></div>
    </div></div>

    <div class="${csec('data')}" data-sec="data"><div class="panel" style="margin-top:10px">
      <div class="panel-row"><span class="k">素材根目录</span><span class="v">${esc(STATE.sourceRoot || '未设置')}${s.rootExists === false ? ' · <b style="color:#e5484d">不可读</b>' : ''}</span><button class="btn sm" id="rootBtn">选择目录</button></div>
      <div class="panel-row"><span class="k">数据目录</span><span class="v">${esc(STATE.dataDir)}</span><button class="btn sm ghost" id="dataDirBtn">打开</button></div>
      <div class="panel-row"><span class="k">素材体积</span><span class="v">${fmtBytes((s.bytes || 0))}</span></div>
      <div class="panel-row"><span class="k">数据库</span><span class="v">${esc(s.dbPath || '')}</span></div>
      <div class="panel-row"><span class="k">索引</span><span class="v">${s.authors} 作者 / ${fmtCount(s.works)} 视频 / ${fmtCount(s.albums)} 图集 / ${s.mixes} 合集</span><button class="btn sm" id="scanIncBtn">增量更新</button><button class="btn sm ghost" id="rebuildBtn">全量重建</button></div>
      <div class="panel-row"><span class="k">扫描进度</span><span class="v" id="scanProgVal">空闲</span><button class="btn sm ghost hidden" id="scanCancelBtn">取消扫描</button></div>
      <div class="panel-row"><span class="k">自动重扫</span><span class="v" id="autoVal">--</span><button class="btn sm ghost" id="autoBtn">切换</button></div>
      <div class="panel-row"><span class="k">文件监听</span><span class="v" id="watchVal">--</span><button class="btn sm ghost" id="watchBtn">切换</button></div>
      <div class="panel-row"><span class="k">数据目录迁移</span><span class="v">把数据库 / 缓存 / 备份整体搬到别的盘，完成后自动重启</span><button class="btn sm ghost" id="migrateBtn">迁移</button></div>
      <div class="panel-row"><span class="k">缩略图预热</span><span class="v" id="thumbVal">未运行</span><button class="btn sm" id="thumbBtn">开始预热</button><button class="btn sm ghost hidden" id="thumbStopBtn" style="margin-left:6px">停止</button></div>
      <div class="panel-row"><span class="k">数据体检</span><span class="v">索引/缓存/日志一次检查，给出修复建议</span><button class="btn sm ghost" id="healthBtn">打开</button></div>
    </div></div>

    <div class="${csec('dy')}" data-sec="dy"><div class="panel" style="margin-top:10px">
      <div class="panel-row"><span class="k">作者资料采集</span><span class="v" id="setDyVal">${dy.syncedAt ? '上次采集 ' + new Date(dy.syncedAt).toLocaleString() : '尚未采集'} · 头像/简介/抖音号按需补齐</span><button class="btn sm" id="dySyncAll">采集/更新</button><button class="btn sm ghost hidden" id="dyStop" style="margin-left:6px">停止</button></div>
      <div class="panel-row"><span class="k">图集背景音乐</span><span class="v" id="musicVal">--</span><button class="btn sm" id="musicBtn">采集音乐</button><button class="btn sm ghost hidden" id="musicStopBtn" style="margin-left:6px">停止</button></div>
      <div class="panel-row"><span class="k">作者置顶补齐</span><span class="v" id="pinsVal">慢速逐位作者拉取，失败会给出原因</span><button class="btn sm" id="pinsBtn">补齐置顶</button><button class="btn sm ghost hidden" id="pinsStop" style="margin-left:6px">停止</button><button class="btn sm ghost" id="pinsBulk" style="margin-left:6px">批量粘链接</button></div>
      <div class="panel-row"><span class="k">账号修复中心</span><span class="v">缺 SEC_UID / 缺头像 / 置顶未同步，集中处理</span><button class="btn sm" id="repairBtn">打开</button></div>
      <div class="panel-row"><span class="k">账号与安全</span><span class="v">${dy.loggedIn ? '抖音已登录（可拉取我的点赞/收藏/关注）' : '未登录'}</span><button class="btn sm ghost" id="setLogin">${dy.loggedIn ? '退出登录' : '登录抖音'}</button></div>
      <div class="panel-row"><span class="k">自动追更下载</span><span class="v" id="autoDlVal">--</span><button class="btn sm ghost" id="autoDlBtn">切换</button></div>
      <div class="panel-row"><span class="k">抖音通道</span><span class="v" id="dyStateVal">--</span><button class="btn sm ghost" id="dyStateBtn">刷新</button></div>
      <div class="panel-row"><span class="k">抖音接口自检</span><span class="v" id="probeVal">未检测</span><button class="btn sm" id="probeBtn">开始检测</button></div>
      <div id="probeList" style="padding:2px 18px 12px"></div>
    </div></div>

    <div class="${csec('collect')}" data-sec="collect"><div class="panel" style="margin-top:10px">
      <div class="panel-row"><span class="k">每位作者最多新采</span><span class="v"><input id="csMaxNew" type="number" min="0" step="1" value="${Number(cs.maxNew) || 0}" style="width:84px"> 条 · 0 表示不限（已下载的不计数）</span></div>
      <div class="panel-row"><span class="k">发布时间范围</span><span class="v"><input id="csStart" type="date" value="${esc(cs.startDate || '')}"> 至 <input id="csEnd" type="date" value="${esc(cs.endDate || '')}"> <span class="muted">留空不限 · 翻到起始日期之前自动停</span></span></div>
      <div class="panel-row"><span class="k">作品类型</span><span class="v"><select id="csKind" class="select">
          ${[[0, '横竖均采 + 图集'], [1, '仅横屏视频'], [2, '仅竖屏视频'], [3, '只采图集']].map(([v, t]) => `<option value="${v}" ${Number(cs.videoKind) === v ? 'selected' : ''}>${t}</option>`).join('')}
        </select>
        <label style="margin-left:12px"><input id="csAlbums" type="checkbox" ${ck('albums')}> 下载图集</label>
        <label style="margin-left:12px">视频最长 <input id="csMaxDur" type="number" min="0" value="${Number(cs.maxDur) || 0}" style="width:64px"> 秒（0 不限）</label></span></div>
      <div class="panel-row"><span class="k">保存方式</span><span class="v">
        <label><input id="csByYear" type="checkbox" ${ck('byYear')}> 分年度</label>
        <label style="margin-left:12px"><input id="csByQuarter" type="checkbox" ${ck('byQuarter')}> 分季度</label>
        <label style="margin-left:12px"><input id="csSetTime" type="checkbox" ${ck('setFileTime')}> 文件时间=发布时间</label>
        <label style="margin-left:12px"><input id="csCover" type="checkbox" ${ck('cover')}> 存封面（缓存目录）</label>
        <label style="margin-left:12px"><input id="csMusic" type="checkbox" ${ck('music')}> 存原声 mp3</label></span></div>
      <div class="panel-row"><span class="k">文件名模板</span><span class="v"><input id="csTpl" value="${esc(cs.tpl || '%ID_%Desc')}" style="width:190px"> 文案保留 <input id="csDescLen" type="number" min="0" max="200" value="${cs.descLen === undefined ? 88 : Number(cs.descLen) || 0}" style="width:60px"> 字
        <label style="margin-left:12px"><input id="csStrip" type="checkbox" ${ck('strip')}> 去掉 # @ 符号</label></span></div>
      <div class="panel-row"><span class="k">采集节奏</span><span class="v">请求间隔 <input id="csGap" type="number" min="300" max="8000" step="100" value="${Number(cs.gap) || 1200}" style="width:80px"> 毫秒（越大越慢越稳，1200 = 默认）
        <label style="margin-left:12px"><input id="csSkip" type="checkbox" ${ck('skipExisting')}> 已下载跳过</label>
        <label style="margin-left:12px"><input id="csForce" type="checkbox" ${ck('forceAll')}> 强制翻完所有作品</label></span></div>
      <div class="muted" style="font-size:11px;padding:4px 18px 12px;line-height:1.7">模板标签：%ID %Desc %Author %Date %Year %Month %Day %Time %Ratio %Digg %Comment %Collect %Share · 分年/季目录与旧工具一致：作者/2026年/第4季度/ID_文案.mp4；图集为 ID_文案/0001.jpg + 原声.mp3 · 改动即保存，采集页生效</div>
    </div></div>

    <div class="${csec('store')}" data-sec="store"><div class="panel" style="margin-top:10px">
      <div class="panel-row"><span class="k">存储分析</span><span class="v">按作者与类型统计，检测重复文件</span><button class="btn sm ghost" id="storageBtn">查看</button></div>
      <div class="panel-row"><span class="k">缓存管理</span><span class="v" id="cacheVal">--</span><button class="btn sm ghost" id="cacheRefresh">刷新</button></div>
      <div class="panel-row" style="border-top:0"><span class="k" style="width:200px">清理缓存</span><span class="v">${''}</span>
        <button class="btn sm ghost" data-cache="thumbs">缩略图</button>
        <button class="btn sm ghost" data-cache="avatars">头像</button>
        <button class="btn sm ghost" data-cache="music">音乐</button>
        <button class="btn sm ghost" data-cache="transcode">转码</button></div>
      <div class="panel-row"><span class="k">备份与恢复</span><span class="v" id="backupVal">--</span><button class="btn sm" id="backupBtn">立即备份</button><button class="btn sm ghost" id="restoreBtn">恢复</button><button class="btn sm ghost" id="backupTimeline">时间线</button></div>
      <div id="backupList" style="padding:2px 18px 12px"></div>
      <div class="panel-row"><span class="k">回收站</span><span class="v" id="trashVal">--</span><button class="btn sm ghost" id="trashBtn">打开</button></div>
      <div class="panel-row"><span class="k">自动备份</span><span class="v" id="autoBackupVal">--</span><button class="btn sm ghost" id="autoBackupBtn">切换</button>
        <select class="select" id="backupHours"><option value="6">每 6 小时</option><option value="24">每天</option><option value="72">每 3 天</option><option value="168">每周</option></select>
        <select class="select" id="backupKeep"><option value="5">保留 5 份</option><option value="10">保留 10 份</option><option value="20">保留 20 份</option></select></div>
      <div class="panel-row"><span class="k">文案导出</span><span class="v">导出全部作品的文案与抖音链接</span><button class="btn sm ghost" id="exportDescBtn">导出</button></div>
      <div class="panel-row"><span class="k">导出 CSV</span><span class="v">作品 / 作者 / 观看记录</span><button class="btn sm ghost" data-csv="works">作品</button><button class="btn sm ghost" data-csv="authors">作者</button><button class="btn sm ghost" data-csv="watch">观看</button></div>
      <div class="panel-row"><span class="k">搜索历史</span><span class="v" id="histVal">--</span><button class="btn sm ghost" id="histClear">清空</button></div>
    </div></div>

    <div class="${csec('adv')}" data-sec="adv"><div class="panel" style="margin-top:10px">
      <div class="panel-row"><span class="k">任务中心</span><span class="v">扫描 / 同步 / 置顶 / 查重 / 备份的进度与取消</span><button class="btn sm ghost" id="taskOpen">打开</button></div>
      <div class="panel-row"><span class="k">运行错误</span><span class="v" id="errVal">--</span><button class="btn sm ghost" id="errBtn">刷新</button><button class="btn sm ghost" id="errOpenBtn">定位日志</button><button class="btn sm ghost" id="errClearBtn">清空</button></div>
      <div id="errList" style="padding:0 18px 12px"></div>
      <div class="panel-row"><span class="k">日志查看器</span><span class="v">内置 tail + 过滤 + 复制，不用再去文件夹</span><button class="btn sm ghost" id="logViewBtn">打开</button></div>
      <div class="panel-row"><span class="k">采集看板</span><span class="v">扫描成功率 / 耗时趋势 / 抖音通道状态</span><button class="btn sm ghost" id="dashBtn">打开</button></div>
    </div></div>
  </div>`;
  // 设置分组：只有外观组默认展开，避免一屏塞满
  $$('[data-sec-btn]').forEach((b) => b.onclick = () => {
    settingsSec = b.dataset.secBtn;
    $$('[data-sec-btn]').forEach((x) => x.classList.toggle('on', x === b));
    $$('[data-sec]').forEach((s) => s.classList.toggle('hidden', s.dataset.sec !== b.dataset.secBtn));
  });
  // 采集设置：改动即保存
  const csPatch = () => ({
    maxNew: Math.max(0, Number($('#csMaxNew').value) || 0),
    startDate: $('#csStart').value || '',
    endDate: $('#csEnd').value || '',
    videoKind: Number($('#csKind').value) || 0,
    albums: $('#csAlbums').checked,
    maxDur: Math.max(0, Number($('#csMaxDur').value) || 0),
    byYear: $('#csByYear').checked,
    byQuarter: $('#csByQuarter').checked,
    setFileTime: $('#csSetTime').checked,
    cover: $('#csCover').checked,
    music: $('#csMusic').checked,
    tpl: $('#csTpl').value.trim() || '%ID_%Desc',
    descLen: Math.max(0, Math.min(200, Number($('#csDescLen').value) || 0)),
    strip: $('#csStrip').checked,
    gap: Math.max(300, Math.min(8000, Number($('#csGap').value) || 1200)),
    skipExisting: $('#csSkip').checked,
    forceAll: $('#csForce').checked,
  });
  $$('[data-sec="collect"] input, [data-sec="collect"] select').forEach((el) => el.addEventListener('change', async () => {
    const r = await window.idy.collectSettings(csPatch()).catch(() => null);
    if (r && $('#csByQuarter')) $('#csByQuarter').checked = !!r.byQuarter;   // 不分年时季度会被强制关掉
  }));
  $('#dataDirBtn').onclick = () => window.idy.reveal(STATE.dataDir);
  $('#shortcutBtn').onclick = () => showHelp();
  $('#healthBtn').onclick = () => { location.hash = '#/health'; };
  $('#taskOpen').onclick = () => openTaskDrawer(true);
  $('#errOpenBtn').onclick = () => window.idy.errorsOpen();
  $('#errClearBtn').onclick = async () => { await window.idy.errorsClear(); toast('日志已清空'); renderSettings(); };
  const showScan = async () => {
    const st = await window.idy.scanStatus().catch(() => null);
    const v = $('#scanProgVal');
    if (!v) return;
    if (st && st.scanning && st.progress) {
      v.textContent = `扫描中 ${st.progress.percent || 0}% · ${st.progress.current || ''} · ${st.progress.works || 0} 条`;
      $('#scanCancelBtn').classList.remove('hidden');
    } else {
      v.textContent = '空闲';
      $('#scanCancelBtn').classList.add('hidden');
    }
  };
  showScan();
  $('#scanCancelBtn').onclick = async () => { await window.idy.scanCancel(); toast('已请求取消，处理完当前作者即停'); };
  const showCache = async () => {
    const c = await window.idy.cacheStats().catch(() => null);
    if (!c || !$('#cacheVal')) return;
    $('#cacheVal').textContent = `缩略图 ${fmtBytes(c.thumbs.bytes)} / 头像 ${fmtBytes(c.avatars.bytes)} / 音乐 ${fmtBytes(c.music.bytes)} / 转码 ${fmtBytes(c.transcode.bytes)}`;
  };
  showCache();
  $('#cacheRefresh').onclick = showCache;
  $$('[data-cache]').forEach((b) => b.onclick = async () => {
    if (!confirm(`清理${({ thumbs: '缩略图', avatars: '头像', music: '背景音乐', transcode: '转码产物' })[b.dataset.cache]}缓存？（可重新生成，素材文件不受影响）`)) return;
    await window.idy.cacheClear(b.dataset.cache).catch(() => null);
    toast('缓存已清理');
    showCache();
  });
  const showBackupPolicy = async () => {
    const p = await window.idy.backupPolicy().catch(() => null);
    if (!p || !$('#autoBackupVal')) return;
    $('#autoBackupVal').textContent = `${p.on ? '开启' : '关闭'} · 每 ${p.hours} 小时${p.last ? ' · 上次 ' + new Date(p.last).toLocaleString() : ''}`;
    $('#backupHours').value = String(p.hours);
    $('#backupKeep').value = String(p.keep);
  };
  showBackupPolicy();
  $('#autoBackupBtn').onclick = async () => {
    const p = await window.idy.backupPolicy().catch(() => null);
    await window.idy.backupPolicy({ on: !(p && p.on) });
    showBackupPolicy();
    toast(p && p.on ? '已关闭自动备份' : '已开启自动备份');
  };
  $('#backupHours').onchange = async (e) => { await window.idy.backupPolicy({ hours: Number(e.target.value) }); showBackupPolicy(); };
  $('#backupKeep').onchange = async (e) => { await window.idy.backupPolicy({ keep: Number(e.target.value) }); showBackupPolicy(); };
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
  const showDyState = async () => {
    const st = await window.idy.dyState().catch(() => null);
    if (!st || !$('#dyStateVal')) return;
    $('#dyStateVal').textContent = `${st.busy ? '繁忙（队列 ' + st.pending + '）' : '空闲'} · 参数版本 ${st.version}${st.badStreak ? ' · 连续失败 ' + st.badStreak : ''}`;
  };
  showDyState();
  $('#dyStateBtn').onclick = showDyState;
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
    $('#musicStopBtn').classList.remove('hidden');
    $('#musicVal').textContent = '正在逐个拉取图集原声…';
    const onProg = (p) => { $('#musicVal').textContent = `已处理 ${p.done}/${p.total} · 成功 ${p.ok} · 跳过 ${p.fail}`; };
    window.idy.onMusicProgress(onProg);
    await window.idy.musicCollect().catch(() => null);
    btn.disabled = false; btn.textContent = '重新采集';
    $('#musicStopBtn').classList.add('hidden');
    await showMusicStats();
  };
  $('#musicStopBtn').onclick = async () => { await window.idy.musicStop(); toast('已请求停止，当前图集处理完即停'); };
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
    await refreshState();
    renderRoute();
  };
  $('#pinsBulk').onclick = async () => {
    const txt = await askText('批量粘贴作者主页链接', {
      multiline: true, placeholder: '一行一个链接或昵称＋链接',
      hint: '抖音 App 里作者主页 → 分享 → 复制链接；Ctrl+Enter 提交'
    });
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
    $('#thumbStopBtn').classList.remove('hidden');
    // 进度由全局 onThumbs 统一刷新（这里再注册会顶掉全局监听，页头就不动了）
    const r = await window.idy.prewarmThumbs().catch(() => null);
    if (r && r.running) toast('封面预热已在运行，进度见页头');
    else $('#thumbStopBtn').classList.add('hidden');
  };
  $('#thumbStopBtn').onclick = async () => { await window.idy.thumbsStop(); toast('已请求停止预热'); };
  $$('[data-csv]').forEach((b) => b.onclick = async () => {
    const r = await window.idy.exportCsv(b.dataset.csv);
    toast(!r ? '已取消导出' : '已导出 ' + r.n + ' 条：' + r.path);
  });
  const showErrs = async () => {
    const e = await window.idy.errorsRecent().catch(() => ({ last: [], blocked: 0 }));
    const last = (e.last || []).slice(-8).reverse();
    // 连轮转文件一起统计，否则刚轮转完会显示「0 条」
    $('#errVal').textContent = `主进程错误 ${e.runtime || '0 条'}（${e.files || 0} 个日志文件 / ${fmtBytes(e.bytes || 0)}） · 深链拦截 ${e.blocked || 0} 次`;
    $('#errList').innerHTML = last.length ? last.map((m) => `<div class="probe-row"><span class="probe-dot bad"></span>
      <span style="flex:1;word-break:break-all" class="muted">${esc(m).slice(0, 260)}</span></div>`).join('') : '<div class="muted" style="padding:6px 0">没有崩溃或异常记录</div>';
  };
  showErrs();
  $('#errBtn').onclick = showErrs;

  const showBackups = async () => {
    const list = await window.idy.backupList().catch(() => []);
    $('#backupVal').textContent = list.length ? `已有 ${list.length} 份，最新 ${new Date(list[0].at).toLocaleString()}` : '暂无备份';
  };
  showBackups();
  // 备份时间线：每份备份的体积/作者数/作品数 + 单表回滚
  $('#backupTimeline').onclick = async () => {
    const box = $('#backupList');
    box.innerHTML = '<div class="muted" style="padding:6px 0">正在读取备份内容…</div>';
    const list = await window.idy.backupList().catch(() => []);
    if (!list.length) { box.innerHTML = '<div class="muted" style="padding:6px 0">还没有备份</div>'; return; }
    const rows = await Promise.all(list.slice(0, 6).map(async (b) => {
      const info = await window.idy.backupInspect(b.path).catch(() => null);
      return { b, info };
    }));
    box.innerHTML = rows.map(({ b, info }) => `<div class="bkp-row">
        <div class="bkp-main">
          <b>${esc(b.name)}</b>
          <span class="muted">${fmtBytes(b.size)} · ${new Date(b.at).toLocaleString()} · ${b.kind === 'auto' ? '自动' : b.kind === 'pre-restore' ? '恢复前快照' : '手动'}</span>
          ${info && info.ok !== false ? `<span class="muted">${info.authors} 作者 / ${info.works} 作品 / ${info.images} 图${
            (() => {
              const cur = (STATE.stats.works || 0) + (STATE.stats.albums || 0);
              const diff = info.works - cur;
              if (!diff) return ' · 与当前一致';
              return diff > 0 ? ` · 比当前多 ${diff} 条` : ` · 比当前少 ${-diff} 条`;
            })()
          }</span>` : '<span class="muted">内容读取失败</span>'}
        </div>
        <div class="bkp-ops">
          <button class="btn sm ghost" data-bkp-restore="${esc(b.path)}">整库恢复</button>
          <select class="mini-sel" data-bkp-table="${esc(b.path)}">
            <option value="">单表回滚…</option>
            ${[['work', '作品'], ['author', '作者'], ['collection', '合集'], ['collection_item', '合集条目'], ['watch', '观看记录'], ['fav', '收藏'], ['comment', '评论'], ['mix', '合集与混剪'], ['work_image', '图集图片']].map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
          </select>
        </div>
      </div>`).join('');
    $$('[data-bkp-restore]').forEach((btn) => btn.onclick = async () => {
      if (!confirm('整库恢复会覆盖当前数据库（会先自动存一份快照）。继续？')) return;
      const r = await window.idy.backupRestore(btn.dataset.bkpRestore).catch(() => null);
      toast(r && r.ok ? '已恢复，正在重新加载' : '恢复失败：' + ((r && r.error) || ''));
      if (r && r.ok) { await refreshState(); renderRoute(); }
    });
    $$('[data-bkp-table]').forEach((sel) => sel.onchange = async () => {
      const table = sel.value;
      if (!table) return;
      sel.value = '';
      if (!confirm(`只把这一个表换回备份里的内容？其余表保持现状。`)) return;
      const r = await window.idy.backupRestoreTable(sel.dataset.bkpTable, table).catch((e) => ({ ok: false, error: e.message }));
      toast(r && r.ok ? `已回滚 ${table}（${r.n} 行）` : '回滚失败：' + ((r && r.error) || ''));
      if (r && r.ok) { await refreshState(); renderRoute(); }
    });
  };
  // 文件监听
  const showWatch = async () => {
    const r = await window.idy.watchFilesGet().catch(() => ({ on: false, supported: false }));
    $('#watchVal').textContent = !r.supported ? '当前平台不支持递归监听' : (r.on ? '开启 · 素材变化后 2.5 秒自动增量' : '关闭');
    $('#watchBtn').disabled = !r.supported;
  };
  showWatch();
  $('#watchBtn').onclick = async (e) => {
    const on = await window.idy.watchFiles(!((await window.idy.watchFilesGet()).on)).catch(() => false);
    toast(on ? '已开启文件监听' : '已关闭文件监听');
    showWatch();
  };
  // 自动追更下载
  const showAutoDl = async () => {
    const r = await window.idy.autoDownload().catch(() => ({ on: false }));
    $('#autoDlVal').textContent = r.on ? '开启 · 检查更新时自动下载新作品（最多 5 条/作者）' : '关闭 · 只提示不下载';
  };
  showAutoDl();
  $('#autoDlBtn').onclick = async () => {
    const cur = await window.idy.autoDownload().catch(() => ({ on: false }));
    const r = await window.idy.autoDownload(!cur.on);
    toast(r.on ? '已开启自动下载' : '已关闭自动下载');
    showAutoDl();
  };
  $('#migrateBtn').onclick = async () => {
    if (!confirm('迁移会把数据目录整体复制到新位置，完成后自动重启。继续？')) return;
    const r = await window.idy.migrateDataDir().catch((e) => ({ ok: false, error: e.message }));
    if (!r || r.canceled) return;
    toast(r.ok ? `已迁移 ${r.files} 个文件，正在重启…` : '迁移失败：' + (r.error || ''));
  };
  $('#trashBtn').onclick = () => { location.hash = '#/trash'; };
  const showTrash = async () => {
    const r = await window.idy.trashList({ limit: 1 }).catch(() => ({ total: 0 }));
    $('#trashVal').textContent = r.total ? `${r.total} 条待清理（30 天后自动清）` : '空';
  };
  showTrash();
  $('#logViewBtn').onclick = () => { location.hash = '#/logs'; };
  $('#dashBtn').onclick = () => { location.hash = '#/dashboard'; };
  $$('[data-accent]').forEach((el) => el.onclick = () => {
    const c = el.dataset.accent;
    if (c) document.documentElement.style.setProperty('--red', c);
    else document.documentElement.style.removeProperty('--red');
    try { c ? localStorage.setItem('idy-accent', c) : localStorage.removeItem('idy-accent'); } catch { }
    $$('[data-accent]').forEach((x) => x.classList.toggle('on', x === el));
    toast('主题色已更新');
  });
  $$('[data-font]').forEach((el) => el.onclick = () => {
    const v = Number(el.dataset.font);
    const pct = v < 0 ? 92 : v > 0 ? 110 : 100;
    document.documentElement.style.fontSize = pct === 100 ? '' : (pct / 100 * 16) + 'px';
    try { localStorage.setItem('idy-font', String(pct)); } catch { }
    const fv = $('#fontVal');
    if (fv) fv.textContent = pct + '%';
    toast('字号：' + pct + '%');
  });
  $('#backupBtn').onclick = async () => {
    const r = await window.idy.backupCreate().catch(() => null);
    toast(r && r.ok ? '已备份：' + r.name : '备份失败：' + ((r && r.error) || ''));
    showBackups();
  };
  $('#restoreBtn').onclick = async () => {
    const list = await window.idy.backupList().catch(() => []);
    if (!list.length) return toast('还没有备份');
    const i = await pickModal('选择要恢复的备份（最新在前）', list.slice(0, 8).map((b) => ({
      title: b.name,
      sub: `${fmtBytes(b.size)} · ${new Date(b.at).toLocaleString()}`,
    })));
    if (!(i >= 0 && i < list.length)) return;
    if (!confirm('恢复会覆盖当前数据库，确定继续？')) return;
    const r = await window.idy.backupRestore(list[i].path).catch(() => null);
    toast(r && r.ok ? '已恢复，正在重新加载' : '恢复失败：' + ((r && r.error) || ''));
    if (r && r.ok) { await refreshState(); renderRoute(); }
  };
  $('#rootBtn').onclick = async () => {
    const r = await window.idy.chooseSourceRoot().catch(() => null);
    if (!r || r.canceled) return;
    if (!r.ok) return toast('设置失败：' + (r.error || ''));
    await refreshState();
    toast('素材目录已更新，正在重建索引');
    await window.idy.scan('full');
    renderRoute();
  };
  $('#scanIncBtn').onclick = async () => { await window.idy.scan('incremental'); toast('已开始增量更新'); };
  $('#repairBtn').onclick = () => { location.hash = '#/repair'; };
  $('#storageBtn').onclick = () => { location.hash = '#/storage'; };
  $('#exportDescBtn').onclick = async () => {
    const r = await window.idy.exportDesc({ type: 'all' }).catch(() => null);
    toast(r ? `已导出 ${r.n} 条文案` : '已取消导出');
  };
  const showHist = () => {
    try {
      const h = JSON.parse(localStorage.getItem('idy-search-hist') || '[]');
      $('#histVal').textContent = h.length ? h.slice(0, 4).join(' / ') + (h.length > 4 ? '…' : '') : '暂无';
    } catch { $('#histVal').textContent = '暂无'; }
  };
  showHist();
  $('#histClear').onclick = () => { localStorage.removeItem('idy-search-hist'); loadSearchHist(); showHist(); toast('已清空搜索历史'); };
  const showAutoplay = async () => {
    const r = await window.idy.autoplay().catch(() => ({ on: true }));
    AUTOPLAY = !!(r && r.on);
    $('#autoPlayVal').textContent = AUTOPLAY ? '开启（播完自动下一条）' : '关闭';
  };
  showAutoplay();
  $('#autoPlayBtn').onclick = async () => {
    const r = await window.idy.autoplay(!AUTOPLAY);
    AUTOPLAY = !!(r && r.on);
    $('#autoPlayVal').textContent = AUTOPLAY ? '开启（播完自动下一条）' : '关闭';
    toast(AUTOPLAY ? '已开启自动连播' : '已关闭自动连播');
  };
}

async function renderSource() {
  const s = STATE.stats;
  $('#page').innerHTML = `<div class="me-wrap" style="max-width:900px"><div class="feed-title"><button class="btn sm ghost page-back-btn" onclick="goBack()">← 返回</button><h2>数据源</h2><div class="desc">本地 Provider · 只读</div></div>
    <div class="panel"><div class="panel-row"><span class="k">状态</span><span class="v">${STATE.scanning ? '<span class="spin"></span> 扫描中' : '已就绪'}</span></div>
    <div class="panel-row"><span class="k">根目录</span><span class="v">${esc(STATE.sourceRoot)}</span></div>
    <div class="panel-row"><span class="k">最近扫描</span><span class="v">${esc(s.lastScan || '尚未扫描')}</span></div>
    <div class="panel-row"><span class="k">统计</span><span class="v">${s.authors} 作者 / ${fmtCount(s.works)} 视频 / ${fmtCount(s.albums)} 图集 / ${s.mixes} 合集 / ${fmtBytes(s.bytes)}</span></div>
    <div class="panel-row"><span class="k">进度</span><span class="v" id="srcProg">空闲</span><button class="btn sm ghost hidden" id="srcCancel">取消扫描</button></div>
    <div class="panel-row"><span class="k">操作</span><button class="btn sm" id="scanNow">立即扫描</button><button class="btn sm ghost" id="scanInc">增量更新</button></div></div></div>`;
  $('#scanNow').onclick = async () => { await window.idy.scan('full'); toast('已开始全量扫描'); };
  $('#scanInc').onclick = async () => { await window.idy.scan('incremental'); toast('已开始增量更新（按目录指纹跳过未变化的作者）'); };
  $('#srcCancel').onclick = async () => { await window.idy.scanCancel(); toast('已请求取消'); };
  const refresh = async () => {
    const st = await window.idy.scanStatus().catch(() => null);
    if (!$('#srcProg')) return;
    if (st && st.scanning && st.progress) {
      $('#srcProg').textContent = `${st.progress.percent || 0}% · ${st.progress.current || ''} · 已收录 ${st.progress.works || 0} 条`;
      $('#srcCancel').classList.remove('hidden');
      setTimeout(refresh, 800);
    } else {
      $('#srcProg').textContent = '空闲';
      $('#srcCancel').classList.add('hidden');
    }
  };
  refresh();
}

