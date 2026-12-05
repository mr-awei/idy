const { app } = require('electron');
const dy = require('E:/idy/src/main/douyin').default;
const fs = require('fs');
const ids = JSON.parse(fs.readFileSync('E:/idy/data/nopay.json', 'utf8'));
fs.writeFileSync('E:/idy/data/nopay-probe.log', '');
app.whenReady().then(async () => {
  let ok = 0, cn = 0, none = 0;
  for (const id of ids.slice(0, 20)) {
    const r = await Promise.race([dy.api('/aweme/v1/web/aweme/detail/', { aweme_id: id }).catch(() => null), new Promise(s => setTimeout(() => s(null), 12000))]);
    const m = r && r.aweme_detail && r.aweme_detail.music;
    const u = m && m.play_url && m.play_url.url_list && m.play_url.url_list[0];
    const line = id + ' ' + JSON.stringify({ has: !!m, canNot: m && m.can_not_play, status: m && m.status, play: !!u, urls: m && m.play_url && (m.play_url.url_list || []).length });
    if (u) ok++; else if (m && m.can_not_play) cn++; else none++;
    fs.appendFileSync('E:/idy/data/nopay-probe.log', line + '\n');
  }
  fs.appendFileSync('E:/idy/data/nopay-probe.log', `SUMMARY playable=${ok} cantplay=${cn} other=${none}\n`);
  app.exit(0);
});
setTimeout(() => app.exit(0), 300000);
