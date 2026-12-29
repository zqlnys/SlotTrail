'use strict';
// This builds a portable, offline copy. Never interpolate input from a user here.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').trimEnd();
const result = read('index.html')
  .replace(/<link rel="stylesheet" href="(src\/[\w.-]+\.css)"\s*\/?>/g, (_, file) =>
    file === 'src/library.css' ? '' : '<style>\n' + read(file) + '\n</style>'
  )
  .replace(/<script src="(src\/[\w.-]+\.js)"><\/script>/g, (_, file) => {
    if (['src/library.js', 'src/inspector.js', 'src/games.js'].includes(file)) return '';
    const src = read(file);
    if (/<\/script/i.test(src)) throw new Error('Unexpected script boundary in ' + file);
    return (
      ([
        'src/formats.js',
        'src/logs.js',
        'src/impact.js',
        'src/cache.js',
        'src/rescue.js',
        'src/core.js',
      ].includes(file)
        ? '<script data-reader>'
        : '<script>') +
      '\n' +
      src +
      '\n</script>'
    );
  });
if (/(?:href|src)="src\//.test(result)) throw new Error('Unbundled resource');
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist', 'SlotTrail.html'), result + '\n');
console.log('Built dist/SlotTrail.html · ' + Buffer.byteLength(result) + ' bytes');
