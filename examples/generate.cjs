'use strict';
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const samples = require('../src/samples.js');
for (const [index, save] of samples.saves().entries()) {
  const dir = join(__dirname, '../dist/examples', index ? 'B' : 'A');
  mkdirSync(dir, { recursive: true });
  const where = join(dir, save.name);
  writeFileSync(where, save.bytes);
  const time = new Date(save.lastModified);
  require('node:fs').utimesSync(where, time, time);
  writeFileSync(join(dir, 'cloud_log.txt'), samples.logs[index] + '\n');
}
console.log('Wrote synthetic examples to dist/examples');
