import test from 'node:test';
import assert from 'node:assert/strict';
import type { ExtractedLayer } from '../types/layers';
import {
  buildBatchZipPlan,
  getLayerCategoryFolder,
  selectAllBatchLayers,
  toggleBatchLayerSelection,
} from './batchExport';

function makeLayer(overrides: Partial<ExtractedLayer> & { id: string; name: string }): ExtractedLayer {
  return {
    category: 'ui-element',
    shape: 'square',
    bbox: { x: 10, y: 20, width: 100, height: 80 },
    zIndex: 1,
    visible: true,
    locked: false,
    blendMode: 'normal',
    confidence: 0.95,
    sourceMethod: 'ai-scan',
    cleanup: {
      tolerance: 20,
      edgeFeather: 1,
      punchInteriorHoles: false,
      preserveEnclosedChildren: true,
      defringe: true,
    },
    motion: {
      preset: 'pop-spring',
      startFrame: 0,
      durationFrames: 30,
      damping: 14,
      stiffness: 135,
    },
    previewDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
    ...overrides,
  };
}

test('toggleBatchLayerSelection and selectAllBatchLayers manage selection cleanly', () => {
  const initial = new Set(['a', 'b']);
  const removed = toggleBatchLayerSelection(initial, 'a');
  assert.deepEqual([...removed], ['b']);
  assert.deepEqual([...initial], ['a', 'b']);

  const added = toggleBatchLayerSelection(removed, 'c');
  assert.deepEqual([...added], ['b', 'c']);

  const all = selectAllBatchLayers([{ id: 'x' }, { id: 'y' }]);
  assert.deepEqual([...all], ['x', 'y']);
});

test('getLayerCategoryFolder organizes categories into readable archive directories', () => {
  assert.equal(getLayerCategoryFolder('ui-element'), 'ui-elements');
  assert.equal(getLayerCategoryFolder('shape'), 'shapes');
  assert.equal(getLayerCategoryFolder('object'), 'objects');
});

test('buildBatchZipPlan orders selected layers by zIndex and builds organized paths + manifest', () => {
  const layers = [
    makeLayer({ id: 'l2', name: 'Hero Avatar', category: 'object', zIndex: 5, blendMode: 'multiply' }),
    makeLayer({ id: 'l1', name: 'CTAButton', category: 'ui-element', zIndex: 2 }),
    makeLayer({ id: 'l3', name: 'Orange Wave', category: 'shape', zIndex: 9 }),
    makeLayer({ id: 'l4', name: 'Hidden Layer', category: 'shape', zIndex: 10, visible: false }),
  ];

  const selected = new Set(['l2', 'l1', 'l4']);
  const plan = buildBatchZipPlan({
    layers,
    selectedIds: selected,
    projectName: 'Google Stitch — Demo',
    organization: 'by-category',
  });

  assert.equal(plan.zipFilename, 'google-stitch-demo-batch-pngs.zip');
  assert.equal(plan.entries.length, 2);
  assert.equal(plan.entries[0].layer.id, 'l1');
  assert.equal(plan.entries[0].archivePath, 'ui-elements/01-ctabutton.png');
  assert.equal(plan.entries[1].layer.id, 'l2');
  assert.equal(plan.entries[1].archivePath, 'objects/02-hero-avatar.png');

  const manifest = JSON.parse(plan.manifestJson) as {
    exportedCount: number;
    assets: Array<{ id: string; blendMode: string; file: string }>;
  };
  assert.equal(manifest.exportedCount, 2);
  assert.equal(manifest.assets[1].blendMode, 'multiply');
  assert.equal(manifest.assets[1].file, 'objects/02-hero-avatar.png');
});

test('buildBatchZipPlan supports flat pngs folder organization', () => {
  const layers = [
    makeLayer({ id: 'l1', name: 'Badge', category: 'ui-element', zIndex: 1 }),
  ];
  const plan = buildBatchZipPlan({
    layers,
    selectedIds: new Set(['l1']),
    projectName: 'Scene',
    organization: 'flat',
  });
  assert.equal(plan.entries[0].archivePath, 'pngs/01-badge.png');
});
