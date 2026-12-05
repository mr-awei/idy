const { app } = require('electron');
const dy = require('E:/idy/src/main/douyin').default;
const fs = require('fs');
const ids = JSON.parse(fs.readFileSync('E:/idy/data/gone.json', 'utf8'));
fs.writeFileSync('E:/idy/data/gone-probe.log', '');
app.whenReady().then(async () => {
  let alive = 0, play = 0;
  for (const id of ids) {
    const r = await Promise.race([dy.api('/aweme/v1/web/aweme/detail/', { aweme_id: id }).catch(() => null), new Promise(s => setTimeout(() => s(null), 12000))]);
    const d = r && r.aweme_detail;
    const m = d && d.music;
    const u = m && m.play_url && m.play_url.url_list && m.play_url.url_list[0];
    if (d) alive++;
    if (u) play++;
    fs.appendFileSync('E:/idy/data/gone-probe.log', id + ' ' + JSON.stringify({ d: !!d, play: !!u, music: !!(m && m.id) }) + '\n');
  }
  fs.appendFileSync('E:/idy/data/gone-probe.log', `SUMMARY alive=${alive} playable=${play}/${ids.length}\n`);
  app.exit(0);
});
setTimeout(() => app.exit(0), 300000);
