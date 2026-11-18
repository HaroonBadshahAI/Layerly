import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildFrameTransformSignature,
  chunkArray,
  computeCompositionSegments,
  computeExportEtaAndRate,
  computeExportPercent,
  computeGifFramePlan,
  computePipelinePercent,
  computeStreamingPipelinePercent,
  createExportPauseController,
  dataUrlToUint8Array,
  formatElapsedTime,
  formatExportLogEntry,
  packBinaryFrameBatch,
  parseFfmpegProgressEnd,
  parseFfmpegProgressFrame,
  readJsHeapMemoryMb,
  shouldPauseForServerBackpressure,
  unpackBinaryFrameBatch,
} from './videoExportHelpers';

test('chunkArray splits frame arrays into bounded upload batches', () => {
  const items = Array.from({ length: 25 }, (_, i) => i);
  const chunks = chunkArray(items, 10);
  assert.equal(chunks.length, 3);
  assert.deepEqual(chunks[0], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.deepEqual(chunks[1], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  assert.deepEqual(chunks[2], [20, 21, 22, 23, 24]);
});

test('computeCompositionSegments divides short and high-frame-count timelines into contiguous non-overlapping segments', () => {
  assert.deepEqual(computeCompositionSegments(0), []);

  const segSingle = computeCompositionSegments(1);
  assert.equal(segSingle.length, 1);
  assert.deepEqual(segSingle[0], {
    segmentIndex: 0,
    segmentNumber: 1,
    totalSegments: 1,
    startIndex: 0,
    endIndex: 1,
    frameCount: 1,
  });

  const seg60 = computeCompositionSegments(60);
  assert.equal(seg60.length, 3);
  assert.equal(seg60.reduce((sum, s) => sum + s.frameCount, 0), 60);

  const seg120 = computeCompositionSegments(120);
  assert.equal(seg120.length, 3);
  assert.equal(seg120[0].startIndex, 0);
  assert.equal(seg120[0].endIndex, 40);
  assert.equal(seg120[1].startIndex, 40);
  assert.equal(seg120[1].endIndex, 80);
  assert.equal(seg120[2].startIndex, 80);
  assert.equal(seg120[2].endIndex, 120);

  const segLong = computeCompositionSegments(1800);
  assert.equal(segLong.length, 30);
  assert.equal(segLong[0].frameCount, 60);
  assert.equal(segLong[29].endIndex, 1800);
  for (let i = 1; i < segLong.length; i++) {
    assert.equal(segLong[i].startIndex, segLong[i - 1].endIndex);
    assert.equal(segLong[i].segmentNumber, i + 1);
    assert.equal(segLong[i].totalSegments, 30);
  }
});

test('shouldPauseForServerBackpressure triggers only when server queue exceeds 2 segments', () => {
  assert.equal(shouldPauseForServerBackpressure(0, 60), false);
  assert.equal(shouldPauseForServerBackpressure(120, 60), false);
  assert.equal(shouldPauseForServerBackpressure(121, 60), true);
  assert.equal(shouldPauseForServerBackpressure(29, 10), false);
  assert.equal(shouldPauseForServerBackpressure(31, 10), true);
});

test('createExportPauseController coordinates pause, resume, elapsed pause tracking, and abort cleanly', async () => {
  let clock = 1000;
  const ctrl = createExportPauseController(() => clock);
  assert.equal(ctrl.isPaused(), false);
  assert.equal(await ctrl.waitIfPaused(), 0);

  ctrl.pause();
  assert.equal(ctrl.isPaused(), true);

  let resolved = false;
  const waitPromise = ctrl.waitIfPaused().then((ms) => {
    resolved = true;
    return ms;
  });

  await Promise.resolve();
  assert.equal(resolved, false);

  clock = 3500;
  assert.equal(ctrl.getTotalPausedMs(), 2500);
  ctrl.resume();
  const pausedDelta = await waitPromise;
  assert.equal(resolved, true);
  assert.equal(pausedDelta, 2500);
  assert.equal(ctrl.isPaused(), false);
  assert.equal(ctrl.getTotalPausedMs(), 2500);

  // Abort wakes waitIfPaused immediately
  ctrl.pause();
  const abortCtrl = new AbortController();
  const abortWait = ctrl.waitIfPaused(abortCtrl.signal);
  clock = 4100;
  abortCtrl.abort(new DOMException('Cancelled', 'AbortError'));
  const abortedDelta = await abortWait;
  assert.equal(abortedDelta, 600);
});

test('packBinaryFrameBatch and unpackBinaryFrameBatch round-trip indexed and 0-byte repeat frame buffers accurately', () => {
  const f0 = new Uint8Array([1, 2, 3, 4, 5]);
  const f1Repeat = new Uint8Array(0);
  const f2 = new Uint8Array([255, 216, 255, 224]);
  const packed = packBinaryFrameBatch([
    { index: 12, bytes: f0 },
    { index: 13, bytes: f1Repeat },
    { index: 14, bytes: f2 },
  ]);
  const unpacked = unpackBinaryFrameBatch(packed);
  assert.equal(unpacked.length, 3);
  assert.equal(unpacked[0].index, 12);
  assert.deepEqual(Array.from(unpacked[0].bytes), [1, 2, 3, 4, 5]);
  assert.equal(unpacked[1].index, 13);
  assert.equal(unpacked[1].bytes.byteLength, 0);
  assert.equal(unpacked[2].index, 14);
  assert.deepEqual(Array.from(unpacked[2].bytes), [255, 216, 255, 224]);
});

test('dataUrlToUint8Array decodes base64 data URLs cleanly', () => {
  const decoded = dataUrlToUint8Array('data:image/jpeg;base64,SGVsbG8=');
  assert.equal(Buffer.from(decoded).toString('utf8'), 'Hello');
});

test('buildFrameTransformSignature detects identical settled frames while catching subtle movement', () => {
  const sigA = buildFrameTransformSignature([
    {
      layerId: 'l1',
      opacity: 1,
      translateX: 0,
      translateY: 0,
      scaleX: 1,
      scaleY: 1,
      rotateDeg: 0,
      blurPx: 0,
    },
    {
      layerId: 'l2',
      opacity: 0.001, // effectively invisible, ignored
      translateX: 12,
      translateY: 4,
      scaleX: 0.5,
      scaleY: 0.5,
      rotateDeg: 10,
      blurPx: 2,
    },
  ]);
  const sigB = buildFrameTransformSignature([
    {
      layerId: 'l1',
      opacity: 1,
      translateX: 0,
      translateY: 0,
      scaleX: 1,
      scaleY: 1,
      rotateDeg: 0,
      blurPx: 0,
    },
    {
      layerId: 'l2',
      opacity: 0.002,
      translateX: 99,
      translateY: 99,
      scaleX: 1,
      scaleY: 1,
      rotateDeg: 45,
      blurPx: 5,
    },
  ]);
  const sigMoved = buildFrameTransformSignature([
    {
      layerId: 'l1',
      opacity: 1,
      translateX: 0.5,
      translateY: 0,
      scaleX: 1,
      scaleY: 1,
      rotateDeg: 0,
      blurPx: 0,
    },
  ]);
  assert.equal(sigA, sigB);
  assert.notEqual(sigA, sigMoved);
});

test('computeGifFramePlan downsamples high-fps timelines to 15fps efficiently', () => {
  const plan30 = computeGifFramePlan(120, 30, 15);
  assert.equal(plan30.gifFps, 15);
  assert.equal(plan30.sourceFrameIndices.length, 60);
  assert.equal(plan30.sourceFrameIndices[0], 0);
  assert.equal(plan30.sourceFrameIndices[59], 119);

  const plan60 = computeGifFramePlan(240, 60, 15);
  assert.equal(plan60.gifFps, 15);
  assert.equal(plan60.sourceFrameIndices.length, 60);
  assert.equal(plan60.sourceFrameIndices[59], 239);
});

test('computeExportEtaAndRate calculates real throughput and formatted ETA', () => {
  const initial = computeExportEtaAndRate({ completedUnits: 1, totalUnits: 120, elapsedMs: 100 });
  assert.equal(initial.etaMs, null);
  const steady = computeExportEtaAndRate({ completedUnits: 60, totalUnits: 120, elapsedMs: 2000 });
  assert.equal(steady.unitsPerSec, 30);
  assert.equal(steady.etaMs, 2000);
  assert.equal(steady.etaLabel, '~2.0s left');
});

test('computeStreamingPipelinePercent smoothly combines concurrent rendering and encoding progress', () => {
  const start = computeStreamingPipelinePercent({ renderedFrames: 0, encodedFrames: 0, totalFrames: 120 });
  const mid = computeStreamingPipelinePercent({ renderedFrames: 60, encodedFrames: 30, totalFrames: 120 });
  const nearlyDone = computeStreamingPipelinePercent({ renderedFrames: 120, encodedFrames: 118, totalFrames: 120 });
  const meta = computeStreamingPipelinePercent({
    renderedFrames: 120,
    encodedFrames: 120,
    totalFrames: 120,
    serverPhase: 'metadata',
  });
  assert.equal(start, 4);
  assert.ok(mid > start && mid < nearlyDone);
  assert.ok(nearlyDone <= 95);
  assert.equal(meta, 96);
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
