const dy = require('E:/idy/src/main/douyin').default;
const { app } = require('electron');
const fs = require('fs');
app.whenReady().then(async () => {
  const me = await dy.self().catch(() => null);
  const out = ['ME ' + JSON.stringify(me && { uid: me.uid, sec: me.secUid })];
  const tries = [
    ['a', '/aweme/v1/web/user/following/list/', { sec_user_id: me.secUid, count: 20, offset: 0, source: 'channel_pc_web', scene: 1 }],
    ['b', '/aweme/v1/web/user/following/list/', { user_id: me.uid, sec_user_id: me.secUid, count: 20, offset: 0, source: 'channel_pc_web' }],
    ['c', '/aweme/v1/web/aweme/listcollection/', { count: 20, cursor: 0, source: 'channel_pc_web' }]
  ];
  for (const [k, u, p] of tries) {
    const r = await dy.api(u, p).catch(e => ({ err: e.message }));
    const j = r || {};
    out.push(k + ' ' + JSON.stringify({ sc: j.status_code, msg: j.status_msg, n: (j.followings || j.collections || j.aweme_list || []).length, total: j.total }));
  }
  fs.writeFileSync('E:/idy/data/fol.json', out.join('\n'));
  app.quit();
});
