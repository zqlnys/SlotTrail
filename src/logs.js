/* Steam Cloud evidence reader. A request, a per-file receipt and a batch
 * completion are deliberately separate events. Unknown lines stay unknown. */
(function (root, create) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = create();
  else root.SlotLogs = create();
})(globalThis, function () {
  'use strict';
  const limits = Object.freeze({ bytes: 16 * 1024 * 1024, events: 60000, maxLine: 8192 });
  const alerts = new Set([
    'conflict',
    'upload-failed',
    'download-failed',
    'sync-failed',
    'corrupt',
    'forget-ok',
    'delete-ok',
    'delete-request',
    'forget-request',
  ]);
  const receipts = new Set(['upload-ok', 'download-ok', 'forget-ok', 'delete-ok']);
  const basename = (p) =>
    String(p || '')
      .split(/[\\/]/)
      .pop();
  const cleanFile = (f) =>
    (f || '')
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2')
      .replace(/\\/g, '/')
      .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '�')
      .slice(0, 1024);
  function event(message) {
    let m;
    if ((m = message.match(/^(?:UGC\s+)?(Upload|Download|Forget|Delete) OK for file\s+(.+)$/i)))
      return {
        kind: m[1].toLowerCase() + '-ok',
        file: cleanFile(m[2]),
        variant: /^UGC/i.test(message) ? 'ugc' : 'plain',
      };
    if ((m = message.match(/^Sync conflict for file\s+(.+)$/i)))
      return { kind: 'conflict', file: cleanFile(m[1]), variant: 'plain' };
    if (
      (m = message.match(
        /^(.{1,1024}?) has (?:local|remote) changes but mismatch - creating a conflict\b/i
      ))
    )
      return { kind: 'conflict', file: cleanFile(m[1]), variant: 'mismatch' };
    if ((m = message.match(/^Download (?:Corrupted|unrecoverable|corrupt).*?\bfor file\s+(.+)$/i)))
      return { kind: 'corrupt', file: cleanFile(m[1]) };
    if (
      (m = message.match(
        /^(?:(?:HTTP|UGC)\s+)?(upload|download) (?:error|failed|failure)(?:\s+for (?:UGC )?file\s+(.+))?/i
      ))
    )
      return { kind: m[1].toLowerCase() + '-failed', file: cleanFile(m[2]) };
    if ((m = message.match(/^Failed to (upload|download) (?:file )?(.+)/i)))
      return { kind: m[1].toLowerCase() + '-failed', file: cleanFile(m[2]) };
    if ((m = message.match(/^Need to (upload|download|forget|delete) file (.+)$/i)))
      return { kind: m[1].toLowerCase() + '-request', file: cleanFile(m[2]) };
    if ((m = message.match(/^HTTP (upload|download) for (?:UGC )?file (['"])(.*?)\2(?:\s|$)/i)))
      return { kind: m[1].toLowerCase() + '-request', file: cleanFile(m[3]) };
    if ((m = message.match(/^(upload|download) complete,\s*result\s+(\S+)/i)))
      return { kind: m[1].toLowerCase() + (m[2].toUpperCase() === 'OK' ? '-batch' : '-failed') };
    if (/^Starting sync\b/i.test(message)) return { kind: 'start' };
    if (/^Successfully synced to ChangeNumber\b/i.test(message)) return { kind: 'synced' };
    if (/^(?:Sync failed|Failed to sync|Could not sync|Unable to sync|Sync error)\b/i.test(message))
      return { kind: 'sync-failed' };
    if (/^Sync conflict\b/i.test(message)) return { kind: 'conflict' };
    return null;
  }
  function parseLog(text) {
    if (
      typeof text !== 'string' ||
      text.length > limits.bytes ||
      new TextEncoder().encode(text).length > limits.bytes
    )
      throw new Error('log-limit');
    let offset = 0,
      lines = 0,
      unread = 0,
      unmatched = 0,
      duplicate = 0;
    const events = [],
      last = new Map();
    while (offset < text.length) {
      const next = text.indexOf('\n', offset),
        end = next < 0 ? text.length : next;
      const line = text.slice(offset, end).trim();
      lines++;
      offset = end + 1;
      if (!line) continue;
      if (line.length > limits.maxLine) {
        unread++;
        continue;
      }
      const m = line.match(
        /^\[(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.\d+)?\]\s*\[AppID\s*:?\s*(\d{1,10})\]\s*(.*)$/i
      );
      if (!m) {
        unread++;
        continue;
      }
      const stamp = m[1] + ' ' + m[2],
        time = Date.parse(m[1] + 'T' + m[2] + 'Z');
      if (
        !Number.isFinite(time) ||
        new Date(time).toISOString().slice(0, 19) !== stamp.replace(' ', 'T')
      ) {
        unread++;
        continue;
      }
      const ev = event(m[4]);
      if (!ev) {
        unmatched++;
        continue;
      }
      const app = m[3],
        file = ev.file || '',
        key = app + '\u0000' + ev.kind + '\u0000' + file;
      if (ev.variant) {
        const prev = last.get(key);
        if (
          prev &&
          prev.stamp === stamp &&
          prev.variant &&
          ev.variant !== prev.variant &&
          lines - prev.line <= 4
        ) {
          prev.end = lines;
          prev.variant = '';
          duplicate++;
          continue;
        }
      }
      if (events.length >= limits.events) throw new Error('log-limit');
      const value = {
        app,
        stamp,
        time,
        kind: ev.kind,
        file,
        line: lines,
        end: lines,
        variant: ev.variant || '',
      };
      events.push(value);
      if (ev.variant) last.set(key, value);
    }
    return { events, lines, unread, unmatched, duplicate };
  }
  function apps(logs) {
    const result = new Map();
    for (const log of logs)
      for (const event of log?.events || []) {
        const item = result.get(event.app) || { app: event.app, events: 0, alerts: 0 };
        item.events++;
        if (alerts.has(event.kind)) item.alerts++;
        result.set(event.app, item);
      }
    return [...result.values()].sort(
      (a, b) => b.alerts - a.alerts || b.events - a.events || Number(a.app) - Number(b.app)
    );
  }
  function offsetOk(v) {
    return Number.isInteger(v) && v >= -720 && v <= 840 && v % 15 === 0;
  }
  function analyze(logs, app, focus = '', offsets = [null, null]) {
    const all = logs.map((log, device) =>
      (log?.events || [])
        .filter((e) => e.app === String(app))
        .map((e) => ({
          ...e,
          device,
          utc: offsetOk(offsets[device]) ? e.time - offsets[device] * 60000 : null,
        }))
    );
    const two = all.filter((xs) => xs.length).length === 2,
      aligned = two && offsetOk(offsets[0]) && offsetOk(offsets[1]);
    const files = [
      ...new Set(
        all
          .flat()
          .map((e) => e.file)
          .filter(Boolean)
      ),
    ];
    const query = cleanFile(focus);
    const matches = !query
      ? files
      : query.includes('/')
        ? files.filter((f) => f === query)
        : files.filter((f) => basename(f) === query);
    const collision = !!query && matches.length > 1;
    const matchSet = new Set(matches);
    const sides = all.map((xs, device) => {
      const selected = xs.filter((e) => !query || matchSet.has(e.file));
      const counts = Object.create(null);
      for (const e of selected) counts[e.kind] = (counts[e.kind] || 0) + 1;
      return {
        device,
        events: selected,
        counts,
        upload: selected.findLast((e) => e.kind === 'upload-ok') || null,
        download: selected.findLast((e) => e.kind === 'download-ok') || null,
        otherUpload: query
          ? xs.findLast((e) => e.kind === 'upload-ok' && !matchSet.has(e.file)) || null
          : null,
        alert: selected.findLast((e) => alerts.has(e.kind)) || null,
        batchAlerts: query ? xs.filter((e) => !e.file && alerts.has(e.kind)).length : 0,
      };
    });
    const timeline = sides.flatMap((s) => s.events);
    if (aligned) timeline.sort((a, b) => b.utc - a.utc || a.device - b.device || b.line - a.line);
    else timeline.sort((a, b) => a.device - b.device || b.line - a.line);
    return { app: String(app), files, query, matches, collision, sides, two, aligned, timeline };
  }
  // Export is constructed from a small allow-list. It never serializes a raw event.
  function anonymous(analysis, limit = 500) {
    const aliases = new Map(),
      starts = new Map();
    for (const side of analysis.sides)
      if (side.events.length) starts.set(side.device, side.events[0].time);
    const id = (file) => {
      if (!file) return null;
      if (!aliases.has(file)) aliases.set(file, 'F' + String(aliases.size + 1).padStart(3, '0'));
      return aliases.get(file);
    };
    const rows = analysis.timeline.slice(0, limit).map((e) => ({
      device: e.device ? 'B' : 'A',
      line: e.line,
      through: e.end,
      kind: e.kind,
      file: id(e.file),
      relativeSeconds: Math.round((e.time - starts.get(e.device)) / 1000),
    }));
    return {
      app: /^\d{1,10}$/.test(analysis.app) ? analysis.app : null,
      focused: !!analysis.query,
      ambiguous: analysis.collision,
      aligned: analysis.aligned,
      total: analysis.timeline.length,
      truncated: rows.length < analysis.timeline.length,
      events: rows,
    };
  }
  return { limits, alerts, receipts, basename, parseLog, apps, analyze, anonymous, offsetOk };
});
