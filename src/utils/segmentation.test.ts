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
import { parseGeminiApiError } from './aiErrors';
import { generateRemotionCode, sanitizeLayerFilename } from './remotionCodegen';
import { analyzeLayersToCodeSpec, generateRealCodeFromSpec } from './imageToCode';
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

test('parseGeminiApiError detects 429 RESOURCE_EXHAUSTED JSON and returns clean message', () => {
  const raw429 = JSON.stringify({
    error: {
      code: 429,
      message:
        'You exceeded your current quota, please check your plan and billing details. Please retry in 58m30.84955922s.',
      status: 'RESOURCE_EXHAUSTED',
    },
  });
  const parsed = parseGeminiApiError(new Error(raw429));
  assert.equal(parsed.httpStatus, 429);
  assert.equal(parsed.code, 'QUOTA_EXCEEDED');
  assert.ok(parsed.retryAfterSeconds && parsed.retryAfterSeconds > 3000);
  assert.ok(!parsed.userMessage.includes('{'));
  assert.ok(parsed.userMessage.includes('Local mode'));
});

test('smartSelectAtPoint groups multi-color object parts (airplane/person) into one whole object', () => {
  const w = 140;
  const h = 100;
  const buf = createBuffer(w, h, [255, 255, 255, 255]);

  // Multi-color organic object (e.g. grey body + orange tail + dark wing + blue cockpit)
  drawRect(buf, w, 30, 35, 70, 22, [190, 196, 204, 255]); // grey body
  drawRect(buf, w, 24, 18, 18, 22, [249, 115, 22, 255]);  // orange tail touching body
  drawRect(buf, w, 52, 50, 28, 18, [60, 68, 78, 255]);    // dark wing touching body
  drawRect(buf, w, 86, 38, 12, 8, [30, 64, 175, 255]);    // blue window

  // Clicking on the orange tail at (30, 24) MUST return the ENTIRE multi-color object (~x:20..104, y:14..72)
  const selection = smartSelectAtPoint(buf, w, h, 30, 24, 36);
  assert.ok(selection !== null);
  assert.equal(selection.isMultiColorObject, true);
  assert.ok(selection.bbox.width >= 72, `expected full object width >= 72, got ${selection.bbox.width}`);
  assert.ok(selection.bbox.height >= 48, `expected full object height >= 48, got ${selection.bbox.height}`);
});

test('scanConnectedComponents prioritizes big objects first and keeps multi-color object unified', () => {
  const w = 160;
  const h = 100;
  const buf = createBuffer(w, h, [255, 255, 255, 255]);

  // Small circle (radius 10 -> area ~314)
  drawCircle(buf, w, 24, 24, 10, [16, 185, 129, 255]);

  // Large multi-color object (area ~2400)
  drawRect(buf, w, 65, 20, 75, 26, [210, 214, 220, 255]);
  drawRect(buf, w, 65, 10, 20, 14, [249, 115, 22, 255]);
  drawRect(buf, w, 88, 42, 34, 18, [31, 36, 42, 255]);

  const regions = scanConnectedComponents(buf, w, h, 36, 120);
  assert.equal(regions.length, 2);
  // Biggest object must be ranked first
  assert.ok(regions[0].area > regions[1].area);
  assert.ok(regions[0].bbox.width >= 70);
  assert.equal(regions[1].shape, 'circle');
});

test('applyTransparentCleanup preserves all colors on multi-color objects', () => {
  const w = 50;
  const h = 40;
  const buf = createBuffer(w, h, [255, 255, 255, 255]);
  drawRect(buf, w, 10, 10, 20, 20, [200, 200, 200, 255]);
  drawRect(buf, w, 26, 10, 14, 20, [249, 115, 22, 255]);

  const cleaned = applyTransparentCleanup(buf, w, h, {
    tolerance: 32,
    edgeFeather: 0,
    punchInteriorHoles: false,
    preserveEnclosedChildren: true,
    defringe: false,
    seedPoint: { x: 15, y: 15 },
    bgColor: [255, 255, 255],
    preserveMultiColorObject: true,
  });

  // Outer white corner transparent
  assert.equal(cleaned[3], 0);
  // Both grey side AND orange side stay 100% opaque
  assert.equal(cleaned[(15 * w + 15) * 4 + 3], 255);
  assert.equal(cleaned[(15 * w + 32) * 4 + 3], 255);
});

test('analyzeLayersToCodeSpec and generateRealCodeFromSpec convert graphic layers into SVG + React/Remotion TSX', () => {
  const w = 120;
  const h = 80;
  const buf = createBuffer(w, h, [250, 250, 250, 255]);
  // Multi-tone organic object
  drawRect(buf, w, 15, 15, 45, 25, [249, 115, 22, 255]);
  drawRect(buf, w, 30, 22, 20, 12, [30, 41, 59, 255]);
  // Circle shape
  drawCircle(buf, w, 92, 42, 16, [15, 23, 42, 255]);

  const layers: ExtractedLayer[] = [
    {
      id: 'obj-1',
      name: 'Hero Graphic',
      category: 'object',
      shape: 'organic',
      bbox: { x: 12, y: 12, width: 52, height: 32 },
      zIndex: 1,
      visible: true,
      locked: false,
      confidence: 0.95,
      sourceMethod: 'shape-scan',
      cleanup: {
        tolerance: 36,
        edgeFeather: 0,
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        defringe: false,
        preserveMultiColorObject: true,
      },
      motion: {
        preset: 'fly-diagonal',
        startFrame: 0,
        durationFrames: 30,
        damping: 14,
        stiffness: 135,
      },
    },
    {
      id: 'circ-1',
      name: 'Circle Badge',
      category: 'shape',
      shape: 'circle',
      bbox: { x: 74, y: 24, width: 36, height: 36 },
      zIndex: 2,
      visible: true,
      locked: false,
      confidence: 0.96,
      sourceMethod: 'shape-scan',
      cleanup: {
        tolerance: 36,
        edgeFeather: 0,
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        defringe: false,
      },
      motion: {
        preset: 'pop-spring',
        startFrame: 6,
        durationFrames: 30,
        damping: 14,
        stiffness: 135,
      },
    },
  ];

  const config: CompositionConfig = {
    width: w,
    height: h,
    fps: 30,
    durationInFrames: 120,
    backgroundType: 'transparent',
    customBgColor: '#0D1017',
    staggerFrames: 6,
  };

  const spec = analyzeLayersToCodeSpec({ data: buf, width: w, height: h }, layers, config, 'swiss-motion');
  assert.equal(spec.elements.length, 2);
  assert.ok(spec.elements[0].vectorPaths.length >= 1);
  assert.ok(spec.elements[0].vectorPaths[0].d.startsWith('M '));

  const remotionCode = generateRealCodeFromSpec(spec, 'remotion-tsx');
  assert.ok(remotionCode.includes('ConvertedImageScene'));
  assert.ok(remotionCode.includes('<svg'));
  assert.ok(remotionCode.includes('<path'));
  assert.ok(!remotionCode.includes('staticFile('));

  const tailwindCode = generateRealCodeFromSpec(spec, 'react-tailwind');
  assert.ok(tailwindCode.includes('ConvertedGraphicView'));
  assert.ok(tailwindCode.includes('<svg'));
});

test('smartSelectAtPoint and applyTransparentCleanup preserve shaded off-white parts separated by dark outline on white backdrop', () => {
  const w = 160;
  const h = 100;
  const buf = createBuffer(w, h, [255, 255, 255, 255]);

  // Thin dark outline enclosing an off-white shaded fuselage + orange tail + dark engine
  drawRect(buf, w, 30, 32, 90, 26, [38, 42, 48, 255]);
  drawRect(buf, w, 33, 35, 84, 20, [238, 240, 244, 255]); // off-white fuselage (only ~15 RGB diff from white!)
  drawRect(buf, w, 24, 16, 22, 20, [249, 115, 22, 255]);  // orange tail touching fuselage
  drawRect(buf, w, 65, 50, 24, 16, [55, 62, 70, 255]);    // dark engine touching fuselage

  // Clicking on the orange tail at (30, 22) should select the ENTIRE object including off-white fuselage
  const selection = smartSelectAtPoint(buf, w, h, 30, 22, 36);
  assert.ok(selection !== null);
  assert.ok(selection.bbox.width >= 90, `expected whole object width >= 90, got ${selection.bbox.width}`);
  assert.ok(selection.bbox.height >= 45, `expected whole object height >= 45, got ${selection.bbox.height}`);

  // Clean cropped region and ensure off-white fuselage pixel stays opaque (alpha = 255) while backdrop corner is transparent
  const cropW = selection.bbox.width;
  const cropH = selection.bbox.height;
  const crop = new Uint8ClampedArray(cropW * cropH * 4);
  for (let y = 0; y < cropH; y++) {
    for (let x = 0; x < cropW; x++) {
      const srcI = ((selection.bbox.y + y) * w + (selection.bbox.x + x)) * 4;
      const dstI = (y * cropW + x) * 4;
      crop[dstI] = buf[srcI];
      crop[dstI + 1] = buf[srcI + 1];
      crop[dstI + 2] = buf[srcI + 2];
      crop[dstI + 3] = buf[srcI + 3];
    }
  }

  const cleaned = applyTransparentCleanup(crop, cropW, cropH, {
    tolerance: 24,
    edgeFeather: 0,
    punchInteriorHoles: false,
    preserveEnclosedChildren: true,
    defringe: false,
    seedPoint: selection.seedPoint,
    bgColor: [255, 255, 255],
    preserveMultiColorObject: true,
  });

  // Outer pure-white corner must be transparent
  assert.equal(cleaned[3], 0);
  // Off-white fuselage center at (80 - bbox.x, 45 - bbox.y) must stay 100% opaque
  const lx = 80 - selection.bbox.x;
  const ly = 45 - selection.bbox.y;
  assert.equal(cleaned[(ly * cropW + lx) * 4 + 3], 255);
});


