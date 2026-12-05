const { app, BrowserWindow, session } = require('electron');
const fs = require('fs');
const F = 'E:/idy/data/login-test.log';
fs.writeFileSync(F, '');
const log = (m) => fs.appendFileSync(F, m + '\n');
app.whenReady().then(async () => {
  const keeper = new BrowserWindow({ show: false, width: 10, height: 10 });   // 兜底，避免关窗口就退出
  const dy = require('E:/idy/src/main/douyin').default;
  const src = session.fromPartition('persist:dylogin');
  await src.clearStorageData({ storages: ['cookies'] });
  await src.cookies.set({ url: 'https://www.douyin.com', name: 'sessionid', value: 'fake-for-test', domain: '.douyin.com', path: '/', httpOnly: true, secure: true });
  const before = (await src.cookies.get({ domain: '.douyin.com' })).map(c => c.name);
  log('src before ' + JSON.stringify(before));
  await dy.adoptCookies(await src.cookies.get({ domain: '.douyin.com' }));
  const after = (await dy.ses.cookies.get({ domain: '.douyin.com' })).map(c => c.name);
  log('dst after ' + JSON.stringify(after));
  log('loginState ' + JSON.stringify(await dy.loginState()));
  await dy.logout();
  log('after logout ' + JSON.stringify(await dy.loginState()));
  keeper.destroy(); app.quit();
});
