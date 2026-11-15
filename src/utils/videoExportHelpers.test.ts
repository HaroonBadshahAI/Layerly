import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkArray,
  computeExportPercent,
  computePipelinePercent,
  formatElapsedTime,
  formatExportLogEntry,
  parseFfmpegProgressEnd,
  parseFfmpegProgressFrame,
  readJsHeapMemoryMb,
} from './videoExportHelpers';

test('chunkArray splits frame arrays into bounded upload batches', () => {
  const items = Array.from({ length: 25 }, (_, i) => i);
  const chunks = chunkArray(items, 10);
  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks[0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(chunks[1], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  assert.deepEqual(chunks[2], [20, 21, 22, 23, 24]);
});

test('parseFfmpegProgressFrame extracts latest frame number and progress=end from ffmpeg -progress output', () => {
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
  assert.equal(parseFfmpegProgressEnd(sample), true);
  assert.equal(parseFfmpegProgressFrame('fps=30.0\nprogress=continue'), null);
  assert.equal(parseFfmpegProgressEnd('fps=30.0\nprogress=continue'), false);
});

test('computeExportPercent monotonically advances upload (76-86%) and encode (86-96%)', () => {
  assert.equal(computeExportPercent('upload', 0, 10), 76);
  assert.equal(computeExportPercent('upload', 5, 10), 81);
  assert.equal(computeExportPercent('upload', 10, 10), 86);
  assert.equal(computeExportPercent('encode', 0, 120), 86);
  assert.equal(computeExportPercent('encode', 60, 120), 91);
  assert.equal(computeExportPercent('encode', 120, 120), 96);
});

test('computePipelinePercent produces smooth non-regressing progress across streaming, palette, encoding, metadata, and download', () => {
  const p0 = computePipelinePercent('preparing', 0, 1);
  const p1 = computePipelinePercent('streaming', 0, 120);
  const p2 = computePipelinePercent('streaming', 60, 120);
  const p3 = computePipelinePercent('streaming', 120, 120);
  const p4 = computePipelinePercent('encoding', 0, 120);
  const p5 = computePipelinePercent('encoding', 60, 120);
  const p6 = computePipelinePercent('encoding', 120, 120);
  const p7 = computePipelinePercent('metadata', 1, 1);
  const p8 = computePipelinePercent('downloading', 1, 1);

  assert.equal(p0, 2);
  assert.equal(p1, 6);
  assert.equal(p2, 43);
  assert.equal(p3, 80);
  assert.equal(p4, 82);
  assert.equal(p5, 88);
  assert.equal(p6, 94);
  assert.equal(p7, 97);
  assert.equal(p8, 100);
});

test('readJsHeapMemoryMb reads performance.memory cleanly and handles missing APIs', () => {
  assert.equal(
    readJsHeapMemoryMb({ memory: { usedJSHeapSize: 44.5 * 1024 * 1024 } }),
    44.5
  );
  assert.equal(readJsHeapMemoryMb({}), null);
  assert.equal(readJsHeapMemoryMb(undefined), null);
});

test('formatElapsedTime and formatExportLogEntry format clean diagnostics', () => {
  assert.equal(formatElapsedTime(850), '0.8s');
  assert.equal(formatElapsedTime(65_000), '1m 05s');
  const log = formatExportLogEntry('RenderFrame', {
    frame: '10/120',
    jsHeapMb: 38.2,
    note: undefined,
    nullField: null,
  });
  assert.equal(log, '[VideoExport] RenderFrame | frame=10/120 jsHeapMb=38.2 nullField=n/a');
});
