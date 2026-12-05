import type {
  LayerCategory,
  LayerMaskRegion,
  PixelBox,
  ShapeGeometry,
} from '../types/layers';
import { createMaskRegionFromSubMask } from './layerMasks';
import { analyzeMaskShapeMetrics, classifyContourGeometry } from './maskGeometry';

export interface ManualMaskResult {
  bbox: PixelBox;
  selectionMask: LayerMaskRegion;
  foregroundCount: number;
  shape: ShapeGeometry;
  category: LayerCategory;
  sampledRgb?: [number, number, number];
}

export interface ColorSelectOptions {
  tolerance: number;
  contiguous: boolean;
  fillHoles?: boolean;
}

export interface Point2D {
  x: number;
  y: number;
}

function perceptualColorDist(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt((2 * dr * dr + 4 * dg * dg + 3 * db * db) / 9);
}

function sampleSeedReferenceRgb(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  sx: number,
  sy: number
): [number, number, number] | null {
  const centerIdx = (sy * width + sx) * 4;
  let cR = rgba[centerIdx];
  let cG = rgba[centerIdx + 1];
  let cB = rgba[centerIdx + 2];
  let cA = rgba[centerIdx + 3];

  if (cA < 20) {
    let found = false;
    for (let rad = 1; rad <= 6 && !found; rad++) {
      for (let dy = -rad; dy <= rad && !found; dy++) {
        for (let dx = -rad; dx <= rad && !found; dx++) {
          const nx = sx + dx;
          const ny = sy + dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const idx = (ny * width + nx) * 4;
          if (rgba[idx + 3] >= 20) {
            cR = rgba[idx];
            cG = rgba[idx + 1];
            cB = rgba[idx + 2];
            cA = rgba[idx + 3];
            found = true;
          }
        }
      }
    }
    if (!found) return null;
  }

  // Average close neighbors in a 3x3 patch to resist single-pixel compression artifacts
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;
  for (let dy = -1; dy <= 1; dy++) {
    const ny = sy + dy;
    if (ny < 0 || ny >= height) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const nx = sx + dx;
      if (nx < 0 || nx >= width) continue;
      const idx = (ny * width + nx) * 4;
      if (rgba[idx + 3] < 20) continue;
      if (perceptualColorDist(rgba[idx], rgba[idx + 1], rgba[idx + 2], cR, cG, cB) <= 20) {
        sumR += rgba[idx];
        sumG += rgba[idx + 1];
        sumB += rgba[idx + 2];
        count++;
      }
    }
  }

  if (count === 0) return [cR, cG, cB];
  return [
    Math.round(sumR / count),
    Math.round(sumG / count),
    Math.round(sumB / count),
  ];
}

function fillInteriorHolesInSubMask(subMask: Uint8Array, w: number, h: number): void {
  const total = w * h;
  const exterior = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const tryPush = (pos: number) => {
    if (subMask[pos] === 0 && exterior[pos] === 0) {
      exterior[pos] = 1;
      queue[tail++] = pos;
    }
  };

  for (let x = 0; x < w; x++) {
    tryPush(x);
    tryPush((h - 1) * w + x);
  }
  for (let y = 0; y < h; y++) {
    tryPush(y * w);
    tryPush(y * w + (w - 1));
  }

  while (head < tail) {
    const pos = queue[head++];
    const px = pos % w;
    const py = (pos / w) | 0;
    if (px > 0) tryPush(pos - 1);
    if (px < w - 1) tryPush(pos + 1);
    if (py > 0) tryPush(pos - w);
    if (py < h - 1) tryPush(pos + w);
  }

  for (let i = 0; i < total; i++) {
    if (subMask[i] === 0 && exterior[i] === 0) {
      subMask[i] = 1;
    }
  }
}

function classifySubMask(
  subMask: Uint8Array,
  bw: number,
  bh: number
): { shape: ShapeGeometry; category: LayerCategory } {
  let area = 0;
  let perimeter = 0;
  for (let y = 0; y < bh; y++) {
    const row = y * bw;
    for (let x = 0; x < bw; x++) {
      const idx = row + x;
      if (!subMask[idx]) continue;
      area++;
      const isEdge =
        x === 0 ||
        x === bw - 1 ||
        y === 0 ||
        y === bh - 1 ||
        !subMask[idx - 1] ||
        !subMask[idx + 1] ||
        !subMask[idx - bw] ||
        !subMask[idx + bw];
      if (isEdge) perimeter++;
    }
  }

  const metrics = analyzeMaskShapeMetrics(subMask, bw, bh);
  const geo = classifyContourGeometry({
    area,
    perimeter,
    width: bw,
    height: bh,
    vertices: metrics.starPeaks >= 3 ? metrics.starPeaks : 8,
    solidity: metrics.approximateSolidity,
    cornerFillRatio: metrics.cornerFillRatio,
    minEdgeContactRatio: metrics.minEdgeContactRatio,
    avgEdgeContactRatio: metrics.avgEdgeContactRatio,
    starPeaks: metrics.starPeaks,
    starPeakValleyRatio: metrics.starPeakValleyRatio,
  });

  return {
    shape: geo.shape,
    category: geo.category,
  };
}

/**
 * Pure color-based magic-wand selection over an RGBA pixel buffer.
 * Supports both Contiguous (4-connected flood fill from seed) and Global (all matching pixels)
 * modes with optional interior pinhole filling.
 */
export function computeColorSelectMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
  options: ColorSelectOptions
): ManualMaskResult | null {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return null;
  }
  const sx = Math.max(0, Math.min(width - 1, Math.round(seedX)));
  const sy = Math.max(0, Math.min(height - 1, Math.round(seedY)));
  const sampledRgb = sampleSeedReferenceRgb(rgba, width, height, sx, sy);
  if (!sampledRgb) return null;

  const [sr, sg, sb] = sampledRgb;
  const tol = Math.max(2, Math.min(120, options.tolerance));
  const total = width * height;
  const fullMask = new Uint8Array(total);

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let fgCount = 0;

  if (options.contiguous) {
    const startPos = sy * width + sx;
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    fullMask[startPos] = 1;
    queue[tail++] = startPos;

    while (head < tail) {
      const pos = queue[head++];
      const px = pos % width;
      const py = (pos / width) | 0;
      fgCount++;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;

      const tryNeighbor = (nPos: number) => {
        if (fullMask[nPos] !== 0) return;
        const idx = nPos * 4;
        if (rgba[idx + 3] < 20) return;
        const d = perceptualColorDist(rgba[idx], rgba[idx + 1], rgba[idx + 2], sr, sg, sb);
        if (d <= tol) {
          fullMask[nPos] = 1;
          queue[tail++] = nPos;
        }
      };

      if (px > 0) tryNeighbor(pos - 1);
      if (px < width - 1) tryNeighbor(pos + 1);
      if (py > 0) tryNeighbor(pos - width);
      if (py < height - 1) tryNeighbor(pos + width);
    }
  } else {
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const pos = row + x;
        const idx = pos * 4;
        if (rgba[idx + 3] < 20) continue;
        const d = perceptualColorDist(rgba[idx], rgba[idx + 1], rgba[idx + 2], sr, sg, sb);
        if (d <= tol) {
          fullMask[pos] = 1;
          fgCount++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
  }

  if (fgCount < 9 || maxX < minX || maxY < minY) {
    return null;
  }

  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  if (bw < 3 || bh < 3) return null;

  const subMask = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) {
    const srcRow = (minY + y) * width + minX;
    const dstRow = y * bw;
    for (let x = 0; x < bw; x++) {
      subMask[dstRow + x] = fullMask[srcRow + x];
    }
  }

  if (options.fillHoles) {
    fillInteriorHolesInSubMask(subMask, bw, bh);
  }

  const rawBbox: PixelBox = { x: minX, y: minY, width: bw, height: bh };
  const selectionMask = createMaskRegionFromSubMask(subMask, rawBbox);
  if (!selectionMask) return null;

  let finalCount = 0;
  for (let i = 0; i < subMask.length; i++) {
    if (subMask[i]) finalCount++;
  }

  const geo = classifySubMask(subMask, bw, bh);

  return {
    bbox: selectionMask.bbox,
    selectionMask,
    foregroundCount: finalCount,
    shape: geo.shape,
    category: geo.category,
    sampledRgb,
  };
}

/**
 * Reduces dense raw pointer samples from a freehand stroke while preserving curve corners.
 */
export function simplifyPolygonPoints(
  points: readonly Point2D[],
  minStepPx = 2.5
): Point2D[] {
  if (points.length <= 3) return points.map((p) => ({ x: p.x, y: p.y }));
  const kept: Point2D[] = [{ x: points[0].x, y: points[0].y }];
  for (let i = 1; i < points.length - 1; i++) {
    const prev = kept[kept.length - 1];
    const curr = points[i];
    if (Math.hypot(curr.x - prev.x, curr.y - prev.y) >= minStepPx) {
      kept.push({ x: curr.x, y: curr.y });
    }
  }
  const last = points[points.length - 1];
  const tailPrev = kept[kept.length - 1];
  if (Math.hypot(last.x - tailPrev.x, last.y - tailPrev.y) >= 1) {
    kept.push({ x: last.x, y: last.y });
  }
  return kept;
}

function drawMaskSegment(
  mask: Uint8Array,
  bw: number,
  bh: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): void {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const px = Math.max(0, Math.min(bw - 1, Math.round(x0 + (x1 - x0) * t)));
    const py = Math.max(0, Math.min(bh - 1, Math.round(y0 + (y1 - y0) * t)));
    mask[py * bw + px] = 1;
  }
}

/**
 * Rasterizes an arbitrary closed freehand polygon (even concave, L-shaped, or star-like)
 * into a tight-snapped binary selectionMask + bounding box + geometry classification.
 */
export function rasterizeFreehandPolygonMask(
  imageWidth: number,
  imageHeight: number,
  rawPoints: readonly Point2D[]
): ManualMaskResult | null {
  if (imageWidth <= 0 || imageHeight <= 0 || rawPoints.length < 3) {
    return null;
  }

  const clamped = simplifyPolygonPoints(
    rawPoints.map((p) => ({
      x: Math.max(0, Math.min(imageWidth, p.x)),
      y: Math.max(0, Math.min(imageHeight, p.y)),
    })),
    2
  );
  if (clamped.length < 3) return null;

  let minX = imageWidth;
  let minY = imageHeight;
  let maxX = 0;
  let maxY = 0;
  for (const pt of clamped) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  const x0 = Math.max(0, Math.floor(minX));
  const y0 = Math.max(0, Math.floor(minY));
  const x1 = Math.min(imageWidth - 1, Math.ceil(maxX));
  const y1 = Math.min(imageHeight - 1, Math.ceil(maxY));
  const bw = x1 - x0 + 1;
  const bh = y1 - y0 + 1;
  if (bw < 6 || bh < 6) return null;

  const localPts = clamped.map((p) => ({ x: p.x - x0, y: p.y - y0 }));
  const subMask = new Uint8Array(bw * bh);
  const n = localPts.length;

  // Even-odd horizontal scanline polygon fill on pixel centers
  for (let y = 0; y < bh; y++) {
    const sy = y + 0.5;
    const intersections: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = localPts[i];
      const b = localPts[(i + 1) % n];
      if ((a.y <= sy && b.y > sy) || (b.y <= sy && a.y > sy)) {
        const ix = a.x + ((sy - a.y) * (b.x - a.x)) / (b.y - a.y);
        intersections.push(ix);
      }
    }
    if (intersections.length < 2) continue;
    intersections.sort((a, b) => a - b);
    const rowOffset = y * bw;
    for (let k = 0; k + 1 < intersections.length; k += 2) {
      const startX = Math.max(0, Math.floor(intersections[k]));
      const endX = Math.min(bw - 1, Math.floor(intersections[k + 1]));
      for (let x = startX; x <= endX; x++) {
        subMask[rowOffset + x] = 1;
      }
    }
  }

  // Ensure crisp continuous boundary along thin spikes/vertices
  for (let i = 0; i < n; i++) {
    const a = localPts[i];
    const b = localPts[(i + 1) % n];
    drawMaskSegment(subMask, bw, bh, a.x, a.y, b.x, b.y);
  }

  let fgCount = 0;
  for (let i = 0; i < subMask.length; i++) {
    if (subMask[i]) fgCount++;
  }
  if (fgCount < 16) return null;

  const rawBbox: PixelBox = { x: x0, y: y0, width: bw, height: bh };
  const selectionMask = createMaskRegionFromSubMask(subMask, rawBbox);
  if (!selectionMask) return null;

  const geo = classifySubMask(subMask, bw, bh);

  return {
    bbox: selectionMask.bbox,
    selectionMask,
    foregroundCount: fgCount,
    shape: geo.shape,
    category: geo.category,
  };
}
