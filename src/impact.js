/* Pure, direction-aware previews. Only comparable values appear in the arithmetic. */
(function (root, create) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = create();
  else root.SlotImpact = create();
})(globalThis, function () {
  'use strict';
  const transient = new Set([
    'money',
    'friendship',
    'Health',
    'foodLevel',
    'XpLevel',
    'XpTotal',
    'Score',
  ]);
  const sets = new Set(['achievements', 'cooking', 'crafting']);
  function preview(pair, keep = 'B') {
    if (!['A', 'B'].includes(keep)) throw new Error('invalid-side');
    const source = keep === 'A' ? pair?.b : pair?.a,
      chosen = keep === 'A' ? pair?.a : pair?.b;
    const result = {
      keep,
      replace: keep === 'A' ? 'B' : 'A',
      state: 'incomplete',
      confidence: pair?.confidence || 'unknown',
      losses: [],
      gains: [],
      same: 0,
      unavailable: 0,
      mixed: false,
    };
    if (!source || !chosen) return result;
    if (pair.status === 'equal') return { ...result, state: 'equal' };
    if (!source.info || !chosen.info) return { ...result, state: 'generic' };
    const left = source.info,
      right = chosen.info;
    if (left.game !== right.game) return { ...result, state: 'different-game' };
    if (left.identity && right.identity && left.identity !== right.identity)
      return { ...result, state: 'different-world' };
    result.game = left.game;
    result.state = 'ready';
    function compare(key, from, to, entry = '') {
      if (!Number.isFinite(from) || !Number.isFinite(to)) {
        result.unavailable++;
        return;
      }
      if (from === to) {
        result.same++;
        return;
      }
      const delta = to - from;
      const change = {
        key,
        entry,
        from,
        to,
        delta,
        volatile: transient.has(key),
        membership: sets.has(key),
      };
      (delta < 0 ? result.losses : result.gains).push(change);
    }
    compare(left.game === 'stardew' ? 'days' : 'ticks', left.metric, right.metric);
    if (left.game === 'stardew' && (left.playedMs != null || right.playedMs != null))
      compare('playedMs', left.playedMs, right.playedMs);
    const a = left.stats || {},
      b = right.stats || {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) compare(key, a[key], b[key]);
    for (const key of ['achievements', 'cooking', 'crafting', 'friendship', 'research']) {
      const first = left.collections?.[key],
        second = right.collections?.[key];
      if (!first && !second) continue;
      if (!first || !second) {
        result.unavailable++;
        continue;
      }
      const x = new Map(first),
        y = new Map(second),
        membership = sets.has(key);
      for (const entry of new Set([...x.keys(), ...y.keys()])) {
        const fallback = membership ? 0 : undefined;
        compare(key, x.get(entry) ?? fallback, y.get(entry) ?? fallback, entry);
      }
    }
    const priority = (change) =>
      ['days', 'ticks'].includes(change.key)
        ? 0
        : change.volatile
          ? 4
          : change.key === 'playedMs'
            ? 3
            : change.membership
              ? 1
              : 2;
    for (const side of [result.losses, result.gains])
      side.sort((a, b) => priority(a) - priority(b) || Math.abs(b.delta) - Math.abs(a.delta));
    result.mixed = result.losses.some((c) => !c.volatile) && result.gains.some((c) => !c.volatile);
    return result;
  }
  // Restrict automatic suggestions to common backup suffixes in the same directory.
  // The user still selects a pair explicitly; matching names do not establish lineage.
  function backups(files) {
    const list = [],
      paths = new Map();
    for (const file of files) {
      if (paths.has(file.name)) paths.set(file.name, null);
      else paths.set(file.name, file);
    }
    for (const file of files) {
      if (paths.get(file.name) !== file) continue;
      const original = file.name.replace(/(?:_old|\.old|\.bak)$/i, '');
      if (original === file.name || !original) continue;
      const a = paths.get(original);
      if (!a || !a.info || !file.info || a.info.game !== file.info.game) continue;
      if (a.info.identity && file.info.identity && a.info.identity !== file.info.identity) continue;
      list.push({ current: a, backup: file });
    }
    return list;
  }
  return { preview, backups };
});
