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

  const cssHtmlCode = generateRealCodeFromSpec(spec, 'css-keyframes');
  assert.ok(cssHtmlCode.includes('<!doctype html>'));
  assert.ok(cssHtmlCode.includes('@keyframes lm-pop-in'));
  assert.ok(cssHtmlCode.includes('<div class="lm-scene">'));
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

test('smartSelectAtPoint and scanConnectedComponents isolate dark-on-dark nested UI pill inside black card', () => {
  const w = 180;
  const h = 120;
  const buf = createBuffer(w, h, [255, 255, 255, 255]);

  // Black UI card #1C2127
  drawRect(buf, w, 16, 16, 148, 88, [28, 33, 39, 255]);
  // Subtle 2px border around nested dark pill + dark pill fill #2B313A (very close in color to card!)
  drawRect(buf, w, 34, 42, 76, 30, [62, 70, 82, 255]);
  drawRect(buf, w, 36, 44, 72, 26, [43, 49, 58, 255]);
  // White icon inside the dark pill
  drawRect(buf, w, 46, 52, 10, 10, [255, 255, 255, 255]);

  // Clicking inside the dark pill at (72, 57) must isolate ONLY the nested dark pill, NOT the whole black card
  const pillSel = smartSelectAtPoint(buf, w, h, 72, 57, 36);
  assert.ok(pillSel !== null);
  assert.ok(pillSel.bbox.width >= 68 && pillSel.bbox.width <= 90, `expected pill width ~76, got ${pillSel.bbox.width}`);
  assert.ok(pillSel.bbox.height >= 24 && pillSel.bbox.height <= 42, `expected pill height ~30, got ${pillSel.bbox.height}`);

  // Cropping and cleaning the dark pill must strip the outer #1C2127 card while keeping dark pill + white icon opaque
  const cw = pillSel.bbox.width;
  const ch = pillSel.bbox.height;
  const crop = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const si = ((pillSel.bbox.y + y) * w + (pillSel.bbox.x + x)) * 4;
      const di = (y * cw + x) * 4;
      crop[di] = buf[si];
      crop[di + 1] = buf[si + 1];
      crop[di + 2] = buf[si + 2];
      crop[di + 3] = buf[si + 3];
    }
  }

  const cleaned = applyTransparentCleanup(crop, cw, ch, {
    tolerance: 32,
    edgeFeather: 1,
    punchInteriorHoles: false,
    preserveEnclosedChildren: true,
    defringe: true,
    seedPoint: pillSel.seedPoint,
    bgColor: [255, 255, 255],
  });

  // Outer card pad corner (0, 0) is transparent
  assert.equal(cleaned[3], 0);
  // Dark pill interior stays 100% opaque
  const pIx = 72 - pillSel.bbox.x;
  const pIy = 57 - pillSel.bbox.y;
  assert.equal(cleaned[(pIy * cw + pIx) * 4 + 3], 255);
  // Enclosed white icon inside dark pill stays 100% opaque (even though bgColor is white!)
  const wIx = 50 - pillSel.bbox.x;
  const wIy = 57 - pillSel.bbox.y;
  assert.equal(cleaned[(wIy * cw + wIx) * 4 + 3], 255);

  // Local auto-scan must detect BOTH the outer black card AND the nested dark pill
  const scanned = scanConnectedComponents(buf, w, h, 36, 120);
  assert.ok(scanned.length >= 2, `expected >= 2 regions (card + dark pill), got ${scanned.length}`);
  assert.ok(scanned[0].area > scanned[1].area);
});

test('applyTransparentCleanup keeps enclosed white interior patches solid with smooth edgeFeather', () => {
  const w = 60;
  const h = 60;
  const buf = createBuffer(w, h, [255, 255, 255, 255]);
  // Dark outer shape (like jacket/hair) enclosing a bright white interior patch (like white shirt/highlight)
  drawRect(buf, w, 10, 10, 40, 40, [30, 35, 44, 255]);
  drawRect(buf, w, 20, 20, 20, 20, [255, 255, 255, 255]);

  const cleaned = applyTransparentCleanup(buf, w, h, {
    tolerance: 36,
    edgeFeather: 1,
    punchInteriorHoles: false,
    preserveEnclosedChildren: true,
    defringe: true,
    seedPoint: { x: 15, y: 15 },
    bgColor: [255, 255, 255],
    preserveMultiColorObject: true,
  });

  // Outer canvas white corner is transparent
  assert.equal(cleaned[3], 0);
  // Deep enclosed white patch at (30, 30) remains 100% opaque
  assert.equal(cleaned[(30 * w + 30) * 4 + 3], 255);
  // Smooth boundary pixel on edge (10, 30) has smooth anti-aliased alpha (0 < alpha < 255)
  const edgeAlpha = cleaned[(30 * w + 10) * 4 + 3];
  assert.ok(edgeAlpha > 0 && edgeAlpha < 255, `expected anti-aliased edge alpha in (0,255), got ${edgeAlpha}`);
});

test('smartSelectAtPoint and applyTransparentCleanup isolate entire human with white shirt on off-white backdrop', () => {
  const w = 180;
  const h = 140;
  // Off-white #F9F8F6 studio backdrop with foreground touching bottom edge (like a seated portrait)
  const buf = createBuffer(w, h, [249, 248, 246, 255]);

  // White sticker halo around the person
  drawRect(buf, w, 46, 16, 68, 124, [255, 255, 255, 255]);
  // Dark hair + skin face
  drawRect(buf, w, 66, 20, 28, 14, [32, 28, 26, 255]);
  drawRect(buf, w, 68, 32, 24, 22, [214, 162, 134, 255]);
  // Light/white polo shirt (#ECECEE, very close to #F9F8F6!)
  drawRect(buf, w, 50, 54, 60, 48, [236, 236, 238, 255]);
  // Subtle collar/pocket crease on shirt
  drawRect(buf, w, 74, 58, 8, 14, [196, 198, 204, 255]);
  // Dark trousers reaching bottom of image
  drawRect(buf, w, 52, 102, 56, 38, [34, 38, 46, 255]);

  // Clicking on the white polo shirt at (65, 76) must select the ENTIRE person from hair to pants
  const personSel = smartSelectAtPoint(buf, w, h, 65, 76, 38);
  assert.ok(personSel !== null);
  assert.ok(personSel.bbox.height >= 110, `expected full person height >= 110, got ${personSel.bbox.height}`);
  assert.ok(personSel.bbox.width >= 55, `expected full person width >= 55, got ${personSel.bbox.width}`);

  const cw = personSel.bbox.width;
  const ch = personSel.bbox.height;
  const crop = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const si = ((personSel.bbox.y + y) * w + (personSel.bbox.x + x)) * 4;
      const di = (y * cw + x) * 4;
      crop[di] = buf[si];
      crop[di + 1] = buf[si + 1];
      crop[di + 2] = buf[si + 2];
      crop[di + 3] = buf[si + 3];
    }
  }

  const cleaned = applyTransparentCleanup(crop, cw, ch, {
    tolerance: 36,
    edgeFeather: 1,
    punchInteriorHoles: false,
    preserveEnclosedChildren: true,
    defringe: true,
    seedPoint: personSel.seedPoint,
    bgColor: [249, 248, 246],
    preserveMultiColorObject: true,
  });

  // Top-left off-white backdrop corner is transparent
  assert.equal(cleaned[3], 0);
  // White polo shirt interior at (65 - bbox.x, 76 - bbox.y) stays 100% opaque
  const sx = 65 - personSel.bbox.x;
  const sy = 76 - personSel.bbox.y;
  assert.equal(cleaned[(sy * cw + sx) * 4 + 3], 255);
  // Hair at (80 - bbox.x, 26 - bbox.y) stays 100% opaque
  const hx = 80 - personSel.bbox.x;
  const hy = 26 - personSel.bbox.y;
  assert.equal(cleaned[(hy * cw + hx) * 4 + 3], 255);
});

test('scanConnectedComponents separates stacked backing cards and multi-pill card from overlapping illustration', () => {
  const w = 200;
  const h = 150;
  const buf = createBuffer(w, h, [255, 255, 255, 255]);

  // Airplane above cards (grey body + orange tail) touching backing grey card
  drawRect(buf, w, 50, 22, 110, 32, [215, 218, 224, 255]);
  drawRect(buf, w, 46, 10, 24, 20, [249, 115, 22, 255]);

  // Stacked grey backing card hugging black card and touching airplane belly
  drawRect(buf, w, 30, 52, 115, 76, [188, 192, 198, 255]);

  // Hero black UI card overlapping grey backing card
  drawRect(buf, w, 40, 62, 128, 72, [28, 33, 39, 255]);
  // Two substantial UI pills inside black card
  drawRect(buf, w, 50, 96, 46, 22, [56, 62, 70, 255]);
  drawRect(buf, w, 104, 96, 54, 22, [249, 115, 22, 255]);

  const regions = scanConnectedComponents(buf, w, h, 36, 120);
  // Must detect separate objects: Black Card, Airplane, Grey Backing Card, CONFIRMED pill, 5:45 PM pill (at least 4 distinct layers, NOT merged into one 130x120 block)
  assert.ok(regions.length >= 4, `expected >= 4 separate regions, got ${regions.length}`);
  const maxHeight = Math.max(...regions.map((r) => r.bbox.height));
  assert.ok(
    maxHeight < 110,
    `airplane and cards must not merge into full-height blob (got maxHeight=${maxHeight})`
  );
});

test('smartSelectAtPoint separates full seated person from adjacent bottom-edge table and laptop', () => {
  const w = 220;
  const h = 140;
  const buf = createBuffer(w, h, [249, 245, 244, 255]);

  // Seated person on the left (hair + face + white polo shirt + armchair + dark trousers)
  drawRect(buf, w, 24, 14, 30, 14, [28, 24, 22, 255]);   // hair
  drawRect(buf, w, 26, 26, 26, 20, [218, 166, 138, 255]); // face & neck
  drawRect(buf, w, 12, 46, 62, 48, [232, 228, 232, 255]); // white polo shirt
  drawRect(buf, w, 0, 74, 96, 66, [44, 40, 42, 255]);     // dark armchair + trousers touching bottom

  // Horizontal dark table touching right corner of armchair and running under laptop on right
  drawRect(buf, w, 92, 124, 118, 16, [30, 22, 18, 255]);
  // Dark laptop sitting on table (with enclosed light screen cards inside it)
  drawRect(buf, w, 124, 70, 72, 54, [32, 34, 38, 255]);
  drawRect(buf, w, 132, 78, 56, 36, [210, 214, 220, 255]);

  // Clicking on the white polo shirt must select the FULL person (hair to bottom) without merging laptop
  const personSel = smartSelectAtPoint(buf, w, h, 40, 65, 38);
  assert.ok(personSel !== null);
  assert.ok(personSel.bbox.y <= 18, `expected top near hair <= 18, got ${personSel.bbox.y}`);
  assert.ok(personSel.bbox.height >= 115, `expected full height >= 115, got ${personSel.bbox.height}`);
  assert.ok(
    personSel.bbox.x + personSel.bbox.width <= 125,
    `person must NOT merge into laptop/table on the right (got right edge ${personSel.bbox.x + personSel.bbox.width})`
  );

  // Clicking on the laptop must select the laptop cleanly without swallowing the person
  const laptopSel = smartSelectAtPoint(buf, w, h, 128, 86, 38);
  assert.ok(laptopSel !== null);
  assert.ok(
    laptopSel.bbox.x >= 85,
    `laptop must NOT swallow person on the left (got x=${laptopSel.bbox.x})`
  );
});

test('smartSelectAtPoint and scanConnectedComponents keep corner-overlapping contrasting badge separate from banner and generate erasedMask', () => {
  const w = 240;
  const h = 140;
  const buf = createBuffer(w, h, [249, 245, 244, 255]);

  // Yellow banner (like "Stitch") with dark interior letters
  drawRect(buf, w, 40, 42, 118, 42, [250, 208, 12, 255]);
  drawRect(buf, w, 58, 54, 72, 16, [28, 30, 34, 255]);

  // Red badge (like "FREE") pinned to the top-right corner of the yellow banner with white text
  drawRect(buf, w, 150, 34, 46, 26, [228, 25, 22, 255]);
  drawRect(buf, w, 160, 42, 26, 10, [255, 255, 255, 255]);

  // Clicking on the yellow banner must NOT swallow the red badge
  const bannerSel = smartSelectAtPoint(buf, w, h, 70, 50, 36);
  assert.ok(bannerSel !== null);
  assert.ok(
    bannerSel.bbox.width <= 132,
    `yellow banner must not merge with red badge (got width=${bannerSel.bbox.width})`
  );
  // And bannerSel must carry an erasedMask masking out the red badge corner that pokes into bannerSel.bbox
  assert.ok(bannerSel.erasedMask !== undefined, 'expected bannerSel.erasedMask for overlapping red badge corner');

  // Clicking on the red badge body must select ONLY the red badge
  const badgeSel = smartSelectAtPoint(buf, w, h, 155, 38, 36);
  assert.ok(badgeSel !== null);
  assert.ok(
    badgeSel.bbox.width <= 60 && badgeSel.bbox.height <= 38,
    `red badge must be isolated cleanly (got ${badgeSel.bbox.width}x${badgeSel.bbox.height})`
  );
  assert.ok(badgeSel.erasedMask !== undefined, 'expected badgeSel.erasedMask for overlapping yellow banner corner');
});

test('smartSelectAtPoint keeps laptop separate from gradient corner wave and thin bottom-edge table strip', () => {
  const w = 240;
  const h = 140;
  const buf = createBuffer(w, h, [249, 245, 244, 255]);

  // Laptop in lower-center
  drawRect(buf, w, 90, 72, 92, 56, [34, 36, 40, 255]);
  drawRect(buf, w, 100, 80, 72, 38, [215, 218, 224, 255]);

  // Thin bottom-edge table strip under laptop (height 8px <= 10% of h, aspect > 8)
  drawRect(buf, w, 104, 132, 68, 8, [58, 34, 24, 255]);

  // Multi-band orange decorative corner wave touching right & bottom canvas borders and grazing laptop right edge
  drawRect(buf, w, 180, 84, 60, 56, [248, 118, 28, 255]);
  drawRect(buf, w, 196, 96, 44, 44, [230, 88, 16, 255]);

  const laptopSel = smartSelectAtPoint(buf, w, h, 95, 90, 36);
  assert.ok(laptopSel !== null);
  assert.ok(
    laptopSel.bbox.x + laptopSel.bbox.width <= 192,
    `laptop must not merge with right-corner gradient wave (got maxX=${laptopSel.bbox.x + laptopSel.bbox.width})`
  );
  assert.ok(
    laptopSel.bbox.y + laptopSel.bbox.height <= 136,
    `laptop must not merge with bottom-edge table strip (got maxY=${laptopSel.bbox.y + laptopSel.bbox.height})`
  );
});

