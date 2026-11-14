import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTransparentCleanup,
  estimateBackgroundColor,
  findDuplicateCroppedLayer,
  scanConnectedComponents,
  smartSelectAtPoint,
} from './segmentation';
import { computeLayerFrameTransform } from './motionMath';
import { generateRemotionCode, sanitizeLayerFilename } from './remotionCodegen';
import type { CompositionConfig, ExtractedLayer } from '../types/layers';

function createBuffer(width: number, height: number, fill: [number, number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = fill[0];
    data[i * 4 + 1] = fill[1];
    data[i * 4 + 2] = fill[2];
    data[i * 4 + 3] = fill[3];
  }
  return data;
}

function drawRect(
  data: Uint8ClampedArray,
  width: number,
  x: number,
  y: number,
  w: number,
  h: number,
  color: [number, number, number, number]
) {
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) {
      const i = (py * width + px) * 4;
      data[i] = color[0];
      data[i + 1] = color[1];
      data[i + 2] = color[2];
      data[i + 3] = color[3];
    }
  }
}

function drawCircle(
  data: Uint8ClampedArray,
  width: number,
  cx: number,
  cy: number,
  r: number,
  color: [number, number, number, number]
) {
  for (let py = cy - r; py <= cy + r; py++) {
    for (let px = cx - r; px <= cx + r; px++) {
      if ((px - cx) * (px - cx) + (py - cy) * (py - cy) <= r * r) {
        const i = (py * width + px) * 4;
        data[i] = color[0];
        data[i + 1] = color[1];
        data[i + 2] = color[2];
        data[i + 3] = color[3];
      }
    }
  }
}

test('estimateBackgroundColor detects dominant white perimeter backdrop', () => {
  const buf = createBuffer(40, 40, [255, 255, 255, 255]);
  drawRect(buf, 40, 10, 10, 20, 20, [20, 30, 40, 255]);
  const bg = estimateBackgroundColor(buf, 40, 40);
  assert.deepEqual(bg, [255, 255, 255]);
});

test('scanConnectedComponents detects square and circle shapes accurately', () => {
  const buf = createBuffer(120, 80, [255, 255, 255, 255]);
  // Square 24x24 at (10, 10)
  drawRect(buf, 120, 10, 10, 24, 24, [249, 115, 22, 255]);
  // Circle r=15 at (85, 40)
  drawCircle(buf, 120, 85, 40, 15, [15, 23, 42, 255]);

  const regions = scanConnectedComponents(buf, 120, 80, 30, 100);
  assert.equal(regions.length, 2);
  const shapes = regions.map((r) => r.shape).sort();
  assert.deepEqual(shapes, ['circle', 'square']);
});

test('smartSelectAtPoint isolates nested button with enclosed white text inside dark card', () => {
  const buf = createBuffer(100, 80, [255, 255, 255, 255]);
  // Dark card
  drawRect(buf, 100, 10, 10, 80, 60, [28, 33, 39, 255]);
  // Orange button inside dark card
  drawRect(buf, 100, 25, 25, 50, 24, [249, 115, 22, 255]);
  // White icon inside orange button
  drawRect(buf, 100, 34, 32, 10, 10, [255, 255, 255, 255]);

  const selection = smartSelectAtPoint(buf, 100, 80, 55, 37, 30);
  assert.ok(selection !== null);
  // Bounding box should tightly cover the orange button (approx x:21..79, y:21..53 with 4px pad)
  assert.ok(selection.bbox.width >= 48 && selection.bbox.width <= 62);
  assert.ok(selection.bbox.height >= 24 && selection.bbox.height <= 36);

  // Crop sub-buffer and run applyTransparentCleanup with seedPoint + preserveEnclosedChildren
  const cropW = selection.bbox.width;
  const cropH = selection.bbox.height;
  const crop = new Uint8ClampedArray(cropW * cropH * 4);
  for (let y = 0; y < cropH; y++) {
    for (let x = 0; x < cropW; x++) {
      const srcI = ((selection.bbox.y + y) * 100 + (selection.bbox.x + x)) * 4;
      const dstI = (y * cropW + x) * 4;
      crop[dstI] = buf[srcI];
      crop[dstI + 1] = buf[srcI + 1];
      crop[dstI + 2] = buf[srcI + 2];
      crop[dstI + 3] = buf[srcI + 3];
    }
  }

  const cleaned = applyTransparentCleanup(crop, cropW, cropH, {
    tolerance: 30,
    edgeFeather: 0,
    punchInteriorHoles: false,
    preserveEnclosedChildren: true,
    defringe: false,
    seedPoint: selection.seedPoint,
    bgColor: [255, 255, 255],
  });

  // Outer pad pixel (0,0) belongs to dark card and must be transparent (alpha = 0)
  assert.equal(cleaned[3], 0);
  // Enclosed white icon pixel at (38 - bbox.x, 36 - bbox.y) must stay opaque (alpha = 255)
  const localIconX = 38 - selection.bbox.x;
  const localIconY = 36 - selection.bbox.y;
  assert.equal(cleaned[(localIconY * cropW + localIconX) * 4 + 3], 255);
});

test('applyTransparentCleanup punches interior holes when punchInteriorHoles is enabled', () => {
  const buf = createBuffer(30, 30, [255, 255, 255, 255]);
  // Ring: outer dark square with white center hole
  drawRect(buf, 30, 5, 5, 20, 20, [20, 20, 20, 255]);
  drawRect(buf, 30, 11, 11, 8, 8, [255, 255, 255, 255]);

  const cleaned = applyTransparentCleanup(buf, 30, 30, {
    tolerance: 25,
    edgeFeather: 0,
    punchInteriorHoles: true,
    preserveEnclosedChildren: false,
    defringe: false,
  });

  // Center hole at (15, 15) should become transparent
  assert.equal(cleaned[(15 * 30 + 15) * 4 + 3], 0);
  // Ring edge at (7, 7) stays opaque
  assert.equal(cleaned[(7 * 30 + 7) * 4 + 3], 255);
});

test('applyTransparentCleanup with useLocalCropBg strips dark card backdrop behind white icon', () => {
  const buf = createBuffer(30, 30, [28, 33, 39, 255]);
  drawRect(buf, 30, 10, 10, 10, 10, [255, 255, 255, 255]);

  const cleaned = applyTransparentCleanup(buf, 30, 30, {
    tolerance: 30,
    edgeFeather: 0,
    punchInteriorHoles: false,
    preserveEnclosedChildren: false,
    defringe: false,
    bgColor: [255, 255, 255],
    useLocalCropBg: true,
  });

  // Outer dark card pixel becomes transparent
  assert.equal(cleaned[3], 0);
  // Inner white icon stays opaque
  assert.equal(cleaned[(15 * 30 + 15) * 4 + 3], 255);
});

test('generateRemotionCode produces valid Remotion composition with staticFile imports', () => {
  const layers: ExtractedLayer[] = [
    {
      id: 'layer-1',
      name: 'Confirmed CTA Button',
      category: 'ui-element',
      shape: 'pill',
      bbox: { x: 100, y: 200, width: 320, height: 96 },
      zIndex: 2,
      visible: true,
      locked: false,
      confidence: 0.96,
      sourceMethod: 'ai-scan',
      cleanup: {
        tolerance: 36,
        edgeFeather: 1,
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        defringe: true,
      },
      motion: {
        preset: 'pop-spring',
        startFrame: 12,
        durationFrames: 30,
        damping: 14,
        stiffness: 140,
      },
    },
  ];

  const config: CompositionConfig = {
    width: 1280,
    height: 853,
    fps: 30,
    durationInFrames: 120,
    backgroundType: 'transparent',
    customBgColor: '#0D1017',
    staggerFrames: 6,
  };

  assert.equal(sanitizeLayerFilename('Confirmed CTA Button', 0), '01-confirmed-cta-button.png');
  const code = generateRemotionCode(layers, config);
  assert.ok(code.includes("from 'remotion'"));
  assert.ok(code.includes('staticFile("layers/01-confirmed-cta-button.png")'));
  assert.ok(code.includes('durationInFrames={120}'));
});

test('findDuplicateCroppedLayer prevents duplicate crops while allowing nested child buttons inside cards', () => {
  const cardLayer: ExtractedLayer = {
    id: 'card-1',
    name: 'Boarding Card',
    category: 'ui-element',
    shape: 'rectangle',
    bbox: { x: 100, y: 300, width: 800, height: 420 },
    zIndex: 1,
    visible: true,
    locked: false,
    confidence: 0.95,
    sourceMethod: 'ai-scan',
    cleanup: {
      tolerance: 36,
      edgeFeather: 1,
      punchInteriorHoles: false,
      preserveEnclosedChildren: true,
      defringe: true,
    },
    motion: {
      preset: 'slide-up',
      startFrame: 0,
      durationFrames: 30,
      damping: 14,
      stiffness: 135,
    },
  };

  // Nearly identical box to card -> blocked as duplicate
  const dupCard = findDuplicateCroppedLayer(
    { x: 108, y: 306, width: 785, height: 410 },
    [cardLayer]
  );
  assert.equal(dupCard?.id, 'card-1');

  // Small button inside the large card -> allowed as distinct child element
  const childBtn = findDuplicateCroppedLayer(
    { x: 520, y: 540, width: 220, height: 70 },
    [cardLayer]
  );
  assert.equal(childBtn, null);
});

test('computeLayerFrameTransform computes entrance, loop, and exit transforms deterministically', () => {
  const rotTf = computeLayerFrameTransform(
    {
      preset: 'rotate-in',
      startFrame: 0,
      durationFrames: 30,
      damping: 14,
      stiffness: 135,
      rotationDeg: -24,
      loopEffect: 'pulse',
      loopIntensity: 1,
      exitEffect: 'fade-out',
    },
    0,
    30,
    120
  );
  assert.ok(rotTf.rotateDeg < 0);
  assert.equal(rotTf.opacity, 0);

  const midTf = computeLayerFrameTransform(
    {
      preset: 'blur-reveal',
      startFrame: 0,
      durationFrames: 30,
      damping: 14,
      stiffness: 135,
      loopEffect: 'spin-slow',
      loopIntensity: 1,
      exitEffect: 'fade-out',
    },
    30,
    30,
    120
  );
  assert.equal(midTf.opacity, 1);
  assert.ok(midTf.rotateDeg > 0);
  assert.ok(midTf.blurPx < 1);

  const endTf = computeLayerFrameTransform(
    {
      preset: 'pop-spring',
      startFrame: 0,
      durationFrames: 30,
      damping: 14,
      stiffness: 135,
      exitEffect: 'fade-out',
    },
    119,
    30,
    120
  );
  assert.equal(endTf.opacity, 0);
});
