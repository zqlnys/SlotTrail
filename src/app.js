(function () {
  'use strict';
  const S = globalThis.SlotTrail,
    examples = globalThis.SlotSamples;
  const $ = (id) => document.getElementById(id);
  const icon = (name) => '<svg class="i" aria-hidden="true"><use href="#' + name + '"/></svg>';
  const esc = (text) =>
    String(text).replace(
      /[&<>"']/g,
      (k) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[k]
    );
  const opt = (value, text, selected) =>
    '<option value="' + esc(value) + '"' + (selected ? ' selected' : '') + '>' + esc(text) + '</option>';
  const zh = [...document.querySelectorAll('[data-en]')].map((el) => [el, el.textContent]);
  let desktop = null,
    nativePage = '';
  let en = false,
    logMode = false,
    busy = false,
    selected = 0,
    target = 0,
    cut = 80;
  const tr = (a, b) => (en ? b : a);
  const sessions = {
    files: [[], []],
    caches: [null, null],
    saves: [[], []],
    logs: [null, null],
    offsets: [null, null],
    demo: false,
  };
  let pairs = [],
    analysis = null;
  const device = (i) => (i ? 'B' : 'A');
  const sep = (n) => n.toLocaleString(en ? 'en-US' : 'zh-CN');
  const size = (n) =>
    n >= 1048576
      ? (n / 1048576).toFixed(1) + ' MiB'
      : n >= 1024
        ? (n / 1024).toFixed(1) + ' KiB'
        : n + ' B';
  const gameName = (app) =>
    ({
      413150: tr('星露谷物语', 'Stardew Valley'),
      294100: 'RimWorld',
      582010: 'Monster Hunter World',
      427520: 'Factorio',
      2379780: 'Balatro',
      367520: 'Hollow Knight',
    })[app] || 'Steam';
  function time(ms) {
    if (!ms) return '—';
    const dt = new Date(ms),
      pad = (n) => String(n).padStart(2, '0');
    return (
      dt.getFullYear() +
      '-' +
      pad(dt.getMonth() + 1) +
      '-' +
      pad(dt.getDate()) +
      ' ' +
      pad(dt.getHours()) +
      ':' +
      pad(dt.getMinutes())
    );
  }
  function note(message = '', fail = false) {
    $('notice').textContent = message;
    $('notice').hidden = !message;
    $('notice').classList.toggle('error', fail);
  }
  function warning(err) {
    const issues = {
      'cache-invalid': tr(
        '请选择单个不超过 4 MiB 的 Steam remotecache.vdf。',
        'Select one Steam remotecache.vdf up to 4 MiB.'
      ),
      'log-limit': tr(
        '日志超过 16 MiB 或 60,000 个事件。请粘贴问题时段的完整行。',
        'Log exceeds 16 MiB or 60,000 events. Paste the relevant complete lines.'
      ),
      'save-limit': tr(
        '每侧最多 512 个文件、合计 256 MiB，单个文件不超过 96 MiB。请缩小选择范围。',
        'Limit each side to 512 files, 256 MiB total, 96 MiB per file.'
      ),
      'digest-unavailable': tr(
        '浏览器不支持本地摘要。请用新版浏览器或命令行。',
        'Local digests are unavailable. Use a modern browser or the CLI.'
      ),
      'log-empty': tr(
        '没读到支持的 Steam Cloud 事件。请确认是 cloud_log.txt，或粘贴带日期和 AppID 的完整行。',
        'No supported Steam Cloud events found. Use cloud_log.txt or paste complete lines with timestamps and AppID.'
      ),
      empty: tr(
        '请选择文件。文件夹请通过“选文件夹”按钮导入。',
        'Choose files. To import a folder use the folder button.'
      ),
    };
    note(
      issues[err.message] ||
        tr(
          '读取失败，请检查文件格式或访问权限。',
          'Read failed. Check the file format and access permissions.'
        ),
      true
    );
  }
  function busySet(state) {
    busy = state;
    for (const el of document.querySelectorAll('[data-input],#restart,#demo,#saveTab,#logTab,#lang'))
      el.disabled = state;
    $('notice').setAttribute('aria-busy', String(state));
    $('backupChoice').disabled = state;
  }
  function empty() {
    sessions.saves = [[], []];
    sessions.files = [[], []];
    sessions.caches = [null, null];
    sessions.logs = [null, null];
    sessions.offsets = [null, null];
    sessions.demo = false;
    selected = 0;
    pairs = [];
    analysis = null;
    $('focusFile').value = '';
    $('game').replaceChildren();
    $('kindFilter').value = 'all';
    $('pathFilter').value = '';
    $('eventFilter').value = $('deviceFilter').value = 'all';
    cut = 80;
    note();
  }
  async function showDemo() {
    if (busy) return;
    busySet(true);
    try {
      const data = await Promise.all(examples.saves().map((save) => S.readSet([save])));
      empty();
      sessions.saves = data;
      sessions.files = examples.saves().map((file) => [file]);
      sessions.caches = [0, 1].map(() => S.cache.read(examples.cacheText(data[1][0])));
      sessions.logs = examples.logs.map(S.parseLog);
      sessions.demo = true;
      pairs = S.pair(...data);
      $('focusFile').value = examples.saves()[0].name;
      refresh();
    } catch (e) {
      empty();
      refresh();
      warning(e);
    } finally {
      busySet(false);
    }
  }
  async function inWorker(type, items) {
    const main = () =>
      type === 'rescue' ? S.rescue.build(items) : type === 'save' ? S.readSet(items) : S.parseLog(items);
    const sources = [...document.querySelectorAll('script[data-reader]')].map((el) => el.textContent);
    if (sources.length !== 6 || !window.Worker) return main();
    const handler =
      'self.onmessage=async ({data:{type,items}})=>{try{const value=type==="rescue"?await self.SlotTrail.rescue.build(items):type==="save"?await self.SlotTrail.readSet(items):self.SlotTrail.parseLog(items);postMessage({value})}catch(e){postMessage({error:e.message})}}';
    const url = URL.createObjectURL(new Blob([...sources, handler], { type: 'text/javascript' }));
    let worker;
    try {
      worker = new Worker(url);
      return await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout')), 120000);
        worker.onmessage = (e) => {
          clearTimeout(timer);
          if (e.data.error) reject(new Error(e.data.error));
          else resolve(e.data.value);
        };
        worker.onerror = (e) => {
          e.preventDefault();
          clearTimeout(timer);
          reject(new Error('worker'));
        };
        worker.postMessage({ type, items });
      });
    } catch (e) {
      if (e.message === 'worker' || e.name === 'SecurityError') return main();
      throw e;
    } finally {
      worker?.terminate();
      URL.revokeObjectURL(url);
    }
  }
  async function loadData(i, type, items) {
    if (busy) return;
    busySet(true);
    note(tr('正在本机读取副本 ', 'Reading local copy ') + device(i) + ' …');
    try {
      if (!items.length) throw new Error('empty');
      let result,
        cache = null;
      if (type === 'cache' || type === 'save') {
        const cacheFiles =
          type === 'cache' ? items : items.filter((f) => /^remotecache\.vdf$/i.test(f.name));
        if (cacheFiles.length) {
          if (cacheFiles.length !== 1 || cacheFiles[0].size > S.cache.limit)
            throw new Error('cache-invalid');
          cache = S.cache.read(await cacheFiles[0].text());
          items = items.filter((f) => f !== cacheFiles[0]);
          if (!items.length) type = 'cache';
        }
      }
      if (type === 'save') {
        // Copy the relative path alongside each File. Some browsers drop webkitRelativePath in a worker.
        const named = items.map((f) => ({
          file: f,
          rel: f.webkitRelativePath || '',
          name: f.name,
          size: f.size,
          lastModified: f.lastModified,
        }));
        result = await inWorker('save', named);
      } else if (type !== 'cache') {
        if (type === 'log' && items[0].size > S.logLimits.bytes) throw new Error('log-limit');
        const text = type === 'log' ? await items[0].text() : items;
        result = await inWorker('log', text);
        if (!result.events.length) throw new Error('log-empty');
      }
      if (sessions.demo) empty();
      logMode = type === 'log' || type === 'paste';
      if (cache) sessions.caches[i] = cache;
      if (type === 'cache') {
        if (!sessions.saves[i].length)
          note(
            tr(
              '已读入缓存。请选择同一设备的存档。',
              'Cache loaded. Choose the save from the same device.'
            )
          );
      } else if (type === 'save') {
        sessions.files[i] = items;
        sessions.saves[i] = result;
        selected = 0;
        pairs = S.pair(...sessions.saves);
        $('kindFilter').value = 'all';
        $('pathFilter').value = '';
      } else {
        sessions.logs[i] = result;
        sessions.offsets[i] = null;
        const current = $('game').value;
        if (!S.apps(sessions.logs).some((a) => a.app === current)) {
          $('focusFile').value = '';
          $('game').replaceChildren();
        }
        $('eventFilter').value = $('deviceFilter').value = 'all';
        cut = 80;
      }
      if (type !== 'cache' || sessions.saves[i].length) note();
      refresh();
      if ($('dialog').open) $('dialog').close();
    } catch (e) {
      warning(e);
      if ($('dialog').open) $('dialog').close();
    } finally {
      busySet(false);
    }
  }
  // Original pixel landscape. Shapes are deterministic and do not depend on the user's data.
  function scenery(i) {
    const c = i
      ? ['#173331', '#214842', '#367167', '#639a77', '#cdf68a', '#e4ffbb', '#1a3632']
      : ['#28283c', '#37355a', '#595681', '#847bbb', '#c3b9fa', '#fcdda0', '#25263a'];
    let out = '<svg class="scene" viewBox="0 0 140 64" shape-rendering="crispEdges" aria-hidden="true">';
    const rect = (x, y, w, h, fill) =>
      (out +=
        '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="' + fill + '"/>');
    const polygon = (points, fill) => (out += '<polygon points="' + points + '" fill="' + fill + '"/>');
    rect(0, 0, 140, 64, c[0]);
    for (const [x, y] of [
      [10, 12],
      [42, 9],
      [70, 14],
      [110, 8],
      [132, 21],
      [54, 19],
    ])
      rect(x, y, 1, 1, c[4]);
    const sx = i ? 96 : 117,
      sy = i ? 11 : 18;
    for (const [n, x] of [5, 3, 2, 1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 2, 3, 5].entries())
      rect(sx + x, sy + n, 16 - 2 * x, 1, c[5]);
    if (!i) rect(sx - 1, sy - 1, 10, 12, c[0]);
    rect(59, 24, 29, 1, c[1]);
    rect(67, 22, 12, 2, c[1]);
    rect(117, 18, 19, 2, c[1]);
    for (let j = 0; j < 2; j++)
      for (let x = 0; x < 140; x += 3) {
        const y =
          32 + 10 * j + Math.round(Math.cos((x + j * 29 + i * 19) / 10) * 5 + Math.sin(x / 17) * 5);
        rect(x, y, 3, 64 - y, c[j + 1]);
      }
    for (const [x, y, s] of [
      [4, 39, 6],
      [18, 32, 5],
      [29, 41, 3],
      [112, 34, 5],
      [122, 31, 6],
      [135, 39, 4],
    ]) {
      rect(x, y + 7, 2, 15, c[0]);
      for (let k = 0; k < s; k++) rect(x - k, y + k * 2, 2 * k + 2, 3, c[0]);
    }
    for (let x = 0; x < 140; x += 4) {
      const y = 51 + Math.floor(3 * Math.sin(x / 16));
      rect(x, y, 4, 64 - y, c[6]);
      rect(x, y, 4, 2, c[3]);
    }
    rect(76, 36, 21, 12, c[3]);
    polygon('73,37 83,27 92,27 101,37', c[4]);
    rect(84, 40, 5, 8, c[0]);
    rect(92, 39, 3, 4, c[5]);
    rect(90, 25, 3, 5, c[3]);
    rect(92, 21, 5, 1, c[3]);
    for (const x of [40, 45, 50, 55, 60, 65]) {
      rect(x, 44, 1, 7, c[4]);
      rect(x - 1, 46, 3, 2, i ? c[5] : c[3]);
    }
    return out + '</svg>';
  }
  function heading() {
    const managed = !!nativePage;
    $('saves').hidden = managed || logMode;
    $('logs').hidden = managed || !logMode;
    $('manager').hidden = !managed;
    $('readHeading').hidden = managed;
    $('report').hidden = managed;
    for (const [id, mode] of [
      ['libraryTab', 'library'],
      ['playTab', 'play'],
    ]) {
      $(id).classList.toggle('active', nativePage === mode);
      $(id).setAttribute('aria-pressed', String(nativePage === mode));
    }
    $('saveTab').classList.toggle('active', !managed && !logMode);
    $('logTab').classList.toggle('active', !managed && logMode);
    $('saveTab').setAttribute('aria-pressed', String(!managed && !logMode));
    $('logTab').setAttribute('aria-pressed', String(!managed && logMode));
    $('headline').textContent = logMode
      ? tr('Steam 同步记录', 'Steam sync history')
      : tr('存档对比', 'Save comparison');
    $('subtitle').textContent = logMode
      ? tr(
          '导入一台或两台设备的 cloud_log.txt，查看每个文件的同步回执。',
          'Read per-file receipts from one or two cloud_log.txt files.'
        )
      : tr(
          '分别导入两份存档，查看进度和文件差异。',
          'Select two files or folders to compare their progress.'
        );
    $('session').textContent = sessions.demo
      ? tr('模拟数据', 'Example')
      : tr('本地会话', 'Local session');
    $('session').classList.toggle('demo', sessions.demo);
    $('restart').textContent = sessions.demo
      ? tr('用我的文件', 'Use my files')
      : tr('清空会话', 'Clear session');
    $('demo').hidden = sessions.demo;
  }
  function title(s) {
    const g = s?.info;
    if (!g) return s ? tr('通用文件', 'File comparison') : tr('尚未添加', 'No file selected');
    return g.app ? gameName(g.app) : S.games[g.game];
  }
  function progress(s) {
    const info = s?.info;
    if (!info) return s ? size(s.size) : tr('拖入存档', 'Drop a save');
    if (info.game === 'stardew') {
      const season = (en ? ['Spring', 'Summer', 'Fall', 'Winter'] : ['春', '夏', '秋', '冬'])[
        info.season
      ];
      return tr(
        '第 ' + info.year + ' 年 · ' + season + ' ' + info.day + ' 日',
        'Year ' + info.year + ' · ' + season + ' ' + info.day
      );
    }
    if (info.game === 'rimworld')
      return tr(
        '累计 ' + sep(Math.floor(info.ticks / 60000)) + ' 天',
        sep(Math.floor(info.ticks / 60000)) + ' days elapsed'
      );
    return sep(info.ticks) + tr(' 世界刻', ' world ticks');
  }
  function detail(s) {
    const g = s?.info;
    if (!s) return tr('也可以同时选择多个文件', 'You can select several files at once.');
    if (!g)
      return s.reason === 'unsupported'
        ? tr('格式无法完整解析，仅对比内容', 'Unsupported structure. Comparing bytes only.')
        : s.reason === 'large'
          ? tr('超过进度读取上限，仅对比内容', 'Above the progress reader limit. Comparing bytes only.')
          : tr('可比较字节与时间，无法判断游戏进度', 'Bytes and time only. Progress unknown.');
    if (g.game === 'stardew')
      return [
        g.farm,
        g.playedMs === null ? '' : (g.playedMs / 3600000).toFixed(1) + tr(' 小时', ' hours'),
      ]
        .filter(Boolean)
        .join(' · ');
    if (g.game === 'rimworld')
      return [g.world, sep(g.ticks) + ' ticks', g.version].filter(Boolean).join(' · ');
    return [g.world, g.version].filter(Boolean).join(' · ');
  }
  function renderCards() {
    const pair = pairs[selected];
    $('cards').innerHTML = [0, 1]
      .map((i) => {
        const s = i ? pair?.b : pair?.a,
          group = sessions.saves[i];
        const headline = s
          ? progress(s)
          : group.length
            ? tr('缺少对应文件', 'No paired file')
            : tr('拖入存档', 'Drop a save');
        const info = s
          ? detail(s)
          : group.length
            ? tr('请在下方切换对比项', 'Select another pair below.')
            : detail();
        return (
          '<article class="panel side s' +
          i +
          '" data-save="' +
          i +
          '">' +
          '<div class="cardTop"><span class="letter">' +
          device(i) +
          '</span><strong>' +
          esc(title(s)) +
          '</strong><span class="hint">' +
          (group.length > 1
            ? group.length + tr(' 个文件', ' files')
            : tr('存档副本 ', 'Copy ') + device(i)) +
          '</span></div>' +
          '<div class="landscape">' +
          scenery(i) +
          '<div><h2>' +
          esc(headline) +
          '</h2><p>' +
          esc(info) +
          '</p></div></div>' +
          (s
            ? '<div class="stats"><div><span>' +
              tr('文件名', 'Filename') +
              '</span><bdi>' +
              esc(s.name) +
              '</bdi></div><div><span>' +
              tr('修改时间', 'Modified') +
              '</span><code>' +
              time(s.modified) +
              '</code></div>' +
              '<div><span>' +
              tr('内容摘要', 'Digest') +
              '</span><code title="' +
              s.digest +
              '">' +
              s.digest.slice(0, 12) +
              '… · ' +
              size(s.size) +
              '</code></div></div>'
            : '<div class="blank">' +
              tr(
                '仅在本机读文件，保留原件。',
                'Only the files you select are read. Your originals stay unchanged.'
              ) +
              '</div>') +
          '<div class="buttons"><button class="btn" data-input="save" data-side="' +
          i +
          '">' +
          icon('file') +
          tr('选存档', 'Files') +
          '</button><button class="subtle" data-input="folder" data-side="' +
          i +
          '">' +
          icon('folder') +
          tr('选文件夹', 'Folder') +
          '</button></div></article>'
        );
      })
      .join('');
    $('pairs').hidden = pairs.length <= 1;
    $('pathFilter').placeholder = tr('按路径查找', 'Find a path');
    renderPairs();
    finding(pair);
    preview.show(pair);
    $('reviewPair').hidden =
      !desktop ||
      sessions.demo ||
      !pair?.a ||
      !pair?.b ||
      pair.status !== 'changed' ||
      pair.confidence?.startsWith('different');
  }
  function finding(row) {
    let h = tr('尚未选择存档', 'No saves selected'),
      body = tr('可拖入文件，也可以选择存档目录。', 'Drop files or select a save directory.');
    let mood = 'safe',
      ico = 'box';
    if (row) {
      if (!row.a || !row.b) {
        h =
          row.match === 'ambiguous'
            ? tr('同名文件不止一个', 'Ambiguous filenames')
            : tr('还缺少另一份对应的存档', 'Waiting for the other copy');
        body =
          row.match === 'ambiguous'
            ? tr(
                '无法唯一配对。请单独选择需要比较的两个文件。',
                'More than one path matches. Choose the two relevant files individually.'
              )
            : tr(
                '可从另一个设备或独立备份中选择对应文件。仅在一侧出现不代表另一份已经丢失。',
                'Choose its counterpart from another device or backup. A missing match here does not prove loss.'
              );
      } else if (row.status === 'equal') {
        h = tr('两份文件内容一致', 'The copies match');
        body = tr(
          '大小和 SHA-256 都一致。这个结果只覆盖当前选择的文件，其他槽位需分别核对。',
          'Size and SHA-256 agree for this pair. Check other slots separately.'
        );
        ico = 'ok';
      } else if (row.confidence.startsWith('different')) {
        h = tr('游戏或世界标识不同', 'Different game or world identifiers');
        body = tr(
          '这两份文件不适合直接比较进度。请确认游戏、世界和存档槽位。',
          'Confirm the game, world and save slot before comparing.'
        );
        ico = 'warn';
        mood = 'caution';
      } else if (row.delta !== null) {
        const game = row.a.info.game,
          unit = game === 'stardew' ? tr(' 天', ' game days') : tr(' 刻', ' ticks');
        h = row.ahead
          ? tr(
              row.ahead + ' 的游戏时间多 ' + sep(Math.abs(row.delta)) + unit,
              row.ahead + ' has ' + sep(Math.abs(row.delta)) + ' more' + unit
            )
          : tr('游戏进度读数相同，文件内容不同', 'Same progress field, different content');
        if (row.ahead && game === 'stardew')
          h = tr(
            row.ahead + ' 的游戏日期领先 ' + Math.abs(row.delta) + ' 天',
            row.ahead + ' is ' + Math.abs(row.delta) + ' in-game days ahead'
          );
        body =
          (row.contradiction
            ? tr(
                row.newer + ' 的修改时间更晚，游戏进度却更早。',
                row.newer + ' was modified later but its progress field is lower. '
              )
            : '') +
          (row.confidence === 'shared-id'
            ? tr('农场编号一致。', 'The farm IDs match. ')
            : tr('请先确认两份属于同一次游玩。', 'Confirm that these are the same playthrough. '));
        if (row.contradiction) {
          ico = 'warn';
          mood = 'caution';
        }
      } else {
        h = tr('两份内容不同，无法确定哪份进度更多', 'Different content. Progress unknown.');
        body = tr(
          '复制、同步和解压都会改变文件时间。请保留两个版本，结合游戏内信息与同步记录检查。',
          'Copying, syncing and extraction may change timestamps. Preserve both versions and check in-game progress and logs.'
        );
        mood = 'caution';
        ico = 'warn';
      }
      if (row.match === 'basename')
        body +=
          ' ' + tr('路径不同，仅按唯一同名配对。', 'Paired by unique basename across different paths.');
    }
    const allowLog = row && row.a && row.b && row.a.info?.app && row.a.info.app === row.b.info?.app;
    $('finding').className = 'panel finding ' + mood;
    $('finding').innerHTML =
      '<div class="mark">' +
      icon(ico) +
      '</div><div class="grow"><h2>' +
      esc(h) +
      '</h2><p>' +
      esc(body) +
      '</p></div>' +
      (row?.a && row?.b && row.status === 'changed'
        ? '<button class="subtle" id="jumpImpact">' + tr('查看差异', 'See changes') + '</button>'
        : '') +
      '<button class="subtle" id="goLog">' +
      (allowLog && sessions.logs.some(Boolean)
        ? tr('同步记录', 'Check receipts')
        : tr('查看日志', 'Steam logs')) +
      icon('arrow') +
      '</button>';
  }
  function renderPairs() {
    if (pairs.length <= 1) return;
    const summary = S.counts(pairs),
      query = $('pathFilter').value.toLowerCase(),
      kind = $('kindFilter').value;
    $('comparisonTitle').textContent = tr('文件对照 · ', 'File pairs · ') + pairs.length;
    const caption = tr(
      '相同 ' +
        summary.equal +
        '  /  不同 ' +
        summary.changed +
        '  /  仅 A ' +
        summary['only-a'] +
        '  /  仅 B ' +
        summary['only-b'],
      summary.equal +
        ' equal  /  ' +
        summary.changed +
        ' changed  /  ' +
        summary['only-a'] +
        ' only A  /  ' +
        summary['only-b'] +
        ' only B'
    );
    const rows = pairs
      .map((r, i) => {
        if (kind !== 'all' && r.status !== kind && !(kind === 'single' && r.status.startsWith('only')))
          return '';
        if (![r.a?.name, r.b?.name].some((n) => n?.toLowerCase().includes(query))) return '';
        const names = [...new Set([r.a?.name, r.b?.name].filter(Boolean))].join(' → ');
        const mark =
          r.match === 'ambiguous'
            ? tr('重名', 'Ambiguous')
            : {
                equal: tr('相同', 'Equal'),
                changed: tr('不同', 'Changed'),
                'only-a': tr('仅 A', 'A only'),
                'only-b': tr('仅 B', 'B only'),
              }[r.status];
        return (
          '<button class="pair ' +
          (selected === i ? 'current' : '') +
          '" data-pair="' +
          i +
          '"><code>' +
          esc(names) +
          '</code><span>' +
          mark +
          '</span></button>'
        );
      })
      .join('');
    $('pairList').innerHTML =
      '<p class="footnote">' +
      caption +
      '</p>' +
      (rows || '<p class="blank">' + tr('没有匹配项', 'No results') + '</p>');
  }
  const labels = {
    'upload-request': ['请求上传', 'Upload requested'],
    'download-request': ['请求下载', 'Download requested'],
    'forget-request': ['请求取消跟踪', 'Forget requested'],
    'delete-request': ['请求删除', 'Delete requested'],
    'upload-ok': ['上传成功', 'Upload OK'],
    'download-ok': ['下载成功', 'Download OK'],
    'forget-ok': ['取消跟踪回执', 'Forget OK'],
    'delete-ok': ['删除回执', 'Delete OK'],
    'upload-batch': ['整批上传完成', 'Upload batch OK'],
    'download-batch': ['整批下载完成', 'Download batch OK'],
    'upload-failed': ['上传失败', 'Upload failed'],
    'download-failed': ['下载失败', 'Download failed'],
    'sync-failed': ['同步失败', 'Sync failed'],
    conflict: ['发生冲突', 'Conflict'],
    corrupt: ['下载数据异常', 'Corrupt download'],
    start: ['开始同步', 'Sync started'],
    synced: ['同步批次完成', 'Sync completed'],
  };
  function eventName(kind) {
    return labels[kind]?.[en ? 1 : 0] || kind;
  }
  function logCards() {
    const games = S.apps(sessions.logs),
      chosen = $('game').value;
    $('game').innerHTML =
      games.map((g) => opt(g.app, gameName(g.app) + ' · ' + g.app, chosen === g.app)).join('') ||
      opt('', tr('先导入日志', 'Import a log'));
    $('game').disabled = !games.length;
    $('logCards').innerHTML = sessions.logs
      .map((log, i) => {
        const stats = log
          ? tr(
              log.events.length + ' 个事件 · ' + log.duplicate + ' 条合并',
              log.events.length + ' events · ' + log.duplicate + ' merged'
            )
          : tr('可拖入日志或粘贴文本', 'Drop a log or paste text');
        return (
          '<article data-log="' +
          i +
          '" class="panel logCard s' +
          i +
          '"><div class="cardTop"><span class="letter">' +
          device(i) +
          '</span><strong>' +
          tr('设备 ', 'Device ') +
          device(i) +
          '</strong><span class="hint">' +
          stats +
          '</span></div><div class="buttons"><button class="btn" data-input="log" data-side="' +
          i +
          '">' +
          icon('file') +
          tr('选日志', 'Open log') +
          '</button><button class="subtle" data-input="paste" data-side="' +
          i +
          '">' +
          tr('粘贴日志', 'Paste log') +
          '</button>' +
          (log
            ? '<button class="link" data-stats="' + i + '">' + tr('读取详情', 'Details') + '</button>'
            : '<button class="link" data-guide>' + tr('查找位置', 'Location') + '</button>') +
          '</div></article>'
        );
      })
      .join('');
    $('focusFile').placeholder = tr('留空显示全部文件', 'Leave empty to show all');
    $('focusFile').disabled = $('clearFilter').disabled = $('offset').disabled = !games.length;
    const root = $('game').value;
    const files = S.analyze(sessions.logs, root).files;
    $('files').innerHTML = files
      .slice(0, 500)
      .map((f) => '<option value="' + esc(f) + '"></option>')
      .join('');
    summarize();
  }
  function summarize() {
    const g = $('game').value,
      query = $('focusFile').value;
    cut = 80;
    analysis = g ? S.analyze(sessions.logs, g, query, sessions.offsets) : null;
    if (!analysis) {
      $('logFindings').innerHTML =
        '<div class="panel blank">' +
        tr(
          '先选择一份 cloud_log.txt。日志只需来自一台设备，也可以用两个版本交叉核对。',
          'Choose one cloud_log.txt to begin. A second device is optional.'
        ) +
        '</div>';
      timeline();
      return;
    }
    const a = analysis;
    let context = '';
    if (a.two)
      context += a.aligned
        ? tr(
            '已按所填时区换算 UTC，设备时钟可能有误差。',
            'Converted to UTC using your offsets. Clock drift is possible.'
          )
        : tr(
            '未对齐设备时钟，分别按各自日志行号倒序。',
            'Device clocks unaligned. Each log is shown in reverse line order.'
          );
    if (a.collision)
      context +=
        ' ' +
        tr(
          '多个路径含此文件名，请输入完整路径再核对。',
          'More than one path matches. Use the full path.'
        );
    if (a.query && !a.matches.length)
      context +=
        ' ' +
        tr(
          '没有精确匹配的文件名。请核对大小写或切换到全部文件。',
          'No exact filename match. Check the case or clear this filter.'
        );
    const cards = a.sides
      .map((s) => {
        if (!sessions.logs[s.device]) return '';
        let h = s.upload
          ? a.query
            ? tr('发现上传成功回执', 'Upload receipt found')
            : tr('最近成功上传', 'Last upload receipt')
          : tr('未见上传成功回执', 'No upload receipt found');
        if (a.collision) h = tr('同名路径待确认', 'Ambiguous paths');
        const data = [];
        if (s.upload) data.push(esc(s.upload.file) + ' · L' + s.upload.line);
        if (s.otherUpload && !s.upload)
          data.push(
            tr('其他文件上传成功  ', 'Another file uploaded  ') +
              esc(s.otherUpload.file) +
              ' · L' +
              s.otherUpload.line
          );
        if (s.download)
          data.push(tr('下载回执  ', 'Downloaded  ') + esc(s.download.file) + ' · L' + s.download.line);
        if (s.alert)
          data.push(
            '<span class="danger">' +
              eventName(s.alert.kind) +
              ' · L' +
              s.alert.line +
              (s.alert.file ? ' · ' + esc(s.alert.file) : '') +
              '</span>'
          );
        if (s.batchAlerts)
          data.push(tr('另有未指明文件的异常 ', 'Unattributed alerts  ') + s.batchAlerts);
        if (!data.length)
          data.push(
            tr(
              '没有对应证据，无法推断云端状态。',
              'No evidence for the selected file. Server state unknown.'
            )
          );
        return (
          '<div class="panel summary s' +
          s.device +
          '"><h3><span class="letter">' +
          device(s.device) +
          '</span>' +
          h +
          '</h3><p>' +
          data.join('<br>') +
          '</p></div>'
        );
      })
      .join('');
    $('logFindings').innerHTML =
      '<div class="cards">' +
      cards +
      '</div>' +
      (context ? '<p class="footnote">' + esc(context) + '</p>' : '');
    timeline();
  }
  function timeline() {
    const filter = $('eventFilter').value,
      d = $('deviceFilter').value;
    const list = (analysis?.timeline || []).filter((e) => {
      if (d !== 'all' && d !== String(e.device)) return false;
      return (
        filter === 'all' ||
        (filter === 'risk'
          ? S.alerts.has(e.kind)
          : filter === 'ok'
            ? S.receipts.has(e.kind)
            : e.kind.startsWith(filter + '-'))
      );
    });
    $('eventCount').textContent = tr('事件记录 · ', 'Events · ') + list.length;
    $('more').hidden = list.length <= cut;
    $('timeline').innerHTML =
      list
        .slice(0, cut)
        .map((e) => {
          const bad = S.alerts.has(e.kind),
            good = S.receipts.has(e.kind) && !bad;
          const name = e.kind.startsWith('upload')
            ? 'up'
            : e.kind.startsWith('download')
              ? 'down'
              : 'time';
          const t = analysis.aligned
            ? new Date(e.utc).toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
            : e.stamp;
          const file = e.file
            ? '<button class="logFile" data-line="' +
              e.device +
              '-' +
              e.line +
              '">' +
              esc(e.file) +
              '</button>'
            : '<span class="whole">' + tr('批次事件', 'Batch event') + '</span>';
          return (
            '<div class="event s' +
            e.device +
            '"><span class="letter">' +
            device(e.device) +
            '</span><time>' +
            esc(t) +
            '</time>' +
            '<span class="type ' +
            (bad ? 'danger' : good ? 'good' : '') +
            '">' +
            icon(bad ? 'warn' : good ? 'ok' : name) +
            eventName(e.kind) +
            '</span>' +
            file +
            '<code class="line">L' +
            e.line +
            (e.end !== e.line ? '–' + e.end : '') +
            '</code></div>'
          );
        })
        .join('') || '<p class="blank">' + tr('没有匹配事件', 'No matching events') + '</p>';
  }
  function startHere() {
    modal(
      tr('选择第一份副本', 'Choose your first copy'),
      '<p>' +
        tr(
          '导入成功后会清除模拟数据。你也可以直接拖入文件。',
          'Importing a real file clears the example. Drag and drop also works.'
        ) +
        '</p>' +
        '<div class="buttons"><button class="btn" data-input="save" data-side="0">' +
        icon('file') +
        tr('选存档', 'Save file') +
        '</button><button class="btn" data-input="folder" data-side="0">' +
        icon('folder') +
        tr('选文件夹', 'Folder') +
        '</button></div>' +
        '<div class="buttons"><button class="subtle" data-input="log" data-side="0">' +
        tr('读 Steam 日志', 'Read Steam log') +
        '</button><button class="subtle" data-input="paste" data-side="0">' +
        tr('粘贴日志', 'Paste log') +
        '</button></div>' +
        '<button class="link" data-guide>' +
        tr('日志与存档路径', 'Save and log locations') +
        '</button>'
    );
  }
  const preview = globalThis.SlotPreview({
    S,
    $,
    esc,
    tr,
    sep,
    time,
    progress,
    eventName,
    sessions,
    goLog,
    buildRescue: (items) => inWorker('rescue', items),
    busySet,
    isBusy: () => busy,
  });
  function refresh() {
    heading();
    renderCards();
    logCards();
    $('report').disabled = !pairs.length && !analysis;
  }
  function switchTo(showLogs) {
    if (busy) return;
    desktop?.stopStream();
    nativePage = '';
    document.title =
      'SlotTrail · ' + (showLogs ? tr('Steam 日志', 'Steam logs') : tr('存档对比', 'Save comparison'));
    logMode = showLogs;
    note();
    heading();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  function goLog() {
    const pair = pairs[selected],
      copy = pair?.a || pair?.b;
    if (copy) {
      const id = copy.info?.app || '';
      if (id && S.apps(sessions.logs).some((g) => g.app === id)) $('game').value = id;
      const names = [pair.a?.name, pair.b?.name].filter(Boolean).map(S.basename);
      const match = names.every((n) => n === names[0]);
      $('focusFile').value = match && (!id || id === $('game').value) ? names[0] : '';
      $('deviceFilter').value = $('eventFilter').value = 'all';
      logCards();
    }
    switchTo(true);
    if (copy?.info?.app && analysis && analysis.app !== copy.info.app)
      note(
        tr(
          '这份日志没有对应 AppID，当前显示另一个游戏。',
          'AppID missing in the log. Showing a different game.'
        ),
        true
      );
  }
  function modal(title, body) {
    $('dialogTitle').textContent = title;
    $('dialogBody').innerHTML = body;
    if (!$('dialog').open) $('dialog').showModal();
  }
  function guide() {
    const items = en
      ? [
          'Stop switching devices or replaying the conflict. Avoid confirming an overwrite or deletion.',
          'Copy the full save folder from each device into two separate folders outside cloud sync. Keep the originals unchanged.',
          'If available, download a separate copy via Steam’s official remote storage page. Keep it separate from both local folders.',
          'Check the save slot, in-game date and sync log. A newer timestamp or a successful batch does not establish which copy has more progress.',
        ]
      : [
          '先暂停切换设备和反复启动游戏，不要急着确认覆盖或删除。',
          '分别复制两台设备的完整存档目录，放进两个独立、不同步的备份目录。保留原件。',
          '如果 Steam 官方远程存储页提供文件，可另存为第三份备份，和本地副本分开。',
          '核对游戏内日期、槽位和同步记录。文件时间较新或整批同步完成，都不能说明这份进度更多。',
        ];
    modal(
      tr('使用说明', 'Help'),
      (desktop
        ? '<h3>' +
          tr('存档管理', 'Save library') +
          '</h3><p>' +
          tr(
            '选游戏实际使用的存档。先在游戏中保存，再点「手动存档」。从备份记录点「覆盖存档」可换回旧版本。自动模式长期备份被覆盖的旧档，手动模式可在覆盖时选择。',
            'Add the game’s active slot. Save in the game, then use Save now. Restore a backup from the list. Auto keeps overwritten saves permanently. In manual mode choose when restoring.'
          ) +
          '</p><h3>' +
          tr('校验与修复', 'Checks and repair') +
          '</h3><p>' +
          tr(
            '点「校验存档」，或到备份记录里点「校验全部」。发现异常后，「尝试修复」会先生成副本。看清来源和进度再确认写回。写回前会长期保存损坏的原件。未识别的格式只能核对文件，能否继续游玩请在游戏内读档确认。',
            'Check the active save or all backups. Try repair prepares a separate copy. Review its source and progress before restoring. A damaged original is kept permanently. Unknown formats only get file checks. Verify compatibility by loading the save in the game.'
          ) +
          '</p><h3>' +
          tr('游戏管理与 Steam', 'Games and Steam') +
          '</h3><p>' +
          tr(
            '「游戏管理」可以切换、置顶和改名。点「从 Steam 添加」读取游戏库，多个账号要分别选择。缓存清单是以前的本机记录，不能用来断定云端的最新进度。',
            'Switch, rename or pin saves under Games. Add from Steam reads local libraries. Select the correct account. Local cache records do not establish current cloud progress.'
          ) +
          '</p><h3>' +
          tr('进度实况', 'Live review') +
          '</h3><p>' +
          tr(
            '关闭游戏，暂停云同步。备份两份存档后，先载入 A，启动游戏并读档。可以选择游戏窗口截图。退出游戏，结束本轮，再试玩 B。最后选一份或两份都留。未选的副本保留 72 小时，关闭程序期间到期的副本会在下次启动时清理。',
            'Exit the game and pause sync. Protect both saves. Load A, launch the game and open that slot. You can capture the game window. Exit the game and end the trial, then repeat for B. Keep one or both. Other copies expire after 72 hours. Offline cleanup runs at next launch.'
          ) +
          '</p>'
        : '') +
        '<h3>' +
        tr('Steam 云冲突', 'Steam Cloud conflicts') +
        '</h3><ol>' +
        items.map((s) => '<li>' + s + '</li>').join('') +
        '</ol>' +
        '<h3>' +
        tr('Steam 日志常见位置', 'Common Steam log paths') +
        '</h3><div class="paths">' +
        [
          'Windows · C:\\Program Files (x86)\\Steam\\logs\\cloud_log.txt',
          'Linux / Deck · ~/.local/share/Steam/logs/cloud_log.txt',
          'Flatpak · ~/.var/app/com.valvesoftware.Steam/.local/share/Steam/logs/cloud_log.txt',
          'macOS · ~/Library/Application Support/Steam/logs/cloud_log.txt',
        ]
          .map((p) => '<code>' + esc(p) + '</code>')
          .join('') +
        '</div>' +
        '<p>' +
        tr(
          '自定义安装时请找 Steam 根目录下的 logs。存档位置因游戏而异。星露谷在 Windows 上通常位于 %AppData%\\StardewValley\\Saves，在 macOS 或 Linux 上通常位于 ~/.config/StardewValley/Saves。',
          'For custom installations, look in Steam’s logs folder. Save paths vary. Stardew Valley typically uses %AppData%\\StardewValley\\Saves on Windows or ~/.config/StardewValley/Saves on Linux and macOS.'
        ) +
        '</p>' +
        '<p><a target="_blank" rel="noreferrer noopener" href="https://store.steampowered.com/account/remotestorage">' +
        tr('Steam 官方远程存储页 ↗', 'Steam remote storage ↗') +
        '</a> · <a href="https://help.steampowered.com/' +
        tr('zh-cn', 'en') +
        '/faqs/view/68D2-35AB-09A9-7678" target="_blank" rel="noreferrer noopener">' +
        tr('官方说明 ↗', 'Steam Support ↗') +
        '</a></p>'
    );
  }
  function formatGuide() {
    modal(
      tr('支持的存档格式', 'Supported formats'),
      '<ul>' +
        '<li><b>Stardew Valley</b> ' +
        tr(
          '读取以农场命名的未压缩主存档 XML。核对农场编号、年、季节、日。SaveGameInfo 不是此处需要的主文件。',
          'Choose the plain XML main save named after the farm. It contains the farm ID and date. Skip the SaveGameInfo summary.'
        ) +
        '</li>' +
        '<li><b>RimWorld</b> ' +
        tr(
          '读取 .rws 或 .rws.gz，以 ticksGame 为准，每 60,000 刻约为游戏内一天。',
          'Reads ticksGame from .rws or .rws.gz. 60,000 ticks represent one game day.'
        ) +
        '</li>' +
        '<li><b>Minecraft Java / Bedrock</b> ' +
        tr(
          '选择 level.dat 或 level.dat_old，Java 读取 Data.Time，基岩版读取 currentTick。它与个人游玩时长不同。',
          'Choose level.dat or level.dat_old. Java Data.Time and Bedrock currentTick count world ticks, independent of personal play time.'
        ) +
        '</li></ul>' +
        '<p>' +
        tr(
          '共享种子不能证明世界相同，进度字段也不能证明哪个分支更重要。未知格式仅核对文件大小、修改时间、SHA-256。',
          'Shared seeds do not identify a unique playthrough. Progress fields cannot determine a preferred branch. Unknown formats use size, modification time and SHA-256 only.'
        ) +
        '</p>' +
        '<p>' +
        tr(
          '单侧最多 512 个文件、共 256 MiB，每个文件不超过 96 MiB。进度解析上限为 32 MiB。文件夹优先按相对路径配对，其次按两侧唯一的同名文件配对。',
          'Up to 512 files and 256 MiB per side, 96 MiB per file. Progress parsing is limited to 32 MiB. Folders pair by relative path, then by unique basename.'
        ) +
        '</p>'
    );
  }
  function showOffsets() {
    const offsets = [];
    for (let n = -720; n <= 840; n += 15) offsets.push(n);
    modal(
      tr('设备时间对齐', 'Align device times'),
      '<p>' +
        tr(
          '选日志发生时两台设备的 UTC 偏移。设备时钟不准、夏令时切换或时区不明时，保持分开显示。',
          'Use the UTC offset at the time of each log. If clocks drift or daylight saving changed, leave the devices separate.'
        ) +
        '</p>' +
        [0, 1]
          .map(
            (i) =>
              '<label>' +
              tr('设备 ', 'Device ') +
              device(i) +
              '<select id="offset' +
              i +
              '">' +
              opt('', tr('不确定', 'Unknown')) +
              offsets
                .map((n) =>
                  opt(
                    n,
                    'UTC' +
                      (n < 0 ? '−' : '+') +
                      String(Math.floor(Math.abs(n) / 60)).padStart(2, '0') +
                      ':' +
                      String(Math.abs(n) % 60).padStart(2, '0'),
                    sessions.offsets[i] === n
                  )
                )
                .join('') +
              '</select></label>'
          )
          .join('') +
        '<button class="btn solid" id="applyOffset">' +
        tr('应用', 'Apply') +
        '</button>'
    );
    $('applyOffset').onclick = () => {
      sessions.offsets = [0, 1].map((i) => {
        const v = $('offset' + i).value;
        return v === '' ? null : Number(v);
      });
      $('dialog').close();
      summarize();
    };
  }
  function report() {
    const json = JSON.stringify(S.anonymousReport(pairs, analysis, sessions.demo), null, 2) + '\n';
    modal(
      tr('预览脱敏报告', 'Preview anonymous report'),
      '<p>' +
        tr(
          '只保留数量、所选 AppID、设备代号、事件类型、日志行号、匿名文件编号和设备内相对时间。按当前文件名条件筛选，最多 500 条，不受事件类型或设备视图筛选影响。',
          'Includes counts, selected AppID, device letters, event types, line numbers, file aliases and per-device relative times. Up to 500 events for the current filename filter, regardless of device and event display filters.'
        ) +
        '</p>' +
        '<p>' +
        tr(
          '不包含原始路径、文件名、摘要、绝对时间和原始日志。分享前请先确认下方内容。',
          'Raw paths, names, hashes, absolute timestamps and raw logs are omitted. Review the output before sharing.'
        ) +
        '</p>' +
        '<pre id="jsonPreview"></pre><button class="btn solid" id="saveReport">' +
        icon('save') +
        tr('保存 JSON', 'Save JSON') +
        '</button>'
    );
    $('jsonPreview').textContent = json;
    $('saveReport').onclick = () => {
      const url = URL.createObjectURL(new Blob([json], { type: 'application/json' })),
        a = document.createElement('a');
      a.href = url;
      a.download = 'SlotTrail-report.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
    };
  }
  function input(type, i) {
    if (busy) return;
    target = i;
    if (type === 'paste') {
      modal(
        tr('粘贴设备 ', 'Paste device ') + device(i) + tr(' 的日志', ' log'),
        '<textarea aria-label="Steam Cloud log" id="pasteText" rows="9" placeholder="[2026-08-15 21:06:32] [AppID 413150] Upload OK for file …" spellcheck="false"></textarea><button class="btn solid" id="applyPaste">' +
          tr('分析日志', 'Read log') +
          '</button>'
      );
      $('pasteText').focus();
      $('applyPaste').onclick = () => {
        const text = $('pasteText').value;
        $('dialog').close();
        loadData(i, 'paste', text);
      };
    } else $(type + 'Input').click();
  }
  $('dialog').addEventListener('close', () => {
    $('dialogBody').replaceChildren();
  });
  $('close').onclick = () => $('dialog').close();
  $('guide').onclick = guide;
  $('formats').onclick = formatGuide;
  $('report').onclick = report;
  $('saveTab').onclick = () => switchTo(false);
  $('logTab').onclick = () => switchTo(true);
  $('demo').onclick = showDemo;
  $('restart').onclick = () => {
    if (busy) return;
    if (sessions.demo) startHere();
    else {
      empty();
      refresh();
    }
  };
  for (const type of ['log', 'folder', 'save', 'cache']) {
    const el = $(type + 'Input');
    el.onchange = () => {
      const files = [...el.files];
      el.value = '';
      if (files.length) loadData(target, type === 'folder' ? 'save' : type, files);
    };
  }
  document.addEventListener('click', (e) => {
    const el = e.target.closest('button');
    if (!el || busy) return;
    const a = el.dataset;
    if (a.input) input(a.input, Number(a.side));
    if (a.pair !== undefined) {
      selected = Number(a.pair);
      renderCards();
      $('cards').scrollIntoView({ block: 'start' });
    }
    if (a.guide !== undefined) guide();
    if (a.stats !== undefined) {
      const s = sessions.logs[Number(a.stats)];
      modal(
        tr('日志读取详情', 'Log coverage') + ' · ' + device(Number(a.stats)),
        '<p>' +
          tr(
            '总行数 ' + s.lines + '，提取事件 ' + s.events.length + '，重复合并 ' + s.duplicate + '。',
            s.lines + ' lines, ' + s.events.length + ' events, ' + s.duplicate + ' duplicates merged.'
          ) +
          '</p><p>' +
          tr(
            '非标准行 ' + s.unread + '，未映射的其他消息 ' + s.unmatched + '。未识别的行不参与结论。',
            'Unparsed lines ' +
              s.unread +
              ', other messages ' +
              s.unmatched +
              '. Unrecognized lines do not count as evidence.'
          ) +
          '</p>'
      );
    }
    if (a.line !== undefined) {
      const [d, n] = a.line.split('-').map(Number),
        ev = analysis?.timeline.find((e) => e.device === d && e.line === n);
      if (ev) {
        $('focusFile').value = ev.file;
        summarize();
      }
    }
    if (el.id === 'goLog') goLog();
    if (el.id === 'jumpImpact') $('impact').scrollIntoView({ block: 'start' });
  });
  for (const type of ['drop', 'dragover'])
    document.addEventListener(type, (e) => {
      e.preventDefault();
      const panel = e.target.closest('[data-save],[data-log]');
      if (!panel) return;
      panel.classList.toggle('over', type === 'dragover');
      if (type === 'drop') {
        const log = 'log' in panel.dataset;
        if ([...e.dataTransfer.items].some((item) => item.webkitGetAsEntry?.()?.isDirectory)) {
          warning(new Error('empty'));
          return;
        }
        if (log && e.dataTransfer.files.length !== 1) {
          note(tr('每台设备请提供一个日志文件。', 'Choose one log for each device.'), true);
          return;
        }
        loadData(Number(log ? panel.dataset.log : panel.dataset.save), log ? 'log' : 'save', [
          ...e.dataTransfer.files,
        ]);
      }
    });
  document.addEventListener('dragleave', (e) =>
    e.target.closest('[data-save],[data-log]')?.classList.remove('over')
  );
  $('pathFilter').oninput = $('kindFilter').onchange = renderPairs;
  $('game').onchange = () => {
    $('focusFile').value = '';
    logCards();
  };
  $('focusFile').oninput = summarize;
  $('clearFilter').onclick = () => {
    $('focusFile').value = '';
    summarize();
  };
  $('eventFilter').onchange = $('deviceFilter').onchange = () => {
    cut = 80;
    timeline();
  };
  $('offset').onclick = showOffsets;
  $('more').onclick = () => {
    cut += 80;
    timeline();
  };
  $('lang').onclick = () => {
    en = !en;
    document.documentElement.lang = en ? 'en' : 'zh-CN';
    $('lang').textContent = tr('EN', '中文');
    document.title = tr('SlotTrail · 存档对比', 'SlotTrail · Compare game saves');
    for (const [el, value] of zh) el.textContent = en ? el.dataset.en : value;
    note();
    refresh();
    desktop?.render();
  };
  function openDesktop(page) {
    if (busy) return;
    nativePage = page;
    note();
    heading();
    desktop.render();
    window.scrollTo({ top: 0, behavior: 'instant' });
  }
  async function showManagedFiles(files) {
    const data = await Promise.all(files.map((f) => inWorker('save', [f])));
    empty();
    sessions.files = files.map((f) => [f]);
    sessions.saves = data;
    pairs = S.pair(...data);
    switchTo(false);
    refresh();
  }
  function showSteamLog(data) {
    if (!data?.events.length) return;
    // A local reading is app-wide. Do not merge it into a comparison with
    // another account or claim its events came from the selected save.
    sessions.logs = [data, null];
    sessions.offsets = [null, null];
    sessions.demo = false;
    $('game').replaceChildren();
    $('focusFile').value = '';
    $('deviceFilter').value = $('eventFilter').value = 'all';
    cut = 80;
    switchTo(true);
    refresh();
    note(
      tr(
        '本机上这款游戏的记录，可能包含多个账号。',
        'This game on this PC. Activity can cover multiple accounts.'
      )
    );
  }
  desktop = globalThis.SlotManager?.({
    $,
    tr,
    esc,
    icon,
    time,
    size,
    openDesktop,
    showManagedFiles,
    showSteamLog,
    eventName,
    progress,
    inWorker,
    mode: () => nativePage,
  });
  if (desktop) {
    $('reviewPair').onclick = () => desktop.linkPair(preview.current());
    document.body.classList.add('desktop');
    $('libraryTab').hidden = $('playTab').hidden = false;
    empty();
    refresh();
    desktop.start();
  } else showDemo();
})();
