'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { crc32 } = require('node:zlib');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const S = require('../src/core.js');
const samples = require('../src/samples.js');
async function synthetic() {
  const [a, b] = await Promise.all(
    samples.saves().map((item) => S.readSave(item.name, item.bytes, item.lastModified))
  );
  return S.pair([a], [b])[0];
}
const xml = (name, s) => S.readSave(name, Buffer.from(s));
test('switching the kept side reverses the impact without changing the copies', async () => {
  const pair = await synthetic();
  const before = JSON.stringify(pair);
  const b = S.preview(pair, 'B'),
    a = S.preview(pair, 'A');
  assert.equal(a.mixed, true);
  assert.deepEqual(
    b.losses.map((c) => c.key),
    ['cooking', 'fishingLevel', 'friendship']
  );
  assert.equal(b.losses[2].delta, -500);
  assert.equal(b.gains.find((x) => x.key === 'days').delta, 6);
  assert.equal(b.gains.find((x) => x.key === 'playedMs').delta, 36000000);
  assert.equal(b.gains.length, 6);
  for (const loss of a.losses)
    assert(b.gains.some((g) => g.entry === loss.entry && g.key === loss.key && g.delta === -loss.delta));
  assert.equal(JSON.stringify(pair), before);
  assert.throws(() => S.preview(pair, 'C'));
});
test('prices and friendship alone do not establish independent progress', async () => {
  const pair = await synthetic();
  pair.a.info.stats = { money: 45 };
  pair.b.info.stats = { money: 35 };
  pair.a.info.collections = pair.b.info.collections = {};
  const p = S.preview(pair);
  assert(!p.mixed);
  assert.equal(p.losses[0].volatile, true);
  assert.equal(p.losses[0].delta, -10);
});
test('unknown data cannot be treated as a zero or a lost collection', async () => {
  const a = await xml('first', samples.farm(17));
  const b = await xml(
    'second',
    samples
      .farm(23)
      .replace(/<cookingRecipes>.*?<\/cookingRecipes>/, '')
      .replace(/<fishingLevel>.*?<\/fishingLevel>/, '')
      .replace('750</Points>', 'NaN</Points>')
  );
  const r = S.preview(S.pair([a], [b])[0]);
  assert(r.unavailable >= 3);
  assert.deepEqual(r.losses, []);
});
test('world, game, generic and identical guards are separate', async () => {
  const pair = await synthetic();
  assert.equal(S.preview({ a: pair.a }).state, 'incomplete');
  assert.equal(S.preview(S.pair([pair.a], [pair.a])[0]).state, 'equal');
  pair.b.info.identity = '123';
  assert.equal(S.preview(pair).state, 'different-world');
  pair.b.info.game = 'rimworld';
  assert.equal(S.preview(pair).state, 'different-game');
  pair.b.info = null;
  assert.equal(S.preview(pair).state, 'generic');
});
test('only complete aligned RimWorld research vectors can be compared', async () => {
  const read = (values, ticks) =>
    xml(
      'foo.rws',
      '<savegame><game><tickManager><ticksGame>' +
        ticks +
        '</ticksGame></tickManager><researchManager><progress><keys><li>Hydro</li><li>Wood</li></keys><values>' +
        values.map((n) => '<li>' + n + '</li>').join('') +
        '</values></progress></researchManager></game></savegame>'
    );
  const a = await read([20.5, 25], 120000),
    b = await read([0, 40], 121000);
  const p = S.preview(S.pair([a], [b])[0]);
  assert.equal(p.losses[0].key, 'research');
  assert.equal(p.losses[0].delta, -20.5);
  assert.equal(p.gains.find((c) => c.entry === 'Wood').delta, 15);
  const invalid = await read([10], 130000);
  assert.equal(invalid.info.collections.research, undefined);
  assert(!S.preview(S.pair([a], [invalid])[0]).losses.length);
});
test('duplicate achievements disable only the ambiguous collection', async () => {
  const row = await xml(
    'x',
    samples
      .farm(17)
      .replace('</player>', '<achievements><int>1</int><int>1</int></achievements></player>')
  );
  assert.equal(row.info.collections.achievements, undefined);
  assert.equal(row.info.collections.friendship[0][1], 1250);
});
test('matching backup names require a unique same-directory current file', async () => {
  const { a, b } = await synthetic();
  const backup = { ...b, name: a.name + '_old' };
  assert.equal(S.backups([a, backup])[0].backup, backup);
  assert.equal(S.backups([a, backup, a]).length, 0);
  assert.equal(S.backups([a, { ...backup, name: 'other/' + backup.name }]).length, 0);
  assert.equal(S.backups([a, { ...backup, info: { ...b.info, identity: '123' } }]).length, 0);
  assert.equal(S.backups([a, { ...b, name: a.name + '.bak' }]).length, 1);
});
test('Steam cache matches content even when the other device has the matching copy', async () => {
  const pair = await synthetic(),
    cache = S.cache.read(samples.cacheText(pair.b));
  const m = S.cache.match(cache, pair, 0);
  assert.equal(m.who, 'B');
  assert.equal(m.via, 'basename');
  cache.entries[0].size++;
  assert.equal(S.cache.match(cache, pair, 0).who, 'neither');
  cache.entries[0].size--;
  cache.entries.push({ ...cache.entries[0], name: 'other/' + pair.a.name });
  assert.equal(S.cache.match(cache, pair, 0).status, 'ambiguous');
  pair.a.name = cache.entries[0].name;
  assert.equal(S.cache.match(cache, pair, 0).via, 'path');
  assert.equal(S.cache.match({ ...cache, app: '9999' }, pair).status, 'other-app');
});
test('VDF parser accepts CRLF, comments, path escapes and rejects invalid or ambiguous structures', () => {
  const vdf =
    '\ufeff// cache\r\n"413150" { "ChangeNumber" "2" "folder\\\\slot" { "size" "5" "sha" "' +
    '0'.repeat(40) +
    '" } }';
  const cache = S.cache.read(vdf);
  assert.equal(cache.entries[0].name, 'folder/slot');
  assert.equal(cache.entries[0].sha, '');
  for (const bad of [
    '',
    '"42" {}',
    '"12" { "slot" {"size" "1" "Size" "2"}}',
    '"1" {"../x" {"size" "123"}}',
    vdf + ' }',
    vdf.slice(0, -1),
    'x'.repeat(S.cache.limit + 1),
  ])
    assert.throws(() => S.cache.read(bad), /cache-invalid/);
});
test('a receipt for another file or an upload request cannot settle a conflict', async () => {
  const pair = await synthetic();
  const a = S.cache.logEvidence(S.parseLog(samples.logs[0]), pair.a);
  const b = S.cache.logEvidence(S.parseLog(samples.logs[1]), pair.b);
  assert.equal(a.kind, 'conflict');
  assert.equal(a.risk, true);
  assert.equal(a.receipts, 0);
  assert.equal(b.kind, 'upload-ok');
  assert.equal(b.risk, false);
  assert.equal(b.receipts, 2);
  const log = S.parseLog(
    samples.logs[0] +
      '\n[2026-08-15 21:07:50] [AppID 413150] Need to upload file Northbank_725001/Northbank_725001'
  );
  const m = S.cache.logEvidence(log, pair.a);
  assert.equal(m.kind, 'upload-request');
  assert(m.risk);
});
test('rescue ZIP has exactly the two original byte streams and the checksum manifest', async () => {
  const files = samples.saves(),
    pair = await synthetic();
  const records = [pair.a, pair.b].map((save, i) => ({
    name: i ? '../notes/汉字.sav' : 'C:\\Users\\private\\a.sav',
    file: files[i],
    digest: save.digest,
  }));
  const bytes = Buffer.from(await (await S.rescue.build(records)).arrayBuffer());
  let pos = 0;
  for (const [i, name] of ['A/a.sav', 'B/汉字.sav', 'SHA256SUMS.txt'].entries()) {
    assert.equal(bytes.readUInt32LE(pos), 0x04034b50);
    const count = bytes.readUInt32LE(pos + 18),
      len = bytes.readUInt16LE(pos + 26),
      start = pos + 30 + len;
    assert.equal(bytes.subarray(pos + 30, start).toString(), name);
    const data = bytes.subarray(start, start + count);
    assert.equal(crc32(data), bytes.readUInt32LE(pos + 14));
    if (i < 2) assert.deepEqual(data, Buffer.from(files[i].bytes));
    else assert.equal(data.toString(), pair.a.digest + '  A/a.sav\n' + pair.b.digest + '  B/汉字.sav\n');
    pos = start + count;
  }
  assert.equal(bytes.readUInt32LE(pos), 0x02014b50);
  assert.equal(bytes.readUInt16LE(bytes.length - 12), 3);
  assert.equal(bytes.readUInt32LE(bytes.length - 6), pos);
  files[0].bytes[4] ^= 1;
  await assert.rejects(() => S.rescue.build(records), /rescue-changed/);
});
test('anonymous reports exclude optional stats, cache digests, filenames and names', async () => {
  const p = await synthetic();
  const out = JSON.stringify(S.anonymousReport([p], null));
  for (const value of [
    'Northbank',
    'Trout Soup',
    'Robin',
    'farmingLevel',
    '1250',
    p.a.steamSHA,
    p.b.digest,
  ])
    assert(!out.includes(value));
  const run = (...args) =>
    execFileSync(
      process.execPath,
      [path.resolve(__dirname, '../bin/slottrail.cjs'), '--demo', ...args],
      { encoding: 'utf8' }
    );
  assert.match(run('--keep', 'B'), /fishingLevel  8 -> 6/);
  assert(!run('--json').includes('Robin'));
});
