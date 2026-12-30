import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateRawSync } from 'node:zlib';
import { buildZip } from './zip.mjs';

test('buildZip records local packing time in both ZIP headers', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 30, 14, 37, 7) });
  const zip = buildZip([{ name: 'board.csv', data: Buffer.from('parts') }]);
  const central = zip.readUInt32LE(zip.length - 22 + 16);
  for (const offset of [10, central + 12]) {
    const time = zip.readUInt16LE(offset);
    const date = zip.readUInt16LE(offset + 2);
    assert.deepEqual([1980 + (date >> 9), (date >> 5) & 15, date & 31], [2026, 12, 30]);
    assert.deepEqual([time >> 11, (time >> 5) & 63, (time & 31) * 2], [14, 37, 6]);
  }
});

test('buildZip deflates compressible data and round-trips', () => {
  const data = Buffer.from('solid model — '.repeat(500), 'utf8');
  const zip = buildZip([{ name: 'physiclaw_assembly_3d.step', data }]);

  // Local file header + End of central directory signatures.
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  assert.ok(zip.includes(Buffer.from('physiclaw_assembly_3d.step')));

  assert.equal(zip.readUInt16LE(8), 8); // method: deflate (compressible)
  const nameLen = zip.readUInt16LE(26);
  const compLen = zip.readUInt32LE(18);
  const start = 30 + nameLen;
  assert.deepEqual(inflateRawSync(zip.subarray(start, start + compLen)), data);
});

test('buildZip stores (no deflate) when compression would not shrink', () => {
  // High-entropy bytes (xorshift32) don't compress — should be stored verbatim.
  let x = 0x9e3779b9;
  const data = Buffer.alloc(4096);
  for (let i = 0; i < data.length; i++) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >> 17;
    x ^= x << 5;
    x >>>= 0;
    data[i] = x & 0xff;
  }
  const zip = buildZip([{ name: 'noise.bin', data }]);

  const nameLen = zip.readUInt16LE(26);
  const compLen = zip.readUInt32LE(18);
  const start = 30 + nameLen;
  assert.equal(zip.readUInt16LE(8), 0); // method: stored
  assert.equal(compLen, data.length); // not compressed
  assert.deepEqual(zip.subarray(start, start + compLen), data);
});

test('buildZip writes multiple entries', () => {
  const zip = buildZip([
    { name: 'full/gallery_01.webp', data: Buffer.from('aaaa') },
    { name: 'thumb/gallery_01.webp', data: Buffer.from('bbbb') },
  ]);
  assert.equal(zip.readUInt16LE(zip.length - 22 + 10), 2); // total entries in EOCD
  assert.ok(zip.includes(Buffer.from('full/gallery_01.webp')));
  assert.ok(zip.includes(Buffer.from('thumb/gallery_01.webp')));
});
