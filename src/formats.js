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
  function fields(text, allowed) {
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
        stack.pop();
        prev = -1;
      } else {
        const name = token.match(/^([A-Za-z_][:\w.-]*)(?:\s|\/|$)/)?.[1];
        if (!name) invalid();
        if (!stack.length && ++roots > 1) invalid();
        if (!token.endsWith('/')) {
          stack.push(name);
          prev = j + 1;
        } else prev = -1;
      }
      at = j + 1;
    }
    if (stack.length || roots !== 1) invalid();
    return values;
  }
  function xml(text) {
    if (/<SaveGame(?:\s|>)/.test(text.slice(0, 8192))) {
      const f = fields(
        text,
        new Set([
          'SaveGame/year',
          'SaveGame/currentSeason',
          'SaveGame/dayOfMonth',
          'SaveGame/uniqueIDForThisGame',
          'SaveGame/player/farmName',
          'SaveGame/player/millisecondsPlayed',
        ])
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
      const f = fields(
        text,
        new Set([
          'savegame/meta/gameVersion',
          'savegame/game/tickManager/ticksGame',
          'savegame/game/world/info/seedString',
          'savegame/game/world/info/name',
        ])
      );
      const ticks = number(f['savegame/game/tickManager/ticksGame']);
      if (ticks === null) invalid();
      return {
        game: 'rimworld',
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
    return {
      game: 'minecraft',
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
      if (gzip && !/(?:^|[\\/])level\.dat(?:_old|\.old)?$/i.test(name) && !/\.rws(?:\.gz)?$/i.test(name))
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
