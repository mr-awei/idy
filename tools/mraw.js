const { app } = require('electron');
const dy = require('E:/idy/src/main/douyin').default;
const fs = require('fs');
app.whenReady().then(async () => {
  const r = await dy.api('/aweme/v1/web/aweme/detail/', { aweme_id: '7462670052634955018' }).catch(e => ({ e: e.message }));
  fs.writeFileSync('E:/idy/data/mraw.json', JSON.stringify(r && r.aweme_detail && r.aweme_detail.music, null, 1).slice(0, 3000) || 'null');
  const m2 = await dy.noteMusic('7462670052634955018').catch(() => null);
  fs.appendFileSync('E:/idy/data/mraw.json', '\nNOTE ' + JSON.stringify(m2).slice(0, 200));
  app.exit(0);
});
setTimeout(() => app.exit(0), 45000);
