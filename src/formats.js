/* Readers extract a small set of fields. Every format is optional. A failed
 * reader leaves the byte comparison available and never changes the input. */
(function (root, create) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = create();
  else root.SlotFormats = create();
})(globalThis, function () {
  'use strict';
  const parseLimit = 32 * 1024 * 1024;
  function invalid() {
    throw new Error('Unsupported save structure');
  }
  const number = (v) => (/^\d{1,16}$/.test(v) && Number.isSafeInteger(Number(v)) ? Number(v) : null);
  const shorten = (value) =>
    String(value || '')
      .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
      .trim()
      .slice(0, 80);
  // Read selected text elements only. No DTDs, entity expansion, DOM or external resources.
  function fields(text, allowed, observe) {
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) invalid();
    const values = Object.create(null),
      stack = [];
    const names = new Set([...allowed].map((s) => s.split('/').pop()));
    let at = 0,
      total = 0,
      roots = 0,
      prev = 0;
    while (at < text.length) {
      const i = text.indexOf('<', at);
      if (i < 0) {
        if (text.slice(at).trim()) invalid();
        break;
      }
      if (!stack.length && text.slice(at, i).trim()) invalid();
      if (++total > 2500000 || stack.length > 256) invalid();
      if (text.startsWith('<!--', i) || text.startsWith('<?', i) || text.startsWith('<![CDATA[', i)) {
        const end = text.startsWith('<!--', i) ? '-->' : text.startsWith('<?', i) ? '?>' : ']]>';
        const j = text.indexOf(end, i + 2);
        if (j < 0) invalid();
        at = j + end.length;
        prev = -1;
        continue;
      }
      const j = text.indexOf('>', i + 1);
      if (j < 0 || j - i > 16384) invalid();
      const token = text.slice(i + 1, j).trim();
      if (token.startsWith('/')) {
        const key = token.slice(1).trim();
        if (!stack.length || stack[stack.length - 1] !== key) invalid();
        if (names.has(key) && prev === at && stack.length <= 6 && i - at < 1024) {
          const path = stack.join('/');
          if (allowed.has(path)) {
            if (Object.hasOwn(values, path)) invalid();
            values[path] = text
              .slice(at, i)
              .trim()
              .replace(
                /&(amp|quot|apos|lt|gt);/g,
                (_, x) => ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' })[x]
              );
          }
        }
        if (observe && stack.length <= 8)
          observe(stack, prev === at && i - at < 1024 ? text.slice(at, i).trim() : null);
        stack.pop();
        prev = -1;
      } else {
        const name = token.match(/^([A-Za-z_][:\w.-]*)(?:\s|\/|$)/)?.[1];
        if (!name) invalid();
        if (!stack.length && ++roots > 1) invalid();
        if (!token.endsWith('/')) {
          stack.push(name);
          prev = j + 1;
        } else {
          if (observe && stack.length < 8) observe([...stack, name], null);
          prev = -1;
        }
      }
      at = j + 1;
    }
    if (stack.length || roots !== 1) invalid();
    return values;
  }
  const farmScalars = [
    'money',
    'totalMoneyEarned',
    'farmingLevel',
    'miningLevel',
    'foragingLevel',
    'fishingLevel',
    'combatLevel',
    'houseUpgradeLevel',
    'deepestMineLevel',
    'maxHealth',
    'maxStamina',
  ];
  const progressKey = (s) =>
    typeof s === 'string' &&
    s.length <= 120 &&
    s.trim() === s &&
    s &&
    !/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(s)
      ? s
      : '';
  // Optional counters are discarded as a group if the collection is not fully readable.
  function farmCollector() {
    const groups = {
      cookingRecipes: 'cooking',
      craftingRecipes: 'crafting',
      achievements: 'achievements',
      friendshipData: 'friendship',
    };
    const entries = new Map(),
      complete = new Set(),
      bad = new Set();
    let record = {};
    function observe(stack, value) {
      if (stack[0] !== 'SaveGame' || stack[1] !== 'player' || !Object.hasOwn(groups, stack[2])) return;
      const group = groups[stack[2]];
      if (bad.has(group)) return;
      if (!entries.has(group)) entries.set(group, new Map());
      const list = entries.get(group);
      if (stack.length === 3) {
        if (complete.has(group)) bad.add(group);
        complete.add(group);
        record = {};
        return;
      }
      function add(key, val) {
        if (!progressKey(key) || list.size >= 2048 || list.has(key) || val === null) {
          bad.add(group);
          return;
        }
        list.set(key, val);
      }
      if (group === 'achievements') {
        if (stack.length === 4 && stack[3] === 'int' && number(value) !== null) add(value, 1);
        else bad.add(group);
        return;
      }
      if (stack[3] !== 'item') {
        bad.add(group);
        return;
      }
      const tail = stack.slice(4).join('/');
      if (tail === 'key/string') {
        if (Object.hasOwn(record, 'key')) bad.add(group);
        record.key = value;
      }
      if (group === 'friendship' && tail === 'value/Friendship/Points') {
        if (Object.hasOwn(record, 'points')) bad.add(group);
        record.points = number(value);
      }
      if (!tail) {
        add(record.key, group === 'friendship' ? (record.points ?? null) : 1);
        record = {};
      }
    }
    return {
      observe,
      finish: () =>
        Object.fromEntries(
          [...complete].filter((k) => !bad.has(k)).map((k) => [k, [...entries.get(k)]])
        ),
    };
  }
  function researchCollector() {
    const keys = [],
      values = [];
    let bad = false;
    function observe(stack, value) {
      if (
        bad ||
        stack.length !== 6 ||
        stack[0] !== 'savegame' ||
        stack[1] !== 'game' ||
        stack[2] !== 'researchManager' ||
        stack[3] !== 'progress'
      )
        return;
      if (stack[5] !== 'li' || Math.max(keys.length, values.length) >= 4096) {
        bad = true;
        return;
      }
      if (stack[4] === 'keys') keys.push(progressKey(value));
      if (stack[4] === 'values') {
        if (
          !/^\d+(?:\.\d+)?(?:[eE][+-]?\d{1,2})?$/.test(value) ||
          !Number.isFinite(Number(value)) ||
          Number(value) > 1e10
        ) {
          bad = true;
          return;
        }
        values.push(Number(value));
      }
    }
    function finish() {
      if (
        bad ||
        keys.length === 0 ||
        keys.length !== values.length ||
        keys.includes('') ||
        new Set(keys).size !== keys.length
      )
        return {};
      return { research: keys.map((key, i) => [key, values[i]]) };
    }
    return { observe, finish };
  }
  function xml(text) {
    if (/<SaveGame(?:\s|>)/.test(text.slice(0, 8192))) {
      const extra = farmCollector();
      const f = fields(
        text,
        new Set([
          ...farmScalars.map((k) => 'SaveGame/player/' + k),
          'SaveGame/year',
          'SaveGame/currentSeason',
          'SaveGame/dayOfMonth',
          'SaveGame/uniqueIDForThisGame',
          'SaveGame/player/farmName',
          'SaveGame/player/millisecondsPlayed',
        ]),
        extra.observe
      );
      const year = number(f['SaveGame/year']),
        day = number(f['SaveGame/dayOfMonth']);
      const season = ['spring', 'summer', 'fall', 'winter'].indexOf(
        f['SaveGame/currentSeason']?.toLowerCase()
      );
      if (!year || year > 9999 || !day || day > 28 || season < 0) invalid();
      const id = f['SaveGame/uniqueIDForThisGame'];
      return {
        game: 'stardew',
        stats: Object.fromEntries(
          farmScalars.map((k) => [k, number(f['SaveGame/player/' + k])]).filter(([, v]) => v !== null)
        ),
        collections: extra.finish(),
        app: '413150',
        year,
        season,
        day,
        metric: (year - 1) * 112 + season * 28 + day,
        farm: shorten(f['SaveGame/player/farmName']),
        playedMs: number(f['SaveGame/player/millisecondsPlayed']),
        identity: /^\d{1,20}$/.test(id) ? id : '',
      };
    }
    if (/<savegame(?:\s|>)/.test(text.slice(0, 8192))) {
      const extra = researchCollector();
      const f = fields(
        text,
        new Set([
          'savegame/meta/gameVersion',
          'savegame/game/tickManager/ticksGame',
          'savegame/game/world/info/seedString',
          'savegame/game/world/info/name',
        ]),
        extra.observe
      );
      const ticks = number(f['savegame/game/tickManager/ticksGame']);
      if (ticks === null) invalid();
      return {
        game: 'rimworld',
        collections: extra.finish(),
        app: '294100',
        version: shorten(f['savegame/meta/gameVersion']),
        ticks,
        metric: ticks,
        identity: shorten(f['savegame/game/world/info/seedString']),
        world: shorten(f['savegame/game/world/info/name']),
      };
    }
    return null;
  }
  async function gunzip(data) {
    if (typeof DecompressionStream !== 'function') invalid();
    const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    const blocks = [];
    let n = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > parseLimit) {
        await reader.cancel().catch(() => {});
        invalid();
      }
      blocks.push(value);
    }
    const result = new Uint8Array(n);
    n = 0;
    for (const block of blocks) {
      result.set(block, n);
      n += block.length;
    }
    return result;
  }
  // Java uses big-endian NBT. Bedrock level.dat uses fixed-width little-endian NBT. Discard unselected payloads as the cursor moves.
  function level(bytes, little = false) {
    const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.length),
      decoder = new TextDecoder();
    const wanted = new Set(
      little
        ? ['currentTick', 'StorageVersion', 'LevelName', 'RandomSeed']
        : [
            'Data/Time',
            'Data/DayTime',
            'Data/LevelName',
            'Data/LastPlayed',
            'Data/Version/Name',
            'Data/WorldGenSettings/seed',
            'Data/RandomSeed',
            'Data/Player/XpLevel',
            'Data/Player/XpTotal',
            'Data/Player/Health',
            'Data/Player/foodLevel',
            'Data/Player/Score',
          ]
    );
    let pos = 0,
      items = 0;
    const read = (n) => {
      if (n < 0 || pos + n > bytes.length) invalid();
      const i = pos;
      pos += n;
      return i;
    };
    const len = () => {
      const n = d.getInt32(read(4), little);
      if (n < 0) invalid();
      return n;
    };
    const string = () => {
      const count = d.getUint16(read(2), little);
      return decoder.decode(bytes.subarray(read(count), pos));
    };
    const vals = Object.create(null);
    function skip(type, path, depth) {
      if (depth > 64 || ++items > 500000) invalid();
      const save = wanted.has(path);
      if (save && Object.hasOwn(vals, path)) invalid();
      if (type >= 1 && type <= 6) {
        const start = read([0, 1, 2, 4, 8, 4, 8][type]);
        if (save) {
          if (type === 4) vals[path] = String(d.getBigInt64(start, little));
          if (type === 3) vals[path] = String(d.getInt32(start, little));
          if (type === 5 && path === 'Data/Player/Health')
            vals[path] = String(d.getFloat32(start, little));
        }
      } else if (type === 8) {
        const value = string();
        if (save) vals[path] = value;
      } else if (type === 7 || type === 11 || type === 12)
        read(len() * (type === 7 ? 1 : type === 11 ? 4 : 8));
      else if (type === 9) {
        const child = d.getUint8(read(1)),
          n = len();
        if (n > 500000) invalid();
        for (let i = 0; i < n; i++) skip(child, null, depth + 1);
      } else if (type === 10) {
        for (;;) {
          const child = d.getUint8(read(1));
          if (!child) break;
          const name = string();
          const sub =
            path === null || name.includes('/') || !name || path.length + name.length > 90
              ? null
              : (path ? path + '/' : '') + name;
          skip(child, sub, depth + 1);
        }
      } else invalid();
    }
    if (d.getUint8(read(1)) !== 10) invalid();
    string();
    skip(10, '', 0);
    if (little) {
      const ticks = number(vals.currentTick);
      if (
        pos !== bytes.length ||
        ticks === null ||
        !Object.hasOwn(vals, 'LevelName') ||
        number(vals.StorageVersion) === null
      )
        invalid();
      return {
        game: 'bedrock',
        app: '',
        ticks,
        metric: ticks,
        world: shorten(vals.LevelName),
        version: '',
        identity: vals.RandomSeed || '',
      };
    }
    const ticks = number(vals['Data/Time']);
    if (pos !== bytes.length || ticks === null || !Object.hasOwn(vals, 'Data/LevelName')) invalid();
    const stats = {};
    for (const key of ['XpLevel', 'XpTotal', 'Health', 'foodLevel', 'Score']) {
      const v = Number(vals['Data/Player/' + key]);
      if (Number.isFinite(v) && v >= 0 && v <= 2147483647) stats[key] = Math.round(v * 100) / 100;
    }
    return {
      game: 'minecraft',
      stats,
      app: '',
      ticks,
      metric: ticks,
      world: shorten(vals['Data/LevelName']),
      version: shorten(vals['Data/Version/Name']),
      xp: number(vals['Data/Player/XpLevel']),
      playedAt: number(vals['Data/LastPlayed']),
      identity: vals['Data/WorldGenSettings/seed'] || vals['Data/RandomSeed'] || '',
    };
  }
  async function parse(name, bytes) {
    if (bytes.byteLength > parseLimit) return { info: null, reason: 'large' };
    try {
      const gzip = bytes[0] === 31 && bytes[1] === 139;
      if (
        gzip &&
        !/(?:^|[\\/])level\.dat(?:_old|\.old|\.bak)?$/i.test(name) &&
        !/\.rws(?:\.gz)?(?:_old|\.old|\.bak)?$/i.test(name)
      )
        return { info: null, reason: 'generic' };
      if (gzip) bytes = await gunzip(bytes);
      let info;
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const wrapped =
        bytes.length > 11 &&
        bytes[8] === 10 &&
        view.getUint32(0, true) > 0 &&
        view.getUint32(0, true) <= 64 &&
        view.getUint32(4, true) === bytes.length - 8;
      if (wrapped) info = level(bytes.subarray(8), true);
      else if (bytes[0] === 10 && bytes[1] === 0 && bytes.length > 3) {
        try {
          info = level(bytes);
        } catch {
          info = level(bytes, true);
        }
      } else if (/^\s*</.test(new TextDecoder().decode(bytes.subarray(0, 1024)))) {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        info = xml(text);
      }
      return { info: info || null, reason: info ? '' : 'generic' };
    } catch {
      return { info: null, reason: 'unsupported' };
    }
  }
  return { parse, parseLimit };
});
