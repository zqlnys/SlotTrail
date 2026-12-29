/* Steam's local remotecache.vdf is historical metadata, never a live cloud query. */
(function (root, create) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = create();
  else root.SlotCache = create();
})(globalThis, function () {
  'use strict';
  const limit = 4 << 20;
  function invalid() {
    throw new Error('cache-invalid');
  }
  function read(text) {
    if (typeof text !== 'string' || text.length > limit || text.includes('\0')) invalid();
    let pos = 0,
      tokens = 0;
    function next() {
      if (++tokens > 350000) invalid();
      for (;;) {
        while (pos < text.length && /\s/.test(text[pos])) pos++;
        if (!text.startsWith('//', pos)) break;
        const end = text.indexOf('\n', pos);
        pos = end < 0 ? text.length : end + 1;
      }
      if (pos >= text.length) return null;
      const c = text[pos++];
      if (c === '{' || c === '}') return c;
      if (c !== '"') invalid();
      let out = '';
      while (pos < text.length) {
        const ch = text[pos++];
        if (ch === '"') return { value: out };
        if (ch === '\n' || ch === '\r' || out.length >= 2048) invalid();
        if (ch === '\\' && (text[pos] === '\\' || text[pos] === '"')) out += text[pos++];
        else out += ch;
      }
      invalid();
    }
    function scalar(token) {
      if (token == null || typeof token !== 'object') invalid();
      return token.value;
    }
    const app = scalar(next());
    if (!/^[1-9]\d{0,9}$/.test(app) || next() !== '{') invalid();
    const entries = [];
    for (let k = next(); k !== '}'; k = next()) {
      const name = scalar(k);
      const item = next();
      if (item !== '{') {
        scalar(item);
        continue;
      }
      if (entries.length >= 20000) invalid();
      const props = new Map();
      for (let field = next(); field !== '}'; field = next()) {
        const key = scalar(field).toLowerCase(),
          value = scalar(next());
        if (props.has(key) || props.size >= 64) invalid();
        props.set(key, value);
      }
      const path = name.replace(/\\/g, '/').replace(/^\.\/+/, '');
      if (
        !path ||
        path.split('/').some((x) => !x || x === '.' || x === '..') ||
        /[\x00-\x1f\x7f\u202a-\u202e]/.test(path)
      )
        continue;
      const hash = props.get('sha') || '',
        size = props.get('size') || '';
      const stamp = props.get('remotetime') || '';
      entries.push({
        name: path,
        size: /^\d{1,15}$/.test(size) ? Number(size) : null,
        sha: /^[a-f0-9]{40}$/i.test(hash) && !/^0+$/.test(hash) ? hash.toLowerCase() : '',
        time: /^[1-9]\d{0,10}$/.test(stamp) ? Number(stamp) * 1000 : null,
      });
    }
    if (next() !== null || entries.length === 0) invalid();
    return { app, entries };
  }
  const base = (path) => path.split('/').pop();
  function lookup(names, path) {
    const exact = names.filter((v) => v === path);
    const matches = exact.length ? exact : names.filter((v) => base(v) === base(path));
    if (matches.length !== 1) return { status: matches.length ? 'ambiguous' : 'missing' };
    return { status: exact.length ? 'path' : 'basename', name: matches[0] };
  }
  function match(cache, pair, index = 0) {
    const file = index === 0 ? pair?.a : pair?.b;
    if (!cache || !file) return { status: 'missing' };
    if (file.info?.app && file.info.app !== cache.app) return { status: 'other-app' };
    const pick = lookup(
      cache.entries.map((v) => v.name),
      file.name
    );
    if (!pick.name) return pick;
    const row = cache.entries.find((v) => v.name === pick.name);
    if (!row.sha || row.size === null || !file.steamSHA) return { status: 'no-hash' };
    const candidates = [pair.a, pair.b];
    const hits = candidates
      .map((v, i) => (v && v.size === row.size && v.steamSHA === row.sha ? (i === 0 ? 'A' : 'B') : null))
      .filter(Boolean);
    return { status: 'matched', via: pick.status, who: hits.join('') || 'neither', time: row.time };
  }
  // Preserve file order, and distinguish requests from receipts and unresolved errors.
  function logEvidence(log, file) {
    const app = file?.info?.app;
    if (!log || !app) return { status: 'missing' };
    const events = log.events.filter((e) => e.app === app && e.file);
    const pick = lookup([...new Set(events.map((e) => e.file))], file.name);
    if (!pick.name) return pick;
    const xs = events.filter((e) => e.file === pick.name);
    const last = xs.at(-1);
    const alert = xs.findLast((e) =>
      ['conflict', 'corrupt', 'upload-failed', 'download-failed'].includes(e.kind)
    );
    const ok = xs.findLast((e) => e.kind === 'upload-ok' || e.kind === 'download-ok');
    return {
      status: 'events',
      via: pick.status,
      kind: last.kind,
      line: last.line,
      receipts: xs.filter((e) => e.kind === 'upload-ok' || e.kind === 'download-ok').length,
      risk: !!alert && (!ok || alert.line > ok.line),
      recent: xs.slice(-4).map(({ kind, line, stamp }) => ({ kind, line, stamp })),
    };
  }
  return { limit, read, match, logEvidence };
});
