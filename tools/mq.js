const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('E:/idy/data/library.db');
const a = db.prepare("SELECT douyin_id FROM work WHERE kind='album' AND music_state='nopay' LIMIT 4").all();
const b = db.prepare("SELECT douyin_id FROM work WHERE kind='album' AND music_state='gone' LIMIT 3").all();
const c = db.prepare("SELECT music_state, COUNT(*) n FROM work WHERE kind='album' GROUP BY music_state").all();
console.log(JSON.stringify({ nopay: a, gone: b, stats: c }));
