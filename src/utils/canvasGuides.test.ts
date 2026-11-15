import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAlignBox, computeSnapBox } from './canvasGuides';
import type { PixelBox } from '../types/layers';

test('computeSnapBox snaps to canvas center and sibling edges cleanly', () => {
  const box: PixelBox = { x: 103, y: 50, width: 100, height: 60 };
  const sibling: PixelBox = { x: 300, y: 200, width: 80, height: 40 };

  // Canvas width = 306 -> canvas centerX = 153; box centerX = 153 -> snaps!
  const canvasCenterSnap = computeSnapBox({
    box: { x: 100, y: 50, width: 100, height: 60 },
    otherBoxes: [sibling],
    canvasWidth: 306,
    canvasHeight: 400,
    thresholdPx: 6,
  });
  assert.equal(canvasCenterSnap.snappedBox.x, 103);
  assert.ok(canvasCenterSnap.guides.some((g) => g.axis === 'x' && g.pos === 153));

  // Snap to sibling left edge (x = 300) and sibling bottom edge (y + height = 240)
  const siblingSnap = computeSnapBox({
    box: { x: 296, y: 183, width: 80, height: 60 },
    otherBoxes: [sibling],
    canvasWidth: 800,
    canvasHeight: 600,
    thresholdPx: 6,
  });
  assert.equal(siblingSnap.snappedBox.x, 300);
  assert.equal(siblingSnap.snappedBox.y, 180);
  assert.ok(siblingSnap.guides.some((g) => g.axis === 'x' && g.pos === 300));
  assert.ok(siblingSnap.guides.some((g) => g.axis === 'y' && g.pos === 240));
});

test('computeSnapBox bypasses snapping when disabled is true (Alt key held)', () => {
  const box: PixelBox = { x: 297, y: 182, width: 80, height: 60 };
  const sibling: PixelBox = { x: 300, y: 200, width: 80, height: 40 };

  const res = computeSnapBox({
    box,
    otherBoxes: [sibling],
    canvasWidth: 800,
    canvasHeight: 600,
    thresholdPx: 6,
    disabled: true,
  });
  assert.deepEqual(res.snappedBox, box);
  assert.equal(res.guides.length, 0);
});

test('computeAlignBox handles all 6 canvas alignment operations accurately', () => {
  const box: PixelBox = { x: 40, y: 30, width: 100, height: 50 };
  const cw = 800;
  const ch = 600;

  assert.equal(computeAlignBox(box, cw, ch, 'left').x, 0);
  assert.equal(computeAlignBox(box, cw, ch, 'center-x').x, 350);
  assert.equal(computeAlignBox(box, cw, ch, 'right').x, 700);
  assert.equal(computeAlignBox(box, cw, ch, 'top').y, 0);
  assert.equal(computeAlignBox(box, cw, ch, 'center-y').y, 275);
  assert.equal(computeAlignBox(box, cw, ch, 'bottom').y, 550);
});
