import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeMaskShapeMetrics,
  classifyContourGeometry,
  closeAndFillInteriorHoles,
  formatCocoObjectLabel,
  formatShapeLayerLabel,
  mergeAndDeduplicateVisionDetections,
  pickBestSamMask,
  scaleVisionBoxAndMask,
  shouldSuppressDetrShapeHallucination,
  snapMaskToTightBox,
  type VisionCandidate,
} from './visionFusion';
import { decodeMaskRegionIntoBox } from './layerMasks';

test('classifyContourGeometry distinguishes circles, squares, pills, cards, and organic objects', () => {
  const circle = classifyContourGeometry({
    area: Math.round(Math.PI * 30 * 30),
    perimeter: Math.round(2 * Math.PI * 30),
    width: 60,
    height: 60,
    vertices: 16,
  });
  assert.equal(circle.shape, 'circle');
  assert.equal(circle.category, 'shape');

  const square = classifyContourGeometry({
    area: 6400,
    perimeter: 320,
    width: 80,
    height: 80,
    vertices: 4,
  });
  assert.equal(square.shape, 'square');
  assert.equal(square.category, 'shape');

  const pill = classifyContourGeometry({
    area: Math.round(160 * 44 * 0.83),
    perimeter: 390,
    width: 160,
    height: 44,
    vertices: 8,
    isChild: true,
  });
  assert.equal(pill.shape, 'pill');
  assert.equal(pill.category, 'ui-element');

  const cardChild = classifyContourGeometry({
    area: 18000,
    perimeter: 560,
    width: 180,
    height: 100,
    vertices: 4,
    isChild: true,
  });
  assert.equal(cardChild.shape, 'rectangle');
  assert.equal(cardChild.category, 'ui-element');

  const textLine = classifyContourGeometry({
    area: 900,
    perimeter: 200,
    width: 140,
    height: 28,
    vertices: 6,
    isWordLine: true,
  });
  assert.equal(textLine.shape, 'text');
  assert.equal(textLine.category, 'ui-element');
});

test('snapMaskToTightBox removes isolated 1px noise and snaps bbox cleanly to foreground bounds', () => {
  const w = 40;
  const h = 40;
  const mask = new Uint8Array(w * h);
  // 1px noise speck at (2, 2)
  mask[2 * w + 2] = 1;
  // Solid 12x10 rectangle from x=14..25, y=12..21
  for (let y = 12; y <= 21; y++) {
    for (let x = 14; x <= 25; x++) {
      mask[y * w + x] = 1;
    }
  }

  const snapped = snapMaskToTightBox(mask, w, h, 100, 200);
  assert.ok(snapped);
  assert.deepEqual(snapped.bbox, { x: 114, y: 212, width: 12, height: 10 });
  assert.equal(snapped.foregroundCount, 120);
  assert.equal(snapped.fillRatio, 1);
  assert.deepEqual(snapped.selectionMask.bbox, snapped.bbox);
});

test('pickBestSamMask rejects whole-canvas background masks and selects clean foreground object touching click', () => {
  const w = 20;
  const h = 20;
  const plane = w * h;
  const tensor = new Float32Array(3 * plane).fill(-1);

  // Mask 0: Background mask covering 85% including all 4 corners (even though SAM gave high IoU)
  for (let i = 0; i < plane; i++) {
    tensor[i] = 1;
  }
  for (let y = 6; y <= 13; y++) {
    for (let x = 6; x <= 13; x++) {
      tensor[y * w + x] = -1;
    }
  }

  // Mask 1: Clean centered object at x=6..13, y=6..13 containing click (9, 9)
  for (let y = 6; y <= 13; y++) {
    for (let x = 6; x <= 13; x++) {
      tensor[plane + y * w + x] = 1;
    }
  }

  // Mask 2: Tiny subpart off-click at (1, 1)..(3, 3)
  for (let y = 1; y <= 3; y++) {
    for (let x = 1; x <= 3; x++) {
      tensor[2 * plane + y * w + x] = 1;
    }
  }

  const picked = pickBestSamMask({
    masksTensorData: tensor,
    numMasks: 3,
    width: w,
    height: h,
    iouScores: new Float32Array([0.97, 0.94, 0.88]),
    clickX: 9,
    clickY: 9,
  });

  assert.ok(picked);
  assert.equal(picked.maskIndex, 1);
  assert.equal(picked.foregroundCount, 64);
});

test('mergeAndDeduplicateVisionDetections preserves nested UI buttons inside cards and suppresses duplicates', () => {
  const candidates: VisionCandidate[] = [
    // Card container
    {
      name: 'UI Card',
      category: 'shape',
      shape: 'rectangle',
      bbox: { x: 40, y: 40, width: 400, height: 300 },
      confidence: 0.9,
      source: 'opencv-ui',
    },
    // Nested pill inside the card (must be kept!)
    {
      name: 'UI Pill Badge',
      category: 'ui-element',
      shape: 'pill',
      bbox: { x: 70, y: 240, width: 140, height: 42 },
      confidence: 0.88,
      source: 'opencv-ui',
    },
    // Redundant text box inside the exact pill (should be suppressed)
    {
      name: 'Typography',
      category: 'ui-element',
      shape: 'text',
      bbox: { x: 82, y: 249, width: 115, height: 24 },
      confidence: 0.82,
      source: 'opencv-text',
    },
    // Neural person detection vs duplicate OpenCV organic box (neural wins!)
    {
      name: 'Person',
      category: 'object',
      shape: 'organic',
      bbox: { x: 500, y: 50, width: 220, height: 400 },
      confidence: 0.99,
      source: 'neural-object',
    },
    {
      name: 'Graphic Object',
      category: 'object',
      shape: 'organic',
      bbox: { x: 505, y: 54, width: 210, height: 392 },
      confidence: 0.80,
      source: 'opencv-shape',
    },
  ];

  const merged = mergeAndDeduplicateVisionDetections(candidates, 'all', 1000, 700);
  const names = merged.map((m) => m.name);
  assert.equal(merged.length, 3);
  assert.ok(names.includes('UI Card'));
  assert.ok(names.includes('UI Pill Badge'));
  assert.ok(names.includes('Person'));
  assert.ok(!names.includes('Graphic Object'));
  assert.ok(!names.includes('Typography'));
});

test('formatCocoObjectLabel formats class names cleanly', () => {
  assert.equal(formatCocoObjectLabel('cell phone'), 'Cell Phone');
  assert.equal(formatCocoObjectLabel('person'), 'Person');
});

test('scaleVisionBoxAndMask rescales bbox and RLE selectionMask from 1024x576 to 1672x941 cleanly', () => {
  const smallW = 1024;
  const smallH = 576;
  const largeW = 1672;
  const largeH = 941;

  // Build a 100x50 mask inside (120, 80, 100, 50)
  const maskBuf = new Uint8Array(smallW * smallH);
  for (let y = 80; y < 130; y++) {
    for (let x = 120; x < 220; x++) {
      maskBuf[y * smallW + x] = 1;
    }
  }
  const snapped = snapMaskToTightBox(maskBuf, smallW, smallH, 0, 0);
  assert.ok(snapped);

  const scaled = scaleVisionBoxAndMask(
    snapped.bbox,
    snapped.selectionMask,
    smallW,
    smallH,
    largeW,
    largeH
  );

  assert.ok(scaled.selectionMask);
  assert.equal(scaled.bbox.x, Math.round((120 * largeW) / smallW));
  assert.equal(scaled.bbox.y, Math.round((80 * largeH) / smallH));
  assert.equal(scaled.bbox.width, Math.round((100 * largeW) / smallW));
  assert.equal(scaled.bbox.height, Math.round((50 * largeH) / smallH));

  const decoded = decodeMaskRegionIntoBox(scaled.selectionMask, scaled.bbox);
  assert.ok(decoded);
  let fgCount = 0;
  for (let i = 0; i < decoded.length; i++) fgCount += decoded[i];
  assert.equal(fgCount, scaled.bbox.width * scaled.bbox.height);
});

test('mergeAndDeduplicateVisionDetections suppresses tiny glyph holes inside compact UI pill banners', () => {
  const candidates: VisionCandidate[] = [
    {
      name: 'UI Pill Banner',
      category: 'ui-element',
      shape: 'pill',
      bbox: { x: 100, y: 200, width: 280, height: 60 }, // ~2.4% of 1000x700
      confidence: 0.9,
      source: 'opencv-ui',
    },
    {
      name: 'Tiny Glyph Fragment',
      category: 'ui-element',
      shape: 'icon',
      bbox: { x: 130, y: 215, width: 22, height: 24 },
      confidence: 0.72,
      source: 'opencv-ui',
    },
  ];
  const merged = mergeAndDeduplicateVisionDetections(candidates, 'all', 1000, 700);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].name, 'UI Pill Banner');
});

test('closeAndFillInteriorHoles and snapMaskToTightBox seal enclosed interior holes without leaking to exterior', () => {
  const w = 30;
  const h = 30;
  const mask = new Uint8Array(w * h);
  for (let y = 5; y < 25; y++) {
    for (let x = 5; x < 25; x++) {
      mask[y * w + x] = 1;
    }
  }
  // Punch interior 4x4 hole inside solid square
  for (let y = 12; y < 16; y++) {
    for (let x = 12; x < 16; x++) {
      mask[y * w + x] = 0;
    }
  }
  const filled = closeAndFillInteriorHoles(mask, w, h);
  assert.equal(filled[13 * w + 13], 1);
  assert.equal(filled[0], 0);
  const snapped = snapMaskToTightBox(mask, w, h, 0, 0, true);
  assert.ok(snapped);
  assert.equal(snapped.foregroundCount, 400);
  assert.equal(snapped.fillRatio, 1);
});

test('mergeAndDeduplicateVisionDetections suppresses enclosed sub-object chair/watch inside Person', () => {
  const candidates: VisionCandidate[] = [
    {
      name: 'Person',
      category: 'object',
      shape: 'organic',
      bbox: { x: 0, y: 100, width: 550, height: 500 },
      confidence: 0.99,
      source: 'neural-object',
    },
    {
      name: 'Chair',
      category: 'object',
      shape: 'organic',
      bbox: { x: 370, y: 360, width: 170, height: 210 },
      confidence: 0.96,
      source: 'neural-object',
    },
    {
      name: 'Laptop',
      category: 'object',
      shape: 'organic',
      bbox: { x: 480, y: 330, width: 500, height: 240 },
      confidence: 0.99,
      source: 'neural-object',
    },
  ];
  const merged = mergeAndDeduplicateVisionDetections(candidates, 'all', 1024, 600);
  const names = merged.map((m) => m.name);
  assert.ok(names.includes('Person'));
  assert.ok(names.includes('Laptop'));
  assert.ok(!names.includes('Chair'));
});

function buildRoundedRectMask(w: number, h: number, r: number): Uint8Array {
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let inside = true;
      if (r > 0) {
        if (x < r && y < r) inside = (x - r) ** 2 + (y - r) ** 2 <= r ** 2;
        else if (x >= w - r && y < r) inside = (x - (w - 1 - r)) ** 2 + (y - r) ** 2 <= r ** 2;
        else if (x < r && y >= h - r) inside = (x - r) ** 2 + (y - (h - 1 - r)) ** 2 <= r ** 2;
        else if (x >= w - r && y >= h - r) inside = (x - (w - 1 - r)) ** 2 + (y - (h - 1 - r)) ** 2 <= r ** 2;
      }
      if (inside) mask[y * w + x] = 1;
    }
  }
  return mask;
}

function pointInPolygon(px: number, py: number, poly: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function rasterizePolygonMask(w: number, h: number, poly: Array<[number, number]>): Uint8Array {
  const mask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (pointInPolygon(x + 0.5, y + 0.5, poly)) mask[y * w + x] = 1;
    }
  }
  return mask;
}

test('analyzeMaskShapeMetrics distinguishes sharp corners, rounded corners, and capsule pills accurately', () => {
  // Sharp square 100x100
  const sharpSq = buildRoundedRectMask(100, 100, 0);
  const sharpSqM = analyzeMaskShapeMetrics(sharpSq, 100, 100);
  const sharpSqGeo = classifyContourGeometry({
    area: sharpSqM.area,
    perimeter: 400,
    width: 100,
    height: 100,
    vertices: 4,
    solidity: sharpSqM.approximateSolidity,
    cornerFillRatio: sharpSqM.cornerFillRatio,
    minEdgeContactRatio: sharpSqM.minEdgeContactRatio,
    avgEdgeContactRatio: sharpSqM.avgEdgeContactRatio,
  });
  assert.equal(sharpSqGeo.shape, 'square');
  assert.equal(sharpSqGeo.hasRoundedCorners, false);

  // Rounded square 100x100 with radius=18
  const roundSq = buildRoundedRectMask(100, 100, 18);
  const roundSqM = analyzeMaskShapeMetrics(roundSq, 100, 100);
  const roundSqGeo = classifyContourGeometry({
    area: roundSqM.area,
    perimeter: 370,
    width: 100,
    height: 100,
    vertices: 8,
    solidity: roundSqM.approximateSolidity,
    cornerFillRatio: roundSqM.cornerFillRatio,
    minEdgeContactRatio: roundSqM.minEdgeContactRatio,
    avgEdgeContactRatio: roundSqM.avgEdgeContactRatio,
  });
  assert.equal(roundSqGeo.shape, 'rounded-square');
  assert.equal(roundSqGeo.hasRoundedCorners, true);

  // Sharp rectangle 200x100 vs rounded rectangle 200x100 (r=16) vs capsule pill 200x56 (r=28)
  const sharpRect = buildRoundedRectMask(200, 100, 0);
  const sharpRectM = analyzeMaskShapeMetrics(sharpRect, 200, 100);
  assert.equal(
    classifyContourGeometry({
      area: sharpRectM.area,
      perimeter: 600,
      width: 200,
      height: 100,
      vertices: 4,
      solidity: sharpRectM.approximateSolidity,
      cornerFillRatio: sharpRectM.cornerFillRatio,
      minEdgeContactRatio: sharpRectM.minEdgeContactRatio,
      avgEdgeContactRatio: sharpRectM.avgEdgeContactRatio,
    }).shape,
    'rectangle'
  );

  const roundRect = buildRoundedRectMask(200, 100, 16);
  const roundRectM = analyzeMaskShapeMetrics(roundRect, 200, 100);
  assert.equal(
    classifyContourGeometry({
      area: roundRectM.area,
      perimeter: 570,
      width: 200,
      height: 100,
      vertices: 8,
      solidity: roundRectM.approximateSolidity,
      cornerFillRatio: roundRectM.cornerFillRatio,
      minEdgeContactRatio: roundRectM.minEdgeContactRatio,
      avgEdgeContactRatio: roundRectM.avgEdgeContactRatio,
    }).shape,
    'rounded-rectangle'
  );

  const pillMask = buildRoundedRectMask(200, 56, 28);
  const pillM = analyzeMaskShapeMetrics(pillMask, 200, 56);
  const pillGeo = classifyContourGeometry({
    area: pillM.area,
    perimeter: 460,
    width: 200,
    height: 56,
    vertices: 8,
    solidity: pillM.approximateSolidity,
    cornerFillRatio: pillM.cornerFillRatio,
    minEdgeContactRatio: pillM.minEdgeContactRatio,
    avgEdgeContactRatio: pillM.avgEdgeContactRatio,
  });
  assert.equal(pillGeo.shape, 'pill');
  assert.equal(pillGeo.category, 'ui-element');
});

test('analyzeMaskShapeMetrics detects 5-point stars, triangles, and hexagons cleanly', () => {
  // 5-point star centered in 120x120
  const starPts: Array<[number, number]> = [];
  for (let i = 0; i < 10; i++) {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 === 0 ? 54 : 22;
    starPts.push([60 + Math.cos(angle) * r, 60 + Math.sin(angle) * r]);
  }
  const starMask = rasterizePolygonMask(120, 120, starPts);
  const starM = analyzeMaskShapeMetrics(starMask, 120, 120);
  const starGeo = classifyContourGeometry({
    area: starM.area,
    perimeter: 480,
    width: 108,
    height: 104,
    vertices: 10,
    solidity: starM.approximateSolidity,
    cornerFillRatio: starM.cornerFillRatio,
    minEdgeContactRatio: starM.minEdgeContactRatio,
    avgEdgeContactRatio: starM.avgEdgeContactRatio,
    starPeaks: starM.starPeaks,
    starPeakValleyRatio: starM.starPeakValleyRatio,
  });
  assert.equal(starGeo.shape, 'star');
  assert.equal(starGeo.category, 'shape');
  assert.equal(formatShapeLayerLabel({ shape: 'star' }), 'Star Shape');

  // Triangle centered in 120x100
  const triMask = rasterizePolygonMask(120, 100, [
    [60, 5],
    [115, 95],
    [5, 95],
  ]);
  const triM = analyzeMaskShapeMetrics(triMask, 120, 100);
  const triGeo = classifyContourGeometry({
    area: triM.area,
    perimeter: 330,
    width: 110,
    height: 90,
    vertices: 3,
    solidity: triM.approximateSolidity,
    cornerFillRatio: triM.cornerFillRatio,
    minEdgeContactRatio: triM.minEdgeContactRatio,
    avgEdgeContactRatio: triM.avgEdgeContactRatio,
    starPeaks: triM.starPeaks,
    starPeakValleyRatio: triM.starPeakValleyRatio,
  });
  assert.equal(triGeo.shape, 'triangle');

  // Hexagon centered in 120x120
  const hexPts: Array<[number, number]> = [];
  for (let i = 0; i < 6; i++) {
    const angle = (i * Math.PI) / 3;
    hexPts.push([60 + Math.cos(angle) * 52, 60 + Math.sin(angle) * 52]);
  }
  const hexMask = rasterizePolygonMask(120, 120, hexPts);
  const hexM = analyzeMaskShapeMetrics(hexMask, 120, 120);
  const hexGeo = classifyContourGeometry({
    area: hexM.area,
    perimeter: 312,
    width: 104,
    height: 92,
    vertices: 6,
    solidity: hexM.approximateSolidity,
    cornerFillRatio: hexM.cornerFillRatio,
    minEdgeContactRatio: hexM.minEdgeContactRatio,
    avgEdgeContactRatio: hexM.avgEdgeContactRatio,
    starPeaks: hexM.starPeaks,
    starPeakValleyRatio: hexM.starPeakValleyRatio,
  });
  assert.equal(hexGeo.shape, 'polygon');
});

test('shouldSuppressDetrShapeHallucination blocks Stop Sign on flat circle while keeping real photos', () => {
  const cvCircle: VisionCandidate = {
    name: 'Circle Shape',
    category: 'shape',
    shape: 'circle',
    bbox: { x: 80, y: 80, width: 120, height: 120 },
    confidence: 0.9,
    source: 'opencv-shape',
  };

  assert.equal(
    shouldSuppressDetrShapeHallucination({
      detrLabel: 'stop sign',
      detrScore: 0.79,
      detrBox: { x: 78, y: 79, width: 122, height: 122 },
      rgbStdDev: 8,
      cvCandidates: [cvCircle],
    }),
    true
  );

  // Textured real Person should NEVER be suppressed even near a box
  assert.equal(
    shouldSuppressDetrShapeHallucination({
      detrLabel: 'person',
      detrScore: 0.95,
      detrBox: { x: 78, y: 79, width: 122, height: 122 },
      rgbStdDev: 48,
      cvCandidates: [cvCircle],
    }),
    false
  );
});

test('mergeAndDeduplicateVisionDetections keeps Typography Block whole over single letters and merged ligatures and keeps nested card items', () => {
  const candidates: VisionCandidate[] = [
    {
      name: 'UI Card (Rounded)',
      category: 'shape',
      shape: 'rounded-rectangle',
      bbox: { x: 60, y: 60, width: 320, height: 220 }, // ~10% of 1000x700
      confidence: 0.91,
      source: 'opencv-ui',
    },
    {
      name: 'Typography Block',
      category: 'ui-element',
      shape: 'text',
      bbox: { x: 90, y: 95, width: 220, height: 34 },
      confidence: 0.86,
      source: 'opencv-text',
    },
    // Single letter glyph inside the Typography Block that previously fractured text!
    {
      name: 'UI Icon / Sticker',
      category: 'ui-element',
      shape: 'icon',
      bbox: { x: 94, y: 97, width: 26, height: 30 },
      confidence: 0.84,
      source: 'opencv-ui',
    },
    // Multi-letter merged ligature (e.g. "alyti" > 62px wide) inside the Typography Block
    {
      name: 'Star Sticker',
      category: 'shape',
      shape: 'star',
      bbox: { x: 118, y: 96, width: 88, height: 34 },
      confidence: 0.88,
      source: 'opencv-ui',
    },
    {
      name: 'Capsule Pill Button',
      category: 'ui-element',
      shape: 'pill',
      bbox: { x: 90, y: 205, width: 150, height: 42 },
      confidence: 0.9,
      source: 'opencv-ui',
    },
    {
      name: 'Star Sticker',
      category: 'shape',
      shape: 'star',
      bbox: { x: 270, y: 205, width: 42, height: 42 },
      confidence: 0.9,
      source: 'opencv-shape',
    },
  ];

  const merged = mergeAndDeduplicateVisionDetections(candidates, 'all', 1000, 700);
  const names = merged.map((m) => m.name);
  assert.ok(names.includes('UI Card (Rounded)'));
  assert.ok(names.includes('Typography Block'));
  assert.ok(names.includes('Capsule Pill Button'));
  assert.ok(names.includes('Star Sticker'));
  assert.ok(!names.includes('UI Icon / Sticker'));
  assert.equal(names.filter((n) => n.startsWith('Star Sticker')).length, 1);
});

test('formatShapeLayerLabel gates UI Card labels by minimum dimensions and labels standalone rounded squares and child tiles accurately', () => {
  const totalArea = 1024 * 640;
  // Standalone 110x110 rounded square must remain Rounded Square even if hasChildren is true
  assert.equal(
    formatShapeLayerLabel({
      shape: 'rounded-square',
      isChild: false,
      hasChildren: true,
      width: 110,
      height: 110,
      totalArea,
    }),
    'Rounded Square'
  );
  // Nested 64x64 rounded square badge inside a card must label UI Tile (Rounded)
  assert.equal(
    formatShapeLayerLabel({
      shape: 'rounded-square',
      isChild: true,
      hasChildren: true,
      width: 64,
      height: 64,
      totalArea,
    }),
    'UI Tile (Rounded)'
  );
  // Nested small rounded rectangle must label UI Panel (Rounded), not UI Card (Rounded)
  assert.equal(
    formatShapeLayerLabel({
      shape: 'rounded-rectangle',
      isChild: true,
      hasChildren: false,
      width: 100,
      height: 54,
      totalArea,
    }),
    'UI Panel (Rounded)'
  );
  // Full 480x320 rounded container with children must label UI Card (Rounded)
  assert.equal(
    formatShapeLayerLabel({
      shape: 'rounded-rectangle',
      isChild: false,
      hasChildren: true,
      width: 480,
      height: 320,
      totalArea,
    }),
    'UI Card (Rounded)'
  );
});

test('mergeAndDeduplicateVisionDetections preserves Star Sticker over TopHat text tip hallucinations', () => {
  const candidates: VisionCandidate[] = [
    {
      name: 'Star Sticker',
      category: 'shape',
      shape: 'star',
      bbox: { x: 725, y: 438, width: 60, height: 58 },
      confidence: 0.92,
      source: 'opencv-shape',
    },
    {
      name: 'Typography Block',
      category: 'ui-element',
      shape: 'text',
      bbox: { x: 727, y: 444, width: 56, height: 42 },
      confidence: 0.86,
      source: 'opencv-text',
    },
  ];
  const merged = mergeAndDeduplicateVisionDetections(candidates, 'all', 1024, 640);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].name, 'Star Sticker');
});
