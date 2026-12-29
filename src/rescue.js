/* Build an uncompressed ZIP of two explicitly chosen save files in memory.
 * No log, cache, folder path or profile metadata is copied to the archive. */
(function (root, create) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = create();
  else root.SlotRescue = create();
})(globalThis, function () {
  'use strict';
  const encoder = new TextEncoder();
  const table = Uint32Array.from({ length: 256 }, (_, x) => {
    for (let i = 0; i < 8; i++) x = x & 1 ? 0xedb88320 ^ (x >>> 1) : x >>> 1;
    return x >>> 0;
  });
  function crc32(data) {
    let value = 0xffffffff;
    for (let i = 0; i < data.length; i++) value = table[(value ^ data[i]) & 255] ^ (value >>> 8);
    return (value ^ 0xffffffff) >>> 0;
  }
  function safeName(name) {
    const v = name.split(/[\\/]/).pop();
    return !v ||
      encoder.encode(v).length > 220 ||
      /[\x00-\x1f\x7f<>:"|?*\u200b-\u200f\u202a-\u202e\u2066-\u2069]/.test(v) ||
      /^(?:\.|con(?:\.|$)|aux(?:\.|$)|prn(?:\.|$)|nul(?:\.|$)|(?:com|lpt)\d(?:\.|$))/i.test(v) ||
      /[. ]$/.test(v)
      ? 'save.bin'
      : v;
  }
  function zip(entries) {
    const payload = [],
      index = [];
    let offset = 0,
      total = 0;
    for (const { name, bytes } of entries) {
      const key = encoder.encode(name),
        crc = crc32(bytes);
      const common = new Uint8Array(26),
        c = new DataView(common.buffer);
      c.setUint16(0, 20, true);
      c.setUint16(2, 0x800, true);
      c.setUint16(8, 33, true); // 1980-01-01, avoid leaking filesystem times.
      c.setUint32(10, crc, true);
      c.setUint32(14, bytes.length, true);
      c.setUint32(18, bytes.length, true);
      c.setUint16(22, key.length, true);
      const head = new Uint8Array(30);
      new DataView(head.buffer).setUint32(0, 0x04034b50, true);
      head.set(common, 4);
      const record = new Uint8Array(46),
        r = new DataView(record.buffer);
      r.setUint32(0, 0x02014b50, true);
      r.setUint16(4, 20, true);
      record.set(common, 6);
      r.setUint32(42, offset, true);
      payload.push(head, key, bytes);
      index.push(record, key);
      offset += 30 + key.length + bytes.length;
      total += 46 + key.length;
    }
    const end = new Uint8Array(22),
      e = new DataView(end.buffer);
    e.setUint32(0, 0x06054b50, true);
    e.setUint16(8, entries.length, true);
    e.setUint16(10, entries.length, true);
    e.setUint32(12, total, true);
    e.setUint32(16, offset, true);
    return new Blob([...payload, ...index, end], { type: 'application/zip' });
  }
  async function build(records) {
    if (records.length !== 2) throw new Error('rescue-missing');
    const entries = [],
      lines = [];
    for (const [i, record] of records.entries()) {
      if (!record?.file || !record.digest || record.file.size > 96 * 1024 * 1024)
        throw new Error('rescue-missing');
      const bytes =
        record.file.bytes instanceof Uint8Array
          ? record.file.bytes
          : new Uint8Array(await record.file.arrayBuffer());
      if (bytes.byteLength > 96 * 1024 * 1024) throw new Error('rescue-missing');
      const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
      const digest = Array.from(hash, (n) => n.toString(16).padStart(2, '0')).join('');
      if (digest !== record.digest) throw new Error('rescue-changed');
      const name = (i === 0 ? 'A/' : 'B/') + safeName(record.name);
      entries.push({ name, bytes });
      lines.push(digest + '  ' + name);
    }
    entries.push({ name: 'SHA256SUMS.txt', bytes: encoder.encode(lines.join('\n') + '\n') });
    return zip(entries);
  }
  return { build };
});
