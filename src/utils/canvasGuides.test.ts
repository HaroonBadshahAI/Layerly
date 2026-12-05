import test from 'node:test';
import assert from 'node:assert/strict';
import { computeAlignBox, computeSnapBox, computeSnapResizeBox } from './canvasGuides';
import type { PixelBox } from '../types/layers';

test('computeSnapBox snaps to canvas center and sibling edges cleanly with rich metadata', () => {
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
  const gxCenter = canvasCenterSnap.guides.find((g) => g.axis === 'x' && g.pos === 153);
  assert.ok(gxCenter);
  assert.equal(gxCenter.kind, 'canvas-center');
  assert.equal(gxCenter.label, 'Canvas Center');
  assert.equal(gxCenter.spanStart, 0);
  assert.equal(gxCenter.spanEnd, 400);

  // Unequal width box snaps left edge to sibling left edge (x = 300) and top to sibling bottom (y = 240)
  const siblingEdgeSnap = computeSnapBox({
    box: { x: 296, y: 243, width: 110, height: 60 },
    otherBoxes: [sibling],
    canvasWidth: 800,
    canvasHeight: 600,
    thresholdPx: 6,
  });
  assert.equal(siblingEdgeSnap.snappedBox.x, 300);
  assert.equal(siblingEdgeSnap.snappedBox.y, 240);
  const gxEdge = siblingEdgeSnap.guides.find((g) => g.axis === 'x' && g.pos === 300);
  const gyEdge = siblingEdgeSnap.guides.find((g) => g.axis === 'y' && g.pos === 240);
  assert.ok(gxEdge);
  assert.ok(gyEdge);
  assert.equal(gxEdge.kind, 'layer-edge');
  assert.equal(gxEdge.label, 'Edge Align');
  assert.equal(gxEdge.spanStart, 200);
  assert.equal(gxEdge.spanEnd, 300);
  assert.ok(gxEdge.anchors.length >= 2);
});

test('computeSnapBox aligns center-to-center across layers and prefers center axis on equal-width match', () => {
  const anchorLayer: PixelBox = { x: 100, y: 80, width: 100, height: 40 }; // centerX=150
  const draggedBox: PixelBox = { x: 117, y: 320, width: 60, height: 40 }; // centerX=147 (dx=+3 -> 150)

  const res = computeSnapBox({
    box: draggedBox,
    otherBoxes: [anchorLayer],
    canvasWidth: 800,
    canvasHeight: 600,
    thresholdPx: 6,
  });
  assert.equal(res.snappedBox.x, 120); // centerX = 120 + 30 = 150
  const gx = res.guides.find((g) => g.axis === 'x');
  assert.ok(gx);
  assert.equal(gx.pos, 150);
  assert.equal(gx.kind, 'layer-center');
  assert.equal(gx.sourceEdge, 'center');
  assert.equal(gx.targetEdge, 'center');
  assert.equal(gx.label, 'Center Align');
  assert.equal(gx.spanStart, 80);
  assert.equal(gx.spanEnd, 360);
  assert.equal(gx.anchors.length, 2);

  // Equal width match (80px vs 80px) prefers Center Align axis cleanly
  const sibling: PixelBox = { x: 300, y: 200, width: 80, height: 40 };
  const equalWidthSnap = computeSnapBox({
    box: { x: 296, y: 183, width: 80, height: 60 },
    otherBoxes: [sibling],
    canvasWidth: 800,
    canvasHeight: 600,
    thresholdPx: 6,
  });
  assert.equal(equalWidthSnap.snappedBox.x, 300);
  assert.equal(equalWidthSnap.snappedBox.y, 180);
  assert.ok(
    equalWidthSnap.guides.some(
      (g) => g.axis === 'x' && g.pos === 340 && g.label === 'Center Align'
    )
  );
});

test('computeSnapResizeBox snaps active resize edges to sibling edges and centers', () => {
  const sibling: PixelBox = { x: 300, y: 120, width: 100, height: 80 }; // left=300, centerX=350, right=400, bottom=200
  const origBox: PixelBox = { x: 100, y: 120, width: 120, height: 60 }; // right=220, bottom=180

  // Dragging 'se' handle so right moves near 300 (220 + 77 = 297 -> snaps to 300) and bottom moves near 200 (180 + 23 = 203 -> snaps to 200)
  const res = computeSnapResizeBox({
    origBox,
    handle: 'se',
    dx: 77,
    dy: 23,
    otherBoxes: [sibling],
    canvasWidth: 800,
    canvasHeight: 600,
    thresholdPx: 6,
  });

  assert.equal(res.snappedBox.width, 200); // right = 300
  assert.equal(res.snappedBox.height, 80); // bottom = 200
  assert.ok(res.guides.some((g) => g.axis === 'x' && g.pos === 300 && g.label === 'Edge Align'));
  assert.ok(res.guides.some((g) => g.axis === 'y' && g.pos === 200 && g.label === 'Edge Align'));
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
