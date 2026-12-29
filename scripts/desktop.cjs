'use strict';
// Self-contained build. Set GOOS and GOARCH to cross-compile for a different platform.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const windows = process.env.GOOS ? process.env.GOOS === 'windows' : process.platform === 'win32';
const target = path.join('dist', 'SlotTrail' + (windows ? '.exe' : ''));
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
execFileSync('go', ['build', '-trimpath', '-buildvcs=false', '-ldflags=-s -w', '-o', target, '.'], {
  cwd: root,
  env: { ...process.env, CGO_ENABLED: '0' },
  stdio: 'inherit',
});
console.log('Built ' + target);
