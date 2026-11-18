import type {
  CleanupOptions,
  ExtractedLayer,
  LayerCategory,
  LayerMaskRegion,
  PixelBox,
  ShapeGeometry,
} from '../types/layers';
import {
  applyOpenCvGuidedAlphaMatte,
  runOpenCvGrabCutMask,
} from './openCvEngine';

export function computeBoxIoU(a: PixelBox, b: PixelBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.width, b.x + b.width);
  const y2 = Math.min(a.y + a.height, b.y + b.height);
  if (x2 <= x1 || y2 <= y1) return 0;

  const inter = (x2 - x1) * (y2 - y1);
  const areaA = Math.max(1, a.width * a.height);
  const areaB = Math.max(1, b.width * b.height);
  return inter / (areaA + areaB - inter);
}

/**
 * Checks whether a candidate crop box matches an already-cropped layer so the same element
 * is not cropped repeatedly. Distinguishes nested child elements (e.g. a small button inside
 * a large card) from duplicate crops of the same element.
 */
export function findDuplicateCroppedLayer(
  candidate: PixelBox,
  existingLayers: ExtractedLayer[]
): ExtractedLayer | null {
  const candArea = Math.max(1, candidate.width * candidate.height);

  // Check highest z-index layers first so foreground elements take priority
  const ordered = [...existingLayers].sort((a, b) => b.zIndex - a.zIndex);
  for (const layer of ordered) {
    const iou = computeBoxIoU(candidate, layer.bbox);
    if (iou >= 0.55) {
      return layer;
    }

    const layerArea = Math.max(1, layer.bbox.width * layer.bbox.height);
    const sizeRatio = Math.max(candArea, layerArea) / Math.min(candArea, layerArea);
    if (sizeRatio <= 1.65) {
      const x1 = Math.max(candidate.x, layer.bbox.x);
      const y1 = Math.max(candidate.y, layer.bbox.y);
      const x2 = Math.min(candidate.x + candidate.width, layer.bbox.x + layer.bbox.width);
      const y2 = Math.min(candidate.y + candidate.height, layer.bbox.y + layer.bbox.height);
      if (x2 > x1 && y2 > y1) {
        const inter = (x2 - x1) * (y2 - y1);
        if (inter / Math.min(candArea, layerArea) >= 0.82) {
          return layer;
        }
      }
    }
  }

  return null;
}

export interface RgbaBuffer {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface DetectedRegion {
  bbox: PixelBox;
  shape: ShapeGeometry;
  category: LayerCategory;
  area: number;
  circularity: number;
  fillRatio: number;
  seedPoint?: { x: number; y: number };
  bgColor: [number, number, number];
  isMultiColorObject?: boolean;
  label?: string;
  erasedMask?: LayerMaskRegion;
  childCandidate?: DetectedRegion;
}

export function colorDistanceSq(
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
  return dr * dr + dg * dg + db * db;
}

/**
 * Estimates the dominant background color by sampling the 4 corners and perimeter pixels.
 */
export function estimateBackgroundColor(
  data: Uint8ClampedArray,
  width: number,
  height: number
): [number, number, number] {
  if (width === 0 || height === 0) return [255, 255, 255];

  const samples: Array<[number, number, number]> = [];
  const stepX = Math.max(1, Math.floor(width / 16));
  const stepY = Math.max(1, Math.floor(height / 16));

  const pushIfOpaque = (x: number, y: number) => {
    const idx = (y * width + x) * 4;
    if (data[idx + 3] > 20) {
      samples.push([data[idx], data[idx + 1], data[idx + 2]]);
    }
  };

  for (let x = 0; x < width; x += stepX) {
    pushIfOpaque(x, 0);
    pushIfOpaque(x, height - 1);
  }
  for (let y = 0; y < height; y += stepY) {
    pushIfOpaque(0, y);
    pushIfOpaque(width - 1, y);
  }

  if (samples.length === 0) {
    return [255, 255, 255];
  }

  // Bucket colors by 8-level quantization to find mode
  const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();
  for (const [r, g, b] of samples) {
    const key = `${r >> 3},${g >> 3},${b >> 3}`;
    const existing = buckets.get(key);
    if (existing) {
      existing.count += 1;
      existing.r += r;
      existing.g += g;
      existing.b += b;
    } else {
      buckets.set(key, { count: 1, r, g, b });
    }
  }

  let best = { count: -1, r: 255, g: 255, b: 255 };
  for (const entry of buckets.values()) {
    if (entry.count > best.count) {
      best = entry;
    }
  }

  return [
    Math.round(best.r / best.count),
    Math.round(best.g / best.count),
    Math.round(best.b / best.count),
  ];
}

/**
 * Classifies a binary foreground mask's geometry into circle, square, rectangle, pill, icon, or organic.
 */
export function classifyGeometry(
  mask: Uint8Array,
  width: number,
  height: number
): { shape: ShapeGeometry; category: LayerCategory; area: number; circularity: number; fillRatio: number } {
  let area = 0;
  let perimeter = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (mask[idx] === 1) {
        area++;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        const isEdge =
          x === 0 ||
          x === width - 1 ||
          y === 0 ||
          y === height - 1 ||
          mask[idx - 1] === 0 ||
          mask[idx + 1] === 0 ||
          mask[idx - width] === 0 ||
          mask[idx + width] === 0;
        if (isEdge) perimeter++;
      }
    }
  }

  if (area === 0 || maxX < minX || maxY < minY) {
    return { shape: 'organic', category: 'object', area: 0, circularity: 0, fillRatio: 0 };
  }

  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const boxArea = bw * bh;
  const fillRatio = area / boxArea;
  const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
  const circularity = perimeter > 0 ? (4 * Math.PI * area) / (perimeter * perimeter) : 0;

  if (aspect <= 1.22 && circularity >= 0.72 && fillRatio >= 0.65 && fillRatio <= 0.88) {
    return { shape: 'circle', category: 'shape', area, circularity, fillRatio };
  }
  if (aspect <= 1.2 && fillRatio >= 0.38 && fillRatio < 0.65 && bw >= 32 && bh >= 32) {
    return { shape: 'circle', category: 'shape', area, circularity, fillRatio };
  }
  if (aspect <= 1.18 && fillRatio >= 0.86) {
    return { shape: 'square', category: 'shape', area, circularity, fillRatio };
  }
  if (aspect > 1.18 && fillRatio >= 0.88) {
    return { shape: 'rectangle', category: 'shape', area, circularity, fillRatio };
  }
  if (aspect >= 1.7 && fillRatio >= 0.74 && fillRatio < 0.88) {
    return { shape: 'pill', category: 'ui-element', area, circularity, fillRatio };
  }
  if (bw <= 88 && bh <= 88 && area < 6500) {
    return { shape: 'icon', category: 'ui-element', area, circularity, fillRatio };
  }
  return { shape: 'organic', category: 'object', area, circularity, fillRatio };
}

function computeSobelEdgeMap(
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
 * Generates an alpha-cleaned RGBA copy of a cropped region.
 * Uses edge-stopped exterior backdrop flooding and guaranteed interior fill so objects keep
 * 100% solid interiors (zero missing areas) and smooth anti-aliased edges.
 */
export function applyTransparentCleanup(
  sourceData: Uint8ClampedArray,
  width: number,
  height: number,
  options: CleanupOptions
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(sourceData);
  const total = width * height;
  if (total === 0 || options.tolerance <= 0) return out;

  const tolSq = options.tolerance * options.tolerance * 3;
  const localPerimeterBg = estimateBackgroundColor(sourceData, width, height);
  const bg = options.useLocalCropBg
    ? localPerimeterBg
    : options.bgColor ?? localPerimeterBg;

  let perimeterSamples = 0;
  let perimeterMatchesCanvasBg = 0;
  const checkPerim = (x: number, y: number) => {
    perimeterSamples++;
    const idx = (y * width + x) * 4;
    if (sourceData[idx + 3] < 20) {
      perimeterMatchesCanvasBg++;
      return;
    }
    if (
      colorDistanceSq(
        sourceData[idx],
        sourceData[idx + 1],
        sourceData[idx + 2],
        bg[0],
        bg[1],
        bg[2]
      ) <= Math.max(192, tolSq * 1.1)
    ) {
      perimeterMatchesCanvasBg++;
    }
  };
  const stepX = Math.max(1, Math.floor(width / 24));
  const stepY = Math.max(1, Math.floor(height / 24));
  for (let x = 0; x < width; x += stepX) {
    checkPerim(x, 0);
    checkPerim(x, height - 1);
  }
  for (let y = 0; y < height; y += stepY) {
    checkPerim(0, y);
    checkPerim(width - 1, y);
  }
  const perimeterIsCanvasBg =
    perimeterSamples > 0 && perimeterMatchesCanvasBg / perimeterSamples >= 0.48;

  const cropEdgeMag = computeSobelEdgeMap(sourceData, width, height);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  // Path A: Edge-bounded exterior backdrop removal for UI elements/sub-objects cropped inside a card
  // Strips ONLY the surrounding card backdrop from the crop perimeter while keeping 100% of the
  // interior object (gradients, icons, text, progress fills) completely solid.
  if (
    !options.preserveMultiColorObject &&
    !perimeterIsCanvasBg &&
    options.seedPoint &&
    options.seedPoint.x >= 0 &&
    options.seedPoint.x < width &&
    options.seedPoint.y >= 0 &&
    options.seedPoint.y < height
  ) {
    const sx = Math.floor(options.seedPoint.x);
    const sy = Math.floor(options.seedPoint.y);
    const sIdx = (sy * width + sx) * 4;
    const sr = sourceData[sIdx];
    const sg = sourceData[sIdx + 1];
    const sb = sourceData[sIdx + 2];

    const seedVsLocalBgSq = colorDistanceSq(
      sr,
      sg,
      sb,
      localPerimeterBg[0],
      localPerimeterBg[1],
      localPerimeterBg[2]
    );

    if (seedVsLocalBgSq >= 48) {
      const extTolSq = Math.min(
        Math.max(192, tolSq * 1.1),
        Math.max(72, seedVsLocalBgSq * 0.52)
      );
      const stepTolSq = Math.max(140, extTolSq * 0.6);
      const canvasBgTolSq = Math.min(256, tolSq * 0.5);

      const extMask = new Uint8Array(total);
      head = 0;
      tail = 0;

      const isBackdropPixel = (pos: number, refR: number, refG: number, refB: number): boolean => {
        const idx = pos * 4;
        if (sourceData[idx + 3] < 16) return true;
        const r = sourceData[idx];
        const g = sourceData[idx + 1];
        const b = sourceData[idx + 2];

        const distLocal = colorDistanceSq(
          r,
          g,
          b,
          localPerimeterBg[0],
          localPerimeterBg[1],
          localPerimeterBg[2]
        );
        const distCanvasBg = colorDistanceSq(r, g, b, bg[0], bg[1], bg[2]);
        const distSeed = colorDistanceSq(r, g, b, sr, sg, sb);

        // Stop before touching foreground seed color range
        if (distSeed < Math.min(distLocal, distCanvasBg) * 0.85) return false;
        // Stop on crisp object boundaries unless strictly identical to perimeter backdrop
        if (cropEdgeMag[pos] > 32 && distLocal > 48 && distCanvasBg > 48) return false;

        const stepDist = colorDistanceSq(r, g, b, refR, refG, refB);
        if (stepDist > stepTolSq && distLocal > 48) return false;

        return distLocal <= extTolSq || distCanvasBg <= canvasBgTolSq;
      };

      const trySeedExt = (pos: number) => {
        if (extMask[pos] === 1) return;
        const idx = pos * 4;
        if (sourceData[idx + 3] < 16) {
          extMask[pos] = 1;
          queue[tail++] = pos;
          return;
        }
        const distLocal = colorDistanceSq(
          sourceData[idx],
          sourceData[idx + 1],
          sourceData[idx + 2],
          localPerimeterBg[0],
          localPerimeterBg[1],
          localPerimeterBg[2]
        );
        const distCanvasBg = colorDistanceSq(
          sourceData[idx],
          sourceData[idx + 1],
          sourceData[idx + 2],
          bg[0],
          bg[1],
          bg[2]
        );
        const distSeed = colorDistanceSq(
          sourceData[idx],
          sourceData[idx + 1],
          sourceData[idx + 2],
          sr,
          sg,
          sb
        );
        if (
          distSeed > Math.min(distLocal, distCanvasBg) * 1.1 &&
          (distLocal <= extTolSq || distCanvasBg <= canvasBgTolSq)
        ) {
          extMask[pos] = 1;
          queue[tail++] = pos;
        }
      };

      for (let x = 0; x < width; x++) {
        trySeedExt(x);
        trySeedExt((height - 1) * width + x);
      }
      for (let y = 0; y < height; y++) {
        trySeedExt(y * width);
        trySeedExt(y * width + (width - 1));
      }

      while (head < tail) {
        const pos = queue[head++];
        const px = pos % width;
        const py = (pos / width) | 0;
        const cIdx = pos * 4;
        const cr = sourceData[cIdx];
        const cg = sourceData[cIdx + 1];
        const cb = sourceData[cIdx + 2];

        const neighbors = [
          px > 0 ? pos - 1 : -1,
          px < width - 1 ? pos + 1 : -1,
          py > 0 ? pos - width : -1,
          py < height - 1 ? pos + width : -1,
        ];
        for (let i = 0; i < 4; i++) {
          const nPos = neighbors[i];
          if (nPos >= 0 && extMask[nPos] === 0 && isBackdropPixel(nPos, cr, cg, cb)) {
            extMask[nPos] = 1;
            queue[tail++] = nPos;
          }
        }
      }

      // Smooth 1px isolated mask pinholes/fringes
      cleanBinaryMaskSpecks(extMask, width, height);

      let fgCount = 0;
      let extCount = 0;
      for (let i = 0; i < total; i++) {
        if (extMask[i] === 1) extCount++;
        else fgCount++;
      }

      if (extCount > 0 && fgCount > total * 0.04) {
        if (!options.preserveEnclosedChildren) {
          // Optional: if user turned off Preserve Enclosed Icons/Text, strip interior backdrop-like pixels
          for (let i = 0; i < total; i++) {
            if (extMask[i] === 0) {
              const idx = i * 4;
              const d = colorDistanceSq(
                sourceData[idx],
                sourceData[idx + 1],
                sourceData[idx + 2],
                localPerimeterBg[0],
                localPerimeterBg[1],
                localPerimeterBg[2]
              );
              if (d <= extTolSq * 0.65) extMask[i] = 1;
            }
          }
        }

        for (let i = 0; i < total; i++) {
          if (extMask[i] === 1) {
            out[i * 4 + 3] = 0;
          }
        }
        if (options.edgeFeather > 0) {
          featherAlphaMask(out, width, height, options.edgeFeather);
        }
        if (options.defringe) {
          defringeEdges(out, width, height, localPerimeterBg);
        }
        return out;
      }
    }
  }

  // Path B: Edge-Aware Perimeter Flood-Fill Background Removal + Guaranteed Solid Interior
  let effectiveTol = options.tolerance;
  const preserveObj = Boolean(options.preserveMultiColorObject && !options.useLocalCropBg);
  if (preserveObj || !options.useLocalCropBg) {
    const pDists: number[] = [];
    const clusterCutoff = Math.max(22, Math.round(options.tolerance * 0.72));
    const sampleP = (x: number, y: number) => {
      const idx = (y * width + x) * 4;
      if (sourceData[idx + 3] < 20) return;
      const d = Math.max(
        Math.abs(sourceData[idx] - bg[0]),
        Math.abs(sourceData[idx + 1] - bg[1]),
        Math.abs(sourceData[idx + 2] - bg[2])
      );
      // Only measure noise spread within pixels belonging to the background color cluster
      // (prevents foreground objects touching the crop edge from inflating p90!)
      if (d <= clusterCutoff) {
        pDists.push(d);
      }
    };
    const sxStep = Math.max(1, Math.floor(width / 32));
    const syStep = Math.max(1, Math.floor(height / 32));
    for (let x = 0; x < width; x += sxStep) {
      sampleP(x, 0);
      sampleP(x, height - 1);
    }
    for (let y = 0; y < height; y += syStep) {
      sampleP(0, y);
      sampleP(width - 1, y);
    }
    pDists.sort((a, b) => a - b);
    const p90 = pDists.length > 0 ? pDists[Math.floor(pDists.length * 0.9)] : 0;
    if (preserveObj && options.tolerance <= 50) {
      const cap = p90 <= 4 ? Math.max(6, Math.round(p90 + 4)) : Math.max(8, Math.round(p90 + 7));
      effectiveTol = Math.min(options.tolerance, cap);
    }
  }

  const effectiveTolSq = effectiveTol * effectiveTol * 3;
  const gradTolSq = Math.min(options.tolerance, 28) * Math.min(options.tolerance, 28) * 3;
  const strictSeedTolSq = preserveObj ? 3 * 3 * 3 : 4 * 4 * 3;
  const stepJumpTolSq = Math.max(160, Math.min(360, Math.round(effectiveTolSq * 0.65)));
  const gradStepTolSq = 4 * 4 * 3;

  const bgMask = new Uint8Array(total);
  head = 0;
  tail = 0;

  const isBgLike = (pos: number, customTolSq: number, prevR?: number, prevG?: number, prevB?: number): boolean => {
    const idx = pos * 4;
    if (sourceData[idx + 3] < 16) return true;
    const r = sourceData[idx];
    const g = sourceData[idx + 1];
    const b = sourceData[idx + 2];
    const dist = colorDistanceSq(r, g, b, bg[0], bg[1], bg[2]);
    if (dist <= strictSeedTolSq) return true;
    if (cropEdgeMag[pos] >= (preserveObj ? 20 : 36)) return false;
    if (typeof prevR === 'number' && typeof prevG === 'number' && typeof prevB === 'number') {
      const stepDist = colorDistanceSq(r, g, b, prevR, prevG, prevB);
      if (stepDist > stepJumpTolSq && dist > 36) {
        return false;
      }
      if (dist <= customTolSq) return true;
      // Follow smooth, edge-free studio gradients when stepping gently across low-gradient pixels
      if (preserveObj && cropEdgeMag[pos] < 14 && stepDist <= gradStepTolSq && dist <= gradTolSq) {
        return true;
      }
      return false;
    }
    return dist <= customTolSq;
  };

  const pushSeed = (pos: number, prevR?: number, prevG?: number, prevB?: number) => {
    if (bgMask[pos] === 0 && isBgLike(pos, effectiveTolSq, prevR, prevG, prevB)) {
      bgMask[pos] = 1;
      queue[tail++] = pos;
    }
  };

  for (let x = 0; x < width; x++) {
    pushSeed(x);
    pushSeed((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    pushSeed(y * width);
    pushSeed(y * width + (width - 1));
  }

  while (head < tail) {
    const pos = queue[head++];
    const px = pos % width;
    const py = (pos / width) | 0;
    const idx = pos * 4;
    const cr = sourceData[idx];
    const cg = sourceData[idx + 1];
    const cb = sourceData[idx + 2];

    if (px > 0) pushSeed(pos - 1, cr, cg, cb);
    if (px < width - 1) pushSeed(pos + 1, cr, cg, cb);
    if (py > 0) pushSeed(pos - width, cr, cg, cb);
    if (py < height - 1) pushSeed(pos + width, cr, cg, cb);
  }

  cleanBinaryMaskSpecks(bgMask, width, height);

  if (options.punchInteriorHoles) {
    const holeTolSq = effectiveTolSq * 0.65;
    for (let i = 0; i < total; i++) {
      if (bgMask[i] === 0 && isBgLike(i, holeTolSq)) {
        bgMask[i] = 1;
      }
    }
  }

  for (let i = 0; i < total; i++) {
    if (bgMask[i] === 1) {
      out[i * 4 + 3] = 0;
    }
  }

  // Strip ONLY small disconnected corner padding fragments while keeping all sizable/interior object parts
  if (
    options.preserveMultiColorObject &&
    !options.punchInteriorHoles &&
    options.seedPoint &&
    options.seedPoint.x >= 0 &&
    options.seedPoint.x < width &&
    options.seedPoint.y >= 0 &&
    options.seedPoint.y < height
  ) {
    let sx = Math.floor(options.seedPoint.x);
    let sy = Math.floor(options.seedPoint.y);
    let startPos = sy * width + sx;
    if (out[startPos * 4 + 3] < 16) {
      let foundSeed = false;
      for (let rad = 1; rad <= 16 && !foundSeed; rad++) {
        for (let dy = -rad; dy <= rad && !foundSeed; dy++) {
          for (let dx = -rad; dx <= rad && !foundSeed; dx++) {
            const nx = sx + dx;
            const ny = sy + dy;
            if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
              const p = ny * width + nx;
              if (out[p * 4 + 3] >= 16) {
                sx = nx;
                sy = ny;
                startPos = p;
                foundSeed = true;
              }
            }
          }
        }
      }
    }

    if (out[startPos * 4 + 3] >= 16) {
      const fgMask = new Uint8Array(total);
      head = 0;
      tail = 0;
      fgMask[startPos] = 1;
      queue[tail++] = startPos;
      let keptCount = 0;

      while (head < tail) {
        const pos = queue[head++];
        keptCount++;
        const px = pos % width;
        const py = (pos / width) | 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = py + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = px + dx;
            if (nx < 0 || nx >= width) continue;
            const nPos = ny * width + nx;
            if (fgMask[nPos] === 0 && out[nPos * 4 + 3] >= 16) {
              fgMask[nPos] = 1;
              queue[tail++] = nPos;
            }
          }
        }
      }

      if (keptCount > total * 0.04) {
        // Keep secondary interior components (e.g. non-touching parts inside object silhouette);
        // only remove small fragments strictly sitting in outer 3px crop padding
        const visitedOther = new Uint8Array(total);
        for (let i = 0; i < total; i++) {
          if (fgMask[i] === 1 || out[i * 4 + 3] < 16 || visitedOther[i] === 1) continue;
          const comp: number[] = [];
          let touchesBorder = false;
          head = 0;
          tail = 0;
          visitedOther[i] = 1;
          queue[tail++] = i;
          while (head < tail) {
            const p = queue[head++];
            comp.push(p);
            const px = p % width;
            const py = (p / width) | 0;
            if (px <= 2 || px >= width - 3 || py <= 2 || py >= height - 3) {
              touchesBorder = true;
            }
            for (let dy = -1; dy <= 1; dy++) {
              const ny = py + dy;
              if (ny < 0 || ny >= height) continue;
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                const nx = px + dx;
                if (nx < 0 || nx >= width) continue;
                const np = ny * width + nx;
                if (visitedOther[np] === 0 && fgMask[np] === 0 && out[np * 4 + 3] >= 16) {
                  visitedOther[np] = 1;
                  queue[tail++] = np;
                }
              }
            }
          }
          if (touchesBorder && comp.length < keptCount * 0.14) {
            for (const p of comp) {
              out[p * 4 + 3] = 0;
            }
          }
        }
      }
    }
  }

  if (options.openCvGrabCut && total >= 16) {
    const initMask = new Uint8Array(total);
    let fgCount = 0;
    for (let i = 0; i < total; i++) {
      if (out[i * 4 + 3] >= 16) {
        initMask[i] = 1;
        fgCount++;
      }
    }
    const grabMask = runOpenCvGrabCutMask(
      sourceData,
      width,
      height,
      fgCount > 0 && fgCount < total ? initMask : undefined,
      2
    );
    let grabKept = 0;
    for (let i = 0; i < total; i++) {
      if (grabMask[i] === 1 && out[i * 4 + 3] >= 16) grabKept++;
    }
    // Apply GrabCut refinement if it preserves a valid foreground core
    if (grabKept >= Math.max(8, Math.floor(total * 0.02))) {
      for (let i = 0; i < total; i++) {
        if (grabMask[i] === 0) {
          out[i * 4 + 3] = 0;
        }
      }
    }
  }

  if (options.edgeFeather > 0) {
    featherAlphaMask(out, width, height, options.edgeFeather);
  }
  if (options.openCvAdaptiveMatte) {
    applyOpenCvGuidedAlphaMatte(out, width, height);
  }
  if (options.defringe) {
    defringeEdges(out, width, height, bg);
  }

  return out;
}

/**
 * Removes 1px isolated pinholes and 1px jagged background notches along edges.
 */
export function cleanBinaryMaskSpecks(mask: Uint8Array, width: number, height: number): void {
  if (width < 4 || height < 4) return;
  const copy = new Uint8Array(mask);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const pos = row + x;
      const sum =
        copy[pos - 1] +
        copy[pos + 1] +
        copy[pos - width] +
        copy[pos + width];
      if (copy[pos] === 0 && sum === 4) {
        mask[pos] = 1;
      } else if (copy[pos] === 1 && sum === 0) {
        mask[pos] = 0;
      }
    }
  }
}

/**
 * Smooth Gaussian-weighted boundary anti-aliasing matte.
 * Only softens the immediate contour transition so object interiors stay 100% solid (alpha = 255).
 */
export function featherAlphaMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number
): void {
  const passes = Math.min(3, Math.max(1, Math.round(radius)));
  const total = width * height;
  if (width < 3 || height < 3) return;

  const alphaSrc = new Uint8ClampedArray(total);
  const alphaDst = new Uint8ClampedArray(total);
  for (let i = 0; i < total; i++) {
    alphaSrc[i] = rgba[i * 4 + 3];
    alphaDst[i] = alphaSrc[i];
  }

  // Identify boundary pixels (next to an alpha transition) so interior stays strictly 255
  const isEdgeBand = new Uint8Array(total);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const pos = row + x;
      const a = alphaSrc[pos];
      if (a > 0) {
        if (
          alphaSrc[pos - 1] === 0 ||
          alphaSrc[pos + 1] === 0 ||
          alphaSrc[pos - width] === 0 ||
          alphaSrc[pos + width] === 0
        ) {
          isEdgeBand[pos] = 1;
          if (passes >= 2) {
            isEdgeBand[pos - 1] = 1;
            isEdgeBand[pos + 1] = 1;
            isEdgeBand[pos - width] = 1;
            isEdgeBand[pos + width] = 1;
          }
        }
      }
    }
  }

  for (let pass = 0; pass < passes; pass++) {
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const pos = row + x;
        if (isEdgeBand[pos] === 0) continue;
        const a = alphaSrc[pos];
        if (a === 0) continue;

        const wSum =
          alphaSrc[pos - width - 1] +
          2 * alphaSrc[pos - width] +
          alphaSrc[pos - width + 1] +
          2 * alphaSrc[pos - 1] +
          4 * a +
          2 * alphaSrc[pos + 1] +
          alphaSrc[pos + width - 1] +
          2 * alphaSrc[pos + width] +
          alphaSrc[pos + width + 1];

        // Keep slight bias toward solid so thin strokes never vanish
        alphaDst[pos] = Math.min(255, Math.round((wSum / 16) * 1.06));
      }
    }
    alphaSrc.set(alphaDst);
  }

  for (let i = 0; i < total; i++) {
    if (rgba[i * 4 + 3] > 0) {
      rgba[i * 4 + 3] = alphaSrc[i];
    }
  }
}

export function defringeEdges(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  bg: [number, number, number]
): void {
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = (y * width + x) * 4;
      const a = rgba[idx + 3];
      if (a > 12 && a < 245) {
        // Prefer pulling clean color from nearest fully-opaque interior neighbor to eliminate dark/white halos
        let sumR = 0;
        let sumG = 0;
        let sumB = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nIdx = ((y + dy) * width + (x + dx)) * 4;
            if (rgba[nIdx + 3] >= 245) {
              sumR += rgba[nIdx];
              sumG += rgba[nIdx + 1];
              sumB += rgba[nIdx + 2];
              count++;
            }
          }
        }
        if (count > 0 && a < 180) {
          rgba[idx] = Math.round(sumR / count);
          rgba[idx + 1] = Math.round(sumG / count);
          rgba[idx + 2] = Math.round(sumB / count);
        } else {
          const alphaNorm = a / 255;
          rgba[idx] = Math.min(255, Math.max(0, Math.round((rgba[idx] - bg[0] * (1 - alphaNorm)) / alphaNorm)));
          rgba[idx + 1] = Math.min(255, Math.max(0, Math.round((rgba[idx + 1] - bg[1] * (1 - alphaNorm)) / alphaNorm)));
          rgba[idx + 2] = Math.min(255, Math.max(0, Math.round((rgba[idx + 2] - bg[2] * (1 - alphaNorm)) / alphaNorm)));
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Object-First Region Adjacency Graph (RAG) & Shape-Aware Segmentation Engine
// ---------------------------------------------------------------------------

interface LeafRegionStats {
  id: number;
  area: number;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  perimeter: number;
  bgContact: number;
  sumR: number;
  sumG: number;
  sumB: number;
}

export interface RagMergedGroup extends LeafRegionStats {
  isMultiColor: boolean;
  isWordLine?: boolean;
  leafIds: number[];
}

export interface RagSegmentationResult {
  workW: number;
  workH: number;
  scaleX: number;
  scaleY: number;
  bg: [number, number, number];
  bgMask: Uint8Array;
  leafMap: Int32Array;
  leafStats: LeafRegionStats[];
  mergedRootOfLeaf: Int32Array;
  mergedObjects: Map<number, RagMergedGroup>;
  enclosesChild: Uint8Array;
  isStackedCard: Uint8Array;
}

export function runObjectRagSegmentation(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 36
): RagSegmentationResult {
  const MAX_WORK_DIM = 400;
  const maxDim = Math.max(width, height);
  const downScale = maxDim > MAX_WORK_DIM ? MAX_WORK_DIM / maxDim : 1;
  const workW = Math.max(1, Math.round(width * downScale));
  const workH = Math.max(1, Math.round(height * downScale));
  const scaleX = width / workW;
  const scaleY = height / workH;
  const workTotal = workW * workH;

  // Build working RGBA buffer using 2x2 cell averaging when downsampling so thin edges are never skipped
  let workData: Uint8ClampedArray;
  if (workW === width && workH === height) {
    workData = data;
  } else {
    workData = new Uint8ClampedArray(workTotal * 4);
    const useSubSampling = scaleX >= 1.5 || scaleY >= 1.5;
    for (let y = 0; y < workH; y++) {
      const y0 = y * scaleY;
      for (let x = 0; x < workW; x++) {
        const x0 = x * scaleX;
        const dIdx = (y * workW + x) * 4;
        if (!useSubSampling) {
          const sx = Math.min(width - 1, Math.floor(x0));
          const sy = Math.min(height - 1, Math.floor(y0));
          const sIdx = (sy * width + sx) * 4;
          workData[dIdx] = data[sIdx];
          workData[dIdx + 1] = data[sIdx + 1];
          workData[dIdx + 2] = data[sIdx + 2];
          workData[dIdx + 3] = data[sIdx + 3];
        } else {
          const sxA = Math.min(width - 1, Math.floor(x0 + scaleX * 0.25));
          const sxB = Math.min(width - 1, Math.floor(x0 + scaleX * 0.75));
          const syA = Math.min(height - 1, Math.floor(y0 + scaleY * 0.25));
          const syB = Math.min(height - 1, Math.floor(y0 + scaleY * 0.75));
          const i00 = (syA * width + sxA) * 4;
          const i10 = (syA * width + sxB) * 4;
          const i01 = (syB * width + sxA) * 4;
          const i11 = (syB * width + sxB) * 4;
          workData[dIdx] = (data[i00] + data[i10] + data[i01] + data[i11]) >> 2;
          workData[dIdx + 1] = (data[i00 + 1] + data[i10 + 1] + data[i01 + 1] + data[i11 + 1]) >> 2;
          workData[dIdx + 2] = (data[i00 + 2] + data[i10 + 2] + data[i01 + 2] + data[i11 + 2]) >> 2;
          workData[dIdx + 3] = (data[i00 + 3] + data[i10 + 3] + data[i01 + 3] + data[i11 + 3]) >> 2;
        }
      }
    }
  }

  const bg = estimateBackgroundColor(workData, workW, workH);

  // Measure background noise spread ONLY across perimeter pixels within the background cluster
  // so foreground objects touching edges/corners cannot inflate strictBgTol and swallow white clothing.
  const borderClusterDists: number[] = [];
  const sampleBorder = (x: number, y: number) => {
    const idx = (y * workW + x) * 4;
    if (workData[idx + 3] < 20) return;
    const maxDiff = Math.max(
      Math.abs(workData[idx] - bg[0]),
      Math.abs(workData[idx + 1] - bg[1]),
      Math.abs(workData[idx + 2] - bg[2])
    );
    if (maxDiff <= 22) {
      borderClusterDists.push(maxDiff);
    }
  };
  for (let x = 0; x < workW; x += 2) {
    sampleBorder(x, 0);
    sampleBorder(x, workH - 1);
  }
  for (let y = 0; y < workH; y += 2) {
    sampleBorder(0, y);
    sampleBorder(workW - 1, y);
  }
  borderClusterDists.sort((a, b) => a - b);
  const p90Spread =
    borderClusterDists.length > 0
      ? borderClusterDists[Math.floor(borderClusterDists.length * 0.9)]
      : 0;
  const strictBgTol = Math.min(tolerance, Math.max(6, Math.round(p90Spread + 5)));
  const bgTolSq = strictBgTol * strictBgTol * 3;
  const gradBgTol = Math.min(tolerance, Math.max(strictBgTol, 28));
  const gradBgTolSq = gradBgTol * gradBgTol * 3;
  const ultraStrictBgTolSq = 3 * 3 * 3;
  const bgStepTolSq = 12 * 12 * 3;
  const gradStepTolSq = 4 * 4 * 3;

  // Compute multi-channel Sobel gradient magnitude on working grid to block background flood AND
  // separate same-tone / dark-on-dark UI elements (e.g. dark button inside black card) by edges.
  const edgeMag = computeSobelEdgeMap(workData, workW, workH);

  // 1. Flood-fill exterior canvas backdrop from all 4 image edges
  const bgMask = new Uint8Array(workTotal);
  const queue = new Int32Array(workTotal);
  let head = 0;
  let tail = 0;

  const isWorkBg = (pos: number, prevR?: number, prevG?: number, prevB?: number) => {
    const idx = pos * 4;
    if (workData[idx + 3] < 20) return true;
    const r = workData[idx];
    const g = workData[idx + 1];
    const b = workData[idx + 2];
    const dist = colorDistanceSq(r, g, b, bg[0], bg[1], bg[2]);
    if (dist <= ultraStrictBgTolSq) return true;
    if (edgeMag[pos] >= 22) return false;
    if (typeof prevR === 'number' && typeof prevG === 'number' && typeof prevB === 'number') {
      const stepDist = colorDistanceSq(r, g, b, prevR, prevG, prevB);
      if (stepDist > bgStepTolSq && dist > 6 * 6 * 3) {
        return false;
      }
      if (dist <= bgTolSq) return true;
      // Follow smooth, edge-free studio/ambient background gradients without crossing object contours
      if (edgeMag[pos] < 14 && stepDist <= gradStepTolSq && dist <= gradBgTolSq) {
        return true;
      }
      return false;
    }
    return dist <= bgTolSq;
  };

  const pushBg = (pos: number, prevR?: number, prevG?: number, prevB?: number) => {
    if (bgMask[pos] === 0 && isWorkBg(pos, prevR, prevG, prevB)) {
      bgMask[pos] = 1;
      queue[tail++] = pos;
    }
  };

  for (let x = 0; x < workW; x++) {
    pushBg(x);
    pushBg((workH - 1) * workW + x);
  }
  for (let y = 0; y < workH; y++) {
    pushBg(y * workW);
    pushBg(y * workW + (workW - 1));
  }

  while (head < tail) {
    const pos = queue[head++];
    const px = pos % workW;
    const py = (pos / workW) | 0;
    const idx = pos * 4;
    const cr = workData[idx];
    const cg = workData[idx + 1];
    const cb = workData[idx + 2];
    if (px > 0) pushBg(pos - 1, cr, cg, cb);
    if (px < workW - 1) pushBg(pos + 1, cr, cg, cb);
    if (py > 0) pushBg(pos - workW, cr, cg, cb);
    if (py < workH - 1) pushBg(pos + workW, cr, cg, cb);
  }

  // 2. Partition foreground pixels into tight edge-bounded superpixels (watershed-style region growing)
  // Keeping superpixels crisp prevents adjacent dark objects (trousers/table/laptop/dark cards) from bleeding
  // into a single leaf before Pass 2 geometric & contact barriers evaluate them.
  const leafMap = new Int32Array(workTotal).fill(-1);
  const leafStats: LeafRegionStats[] = [];
  const leafTol = Math.min(18, Math.max(12, Math.round(tolerance * 0.42)));
  const leafTolSq = leafTol * leafTol * 3;
  const stepTolSq = 9 * 9 * 3;
  const EDGE_BARRIER = 20;

  const growLeafFrom = (startPos: number, respectEdgeBarrier: boolean) => {
    const sx = startPos % workW;
    const sy = (startPos / workW) | 0;
    const id = leafStats.length;
    const sIdx = startPos * 4;
    const sr = workData[sIdx];
    const sg = workData[sIdx + 1];
    const sb = workData[sIdx + 2];

    leafMap[startPos] = id;
    head = 0;
    tail = 0;
    queue[tail++] = startPos;

    let area = 0;
    let minX = sx;
    let maxX = sx;
    let minY = sy;
    let maxY = sy;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;

    while (head < tail) {
      const pos = queue[head++];
      const px = pos % workW;
      const py = (pos / workW) | 0;
      const idx = pos * 4;

      area++;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
      sumR += workData[idx];
      sumG += workData[idx + 1];
      sumB += workData[idx + 2];

      const curR = workData[idx];
      const curG = workData[idx + 1];
      const curB = workData[idx + 2];

      const neighbors = [
        px > 0 ? pos - 1 : -1,
        px < workW - 1 ? pos + 1 : -1,
        py > 0 ? pos - workW : -1,
        py < workH - 1 ? pos + workW : -1,
      ];

      for (let i = 0; i < 4; i++) {
        const nPos = neighbors[i];
        if (nPos < 0 || bgMask[nPos] === 1 || leafMap[nPos] !== -1) continue;
        const nIdx = nPos * 4;
        const nr = workData[nIdx];
        const ng = workData[nIdx + 1];
        const nb = workData[nIdx + 2];
        const nSat = Math.max(nr, ng, nb) - Math.min(nr, ng, nb);
        const sameVividColor =
          nSat >= 95 &&
          colorDistanceSq(nr, ng, nb, sr, sg, sb) <= 12 * 12 * 3 &&
          colorDistanceSq(nr, ng, nb, curR, curG, curB) <= 8 * 8 * 3;
        if (respectEdgeBarrier && edgeMag[nPos] >= EDGE_BARRIER && !sameVividColor) continue;
        if (
          colorDistanceSq(nr, ng, nb, sr, sg, sb) <= leafTolSq &&
          colorDistanceSq(nr, ng, nb, curR, curG, curB) <= stepTolSq
        ) {
          leafMap[nPos] = id;
          queue[tail++] = nPos;
        }
      }
    }

    leafStats.push({
      id,
      area,
      minX,
      maxX,
      minY,
      maxY,
      perimeter: 0,
      bgContact: 0,
      sumR,
      sumG,
      sumB,
    });
  };

  // Pass 2a: Flood smooth interior regions bounded by Sobel edges
  for (let y = 0; y < workH; y++) {
    for (let x = 0; x < workW; x++) {
      const startPos = y * workW + x;
      if (bgMask[startPos] === 1 || leafMap[startPos] !== -1) continue;
      if (edgeMag[startPos] >= EDGE_BARRIER) {
        const sIdx = startPos * 4;
        const sr = workData[sIdx];
        const sg = workData[sIdx + 1];
        const sb = workData[sIdx + 2];
        const sSat = Math.max(sr, sg, sb) - Math.min(sr, sg, sb);
        if (sSat < 95 || x === 0 || x === workW - 1 || y === 0 || y === workH - 1) continue;
        // Require a locally homogeneous 2D core (at least 1 horizontal and 1 vertical neighbor within 8 RGB units)
        // so 1px anti-aliased transition edges never seed their own superpixels
        const hMatch =
          colorDistanceSq(sr, sg, sb, workData[(startPos - 1) * 4], workData[(startPos - 1) * 4 + 1], workData[(startPos - 1) * 4 + 2]) <= 8 * 8 * 3 ||
          colorDistanceSq(sr, sg, sb, workData[(startPos + 1) * 4], workData[(startPos + 1) * 4 + 1], workData[(startPos + 1) * 4 + 2]) <= 8 * 8 * 3;
        const vMatch =
          colorDistanceSq(sr, sg, sb, workData[(startPos - workW) * 4], workData[(startPos - workW) * 4 + 1], workData[(startPos - workW) * 4 + 2]) <= 8 * 8 * 3 ||
          colorDistanceSq(sr, sg, sb, workData[(startPos + workW) * 4], workData[(startPos + workW) * 4 + 1], workData[(startPos + workW) * 4 + 2]) <= 8 * 8 * 3;
        if (!hMatch || !vMatch) continue;
      }
      growLeafFrom(startPos, true);
    }
  }

  // Pass 2b: Watershed snap 1-2px edge ridge pixels into their closest-color adjacent superpixel
  for (let snapPass = 0; snapPass < 2; snapPass++) {
    const pending: Array<{ pos: number; targetId: number }> = [];
    for (let y = 0; y < workH; y++) {
      for (let x = 0; x < workW; x++) {
        const pos = y * workW + x;
        if (bgMask[pos] === 1 || leafMap[pos] !== -1) continue;
        const idx = pos * 4;
        const r = workData[idx];
        const g = workData[idx + 1];
        const b = workData[idx + 2];

        let bestId = -1;
        let bestDist = Infinity;
        const ns = [
          x > 0 ? pos - 1 : -1,
          x < workW - 1 ? pos + 1 : -1,
          y > 0 ? pos - workW : -1,
          y < workH - 1 ? pos + workW : -1,
        ];
        for (let i = 0; i < 4; i++) {
          const nPos = ns[i];
          if (nPos < 0) continue;
          const nid = leafMap[nPos];
          if (nid < 0) continue;
          const st = leafStats[nid];
          const mr = st.sumR / Math.max(1, st.area);
          const mg = st.sumG / Math.max(1, st.area);
          const mb = st.sumB / Math.max(1, st.area);
          const d = colorDistanceSq(r, g, b, mr, mg, mb);
          if (d < bestDist) {
            bestDist = d;
            bestId = nid;
          }
        }
        if (bestId >= 0) {
          pending.push({ pos, targetId: bestId });
        }
      }
    }
    for (const item of pending) {
      const px = item.pos % workW;
      const py = (item.pos / workW) | 0;
      const idx = item.pos * 4;
      leafMap[item.pos] = item.targetId;
      const st = leafStats[item.targetId];
      st.area += 1;
      if (px < st.minX) st.minX = px;
      if (px > st.maxX) st.maxX = px;
      if (py < st.minY) st.minY = py;
      if (py > st.maxY) st.maxY = py;
      st.sumR += workData[idx];
      st.sumG += workData[idx + 1];
      st.sumB += workData[idx + 2];
    }
  }

  // Pass 2c: Any remaining isolated edge/line pixels become leaves normally
  for (let y = 0; y < workH; y++) {
    for (let x = 0; x < workW; x++) {
      const startPos = y * workW + x;
      if (bgMask[startPos] === 1 || leafMap[startPos] !== -1) continue;
      growLeafFrom(startPos, false);
    }
  }

  // 3. Build Region Adjacency Graph (shared boundary & bg contact)
  const edgeMap = new Map<number, number>();
  const numLeaves = leafStats.length;

  for (let y = 0; y < workH; y++) {
    for (let x = 0; x < workW; x++) {
      const pos = y * workW + x;
      const a = leafMap[pos];
      if (a < 0) continue;

      const statA = leafStats[a];
      const checkNeighbor = (nPos: number) => {
        if (nPos < 0) {
          statA.perimeter++;
          statA.bgContact++;
          return;
        }
        const b = leafMap[nPos];
        if (b < 0) {
          statA.perimeter++;
          statA.bgContact++;
        } else if (b !== a) {
          statA.perimeter++;
          const lo = a < b ? a : b;
          const hi = a < b ? b : a;
          const key = lo * numLeaves + hi;
          edgeMap.set(key, (edgeMap.get(key) ?? 0) + 1);
        }
      };

      checkNeighbor(x > 0 ? pos - 1 : -1);
      checkNeighbor(x < workW - 1 ? pos + 1 : -1);
      checkNeighbor(y > 0 ? pos - workW : -1);
      checkNeighbor(y < workH - 1 ? pos + workW : -1);
    }
  }

  // 4. Union-Find merging with Geometric Container & UI Child Barriers
  const parent = new Int32Array(numLeaves);
  const groupStats: Array<LeafRegionStats & { isMultiColor: boolean; leafIds: number[] }> = [];
  for (let i = 0; i < numLeaves; i++) {
    parent[i] = i;
    groupStats.push({
      ...leafStats[i],
      isMultiColor: false,
      leafIds: [i],
    });
  }

  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let cur = x;
    while (parent[cur] !== r) {
      const nxt = parent[cur];
      parent[cur] = r;
      cur = nxt;
    }
    return r;
  };

  const unionGroups = (rootA: number, rootB: number) => {
    if (rootA === rootB) return rootA;
    const sa = groupStats[rootA];
    const sb = groupStats[rootB];
    const keep = sa.area >= sb.area ? rootA : rootB;
    const drop = keep === rootA ? rootB : rootA;
    const sk = groupStats[keep];
    const sd = groupStats[drop];
    parent[drop] = keep;
    sk.area += sd.area;
    sk.minX = Math.min(sk.minX, sd.minX);
    sk.maxX = Math.max(sk.maxX, sd.maxX);
    sk.minY = Math.min(sk.minY, sd.minY);
    sk.maxY = Math.max(sk.maxY, sd.maxY);
    sk.perimeter += sd.perimeter;
    sk.bgContact += sd.bgContact;
    sk.sumR += sd.sumR;
    sk.sumG += sd.sumG;
    sk.sumB += sd.sumB;
    sk.isMultiColor = true;
    for (const lid of sd.leafIds) sk.leafIds.push(lid);
    return keep;
  };

  const computeGroupProps = (s: LeafRegionStats) => {
    const bw = s.maxX - s.minX + 1;
    const bh = s.maxY - s.minY + 1;
    const boxArea = Math.max(1, bw * bh);
    const fillRatio = s.area / boxArea;
    const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
    const circularity = s.perimeter > 0 ? (4 * Math.PI * s.area) / (s.perimeter * s.perimeter) : 0;
    const bgContactRatio = s.bgContact / Math.max(1, s.perimeter);
    const meanR = s.sumR / Math.max(1, s.area);
    const meanG = s.sumG / Math.max(1, s.area);
    const meanB = s.sumB / Math.max(1, s.area);
    return { bw, bh, boxArea, fillRatio, aspect, circularity, bgContactRatio, meanR, meanG, meanB };
  };

  const boxOverlapFraction = (inner: LeafRegionStats, outer: LeafRegionStats): number => {
    const x1 = Math.max(inner.minX, outer.minX);
    const y1 = Math.max(inner.minY, outer.minY);
    const x2 = Math.min(inner.maxX + 1, outer.maxX + 1);
    const y2 = Math.min(inner.maxY + 1, outer.maxY + 1);
    if (x2 <= x1 || y2 <= y1) return 0;
    const inter = (x2 - x1) * (y2 - y1);
    const innerBox = Math.max(1, (inner.maxX - inner.minX + 1) * (inner.maxY - inner.minY + 1));
    return inter / innerBox;
  };

  const isEnclosedUiChildOf = (
    inner: LeafRegionStats,
    outer: LeafRegionStats,
    uiMinArea: number,
    cardMinArea: number
  ): boolean => {
    if (outer.area < cardMinArea * 0.55) return false;
    if (inner.area < uiMinArea) return false;
    if (outer.area < inner.area * 1.8) return false;

    const ip = computeGroupProps(inner);
    const op = computeGroupProps(outer);
    if (op.fillRatio < 0.4) return false;
    const strictlyNested =
      inner.minX >= outer.minX + 1 &&
      inner.maxX <= outer.maxX - 1 &&
      inner.minY >= outer.minY + 1 &&
      inner.maxY <= outer.maxY - 1;
    // Outer card's area excludes interior child cutouts, so check combined solidity or strict containment
    const combinedFill = (outer.area + inner.area) / op.boxArea;
    if (!strictlyNested && combinedFill < 0.62) return false;
    if (combinedFill < 0.48) return false;
    if (boxOverlapFraction(inner, outer) < 0.78) return false;
    // Strictly interior to the card (does not touch outer canvas background)
    if (ip.bgContactRatio > 0.12) return false;
    // A text/glyph label spanning most of the height of a single pill/banner (e.g. "Stitch" inside yellow banner)
    // belongs with its pill/banner rather than acting as an enclosed child card
    if (ip.bh >= op.bh * 0.58 && outer.area < workTotal * 0.12) return false;
    // Recognizable geometric UI control (button, pill, card, progress bar, badge, icon)
    return ip.fillRatio >= 0.52 || ip.circularity >= 0.54;
  };

  // Build adjacency list per leaf
  const edges: Array<{ a: number; b: number; shared: number }> = [];
  for (const [key, shared] of edgeMap.entries()) {
    const a = Math.floor(key / numLeaves);
    const b = key % numLeaves;
    edges.push({ a, b, shared });
  }
  edges.sort((e1, e2) => e2.shared - e1.shared);

  const largeCardMinArea = Math.max(80, Math.round(workTotal * 0.045));
  const containerCardMinArea = Math.max(110, Math.round(workTotal * 0.065));
  const uiChildMinArea = Math.max(16, Math.round(workTotal * 0.0025));
  const containerChildMinArea = Math.max(24, Math.round(workTotal * 0.01));
  const stackedCardMinArea = Math.max(20, Math.round(workTotal * 0.0035));

  // Track which leaf regions are geometric UI Container Cards enclosing substantial UI children (Barrier 3)
  // vs smaller enclosed UI controls/bars/icons protected from merging into parent (Barrier 2).
  const enclosesChild = new Uint8Array(numLeaves);
  const isProtectedChild = new Uint8Array(numLeaves);
  const isStackedCard = new Uint8Array(numLeaves);

  const evaluateContainerCards = (
    items: Array<{ rootId: number; stats: LeafRegionStats; leafIds: number[] }>
  ) => {
    for (const outerItem of items) {
      const outer = outerItem.stats;
      if (outer.area < containerCardMinArea) continue;
      const op = computeGroupProps(outer);
      if (op.aspect > 5.5 || op.fillRatio < 0.42) continue;

      let substantialChildren = 0;
      let enclosedAreaSum = 0;
      for (const innerItem of items) {
        if (innerItem.rootId === outerItem.rootId) continue;
        const inner = innerItem.stats;
        if (isEnclosedUiChildOf(inner, outer, uiChildMinArea, containerCardMinArea)) {
          for (const lid of innerItem.leafIds) isProtectedChild[lid] = 1;
          enclosedAreaSum += inner.area;
          const ip = computeGroupProps(inner);
          if (
            inner.area >= Math.max(containerChildMinArea, outer.area * 0.035) &&
            ip.bw >= op.bw * 0.16 &&
            ip.bh >= op.bh * 0.12 &&
            (ip.fillRatio >= 0.56 || ip.circularity >= 0.56)
          ) {
            substantialChildren++;
          }
        }
      }
      const solidFillWithChildren = (outer.area + enclosedAreaSum) / op.boxArea;
      if (substantialChildren >= 1 && solidFillWithChildren >= 0.62) {
        for (const lid of outerItem.leafIds) enclosesChild[lid] = 1;
      }
    }
  };

  // Detect stacked backing cards that hug or overlap a flagged Container Card (e.g. tilted gray/orange
  // backing cards behind a hero flight card) so they stay distinct from overlapping illustrations above them.
  const evaluateStackedBackingCards = () => {
    const activeRoots = new Set<number>();
    for (let i = 0; i < numLeaves; i++) activeRoots.add(find(i));

    const containerRoots: number[] = [];
    for (const r of activeRoots) {
      if (groupStats[r].leafIds.some((lid) => enclosesChild[lid] === 1)) {
        containerRoots.push(r);
      }
    }
    if (containerRoots.length === 0) return;

    const sharedWithContainer = new Map<number, number>();
    for (const e of edges) {
      const ra = find(e.a);
      const rb = find(e.b);
      if (ra === rb) continue;
      const aIsCont = groupStats[ra].leafIds.some((lid) => enclosesChild[lid] === 1);
      const bIsCont = groupStats[rb].leafIds.some((lid) => enclosesChild[lid] === 1);
      if (aIsCont && !bIsCont) {
        sharedWithContainer.set(rb, (sharedWithContainer.get(rb) ?? 0) + e.shared);
      } else if (bIsCont && !aIsCont) {
        sharedWithContainer.set(ra, (sharedWithContainer.get(ra) ?? 0) + e.shared);
      }
    }

    for (const r of activeRoots) {
      const g = groupStats[r];
      const isCont = g.leafIds.some((lid) => enclosesChild[lid] === 1);
      if (isCont || g.area < stackedCardMinArea || g.area > workTotal * 0.14) continue;
      const strictlyInsideContainer = containerRoots.some((cr) => {
        const c = groupStats[cr];
        return (
          g.minX >= c.minX - 2 &&
          g.maxX <= c.maxX + 2 &&
          g.minY >= c.minY - 2 &&
          g.maxY <= c.maxY + 2
        );
      });
      if (strictlyInsideContainer) continue;

      const nonBgPerim = Math.max(1, g.perimeter - g.bgContact);
      const sharedCont = sharedWithContainer.get(r) ?? 0;
      let overlapsContainer = false;
      let isBottomBackingTab = false;
      for (const cr of containerRoots) {
        const c = groupStats[cr];
        const ch = Math.max(1, c.maxY - c.minY + 1);
        if (boxOverlapFraction(g, c) >= 0.38 && g.maxY >= c.minY + ch * 0.25) {
          overlapsContainer = true;
          break;
        }
        if (g.minY >= c.maxY - 12 && sharedCont / nonBgPerim >= 0.14) {
          isBottomBackingTab = true;
        }
      }
      if (overlapsContainer || isBottomBackingTab) {
        for (const lid of g.leafIds) isStackedCard[lid] = 1;
      }
    }

    // Second hop: detect secondary backing tabs/cards tucked behind an already-flagged stacked backing card
    // (e.g. Left Orange Backing Card tucked behind the Gray Tilted Backing Card)
    const stackedRoots: number[] = [];
    for (const r of activeRoots) {
      if (groupStats[r].leafIds.some((lid) => isStackedCard[lid] === 1)) {
        stackedRoots.push(r);
      }
    }
    if (stackedRoots.length === 0) return;

    const sharedWithStacked = new Map<number, number>();
    for (const e of edges) {
      const ra = find(e.a);
      const rb = find(e.b);
      if (ra === rb) continue;
      const aIsSt = groupStats[ra].leafIds.some((lid) => isStackedCard[lid] === 1);
      const bIsSt = groupStats[rb].leafIds.some((lid) => isStackedCard[lid] === 1);
      if (aIsSt && !bIsSt) {
        sharedWithStacked.set(rb, (sharedWithStacked.get(rb) ?? 0) + e.shared);
      } else if (bIsSt && !aIsSt) {
        sharedWithStacked.set(ra, (sharedWithStacked.get(ra) ?? 0) + e.shared);
      }
    }

    for (const r of activeRoots) {
      const g = groupStats[r];
      const isAlreadyFlagged = g.leafIds.some(
        (lid) => enclosesChild[lid] === 1 || isStackedCard[lid] === 1
      );
      if (isAlreadyFlagged || g.area < stackedCardMinArea || g.area > workTotal * 0.08) continue;
      const strictlyInsideContainer = containerRoots.some((cr) => {
        const c = groupStats[cr];
        return (
          g.minX >= c.minX - 2 &&
          g.maxX <= c.maxX + 2 &&
          g.minY >= c.minY - 2 &&
          g.maxY <= c.maxY + 2
        );
      });
      if (strictlyInsideContainer) continue;
      const gp = computeGroupProps(g);
      if (gp.fillRatio < 0.38) continue;
      const nonBgPerim = Math.max(1, g.perimeter - g.bgContact);
      const sharedSt = sharedWithStacked.get(r) ?? 0;
      let overlapsStacked = false;
      for (const sr of stackedRoots) {
        if (boxOverlapFraction(g, groupStats[sr]) >= 0.45 && g.minY >= groupStats[sr].minY - 4) {
          overlapsStacked = true;
          break;
        }
      }
      if (sharedSt / nonBgPerim >= 0.25 && overlapsStacked) {
        for (const lid of g.leafIds) isStackedCard[lid] = 1;
      }
    }
  };

  evaluateContainerCards(
    leafStats.map((s) => ({ rootId: s.id, stats: s, leafIds: [s.id] }))
  );

  // Pass 1: Absorb tiny specks and non-protected interior glyph cutouts (bgContact === 0)
  // into their strongest touching neighbor (Protected enclosed UI children are never absorbed)
  const speckThreshold = Math.max(8, Math.round(workTotal * 0.0018));
  const interiorGlyphThreshold = Math.max(24, Math.round(workTotal * 0.018));
  const isAbsorbableInPass1 = (lid: number) => {
    if (isProtectedChild[lid] !== 0) return false;
    const s = leafStats[lid];
    if (s.area <= speckThreshold) return true;
    if (s.bgContact === 0 && s.area <= interiorGlyphThreshold) {
      const bw = s.maxX - s.minX + 1;
      const bh = s.maxY - s.minY + 1;
      const fill = s.area / Math.max(1, bw * bh);
      // Hollow interior text/glyphs (e.g. "Stitch", "FREE") have fill < 0.72, whereas solid UI pills have high fill
      if (fill < 0.72) return true;
    }
    return false;
  };
  const bestNeighborForTiny = new Map<number, { neighbor: number; shared: number }>();
  for (const e of edges) {
    if (isAbsorbableInPass1(e.a)) {
      const prev = bestNeighborForTiny.get(e.a);
      if (!prev || e.shared > prev.shared) {
        bestNeighborForTiny.set(e.a, { neighbor: e.b, shared: e.shared });
      }
    }
    if (isAbsorbableInPass1(e.b)) {
      const prev = bestNeighborForTiny.get(e.b);
      if (!prev || e.shared > prev.shared) {
        bestNeighborForTiny.set(e.b, { neighbor: e.a, shared: e.shared });
      }
    }
  }
  for (const [tinyId, info] of bestNeighborForTiny.entries()) {
    const ra = find(tinyId);
    const rb = find(info.neighbor);
    if (ra !== rb) {
      unionGroups(ra, rb);
    }
  }

  // Re-evaluate enclosesChild & stacked backing cards on post-Pass-1 groups BEFORE dissolving outlines
  const postPass1Roots = new Set<number>();
  for (let i = 0; i < numLeaves; i++) postPass1Roots.add(find(i));
  evaluateContainerCards(
    Array.from(postPass1Roots).map((r) => ({
      rootId: r,
      stats: groupStats[r],
      leafIds: groupStats[r].leafIds,
    }))
  );
  evaluateStackedBackingCards();

  // Pass 1b: Dissolve thin dark outlines / strokes into their single strongest non-protected neighbor.
  // Each outline leaf is mapped once so outlines never bridge two distinct adjacent objects!
  const isThinOutlineLeaf = (s: LeafRegionStats) => {
    const bw = s.maxX - s.minX + 1;
    const bh = s.maxY - s.minY + 1;
    const fill = s.area / Math.max(1, bw * bh);
    const thickness = (2 * s.area) / Math.max(1, s.perimeter);
    return thickness <= 3.6 && fill < 0.35 && s.area < workTotal * 0.08;
  };
  const bestNeighborForOutline = new Map<number, { neighbor: number; shared: number }>();
  for (const e of edges) {
    const ra = find(e.a);
    const rb = find(e.b);
    if (ra === rb) continue;
    const aProtected = groupStats[ra].leafIds.some(
      (lid) => enclosesChild[lid] === 1 || isProtectedChild[lid] === 1 || isStackedCard[lid] === 1
    );
    const bProtected = groupStats[rb].leafIds.some(
      (lid) => enclosesChild[lid] === 1 || isProtectedChild[lid] === 1 || isStackedCard[lid] === 1
    );
    if (aProtected || bProtected) continue;

    if (groupStats[ra].leafIds.length === 1 && isThinOutlineLeaf(leafStats[e.a]) && !isThinOutlineLeaf(leafStats[e.b])) {
      const prev = bestNeighborForOutline.get(e.a);
      if (!prev || e.shared > prev.shared) {
        bestNeighborForOutline.set(e.a, { neighbor: e.b, shared: e.shared });
      }
    }
    if (groupStats[rb].leafIds.length === 1 && isThinOutlineLeaf(leafStats[e.b]) && !isThinOutlineLeaf(leafStats[e.a])) {
      const prev = bestNeighborForOutline.get(e.b);
      if (!prev || e.shared > prev.shared) {
        bestNeighborForOutline.set(e.b, { neighbor: e.a, shared: e.shared });
      }
    }
  }
  for (const [outlineId, info] of bestNeighborForOutline.entries()) {
    const ra = find(outlineId);
    const rb = find(info.neighbor);
    if (ra !== rb) {
      unionGroups(ra, rb);
    }
  }

  // Pass 1c: Unite touching fragments of the same vivid colored badge/banner or smooth vivid gradient
  // (e.g. Red "FREE" badge segments, Yellow "Stitch" banner segments, or multi-band orange corner wave)
  // before Pass 2 evaluates cross-color merges, so each badge/wave has its full bounding box & area in Pass 2!
  for (const e of edges) {
    const ra = find(e.a);
    const rb = find(e.b);
    if (ra === rb) continue;
    const aProt = groupStats[ra].leafIds.some(
      (lid) => enclosesChild[lid] === 1 || isProtectedChild[lid] === 1 || isStackedCard[lid] === 1
    );
    const bProt = groupStats[rb].leafIds.some(
      (lid) => enclosesChild[lid] === 1 || isProtectedChild[lid] === 1 || isStackedCard[lid] === 1
    );
    if (aProt || bProt) continue;
    const lea = leafStats[e.a];
    const leb = leafStats[e.b];
    const eaR = lea.sumR / Math.max(1, lea.area);
    const eaG = lea.sumG / Math.max(1, lea.area);
    const eaB = lea.sumB / Math.max(1, lea.area);
    const ebR = leb.sumR / Math.max(1, leb.area);
    const ebG = leb.sumG / Math.max(1, leb.area);
    const ebB = leb.sumB / Math.max(1, leb.area);
    const eaSat = Math.max(eaR, eaG, eaB) - Math.min(eaR, eaG, eaB);
    const ebSat = Math.max(ebR, ebG, ebB) - Math.min(ebR, ebG, ebB);
    const leafDelta = Math.sqrt(colorDistanceSq(eaR, eaG, eaB, ebR, ebG, ebB));

    const la = leafStats[ra];
    const lb = leafStats[rb];
    const aMeanR = la.sumR / Math.max(1, la.area);
    const aMeanG = la.sumG / Math.max(1, la.area);
    const aMeanB = la.sumB / Math.max(1, la.area);
    const bMeanR = lb.sumR / Math.max(1, lb.area);
    const bMeanG = lb.sumG / Math.max(1, lb.area);
    const bMeanB = lb.sumB / Math.max(1, lb.area);
    const rootDelta = Math.sqrt(
      colorDistanceSq(aMeanR, aMeanG, aMeanB, bMeanR, bMeanG, bMeanB)
    );
    if (eaSat >= 65 && ebSat >= 65 && leafDelta <= 32 && rootDelta <= 75) {
      unionGroups(ra, rb);
    }
  }

  // Re-evaluate stacked backing cards after Pass 1b/1c as well
  evaluateStackedBackingCards();

  // Pass 2: Merge multi-color parts of unified objects while protecting UI cards & enclosed UI pills/bars.
  // Run Pass 2a on leaf edges, then Pass 2b on summed group-to-group edges so multi-leaf boundaries
  // (e.g. head/beard/neck meeting collar/hand/shirt) evaluate their true total shared contact!
  const runMergePass = (passEdges: Array<{ a: number; b: number; shared: number }>) => {
    for (const e of passEdges) {
      const ra = find(e.a);
      const rb = find(e.b);
      if (ra === rb) continue;

      const ga = groupStats[ra];
      const gb = groupStats[rb];
      const pa = computeGroupProps(ga);
      const pb = computeGroupProps(gb);
      const la = leafStats[ra];
      const lb = leafStats[rb];
      const rootColorDelta = Math.sqrt(
        colorDistanceSq(
          la.sumR / Math.max(1, la.area),
          la.sumG / Math.max(1, la.area),
          la.sumB / Math.max(1, la.area),
          lb.sumR / Math.max(1, lb.area),
          lb.sumG / Math.max(1, lb.area),
          lb.sumB / Math.max(1, lb.area)
        )
      );
      const colorDelta = Math.max(
        Math.sqrt(colorDistanceSq(pa.meanR, pa.meanG, pa.meanB, pb.meanR, pb.meanG, pb.meanB)),
        rootColorDelta
      );

      const aBoxPerim = 2 * (pa.bw + pa.bh);
      const bBoxPerim = 2 * (pb.bw + pb.bh);
      const minPerim = Math.max(1, Math.min(aBoxPerim, bBoxPerim));
      const contactRatio = e.shared / minPerim;

      const aIsLargeGeom =
        ga.area >= largeCardMinArea &&
        pa.aspect <= 5.5 &&
        (pa.fillRatio >= 0.82 || (pa.fillRatio >= 0.76 && !ga.isMultiColor));
      const bIsLargeGeom =
        gb.area >= largeCardMinArea &&
        pb.aspect <= 5.5 &&
        (pb.fillRatio >= 0.82 || (pb.fillRatio >= 0.76 && !gb.isMultiColor));

      // Barrier 1: Two large geometric shapes/cards never merge together
      if (aIsLargeGeom && bIsLargeGeom) {
        continue;
      }

      // Barrier 2: Distinct geometric UI pill/button/progress-bar/circle strictly enclosed inside a geometric container
      // Purely edge + geometry based (works even on same-tone dark-on-dark UI elements!)
      if (
        isEnclosedUiChildOf(ga, gb, uiChildMinArea, largeCardMinArea) ||
        isEnclosedUiChildOf(gb, ga, uiChildMinArea, largeCardMinArea)
      ) {
        continue;
      }

      // Barrier 3: Genuine UI container card never merges with external objects/cards
      // (Note: container card leaf fillRatio is naturally ~0.40-0.65 because enclosed pills are punched out)
      const aHasChild = ga.leafIds.some((lid) => enclosesChild[lid] === 1);
      const bHasChild = gb.leafIds.some((lid) => enclosesChild[lid] === 1);
      if (
        ga.area >= containerCardMinArea &&
        pa.fillRatio >= 0.34 &&
        aHasChild &&
        boxOverlapFraction(gb, ga) < 0.65
      ) {
        continue;
      }
      if (
        gb.area >= containerCardMinArea &&
        pb.fillRatio >= 0.34 &&
        bHasChild &&
        boxOverlapFraction(ga, gb) < 0.65
      ) {
        continue;
      }

      // Barrier 4: Independent adjacent objects/tables/waves that only graze along a short tangent
      // Also guards against thin shelves/slivers (e.g. table top at bottom edge) bridging two separate objects.
      const bothHuge = ga.area >= workTotal * 0.04 && gb.area >= workTotal * 0.04;
      const bothSizable = ga.area >= workTotal * 0.022 && gb.area >= workTotal * 0.022;
      const bothNonTiny = ga.area >= workTotal * 0.0045 && gb.area >= workTotal * 0.0045;
      const overlapFrac = Math.max(boxOverlapFraction(ga, gb), boxOverlapFraction(gb, ga));
      const xInter = Math.max(0, Math.min(ga.maxX, gb.maxX) - Math.max(ga.minX, gb.minX) + 1);
      const yInter = Math.max(0, Math.min(ga.maxY, gb.maxY) - Math.max(ga.minY, gb.minY) + 1);
      const xSpanRatio = xInter / Math.max(1, Math.min(pa.bw, pb.bw));
      const ySpanRatio = yInter / Math.max(1, Math.min(pa.bh, pb.bh));
      const bothNearBottom = ga.maxY >= workH * 0.82 && gb.maxY >= workH * 0.82;
      const spanRatio = bothNearBottom ? xSpanRatio : Math.max(xSpanRatio, ySpanRatio);
      const sizableLimit = spanRatio >= 0.8 ? 0.07 : 0.14;
      const nonTinyLimit = spanRatio >= 0.8 ? 0.07 : 0.12;
      if (
        bothHuge &&
        overlapFrac < 0.26 &&
        xSpanRatio < 0.38 &&
        (bothNearBottom || ySpanRatio < 0.85) &&
        contactRatio < 0.22
      ) {
        continue;
      }
      if (bothSizable && contactRatio < sizableLimit && overlapFrac < 0.28) {
        continue;
      }
      if (bothNonTiny && contactRatio < nonTinyLimit && overlapFrac < 0.28) {
        continue;
      }
      if (
        ga.area >= workTotal * 0.008 &&
        gb.area >= workTotal * 0.008 &&
        e.shared < 7 &&
        contactRatio < 0.05
      ) {
        continue;
      }

      // Barrier 4b: Corner-Overlapping Contrasting UI Badge / Banner Barrier
      // Prevents a contrasting badge pinned to the corner of a banner (e.g. Red "FREE" badge on Yellow "Stitch" banner)
      // from merging into the banner across a corner overlap (note: e.shared is 2-sided in edgeMap).
      const aRootR = la.sumR / Math.max(1, la.area);
      const aRootG = la.sumG / Math.max(1, la.area);
      const aRootB = la.sumB / Math.max(1, la.area);
      const bRootR = lb.sumR / Math.max(1, lb.area);
      const bRootG = lb.sumG / Math.max(1, lb.area);
      const bRootB = lb.sumB / Math.max(1, lb.area);
      const aRootSat = Math.max(aRootR, aRootG, aRootB) - Math.min(aRootR, aRootG, aRootB);
      const bRootSat = Math.max(bRootR, bRootG, bRootB) - Math.min(bRootR, bRootG, bRootB);
      const bothVividOrHorizBadges =
        (aRootSat >= 75 && bRootSat >= 75) || (pa.bw >= pa.bh * 1.25 && pb.bw >= pb.bh * 1.25);
      const badgeContactLimit = overlapFrac < 0.4 && bothVividOrHorizBadges ? 0.56 : 0.32;
      if (
        bothNonTiny &&
        pa.fillRatio >= 0.44 &&
        pb.fillRatio >= 0.44 &&
        overlapFrac < 0.88 &&
        contactRatio < badgeContactLimit &&
        colorDelta >= 110
      ) {
        continue;
      }

      // Bottom-edge horizontal table/shelf strip guard: keep thin bottom-border table strips separate
      // from taller objects (person/laptop) resting on top of them
      const aIsBottomStrip =
        ga.maxY >= workH - 2 && pa.aspect >= 3.5 && pa.bh <= workH * 0.1 && ga.area >= Math.max(24, workTotal * 0.0005);
      const bIsBottomStrip =
        gb.maxY >= workH - 2 && pb.aspect >= 3.5 && pb.bh <= workH * 0.1 && gb.area >= Math.max(24, workTotal * 0.0005);
      if ((aIsBottomStrip && pb.bh > workH * 0.12) || (bIsBottomStrip && pa.bh > workH * 0.12)) {
        continue;
      }

      // Corner / Extension-Neck Guard: prevent a sizable object from swallowing an external
      // narrow shelf, table edge, or adjacent sliver across a tiny corner contact that extends the bounding box
      const aBig = ga.area >= workTotal * 0.008;
      const bBig = gb.area >= workTotal * 0.008;
      if ((aBig || bBig) && !(aBig && bBig)) {
        const big = aBig ? ga : gb;
        const small = aBig ? gb : ga;
        const smallProps = aBig ? pb : pa;
        const smallNonTiny = small.area >= Math.max(24, workTotal * 0.0005);
        if (smallNonTiny && boxOverlapFraction(small, big) < 0.35) {
          const dxGrow = Math.max(0, big.minX - small.minX) + Math.max(0, small.maxX - big.maxX);
          const dyGrow = Math.max(0, big.minY - small.minY) + Math.max(0, small.maxY - big.maxY);
          const minGrowW = Math.max(10, Math.round(workW * 0.04));
          const minGrowH = Math.max(10, Math.round(workH * 0.04));
          const extendsHoriz = dxGrow >= minGrowW && dxGrow >= dyGrow;
          const extendsVert = dyGrow >= minGrowH && dyGrow > dxGrow;
          const stackedPortraitMerge =
            extendsVert &&
            xSpanRatio >= 0.55 &&
            e.shared >= Math.min(pa.bw, pb.bw) * 0.35;

          if (!stackedPortraitMerge) {
            // Elongated thin strip/shelf grazing at a short end must never bridge two objects
            if (
              smallProps.aspect >= 3.4 &&
              contactRatio < 0.22 &&
              (extendsHoriz || extendsVert)
            ) {
              continue;
            }
            if ((extendsHoriz || extendsVert) && contactRatio < 0.14 && xSpanRatio < 0.45 && ySpanRatio < 0.45) {
              continue;
            }
          }
        }
      }

      // Separate canvas-corner / side-border decorative backdrop shapes (e.g. gradient orange corner wave behind a laptop)
      if (bothNonTiny) {
        const touchesCornerZone = (s: LeafRegionStats) =>
          (s.minX === 0 || s.maxX === workW - 1) && (s.minY <= 8 || s.maxY >= workH - 12);
        const aCorner = touchesCornerZone(ga);
        const bCorner = touchesCornerZone(gb);
        const cornerContactLimit = xSpanRatio < 0.35 ? 0.48 : 0.25;
        if (
          (aCorner || bCorner) &&
          contactRatio < cornerContactLimit &&
          colorDelta >= 85 &&
          (overlapFrac < 0.28 || colorDelta >= 120)
        ) {
          continue;
        }
      }

      // Barrier 5: Stacked backing cards hugging a container card stay separate from adjacent cards & illustrations
      const aStacked = ga.leafIds.some((lid) => isStackedCard[lid] === 1);
      const bStacked = gb.leafIds.some((lid) => isStackedCard[lid] === 1);
      if ((aStacked || bStacked) && ga.area >= stackedCardMinArea && gb.area >= stackedCardMinArea) {
        continue;
      }

      // Merge touching parts (e.g. wing-to-fuselage, tail-to-body, head-to-torso) into one unified object
      if (
        e.shared >= 7 ||
        contactRatio >= 0.028 ||
        ga.area < uiChildMinArea ||
        gb.area < uiChildMinArea
      ) {
        unionGroups(ra, rb);
      }
    }
  };

  runMergePass(edges);

  // Sum shared boundaries between merged groups and run Pass 2b
  const groupEdgeSum = new Map<number, number>();
  for (const e of edges) {
    const ra = find(e.a);
    const rb = find(e.b);
    if (ra === rb) continue;
    const lo = ra < rb ? ra : rb;
    const hi = ra < rb ? rb : ra;
    const key = lo * numLeaves + hi;
    groupEdgeSum.set(key, (groupEdgeSum.get(key) ?? 0) + e.shared);
  }
  const groupEdges: Array<{ a: number; b: number; shared: number }> = [];
  for (const [key, shared] of groupEdgeSum.entries()) {
    groupEdges.push({
      a: Math.floor(key / numLeaves),
      b: key % numLeaves,
      shared,
    });
  }
  groupEdges.sort((e1, e2) => e2.shared - e1.shared);
  runMergePass(groupEdges);

  // Pass 3: Horizontal Typography / Word-Line Grouping
  // Unites adjacent same-baseline glyph/word fragments floating on the canvas background
  // (e.g. "G" + "oo" + "gle" -> "Google", "Build" + "UI" -> "Build UI") without merging solid UI pills/cards.
  const wordRootsSet = new Set<number>();
  for (let i = 0; i < numLeaves; i++) wordRootsSet.add(find(i));
  const wordCandidates = Array.from(wordRootsSet).filter((r) => {
    const g = groupStats[r];
    if (g.area < Math.max(12, Math.round(workTotal * 0.0012)) || g.area > workTotal * 0.022) {
      return false;
    }
    const isProt = g.leafIds.some(
      (lid) => enclosesChild[lid] === 1 || isProtectedChild[lid] === 1 || isStackedCard[lid] === 1
    );
    if (isProt) return false;
    const p = computeGroupProps(g);
    // Hollow glyph/word silhouettes sitting on exterior canvas background
    return (
      p.fillRatio < 0.78 &&
      p.bgContactRatio >= 0.12 &&
      p.bh >= 8 &&
      p.bh <= workH * 0.20
    );
  });

  wordCandidates.sort((a, b) => groupStats[a].minX - groupStats[b].minX);
  for (let i = 0; i < wordCandidates.length; i++) {
    for (let j = i + 1; j < wordCandidates.length; j++) {
      const ra = find(wordCandidates[i]);
      const rb = find(wordCandidates[j]);
      if (ra === rb) continue;
      const ga = groupStats[ra];
      const gb = groupStats[rb];
      const pa = computeGroupProps(ga);
      const pb = computeGroupProps(gb);
      if (pa.fillRatio >= 0.78 || pb.fillRatio >= 0.78) continue;

      const yOverlap = Math.max(0, Math.min(ga.maxY, gb.maxY) - Math.max(ga.minY, gb.minY) + 1);
      const minH = Math.max(1, Math.min(pa.bh, pb.bh));
      const maxH = Math.max(pa.bh, pb.bh);
      if (yOverlap / minH < 0.65 || maxH / minH > 1.85) continue;

      const left = ga.minX <= gb.minX ? ga : gb;
      const right = left === ga ? gb : ga;
      const dxGap = right.minX - left.maxX - 1;
      const maxGap = Math.max(8, Math.round(minH * 0.45));
      if (dxGap >= -2 && dxGap <= maxGap) {
        const merged = unionGroups(ra, rb);
        (groupStats[merged] as RagMergedGroup).isWordLine = true;
      }
    }
  }

  const mergedRootOfLeaf = new Int32Array(numLeaves);
  const mergedObjects = new Map<number, RagMergedGroup>();
  for (let i = 0; i < numLeaves; i++) {
    const r = find(i);
    mergedRootOfLeaf[i] = r;
    if (!mergedObjects.has(r)) {
      mergedObjects.set(r, groupStats[r]);
    }
  }

  return {
    workW,
    workH,
    scaleX,
    scaleY,
    bg,
    bgMask,
    leafMap,
    leafStats,
    mergedRootOfLeaf,
    mergedObjects,
    enclosesChild,
    isStackedCard,
  };
}

function encodeSubMaskToLayerMaskRegion(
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
  const rle: number[] = [];
  let expected = 0;
  let run = 0;
  for (let y = 0; y < th; y++) {
    const srcRow = (minY + y) * w + minX;
    for (let x = 0; x < tw; x++) {
      const val = subMask[srcRow + x] ? 1 : 0;
      if (val === expected) {
        run++;
      } else {
        rle.push(run);
        expected = val;
        run = 1;
      }
    }
  }
  rle.push(run);

  return {
    bbox: {
      x: Math.round(bbox.x) + minX,
      y: Math.round(bbox.y) + minY,
      width: tw,
      height: th,
    },
    rle,
  };
}

function boxOverlapRatioStats(inner: LeafRegionStats, outer: LeafRegionStats): number {
  const x1 = Math.max(inner.minX, outer.minX);
  const y1 = Math.max(inner.minY, outer.minY);
  const x2 = Math.min(inner.maxX + 1, outer.maxX + 1);
  const y2 = Math.min(inner.maxY + 1, outer.maxY + 1);
  if (x2 <= x1 || y2 <= y1) return 0;
  const inter = (x2 - x1) * (y2 - y1);
  const innerBox = Math.max(1, (inner.maxX - inner.minX + 1) * (inner.maxY - inner.minY + 1));
  return inter / innerBox;
}

function buildExternalIntruderMaskRegion(
  rag: RagSegmentationResult,
  data: Uint8ClampedArray,
  width: number,
  height: number,
  rootId: number,
  grp: RagMergedGroup,
  leafSet: Set<number>,
  bbox: PixelBox
): LayerMaskRegion | undefined {
  // Identify which leaves belong to external/sibling RAG objects that intrude into `bbox`
  // (excluding enclosing parent containers and strictly enclosed non-background interior details).
  const numLeaves = rag.leafStats.length;
  const isExternalLeaf = new Uint8Array(numLeaves);
  let hasAnyExternal = false;

  const wx0 = Math.max(0, Math.floor(bbox.x / rag.scaleX));
  const wy0 = Math.max(0, Math.floor(bbox.y / rag.scaleY));
  const wx1 = Math.min(rag.workW - 1, Math.ceil((bbox.x + bbox.width) / rag.scaleX));
  const wy1 = Math.min(rag.workH - 1, Math.ceil((bbox.y + bbox.height) / rag.scaleY));

  const checkedRoots = new Map<number, boolean>();
  for (let wy = wy0; wy <= wy1; wy++) {
    const row = wy * rag.workW;
    for (let wx = wx0; wx <= wx1; wx++) {
      const lid = rag.leafMap[row + wx];
      if (lid < 0 || leafSet.has(lid)) continue;
      const otherRoot = rag.mergedRootOfLeaf[lid];
      if (otherRoot === rootId) continue;

      let isExt = checkedRoots.get(otherRoot);
      if (isExt === undefined) {
        const otherGrp = rag.mergedObjects.get(otherRoot);
        if (!otherGrp) {
          isExt = false;
        } else {
          // 1. Is `otherGrp` an enclosing parent container around `grp`?
          // If so, `applyTransparentCleanup` Path A strips the parent container at full pixel resolution.
          const isEnclosingParent =
            otherGrp.area > grp.area * 1.5 && boxOverlapRatioStats(grp, otherGrp) >= 0.75;
          // 2. Is `otherGrp` a strictly enclosed interior detail of `grp` that does NOT touch the canvas background?
          // (Note: if `grp` is a Container Card and `otherGrp` is an enclosed UI child, `applyOuterLayerExclusionAndHierarchy` handles it.)
          const strictlyInsideGrp =
            otherGrp.minX > grp.minX &&
            otherGrp.maxX < grp.maxX &&
            otherGrp.minY > grp.minY &&
            otherGrp.maxY < grp.maxY;
          const isInteriorDetail =
            strictlyInsideGrp &&
            otherGrp.area < grp.area * 0.65 &&
            otherGrp.bgContact === 0;

          isExt = !isEnclosingParent && !isInteriorDetail;
        }
        checkedRoots.set(otherRoot, isExt);
      }

      if (isExt) {
        isExternalLeaf[lid] = 1;
        hasAnyExternal = true;
      }
    }
  }

  if (!hasAnyExternal) return undefined;

  const bw = bbox.width;
  const bh = bbox.height;
  const subMask = new Uint8Array(bw * bh);
  let markedCount = 0;

  for (let ly = 0; ly < bh; ly++) {
    const gy = bbox.y + ly;
    const wy = Math.min(rag.workH - 1, Math.floor(gy / rag.scaleY));
    const rowOff = ly * bw;
    for (let lx = 0; lx < bw; lx++) {
      const gx = bbox.x + lx;
      const wx = Math.min(rag.workW - 1, Math.floor(gx / rag.scaleX));
      const centerLid = rag.leafMap[wy * rag.workW + wx];

      let bestExtLeaf = centerLid >= 0 && isExternalLeaf[centerLid] === 1 ? centerLid : -1;
      let bestGrpLeaf = centerLid >= 0 && leafSet.has(centerLid) ? centerLid : -1;

      for (let dy = -1; dy <= 1; dy++) {
        const nwy = wy + dy;
        if (nwy < 0 || nwy >= rag.workH) continue;
        const wRow = nwy * rag.workW;
        for (let dx = -1; dx <= 1; dx++) {
          const nwx = wx + dx;
          if (nwx < 0 || nwx >= rag.workW) continue;
          const nLid = rag.leafMap[wRow + nwx];
          if (nLid < 0) continue;
          if (bestExtLeaf < 0 && isExternalLeaf[nLid] === 1) {
            bestExtLeaf = nLid;
          }
          if (bestGrpLeaf < 0 && leafSet.has(nLid)) {
            bestGrpLeaf = nLid;
          }
        }
      }

      if (bestExtLeaf < 0) continue;

      if (bestGrpLeaf < 0) {
        // Strictly in external object or its immediate 1-cell background halo (away from `grp`)
        subMask[rowOff + lx] = 1;
        markedCount++;
      } else {
        // Shared boundary zone between `grp` and external object: snap to exact full-res pixel color
        const pIdx = (gy * width + gx) * 4;
        const pr = data[pIdx];
        const pg = data[pIdx + 1];
        const pb = data[pIdx + 2];

        const grpSt = rag.leafStats[bestGrpLeaf];
        const gArea = Math.max(1, grpSt.area);
        const dGrp = colorDistanceSq(
          pr,
          pg,
          pb,
          grpSt.sumR / gArea,
          grpSt.sumG / gArea,
          grpSt.sumB / gArea
        );

        const extSt = rag.leafStats[bestExtLeaf];
        const eArea = Math.max(1, extSt.area);
        const dExt = colorDistanceSq(
          pr,
          pg,
          pb,
          extSt.sumR / eArea,
          extSt.sumG / eArea,
          extSt.sumB / eArea
        );

        const cellIsExt = centerLid >= 0 && isExternalLeaf[centerLid] === 1;
        if (dExt < dGrp * 0.92 || (cellIsExt && dGrp >= dExt * 0.85)) {
          subMask[rowOff + lx] = 1;
          markedCount++;
        }
      }
    }
  }

  if (markedCount === 0) return undefined;
  cleanBinaryMaskSpecks(subMask, bw, bh);
  return encodeSubMaskToLayerMaskRegion(subMask, bbox);
}

/**
 * Given a bounding box (from a preset layer, AI scan, or manual box crop) and optional local seedPoint,
 * resolves the primary RAG object(s) inside `bbox` and builds an `erasedMask` that masks out any
 * external neighboring RAG objects intruding into `bbox`.
 */
export function buildExternalIntruderMaskForBox(
  rag: RagSegmentationResult,
  data: Uint8ClampedArray,
  width: number,
  height: number,
  bbox: PixelBox,
  seedPoint?: { x: number; y: number }
): LayerMaskRegion | undefined {
  if (bbox.width <= 0 || bbox.height <= 0) return undefined;

  if (seedPoint) {
    const gx = Math.max(0, Math.min(width - 1, Math.round(bbox.x + seedPoint.x)));
    const gy = Math.max(0, Math.min(height - 1, Math.round(bbox.y + seedPoint.y)));
    let wx = Math.max(0, Math.min(rag.workW - 1, Math.floor(gx / rag.scaleX)));
    let wy = Math.max(0, Math.min(rag.workH - 1, Math.floor(gy / rag.scaleY)));

    if (rag.leafMap[wy * rag.workW + wx] < 0) {
      let found = false;
      for (let rad = 1; rad <= 8 && !found; rad++) {
        for (let dy = -rad; dy <= rad && !found; dy++) {
          for (let dx = -rad; dx <= rad && !found; dx++) {
            const nx = wx + dx;
            const ny = wy + dy;
            if (nx >= 0 && nx < rag.workW && ny >= 0 && ny < rag.workH) {
              if (rag.leafMap[ny * rag.workW + nx] >= 0) {
                wx = nx;
                wy = ny;
                found = true;
              }
            }
          }
        }
      }
      if (!found) return undefined;
    }

    const lid = rag.leafMap[wy * rag.workW + wx];
    const rootId = rag.mergedRootOfLeaf[lid];
    const grp = rag.mergedObjects.get(rootId);
    if (!grp) return undefined;
    return buildExternalIntruderMaskRegion(
      rag,
      data,
      width,
      height,
      rootId,
      grp,
      new Set(grp.leafIds),
      bbox
    );
  }

  // No seedPoint: collect all RAG objects whose working bounding boxes lie mostly (>= 55%) inside `bbox`
  const wx0 = Math.max(0, Math.floor(bbox.x / rag.scaleX));
  const wy0 = Math.max(0, Math.floor(bbox.y / rag.scaleY));
  const wx1 = Math.min(rag.workW - 1, Math.ceil((bbox.x + bbox.width) / rag.scaleX));
  const wy1 = Math.min(rag.workH - 1, Math.ceil((bbox.y + bbox.height) / rag.scaleY));
  const boxStats: LeafRegionStats = {
    id: -1,
    area: Math.max(1, (wx1 - wx0 + 1) * (wy1 - wy0 + 1)),
    minX: wx0,
    maxX: wx1,
    minY: wy0,
    maxY: wy1,
    perimeter: 0,
    bgContact: 0,
    sumR: 0,
    sumG: 0,
    sumB: 0,
  };

  const combinedLeaves = new Set<number>();
  let primaryRoot = -1;
  let combinedArea = 0;
  let minX = rag.workW;
  let maxX = -1;
  let minY = rag.workH;
  let maxY = -1;

  for (const [r, g] of rag.mergedObjects.entries()) {
    if (boxOverlapRatioStats(g, boxStats) >= 0.55) {
      if (primaryRoot < 0) primaryRoot = r;
      combinedArea += g.area;
      if (g.minX < minX) minX = g.minX;
      if (g.maxX > maxX) maxX = g.maxX;
      if (g.minY < minY) minY = g.minY;
      if (g.maxY > maxY) maxY = g.maxY;
      for (const lid of g.leafIds) combinedLeaves.add(lid);
    }
  }

  if (combinedLeaves.size === 0 || maxX < minX) return undefined;
  const syntheticGrp: RagMergedGroup = {
    id: primaryRoot,
    area: combinedArea,
    minX,
    maxX,
    minY,
    maxY,
    perimeter: 0,
    bgContact: 0,
    sumR: 0,
    sumG: 0,
    sumB: 0,
    isMultiColor: true,
    leafIds: Array.from(combinedLeaves),
  };

  return buildExternalIntruderMaskRegion(
    rag,
    data,
    width,
    height,
    primaryRoot,
    syntheticGrp,
    combinedLeaves,
    bbox
  );
}

function buildDetectedRegionFromWorkGroup(
  rag: RagSegmentationResult,
  data: Uint8ClampedArray,
  width: number,
  height: number,
  rootId: number,
  seedFullX?: number,
  seedFullY?: number
): DetectedRegion | null {
  const grp = rag.mergedObjects.get(rootId);
  if (!grp) return null;

  const leafSet = new Set(grp.leafIds);
  const pad = 4;
  const approxX = Math.max(0, Math.floor(grp.minX * rag.scaleX) - pad);
  const approxY = Math.max(0, Math.floor(grp.minY * rag.scaleY) - pad);
  const approxMaxX = Math.min(width - 1, Math.ceil((grp.maxX + 1) * rag.scaleX) + pad);
  const approxMaxY = Math.min(height - 1, Math.ceil((grp.maxY + 1) * rag.scaleY) + pad);

  const bx = approxX;
  const by = approxY;
  const bw = Math.max(1, approxMaxX - approxX + 1);
  const bh = Math.max(1, approxMaxY - approxY + 1);

  // Build working-resolution binary mask of the merged object for shape classification + interior seed
  const gW = Math.max(1, grp.maxX - grp.minX + 1);
  const gH = Math.max(1, grp.maxY - grp.minY + 1);
  const subMask = new Uint8Array(gW * gH);
  let sumWx = 0;
  let sumWy = 0;
  let maskCount = 0;
  for (let wy = grp.minY; wy <= grp.maxY; wy++) {
    for (let wx = grp.minX; wx <= grp.maxX; wx++) {
      const lid = rag.leafMap[wy * rag.workW + wx];
      if (lid >= 0 && leafSet.has(lid)) {
        subMask[(wy - grp.minY) * gW + (wx - grp.minX)] = 1;
        sumWx += wx;
        sumWy += wy;
        maskCount += 1;
      }
    }
  }

  const geo = classifyGeometry(subMask, gW, gH);
  const scaleArea = rag.scaleX * rag.scaleY;
  const fullArea = Math.max(1, Math.round(geo.area * scaleArea));

  const finalShape: ShapeGeometry =
    grp.isWordLine
      ? 'icon'
      : grp.isMultiColor && geo.fillRatio < 0.72 && geo.circularity < 0.76
      ? 'organic'
      : geo.shape;
  const finalCategory: LayerCategory =
    grp.isWordLine
      ? 'ui-element'
      : finalShape === 'organic'
      ? 'object'
      : geo.category;

  let seedPoint: { x: number; y: number } | undefined;
  if (typeof seedFullX === 'number' && typeof seedFullY === 'number') {
    seedPoint = {
      x: Math.max(0, Math.min(bw - 1, Math.round(seedFullX) - bx)),
      y: Math.max(0, Math.min(bh - 1, Math.round(seedFullY) - by)),
    };
  } else if (maskCount > 0) {
    // Pick nearest foreground work-pixel to the mask centroid so auto-scanned UI children also get a valid interior seed
    const cx = sumWx / maskCount;
    const cy = sumWy / maskCount;
    let bestWx = Math.round(cx);
    let bestWy = Math.round(cy);
    let bestDist = Infinity;
    for (let ly = 0; ly < gH; ly++) {
      for (let lx = 0; lx < gW; lx++) {
        if (subMask[ly * gW + lx] === 1) {
          const wx = grp.minX + lx;
          const wy = grp.minY + ly;
          const d = (wx - cx) * (wx - cx) + (wy - cy) * (wy - cy);
          if (d < bestDist) {
            bestDist = d;
            bestWx = wx;
            bestWy = wy;
          }
        }
      }
    }
    const fullSeedX = Math.round((bestWx + 0.5) * rag.scaleX);
    const fullSeedY = Math.round((bestWy + 0.5) * rag.scaleY);
    seedPoint = {
      x: Math.max(0, Math.min(bw - 1, fullSeedX - bx)),
      y: Math.max(0, Math.min(bh - 1, fullSeedY - by)),
    };
  }

  const isMultiColorObject = grp.isMultiColor || finalCategory === 'object';
  const bbox: PixelBox = { x: bx, y: by, width: bw, height: bh };
  const erasedMask = buildExternalIntruderMaskRegion(
    rag,
    data,
    width,
    height,
    rootId,
    grp,
    leafSet,
    bbox
  );

  const hasContainerFlag = grp.leafIds.some((lid) => rag.enclosesChild[lid] === 1);
  const hasStackedFlag = grp.leafIds.some((lid) => rag.isStackedCard[lid] === 1);
  let label: string;
  if (hasContainerFlag) {
    label = 'UI Container Card';
  } else if (hasStackedFlag) {
    label = 'Backing Card';
  } else if (grp.isWordLine) {
    label = 'Typography Heading';
  } else if (finalShape === 'pill') {
    label = 'UI Pill Badge';
  } else if (finalShape === 'circle') {
    label = 'Circle Badge';
  } else if (finalShape === 'square') {
    label = 'App Tile';
  } else if (finalShape === 'rectangle') {
    label = 'UI Card';
  } else if (isMultiColorObject) {
    label = 'Graphic Object';
  } else {
    label = 'Graphic Element';
  }

  return {
    bbox,
    shape: finalShape,
    category: finalCategory,
    area: fullArea,
    circularity: geo.circularity,
    fillRatio: geo.fillRatio,
    seedPoint,
    bgColor: rag.bg,
    isMultiColorObject,
    label,
    erasedMask,
  };
}

/**
 * Object-first Smart Selection from a user click coordinate (x, y) in pixel space.
 * Selects the complete object (e.g. entire multi-color airplane or person) rather than splitting by single color,
 * while also identifying enclosed UI sub-elements (buttons/pills inside cards) when clicked directly.
 */
export function smartSelectAtPoint(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  clickX: number,
  clickY: number,
  tolerance = 38
): DetectedRegion | null {
  if (width === 0 || height === 0) return null;

  const rag = runObjectRagSegmentation(data, width, height, tolerance);
  let wx = Math.max(0, Math.min(rag.workW - 1, Math.floor(clickX / rag.scaleX)));
  let wy = Math.max(0, Math.min(rag.workH - 1, Math.floor(clickY / rag.scaleY)));

  // Spiral search on working grid if user clicked slightly outside on background edge
  if (rag.leafMap[wy * rag.workW + wx] < 0) {
    let found = false;
    for (let rad = 1; rad <= 12 && !found; rad++) {
      for (let dy = -rad; dy <= rad && !found; dy++) {
        for (let dx = -rad; dx <= rad && !found; dx++) {
          const nx = wx + dx;
          const ny = wy + dy;
          if (nx >= 0 && nx < rag.workW && ny >= 0 && ny < rag.workH) {
            if (rag.leafMap[ny * rag.workW + nx] >= 0) {
              wx = nx;
              wy = ny;
              found = true;
            }
          }
        }
      }
    }
    if (!found) return null;
  }

  const leafId = rag.leafMap[wy * rag.workW + wx];
  const rootId = rag.mergedRootOfLeaf[leafId];
  const primary = buildDetectedRegionFromWorkGroup(rag, data, width, height, rootId, clickX, clickY);
  if (!primary) return null;

  // Check if there is an enclosing larger card behind this clicked element, or vice-versa
  // (e.g. if user clicked an enclosed UI button inside a card, primary is the button;
  // if primary is a large card and the user clicked a small unmerged child region inside it, attach childCandidate).
  const pBox = primary.bbox;
  let largestParent: DetectedRegion | null = null;
  let smallestChild: DetectedRegion | null = null;

  for (const [otherRoot, grp] of rag.mergedObjects.entries()) {
    if (otherRoot === rootId) continue;
    const other = buildDetectedRegionFromWorkGroup(rag, data, width, height, otherRoot, clickX, clickY);
    if (!other) continue;
    const oBox = other.bbox;

    // Check if click point is inside other's bounding box
    const clickInsideOther =
      clickX >= oBox.x &&
      clickX <= oBox.x + oBox.width &&
      clickY >= oBox.y &&
      clickY <= oBox.y + oBox.height;
    if (!clickInsideOther) continue;

    if (other.area > primary.area * 1.8) {
      if (!largestParent || other.area > largestParent.area) {
        largestParent = other;
      }
    } else if (other.area < primary.area * 0.65 && grp.area >= 18) {
      if (!smallestChild || other.area < smallestChild.area) {
        smallestChild = other;
      }
    }
  }

  if (smallestChild) {
    primary.childCandidate = smallestChild;
  }

  return primary;
}

/**
 * Object-first Auto-Scan: detects complete shapes, UI containers, pills, and multi-color objects,
 * sorted with BIGGEST objects prioritized first.
 */
export function scanConnectedComponents(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 36,
  minArea = 180
): DetectedRegion[] {
  const total = width * height;
  if (total === 0) return [];

  const rag = runObjectRagSegmentation(data, width, height, tolerance);
  const minWorkArea = Math.max(
    14,
    Math.round(minArea / Math.max(1, rag.scaleX * rag.scaleY))
  );

  const regions: DetectedRegion[] = [];
  for (const [rootId, grp] of rag.mergedObjects.entries()) {
    if (grp.area < minWorkArea) continue;
    const region = buildDetectedRegionFromWorkGroup(rag, data, width, height, rootId);
    if (region && region.area >= minArea) {
      regions.push(region);
    }
  }

  // Prioritize BIG objects first
  regions.sort((a, b) => b.area - a.area);
  return regions;
}

/**
 * Resolves the complete RAG object(s) touched by a Smart Brush stroke and projects
 * them back to full pixel resolution with Sobel-edge boundary refinement.
 */
export function buildRagObjectMaskAtPoints(
  rag: RagSegmentationResult,
  rgba: Uint8ClampedArray,
  edgeMap: Uint16Array,
  width: number,
  height: number,
  points: Array<{ x: number; y: number }>
): Uint8Array | null {
  if (width === 0 || height === 0 || points.length === 0) return null;

  const hitCounts = new Map<number, number>();
  let totalHits = 0;

  for (const pt of points) {
    const wx = Math.max(0, Math.min(rag.workW - 1, Math.floor(pt.x / rag.scaleX)));
    const wy = Math.max(0, Math.min(rag.workH - 1, Math.floor(pt.y / rag.scaleY)));
    let lid = rag.leafMap[wy * rag.workW + wx];

    if (lid < 0) {
      // Check immediate 3x3 work neighborhood if stroke grazed an outline/border
      for (let dy = -1; dy <= 1 && lid < 0; dy++) {
        for (let dx = -1; dx <= 1 && lid < 0; dx++) {
          const nx = wx + dx;
          const ny = wy + dy;
          if (nx >= 0 && nx < rag.workW && ny >= 0 && ny < rag.workH) {
            const candidate = rag.leafMap[ny * rag.workW + nx];
            if (candidate >= 0) lid = candidate;
          }
        }
      }
    }

    if (lid >= 0) {
      const rootId = rag.mergedRootOfLeaf[lid];
      hitCounts.set(rootId, (hitCounts.get(rootId) ?? 0) + 1);
      totalHits += 1;
    }
  }

  if (totalHits === 0 || hitCounts.size === 0) return null;

  // Keep touched objects that represent significant stroke hits (avoid 1px grazing bleed)
  let dominantRoot = -1;
  let dominantCount = -1;
  for (const [rootId, count] of hitCounts.entries()) {
    if (count > dominantCount) {
      dominantCount = count;
      dominantRoot = rootId;
    }
  }

  const selectedRoots = new Set<number>();
  const minThreshold = Math.max(1, Math.floor(totalHits * 0.18));
  for (const [rootId, count] of hitCounts.entries()) {
    if (rootId === dominantRoot || count >= minThreshold) {
      selectedRoots.add(rootId);
    }
  }

  const selectedLeafIds = new Set<number>();
  let minWx = rag.workW;
  let maxWx = -1;
  let minWy = rag.workH;
  let maxWy = -1;

  for (const rootId of selectedRoots) {
    const grp = rag.mergedObjects.get(rootId);
    if (!grp) continue;
    for (const lid of grp.leafIds) selectedLeafIds.add(lid);
    if (grp.minX < minWx) minWx = grp.minX;
    if (grp.maxX > maxWx) maxWx = grp.maxX;
    if (grp.minY < minWy) minWy = grp.minY;
    if (grp.maxY > maxWy) maxWy = grp.maxY;
  }

  if (selectedLeafIds.size === 0 || maxWx < minWx || maxWy < minWy) return null;

  const total = width * height;
  const fullMask = new Uint8Array(total);
  const pad = Math.max(3, Math.ceil(Math.max(rag.scaleX, rag.scaleY)) + 2);
  const xStart = Math.max(0, Math.floor(minWx * rag.scaleX) - pad);
  const yStart = Math.max(0, Math.floor(minWy * rag.scaleY) - pad);
  const xEnd = Math.min(width - 1, Math.ceil((maxWx + 1) * rag.scaleX) + pad);
  const yEnd = Math.min(height - 1, Math.ceil((maxWy + 1) * rag.scaleY) + pad);

  const isSelectedWork = (wx: number, wy: number): boolean => {
    if (wx < 0 || wx >= rag.workW || wy < 0 || wy >= rag.workH) return false;
    const lid = rag.leafMap[wy * rag.workW + wx];
    return lid >= 0 && selectedLeafIds.has(lid);
  };

  // Mark upscaled object region and snap rim pixels cleanly at full resolution using Sobel edges
  const scaleGrow = Math.max(1, Math.round(Math.max(rag.scaleX, rag.scaleY)));
  const bg = rag.bg;
  const strictBgDistSq = 14 * 14 * 3;
  const frontier: number[] = [];

  for (let y = yStart; y <= yEnd; y++) {
    const wy = Math.min(rag.workH - 1, Math.floor(y / rag.scaleY));
    const row = y * width;
    for (let x = xStart; x <= xEnd; x++) {
      const wx = Math.min(rag.workW - 1, Math.floor(x / rag.scaleX));
      if (!isSelectedWork(wx, wy)) continue;

      const pos = row + x;
      if (rgba[pos * 4 + 3] < 16) continue;

      // Pixels strictly interior at working grid (all 4 work neighbors belong to object)
      // are immediately trusted; perimeter pixels near edge stay on frontier for Sobel snap.
      const interiorWork =
        isSelectedWork(wx - 1, wy) &&
        isSelectedWork(wx + 1, wy) &&
        isSelectedWork(wx, wy - 1) &&
        isSelectedWork(wx, wy + 1);

      if (interiorWork || scaleGrow <= 1) {
        fullMask[pos] = 1;
        if (!interiorWork) frontier.push(pos);
      } else {
        // Keep edge pixel only if clearly distinct from canvas background
        const pIdx = pos * 4;
        const dBg = colorDistanceSq(rgba[pIdx], rgba[pIdx + 1], rgba[pIdx + 2], bg[0], bg[1], bg[2]);
        if (dBg > 20 * 20 * 3) {
          fullMask[pos] = 1;
          frontier.push(pos);
        }
      }
    }
  }

  // Dilate/snap outward up to `scaleGrow` pixels along low-edge regions matching object neighbors
  const distFromCore = new Int16Array(total).fill(-1);
  for (let i = 0; i < frontier.length; i++) {
    distFromCore[frontier[i]] = 0;
  }
  let head = 0;
  const snapStepTolSq = 24 * 24 * 3;
  const maxExpand = scaleGrow + 1;

  while (head < frontier.length) {
    const pos = frontier[head++];
    const d = distFromCore[pos];
    if (d >= maxExpand) continue;

    const px = pos % width;
    const py = (pos / width) | 0;
    const pIdx = pos * 4;
    const pr = rgba[pIdx];
    const pg = rgba[pIdx + 1];
    const pb = rgba[pIdx + 2];
    const pBgDist = colorDistanceSq(pr, pg, pb, bg[0], bg[1], bg[2]);

    const ns = [
      px > xStart ? pos - 1 : -1,
      px < xEnd ? pos + 1 : -1,
      py > yStart ? pos - width : -1,
      py < yEnd ? pos + width : -1,
    ];
    for (let i = 0; i < 4; i++) {
      const nPos = ns[i];
      if (nPos < 0 || fullMask[nPos] === 1) continue;
      const nIdx = nPos * 4;
      if (rgba[nIdx + 3] < 16) continue;
      if (edgeMap[nPos] >= 30) continue;

      const nr = rgba[nIdx];
      const ng = rgba[nIdx + 1];
      const nb = rgba[nIdx + 2];
      const dBg = colorDistanceSq(nr, ng, nb, bg[0], bg[1], bg[2]);
      if (dBg <= 22 * 22 * 3 && pBgDist > dBg * 1.35) {
        continue;
      }
      if (colorDistanceSq(nr, ng, nb, pr, pg, pb) <= snapStepTolSq) {
        fullMask[nPos] = 1;
        distFromCore[nPos] = d + 1;
        frontier.push(nPos);
      }
    }
  }

  cleanBinaryMaskSpecks(fullMask, width, height);
  return fullMask;
}
