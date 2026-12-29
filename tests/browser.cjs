'use strict';
// This suite opens only the locally built product in an isolated test profile.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const executablePath = process.env.CHROMIUM || undefined;
const root = path.resolve(__dirname, '..');
const url = pathToFileURL(path.join(root, 'dist/SlotTrail.html')).href;
async function checkWidth(page, where) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 1, where + ' overflows by ' + overflow + ' px');
}
async function download(page, trigger) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.click(trigger)]);
  return fs.readFileSync(await file.path(), 'utf8');
}
async function shot(page, file) {
  const dir = process.env.SHOTS;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, file + '.png'), fullPage: true });
}
(async () => {
  const browser = await chromium.launch({ executablePath });
  try {
    for (const width of [1360, 390, 320, 768]) {
      const page = await browser.newPage({
        offline: true,
        viewport: { width, height: width === 1360 ? 905 : 844 },
        isMobile: width < 600,
        hasTouch: width < 600,
        timezoneId: 'UTC',
      });
      const errors = [],
        external = [];
      page.setDefaultTimeout(5500);
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text().slice(0, 130));
      });
      page.on('request', (req) => {
        if (req.url().startsWith('http')) external.push(req.url());
      });
      await page.goto(url);
      await page.waitForSelector('#goLog');
      assert.equal(await page.locator('#libraryTab').isVisible(), false);
      assert.equal(await page.locator('#reviewPair').isVisible(), false);
      assert.equal(await page.evaluate(() => typeof globalThis.SlotManager), 'undefined');
      assert.equal(await page.locator('#headline').innerText(), '存档对比');
      if (width === 1360 && process.env.SHOTS) {
        fs.mkdirSync(process.env.SHOTS, { recursive: true });
        await page.screenshot({ path: path.join(process.env.SHOTS, 'compare.png') });
        await shot(page, 'impact');
      }
      assert.match(await page.textContent('#finding'), /6 天/);
      assert.match(await page.textContent('.losses'), /Trout Soup/);
      assert.match(await page.textContent('.gains'), /6 天/);
      assert.match(await page.textContent('#evidence'), /与副本 B 内容一致/);
      await page.click('#jumpImpact');
      await page.click('#keepA');
      assert.match(await page.textContent('.losses'), /6 天/);
      assert.match(await page.textContent('.gains'), /Trout Soup/);
      await page.click('#keepB');
      const [backup] = await Promise.all([page.waitForEvent('download'), page.click('#rescue')]);
      const zip = fs.readFileSync(await backup.path());
      assert.equal(zip.readUInt32LE(0), 0x04034b50);
      assert(zip.includes(Buffer.from('SHA256SUMS.txt')));
      if (width === 1360 && process.env.SHOTS)
        fs.writeFileSync(path.join(process.env.SHOTS, 'example-rescue.zip'), zip);
      await page.evaluate(() => window.scrollTo(0, 0));
      const suffix = width === 1360 ? '' : '-' + width;
      await checkWidth(page, 'Home');
      await shot(page, 'slottrail' + suffix);
      await page.click('#goLog');
      await page.waitForSelector('#timeline .event');
      assert.match(await page.textContent('#logFindings'), /SaveGameInfo/);
      assert.equal(await page.locator('#timeline .event').count(), 5);
      await checkWidth(page, 'Logs');
      await shot(page, 'slottrail-logs' + suffix);
      if (width === 1360 && process.env.SHOTS)
        await page.screenshot({ path: path.join(process.env.SHOTS, 'logs.png') });
      await page.click('#clearFilter');
      await page.selectOption('#eventFilter', 'risk');
      assert.equal(await page.locator('#timeline .event').count(), 2);
      await page.click('#offset');
      await page.selectOption('#offset0', '480');
      await page.selectOption('#offset1', '0');
      await page.click('#applyOffset');
      assert.match(await page.textContent('.event time'), /UTC/);
      await page.selectOption('#game', '294100');
      await page.selectOption('#eventFilter', 'all');
      assert.equal(await page.locator('.event').count(), 3);
      await page.click('#lang');
      await checkWidth(page, 'Logs EN');
      await page.click('#report');
      const report = JSON.parse(await download(page, '#saveReport'));
      assert.equal(report.example, true);
      assert.equal(report.sync.app, '294100');
      assert.equal(JSON.stringify(report).includes('Harbor'), false);
      await page.click('#close');
      await page.click('#saveTab');
      await checkWidth(page, 'Saves EN');
      const samples = require('../src/samples.js');
      const mock = (name, data) => ({
        name,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(data),
      });
      await page.setInputFiles('#saveInput', mock('player777', samples.farm(20)));
      await page.waitForFunction(
        () => document.getElementById('session').textContent === 'Local session'
      );
      assert.equal(await page.locator('.logCard strong').count(), 2);
      assert.equal((await page.textContent('#cards')).includes('Northbank_725001'), false);
      await page.click('#logTab');
      assert.equal(await page.locator('.event').count(), 0);
      await page.click('#saveTab');
      const [fc] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.click('[data-input="save"][data-side="1"]'),
      ]);
      await fc.setFiles(mock('player777', samples.farm(25)));
      await page.waitForFunction(() =>
        document.getElementById('finding').textContent.includes('5 in-game days')
      );
      assert.match(await page.textContent('#finding'), /B is 5/);
      await page.click('#goLog');
      await page.click('[data-input="paste"][data-side="0"]');
      await page.fill(
        '#pasteText',
        '[2026-01-01 10:00:00] [AppID 413150] Upload OK for file C:/Users/Secret/<img onerror=bad>/player777\n[2026-01-01 10:00:05] [AppID 413150] Sync conflict for file C:/Users/Secret/<img onerror=bad>/player777'
      );
      await page.click('#applyPaste');
      await page.waitForSelector('.event');
      assert.equal(await page.locator('.event').count(), 2);
      assert.equal(await page.locator('img').count(), 0);
      await page.click('#report');
      const preview = await page.textContent('#jsonPreview');
      assert.ok(preview.includes('F001'));
      assert.doesNotMatch(preview, /Secret|onerror|player777|2026-01-01/);
      await page.click('#close');
      await page.click('#guide');
      await checkWidth(page, 'First aid');
      await page.click('#close');
      await page.click('#restart');
      await page.waitForFunction(() => !document.querySelector('.event'));
      await page.click('#saveTab');
      const [many] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.click('[data-input="save"][data-side="0"]'),
      ]);
      await many.setFiles([mock('a.sav', 'data'), mock('b.sav', 'other')]);
      await page.waitForSelector('#pairs .pair');
      assert.equal(await page.locator('.pair').count(), 2);
      await page.fill('#pathFilter', 'b.sav');
      assert.equal(await page.locator('.pair').count(), 1);
      await page.click('.pair');
      assert.match(await page.textContent('#cards'), /b\.sav/);
      const [folder] = await Promise.all([
        page.waitForEvent('filechooser'),
        page.click('[data-input="save"][data-side="0"]'),
      ]);
      const digest = require('node:crypto').createHash('sha1').update(samples.farm(23)).digest('hex');
      const cache =
        '"413150" { "farm" { "size" "' +
        Buffer.byteLength(samples.farm(23)) +
        '" "sha" "' +
        digest +
        '" }}';
      await folder.setFiles([
        mock('farm', samples.farm(23)),
        mock('farm_old', samples.farm(17)),
        mock('remotecache.vdf', cache),
      ]);
      await page.waitForSelector('#recovery:visible');
      await page.selectOption('#backupChoice', '0');
      await page.waitForSelector('#impact:visible');
      assert.match(await page.textContent('#impactStory'), /B → A/);
      assert.match(await page.textContent('.losses'), /Trout Soup/);
      const [localZIP] = await Promise.all([page.waitForEvent('download'), page.click('#rescue')]);
      const archived = fs.readFileSync(await localZIP.path());
      assert(archived.includes(Buffer.from('B/farm_old')));
      assert(!archived.includes(Buffer.from('remotecache.vdf')));
      await page.selectOption('#backupChoice', '');
      await checkWidth(page, 'Local recovery');
      await page.click('#demo');
      await page.waitForFunction(() => document.getElementById('session').textContent === 'Example');
      await page.click('#restart');
      await page.waitForSelector('#dialog[open]');
      await page.click('#close');
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      console.log('Passed offline browser flow at ' + width + 'px');
      await page.close();
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
