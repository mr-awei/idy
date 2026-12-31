'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { Readable } = require('node:stream');

process.env.IDY_DATA_DIR = process.env.IDY_DATA_DIR || path.join(__dirname, '..', 'data');

const { Library, parseName, cleanTitle, idOf, isInside, singleWorkRoot, virtualGroupOf, authorIdentityError } = require('../src/main/library');
const {
  isTopOf, feedMissingKnownLatest, cursorRecoveryAction, isAuthDyCode, isRetryablePostError,
  riskBackoffMs, Douyin, parseDouyinTarget, pickVideoSources,
} = require('../src/main/douyin');

test('parseName 识别抖音 ID 与标题', () => {
  assert.deepEqual(parseName('7585769948145290536_你好世界.mp4'), { id: '7585769948145290536', title: '你好世界' });
  assert.deepEqual(parseName('7585769948145290536.mp4'), { id: '7585769948145290536', title: '' });
  assert.deepEqual(parseName('随手拍.mp4'), { id: '', title: '随手拍' });
});

test('cleanTitle 去掉纯数字前缀', () => {
  assert.equal(cleanTitle('7585769948145290536_标题'), '标题');
  assert.equal(cleanTitle('7585769948145290536'), '7585769948145290536');
});

test('isTopOf 兼容多种置顶字段', () => {
  assert.equal(isTopOf({ is_top: 1 }), 1);
  assert.equal(isTopOf({ is_top: '1' }), 1);
  assert.equal(isTopOf({ is_top_aweme: true }), 1);
  assert.equal(isTopOf({ isTop: 1 }), 1);
  assert.equal(isTopOf({ label_text: '置顶' }), 1);
  assert.equal(isTopOf({ is_top: 0 }), 0);
  assert.equal(isTopOf(null), 0);
});

test('idOf 稳定且 16 位', () => {
  assert.equal(idOf('author:abc'), idOf('author:abc'));
  assert.equal(idOf('author:abc').length, 16);
});

test('isInside 防越界', () => {
  assert.equal(isInside('F:\\root', 'F:\\root\\a\\b.mp4'), true);
  assert.equal(isInside('F:\\root', 'F:\\other\\b.mp4'), false);
});

test('单作品目录固定在作者作品同级', () => {
  assert.equal(singleWorkRoot('F:\\抖音工具x64\\作品\\作者作品'), path.join('F:\\抖音工具x64\\作品', '单个作品'));
  assert.equal(singleWorkRoot('F:\\库'), path.join('F:\\库', '单个作品'));
  assert.equal(virtualGroupOf('单个作品'), '单个作品');
  assert.equal(virtualGroupOf('单个作品/子目录'), '单个作品');
  assert.equal(virtualGroupOf('作者A'), '');
});

test('feedMissingKnownLatest 识别游客旧列表', () => {
  const local = { id: '100', createTime: 2000 };
  assert.equal(feedMissingKnownLatest(local, [{ awemeId: '90', createTime: 1000 }], 500), true);
  assert.equal(feedMissingKnownLatest(local, [{ awemeId: '100', createTime: 2000 }], 500), false);
  assert.equal(feedMissingKnownLatest(local, [{ awemeId: '101', createTime: 3000 }], 500), false);
  assert.equal(feedMissingKnownLatest(null, [{ awemeId: '90', createTime: 1000 }], 500), false);
});

test('cursorRecoveryAction 先退避再定位续翻', () => {
  assert.equal(cursorRecoveryAction({ attempt: 0 }), 'backoff');
  assert.equal(cursorRecoveryAction({ attempt: 2, fullScan: true, canLocate: true, locateResets: 0 }), 'locate');
  assert.equal(cursorRecoveryAction({ attempt: 2, fullScan: false, canLocate: true }), 'fail');
  assert.equal(cursorRecoveryAction({ attempt: 2, fullScan: true, canLocate: true, locateResets: 1 }), 'fail');
});

test('抖音错误码区分登录失效与退避时长', () => {
  assert.equal(isAuthDyCode(8), true);
  assert.equal(isAuthDyCode(2483), true);
  assert.equal(isAuthDyCode(200), false);
  assert.equal(isRetryablePostError({ dyCode: 200, dyBlocked: true }), true);
  assert.equal(isRetryablePostError({ dyCode: 429 }), true);
  assert.equal(isRetryablePostError({ dyCode: 8 }), false);
  assert.equal(isRetryablePostError({ message: 'timeout' }), true);
  assert.equal(riskBackoffMs(1), 8000);
  assert.equal(riskBackoffMs(3), 32000);
  assert.equal(riskBackoffMs(99), 90000);
});

test('风控空壳不当成版本错误重试，并只在冷却窗口外翻倍', () => {
  assert.equal(Douyin.versionBad({ _bad: 200 }), false);
  assert.equal(Douyin.versionBad({ _bad: 403 }), false);
  assert.equal(Douyin.versionBad({ status_code: 2154 }), true);
  const d = new Douyin();
  d.noteRisk(200);
  assert.ok(d.cooldownLeft() > 15000 && d.cooldownLeft() <= 20000);
  const base = d.riskBackoff;
  assert.equal(base, 20000);
  d.noteRisk(200);
  assert.equal(d.riskBackoff, base);
  d.cooldownUntil = Date.now() - 1;
  d.noteRisk(200);
  assert.equal(d.riskBackoff, 40000);
  d.cooldownUntil = Date.now() - 1;
  d.noteRisk(403);
  assert.equal(d.riskBackoff, 80000);
});

test('parseDouyinTarget 识别整段分享文案和 iesdouyin 分享页', () => {
  const share = '3.82 g@o.DH 军人吃太甜的不好? https://v.douyin.com/5NkKvAEpNfg/ 复制此链接，打开Dou音搜索';
  assert.deepEqual(
    (({ type, awemeId, url }) => ({ type, awemeId, url }))(parseDouyinTarget(share)),
    { type: 'short', awemeId: undefined, url: 'https://v.douyin.com/5NkKvAEpNfg/' }
  );
  const web = parseDouyinTarget('https://www.iesdouyin.com/share/video/7722423693170789675/?from=share');
  assert.equal(web.type, 'video');
  assert.equal(web.awemeId, '7722423693170789675');
  const modal = parseDouyinTarget('https://www.douyin.com/discover?modal_id=7722423693170789675');
  assert.equal(modal.awemeId, '7722423693170789675');
});

test('作者下载身份按 SEC/UID/抖音号硬校验', () => {
  assert.equal(authorIdentityError({ secUid: 'a' }, { expectedSecUid: 'a', requireAuthorMatch: true }), '');
  assert.match(authorIdentityError({ secUid: 'b' }, { expectedSecUid: 'a', requireAuthorMatch: true }), /SEC_UID/);
  assert.match(authorIdentityError({ uid: '2' }, { expectedUid: '1', requireStableIdentity: true }), /UID/);
  assert.match(authorIdentityError({ shortId: 'dy2' }, { expectedDouyinId: 'dy1', requireStableIdentity: true }), /抖音号/);
  assert.match(authorIdentityError({}, { requireStableIdentity: true }), /缺少 SEC_UID/);
  assert.equal(authorIdentityError({ shortId: 'dy1' }, { expectedDouyinId: 'dy1', requireStableIdentity: true }), '');
  assert.equal(authorIdentityError({}, {}), '');
});

test('图集补下载成功后把 missing 记录恢复为 ok', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'idy-album-restore-'));
  const sourceRoot = path.join(tmp, '作品');
  fs.mkdirSync(sourceRoot, { recursive: true });
  const lib = new Library(path.join(tmp, 'data'), { sourceRoot });
  const awemeId = '7722423693170789675';
  const author = '作者A';
  const base = Library.fileBase({ desc: '图集标题', createTime: 0 }, awemeId, {});
  const relPath = path.join(author, base, '0001.jpg');
  const absPath = path.join(sourceRoot, relPath);
  const workId = idOf('album:' + author + '/' + path.join(base, '0001.jpg'));
  const authorId = idOf('author:' + author);
  lib.db.prepare('INSERT INTO author(id,name,dir_rel) VALUES(?,?,?)').run(authorId, author, author);
  lib.db.prepare(`INSERT INTO work(id,author_id,author_name,douyin_id,kind,title,filename,rel_path,abs_path,status,created_at)
    VALUES(?,?,?,?, 'album', ?, ?, ?, ?, 'missing', 0)`)
    .run(workId, authorId, author, awemeId, base, '0001.jpg', relPath, absPath);

  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') {
      return { net: { fetch: async () => ({ ok: true, status: 200, headers: { get: (k) => k === 'content-length' ? '3' : null }, body: Readable.toWeb(Readable.from([Buffer.from('img')])) }) } };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    await lib.downloadAweme({
      awemeId, desc: '图集标题', createTime: 0,
      imageUrls: ['https://cdn.example/1.jpg'], imageUrlSets: [['https://cdn.example/1.jpg']],
    }, () => { }, { dirRel: author });
    const videoProgress = [];
    await lib.downloadAweme({
      awemeId: '7722423693170789676', desc: '视频标题', createTime: 0,
      videoUrl: 'https://cdn.example/1.mp4',
    }, (p) => videoProgress.push(p), { dirRel: author });
    assert.equal(videoProgress.at(-1).phase, 'download');
    assert.equal(videoProgress.at(-1).percent, 100);
    const row = lib.db.prepare('SELECT status,abs_path FROM work WHERE id=?').get(workId);
    assert.equal(row.status, 'ok');
    assert.equal(row.abs_path, absPath);
    assert.ok(fs.existsSync(absPath));
  } finally {
    Module._load = originalLoad;
    lib.db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('authState 超时后不锁死采集入口，并缓存不确定结果', async () => {
  const dy = new Douyin();
  dy.loginState = async () => ({ loggedIn: true, cookies: 1 });
  dy.enqueue = () => new Promise(() => { });
  const started = Date.now();
  const r = await dy.authState({ force: true, timeout: 15 });
  assert.equal(r.valid, null);
  assert.equal(r.timeout, true);
  assert.ok(Date.now() - started < 500);
  assert.equal(dy.authPromise, null);
  assert.equal(await dy.authState(), r);
});

test('pickVideoSources 按 4K/2K/1080p 清晰度降级排序', () => {
  const url = (id) => `https://cdn.example/${id}.mp4`;
  const picked = pickVideoSources({
    width: 720,
    height: 1280,
    play_addr: { width: 720, height: 1280, url_list: [url('top-low')] },
    bit_rate: [
      { bit_rate: 900000, gear_name: 'lower_720', play_addr: { width: 720, height: 1280, url_list: [url('720')] } },
      { bit_rate: 4000000, gear_name: 'normal_1080', play_addr: { width: 1080, height: 1920, url_list: [url('1080')] } },
      { bit_rate: 12000000, gear_name: 'adapt_4k', play_addr: { width: 2160, height: 3840, url_list: [url('4k-a'), url('4k-b')] } },
    ],
  });
  assert.equal(picked.height, 3840);
  assert.deepEqual(picked.urls.slice(0, 3), [url('4k-a'), url('4k-b'), url('1080')]);

  const inferred = pickVideoSources({
    bit_rate: [{ bit_rate: 1, gear_name: 'adapt_2k', play_addr: { url_list: [url('2k')] } }],
  });
  assert.equal(inferred.height, 1440);
  assert.equal(inferred.url, url('2k'));
});
