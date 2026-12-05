import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMergedLayerRecord,
  duplicateLayerRecord,
  filterLayersByName,
  reorderLayersByDrop,
} from './layerOps';
import { createMaskRegionFromFullMask, decodeMaskRegionIntoBox } from './layerMasks';
import type { PersistedLayer } from '../types/layers';

function makeSampleLayer(
  id: string,
  name: string,
  bbox: { x: number; y: number; width: number; height: number },
  zIndex: number
): PersistedLayer {
  return {
    id,
    name,
    category: 'ui-element',
    shape: 'rectangle',
    bbox,
    zIndex,
    visible: true,
    locked: true,
    confidence: 0.95,
    sourceMethod: 'smart-select',
    cleanup: {
      tolerance: 24,
      edgeFeather: 1,
      punchInteriorHoles: false,
      preserveEnclosedChildren: true,
      defringe: true,
    },
    motion: {
      preset: 'pop-spring',
      startFrame: 6,
      durationFrames: 30,
      damping: 14,
      stiffness: 135,
    },
  };
}

test('duplicateLayerRecord deep clones masks, resets lock/parentBase, and preserves source-aligned bbox', () => {
  const w = 40;
  const h = 40;
  const full = new Uint8Array(w * h);
  for (let y = 10; y < 20; y++) {
    for (let x = 10; x < 20; x++) {
      full[y * w + x] = 1;
    }
  }
  const maskRegion = createMaskRegionFromFullMask(full, w, h)!;
  const orig = makeSampleLayer('layer-a', 'Hero Card', maskRegion.bbox, 2);
  orig.isParentBase = true;
  orig.selectionMask = maskRegion;

  const copy = duplicateLayerRecord(orig, 'layer-b', 5);
  assert.equal(copy.id, 'layer-b');
  assert.equal(copy.name, 'Hero Card Copy');
  assert.equal(copy.zIndex, 5);
  assert.equal(copy.locked, false);
  assert.equal(copy.isParentBase, false);
  assert.deepEqual(copy.bbox, orig.bbox);
  assert.deepEqual(copy.selectionMask, orig.selectionMask);

  // Mutating copy masks/cleanup must not mutate original
  copy.bbox.x = 999;
  copy.cleanup.edgeFeather = 3;
  copy.selectionMask!.rle[0] = 999;
  assert.equal(orig.bbox.x, 10);
  assert.equal(orig.cleanup.edgeFeather, 1);
  assert.notEqual(orig.selectionMask!.rle[0], 999);
});

test('buildMergedLayerRecord combines 2+ layers masks into union bbox and merged selectionMask', () => {
  const layerA = makeSampleLayer('l1', 'Badge A', { x: 10, y: 10, width: 20, height: 20 }, 1);
  const layerB = makeSampleLayer('l2', 'Badge B', { x: 40, y: 20, width: 30, height: 25 }, 3);

  const maskFullA = new Uint8Array(100 * 100);
  for (let y = 10; y < 30; y++) {
    for (let x = 10; x < 30; x++) maskFullA[y * 100 + x] = 1;
  }
  const maskFullB = new Uint8Array(100 * 100);
  for (let y = 20; y < 45; y++) {
    for (let x = 40; x < 70; x++) maskFullB[y * 100 + x] = 1;
  }
  const regA = createMaskRegionFromFullMask(maskFullA, 100, 100)!;
  const regB = createMaskRegionFromFullMask(maskFullB, 100, 100)!;

  const merged = buildMergedLayerRecord({
    layersToMerge: [layerA, layerB],
    layerOpaqueMasks: [
      { layer: layerA, mask: regA },
      { layer: layerB, mask: regB },
    ],
    newId: 'merged-1',
  });

  assert.ok(merged);
  assert.equal(merged.id, 'merged-1');
  assert.equal(merged.name, 'Badge B + 1');
  assert.equal(merged.zIndex, 3);
  assert.deepEqual(merged.bbox, { x: 10, y: 10, width: 60, height: 35 });
  assert.ok(merged.selectionMask);

  const decoded = decodeMaskRegionIntoBox(merged.selectionMask, merged.bbox)!;
  const w = merged.bbox.width;
  // Pixel inside A (15, 15) -> local (5, 5)
  assert.equal(decoded[5 * w + 5], 1);
  // Pixel inside B (55, 35) -> local (45, 25)
  assert.equal(decoded[25 * w + 45], 1);
  // Gap pixel between A and B (35, 15) -> local (25, 5) must remain 0
  assert.equal(decoded[5 * w + 25], 0);

  // Merging fewer than 2 layers returns null
  assert.equal(
    buildMergedLayerRecord({
      layersToMerge: [layerA],
      layerOpaqueMasks: [{ layer: layerA, mask: regA }],
      newId: 'single',
    }),
    null
  );
});

test('filterLayersByName filters case-insensitively and handles whitespace and no-match queries', () => {
  const layers = [
    makeSampleLayer('1', 'UI Container Card', { x: 0, y: 0, width: 10, height: 10 }, 1),
    makeSampleLayer('2', 'Hero Airplane', { x: 0, y: 0, width: 10, height: 10 }, 2),
    makeSampleLayer('3', 'Backing Card', { x: 0, y: 0, width: 10, height: 10 }, 3),
  ];

  assert.equal(filterLayersByName(layers, '').length, 3);
  assert.equal(filterLayersByName(layers, '   ').length, 3);

  const cardMatches = filterLayersByName(layers, '  card ');
  assert.deepEqual(
    cardMatches.map((l) => l.id),
    ['1', '3']
  );

  const heroMatches = filterLayersByName(layers, 'AIRPLANE');
  assert.deepEqual(
    heroMatches.map((l) => l.id),
    ['2']
  );

  assert.deepEqual(filterLayersByName(layers, 'nonexistent'), []);
});

test('reorderLayersByDrop moves layers above/below targets and normalizes zIndex across the stack', () => {
  const layers = [
    makeSampleLayer('a', 'Bottom Layer', { x: 0, y: 0, width: 10, height: 10 }, 1),
    makeSampleLayer('b', 'Middle Layer', { x: 0, y: 0, width: 10, height: 10 }, 2),
    makeSampleLayer('c', 'Upper Layer', { x: 0, y: 0, width: 10, height: 10 }, 3),
    makeSampleLayer('d', 'Top Layer', { x: 0, y: 0, width: 10, height: 10 }, 4),
  ];

  // Top-down order initially: d(4), c(3), b(2), a(1)
  // Drop Bottom ('a') ABOVE Top ('d') -> top-down: a(4), d(3), c(2), b(1)
  const movedAboveTop = reorderLayersByDrop(layers, 'a', 'd', 'above');
  assert.deepEqual(
    [...movedAboveTop].sort((x, y) => y.zIndex - x.zIndex).map((l) => [l.id, l.zIndex]),
    [
      ['a', 4],
      ['d', 3],
      ['c', 2],
      ['b', 1],
    ]
  );

  // Drop Top ('d') BELOW Middle ('b') -> top-down: c(4), b(3), d(2), a(1)
  const movedBelowMid = reorderLayersByDrop(layers, 'd', 'b', 'below');
  assert.deepEqual(
    [...movedBelowMid].sort((x, y) => y.zIndex - x.zIndex).map((l) => [l.id, l.zIndex]),
    [
      ['c', 4],
      ['b', 3],
      ['d', 2],
      ['a', 1],
    ]
  );

  // Drop Middle ('b') ABOVE Upper ('c') -> top-down: d(4), b(3), c(2), a(1)
  const movedUpOne = reorderLayersByDrop(layers, 'b', 'c', 'above');
  assert.deepEqual(
    [...movedUpOne].sort((x, y) => y.zIndex - x.zIndex).map((l) => [l.id, l.zIndex]),
    [
      ['d', 4],
      ['b', 3],
      ['c', 2],
      ['a', 1],
    ]
  );

  // Self-drop or unknown IDs preserve existing stack
  assert.deepEqual(
    reorderLayersByDrop(layers, 'b', 'b', 'above').map((l) => [l.id, l.zIndex]),
    layers.map((l) => [l.id, l.zIndex])
  );
  assert.deepEqual(
    reorderLayersByDrop(layers, 'missing', 'b', 'above').map((l) => [l.id, l.zIndex]),
    layers.map((l) => [l.id, l.zIndex])
  );
});
