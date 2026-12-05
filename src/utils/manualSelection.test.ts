import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeColorSelectMask,
  rasterizeFreehandPolygonMask,
  simplifyPolygonPoints,
} from './manualSelection';
import { decodeMaskRegionIntoBox } from './layerMasks';
import {
  countLayersByCategory,
  filterLayersByCategoryAndName,
} from './layerOps';

function makeRgbaCanvas(
  width: number,
  height: number,
  bg: [number, number, number, number] = [255, 255, 255, 255]
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    out[p] = bg[0];
    out[p + 1] = bg[1];
    out[p + 2] = bg[2];
    out[p + 3] = bg[3];
  }
  return out;
}

function paintRect(
  data: Uint8ClampedArray,
  width: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  rgb: [number, number, number]
): void {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const p = (y * width + x) * 4;
      data[p] = rgb[0];
      data[p + 1] = rgb[1];
      data[p + 2] = rgb[2];
      data[p + 3] = 255;
    }
  }
}

test('computeColorSelectMask contiguous vs global separates islands cleanly', () => {
  const W = 120;
  const H = 80;
  const rgba = makeRgbaCanvas(W, H, [245, 245, 245, 255]);
  // Two disconnected orange squares and one blue circle-like rect
  paintRect(rgba, W, 10, 15, 25, 25, [249, 115, 22]);
  paintRect(rgba, W, 75, 20, 25, 25, [249, 115, 22]);
  paintRect(rgba, W, 42, 45, 20, 20, [37, 99, 235]);

  const contiguous = computeColorSelectMask(rgba, W, H, 20, 25, {
    tolerance: 20,
    contiguous: true,
    fillHoles: true,
  });
  assert.ok(contiguous, 'expected contiguous match');
  assert.deepEqual(contiguous.bbox, { x: 10, y: 15, width: 25, height: 25 });
  assert.equal(contiguous.foregroundCount, 25 * 25);

  const global = computeColorSelectMask(rgba, W, H, 20, 25, {
    tolerance: 20,
    contiguous: false,
    fillHoles: false,
  });
  assert.ok(global, 'expected global match');
  assert.deepEqual(global.bbox, { x: 10, y: 15, width: 90, height: 30 });
  assert.equal(global.foregroundCount, 25 * 25 * 2);
});

test('computeColorSelectMask fillHoles preserves hollow ring when disabled and fills when enabled', () => {
  const W = 80;
  const H = 80;
  const rgba = makeRgbaCanvas(W, H, [255, 255, 255, 255]);
  // Outer 30x30 teal square with a 10x10 white hole inside
  paintRect(rgba, W, 20, 20, 30, 30, [20, 184, 166]);
  paintRect(rgba, W, 30, 30, 10, 10, [255, 255, 255]);

  const hollow = computeColorSelectMask(rgba, W, H, 22, 22, {
    tolerance: 18,
    contiguous: true,
    fillHoles: false,
  });
  assert.ok(hollow);
  assert.equal(hollow.foregroundCount, 30 * 30 - 10 * 10);

  const filled = computeColorSelectMask(rgba, W, H, 22, 22, {
    tolerance: 18,
    contiguous: true,
    fillHoles: true,
  });
  assert.ok(filled);
  assert.equal(filled.foregroundCount, 30 * 30);
});

test('rasterizeFreehandPolygonMask captures concave L-shape accurately and snaps tight bbox', () => {
  // Concave L-shape inside 200x200 image:
  // (20,20) -> (60,20) -> (60,70) -> (110,70) -> (110,110) -> (20,110)
  const pts = [
    { x: 20, y: 20 },
    { x: 60, y: 20 },
    { x: 60, y: 70 },
    { x: 110, y: 70 },
    { x: 110, y: 110 },
    { x: 20, y: 110 },
  ];
  const res = rasterizeFreehandPolygonMask(200, 200, pts);
  assert.ok(res);
  assert.ok(res.bbox.x >= 19 && res.bbox.x <= 21);
  assert.ok(res.bbox.y >= 19 && res.bbox.y <= 21);
  assert.ok(res.bbox.width >= 89 && res.bbox.width <= 92);
  assert.ok(res.bbox.height >= 89 && res.bbox.height <= 92);

  const mask = decodeMaskRegionIntoBox(res.selectionMask, res.bbox);
  assert.ok(mask);
  const w = res.bbox.width;
  // Point (40, 40) is inside vertical bar of L
  const inBarIdx = (40 - res.bbox.y) * w + (40 - res.bbox.x);
  assert.equal(mask[inBarIdx], 1);
  // Point (90, 90) is inside bottom horizontal foot of L
  const inFootIdx = (90 - res.bbox.y) * w + (90 - res.bbox.x);
  assert.equal(mask[inFootIdx], 1);
  // Point (90, 35) is in the concave cutout outside the L-shape
  const cutoutIdx = (35 - res.bbox.y) * w + (90 - res.bbox.x);
  assert.equal(mask[cutoutIdx], 0);
});

test('simplifyPolygonPoints collapses micro-jitter while preserving key vertices', () => {
  const raw = [
    { x: 10, y: 10 },
    { x: 10.5, y: 10.3 },
    { x: 11, y: 10.5 },
    { x: 40, y: 10 },
    { x: 40, y: 50 },
  ];
  const simplified = simplifyPolygonPoints(raw, 2.5);
  assert.equal(simplified.length, 3);
  assert.deepEqual(simplified[0], { x: 10, y: 10 });
  assert.deepEqual(simplified[1], { x: 40, y: 10 });
  assert.deepEqual(simplified[2], { x: 40, y: 50 });
});

test('countLayersByCategory and filterLayersByCategoryAndName power All / UI / Shape / Object tabs', () => {
  const layers = [
    { id: '1', name: 'Primary CTA Button', category: 'ui-element' as const },
    { id: '2', name: 'Hero Star Sticker', category: 'shape' as const },
    { id: '3', name: 'Circle Badge', category: 'shape' as const },
    { id: '4', name: 'Camera Character', category: 'object' as const },
  ];

  const counts = countLayersByCategory(layers);
  assert.deepEqual(counts, {
    all: 4,
    'ui-element': 1,
    shape: 2,
    object: 1,
  });

  assert.equal(filterLayersByCategoryAndName(layers, 'all', '').length, 4);
  assert.deepEqual(
    filterLayersByCategoryAndName(layers, 'ui-element', '').map((l) => l.id),
    ['1']
  );
  assert.deepEqual(
    filterLayersByCategoryAndName(layers, 'shape', 'circle').map((l) => l.id),
    ['3']
  );
  assert.deepEqual(
    filterLayersByCategoryAndName(layers, 'object', '').map((l) => l.id),
    ['4']
  );
});
