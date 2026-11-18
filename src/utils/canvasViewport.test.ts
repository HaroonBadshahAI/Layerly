import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampZoom,
  computeAnchoredScroll,
  computeFitZoom,
  computeStagePixelSize,
  computeZoomToSelection,
  stepZoom,
} from './canvasViewport';

test('clampZoom bounds zoom cleanly between 0.1 and 8.0', () => {
  assert.equal(clampZoom(0.01), 0.1);
  assert.equal(clampZoom(12), 8);
  assert.equal(clampZoom(1.234), 1.23);
  assert.equal(clampZoom(Number.NaN), 1);
});

test('stepZoom advances and retreats through crisp studio preset stops', () => {
  assert.equal(stepZoom(1, 'in'), 1.5);
  assert.equal(stepZoom(1.5, 'in'), 2);
  assert.equal(stepZoom(6, 'in'), 8);
  assert.equal(stepZoom(8, 'in'), 8);

  assert.equal(stepZoom(1, 'out'), 0.75);
  assert.equal(stepZoom(0.75, 'out'), 0.5);
  assert.equal(stepZoom(0.25, 'out'), 0.1);
  assert.equal(stepZoom(0.1, 'out'), 0.1);
});

test('computeFitZoom scales stage cleanly to fit inside viewport without clipping', () => {
  // Landscape 1600x900 in 900x700 viewport with 48px padding -> avail 804x604
  const zoom = computeFitZoom({
    viewportWidth: 900,
    viewportHeight: 700,
    imageWidth: 1600,
    imageHeight: 900,
    baseWidth: 780,
    padding: 48,
  });
  const size = computeStagePixelSize(1600, 900, zoom, 780);
  assert.ok(size.width <= 804 + 2);
  assert.ok(size.height <= 604 + 2);
  assert.ok(zoom >= 0.95 && zoom <= 1.1);

  // Tall portrait 600x1600 in 900x500 viewport -> constrained by height
  const tallZoom = computeFitZoom({
    viewportWidth: 900,
    viewportHeight: 500,
    imageWidth: 600,
    imageHeight: 1600,
    baseWidth: 780,
    padding: 48,
  });
  const tallSize = computeStagePixelSize(600, 1600, tallZoom, 780);
  assert.ok(tallSize.height <= 404 + 2);
});

test('computeAnchoredScroll keeps normalized stage point fixed under cursor', () => {
  // Stage zoomed to 1560x878 inside 800x600 viewport, cursor at (400, 300) over normalized (0.25, 0.5)
  const { scrollLeft, scrollTop } = computeAnchoredScroll({
    normX: 0.25,
    normY: 0.5,
    stageWidth: 1560,
    stageHeight: 878,
    viewportWidth: 800,
    viewportHeight: 600,
    pointerOffsetX: 400,
    pointerOffsetY: 300,
    stagePadding: 32,
  });
  // stageLeft = 32, targetX = 32 + 0.25*1560 = 422 -> scrollLeft = 422 - 400 = 22
  assert.equal(scrollLeft, 22);
  // stageTop = 32, targetY = 32 + 0.5*878 = 471 -> scrollTop = 471 - 300 = 171
  assert.equal(scrollTop, 171);
});

test('computeZoomToSelection zooms and centers selected layer bbox inside viewport', () => {
  const res = computeZoomToSelection({
    bbox: { x: 1200, y: 600, width: 200, height: 150 },
    imageWidth: 1600,
    imageHeight: 900,
    viewportWidth: 800,
    viewportHeight: 600,
    baseWidth: 780,
  });
  assert.ok(res.zoom > 2);
  assert.ok(res.scrollLeft > 0);
  assert.ok(res.scrollTop > 0);
});
