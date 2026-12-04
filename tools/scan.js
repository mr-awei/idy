'use strict';
const path = require('node:path');
const { Library } = require('../src/main/library');
const dataDir = process.env.IDY_DATA_DIR || path.join(__dirname, '..', 'data');
const lib = new Library(dataDir);
let last = 0;
lib.scan((p) => {
  if (Date.now() - last > 1000) { last = Date.now(); console.log(p); }
}).then((s) => { console.log('DONE', s); lib.close(); })
  .catch((e) => { console.error('SCAN FAILED', e.stack); process.exit(1); });
