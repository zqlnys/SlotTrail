(function (root, create) {
  'use strict';
  if (typeof module === 'object' && module.exports)
    module.exports = create(
      require('./formats.js'),
      require('./logs.js'),
      require('./impact.js'),
      require('./cache.js'),
      require('./rescue.js')
    );
  else
    root.SlotTrail = create(
      root.SlotFormats,
      root.SlotLogs,
      root.SlotImpact,
      root.SlotCache,
      root.SlotRescue
    );
})(globalThis, function (formats, logs, impact, cache, rescue) {
  'use strict';
  const limits = Object.freeze({ files: 512, single: 96 * 1024 * 1024, total: 256 * 1024 * 1024 });
  const games = Object.freeze({
    stardew: 'Stardew Valley',
    rimworld: 'RimWorld',
    minecraft: 'Minecraft Java',
    bedrock: 'Minecraft Bedrock',
  });
  const clean = (s) =>
    String(s || '')
      .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '�')
      .replace(/\\/g, '/');
  async function readSave(name, bytes, modified = 0) {
    if (!bytes || bytes.byteLength > limits.single) throw new Error('save-limit');
    if (!globalThis.crypto?.subtle) throw new Error('digest-unavailable');
    const parsed = await formats.parse(name, bytes);
    const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    const digest = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('');
    // Steam vdf uses SHA-1. Keep this compatibility value in memory only.
    let steamSHA = '';
    try {
      const legacy = await globalThis.crypto.subtle.digest('SHA-1', bytes);
      steamSHA = Array.from(new Uint8Array(legacy), (n) => n.toString(16).padStart(2, '0')).join('');
    } catch {
      /* File comparison remains available if legacy digests are disabled. */
    }
    return {
      steamSHA,
      name: clean(name),
      size: bytes.length,
      modified: Number.isSafeInteger(modified) && modified > 0 ? modified : 0,
      digest,
      ...parsed,
    };
  }
  async function readSet(files, progress) {
    if (
      !files.length ||
      files.length > limits.files ||
      files.some((f) => f.size > limits.single) ||
      files.reduce((sum, f) => sum + f.size, 0) > limits.total
    )
      throw new Error('save-limit');
    const results = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const folder = f.rel || f.webkitRelativePath;
      let path = folder || f.name;
      if (folder && path.includes('/')) path = path.slice(path.indexOf('/') + 1);
      if (progress) progress(i + 1, files.length);
      const bytes =
        f.bytes instanceof Uint8Array ? f.bytes : new Uint8Array(await (f.file || f).arrayBuffer());
      results.push(await readSave(path, bytes, f.lastModified));
    }
    return results;
  }
  function compare(a, b) {
    const status = !a
      ? 'only-b'
      : !b
        ? 'only-a'
        : a.size === b.size && a.digest === b.digest
          ? 'equal'
          : 'changed';
    const newer =
      !a?.modified || !b?.modified || a.modified === b.modified
        ? ''
        : a.modified > b.modified
          ? 'A'
          : 'B';
    const result = {
      status,
      newer,
      confidence: 'unknown',
      ahead: '',
      contradiction: false,
      delta: null,
    };
    if (!a?.info || !b?.info) return result;
    if (a.info.game !== b.info.game) return { ...result, confidence: 'different-game' };
    const left = a.info.identity,
      right = b.info.identity;
    if (left && right && left !== right) return { ...result, confidence: 'different-world' };
    const confidence =
      left && right ? (a.info.game === 'stardew' ? 'shared-id' : 'shared-seed') : 'unknown';
    const delta = a.info.metric - b.info.metric,
      ahead = delta === 0 ? '' : delta > 0 ? 'A' : 'B';
    return { ...result, confidence, delta, ahead, contradiction: !!(newer && ahead && newer !== ahead) };
  }
  function pair(left, right) {
    if (left.length === 1 && right.length === 1)
      return [{ a: left[0], b: right[0], match: 'manual', ...compare(left[0], right[0]) }];
    const output = [],
      paired = new Set(),
      pending = [];
    const index = (files, key) => {
      const map = new Map();
      for (const f of files) {
        const k = key(f);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(f);
      }
      return map;
    };
    const path = (f) => f.name,
      base = (f) => logs.basename(f.name);
    const leftPaths = index(left, path),
      rightPaths = index(right, path),
      leftBases = index(left, base),
      rightBases = index(right, base);
    for (const a of left) {
      let b = null,
        match = 'unpaired';
      if (leftPaths.get(a.name).length === 1 && rightPaths.get(a.name)?.length === 1) {
        b = rightPaths.get(a.name)[0];
        match = 'path';
      } else if (leftBases.get(base(a)).length === 1 && rightBases.get(base(a))?.length === 1) {
        b = rightBases.get(base(a))[0];
        match = 'basename';
      } else if (rightBases.has(base(a))) match = 'ambiguous';
      if (b) paired.add(b);
      pending.push({ a, b, match, ...compare(a, b) });
    }
    output.push(...pending);
    for (const b of right)
      if (!paired.has(b)) {
        output.push({
          a: null,
          b,
          match: leftBases.has(base(b)) ? 'ambiguous' : 'unpaired',
          ...compare(null, b),
        });
      }
    const priority = (x) =>
      x.contradiction
        ? 0
        : x.a?.info && x.b?.info && x.status === 'changed'
          ? 1
          : x.status === 'changed'
            ? 2
            : x.status === 'equal'
              ? 4
              : 3;
    return output.sort((a, b) => priority(a) - priority(b));
  }
  function counts(list) {
    const out = { equal: 0, changed: 0, 'only-a': 0, 'only-b': 0, ambiguous: 0, contradictions: 0 };
    for (const row of list) {
      out[row.status]++;
      if (row.match === 'ambiguous') out.ambiguous++;
      if (row.contradiction) out.contradictions++;
    }
    return out;
  }
  function anonymousReport(pairs, analysis, example = false) {
    return {
      schema: 'slottrail/v1',
      example,
      comparison: counts(pairs),
      sync: analysis ? logs.anonymous(analysis) : null,
    };
  }
  return {
    limits,
    games,
    readSave,
    readSet,
    compare,
    pair,
    counts,
    anonymousReport,
    preview: impact.preview,
    backups: impact.backups,
    cache,
    rescue,
    ...Object.fromEntries(Object.entries(logs).filter(([k]) => k !== 'limits')),
    logLimits: logs.limits,
  };
});
