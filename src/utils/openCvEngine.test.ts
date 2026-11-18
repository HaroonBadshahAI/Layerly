import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyOpenCvGuidedAlphaMatte,
  inpaintTeleaRegion,
  runOpenCvGrabCutMask,
} from './openCvEngine';

test('runOpenCvGrabCutMask isolates a multi-color foreground object on a two-tone background', () => {
  const width = 32;
  const height = 32;
  const rgba = new Uint8ClampedArray(width * height * 4);

  // Fill background with a vertical gradient from dark slate (28,32,44) to navy (42,48,68)
  for (let y = 0; y < height; y++) {
    const t = y / (height - 1);
    const br = Math.round(28 + t * 14);
    const bg = Math.round(32 + t * 16);
    const bb = Math.round(44 + t * 24);
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx] = br;
      rgba[idx + 1] = bg;
      rgba[idx + 2] = bb;
      rgba[idx + 3] = 255;
    }
  }

  // Paint a two-color foreground badge in the center (x: 8..23, y: 8..23):
  // top half bright orange (249,115,22), bottom half crisp white (248,250,252)
  for (let y = 8; y <= 23; y++) {
    for (let x = 8; x <= 23; x++) {
      const idx = (y * width + x) * 4;
      if (y < 16) {
        rgba[idx] = 249;
        rgba[idx + 1] = 115;
        rgba[idx + 2] = 22;
      } else {
        rgba[idx] = 248;
        rgba[idx + 1] = 250;
        rgba[idx + 2] = 252;
      }
      rgba[idx + 3] = 255;
    }
  }

  const mask = runOpenCvGrabCutMask(rgba, width, height, undefined, 2);

  // Exterior border pixels must be 0 (background)
  assert.equal(mask[0], 0);
  assert.equal(mask[width - 1], 0);
  assert.equal(mask[(height - 1) * width], 0);

  // Both orange and white foreground halves must be 1 (foreground)
  assert.equal(mask[11 * width + 15], 1);
  assert.equal(mask[20 * width + 15], 1);
});

test('applyOpenCvGuidedAlphaMatte smooths boundary staircase alpha while keeping interior 100% opaque', () => {
  const width = 20;
  const height = 20;
  const rgba = new Uint8ClampedArray(width * height * 4);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const inside = x >= 4 && x <= 15 && y >= 4 && y <= 15;
      rgba[idx] = inside ? 240 : 20;
      rgba[idx + 1] = inside ? 110 : 24;
      rgba[idx + 2] = inside ? 30 : 32;
      rgba[idx + 3] = inside ? 255 : 0;
    }
  }

  applyOpenCvGuidedAlphaMatte(rgba, width, height);

  // Deep interior pixel stays strictly 255
  assert.equal(rgba[(10 * width + 10) * 4 + 3], 255);
  // Deep exterior pixel stays strictly 0
  assert.equal(rgba[(0 * width + 0) * 4 + 3], 0);
  // Corner boundary pixel gets anti-aliased (< 255 and > 0)
  const cornerAlpha = rgba[(4 * width + 4) * 4 + 3];
  assert.ok(cornerAlpha > 120 && cornerAlpha < 255, `Expected anti-aliased corner alpha, got ${cornerAlpha}`);
});

test('inpaintTeleaRegion heals a foreground hole seamlessly from surrounding background pixels', () => {
  const width = 28;
  const height = 28;
  const rgba = new Uint8ClampedArray(width * height * 4);
  const holeMask = new Uint8Array(width * height);

  // Background is a clean studio slate (36, 40, 52)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      rgba[idx] = 36;
      rgba[idx + 1] = 40;
      rgba[idx + 2] = 52;
      rgba[idx + 3] = 255;
    }
  }

  // Stamp a bright orange button in the middle (x: 10..17, y: 10..17) and mark it in holeMask
  for (let y = 10; y <= 17; y++) {
    for (let x = 10; x <= 17; x++) {
      const pos = y * width + x;
      const idx = pos * 4;
      rgba[idx] = 255;
      rgba[idx + 1] = 90;
      rgba[idx + 2] = 0;
      rgba[idx + 3] = 255;
      holeMask[pos] = 1;
    }
  }

  const healed = inpaintTeleaRegion(rgba, width, height, holeMask, 5);
  const centerIdx = (14 * width + 14) * 4;
  assert.ok(Math.abs(healed[centerIdx] - 36) <= 3);
  assert.ok(Math.abs(healed[centerIdx + 1] - 40) <= 3);
  assert.ok(Math.abs(healed[centerIdx + 2] - 52) <= 3);
  assert.equal(healed[centerIdx + 3], 255);
});
