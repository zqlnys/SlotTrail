'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { spawnSync } = require('node:child_process');
const S = require('../src/core.js'),
  samples = require('../src/samples.js');
function lines(items, app = 582010) {
  return items.map((m) => '[2026-10-16 13:46:35] [AppID ' + app + '] ' + m).join('\r\n');
}
test('a temporary upload does not establish that the main save was uploaded', () => {
  const a = S.parseLog(
    lines([
      "HTTP upload for UGC file 'slot00' beginning . . .",
      'UGC Upload OK for file slot00',
      'Upload OK for file slot00',
      'FileShare complete, result OK',
      'slot00 has local changes but mismatch - creating a conflict. Local/Remote SHA: omitted',
      'Sync conflict for file slot00',
      'Upload failed due to conflicts in build list',
    ])
  );
  assert.equal(a.duplicate, 2);
  assert.equal(a.events.length, 4);
  assert.deepEqual(
    a.events.map((e) => e.kind),
    ['upload-request', 'upload-ok', 'conflict', 'upload-failed']
  );
  assert.deepEqual([a.events[1].line, a.events[1].end], [2, 3]);
  const r = S.analyze([a, null], '582010', 'SAVEDATA1000');
  assert.equal(r.sides[0].upload, null);
  assert.equal(r.sides[0].otherUpload.file, 'slot00');
  assert.equal(r.sides[0].batchAlerts, 1);
});
test('request, completion and file transfer remain different', () => {
  const a = S.parseLog(
    lines([
      'Need to upload file x',
      'Upload complete, result OK',
      'Successfully synced to ChangeNumber 12',
    ])
  );
  assert.equal(S.analyze([a, null], 582010).sides[0].upload, null);
  assert.equal(S.analyze([a, null], 582010, 'x').timeline.length, 1);
  assert.deepEqual(
    a.events.map((e) => e.kind),
    ['upload-request', 'upload-batch', 'synced']
  );
});
test('error details are not cancelled by a batch OK', () => {
  const a = S.parseLog(
    lines([
      'Download Corrupted or unrecoverable data error for file Factorio/saves/_autosave2.zip',
      'Download complete, result OK',
      'Forget OK for file a',
      'Delete OK for file b',
      'Download failed for file c',
      'Failed to sync application',
    ])
  );
  assert.deepEqual(
    a.events.map((e) => e.kind),
    ['corrupt', 'download-batch', 'forget-ok', 'delete-ok', 'download-failed', 'sync-failed']
  );
  assert.equal(S.apps([a])[0].alerts, 5);
});
test('all copies of the same plain receipt are preserved', () => {
  const a = S.parseLog(lines(['Upload OK for file a', 'Upload OK for file a']));
  assert.equal(a.duplicate, 0);
  assert.equal(a.events.length, 2);
});
test('unrecognized and invalid lines stay out of the evidence set', () => {
  const a = S.parseLog(
    '\ufeff' +
      lines(['Not an upload', 'YldWriteCacheDirectoryToFile - saved to /private/name']) +
      '\n[2026-02-30 11:20:00] [AppID 1] Upload OK for file x\nno timestamp'
  );
  assert.equal(a.unmatched, 2);
  assert.equal(a.unread, 2);
  assert.equal(a.events.length, 0);
  assert.throws(() => S.parseLog('x'.repeat(S.logLimits.bytes + 1)), /log-limit/);
});
test('matches require an exact basename or full path including case', () => {
  const a = S.parseLog(
    lines([
      'Upload OK for file one/foo.sav',
      'Download OK for file two\\foo.sav',
      'Upload OK for file Foo.sav',
      'Upload OK for file foo.sav.bak',
    ])
  );
  const r = S.analyze([a, null], 582010, 'foo.sav');
  assert.equal(r.collision, true);
  assert.equal(r.matches.length, 2);
  const s = S.analyze([a, null], 582010, 'two/foo.sav');
  assert.equal(s.collision, false);
  assert.equal(s.sides[0].download.file, 'two/foo.sav');
  assert.equal(s.sides[0].upload, null);
});
test('two devices stay in separate sequences until offsets are explicit', () => {
  const logs = samples.logs.map(S.parseLog);
  assert.deepEqual(
    S.apps(logs).map((a) => a.app),
    ['413150', '294100']
  );
  let r = S.analyze(logs, '413150', 'Northbank_725001');
  assert.equal(r.aligned, false);
  assert.equal(r.timeline[0].device, 0);
  assert.equal(r.sides[0].upload, null);
  assert.equal(r.sides[1].upload.kind, 'upload-ok');
  assert.equal(r.sides[0].alert.kind, 'conflict');
  r = S.analyze(logs, '413150', 'Northbank_725001', [480, 0]);
  assert.equal(r.aligned, true);
  assert.equal(r.timeline[0].device, 1);
  assert.equal(S.analyze(logs, '413150', '', [480, null]).aligned, false);
  assert.equal(S.offsetOk(7), false);
  assert.equal(S.offsetOk(900), false);
});
test('report uses stable aliases and cannot disclose names, raw lines, absolute time or unrelated logs', () => {
  const priv = 'C:\\Users\\River_Secret\\76561198000000000\\save.sav';
  const a = S.parseLog(
    lines([
      'Upload OK for file ' + priv,
      "HTTP upload for file '" + priv + "' to host 192.0.2.1 path TOKEN",
      'Sync conflict for file ' + priv,
    ])
  );
  const r = S.anonymousReport([], S.analyze([a, a], '582010'));
  const json = JSON.stringify(r);
  for (const v of [
    'River_Secret',
    'Users',
    'save.sav',
    '2026-10-16',
    '192.0.2.1',
    '76561198000000000',
    'TOKEN',
    '13:46:35',
  ])
    assert.equal(json.includes(v), false);
  assert.equal(r.sync.events.length, 6);
  assert.ok(r.sync.events.every((e) => e.file === 'F001'));
});
test('truncation is explicit', () => {
  const a = S.parseLog(lines(Array(550).fill('Download OK for file name')));
  const r = S.anonymous(S.analyze([a, null], '582010'));
  assert.equal(r.events.length, 500);
  assert.equal(r.truncated, true);
});
test('CLI w/ example, anonymous export, unreadable files and invalid offsets', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slottrail-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = path.resolve(__dirname, '../bin/slottrail.cjs');
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', cwd: dir });
  const d = run('--demo', '--json');
  assert.equal(d.status, 0);
  assert.equal(JSON.parse(d.stdout).comparison.contradictions, 1);
  assert.equal(d.stdout.includes('Northbank'), false);
  assert.equal(run('--a', 'no-log').status, 2);
  assert.equal(run('--demo', '--tz-a', '4').status, 2);
  fs.writeFileSync(path.join(dir, 'no-events.txt'), 'no supported lines');
  assert.equal(run('--a', 'no-events.txt').status, 1);
  fs.writeFileSync(path.join(dir, 'a.txt'), samples.logs[0]);
  assert.equal(run('--a', 'a.txt', '--app', '999').status, 2);
  assert.equal(run('--a', 'a.txt', '--json').status, 0);
});
