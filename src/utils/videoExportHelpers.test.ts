import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkArray,
  computeExportPercent,
  parseFfmpegProgressFrame,
} from './videoExportHelpers';

test('chunkArray splits frame arrays into bounded upload batches', () => {
  const items = Array.from({ length: 25 }, (_, i) => i);
  const chunks = chunkArray(items, 10);
  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks[0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(chunks[1], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  assert.deepEqual(chunks[2], [20, 21, 22, 23, 24]);
});

test('parseFfmpegProgressFrame extracts latest frame number from ffmpeg -progress output', () => {
  const sample = [
    'frame=12',
    'fps=30.0',
    'out_time_ms=400000',
    'progress=continue',
    'frame=48',
    'fps=29.5',
    'progress=end',
  ].join('\n');
  assert.equal(parseFfmpegProgressFrame(sample), 48);
  assert.equal(parseFfmpegProgressFrame('fps=30.0\nprogress=continue'), null);
});

test('computeExportPercent monotonically advances upload (76-86%) and encode (86-96%)', () => {
  assert.equal(computeExportPercent('upload', 0, 10), 76);
  assert.equal(computeExportPercent('upload', 5, 10), 81);
  assert.equal(computeExportPercent('upload', 10, 10), 86);
  assert.equal(computeExportPercent('encode', 0, 120), 86);
  assert.equal(computeExportPercent('encode', 60, 120), 91);
  assert.equal(computeExportPercent('encode', 120, 120), 96);
});
