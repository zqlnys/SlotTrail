#!/usr/bin/env node
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const api = require('../src/core.js');
const samples = require('../src/samples.js');
const help = `SlotTrail 0.2.0
  slottrail --demo
  slottrail --a cloud_log.txt [--b cloud_log.txt] [--app 413150] [--file NAME]
  slottrail --save-a COPY --save-b COPY [--keep A|B] [--cache-a VDF] [--cache-b VDF] [--json]
  slottrail --a LOG --b LOG --tz-a 480 --tz-b 0 --json

You may combine a pair of saves with logs. Time offsets are minutes east of UTC.
Only --json emits an anonymized shareable summary. Regular output is local.
Exit 0 = read, 1 = no recognized log events, 2 = invalid arguments or file error.
`;
function usage() {
  throw new Error('usage');
}
function parse(args) {
  const opt = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '-h' || arg === '--help') return { help: true };
    if (arg === '--demo' || arg === '--json') opt[arg.slice(2)] = true;
    else if (/^--(a|b|file|app|tz-a|tz-b|save-a|save-b|cache-a|cache-b|keep)$/.test(arg)) {
      const value = args[++i];
      if (!value || value.startsWith('--')) usage();
      opt[arg.slice(2)] = value;
    } else usage();
  }
  if (opt.app && !/^\d{1,10}$/.test(opt.app)) usage();
  if (opt.keep && !['A', 'B'].includes(opt.keep)) usage();
  if ((opt['cache-a'] || opt['cache-b']) && (!opt['save-a'] || opt.demo)) usage();
  if (opt.keep && !opt.demo && !opt['save-a']) usage();
  if (opt.demo && (opt.a || opt.b || opt['save-a'] || opt['save-b'])) usage();
  if (!opt.demo && !opt.a && !opt.b && !opt['save-a']) usage();
  if (Boolean(opt['save-a']) !== Boolean(opt['save-b'])) usage();
  if (!opt.demo && !opt.a && !opt.b && (opt.app || opt.file || opt['tz-a'] || opt['tz-b'])) usage();
  for (const k of ['tz-a', 'tz-b']) {
    if (opt[k] === undefined) {
      opt[k] = null;
      continue;
    }
    if (!/^-?\d+$/.test(opt[k]) || !api.offsetOk(Number(opt[k]))) usage();
    opt[k] = Number(opt[k]);
  }
  return opt;
}
async function load(file, log = false) {
  const info = await fs.stat(file);
  if (!info.isFile() || info.size > (log ? api.logLimits.bytes : api.limits.single))
    throw new Error('file');
  const bytes = await fs.readFile(file);
  return log
    ? api.parseLog(bytes.toString('utf8'))
    : api.readSave(path.basename(file), bytes, Math.trunc(info.mtimeMs));
}
async function main() {
  const args = parse(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(help);
    return;
  }
  let logs = [null, null],
    caches = [null, null],
    saves = [];
  if (args.demo) {
    logs = samples.logs.map(api.parseLog);
    saves = await Promise.all(samples.saves().map((f) => api.readSave(f.name, f.bytes, f.lastModified)));
    caches = [0, 1].map(() => api.cache.read(samples.cacheText(saves[1])));
  } else {
    for (const [i, key] of ['a', 'b'].entries()) {
      if (args['cache-' + key]) {
        const file = args['cache-' + key];
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > api.cache.limit) throw new Error('cache-invalid');
        caches[i] = api.cache.read(await fs.readFile(file, 'utf8'));
      }
      if (args[key]) logs[i] = await load(args[key], true);
      if (args['save-' + key]) saves[i] = await load(args['save-' + key]);
    }
  }
  const apps = api.apps(logs),
    app = args.app || apps[0]?.app;
  if (args.app && !apps.some((a) => a.app === args.app)) throw new Error('missing-app');
  const analysis = app ? api.analyze(logs, app, args.file || '', [args['tz-a'], args['tz-b']]) : null;
  const pairs = saves.length ? api.pair([saves[0]], [saves[1]]) : [];
  if (args.json) console.log(JSON.stringify(api.anonymousReport(pairs, analysis, !!args.demo), null, 2));
  else {
    if (args.demo) console.log('Synthetic example');
    if (pairs.length) {
      const p = pairs[0];
      console.log(
        'Copies  ' +
          p.status +
          ' · later file time ' +
          (p.newer || '—') +
          ' · higher progress field ' +
          (p.ahead || '—')
      );
      if (p.contradiction) console.log('Warning  The later file has a lower in-game progress field.');
      for (const [i, s] of saves.entries()) {
        const info = s.info;
        console.log(
          (i ? 'B' : 'A') +
            '  ' +
            s.size +
            ' bytes · ' +
            s.digest.slice(0, 12) +
            (info
              ? ' · ' +
                api.games[info.game] +
                ' ' +
                (info.game === 'stardew'
                  ? 'year ' +
                    info.year +
                    ' ' +
                    ['spring', 'summer', 'fall', 'winter'][info.season] +
                    ' ' +
                    info.day
                  : info.ticks + ' ticks')
              : '')
        );
      }
      for (const keep of args.keep ? [args.keep] : ['A', 'B']) {
        const view = api.preview(p, keep);
        if (view.state !== 'ready') break;
        console.log(
          'Keep ' +
            keep +
            '  ' +
            view.losses.length +
            ' lower or missing, ' +
            view.gains.length +
            ' higher or new'
        );
        for (const c of view.losses.slice(0, 20))
          console.log('  - ' + c.key + (c.entry ? ' / ' + c.entry : '') + '  ' + c.from + ' -> ' + c.to);
        if (view.losses.length > 20) console.log('  ... showing the first 20 decreases');
      }
      for (const [i, c] of caches.entries())
        if (c) {
          const evidence = api.cache.match(c, p, i);
          console.log(
            'Device ' + (i ? 'B' : 'A') + ' local Steam cache  ' + (evidence.who || evidence.status)
          );
        }
      if (p.confidence !== 'shared-id')
        console.log('Verify that both copies belong to the same playthrough.');
    }
    if (analysis) {
      console.log(
        'Available AppIDs  ' + apps.map((a) => a.app).join(', ') + ' · selected ' + analysis.app
      );
      if (analysis.collision) console.log('Multiple paths have this filename. Use a full path.');
      if (analysis.two && !analysis.aligned)
        console.log('Device clocks are not aligned. Showing each device separately.');
      for (const e of analysis.timeline.slice(0, 80)) {
        const time = analysis.aligned ? new Date(e.utc).toISOString() : e.stamp;
        console.log(
          (e.device ? 'B' : 'A') +
            ' ' +
            time +
            ' L' +
            e.line +
            (e.end !== e.line ? '-' + e.end : '') +
            '  ' +
            e.kind +
            '  ' +
            e.file
        );
      }
      if (!analysis.timeline.length) console.log('No matching receipts for that filename.');
      if (analysis.timeline.length > 80)
        console.log('Showing 80 of ' + analysis.timeline.length + ' events.');
    }
    if (logs.some(Boolean) && !apps.length) console.log('No supported Steam Cloud events recognized.');
    console.log('Back up both copies independently. These results do not identify a safe overwrite.');
  }
  process.exitCode = logs.some(Boolean) && !apps.length ? 1 : 0;
}
main().catch((e) => {
  process.stderr.write(
    e.message === 'usage'
      ? help
      : e.message === 'missing-app'
        ? 'AppID not found in these logs.\n'
        : 'Read failed. Check the file and input limits.\n'
  );
  process.exitCode = 2;
});
