const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('E:/idy/data/library.db');
console.log(db.prepare("select count(*) n, max(shown_count) mx from work where shown_count>0").get());
console.log(db.prepare("select count(*) n from watch").get(), db.prepare("select count(*) n from watch where finished=1").get());
