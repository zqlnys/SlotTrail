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
    write(path.join(folder, 'SaveGameInfo'), 'player ' + day);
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
  assert.equal(read(path.join(target, 'SaveGameInfo')), 'player 23');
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
