const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('E:/idy/data/library.db');
const ids = db.prepare("SELECT douyin_id FROM work WHERE kind='album' AND music_state='nopay' LIMIT 40").all().map(r => r.douyin_id);
require('fs').writeFileSync('E:/idy/data/nopay.json', JSON.stringify(ids));
console.log(ids.length);
