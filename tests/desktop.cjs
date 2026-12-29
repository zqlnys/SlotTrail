'use strict';
// Real desktop binary, temporary game files. Only the OS window picker and launcher are substituted.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slot-check-'));
const binary =
  process.env.SLOT_BINARY ||
  path.resolve('dist', process.platform === 'win32' ? 'SlotTrail.exe' : 'SlotTrail');
const tmp = (...parts) => path.join(root, ...parts);
const write = (file, contents) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
};
const read = (file) => fs.readFileSync(file, 'utf8');
const profiles = () => JSON.parse(read(tmp('Library', 'library.json')));
const active = () => profiles().profiles.find((v) => v.id === profiles().active);
const archive = (v) => tmp('Library', 'objects', v.hash, 'slot');
const lifespan = 72 * 3600 * 1000;
const temp = (v) => v.until - v.created === lifespan;
let service, browser, page, url;
async function start() {
  service = spawn(binary, ['--no-open', '--library', tmp('Library')], {
    env: {
      ...process.env,
      HOME: tmp('home'),
      USERPROFILE: tmp('home'),
      APPDATA: tmp('config'),
      XDG_CONFIG_HOME: tmp('config'),
    },
  });
  service.stderr.on('data', (v) => console.error(v.toString().trim()));
  for await (const line of createInterface({ input: service.stdout })) {
    if (line.startsWith('http://127.0.0.1:')) {
      url = line;
      return;
    }
  }
  throw new Error('Local service not listening');
}
async function stop() {
  if (!service || service.exitCode !== null || service.signalCode) return;
  const done = once(service, 'exit');
  service.kill('SIGINT');
  await done;
}
const errors = [],
  requests = [];
async function open(width = 1360) {
  const p = await browser.newPage({
    viewport: { width, height: 920 },
    timezoneId: 'UTC',
    locale: 'zh-CN',
  });
  page = p;
  page.setDefaultTimeout(6500);
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('Failed to load resource'))
      errors.push(m.text().slice(0, 190));
  });
  page.on('request', (request) => {
    const address = new URL(request.url());
    if (address.protocol === 'blob:' || address.protocol === 'data:') return;
    if (address.origin !== new URL(url).origin) errors.push('unexpected network');
    if (address.pathname.startsWith('/local/')) {
      assert.equal(request.method(), 'POST');
      assert(request.headers()['x-slottrail']);
      assert(!request.postData()?.includes('data:image/'));
      requests.push(address.pathname.slice(7));
    }
  });
  await page.route('**/local/launch', (route) => route.fulfill({ json: { sent: true } }));
  await page.route('**/local/choose', (route) =>
    route.fulfill({ json: { path: tmp('game', 'hero.sav') } })
  );
  await page.addInitScript(() => {
    window.testTracks = [];
    const media = navigator.mediaDevices;
    if (!media) return;
    Object.defineProperty(media, 'getDisplayMedia', {
      value: async (options) => {
        if (window.cancelSelection) throw new DOMException('Cancelled', 'NotAllowedError');
        if (options.audio !== false) throw new Error('No audio');
        const canvas = document.createElement('canvas');
        canvas.width = 400;
        canvas.height = 210;
        const ctx = canvas.getContext('2d');
        const side = document.querySelector('.reviewActive .letter').textContent;
        const paint = () => {
          ctx.fillStyle = side === 'A' ? '#272739' : '#153633';
          ctx.fillRect(0, 0, 400, 210);
          ctx.fillStyle = '#eef3ed';
          ctx.font = '18px sans-serif';
          ctx.fillText('TEST WINDOW   /   ' + side, 24, 45);
          ctx.fillRect(24, 142, side === 'A' ? 128 : 256, 10);
          ctx.fillText('Checkpoint ' + (side === 'A' ? '04' : '08'), 24, 125);
        };
        paint();
        const result = canvas.captureStream(15);
        const track = result.getVideoTracks()[0];
        window.testTracks.push(track);
        const draw = () => {
          if (track.readyState === 'live') {
            paint();
            requestAnimationFrame(draw);
          }
        };
        draw();
        return result;
      },
    });
  });
  await page.goto(url);
  await idle();
  assert(!page.url().includes('session='));
  await page.waitForSelector('#deskContent .panel');
}
const idle = () => page.waitForSelector('#manager[aria-busy=false]', { state: 'attached' });
const text = (target) => page.locator(target).innerText();
const desk = (op) => '[data-desk="' + op + '"]';
async function click(selector) {
  await page.locator(selector).first().click();
  await idle();
}
const act = (op) => click(desk(op));
async function size(label) {
  const diff = await page.evaluate(() =>
    Math.max(
      document.documentElement.scrollWidth - innerWidth,
      ...[...document.querySelectorAll('dialog[open]')].map((d) => d.scrollWidth - d.clientWidth)
    )
  );
  assert(diff <= 1, label + ' horizontal overflow ' + diff);
}
async function screenshot(file) {
  if (!process.env.SHOTS) return;
  fs.mkdirSync(process.env.SHOTS, { recursive: true });
  await page.screenshot({
    path: path.join(process.env.SHOTS, file + '.png'),
    fullPage: true,
    animations: 'disabled',
  });
}
async function confirm() {
  assert(await page.locator('#doAction').isDisabled());
  await page.check('#closedGame');
  await click('#doAction');
}
async function backup(note) {
  await act('backup');
  await page.fill('#slotNote', note);
  await click('#doAction');
  assert.equal(active().entries[0].label, note);
}
async function importSave(file, note = '') {
  await act('importB');
  await page.fill('#slotPath', file);
  await page.fill('#slotNote', note);
  await click('#doAction');
  assert.equal(active().entries[0].kind, 'import');
}
async function capture(side) {
  await act('capture');
  await page.waitForFunction(() => document.getElementById('windowFeed')?.videoWidth > 0);
  await act('shot');
  await page.locator('.shot[data-side="' + side + '"] img').waitFor();
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll('.shot img')).every((x) => x.naturalWidth > 0)
  );
}
const slot = tmp('game', 'hero.sav'),
  extra = tmp('from-laptop', 'hero.sav');
const externalGame = (before, after = '') =>
  execFileSync(process.execPath, [
    '-e',
    "const fs=require('node:fs'),[file,before,after]=process.argv.slice(1);require('node:assert/strict').equal(fs.readFileSync(file,'utf8'),before);if(after)fs.writeFileSync(file,after)",
    slot,
    before,
    after,
  ]);
async function main() {
  write(slot, 'game:A');
  write(extra, 'game:B');
  await start();
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM || undefined });
  await open();
  if (process.env.ONLY_RECOVERY) {
    await recoveryTests();
    await steamTests();
    assert.deepEqual(errors, []);
    return;
  }
  assert.equal(await text('#deskTitle'), '存档管理');
  await screenshot('manager-empty');
  await act('scan');
  assert.match(await text('#foundPaths'), /没有找到/);
  await act('filePath');
  assert.equal(await page.inputValue('#slotPath'), slot);
  await act('connect');
  assert.equal(active().auto, true);
  await backup('洞口 <1> & "A"');
  assert.equal(active().entries[0].until, 0);
  assert.equal(read(archive(active().entries[0])), 'game:A');
  assert.match(await text('.historyList'), /<1>/);
  externalGame('game:A', 'game:next');
  await act('refresh');
  await act('restore');
  // Refuse a write if an external process saved between confirmation and application.
  externalGame('game:next', 'game:newer');
  await confirm();
  assert.match(await text('#deskDialogError'), /变化/);
  assert.equal(read(slot), 'game:newer');
  await click('#deskClose');
  await act('restore');
  await confirm();
  assert.equal(read(slot), 'game:A');
  const auto = active().entries[0];
  assert.equal(auto.kind, 'previous');
  assert.equal(auto.until, 0);
  assert.equal(read(archive(auto)), 'game:newer');
  await act('manualMode');
  assert.equal(active().auto, false);
  await importSave(extra, '笔记本');
  const other = active().entries[0];
  assert(temp(other));
  await screenshot('manager');
  await act('restore');
  assert(!(await page.isChecked('#archive')));
  await confirm();
  assert.equal(read(slot), 'game:B');
  assert(temp(active().entries[0]));
  await act('restore');
  await page.check('#archive');
  await confirm();
  assert.equal(read(slot), 'game:A');
  assert.equal(active().entries[0].until, 0);
  await act('autoMode');
  const [file] = await Promise.all([page.waitForEvent('download'), act('export')]);
  const zip = fs.readFileSync(await file.path());
  assert.equal(zip.readUInt32LE(), 0x04034b50);
  assert(zip.includes('game:B'));
  assert(!zip.includes('game:A'));
  assert(!zip.includes(root));
  await act('toPlay');
  await page.selectOption('#sourceB', other.id);
  await act('prepare');
  assert.equal(active().session.phase, 'ready');
  const q = active().session;
  assert.equal(read(archive(q.a)), 'game:A');
  assert.equal(read(archive(q.b)), 'game:B');
  await act('trial');
  await confirm();
  assert.equal(active().session.phase, 'a');
  externalGame('game:A');
  await page.close();
  await stop();
  await start();
  await open();
  assert.equal(await text('#deskTitle'), '进度实况');
  assert.equal(active().session.id, q.id);
  await act('launch');
  assert.match(await text('#deskNotice'), /AppID/);
  await page.fill('#steamID', '123456');
  await act('launch');
  assert(requests.includes('launch'));
  await act('capture');
  await page.waitForSelector('#shotButton:enabled');
  assert.match(await text('#feedStatus'), /画面就绪/);
  await page.evaluate(() => {
    window.testTracks[0].dispatchEvent(new Event('mute'));
  });
  assert(await page.isDisabled('#shotButton'));
  await page.evaluate(() => {
    window.testTracks[0].dispatchEvent(new Event('unmute'));
    window.cancelSelection = true;
  });
  await act('capture');
  assert.match(await text('#deskNotice'), /未获得/);
  assert.equal(await page.evaluate(() => window.testTracks[0].readyState), 'live');
  await page.evaluate(() => {
    window.cancelSelection = false;
  });
  await capture('A');
  assert.equal(await page.evaluate(() => window.testTracks[0].readyState), 'ended');
  assert.equal(await page.evaluate(() => window.testTracks[1].readyState), 'live');
  console.log('OK · wait for frame, mute, cancel and reselect window');
  await screenshot('trial-a');
  externalGame('game:A', 'game:A+');
  await act('end');
  await confirm();
  assert.equal(read(slot), 'game:A');
  assert.equal(active().session.phase, 'between');
  assert.equal(read(archive(active().entries[0])), 'game:A+');
  assert(temp(active().entries[0]));
  assert.equal(await page.evaluate(() => testTracks[0].readyState), 'ended');
  await act('trial');
  await confirm();
  assert.equal(active().session.phase, 'b');
  externalGame('game:B', 'game:B+');
  await capture('B');
  await screenshot('trial-b');
  await act('end');
  await confirm();
  assert.equal(active().session.phase, 'decision');
  assert.equal(read(slot), 'game:A');
  assert.equal(await page.locator('#deskDialog .pickCard img').count(), 2);
  assert.match(await text('#deskDialog'), /试玩前的版本/);
  assert.equal(await page.locator('input[name=keep]:checked').count(), 0);
  assert.equal(await page.evaluate(() => testTracks.every((x) => x.readyState === 'ended')), true);
  await screenshot('decision');
  await page.check('[name=keep][value=both]');
  await page.check('#closedGame');
  assert(await page.locator('#doAction').isDisabled());
  await page.check('[name=activeVersion][value=B]');
  await click('#doAction');
  assert.equal(read(slot), 'game:B');
  assert(!active().session);
  assert.equal(await page.locator('img[src^="data:image/jpeg"]').count(), 0);
  assert.deepEqual(
    active()
      .entries.filter((x) => x.kind === 'retained')
      .map((x) => x.until),
    [0, 0]
  );
  assert.equal(active().entries.filter((x) => x.kind === 'played' && temp(x)).length, 2);
  assert.equal(read(extra), 'game:B');
  await act('toPlay');
  await act('prepare');
  await act('decide');
  await page.check('[name=keep][value=A]');
  await confirm();
  const lost = active().entries.find((v) => v.kind === 'unchosen');
  assert.equal(lost.side, 'B');
  assert(temp(lost));
  await page.selectOption('#historyFilter', 'temp');
  await click(desk('pin') + '[data-id="' + lost.id + '"]');
  assert.equal(active().entries.find((x) => x.id === lost.id).until, 0);
  await page.selectOption('#historyFilter', 'all');
  assert.equal(read(slot), 'game:B');
  console.log(
    'OK · real slot reads and writes, archive modes, interruption, captures, decisions, exports'
  );
  await farmTests();
  await watchTests();
  await missingTests();
  await recoveryTests();
  await steamTests();
  assert.deepEqual(errors, []);
}

async function farmTests() {
  const farm = require('../src/samples.js').farm;
  const name = 'Northbank_725001';
  const target = tmp('home', '.config', 'StardewValley', 'Saves', name);
  const copy = tmp('remote', name);
  for (const [folder, day] of [
    [target, 17],
    [copy, 23],
  ]) {
    write(path.join(folder, name), farm(day));
    write(path.join(folder, 'SaveGameInfo'), '<Farmer><name>player ' + day + '</name></Farmer>');
    write(path.join(folder, 'SaveGameInfo_old'), 'old ' + (day - 1));
    write(path.join(folder, 'mods', 'data.sav'), 'mod ' + day);
  }
  await act('add');
  await page.fill('#slotPath', target);
  await click('#doAction');
  assert.equal(active().game, 'stardew');
  await backup('秋 17 日 · 进矿洞前');
  await importSave(copy, '秋 23 日 · 笔记本');
  await screenshot('farm-library');
  await act('toPlay');
  await page.waitForFunction(() => document.getElementById('metricB')?.textContent.includes('23 日'));
  assert.match(await text('#metricA'), /17 日/);
  await screenshot('farm-choose');
  await act('compare');
  await page.locator('#reviewPair').waitFor();
  assert.match(await text('#impact'), /项/);
  await screenshot('farm-compare');
  await click('#reviewPair');
  assert.equal(await page.inputValue('#sourceA'), 'live');
  assert.equal(await page.inputValue('#sourceB'), active().entries[0].id);
  await act('prepare');
  await screenshot('farm-protected');
  for (const width of [1360, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 915 });
    await size('play ' + width);
    await act('decide');
    await size('choice ' + width);
    await page.check('[name=keep][value=both]');
    await size('keep both ' + width);
    if (width === 390) await screenshot('farm-choice-mobile');
    await click('#deskClose');
    await click('#libraryTab');
    await size('library ' + width);
    if (width === 390) await screenshot('farm-library-mobile');
    await click('#lang');
    await size('library EN ' + width);
    await click('#playTab');
    await size('play EN ' + width);
    await click('#lang');
    console.log('OK · desktop interface ' + width + ' px');
  }
  await act('decide');
  await page.check('input[name=keep][value=B]');
  await confirm();
  assert.equal(read(path.join(target, name)), farm(23));
  assert.equal(read(path.join(target, 'mods/data.sav')), 'mod 23');
  assert.equal(read(path.join(target, 'SaveGameInfo')), '<Farmer><name>player 23</name></Farmer>');
  assert.equal(read(path.join(target, 'SaveGameInfo_old')), 'old 22');
  const old = active().entries.find((v) => v.kind === 'unchosen' && v.side === 'A');
  assert(temp(old));
  await click(desk('restore') + '[data-id="' + old.id + '"]');
  await confirm();
  assert.equal(read(path.join(target, name)), farm(17));
  assert.equal(read(path.join(target, 'mods/data.sav')), 'mod 17');
  assert.equal(read(path.join(copy, name)), farm(23));
  assert.equal(active().entries.find((v) => v.id === old.id).until, 0);
  await page.setViewportSize({ width: 1360, height: 935 });
  await screenshot('farm-restored');
  console.log('OK · full farm folder, reader, three-day recovery, no external requests');
}
main()
  .catch(async (e) => {
    console.error(
      e.message,
      e.stack?.split('\n').find((l) => l.includes('tests/desktop.cjs')),
      errors
    );
    if (page && !page.isClosed()) {
      console.error((await page.locator('body').innerText()).slice(-1100));
      await screenshot('native-error');
    }
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await browser?.close();
    } finally {
      await stop();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

async function watchTests() {
  const file = tmp('saves', 'extra.sav');
  write(file, 'checkpoint-01');
  await act('add');
  await page.fill('#slotPath', file);
  await click('#doAction');
  assert(!(await page.isChecked('#gameBackups')));
  await click('#gameBackups');
  assert(active().watch);
  assert.equal(read(archive(active().entries[0])), 'checkpoint-01');
  write(file, 'checkpoint-02');
  await page.waitForFunction(() => document.querySelectorAll('.historyRow').length === 2, null, {
    timeout: 20000,
  });
  assert.equal(read(archive(active().entries[0])), 'checkpoint-02');
  assert.equal(read(archive(active().entries[1])), 'checkpoint-01');
  await act('pin');
  await act('manualMode');
  assert(!active().watch);
  assert.equal(active().entries[0].kind, 'manual');
  console.log('OK · live watcher, stable external writes, pin and disable');
}

async function missingTests() {
  const target = tmp('saves', 'extra.sav');
  assert.equal(read(target), 'checkpoint-02');
  await act('toPlay');
  await act('prepare');
  await act('trial');
  await confirm();
  fs.unlinkSync(target);
  await act('end');
  await page.locator(desk('preserve')).waitFor();
  await act('preserve');
  await click('#doAction');
  assert.equal(active().entries[0].kind, 'original');
  assert(!fs.existsSync(target));
  await act('recreate');
  write(target, 'game-race');
  await confirm();
  assert.match(await text('#deskDialogError'), /变化/);
  assert.equal(read(target), 'game-race');
  await click('#deskClose');
  fs.unlinkSync(target);
  await act('refresh');
  await act('recreate');
  await confirm();
  assert.equal(read(target), 'checkpoint-02');
  assert.equal(await page.locator(desk('recreate')).count(), 0);
  console.log('OK · emergency recovery with a missing trial slot and competing save');
}

async function widths(label) {
  for (const width of [1360, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await size(label + ' ' + width);
    if (width === 390 || width === 1360) await screenshot(label + (width === 390 ? '-mobile' : ''));
  }
  await page.setViewportSize({ width: 1360, height: 900 });
}
async function recoveryTests() {
  const path = tmp('Colony', '秋日营地.rws');
  const original =
    '<savegame>\n<game><tickManager><ticksGame>67000</ticksGame></tickManager></game>\n</savegame>';
  const broken = original + '\x00\x00\x00';
  write(path, broken);
  if (await page.locator('#connectSave').count()) {
    await page.fill('#slotPath', path);
    await act('connect');
  } else {
    await act('add');
    await page.fill('#slotPath', path);
    await click('#doAction');
  }
  assert(await page.locator(desk('backup')).isDisabled());
  await widths('damaged');
  await act('inspectLive');
  assert.match(await text('#deskDialogBody'), /空字节/);
  await widths('inspect');
  await click('#deskDialogBody ' + desk('repair'));
  const candidate = active().entries[0];
  assert.equal(candidate.method, 'padding');
  assert.equal(read(path), broken);
  assert.equal(read(archive(candidate)), original);
  await widths('repair-preview');
  await act('applyCopy');
  assert.match(await text('#deskDialogBody'), /长期备份原件/);
  assert.equal(read(path), broken);
  await confirm();
  assert.equal(read(path), original);
  assert.match(await text('.restoreReceipt'), /写回后指纹一致/);
  const old = active().entries[0];
  assert(old.raw && old.kind === 'quarantine' && !old.until);
  assert.equal(read(archive(old)), broken);
  assert.equal(await page.locator(desk('undoRestore')).count(), 0);
  await widths('repaired');
  const [file] = await Promise.all([page.waitForEvent('download'), act('exportOriginal')]);
  assert(fs.readFileSync(await file.path()).includes(Buffer.from(broken)));
  await act('inspectCopy');
  assert.match(await text('#deskDialogBody'), /备份指纹一致/);
  assert.equal(await page.locator('#deskDialogBody ' + desk('applyCopy')).count(), 0);
  await click('#deskClose');
  const second = original.replace('67000', '140000');
  write(path, second);
  await act('refresh');
  await click(desk('restore') + '[data-id="' + candidate.id + '"]');
  await confirm();
  assert.equal(read(path), original);
  assert.equal(read(archive(active().entries[0])), second);
  await widths('undo');
  await act('undoRestore');
  await confirm();
  assert.equal(read(path), second);
  await act('inspectLive');
  assert.match(await text('#deskDialogBody'), /140000/);
  await click('#deskClose');
  write(path, '<savegame>\n<game>');
  await act('refresh');
  await act('repair');
  assert.match(await text('#deskDialogTitle'), /可回档/);
  assert.equal(read(path), '<savegame>\n<game>');
  await widths('rollback-preview');
  await act('applyCopy');
  await confirm();
  assert.equal(read(path), original);
  assert.equal(read(archive(active().entries[0])), '<savegame>\n<game>');
  const noCopy = tmp('Colony', 'new.rws');
  write(noCopy, '<savegame>');
  await act('add');
  await page.fill('#slotPath', noCopy);
  await click('#doAction');
  await act('repair');
  assert.match(await text('#deskDialogTitle'), /没有可用/);
  assert.equal(read(noCopy), '<savegame>');
  await click('#deskClose');
  await act('games');
  await page.fill('#gameSearch', '秋日');
  await click('#managedList ' + desk('switchGame'));
  assert.equal(active().path, path);
  await act('games');
  await act('gameEdit');
  await page.fill('#gameAlias', '群山 <北> & 营地');
  await page.check('#gamePinned');
  await click('#doAction');
  assert.equal(active().alias, '群山 <北> & 营地');
  assert(active().pinned);
  assert.equal(read(path), original);
  assert.match(await text('.slotInfo'), /群山 <北>/);
  await act('games');
  await widths('managed');
  await page.fill('#gameSearch', '294100');
  assert.match(await text('#managedList'), /秋日/);
  await click('#deskClose');
  // Simulate an externally modified library file, including duplicate references.
  write(archive(candidate), original + '\x00');
  await act('checkAll');
  assert.match(await text('#deskDialogTitle'), /校验完成/);
  await widths('checked-all');
  assert((await page.locator('#deskDialogBody ' + desk('inspectCopy')).count()) > 0);
  await click('#deskDialogBody ' + desk('inspectCopy'));
  assert.match(await text('#deskDialogBody'), /入库/);
  await act('repairBackup');
  assert.match(await text('#deskDialogTitle'), /备份已修复/);
  assert.equal(read(archive(candidate)), original + '\x00');
  assert.equal(read(path), original);
  assert.equal(read(tmp('Library', 'objects', candidate.hash, 'verified')), original);
  await click('#deskClose');
  await act('checkAll');
  assert.equal(await page.locator('#deskDialogBody ' + desk('inspectCopy')).count(), 0);
  await click('#deskClose');
  await act('inspectCopy');
  await click('#deskClose');
  console.log('OK · bulk checks, changed backup isolated, correct replica, duplicate references');
  await page.route('**/local/playGame', (route) => route.fulfill({ json: { sent: true } }));
  await act('playGame');
  assert.match(await text('#deskNotice'), /请求启动/);
  console.log(
    'OK · report, candidate, original ZIP, rollback and undo, no-source refusal, editable pinned saves'
  );
}

async function steamTests() {
  const steam = tmp('home', '.local', 'share', 'Steam');
  const drive = tmp('Second drive');
  const slot = path.join(steam, 'userdata', '1234567', '555', 'remote', 'story', 'game.sav');
  const sample = 'latest checkpoint';
  const hash = require('node:crypto').createHash('sha1').update(sample).digest('hex');
  const cachePath = path.join(steam, 'userdata', '1234567', '555', 'remotecache.vdf');
  const record = `"555" { "story/game.sav" { "size" "${sample.length}" "sha" "${hash}" "remotetime" "1788709186" } }`;
  write(slot, sample);
  write(cachePath, record);
  write(path.join(steam, 'userdata', '8876543', '555', 'remote', 'story', 'game.sav'), 'not my save');
  write(path.join(steam, 'userdata', '8876543', '555', 'remotecache.vdf'), 'wrong user');
  write(
    path.join(steam, 'steamapps', 'libraryfolders.vdf'),
    `"libraryfolders" { "1" { "path" ${JSON.stringify(drive)} } }`
  );
  write(
    path.join(drive, 'steamapps', 'appmanifest_555.acf'),
    '"AppState" { "name" "星河车站" "appid" "555" "installdir" "Star depot" "StateFlags" "4" }'
  );
  write(path.join(drive, 'steamapps', 'common', 'Star depot', 'game'), '');
  write(
    path.join(steam, 'logs', 'cloud_log.txt'),
    [
      '[2026-12-08 08:44:21] [AppID 555] Need to upload file story/game.sav',
      '[2026-12-08 08:44:23] [AppID 555] Upload OK for file story/game.sav',
      '[2026-12-08 08:44:24] [AppID 5551] Upload OK for file private.sav',
    ].join('\n')
  );
  await act('games');
  await act('steamAdd');
  await page.fill('#steamRoot', steam);
  await act('scanSteam');
  assert.match(await text('#steamCatalog'), /2 个游戏库/);
  await page.fill('#steamSearch', '星河');
  await act('selectSteam');
  assert.equal(await page.inputValue('#steamLink'), '555');
  assert.doesNotMatch(await text('#steamPicked'), /1234567|8876543/);
  assert.equal(await page.inputValue('#steamAccount'), '');
  await click('#doAction');
  assert.match(await text('#deskDialogError'), /账号/);
  await page.selectOption('#steamAccount', '1234567');
  await widths('steam-library');
  await click('#doAction');
  assert.equal(await page.locator('#steamPathsList option').count(), 2);
  await page.selectOption('#steamPathsList', slot);
  assert.equal(await page.inputValue('#steamPath'), slot);
  await click('#doAction');
  assert.equal(active().steam.name, '星河车站');
  assert.equal(active().path, slot);
  assert.equal(active().steam.account, '1234567');
  await act('steamRead');
  assert.match(await text('#steamMatch'), /一致/);
  assert.doesNotMatch(await text('#deskDialogBody'), /private.sav|76543/);
  await widths('steam-history');
  await act('showSteamLog');
  assert.equal(await page.inputValue('#game'), '555');
  assert.match(await text('#timeline'), /game.sav/);
  assert.doesNotMatch(await text('#timeline'), /private.sav/);
  await click('#libraryTab');
  write(cachePath, record.replace(hash, '1'.repeat(40)));
  await act('steamRead');
  assert.match(await text('#steamMatch'), /记录不同/);
  await click('#deskClose');
  write(cachePath, record.replace('555', '556'));
  await act('steamRead');
  assert.match(await text('#steamMatch'), /AppID/);
  await click('#deskClose');
  await act('steamRead');
  await act('steamBind');
  await page.fill('#steamLink', 'https://store.steampowered.com/app/556/another/');
  await click('#doAction');
  assert.match(await text('#deskDialogError'), /不符/);
  await page.fill('#steamLink', 'https://store.steampowered.com/app/555/Station/');
  await click('#doAction');
  assert.equal(active().steam.appID, '555');
  assert.equal(active().steam.account, '1234567');
  assert.equal(read(slot), sample);
  console.log(
    'OK · second Steam drive, explicit account, app-filtered logs, SHA comparison, links, profile guard'
  );
}
