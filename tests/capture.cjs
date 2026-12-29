'use strict';
// Optional full Chromium integration. A separate, isolated local tab reads the
// temporary slot and draws a test scene. No real user desktop, browser profile,
// media mocks, game launcher, cloud service or third-party assets are involved.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http'),
  os = require('node:os');
const title = 'SlotTrail Fixture ' + randomUUID();
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'slot-scene-'));
const active = path.join(folder, 'Summit.sav'),
  other = path.join(folder, 'backup.sav');
const slot = () => JSON.parse(fs.readFileSync(active, 'utf8'));
const tests = [
  { stage: 4, stars: 12 },
  { stage: 8, stars: 27 },
];
for (const [i, target] of [active, other].entries()) fs.writeFileSync(target, JSON.stringify(tests[i]));
const address = '/' + randomUUID();
const server = http.createServer((req, res) => {
  if (req.url !== address || req.method !== 'GET') {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(
    '<title>' +
      title +
      '</title><style>body{margin:0}canvas{width:100%;height:100%;image-rendering:pixelated;display:block}</style><canvas width=480 height=270></canvas><script>(' +
      draw.toString() +
      ')(' +
      JSON.stringify(slot()) +
      ')</script>'
  );
});
// Two visibly different checkpoints. The frame border and the day/night palette
// are also sampled by the test to check that the two captures are independent.
function draw(progress) {
  const c = document.querySelector('canvas').getContext('2d');
  const late = progress.stage === 8;
  const pixel = (x, y, w, h, color) => {
    c.fillStyle = color;
    c.fillRect(x, y, w, h);
  };
  const sky = late ? '#293465' : '#f5b270';
  pixel(0, 0, 480, 270, sky);
  for (let i = 0; i < 5; i++)
    pixel(
      0,
      72 + i * 19,
      480,
      20,
      (late
        ? ['#404477', '#564f86', '#675483', '#965f85', '#b17688']
        : ['#ffc67c', '#ffd892', '#ffe095', '#ffecb0', '#ffedb7'])[i]
    );
  const sun = late ? 344 : 116;
  for (let i = -24; i <= 24; i += 2) {
    const radius = Math.round(Math.sqrt(576 - i * i));
    pixel(sun - radius, 83 + i, radius * 2, 2, late ? '#ffefc2' : '#fff7c5');
  }
  if (late)
    for (let j = 0; j < 22; j++) pixel(12 + ((93 * j) % 458), 34 + ((39 * j) % 61), 2, 2, '#fff7d6');
  for (let k = 0; k < 3; k++) {
    const colors = late ? ['#6f5e92', '#464572', '#282e52'] : ['#df956d', '#bb6a62', '#754059'];
    for (let x = 0; x < 480; x += 4) {
      const top =
        100 +
        k * 29 +
        2 *
          Math.round(
            (20 * Math.sin(x / 38 + 2 * k) + 11 * Math.cos(x / 22 + k) + 7 * Math.sin(x / 11)) / 2
          );
      pixel(x, top, 4, 222 - top, colors[k]);
    }
  }
  const tree = (x, y, h) => {
    pixel(x - 2, y - h, 4, h, '#1a243c');
    for (let b = 0; b < 4; b++)
      for (let j = 1; j < 8; j++)
        pixel(x - (j * (b + 1)) / 2, y - h + b * 8 + 2 * j, j * (b + 1), 2, '#1a243c');
  };
  for (const x of [14, 48, 80, 292, 325, 452]) tree(x, 228, (x % 41) + 34);
  pixel(0, 222, 480, 48, '#141b2c');
  for (const [x, y, w] of [
    [0, 188, 100],
    [124, 159, 74],
    [224, 182, 54],
    [310, 150, 64],
    [404, 119, 76],
  ]) {
    pixel(x, y, w, 235 - y, '#141b2c');
    pixel(x, y, w, 5, late ? '#89e3db' : '#e4e883');
    pixel(x, y + 5, w, 6, late ? '#397577' : '#708253');
    for (let dx = 0; dx < w - 10; dx += 12)
      pixel(x + dx, y + 11, 9, 4 + (dx % 15), late ? '#304357' : '#503b50');
  }
  const px = late ? 334 : 144,
    py = late ? 150 : 159;
  pixel(px, py - 24, 14, 12, '#edf8ee');
  pixel(px + 9, py - 21, 3, 4, '#161e2a');
  pixel(px - 1, py - 12, 15, 9, '#e4f0e3');
  pixel(px - 7, py - 15, 22, 4, '#ee6947');
  pixel(px, py - 4, 5, 4, '#dde2f0');
  pixel(px + 9, py - 4, 5, 4, '#dde2f0');
  pixel(428, 69, 3, 50, '#fff0bb');
  pixel(431, 70, 21, 12, '#ef6552');
  c.fillStyle = late ? '#eff1ff' : '#392636';
  c.font = 'bold 15px monospace';
  c.fillText('SUMMIT   /   ' + String(progress.stage).padStart(2, '0'), 19, 27);
  c.fillText('STARS  ' + progress.stars, 376, 27);
  c.fillStyle = '#bec8d4';
  c.font = 'bold 11px monospace';
  c.fillText('SLOTTRAIL   /   LOCAL TEST SCENE', 19, 252);
  document.body.dataset.stage = progress.stage;
}
const executable =
  process.env.SLOT_BINARY ||
  path.resolve('dist', process.platform === 'win32' ? 'SlotTrail.exe' : 'SlotTrail');
let browser, service;
async function check() {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const gameURL = 'http://127.0.0.1:' + server.address().port + address;
  service = spawn(executable, ['--no-open', '--library', path.join(folder, 'Library')]);
  let url;
  for await (const line of createInterface({ input: service.stdout }))
    if (line.startsWith('http://127.0.0.1:')) {
      url = line;
      break;
    }
  assert(url);
  browser = await chromium.launch({
    executablePath: process.env.FULL_CHROMIUM || undefined,
    headless: true,
    args: [
      '--auto-select-tab-capture-source-by-title=' + title,
      '--disable-backgrounding-occluded-windows',
    ],
  });
  const ctx = await browser.newContext({ viewport: { width: 1380, height: 1020 }, timezoneId: 'UTC' });
  const ui = await ctx.newPage();
  const errors = [];
  ui.on('pageerror', (e) => errors.push(e.message));
  ui.setDefaultTimeout(12000);
  const idle = () => ui.waitForSelector('#manager[aria-busy=false]', { state: 'attached' });
  const act = async (action) => {
    await ui.click('[data-desk="' + action + '"]');
    await idle();
  };
  const confirm = async () => {
    await ui.check('#closedGame');
    await act('confirm');
  };
  const screenshot = async (name) => {
    if (!process.env.SHOTS) return;
    fs.mkdirSync(process.env.SHOTS, { recursive: true });
    await ui.screenshot({ path: path.join(process.env.SHOTS, name + '.png'), fullPage: true });
  };
  await ui.goto(url);
  await idle();
  await ui.fill('#slotPath', active);
  await act('connect');
  await act('toPlay');
  await act('importB');
  await ui.fill('#slotPath', other);
  await ui.fill('#slotNote', '第二台电脑');
  await act('import');
  await act('prepare');
  for (let i = 0; i < 2; i++) {
    const side = 'AB'[i],
      want = tests[i];
    await act('trial');
    await confirm();
    assert.deepEqual(slot(), want);
    const game = await ctx.newPage();
    await game.setViewportSize({ width: 960, height: 540 });
    await game.goto(gameURL);
    assert.equal(await game.getAttribute('body', 'data-stage'), String(want.stage));
    // Wait for a compositor frame, not just the DOM attribute set by draw().
    // Some headless builds suspend an unfocused new tab before its first paint.
    await game.bringToFront();
    await game.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    );
    await game.screenshot();
    await ui.bringToFront();
    await act('capture');
    await ui.waitForSelector('#shotButton:enabled');
    assert.match(await ui.innerText('#feedStatus'), /画面就绪/);

    await ui.waitForFunction((late) => {
      const video = document.getElementById('windowFeed');
      if (!video?.videoWidth || video.readyState < 2) return false;
      const surface = video.srcObject.getVideoTracks()[0].getSettings().displaySurface;
      if (surface !== 'browser') throw new Error('Only our isolated fixture tab is permitted');
      const c = document.createElement('canvas').getContext('2d');
      c.drawImage(video, 0, 0, 240, 135);
      const [r, , b] = c.getImageData(132, 15, 1, 1).data;
      return late ? b - r > 30 : r - b > 60;
    }, i === 1);
    await act('shot');
    await ui.waitForFunction(
      (side) => document.querySelector('.shot[data-side="' + side + '"] img')?.naturalWidth > 0,
      side
    );
    await act('stop');
    await game.close();
    await act('end');
    await confirm();
    assert.deepEqual(slot(), tests[0]);
    console.log('OK · browser capture from separate test tab, checkpoint ' + want.stage);
  }
  await ui.waitForFunction(
    () =>
      document.querySelectorAll('.pickCard img').length === 2 &&
      [...document.querySelectorAll('.pickCard img')].every((x) => x.naturalWidth > 0)
  );
  const colors = await ui.evaluate(() =>
    Array.from(document.querySelectorAll('.pickCard img'), (img) => {
      const c = document.createElement('canvas').getContext('2d');
      c.drawImage(img, 0, 0, 240, 135);
      const [r, , b] = c.getImageData(132, 15, 1, 1).data;
      return r - b;
    })
  );
  assert(colors[0] > 60 && colors[1] < -30);
  await screenshot('live-review');
  await ui.check('[name=keep][value=both]');
  await ui.check('[name=activeVersion][value=B]');
  await confirm();
  assert.deepEqual(slot(), tests[1]);
  assert.equal(await ui.locator('.historyRow').count(), 2);
  assert.equal(await ui.locator('img[src^="data:image/jpeg"]').count(), 0);
  assert.deepEqual(errors, []);
  console.log('OK · two distinct screen samples, both copies retained, second loaded');
}
check()
  .catch((e) => {
    console.error(e.stack);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await browser?.close();
    } finally {
      if (service && service.exitCode === null && !service.signalCode) {
        const done = once(service, 'exit');
        service.kill('SIGINT');
        await done;
      }
      server.close();
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
