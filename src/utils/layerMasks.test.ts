import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyLayerMasksToRgba,
  computeBrushEdgeMap,
  computeEraserTransferMasks,
  computeInsertZOrderForOuterLayer,
  computeSmartBrushSelection,
  createMaskRegionFromFullMask,
  decodeMaskRegionIntoBox,
  decodeRleToBinaryMask,
  encodeBinaryMaskToRle,
  findEnclosedChildLayers,
  mergeMaskRegions,
  morphologicalExpandOrContractMask,
} from './layerMasks';
import { buildRagObjectMaskAtPoints, runObjectRagSegmentation } from './segmentation';
import type { ExtractedLayer } from '../types/layers';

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

test('Whole-object Smart Brush expands from a small stroke to cover complete object while excluding cropped inner mask', () => {
  const w = 200;
  const h = 140;
  const rgba = makeSolidImage(w, h, 248, 248, 246);

  // Large yellow banner at (20, 20, 140, 90)
  paintRect(rgba, w, 20, 20, 140, 90, 250, 204, 21);
  // Dark enclosed label inside banner at (50, 50, 40, 20)
  paintRect(rgba, w, 50, 50, 40, 20, 17, 24, 39);
  // Red badge already cropped into a separate inner layer at (115, 28, 36, 22)
  paintRect(rgba, w, 115, 28, 36, 22, 239, 68, 68);
  // Separate blue pill outside on the right at (170, 50, 22, 40)
  paintRect(rgba, w, 170, 50, 22, 40, 37, 99, 235);

  const edgeMap = computeBrushEdgeMap(rgba, w, h);

  // Exclude already-cropped red badge mask
  const excludeMask = new Uint8Array(w * h);
  for (let y = 28; y < 50; y++) {
    for (let x = 115; x < 151; x++) {
      excludeMask[y * w + x] = 1;
    }
  }

  // Brush a tiny short stroke only on the far-left edge (28..38, 65) of the 140x90 yellow banner!
  const sel = computeSmartBrushSelection({
    rgba,
    edgeMap,
    width: w,
    height: h,
    points: [
      { x: 28, y: 65 },
      { x: 38, y: 65 },
    ],
    brushSize: 16,
    mode: 'add',
    autoCompleteObject: true,
    excludeMask,
    canvasBgColor: [248, 248, 246],
  });

  // Entire yellow banner far to the right (145, 95) and top-right (154, 26) must be covered automatically!
  assert.equal(sel[65 * w + 28], 1);
  assert.equal(sel[95 * w + 145], 1);
  assert.equal(sel[26 * w + 154], 1);
  // Enclosed non-excluded label text inside the banner (70, 60) must be included cleanly
  assert.equal(sel[60 * w + 70], 1);
  // Already-cropped red badge in excludeMask (130, 38) MUST stay excluded (0)
  assert.equal(sel[38 * w + 130], 0);
  // Exterior background (10, 10) and separate blue pill (180, 70) must stay unselected (0)
  assert.equal(sel[10 * w + 10], 0);
  assert.equal(sel[70 * w + 180], 0);
});

test('buildRagObjectMaskAtPoints expands brush stroke across full multi-color object cleanly', () => {
  const w = 160;
  const h = 110;
  const rgba = makeSolidImage(w, h, 250, 250, 250);
  // Multi-color unified object: grey body + orange tail touching it
  paintRect(rgba, w, 40, 40, 80, 30, 180, 186, 194);
  paintRect(rgba, w, 34, 22, 22, 24, 249, 115, 22);

  const rag = runObjectRagSegmentation(rgba, w, h, 36);
  const edgeMap = computeBrushEdgeMap(rgba, w, h);

  // Brush ONLY on the orange tail at (42, 30)
  const ragMask = buildRagObjectMaskAtPoints(rag, rgba, edgeMap, w, h, [{ x: 42, y: 30 }]);
  assert.ok(ragMask);

  const combined = computeSmartBrushSelection({
    rgba,
    edgeMap,
    width: w,
    height: h,
    points: [{ x: 42, y: 30 }],
    brushSize: 16,
    mode: 'add',
    autoCompleteObject: true,
    ragGuideMask: ragMask,
    canvasBgColor: [250, 250, 250],
  });

  // Both orange tail AND grey body far to the right (105, 55) are selected as one complete object
  assert.equal(combined[30 * w + 42], 1);
  assert.equal(combined[55 * w + 105], 1);
  // White exterior corner stays unselected
  assert.equal(combined[10 * w + 10], 0);
});

test('applyLayerMasksToRgba applies smooth anti-aliased edges on Smart Brush selectionMask', () => {
  const w = 40;
  const h = 40;
  const crop = makeSolidImage(w, h, 250, 250, 250);
  paintRect(crop, w, 8, 8, 24, 24, 249, 115, 22);

  const mask = new Uint8Array(w * h);
  for (let y = 8; y < 32; y++) {
    for (let x = 8; x < 32; x++) {
      mask[y * w + x] = 1;
    }
  }
  const region = createMaskRegionFromFullMask(mask, w, h)!;
  const rendered = applyLayerMasksToRgba({
    cleanedCropRgba: crop,
    sourceCropRgba: crop,
    bbox: { x: 0, y: 0, width: w, height: h },
    selectionMask: region,
  });

  // Interior stays 100% solid opaque
  assert.equal(rendered[(20 * w + 20) * 4 + 3], 255);
  // Exterior stays transparent
  assert.equal(rendered[(2 * w + 2) * 4 + 3], 0);
  // Contour rim pixel at (8, 20) gets smooth anti-aliased alpha in (0, 255)
  const rimAlpha = rendered[(20 * w + 8) * 4 + 3];
  assert.ok(rimAlpha > 0 && rimAlpha < 255, `expected smooth rim alpha in (0,255), got ${rimAlpha}`);
});

test('findEnclosedChildLayers and computeInsertZOrderForOuterLayer exclude already-cropped inner layers', () => {
  const innerPill: ExtractedLayer = {
    id: 'inner-pill',
    name: 'FREE Red Badge',
    category: 'ui-element',
    shape: 'pill',
    bbox: { x: 180, y: 40, width: 60, height: 28 },
    zIndex: 1,
    visible: true,
    locked: false,
    confidence: 0.96,
    sourceMethod: 'smart-select',
    cleanup: {
      tolerance: 36,
      edgeFeather: 1,
      punchInteriorHoles: false,
      preserveEnclosedChildren: true,
      defringe: true,
    },
    motion: {
      preset: 'pop-spring',
      startFrame: 0,
      durationFrames: 30,
      damping: 14,
      stiffness: 135,
    },
  };

  const outerBannerBox = { x: 80, y: 30, width: 190, height: 90 };
  const enclosed = findEnclosedChildLayers(outerBannerBox, [innerPill]);
  assert.equal(enclosed.length, 1);
  assert.equal(enclosed[0].id, 'inner-pill');

  const zPlan = computeInsertZOrderForOuterLayer([innerPill], enclosed);
  assert.ok(zPlan);
  // Outer banner should insert at zIndex <= innerPill's current zIndex (1), bumping innerPill above it (+1 -> 2)
  assert.equal(zPlan.outerZIndex, 1);
  assert.equal(zPlan.zShiftThreshold, 1);

  // Applying innerPill's opaque region as erasedMask on outer banner carves innerPill cleanly out
  const w = outerBannerBox.width;
  const h = outerBannerBox.height;
  const outerCrop = makeSolidImage(w, h, 250, 204, 21);
  const innerMask = new Uint8Array(innerPill.bbox.width * innerPill.bbox.height).fill(1);
  const innerRegion = { bbox: innerPill.bbox, rle: encodeBinaryMaskToRle(innerMask) };
  const outerRendered = applyLayerMasksToRgba({
    cleanedCropRgba: outerCrop,
    sourceCropRgba: outerCrop,
    bbox: outerBannerBox,
    erasedMask: innerRegion,
  });

  // Pixel inside innerPill at global (200, 52) => local (120, 22) must be transparent (0)
  assert.equal(outerRendered[(22 * w + 120) * 4 + 3], 0);
  // Pixel on outer banner away from innerPill at global (100, 70) => local (20, 40) remains solid (255)
  assert.equal(outerRendered[(40 * w + 20) * 4 + 3], 255);
});

test('morphologicalExpandOrContractMask expands and contracts binary masks accurately', () => {
  const w = 15;
  const h = 15;
  const mask = new Uint8Array(w * h);
  for (let y = 5; y < 10; y++) {
    for (let x = 5; x < 10; x++) {
      mask[y * w + x] = 1;
    }
  }

  const expanded = morphologicalExpandOrContractMask(mask, w, h, 2);
  // Original interior remains 1
  assert.equal(expanded[7 * w + 7], 1);
  // 2px outside original rect (x=3, y=7) becomes 1
  assert.equal(expanded[7 * w + 3], 1);
  // 3px outside original rect (x=2, y=7) stays 0
  assert.equal(expanded[7 * w + 2], 0);

  const contracted = morphologicalExpandOrContractMask(mask, w, h, -2);
  // Center (7,7) remains 1
  assert.equal(contracted[7 * w + 7], 1);
  // Rim (5,7) and 1px inner ring (6,7) become 0 after -2px erosion
  assert.equal(contracted[7 * w + 5], 0);
  assert.equal(contracted[7 * w + 6], 0);
});

test('applyLayerMasksToRgba honors edgeFeather=0 crisp edge, defringe, and maskExpand on selectionMask', () => {
  const w = 32;
  const h = 32;
  const crop = makeSolidImage(w, h, 255, 255, 255);
  // Paint orange square with white-tinted fringe at x=8..23, y=8..23
  paintRect(crop, w, 6, 6, 20, 20, 240, 120, 40);

  const mask = new Uint8Array(w * h);
  for (let y = 8; y < 24; y++) {
    for (let x = 8; x < 24; x++) {
      mask[y * w + x] = 1;
    }
  }
  const region = createMaskRegionFromFullMask(mask, w, h)!;

  // edgeFeather = 0 keeps crisp 255 alpha right on rim pixel (8, 16)
  const crisp = applyLayerMasksToRgba({
    cleanedCropRgba: crop,
    sourceCropRgba: crop,
    bbox: { x: 0, y: 0, width: w, height: h },
    selectionMask: region,
    edgeFeather: 0,
    defringe: false,
    maskExpand: 0,
  });
  assert.equal(crisp[(16 * w + 8) * 4 + 3], 255);
  assert.equal(crisp[(16 * w + 7) * 4 + 3], 0);

  // maskExpand = 2 grows selection outward to (6, 16)
  const expanded = applyLayerMasksToRgba({
    cleanedCropRgba: crop,
    sourceCropRgba: crop,
    bbox: { x: 0, y: 0, width: w, height: h },
    selectionMask: region,
    edgeFeather: 0,
    defringe: false,
    maskExpand: 2,
  });
  assert.equal(expanded[(16 * w + 6) * 4 + 3], 255);
  assert.equal(expanded[(16 * w + 5) * 4 + 3], 0);

  // maskExpand = -2 shrinks selection inward so (8, 16) and (9, 16) become transparent
  const contracted = applyLayerMasksToRgba({
    cleanedCropRgba: crop,
    sourceCropRgba: crop,
    bbox: { x: 0, y: 0, width: w, height: h },
    selectionMask: region,
    edgeFeather: 0,
    defringe: false,
    maskExpand: -2,
  });
  assert.equal(contracted[(16 * w + 8) * 4 + 3], 0);
  assert.equal(contracted[(16 * w + 9) * 4 + 3], 0);
  assert.equal(contracted[(16 * w + 10) * 4 + 3], 255);
});

test('computeSmartBrushSelection prunes tiny disconnected rag specks away from stroke without expanding bbox', () => {
  const w = 120;
  const h = 80;
  const rgba = makeSolidImage(w, h, 248, 248, 248);
  // Target red pill on the right at (70, 25, 36, 22)
  paintRect(rgba, w, 70, 25, 36, 22, 239, 68, 68);
  // Tiny 2x2 stray spot on the far left at (12, 60)
  paintRect(rgba, w, 12, 60, 2, 2, 239, 68, 68);

  const edgeMap = computeBrushEdgeMap(rgba, w, h);
  const ragGuideMask = new Uint8Array(w * h);
  for (let y = 25; y < 47; y++) {
    for (let x = 70; x < 106; x++) {
      ragGuideMask[y * w + x] = 1;
    }
  }
  // Simulate stray 2x2 RAG leak on far left
  ragGuideMask[60 * w + 12] = 1;
  ragGuideMask[60 * w + 13] = 1;
  ragGuideMask[61 * w + 12] = 1;
  ragGuideMask[61 * w + 13] = 1;

  const sel = computeSmartBrushSelection({
    rgba,
    edgeMap,
    width: w,
    height: h,
    points: [{ x: 88, y: 36 }],
    brushSize: 16,
    mode: 'add',
    autoCompleteObject: true,
    ragGuideMask,
    canvasBgColor: [248, 248, 248],
  });

  const region = createMaskRegionFromFullMask(sel, w, h);
  assert.ok(region);
  // Bounding box stays tightly around (70, 25, 36, 22) rather than stretching to x=12!
  assert.ok(region.bbox.x >= 68, `expected tight bbox.x >= 68, got ${region.bbox.x}`);
  assert.equal(sel[60 * w + 12], 0);
});

test('applyLayerMasksToRgba applies soft erasedFeather falloff along erasedMask edge while keeping erased center alpha 0', () => {
  const w = 30;
  const h = 30;
  const crop = makeSolidImage(w, h, 37, 99, 235);

  const erasedFull = new Uint8Array(w * h);
  for (let y = 10; y < 20; y++) {
    for (let x = 10; x < 20; x++) {
      erasedFull[y * w + x] = 1;
    }
  }
  const erasedMask = createMaskRegionFromFullMask(erasedFull, w, h)!;

  const softened = applyLayerMasksToRgba({
    cleanedCropRgba: crop,
    sourceCropRgba: crop,
    bbox: { x: 0, y: 0, width: w, height: h },
    erasedMask,
    erasedFeather: 2,
  });

  // Erased interior stays strictly 0
  assert.equal(softened[(15 * w + 15) * 4 + 3], 0);
  // Pixel 1px adjacent to erased border (x=9, y=15) gets partial feathered alpha in (0, 255)
  const rimAlpha = softened[(15 * w + 9) * 4 + 3];
  assert.ok(rimAlpha > 0 && rimAlpha < 255, `expected feathered rim alpha in (0,255), got ${rimAlpha}`);
  // Pixel far outside erased region (x=2, y=15) remains full 255
  assert.equal(softened[(15 * w + 2) * 4 + 3], 255);
});

test('computeSmartBrushSelection subtract mode cleanly removes contrasting text/detail pixels under brush tip', () => {
  const w = 60;
  const h = 40;
  const rgba = makeSolidImage(w, h, 245, 246, 248);
  // Blue card with dark contrasting bar inside
  paintRect(rgba, w, 10, 8, 40, 24, 37, 99, 235);
  paintRect(rgba, w, 24, 15, 12, 10, 15, 23, 42);
  const edgeMap = computeBrushEdgeMap(rgba, w, h);

  const fullSelection = computeSmartBrushSelection({
    rgba,
    edgeMap,
    width: w,
    height: h,
    points: [{ x: 16, y: 20 }],
    brushSize: 18,
    mode: 'add',
    autoCompleteObject: true,
    canvasBgColor: [245, 246, 248],
  });
  assert.equal(fullSelection[20 * w + 30], 1);

  // Brush subtract directly across the contrasting dark bar at (30, 20)
  const trimmed = computeSmartBrushSelection({
    rgba,
    edgeMap,
    width: w,
    height: h,
    points: [{ x: 30, y: 20 }],
    brushSize: 20,
    mode: 'subtract',
    existingMask: fullSelection,
  });

  // Contrasting core pixel directly under subtract brush must be removed (0)
  assert.equal(trimmed[20 * w + 30], 0);
  // Left side of card remains selected (1)
  assert.equal(trimmed[20 * w + 14], 1);
});
