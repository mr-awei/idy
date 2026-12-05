const { app } = require('electron');
const dy = require('E:/idy/src/main/douyin').default;
const fs = require('fs');
const ids = ['7462670052634955018', '7477790315177315622', '6980113974079573251'];
app.whenReady().then(async () => {
  const out = [];
  for (const id of ids) {
    const r = await Promise.race([dy.detail(id).catch(e => ({ err: e.message })), new Promise(s => setTimeout(() => s({ to: 1 }), 15000))]);
    let mu = '';
    if (r && r.musicUrl) mu = r.musicUrl;
    out.push(id + ' ' + JSON.stringify({ got: !!r, mu: mu.slice(0, 90), err: r && r.err }));
  }
  fs.writeFileSync('E:/idy/data/mtest.log', out.join('\n'));
  app.exit(0);
});
setTimeout(() => app.exit(0), 60000);
