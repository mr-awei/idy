const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const F = 'E:/idy/data/login-test.log';
fs.writeFileSync(F, '');
const log = (m) => fs.appendFileSync(F, m + '\n');
app.whenReady().then(async () => {
  const keeper = new BrowserWindow({ show: false, width: 1, height: 1 });
  const dy = require('E:/idy/src/main/douyin').default;
  const p = dy.login();
  await new Promise(r => setTimeout(r, 18000));
  const win = BrowserWindow.getAllWindows().find(w => w.getBounds().width === 520);
  log('found=' + !!win);
  if (win) {
    const d = await win.webContents.executeJavaScript(`(() => { const t = (document.body.textContent || '').replace(/\\s+/g, ' '); const i = t.search(/扫码登录/); return { canv: [...document.querySelectorAll('canvas')].map(c => c.width + 'x' + c.height).slice(0, 2), mode: i >= 0 ? t.slice(i, i + 24) : '(none)' }; })()`, true).catch(e => ({ err: e.message.slice(0, 30) }));
    log('dom ' + JSON.stringify(d));
    win.close();
  }
  const r = await p;
  log('RESULT ' + JSON.stringify(r));
  keeper.destroy(); app.quit();
});
