import type {
  LayerCategory,
  LayerMaskRegion,
  MotionPreset,
  PixelBox,
  ScanFilterMode,
  ShapeGeometry,
} from '../types/layers';
import { createMaskRegionFromSubMask } from './layerMasks';
import { cleanBinaryMaskSpecks, computeBoxIoU } from './segmentation';

export type VisionDetectionSource =
  | 'neural-object'
  | 'sam-mask'
  | 'opencv-ui'
  | 'opencv-shape'
  | 'opencv-text';

export interface VisionCandidate {
  name: string;
  category: LayerCategory;
  shape: ShapeGeometry;
  bbox: PixelBox;
  confidence: number;
  source: VisionDetectionSource;
  selectionMask?: LayerMaskRegion;
  isMultiColorObject?: boolean;
  punchInteriorHoles?: boolean;
  preserveEnclosedChildren?: boolean;
  preset?: MotionPreset;
}

export interface SnappedMaskResult {
  bbox: PixelBox;
  selectionMask: LayerMaskRegion;
  foregroundCount: number;
  fillRatio: number;
}

export {
  analyzeMaskShapeMetrics,
  classifyContourGeometry,
  formatShapeLayerLabel,
  type MaskShapeMetrics,
} from './maskGeometry';

/**
 * Seals 1px boundary gaps via 3x3 morphological closing and flood-fills enclosed
 * interior holes reachable only from inside the object silhouette (never exterior background).
 */
export function closeAndFillInteriorHoles(
  mask: Uint8Array,
  width: number,
  height: number
): Uint8Array {
  const total = width * height;
  if (width < 3 || height < 3 || mask.length < total) {
    return new Uint8Array(mask.subarray(0, total));
  }

  // 1-pass 3x3 morphological closing (dilate then erode) to bridge 1-2px gaps in white-on-white silhouettes
  const dilated = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (mask[idx]) {
        dilated[idx] = 1;
        continue;
      }
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);
      let hit = 0;
      for (let ny = y0; ny <= y1 && !hit; ny++) {
        const row = ny * width;
        for (let nx = x0; nx <= x1; nx++) {
          if (mask[row + nx]) {
            hit = 1;
            break;
          }
        }
      }
      dilated[idx] = hit;
    }
  }

  const closed = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (!dilated[idx]) continue;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        closed[idx] = mask[idx];
        continue;
      }
      let allFg = 1;
      for (let ny = y0; ny <= y1 && allFg; ny++) {
        const row = ny * width;
        for (let nx = x0_safe(x); nx <= x + 1; nx++) {
          if (!dilated[row + nx]) {
            allFg = 0;
            break;
          }
        }
      }
      closed[idx] = allFg || mask[idx] ? 1 : 0;
    }
  }

  // BFS from all exterior border background pixels to find true exterior background
  const exterior = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const enqueue = (idx: number) => {
    if (!closed[idx] && !exterior[idx]) {
      exterior[idx] = 1;
      queue[tail++] = idx;
    }
  };

  for (let x = 0; x < width; x++) {
    enqueue(x);
    enqueue((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    enqueue(y * width);
    enqueue(y * width + (width - 1));
  }

  while (head < tail) {
    const cur = queue[head++];
    const cx = cur % width;
    const cy = (cur - cx) / width;
    if (cx > 0) enqueue(cur - 1);
    if (cx < width - 1) enqueue(cur + 1);
    if (cy > 0) enqueue(cur - width);
    if (cy < height - 1) enqueue(cur + width);
  }

  const filled = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    filled[i] = closed[i] || !exterior[i] ? 1 : 0;
  }
  return filled;
}

function x0_safe(x: number): number {
  return x > 0 ? x - 1 : 0;
}

/**
 * Removes isolated 1px speckles, optionally closes/fills enclosed interior holes,
 * computes tight bounding box over foreground mask, and returns a cropped `LayerMaskRegion`.
 */
export function snapMaskToTightBox(
  mask: Uint8Array,
  width: number,
  height: number,
  originX = 0,
  originY = 0,
  fillHoles = false
): SnappedMaskResult | null {
  if (width <= 0 || height <= 0 || mask.length < width * height) return null;

  let working: Uint8Array = new Uint8Array(mask.subarray(0, width * height));
  let rawCount = 0;
  for (let i = 0; i < working.length; i++) {
    if (working[i]) rawCount++;
  }
  if (rawCount === 0) return null;
  if (rawCount >= 16) {
    cleanBinaryMaskSpecks(working, width, height);
  }
  if (fillHoles && rawCount >= 48) {
    working = closeAndFillInteriorHoles(working, width, height);
  }

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let fgCount = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (working[row + x]) {
        fgCount++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (fgCount === 0 || maxX < minX || maxY < minY) return null;

  const tw = maxX - minX + 1;
  const th = maxY - minY + 1;
  const tightSub = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) {
    const srcOff = (minY + y) * width + minX;
    const dstOff = y * tw;
    for (let x = 0; x < tw; x++) {
      tightSub[dstOff + x] = working[srcOff + x] ? 1 : 0;
    }
  }

  const bbox: PixelBox = {
    x: Math.round(originX) + minX,
    y: Math.round(originY) + minY,
    width: tw,
    height: th,
  };
  const selectionMask = createMaskRegionFromSubMask(tightSub, bbox);
  if (!selectionMask) return null;

  return {
    bbox,
    selectionMask,
    foregroundCount: fgCount,
    fillRatio: fgCount / Math.max(1, tw * th),
  };
}

/**
 * Selects the cleanest foreground mask from SlimSAM's multi-granularity predictions,
 * rejecting inverted background masks that swallow > 75% of the canvas or all 4 corners.
 */
export function pickBestSamMask(params: {
  masksTensorData: ArrayLike<number>;
  numMasks: number;
  width: number;
  height: number;
  iouScores: ArrayLike<number>;
  clickX?: number;
  clickY?: number;
  maxCoverage?: number;
  minPixels?: number;
  preferSmallestValid?: boolean;
}): {
  maskIndex: number;
  mask: Uint8Array;
  iou: number;
  coverage: number;
  foregroundCount: number;
} | null {
  const {
    masksTensorData,
    numMasks,
    width,
    height,
    iouScores,
    clickX,
    clickY,
    maxCoverage = 0.72,
    minPixels = 24,
    preferSmallestValid = false,
  } = params;

  const planeSize = width * height;
  if (planeSize <= 0 || numMasks <= 0) return null;

  const hasClick =
    typeof clickX === 'number' &&
    typeof clickY === 'number' &&
    clickX >= 0 &&
    clickX < width &&
    clickY >= 0 &&
    clickY < height;
  const clickIdx = hasClick ? Math.floor(clickY!) * width + Math.floor(clickX!) : -1;

  interface Candidate {
    maskIndex: number;
    mask: Uint8Array;
    iou: number;
    coverage: number;
    foregroundCount: number;
    score: number;
  }

  const candidates: Candidate[] = [];

  for (let m = 0; m < numMasks; m++) {
    const offset = m * planeSize;
    if (offset + planeSize > masksTensorData.length) break;

    const bin = new Uint8Array(planeSize);
    let fg = 0;
    for (let i = 0; i < planeSize; i++) {
      if (masksTensorData[offset + i] > 0) {
        bin[i] = 1;
        fg++;
      }
    }
    if (fg < minPixels) continue;

    const coverage = fg / planeSize;
    const cornersHit =
      bin[0] +
      bin[width - 1] +
      bin[(height - 1) * width] +
      bin[height * width - 1];

    const iou = Number(iouScores[m] ?? 0);
    const hitsClick = clickIdx >= 0 ? bin[clickIdx] === 1 : true;

    let score = iou;
    if (!hitsClick) score -= 0.45;
    if (coverage > maxCoverage) score -= 0.85;
    if (cornersHit >= 3 && coverage > 0.42) score -= 0.65;
    if (preferSmallestValid && coverage <= maxCoverage) {
      score += (1 - coverage) * 0.25;
    }

    candidates.push({
      maskIndex: m,
      mask: bin,
      iou,
      coverage,
      foregroundCount: fg,
      score,
    });
  }

  if (candidates.length === 0) return null;

  const nonBg = candidates.filter((c) => c.coverage <= maxCoverage);
  const pool = nonBg.length > 0 ? nonBg : candidates;
  pool.sort((a, b) => b.score - a.score);
  const best = pool[0];
  return {
    maskIndex: best.maskIndex,
    mask: best.mask,
    iou: best.iou,
    coverage: best.coverage,
    foregroundCount: best.foregroundCount,
  };
}

const SOURCE_PRIORITY: Record<VisionDetectionSource, number> = {
  'neural-object': 5,
  'sam-mask': 4,
  'opencv-ui': 3,
  'opencv-text': 3.3,
  'opencv-shape': 2,
};

function getEffectiveCandidatePriority(c: VisionCandidate): number {
  if (c.source === 'opencv-ui') {
    const isCardSizedRect =
      (c.shape === 'rectangle' ||
        c.shape === 'rounded-rectangle' ||
        c.shape === 'square' ||
        c.shape === 'rounded-square') &&
      c.bbox.width >= 100 &&
      c.bbox.height >= 64;
    if (c.shape === 'pill' || isCardSizedRect) return 3.6;
    if (c.shape === 'icon' || (c.bbox.width <= 58 && c.bbox.height <= 58)) return 2.4;
    return 3.1;
  }
  if (
    c.source === 'opencv-shape' &&
    (c.shape === 'star' || c.shape === 'triangle' || c.shape === 'circle' || c.shape === 'polygon')
  ) {
    return 3.45;
  }
  return SOURCE_PRIORITY[c.source];
}

const FLAT_SHAPE_HALLUCINATION_LABELS = new Set([
  'stop sign',
  'clock',
  'sports ball',
  'frisbee',
  'donut',
  'cake',
  'kite',
  'traffic light',
]);

const CONTAINER_OR_FLAT_COCO_LABELS = new Set([
  'tv',
  'book',
  'cell phone',
  'remote',
  'suitcase',
  'microwave',
  'oven',
]);

const CRISP_GEOMETRIC_SHAPES = new Set<ShapeGeometry>([
  'circle',
  'star',
  'triangle',
  'polygon',
  'square',
  'rounded-square',
  'rectangle',
  'rounded-rectangle',
  'pill',
]);

/**
 * Prevents COCO-trained DETR from overriding crisp vector geometric shapes or UI cards
 * with shape-confused labels like "Stop Sign" on an orange circle or "Clock"/"Tv" on flat cards.
 */
export function shouldSuppressDetrShapeHallucination(params: {
  detrLabel: string;
  detrScore: number;
  detrBox: PixelBox;
  rgbStdDev: number;
  cvCandidates: VisionCandidate[];
}): boolean {
  const { detrLabel, detrScore, detrBox, rgbStdDev, cvCandidates } = params;
  const normLabel = detrLabel.trim().toLowerCase();
  const isShapeConfused = FLAT_SHAPE_HALLUCINATION_LABELS.has(normLabel);
  const isFlatRectConfused = CONTAINER_OR_FLAT_COCO_LABELS.has(normLabel);

  if (!isShapeConfused && !isFlatRectConfused) return false;

  const hasMatchingCrispShape = cvCandidates.some((cv) => {
    if (!CRISP_GEOMETRIC_SHAPES.has(cv.shape)) return false;
    const iou = computeBoxIoU(detrBox, cv.bbox);
    if (iou >= 0.58) return true;
    const inter = intersectionArea(detrBox, cv.bbox);
    const minArea = Math.max(
      1,
      Math.min(detrBox.width * detrBox.height, cv.bbox.width * cv.bbox.height)
    );
    const maxArea = Math.max(detrBox.width * detrBox.height, cv.bbox.width * cv.bbox.height);
    return inter / minArea >= 0.80 && maxArea / minArea <= 1.85;
  });

  if (!hasMatchingCrispShape) return false;
  // Low interior pixel variance => solid or smooth gradient vector shape, not a textured physical object
  if (rgbStdDev < 34) return true;
  if (isShapeConfused && detrScore < 0.88) return true;
  return false;
}

function intersectionArea(a: PixelBox, b: PixelBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 <= x1 || y2 <= y1) return 0;
  return (x2 - x1) * (y2 - y1);
}

/**
 * Deduplicates and fuses detections from DETR, SlimSAM, and OpenCV contours while
 * preserving nested child UI elements (e.g. a pill/button, icon, sticker inside a UI card) and
 * ordering z-indices from background/container layers up to foreground/child elements.
 */
export function mergeAndDeduplicateVisionDetections(
  candidates: VisionCandidate[],
  filterMode: ScanFilterMode,
  imageWidth: number,
  imageHeight: number,
  maxResults = 24
): VisionCandidate[] {
  const totalImgArea = Math.max(1, imageWidth * imageHeight);

  const valid = candidates.filter((c) => {
    const area = c.bbox.width * c.bbox.height;
    if (c.bbox.width < 10 || c.bbox.height < 10 || area < 120) return false;
    // Reject near-full-canvas frame borders
    if (area > totalImgArea * 0.88) return false;
    // Reject ultra-thin shadow/desk strips hugging the top/bottom canvas edge
    const touchesEdgeY = c.bbox.y <= 8 || c.bbox.y + c.bbox.height >= imageHeight - 8;
    if (
      c.source !== 'neural-object' &&
      c.source !== 'opencv-text' &&
      touchesEdgeY &&
      c.bbox.height <= Math.max(30, imageHeight * 0.05) &&
      c.bbox.width / Math.max(1, c.bbox.height) >= 8.5
    ) {
      return false;
    }
    return true;
  });

  // Sort by semantic priority first, then confidence, then area
  const sorted = [...valid].sort((a, b) => {
    const pa = getEffectiveCandidatePriority(a);
    const pb = getEffectiveCandidatePriority(b);
    if (pa !== pb) return pb - pa;
    if (Math.abs(b.confidence - a.confidence) > 0.05) return b.confidence - a.confidence;
    return b.bbox.width * b.bbox.height - a.bbox.width * a.bbox.height;
  });

  const kept: VisionCandidate[] = [];
  for (const cand of sorted) {
    const candArea = Math.max(1, cand.bbox.width * cand.bbox.height);
    let isDup = false;

    for (const existing of kept) {
      const iou = computeBoxIoU(cand.bbox, existing.bbox);
      if (iou >= 0.48) {
        isDup = true;
        break;
      }

      const existArea = Math.max(1, existing.bbox.width * existing.bbox.height);
      const sizeRatio = Math.max(candArea, existArea) / Math.min(candArea, existArea);
      const inter = intersectionArea(cand.bbox, existing.bbox);
      const overlapSmaller = inter / Math.min(candArea, existArea);

      // Suppress near-duplicate bounding boxes of comparable size
      if (sizeRatio <= 1.95 && overlapSmaller >= 0.72) {
        isDup = true;
        break;
      }

      // Suppress redundant sub-objects heavily enclosed inside a dominant physical neural object
      // (e.g. armchair/watch/tie detected inside a seated Person silhouette)
      if (
        existing.source === 'neural-object' &&
        cand.source === 'neural-object' &&
        candArea < existArea * 0.58 &&
        overlapSmaller >= 0.68
      ) {
        isDup = true;
        break;
      }

      // Suppress OpenCV internal face/shirt/screen fragments enclosed inside a physical neural object
      if (
        existing.source === 'neural-object' &&
        cand.source !== 'neural-object' &&
        candArea < existArea &&
        overlapSmaller >= 0.84
      ) {
        const isCrispForegroundTile =
          CRISP_GEOMETRIC_SHAPES.has(cand.shape) &&
          cand.confidence >= 0.84 &&
          overlapSmaller < 0.96;
        if (!isCrispForegroundTile) {
          isDup = true;
          break;
        }
      }

      // Suppress individual letters or merged ligature fragments (e.g. "alyti") lying inside an existing Typography Block
      if (
        existing.source === 'opencv-text' &&
        cand.source !== 'neural-object' &&
        cand.shape !== 'pill' &&
        candArea <= existArea * 0.85 &&
        overlapSmaller >= 0.7 &&
        cand.bbox.height <= Math.max(existing.bbox.height * 1.25, 60)
      ) {
        isDup = true;
        break;
      }

      // Suppress tiny internal glyph/letter contours inside compact UI pills, icons, or badges
      // (while preserving genuine nested children inside UI cards!)
      if (
        existing.category === 'ui-element' &&
        (existing.shape === 'pill' || existing.shape === 'icon') &&
        existArea < totalImgArea * 0.06 &&
        candArea < existArea * 0.45 &&
        overlapSmaller >= 0.82
      ) {
        isDup = true;
        break;
      }

      // If a text-line detection overlaps >= 82% inside a compact UI pill/button, or overlaps a crisp star/triangle/circle/polygon, suppress redundant text box
      if (
        cand.source === 'opencv-text' &&
        (((existing.shape === 'pill' || existing.shape === 'icon') &&
          overlapSmaller >= 0.82 &&
          existArea < totalImgArea * 0.06) ||
          ((existing.shape === 'star' ||
            existing.shape === 'triangle' ||
            existing.shape === 'circle' ||
            existing.shape === 'polygon') &&
            (iou >= 0.42 || (sizeRatio <= 2.15 && overlapSmaller >= 0.7))))
      ) {
        isDup = true;
        break;
      }
    }

    if (!isDup) {
      kept.push(cand);
    }
  }

  const filtered =
    filterMode === 'all'
      ? kept
      : kept.filter((c) => c.category === filterMode);

  // Order z-index cleanly: large containers/background shapes first, smaller foreground/children on top
  const zOrdered = [...filtered]
    .slice(0, maxResults)
    .sort((a, b) => b.bbox.width * b.bbox.height - a.bbox.width * a.bbox.height);

  // Disambiguate duplicate names cleanly (e.g. "Person", "UI Card (Rounded) 1", "UI Card (Rounded) 2")
  const nameCounts = new Map<string, number>();
  for (const item of zOrdered) {
    nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
  }
  const seenCounts = new Map<string, number>();

  return zOrdered.map((item) => {
    const totalWithName = nameCounts.get(item.name) ?? 1;
    let finalName = item.name;
    if (totalWithName > 1) {
      const idx = (seenCounts.get(item.name) ?? 0) + 1;
      seenCounts.set(item.name, idx);
      finalName = `${item.name} ${idx}`;
    }

    const defaultPreset: MotionPreset =
      item.preset ??
      (item.shape === 'circle' ||
      item.shape === 'pill' ||
      item.shape === 'star' ||
      item.shape === 'triangle'
        ? 'pop-spring'
        : item.category === 'object'
        ? 'scale-fade'
        : 'slide-up');

    return {
      ...item,
      name: finalName,
      preset: defaultPreset,
    };
  });
}

export function formatCocoObjectLabel(rawLabel: string): string {
  const cleaned = rawLabel.trim();
  if (!cleaned) return 'Detected Object';
  return cleaned
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

/**
 * Scales a `bbox` and optional `LayerMaskRegion` from server vision coordinates `(fromW x fromH)`
 * back into full natural canvas pixel coordinates `(toW x toH)`.
 */
export function scaleVisionBoxAndMask(
  bbox: PixelBox,
  selectionMask: LayerMaskRegion | undefined,
  fromW: number,
  fromH: number,
  toW: number,
  toH: number
): { bbox: PixelBox; selectionMask?: LayerMaskRegion } {
  if (fromW <= 0 || fromH <= 0 || toW <= 0 || toH <= 0) {
    return { bbox, selectionMask };
  }
  if (fromW === toW && fromH === toH) {
    return { bbox, selectionMask };
  }

  const sx = toW / fromW;
  const sy = toH / fromH;
  const scaledX = Math.max(0, Math.min(toW - 4, Math.round(bbox.x * sx)));
  const scaledY = Math.max(0, Math.min(toH - 4, Math.round(bbox.y * sy)));
  const scaledW = Math.max(4, Math.min(toW - scaledX, Math.round(bbox.width * sx)));
  const scaledH = Math.max(4, Math.min(toH - scaledY, Math.round(bbox.height * sy)));
  const scaledBox: PixelBox = {
    x: scaledX,
    y: scaledY,
    width: scaledW,
    height: scaledH,
  };

  if (!selectionMask) {
    return { bbox: scaledBox };
  }

  // Decode selectionMask in its own bbox, then resample into scaledMaskBox
  const rw = Math.max(1, selectionMask.bbox.width);
  const rh = Math.max(1, selectionMask.bbox.height);
  const decoded = new Uint8Array(rw * rh);
  let pos = 0;
  let val = 0;
  for (let i = 0; i < selectionMask.rle.length && pos < decoded.length; i++) {
    const count = selectionMask.rle[i];
    const end = Math.min(decoded.length, pos + count);
    if (val === 1) decoded.fill(1, pos, end);
    pos = end;
    val = 1 - val;
  }

  const mScaledX = Math.max(0, Math.min(toW - 1, Math.round(selectionMask.bbox.x * sx)));
  const mScaledY = Math.max(0, Math.min(toH - 1, Math.round(selectionMask.bbox.y * sy)));
  const mScaledW = Math.max(1, Math.min(toW - mScaledX, Math.round(rw * sx)));
  const mScaledH = Math.max(1, Math.min(toH - mScaledY, Math.round(rh * sy)));

  const resampled = new Uint8Array(mScaledW * mScaledH);
  for (let y = 0; y < mScaledH; y++) {
    const srcY = Math.min(rh - 1, Math.floor((y * rh) / mScaledH));
    const dstRow = y * mScaledW;
    const srcRow = srcY * rw;
    for (let x = 0; x < mScaledW; x++) {
      const srcX = Math.min(rw - 1, Math.floor((x * rw) / mScaledW));
      resampled[dstRow + x] = decoded[srcRow + srcX];
    }
  }

  const snapped = snapMaskToTightBox(resampled, mScaledW, mScaledH, mScaledX, mScaledY);
  return {
    bbox: scaledBox,
    selectionMask: snapped?.selectionMask,
  };
}

