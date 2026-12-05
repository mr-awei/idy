const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('E:/idy/data/library.db');
const ok = db.prepare('select count(*) n from work where music_path is not null').get().n;
const gone = db.prepare("select count(*) n from work where music_state='gone'").get().n;
const nm = db.prepare("select count(*) n from work where music_state='no-music'").get().n;
const total = db.prepare("select count(*) n from work where kind='album' and length(douyin_id)>0").get().n;
console.log(JSON.stringify({ ok, gone, nm, touched: ok + gone + nm, total }));
