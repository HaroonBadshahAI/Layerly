import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyLayerMasksToRgba,
  computeBrushEdgeMap,
  computeEraserTransferMasks,
  computeSmartBrushSelection,
  createMaskRegionFromFullMask,
  decodeMaskRegionIntoBox,
  decodeRleToBinaryMask,
  encodeBinaryMaskToRle,
  mergeMaskRegions,
} from './layerMasks';

function makeSolidImage(w: number, h: number, r: number, g: number, b: number, a = 255) {
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
  }
  return rgba;
}

function paintRect(
  rgba: Uint8ClampedArray,
  imgW: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  r: number,
  g: number,
  b: number,
  a = 255
) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const idx = (y * imgW + x) * 4;
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = a;
    }
  }
}

test('RLE mask encoding, decoding, and union/subtract round-trip cleanly', () => {
  const w = 10;
  const h = 10;
  const full = new Uint8Array(w * h);
  for (let y = 2; y <= 5; y++) {
    for (let x = 3; x <= 6; x++) {
      full[y * w + x] = 1;
    }
  }

  const rle = encodeBinaryMaskToRle(full);
  const decoded = decodeRleToBinaryMask(rle, w * h);
  assert.deepEqual(Array.from(decoded), Array.from(full));

  const regionA = createMaskRegionFromFullMask(full, w, h);
  assert.ok(regionA);
  assert.deepEqual(regionA.bbox, { x: 3, y: 2, width: 4, height: 4 });

  const fullB = new Uint8Array(w * h);
  for (let y = 4; y <= 7; y++) {
    for (let x = 5; x <= 7; x++) {
      fullB[y * w + x] = 1;
    }
  }
  const regionB = createMaskRegionFromFullMask(fullB, w, h);
  const merged = mergeMaskRegions(regionA, regionB, 'union');
  assert.ok(merged);
  const mergedDecoded = decodeMaskRegionIntoBox(merged, { x: 0, y: 0, width: w, height: h })!;
  assert.equal(mergedDecoded[2 * w + 3], 1);
  assert.equal(mergedDecoded[7 * w + 7], 1);

  const subtracted = mergeMaskRegions(merged, regionB, 'subtract');
  const subDecoded = decodeMaskRegionIntoBox(subtracted, { x: 0, y: 0, width: w, height: h })!;
  assert.equal(subDecoded[2 * w + 3], 1);
  assert.equal(subDecoded[4 * w + 5], 0);
});

test('computeSmartBrushSelection follows object edges and supports add/subtract refinement', () => {
  const w = 80;
  const h = 60;
  const rgba = makeSolidImage(w, h, 248, 249, 250);
  // Blue card object in center
  paintRect(rgba, w, 16, 12, 48, 36, 37, 99, 235);
  const edgeMap = computeBrushEdgeMap(rgba, w, h);

  // Brush stroke near left inside of blue card, with radius overlapping white background edge
  const sel1 = computeSmartBrushSelection({
    rgba,
    edgeMap,
    width: w,
    height: h,
    points: [
      { x: 24, y: 30 },
      { x: 38, y: 30 },
    ],
    brushSize: 28,
    mode: 'add',
  });

  // Interior blue pixels should be selected
  assert.equal(sel1[30 * w + 24], 1);
  assert.equal(sel1[30 * w + 38], 1);
  // White exterior background outside the boundary should NOT bleed in
  assert.equal(sel1[30 * w + 10], 0);
  assert.equal(sel1[8 * w + 30], 0);

  // Expand selection further right on the blue card
  const selExpanded = computeSmartBrushSelection({
    rgba,
    edgeMap,
    width: w,
    height: h,
    points: [{ x: 54, y: 30 }],
    brushSize: 22,
    mode: 'add',
    existingMask: sel1,
  });
  assert.equal(selExpanded[30 * w + 24], 1);
  assert.equal(selExpanded[30 * w + 54], 1);

  // Refine/trim right portion using subtract mode
  const selRefined = computeSmartBrushSelection({
    rgba,
    edgeMap,
    width: w,
    height: h,
    points: [{ x: 54, y: 30 }],
    brushSize: 22,
    mode: 'subtract',
    existingMask: selExpanded,
  });
  assert.equal(selRefined[30 * w + 24], 1);
  assert.equal(selRefined[30 * w + 54], 0);
});

test('Layer eraser removes pixels from child layer and restores exact pixels to parent layer', () => {
  const imgW = 100;
  const imgH = 80;
  const sourceRgba = makeSolidImage(imgW, imgH, 240, 240, 240);
  // Dark card at (10,10,80,60) with orange button inside at (50,30,24,18)
  paintRect(sourceRgba, imgW, 10, 10, 80, 60, 24, 28, 36);
  paintRect(sourceRgba, imgW, 50, 30, 24, 18, 249, 115, 22);

  const cardBbox = { x: 10, y: 10, width: 80, height: 60 };
  const extractCrop = (box: { x: number; y: number; width: number; height: number }) => {
    const crop = new Uint8ClampedArray(box.width * box.height * 4);
    for (let y = 0; y < box.height; y++) {
      for (let x = 0; x < box.width; x++) {
        const srcIdx = ((box.y + y) * imgW + (box.x + x)) * 4;
        const dstIdx = (y * box.width + x) * 4;
        crop[dstIdx] = sourceRgba[srcIdx];
        crop[dstIdx + 1] = sourceRgba[srcIdx + 1];
        crop[dstIdx + 2] = sourceRgba[srcIdx + 2];
        crop[dstIdx + 3] = sourceRgba[srcIdx + 3];
      }
    }
    return crop;
  };

  const cardCrop = extractCrop(cardBbox);

  // Erase the orange button inside the card layer at global (62, 39)
  const transfer = computeEraserTransferMasks({
    targetBbox: cardBbox,
    targetCurrentRgba: cardCrop,
    strokePoints: [{ x: 62, y: 39 }],
    eraserSize: 12,
  });

  assert.ok(transfer.erasedRegion);
  assert.ok(transfer.nextTargetErasedMask);
  assert.ok(transfer.nextParentBbox);
  assert.ok(transfer.nextParentRestoredMask);

  // Re-render card child layer: erased point (62, 39) => local (52, 29) must be transparent!
  const updatedCardRgba = applyLayerMasksToRgba({
    cleanedCropRgba: cardCrop,
    sourceCropRgba: cardCrop,
    bbox: cardBbox,
    erasedMask: transfer.nextTargetErasedMask,
    restoredMask: transfer.nextTargetRestoredMask,
  });
  const localErasedAlpha = updatedCardRgba[(29 * cardBbox.width + 52) * 4 + 3];
  const localIntactAlpha = updatedCardRgba[(5 * cardBbox.width + 5) * 4 + 3];
  assert.equal(localErasedAlpha, 0);
  assert.equal(localIntactAlpha, 255);

  // Re-render parent base layer: erased point (62, 39) must be restored at exact original coordinates & orange RGB!
  const parentCrop = extractCrop(transfer.nextParentBbox);
  const updatedParentRgba = applyLayerMasksToRgba({
    cleanedCropRgba: parentCrop,
    sourceCropRgba: parentCrop,
    bbox: transfer.nextParentBbox,
    isParentBase: true,
    erasedMask: transfer.nextParentErasedMask,
    restoredMask: transfer.nextParentRestoredMask,
  });
  const pLocalX = 62 - transfer.nextParentBbox.x;
  const pLocalY = 39 - transfer.nextParentBbox.y;
  const pIdx = (pLocalY * transfer.nextParentBbox.width + pLocalX) * 4;
  assert.equal(updatedParentRgba[pIdx], 249);
  assert.equal(updatedParentRgba[pIdx + 1], 115);
  assert.equal(updatedParentRgba[pIdx + 2], 22);
  assert.equal(updatedParentRgba[pIdx + 3], 255);

  // Un-erased pixel on card (15, 15) must NOT be duplicated into parent base layer!
  const nonErasedMaskCheck = decodeMaskRegionIntoBox(transfer.nextParentRestoredMask, {
    x: 15,
    y: 15,
    width: 1,
    height: 1,
  })!;
  assert.equal(nonErasedMaskCheck[0], 0);
});
