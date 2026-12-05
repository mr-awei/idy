const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('E:/idy/data/library.db');
db.prepare("update work set music_state=null where music_path is null").run();
console.log(db.prepare("select count(*) n from work where music_state is null and kind='album' and length(douyin_id)>0").get());
