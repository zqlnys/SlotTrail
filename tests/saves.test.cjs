'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../src/core.js'),
  samples = require('../src/samples.js');
const zlib = require('node:zlib');
const read = (name, text, t) => S.readSave(name, Buffer.from(text), t);
function level({ ticks = 120000, seed = 52, world = 'Bay', extra = false, xp = 25, health = 20 } = {}) {
  const int = (x) => {
    const b = Buffer.alloc(4);
    b.writeInt32BE(x);
    return b;
  };
  const long = (x) => {
    const b = Buffer.alloc(8);
    b.writeBigInt64BE(BigInt(x));
    return b;
  };
  const str = (s) => {
    const b = Buffer.from(s),
      length = Buffer.alloc(2);
    length.writeUInt16BE(b.length);
    return Buffer.concat([length, b]);
  };
  const field = (type, name, payload) => Buffer.concat([Buffer.from([type]), str(name), payload]);
  const compound = (...values) => Buffer.concat([...values, Buffer.from([0])]);
  const data = compound(
    field(4, 'Time', long(ticks)),
    field(8, 'LevelName', str(world)),
    field(10, 'Version', compound(field(8, 'Name', str('1.20.5')))),
    field(10, 'WorldGenSettings', compound(field(4, 'seed', long(seed)))),
    field(
      10,
      'Player',
      compound(
        field(3, 'XpLevel', int(xp)),
        field(
          5,
          'Health',
          (() => {
            const h = Buffer.alloc(4);
            h.writeFloatBE(health);
            return h;
          })()
        )
      )
    ),
    ...(extra
      ? [
          field(9, 'List', Buffer.concat([Buffer.from([3]), int(2), int(1), int(2)])),
          field(7, 'Raw', Buffer.concat([int(3), Buffer.from([1, 2, 3])])),
        ]
      : [])
  );
  return field(10, '', compound(field(10, 'Data', data)));
}
test('example detects the newer file with an earlier farm date', async () => {
  const [a, b] = await Promise.all(
    samples.saves().map((s) => S.readSave(s.name, s.bytes, s.lastModified))
  );
  const c = S.compare(a, b);
  assert.deepEqual(
    [c.ahead, c.newer, c.contradiction, c.confidence, c.delta],
    ['B', 'A', true, 'shared-id', -6]
  );
  assert.equal(a.info.farm, 'Northbank');
  assert.equal(b.info.playedMs, 129600000);
});
test('realistic declarations, whitespace and new year boundary', async () => {
  let a = samples
    .farm(28)
    .replace('<SaveGame>', '<SaveGame xmlns:xsi="x">')
    .replace('fall', 'winter')
    .replace('Northbank', 'A &amp; B');
  const b = samples.farm(1).replace('<year>2', '<year>3').replace('fall', 'spring');
  const saved = await read('a', a);
  assert.equal(saved.info.farm, 'A & B');
  assert.equal(S.compare(saved, await read('b', b)).delta, -1);
});
test('farm ID mismatch prevents a recommendation even for valid dates', async () => {
  const a = await read('a', samples.farm(12));
  const b = await read('b', samples.farm(23).replace('725001', '900100'));
  const r = S.compare(a, b);
  assert.equal(r.ahead, '');
  assert.equal(r.confidence, 'different-world');
});
test('invalid saves fall back to byte comparison', async () => {
  for (const data of [
    samples.farm(29),
    samples.farm(0),
    samples.farm(7).replace('</SaveGame>', ''),
    samples.farm(7).replace('<year>', '<year>2</year><year>'),
    '<!DOCTYPE SaveGame>' + samples.farm(20),
    samples.farm(5).replace('fall', 'unknown'),
    '<Farmer><name>demo</name></Farmer>',
    Buffer.from([10, 0, 0]),
  ]) {
    const r = await read('sample', data);
    assert.equal(r.info, null);
    assert.equal(r.digest.length, 64);
  }
});
test('RimWorld ignores unrelated ticks and retains the world seed just for comparison', async () => {
  const r = await read(
    'demo.rws',
    '<savegame><meta><gameVersion>1.6</gameVersion></meta><game><pawn><ticksGame>9</ticksGame></pawn><tickManager><ticksGame>123456</ticksGame></tickManager><world><info><seedString>seaside</seedString></info></world></game></savegame>'
  );
  assert.equal(r.info.metric, 123456);
  assert.equal(r.info.game, 'rimworld');
  assert.equal(r.info.identity, 'seaside');
  assert.equal(S.compare(r, await read('save', samples.farm(8))).confidence, 'different-game');
});
test('Minecraft Java gzip, raw NBT, nested lists and a 64-bit seed', async () => {
  const left = await read(
    'level.dat',
    zlib.gzipSync(level({ ticks: 456, extra: true, seed: -9223372036854775807n }))
  );
  const right = await read('level.dat_old', level({ ticks: 200, seed: -9223372036854775807n }));
  assert.equal(left.info.game, 'minecraft');
  assert.equal(left.info.identity, '-9223372036854775807');
  assert.equal(left.info.world, 'Bay');
  assert.equal(left.info.xp, 25);
  assert.equal(S.compare(left, right).delta, 256);
  assert.equal(S.compare(left, right).confidence, 'shared-seed');
  assert.equal((await read('level.dat', zlib.gzipSync(level().subarray(0, 30)))).info, null);
});
test('two hashes are independent of filename and timestamp', async () => {
  const a = await read('a', 'abc', 20),
    b = await read('b', 'abc', 4000),
    c = await read('c', 'xyz', 5000);
  assert.equal(a.digest, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(S.compare(a, b).status, 'equal');
  assert.equal(S.compare(a, c).status, 'changed');
  assert.equal(S.compare(a, c).ahead, '');
  assert.equal(S.compare(null, a).status, 'only-b');
});
test('folder selection preserves relative paths and drops the chosen root', async () => {
  const t = await S.readSet([
    {
      name: 'x',
      size: 2,
      rel: 'selected/one/x',
      file: { arrayBuffer: async () => Uint8Array.of(1, 2).buffer },
    },
  ]);
  assert.equal(t[0].name, 'one/x');
});
test('path pairing wins, ambiguous basenames are never joined', async () => {
  const left = await Promise.all(
    ['s1/save', 's2/save', 'old/map', 's3/match'].map((name) => read(name, 'test'))
  );
  const right = await Promise.all(['s4/save', 'new/map', 's3/match'].map((name) => read(name, 'test')));
  const pairs = S.pair(left, right),
    count = S.counts(pairs);
  assert.deepEqual(count, {
    equal: 2,
    changed: 0,
    'only-a': 2,
    'only-b': 1,
    ambiguous: 3,
    contradictions: 0,
  });
  assert.equal(pairs.find((p) => p.a?.name === 'old/map').match, 'basename');
  assert.equal(pairs.find((p) => p.a?.name === 's3/match').match, 'path');
  assert.ok(!pairs.find((p) => p.match === 'ambiguous' && p.a && p.b));
});
test('length caps reject a selection before reading any file', async () => {
  await assert.rejects(S.readSet([{ size: S.limits.single + 1 }]), /save-limit/);
  await assert.rejects(S.readSet(new Array(513).fill({ size: 0 })), /save-limit/);
  await assert.rejects(S.readSet(new Array(4).fill({ size: S.limits.single })), /save-limit/);
});
test('anonymous export serializes no raw game content, file times or hashes', async () => {
  const a = await read('JamesPrivateFile', samples.farm(19), 1700000000000);
  const r = S.anonymousReport(S.pair([a], [a]), null);
  const result = JSON.stringify(r);
  for (const privatePiece of ['JamesPrivateFile', 'Northbank', '725001', '1700000000000', a.digest])
    assert.equal(result.includes(privatePiece), false);
});

test('Java backup preview compares typed player values in gzipped .bak files', async () => {
  const a = await read('level.dat', zlib.gzipSync(level({ xp: 25, health: 10 })));
  const b = await read('level.dat.bak', zlib.gzipSync(level({ xp: 21, health: 18 })));
  assert.equal(S.backups([a, b]).length, 1);
  const preview = S.preview(S.pair([a], [b])[0]);
  assert.deepEqual(
    preview.losses.map((c) => [c.key, c.delta]),
    [['XpLevel', -4]]
  );
  assert.deepEqual(
    preview.gains.map((c) => [c.key, c.delta]),
    [['Health', 8]]
  );
  assert.equal(preview.mixed, false);
});
