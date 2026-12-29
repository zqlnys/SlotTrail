'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/core.js');
const { gzipSync } = require('node:zlib');
const samples = require('../src/samples.js');
function littleNBT(tick, wrap) {
  const int = (n) => {
    const v = Buffer.alloc(4);
    v.writeInt32LE(n);
    return v;
  };
  const long = (n) => {
    const v = Buffer.alloc(8);
    v.writeBigInt64LE(BigInt(n));
    return v;
  };
  const str = (s) => Buffer.concat([Buffer.from([s.length, 0]), Buffer.from(s)]);
  const payload = Buffer.concat([
    Buffer.from([10, 0, 0, 3]),
    str('StorageVersion'),
    int(9),
    Buffer.from([4]),
    str('currentTick'),
    long(tick),
    Buffer.from([8]),
    str('LevelName'),
    str('Valley'),
    Buffer.from([0]),
  ]);
  return wrap ? Buffer.concat([int(9), int(payload.length), payload]) : payload;
}
test('Bedrock currentTick works with or without its eight-byte container', async () => {
  const a = await S.readSave('level.dat', littleNBT(105, true));
  const b = await S.readSave('level.dat_old', littleNBT(98, false));
  assert.equal(a.info.game, 'bedrock');
  assert.equal(b.info.game, 'bedrock');
  assert.equal(S.compare(a, b).delta, 7);
  const broken = littleNBT(2, true);
  broken.writeUInt32LE(55, 4);
  assert.equal((await S.readSave('level.dat', broken)).info, null);
});
test('RimWorld .rws.gz uses the same progress reader', async () => {
  const file = gzipSync(
    Buffer.from(
      '<savegame><game><tickManager><ticksGame>180000</ticksGame></tickManager></game></savegame>'
    )
  );
  const r = await S.readSave('World.rws.gz', file);
  assert.equal(r.info.metric, 180000);
  assert.equal((await S.readSave('anything.gz', file)).info, null);
});
test('native File.bytes() is a method and never mistaken for a byte array', async () => {
  const file = new File([samples.farm(15)], 'test', { lastModified: 123 });
  const [r] = await S.readSet([file]);
  assert.equal(r.info.day, 15);
  assert.equal(r.modified, 123);
});
