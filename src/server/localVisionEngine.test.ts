import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { detectOpenCvUiAndShapes } from './openCvServerVision';
import {
  scanLayersWithLocalVision,
  segmentBoxWithLocalVision,
  smartSelectWithLocalVision,
} from './localVisionEngine';

test('detectOpenCvUiAndShapes detects UI card, nested pill button, and circle on a dark gradient backdrop', async () => {
  const w = 480;
  const h = 320;
  const rgba = new Uint8ClampedArray(w * h * 4);

  // Dark gradient background (no uniform white border!)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = 18 + Math.round((x / w) * 28);
      rgba[i + 1] = 22 + Math.round((y / h) * 20);
      rgba[i + 2] = 36 + Math.round(((x + y) / (w + h)) * 30);
      rgba[i + 3] = 255;
    }
  }

  // Draw rounded/crisp UI Card (x: 40..280, y: 40..260)
  for (let y = 40; y < 260; y++) {
    for (let x = 40; x < 280; x++) {
      const i = (y * w + x) * 4;
      rgba[i] = 44;
      rgba[i + 1] = 49;
      rgba[i + 2] = 64;
      rgba[i + 3] = 255;
    }
  }

  // Draw nested bright orange Pill Button inside card (x: 70..210, y: 185..225)
  for (let y = 185; y < 225; y++) {
    const dy = y - 205;
    for (let x = 70; x < 210; x++) {
      let inside = true;
      if (x < 90) inside = (x - 90) ** 2 + dy ** 2 <= 20 ** 2;
      else if (x > 190) inside = (x - 190) ** 2 + dy ** 2 <= 20 ** 2;
      if (inside) {
        const i = (y * w + x) * 4;
        rgba[i] = 249;
        rgba[i + 1] = 115;
        rgba[i + 2] = 22;
        rgba[i + 3] = 255;
      }
    }
  }

  // Draw bright teal Circle Shape (cx: 380, cy: 140, r: 46)
  for (let y = 90; y <= 190; y++) {
    for (let x = 330; x <= 430; x++) {
      if ((x - 380) ** 2 + (y - 140) ** 2 <= 46 ** 2) {
        const i = (y * w + x) * 4;
        rgba[i] = 20;
        rgba[i + 1] = 184;
        rgba[i + 2] = 166;
        rgba[i + 3] = 255;
      }
    }
  }

  const res = await detectOpenCvUiAndShapes(rgba, w, h);
  assert.ok(res.candidates.length >= 3, `Expected >= 3 OpenCV contours, got ${res.candidates.length}`);

  const hasCard = res.candidates.some(
    (c) => c.bbox.x <= 50 && c.bbox.y <= 50 && c.bbox.width >= 220 && c.bbox.height >= 200
  );
  const hasPill = res.candidates.some(
    (c) =>
      c.bbox.x >= 60 &&
      c.bbox.x <= 80 &&
      c.bbox.y >= 175 &&
      c.bbox.width >= 120 &&
      c.bbox.width <= 160 &&
      c.selectionMask
  );
  const hasCircle = res.candidates.some(
    (c) =>
      c.shape === 'circle' &&
      c.bbox.x >= 325 &&
      c.bbox.x <= 345 &&
      c.bbox.width >= 82 &&
      c.bbox.width <= 102
  );

  assert.ok(hasCard, 'Should detect UI card on dark gradient backdrop');
  assert.ok(hasPill, 'Should detect nested orange pill button inside card');
  assert.ok(hasCircle, 'Should detect standalone circle shape with circle classification');
});

test('scanLayersWithLocalVision, smartSelectWithLocalVision, and segmentBoxWithLocalVision run cleanly on real scene image', async () => {
  const imgPath = path.resolve(
    process.cwd(),
    'public/assets/aistudio/288FF844-B718-4FD9-9B50-78BD528BAD1E_7e1872bd.png'
  );
  const imgBuf = await fs.readFile(imgPath);
  const dataUrl = `data:image/png;base64,${imgBuf.toString('base64')}`;

  const scan = await scanLayersWithLocalVision(dataUrl, 'all');
  assert.ok(scan.layers.length >= 5, `Expected >= 5 fused layers, got ${scan.layers.length}`);

  const names = scan.layers.map((l) => l.name.toLowerCase());
  assert.ok(
    names.some((n) => n.includes('person')),
    `Expected DETR+SlimSAM to detect Person, got: ${names.join(', ')}`
  );
  assert.ok(
    names.some((n) => n.includes('laptop')),
    `Expected DETR+SlimSAM to detect Laptop, got: ${names.join(', ')}`
  );
  assert.ok(
    scan.layers.some((l) => l.category === 'ui-element' && l.selectionMask),
    'Expected OpenCV UI elements with selectionMask'
  );
  const personLayer = scan.layers.find((l) => l.name.toLowerCase().includes('person'));
  assert.ok(personLayer?.selectionMask, 'Person layer must carry pixel-accurate SlimSAM selectionMask');

  // Smart Select click directly on person (x=250/1000, y=550/1000) using cached embeddings
  const smartPerson = await smartSelectWithLocalVision(dataUrl, 250, 550);
  assert.ok(smartPerson, 'Smart Select must return a layer at (250, 550)');
  assert.ok(smartPerson.selectionMask, 'Smart Select must include SlimSAM/OpenCV selectionMask');
  assert.ok(smartPerson.bbox.width > 200 && smartPerson.bbox.height > 300);

  // Box Crop around laptop (xmin=475, ymin=575, xmax=910, ymax=975)
  const boxed = await segmentBoxWithLocalVision(dataUrl, {
    xmin: 475,
    ymin: 575,
    xmax: 910,
    ymax: 975,
  });
  assert.ok(boxed, 'segmentBoxWithLocalVision must return foreground mask inside crop box');
  assert.ok(boxed.selectionMask, 'Box Crop must include foreground selectionMask');
});
