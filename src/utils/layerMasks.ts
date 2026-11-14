import type { ExtractedLayer, LayerMaskRegion, PixelBox } from '../types/layers';
import {
  cleanBinaryMaskSpecks,
  colorDistanceSq,
  defringeEdges,
  estimateBackgroundColor,
  featherAlphaMask,
} from './segmentation';

export function encodeBinaryMaskToRle(mask: Uint8Array): number[] {
  const len = mask.length;
  if (len === 0) return [];
  const rle: number[] = [];
  let expected = 0;
  let run = 0;
  for (let i = 0; i < len; i++) {
    const val = mask[i] ? 1 : 0;
    if (val === expected) {
      run++;
    } else {
      rle.push(run);
      expected = val;
      run = 1;
    }
  }
  rle.push(run);
  return rle;
}

export function decodeRleToBinaryMask(rle: number[], expectedLen: number): Uint8Array {
  const out = new Uint8Array(expectedLen);
  let pos = 0;
  let val = 0;
  for (let i = 0; i < rle.length && pos < expectedLen; i++) {
    const count = rle[i];
    const end = Math.min(expectedLen, pos + count);
    if (val === 1) {
      out.fill(1, pos, end);
    }
    pos = end;
    val = 1 - val;
  }
  return out;
}

export function createMaskRegionFromSubMask(
  subMask: Uint8Array,
  bbox: PixelBox
): LayerMaskRegion | undefined {
  const w = Math.max(0, Math.round(bbox.width));
  const h = Math.max(0, Math.round(bbox.height));
  if (w === 0 || h === 0 || subMask.length < w * h) return undefined;

  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (subMask[row + x]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return undefined;

  const tw = maxX - minX + 1;
  const th = maxY - minY + 1;
  const tight = new Uint8Array(tw * th);
  for (let y = 0; y < th; y++) {
    const srcRow = (minY + y) * w + minX;
    const dstRow = y * tw;
    for (let x = 0; x < tw; x++) {
      tight[dstRow + x] = subMask[srcRow + x] ? 1 : 0;
    }
  }

  return {
    bbox: {
      x: Math.round(bbox.x) + minX,
      y: Math.round(bbox.y) + minY,
      width: tw,
      height: th,
    },
    rle: encodeBinaryMaskToRle(tight),
  };
}

export function createMaskRegionFromFullMask(
  fullMask: Uint8Array,
  imgWidth: number,
  imgHeight: number
): LayerMaskRegion | undefined {
  return createMaskRegionFromSubMask(fullMask, {
    x: 0,
    y: 0,
    width: imgWidth,
    height: imgHeight,
  });
}

export function decodeMaskRegionIntoBox(
  region: LayerMaskRegion | undefined,
  targetBox: PixelBox
): Uint8Array | null {
  if (!region) return null;
  const tw = Math.max(0, Math.round(targetBox.width));
  const th = Math.max(0, Math.round(targetBox.height));
  if (tw === 0 || th === 0) return null;

  const out = new Uint8Array(tw * th);
  const rw = region.bbox.width;
  const rh = region.bbox.height;
  if (rw <= 0 || rh <= 0) return out;

  const x1 = Math.max(targetBox.x, region.bbox.x);
  const y1 = Math.max(targetBox.y, region.bbox.y);
  const x2 = Math.min(targetBox.x + tw, region.bbox.x + rw);
  const y2 = Math.min(targetBox.y + th, region.bbox.y + rh);
  if (x2 <= x1 || y2 <= y1) return out;

  const src = decodeRleToBinaryMask(region.rle, rw * rh);
  for (let gy = y1; gy < y2; gy++) {
    const sy = gy - region.bbox.y;
    const ty = gy - targetBox.y;
    for (let gx = x1; gx < x2; gx++) {
      if (src[sy * rw + (gx - region.bbox.x)]) {
        out[ty * tw + (gx - targetBox.x)] = 1;
      }
    }
  }
  return out;
}

export function unionBoxes(a: PixelBox, b: PixelBox): PixelBox {
  const x1 = Math.min(a.x, b.x);
  const y1 = Math.min(a.y, b.y);
  const x2 = Math.max(a.x + a.width, b.x + b.width);
  const y2 = Math.max(a.y + a.height, b.y + b.height);
  return {
    x: x1,
    y: y1,
    width: Math.max(1, x2 - x1),
    height: Math.max(1, y2 - y1),
  };
}

export function boxContainsBox(outer: PixelBox, inner: PixelBox): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

export function mergeMaskRegions(
  a: LayerMaskRegion | undefined,
  b: LayerMaskRegion | undefined,
  mode: 'union' | 'subtract'
): LayerMaskRegion | undefined {
  if (mode === 'union') {
    if (!a) return b;
    if (!b) return a;
    const box = unionBoxes(a.bbox, b.bbox);
    const ma = decodeMaskRegionIntoBox(a, box)!;
    const mb = decodeMaskRegionIntoBox(b, box)!;
    for (let i = 0; i < ma.length; i++) {
      if (mb[i]) ma[i] = 1;
    }
    return createMaskRegionFromSubMask(ma, box);
  }

  // subtract: a \ b
  if (!a) return undefined;
  if (!b) return a;
  const x1 = Math.max(a.bbox.x, b.bbox.x);
  const y1 = Math.max(a.bbox.y, b.bbox.y);
  const x2 = Math.min(a.bbox.x + a.bbox.width, b.bbox.x + b.bbox.width);
  const y2 = Math.min(a.bbox.y + a.bbox.height, b.bbox.y + b.bbox.height);
  if (x2 <= x1 || y2 <= y1) return a;

  const ma = decodeRleToBinaryMask(a.rle, a.bbox.width * a.bbox.height);
  const mb = decodeMaskRegionIntoBox(b, a.bbox)!;
  for (let i = 0; i < ma.length; i++) {
    if (mb[i]) ma[i] = 0;
  }
  return createMaskRegionFromSubMask(ma, a.bbox);
}

export function maskRegionsEqual(
  a: LayerMaskRegion | undefined,
  b: LayerMaskRegion | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.bbox.x !== b.bbox.x ||
    a.bbox.y !== b.bbox.y ||
    a.bbox.width !== b.bbox.width ||
    a.bbox.height !== b.bbox.height ||
    a.rle.length !== b.rle.length
  ) {
    return false;
  }
  for (let i = 0; i < a.rle.length; i++) {
    if (a.rle[i] !== b.rle[i]) return false;
  }
  return true;
}

/**
 * Finds already-cropped visible child/inner layers enclosed or substantially overlapped
 * inside a newly selected outer bounding box so the outer layer can automatically exclude them.
 */
export function findEnclosedChildLayers(
  outerBox: PixelBox,
  existingLayers: ExtractedLayer[],
  excludeIds?: Set<string>
): ExtractedLayer[] {
  const outerArea = Math.max(1, outerBox.width * outerBox.height);
  const enclosed: ExtractedLayer[] = [];

  for (const candidate of existingLayers) {
    if (!candidate.visible || candidate.isParentBase) continue;
    if (excludeIds && excludeIds.has(candidate.id)) continue;

    const candArea = Math.max(1, candidate.bbox.width * candidate.bbox.height);
    if (candArea >= outerArea * 0.85) continue;

    const ix1 = Math.max(outerBox.x, candidate.bbox.x);
    const iy1 = Math.max(outerBox.y, candidate.bbox.y);
    const ix2 = Math.min(outerBox.x + outerBox.width, candidate.bbox.x + candidate.bbox.width);
    const iy2 = Math.min(outerBox.y + outerBox.height, candidate.bbox.y + candidate.bbox.height);
    if (ix2 <= ix1 || iy2 <= iy1) continue;

    const interArea = (ix2 - ix1) * (iy2 - iy1);
    if (interArea >= candArea * 0.55) {
      enclosed.push(candidate);
    }
  }

  return enclosed;
}

/**
 * Computes z-index insertion point when a newly created outer layer encloses already-cropped
 * child layers so all inner children stay ordered cleanly ABOVE the outer parent.
 */
export function computeInsertZOrderForOuterLayer(
  existingLayers: ExtractedLayer[],
  enclosedChildren: ExtractedLayer[],
  enclosingParent?: ExtractedLayer | null
): { outerZIndex: number; zShiftThreshold: number } | null {
  if (enclosedChildren.length === 0) return null;
  const minChildZ = enclosedChildren.reduce(
    (m, c) => Math.min(m, c.zIndex),
    Number.POSITIVE_INFINITY
  );
  if (!Number.isFinite(minChildZ)) return null;

  const minAllowedZ = enclosingParent ? enclosingParent.zIndex + 1 : 1;
  const outerZIndex = Math.max(minAllowedZ, minChildZ);
  void existingLayers;
  return { outerZIndex, zShiftThreshold: outerZIndex };
}

/**
 * Rasterizes a circular polyline stroke into a binary mask over [0..width) x [0..height).
 */
export function rasterizeStrokeCapsule(
  points: Array<{ x: number; y: number }>,
  radius: number,
  width: number,
  height: number,
  offsetX = 0,
  offsetY = 0
): Uint8Array {
  const out = new Uint8Array(width * height);
  if (points.length === 0 || width <= 0 || height <= 0) return out;
  const r = Math.max(1, radius);
  const rSq = r * r;

  const stampDisc = (cx: number, cy: number) => {
    const lx = cx - offsetX;
    const ly = cy - offsetY;
    const minX = Math.max(0, Math.floor(lx - r));
    const maxX = Math.min(width - 1, Math.ceil(lx + r));
    const minY = Math.max(0, Math.floor(ly - r));
    const maxY = Math.min(height - 1, Math.ceil(ly + r));
    for (let y = minY; y <= maxY; y++) {
      const dy = y - ly;
      const row = y * width;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - lx;
        if (dx * dx + dy * dy <= rSq) {
          out[row + x] = 1;
        }
      }
    }
  };

  stampDisc(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1];
    const p1 = points[i];
    const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const steps = Math.max(1, Math.ceil(dist / Math.max(1, r * 0.35)));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      stampDisc(p0.x + (p1.x - p0.x) * t, p0.y + (p1.y - p0.y) * t);
    }
  }
  return out;
}

/**
 * Computes a Sobel edge magnitude buffer for boundary-aware Smart Brush expansion.
 */
export function computeBrushEdgeMap(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): Uint16Array {
  const total = width * height;
  const edgeMag = new Uint16Array(total);
  if (width < 3 || height < 3) return edgeMag;

  const luma = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    luma[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
  }

  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const pos = row + x;
      const tl = pos - width - 1;
      const tc = pos - width;
      const tr = pos - width + 1;
      const ml = pos - 1;
      const mr = pos + 1;
      const bl = pos + width - 1;
      const bc = pos + width;
      const br = pos + width + 1;

      const gxL = -luma[tl] + luma[tr] - 2 * luma[ml] + 2 * luma[mr] - luma[bl] + luma[br];
      const gyL = -luma[tl] - 2 * luma[tc] - luma[tr] + luma[bl] + 2 * luma[bc] + luma[br];
      const lumEdge = Math.abs(gxL) + Math.abs(gyL);

      let maxChanEdge = 0;
      for (let c = 0; c < 3; c++) {
        const gxC =
          -rgba[tl * 4 + c] + rgba[tr * 4 + c] -
          2 * rgba[ml * 4 + c] + 2 * rgba[mr * 4 + c] -
          rgba[bl * 4 + c] + rgba[br * 4 + c];
        const gyC =
          -rgba[tl * 4 + c] - 2 * rgba[tc * 4 + c] - rgba[tr * 4 + c] +
          rgba[bl * 4 + c] + 2 * rgba[bc * 4 + c] + rgba[br * 4 + c];
        const mag = Math.abs(gxC) + Math.abs(gyC);
        if (mag > maxChanEdge) maxChanEdge = mag;
      }

      edgeMag[pos] = Math.max(lumEdge, Math.round(maxChanEdge * 0.85));
    }
  }
  return edgeMag;
}

/**
 * Intelligent whole-object & boundary-following Smart Brush selection.
 *
 * When `autoCompleteObject` is enabled (default) in `'add'` mode:
 * - Brushing any portion of an object expands cleanly across the entire object,
 *   combining full-resolution edge-bounded region growing with optional RAG object
 *   segmentation and interior detail fill while respecting canvas backdrop holes
 *   and excluding already-cropped inner layers (`excludeMask`).
 * - `'subtract'` mode (or `autoCompleteObject = false`) stays localized around the
 *   stroke for surgical boundary refinement.
 */
export function computeSmartBrushSelection(params: {
  rgba: Uint8ClampedArray;
  edgeMap: Uint16Array;
  width: number;
  height: number;
  points: Array<{ x: number; y: number }>;
  brushSize: number;
  mode: 'add' | 'subtract';
  existingMask?: Uint8Array | null;
  colorTolerance?: number;
  autoCompleteObject?: boolean;
  ragGuideMask?: Uint8Array | null;
  excludeMask?: Uint8Array | null;
  canvasBgColor?: [number, number, number];
}): Uint8Array {
  const {
    rgba,
    edgeMap,
    width,
    height,
    points,
    brushSize,
    mode,
    existingMask,
    colorTolerance = 34,
    autoCompleteObject = true,
    ragGuideMask,
    excludeMask,
    canvasBgColor,
  } = params;

  const total = width * height;
  const out = existingMask ? new Uint8Array(existingMask) : new Uint8Array(total);
  if (points.length === 0 || total === 0) return out;

  const isWholeObjectAdd = mode === 'add' && autoCompleteObject;
  const radius = Math.max(3, brushSize * 0.5);
  const localExpandRadius = Math.max(
    radius + 4,
    radius * (mode === 'subtract' ? 1.8 : 1.55)
  );
  const localExpandRadiusSq = localExpandRadius * localExpandRadius;
  const coreRadius = Math.max(2, radius * 0.48);
  const coreRadiusSq = coreRadius * coreRadius;
  const tolSq = colorTolerance * colorTolerance * 3;
  const maxDriftTolSq = Math.round(tolSq * 2.6);
  const stepTolSq = Math.max(180, Math.round(tolSq * 0.55));
  const smoothGradStepSq = 10 * 10 * 3;
  const edgeStopThreshold = isWholeObjectAdd ? 42 : 46;

  const bg = canvasBgColor ?? estimateBackgroundColor(rgba, width, height);
  const bgGuardTolSq = 14 * 14 * 3;

  // Deduplicate/densify stroke points so fast pointer sweeps never skip segments
  const densePts: Array<{ x: number; y: number }> = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const p0 = points[i - 1];
    const p1 = points[i];
    const dist = Math.hypot(p1.x - p0.x, p1.y - p0.y);
    const steps = Math.max(1, Math.ceil(dist / Math.max(2, radius * 0.4)));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      densePts.push({
        x: p0.x + (p1.x - p0.x) * t,
        y: p0.y + (p1.y - p0.y) * t,
      });
    }
  }

  // Track painted pixels per stroke
  const strokeMask = new Uint8Array(total);
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);

  for (const pt of densePts) {
    const cx = Math.max(0, Math.min(width - 1, Math.round(pt.x)));
    const cy = Math.max(0, Math.min(height - 1, Math.round(pt.y)));
    const cPos = cy * width + cx;
    const cIdx = cPos * 4;
    if (rgba[cIdx + 3] < 16) continue;
    if (excludeMask && excludeMask[cPos] === 1) continue;

    // Sample local core color around (cx, cy) excluding edge pixels
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let count = 0;
    const sampleR = Math.max(1, Math.min(4, Math.floor(coreRadius * 0.6)));
    for (let dy = -sampleR; dy <= sampleR; dy++) {
      const sy = cy + dy;
      if (sy < 0 || sy >= height) continue;
      for (let dx = -sampleR; dx <= sampleR; dx++) {
        const sx = cx + dx;
        if (sx < 0 || sx >= width) continue;
        const pos = sy * width + sx;
        if (rgba[pos * 4 + 3] < 16) continue;
        if (excludeMask && excludeMask[pos] === 1) continue;
        if (edgeMap[pos] < edgeStopThreshold) {
          sumR += rgba[pos * 4];
          sumG += rgba[pos * 4 + 1];
          sumB += rgba[pos * 4 + 2];
          count++;
        }
      }
    }
    const refR = count > 0 ? Math.round(sumR / count) : rgba[cIdx];
    const refG = count > 0 ? Math.round(sumG / count) : rgba[cIdx + 1];
    const refB = count > 0 ? Math.round(sumB / count) : rgba[cIdx + 2];
    const seedBgDistSq = colorDistanceSq(refR, refG, refB, bg[0], bg[1], bg[2]);
    const guardAgainstCanvasBg = isWholeObjectAdd && seedBgDistSq > 16 * 16 * 3;

    let head = 0;
    let tail = 0;

    // Seed core disc around the painted point
    const minY = Math.max(0, Math.floor(cy - coreRadius));
    const maxY = Math.min(height - 1, Math.ceil(cy + coreRadius));
    const minX = Math.max(0, Math.floor(cx - coreRadius));
    const maxX = Math.min(width - 1, Math.ceil(cx + coreRadius));

    for (let y = minY; y <= maxY; y++) {
      const dy = y - cy;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - cx;
        if (dx * dx + dy * dy > coreRadiusSq) continue;
        const pos = y * width + x;
        if (rgba[pos * 4 + 3] < 16) continue;
        if (excludeMask && excludeMask[pos] === 1) continue;
        const dRef = colorDistanceSq(
          rgba[pos * 4],
          rgba[pos * 4 + 1],
          rgba[pos * 4 + 2],
          refR,
          refG,
          refB
        );
        if ((edgeMap[pos] < edgeStopThreshold * 1.4 && dRef <= tolSq * 1.35) || (dx === 0 && dy === 0)) {
          strokeMask[pos] = 1;
          if (visited[pos] === 0) {
            visited[pos] = 1;
            queue[tail++] = pos;
          }
        }
      }
    }

    // Boundary-aware expansion: unbounded for whole-object auto-complete, localized for subtract/manual
    while (head < tail) {
      const pos = queue[head++];
      const px = pos % width;
      const py = (pos / width) | 0;
      const pIdx = pos * 4;
      const pr = rgba[pIdx];
      const pg = rgba[pIdx + 1];
      const pb = rgba[pIdx + 2];

      const neighbors = [
        px > 0 ? pos - 1 : -1,
        px < width - 1 ? pos + 1 : -1,
        py > 0 ? pos - width : -1,
        py < height - 1 ? pos + width : -1,
      ];

      for (let i = 0; i < 4; i++) {
        const nPos = neighbors[i];
        if (nPos < 0 || visited[nPos] === 1) continue;
        if (excludeMask && excludeMask[nPos] === 1) continue;

        if (!isWholeObjectAdd) {
          const nx = nPos % width;
          const ny = (nPos / width) | 0;
          const dx = nx - cx;
          const dy = ny - cy;
          if (dx * dx + dy * dy > localExpandRadiusSq) continue;
        }

        const nIdx = nPos * 4;
        if (rgba[nIdx + 3] < 16) continue;

        const nr = rgba[nIdx];
        const ng = rgba[nIdx + 1];
        const nb = rgba[nIdx + 2];
        const stepDist = colorDistanceSq(nr, ng, nb, pr, pg, pb);
        const refDist = colorDistanceSq(nr, ng, nb, refR, refG, refB);

        // Never leak into exterior canvas background or background-blended anti-aliased rim halos
        if (guardAgainstCanvasBg) {
          const distBg = colorDistanceSq(nr, ng, nb, bg[0], bg[1], bg[2]);
          if (distBg <= bgGuardTolSq && refDist > distBg * 1.4) {
            continue;
          }
          if (edgeMap[nPos] >= 28 && distBg < refDist) {
            continue;
          }
        }

        // Stop cleanly at object edges unless virtually identical to the painted core
        if (edgeMap[nPos] >= edgeStopThreshold && refDist > 120) {
          continue;
        }
        if (stepDist > stepTolSq && refDist > 160) {
          continue;
        }

        if (isWholeObjectAdd) {
          const withinTol = refDist <= tolSq * 1.4;
          const smoothShade =
            edgeMap[nPos] < 24 && stepDist <= smoothGradStepSq && refDist <= maxDriftTolSq;
          if (!withinTol && !smoothShade) {
            continue;
          }
        } else if (refDist > tolSq) {
          continue;
        }

        visited[nPos] = 1;
        strokeMask[nPos] = 1;
        queue[tail++] = nPos;
      }
    }
  }

  // Merge whole-object RAG segmentation mask when auto-completing multi-color objects
  if (isWholeObjectAdd && ragGuideMask && ragGuideMask.length === total) {
    for (let i = 0; i < total; i++) {
      if (ragGuideMask[i] === 1 && rgba[i * 4 + 3] >= 16 && !(excludeMask && excludeMask[i] === 1)) {
        strokeMask[i] = 1;
      }
    }
  }

  // Fill strictly enclosed interior details (e.g. text/highlights inside a brushed card/object)
  // while keeping true canvas-background donut holes (e.g. inside ring/letter 'o') and excluded layers transparent
  if (isWholeObjectAdd && width >= 4 && height >= 4) {
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        if (strokeMask[row + x]) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX >= minX && maxY >= minY) {
      const bx0 = Math.max(0, minX - 1);
      const by0 = Math.max(0, minY - 1);
      const bx1 = Math.min(width - 1, maxX + 1);
      const by1 = Math.min(height - 1, maxY + 1);
      const bw = bx1 - bx0 + 1;
      const bh = by1 - by0 + 1;
      const subTotal = bw * bh;
      const extReachable = new Uint8Array(subTotal);
      const extQueue = new Int32Array(subTotal);
      let eHead = 0;
      let eTail = 0;

      const trySeedExt = (lx: number, ly: number) => {
        const sPos = ly * bw + lx;
        if (extReachable[sPos]) return;
        const gx = bx0 + lx;
        const gy = by0 + ly;
        const gPos = gy * width + gx;
        if (strokeMask[gPos] === 0) {
          extReachable[sPos] = 1;
          extQueue[eTail++] = sPos;
        }
      };

      for (let lx = 0; lx < bw; lx++) {
        trySeedExt(lx, 0);
        trySeedExt(lx, bh - 1);
      }
      for (let ly = 0; ly < bh; ly++) {
        trySeedExt(0, ly);
        trySeedExt(bw - 1, ly);
      }

      while (eHead < eTail) {
        const sPos = extQueue[eHead++];
        const lx = sPos % bw;
        const ly = (sPos / bw) | 0;
        const ns = [
          lx > 0 ? sPos - 1 : -1,
          lx < bw - 1 ? sPos + 1 : -1,
          ly > 0 ? sPos - bw : -1,
          ly < bh - 1 ? sPos + bw : -1,
        ];
        for (let i = 0; i < 4; i++) {
          const nsPos = ns[i];
          if (nsPos < 0 || extReachable[nsPos]) continue;
          const nlx = nsPos % bw;
          const nly = (nsPos / bw) | 0;
          const gPos = (by0 + nly) * width + (bx0 + nlx);
          if (strokeMask[gPos] === 0) {
            extReachable[nsPos] = 1;
            extQueue[eTail++] = nsPos;
          }
        }
      }

      const bgDonutTolSq = 16 * 16 * 3;
      for (let ly = 0; ly < bh; ly++) {
        for (let lx = 0; lx < bw; lx++) {
          const sPos = ly * bw + lx;
          if (extReachable[sPos]) continue;
          const gPos = (by0 + ly) * width + (bx0 + lx);
          if (strokeMask[gPos]) continue;
          if (excludeMask && excludeMask[gPos] === 1) continue;
          const gIdx = gPos * 4;
          if (rgba[gIdx + 3] < 16) continue;

          const isCanvasBgHole =
            colorDistanceSq(rgba[gIdx], rgba[gIdx + 1], rgba[gIdx + 2], bg[0], bg[1], bg[2]) <=
            bgDonutTolSq;
          const ragIncluded = Boolean(ragGuideMask && ragGuideMask[gPos] === 1);
          if (!isCanvasBgHole || ragIncluded) {
            strokeMask[gPos] = 1;
          }
        }
      }
    }
  }

  // Smooth tiny 1px pinholes and isolated 1px edge specks
  cleanBinaryMaskSpecks(strokeMask, width, height);

  // 3x3 majority contour smoothing on whole-object masks to remove 1-2px jagged edge bumps/notches
  if (isWholeObjectAdd && width >= 4 && height >= 4) {
    const smoothCopy = new Uint8Array(strokeMask);
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const pos = row + x;
        if (excludeMask && excludeMask[pos] === 1) continue;
        const n8 =
          smoothCopy[pos - width - 1] +
          smoothCopy[pos - width] +
          smoothCopy[pos - width + 1] +
          smoothCopy[pos - 1] +
          smoothCopy[pos + 1] +
          smoothCopy[pos + width - 1] +
          smoothCopy[pos + width] +
          smoothCopy[pos + width + 1];
        if (smoothCopy[pos] === 1 && n8 <= 2) {
          strokeMask[pos] = 0;
        } else if (smoothCopy[pos] === 0 && n8 >= 6 && rgba[pos * 4 + 3] >= 16) {
          strokeMask[pos] = 1;
        }
      }
    }
  }

  if (excludeMask) {
    for (let i = 0; i < total; i++) {
      if (excludeMask[i] === 1) strokeMask[i] = 0;
    }
  }

  for (let i = 0; i < total; i++) {
    if (strokeMask[i]) {
      out[i] = mode === 'add' ? 1 : 0;
    }
  }

  return out;
}

/**
 * Pure RGBA compositing step for an ExtractedLayer's masks (selectionMask, restoredMask, erasedMask).
 * Guarantees:
 * - Smart Brush selectionMask edges receive clean anti-aliased 1px feathering + color defringing.
 * - Erased pixels are always transparent (alpha = 0) on this layer.
 * - Restored pixels pull exact original RGBA from sourceCropData at exact coordinates.
 */
export function applyLayerMasksToRgba(params: {
  cleanedCropRgba: Uint8ClampedArray;
  sourceCropRgba: Uint8ClampedArray;
  bbox: PixelBox;
  isParentBase?: boolean;
  selectionMask?: LayerMaskRegion;
  restoredMask?: LayerMaskRegion;
  erasedMask?: LayerMaskRegion;
}): Uint8ClampedArray {
  const {
    cleanedCropRgba,
    sourceCropRgba,
    bbox,
    isParentBase,
    selectionMask,
    restoredMask,
    erasedMask,
  } = params;

  const w = Math.max(0, Math.round(bbox.width));
  const h = Math.max(0, Math.round(bbox.height));
  const total = w * h;
  const out = new Uint8ClampedArray(cleanedCropRgba);
  if (total === 0) return out;

  if (isParentBase) {
    // Parent base layer starts transparent and reveals ONLY pixels explicitly restored from child erasures
    for (let i = 0; i < total; i++) {
      out[i * 4 + 3] = 0;
    }
  } else if (selectionMask) {
    const sel = decodeMaskRegionIntoBox(selectionMask, bbox);
    if (sel) {
      for (let i = 0; i < total; i++) {
        if (!sel[i]) {
          out[i * 4 + 3] = 0;
        } else {
          out[i * 4] = sourceCropRgba[i * 4];
          out[i * 4 + 1] = sourceCropRgba[i * 4 + 1];
          out[i * 4 + 2] = sourceCropRgba[i * 4 + 2];
          out[i * 4 + 3] = sourceCropRgba[i * 4 + 3];
        }
      }
      // Smooth anti-aliased boundary contour + edge defringing so cutouts have crisp clean edges
      const localBg = estimateBackgroundColor(sourceCropRgba, w, h);
      featherAlphaMask(out, w, h, 2);
      defringeEdges(out, w, h, localBg);
    }
  }

  if (restoredMask) {
    const restored = decodeMaskRegionIntoBox(restoredMask, bbox);
    if (restored) {
      for (let i = 0; i < total; i++) {
        if (restored[i]) {
          out[i * 4] = sourceCropRgba[i * 4];
          out[i * 4 + 1] = sourceCropRgba[i * 4 + 1];
          out[i * 4 + 2] = sourceCropRgba[i * 4 + 2];
          out[i * 4 + 3] = sourceCropRgba[i * 4 + 3];
        }
      }
    }
  }

  if (erasedMask) {
    const erased = decodeMaskRegionIntoBox(erasedMask, bbox);
    if (erased) {
      for (let i = 0; i < total; i++) {
        if (erased[i]) {
          out[i * 4 + 3] = 0;
        }
      }
    }
  }

  return out;
}

/**
 * Computes non-destructive erased/restored mask updates when erasing a stroke from `targetLayer`
 * and restoring those exact pixels into `parentLayer` at their original canvas coordinates.
 */
export function computeEraserTransferMasks(params: {
  targetBbox: PixelBox;
  targetCurrentRgba: Uint8ClampedArray;
  targetErasedMask?: LayerMaskRegion;
  targetRestoredMask?: LayerMaskRegion;
  strokePoints: Array<{ x: number; y: number }>;
  eraserSize: number;
  parentBbox?: PixelBox;
  parentErasedMask?: LayerMaskRegion;
  parentRestoredMask?: LayerMaskRegion;
}): {
  erasedRegion: LayerMaskRegion | null;
  nextTargetErasedMask?: LayerMaskRegion;
  nextTargetRestoredMask?: LayerMaskRegion;
  nextParentBbox?: PixelBox;
  nextParentErasedMask?: LayerMaskRegion;
  nextParentRestoredMask?: LayerMaskRegion;
} {
  const {
    targetBbox,
    targetCurrentRgba,
    targetErasedMask,
    targetRestoredMask,
    strokePoints,
    eraserSize,
    parentBbox,
    parentErasedMask,
    parentRestoredMask,
  } = params;

  const w = Math.max(0, Math.round(targetBbox.width));
  const h = Math.max(0, Math.round(targetBbox.height));
  if (w === 0 || h === 0 || strokePoints.length === 0) {
    return { erasedRegion: null };
  }

  const radius = Math.max(2, eraserSize * 0.5);
  const strokeLocal = rasterizeStrokeCapsule(
    strokePoints,
    radius,
    w,
    h,
    targetBbox.x,
    targetBbox.y
  );

  // Only transfer pixels that are actually opaque (> 8 alpha) in the target layer right now
  const affectedLocal = new Uint8Array(w * h);
  let count = 0;
  for (let i = 0; i < w * h; i++) {
    if (strokeLocal[i] && targetCurrentRgba[i * 4 + 3] > 8) {
      affectedLocal[i] = 1;
      count++;
    }
  }

  if (count === 0) {
    return { erasedRegion: null };
  }

  const erasedRegion = createMaskRegionFromSubMask(affectedLocal, targetBbox);
  if (!erasedRegion) {
    return { erasedRegion: null };
  }

  const nextTargetErasedMask = mergeMaskRegions(targetErasedMask, erasedRegion, 'union');
  const nextTargetRestoredMask = mergeMaskRegions(targetRestoredMask, erasedRegion, 'subtract');

  const nextParentBbox = parentBbox
    ? unionBoxes(parentBbox, erasedRegion.bbox)
    : erasedRegion.bbox;
  const nextParentRestoredMask = mergeMaskRegions(parentRestoredMask, erasedRegion, 'union');
  const nextParentErasedMask = mergeMaskRegions(parentErasedMask, erasedRegion, 'subtract');

  return {
    erasedRegion,
    nextTargetErasedMask,
    nextTargetRestoredMask,
    nextParentBbox,
    nextParentErasedMask,
    nextParentRestoredMask,
  };
}
