import type {
  CleanupOptions,
  ExtractedLayer,
  LayerCategory,
  PixelBox,
  ShapeGeometry,
} from '../types/layers';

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

/**
 * Generates an alpha-cleaned RGBA copy of a cropped region.
 * Preserves multi-color objects (people, airplanes, illustrations) by removing only exterior backdrop,
 * while still supporting container-enclosed UI element isolation when cropping buttons/pills inside cards.
 */
export function applyTransparentCleanup(
  sourceData: Uint8ClampedArray,
  width: number,
  height: number,
  options: CleanupOptions
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(sourceData);
  const total = width * height;
  if (total === 0) return out;

  const tolSq = options.tolerance * options.tolerance * 3;
  const localPerimeterBg = estimateBackgroundColor(sourceData, width, height);
  const bg = options.useLocalCropBg
    ? localPerimeterBg
    : options.bgColor ?? localPerimeterBg;

  // Determine how much of the crop perimeter already matches the outer canvas background.
  // If the crop perimeter is already mostly canvas background, perimeter flood-fill cleanly preserves
  // every color inside a multi-color object (airplane, person, product).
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
      ) <= tolSq * 1.1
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

  // Path A: Seed-based isolation ONLY for single-color enclosed UI controls cropped from inside a contrasting card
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

    const seedVsBgSq = colorDistanceSq(sr, sg, sb, bg[0], bg[1], bg[2]);
    if (seedVsBgSq > tolSq * 0.5) {
      const regionMask = new Uint8Array(total);
      const queue = new Int32Array(total);
      let head = 0;
      let tail = 0;

      const startPos = sy * width + sx;
      regionMask[startPos] = 1;
      queue[tail++] = startPos;

      const regionTolSq = Math.max(900, options.tolerance * options.tolerance * 3.6);

      while (head < tail) {
        const pos = queue[head++];
        const px = pos % width;
        const py = (pos / width) | 0;

        const neighbors = [
          px > 0 ? pos - 1 : -1,
          px < width - 1 ? pos + 1 : -1,
          py > 0 ? pos - width : -1,
          py < height - 1 ? pos + width : -1,
        ];

        for (let i = 0; i < 4; i++) {
          const nPos = neighbors[i];
          if (nPos < 0 || regionMask[nPos] === 1) continue;
          const nIdx = nPos * 4;
          if (sourceData[nIdx + 3] < 16) continue;
          const dist = colorDistanceSq(
            sourceData[nIdx],
            sourceData[nIdx + 1],
            sourceData[nIdx + 2],
            sr,
            sg,
            sb
          );
          if (dist <= regionTolSq) {
            regionMask[nPos] = 1;
            queue[tail++] = nPos;
          }
        }
      }

      const exteriorMask = new Uint8Array(total);
      if (options.preserveEnclosedChildren) {
        head = 0;
        tail = 0;
        const tryPushExt = (pos: number) => {
          if (exteriorMask[pos] === 0 && regionMask[pos] === 0) {
            exteriorMask[pos] = 1;
            queue[tail++] = pos;
          }
        };
        for (let x = 0; x < width; x++) {
          tryPushExt(x);
          tryPushExt((height - 1) * width + x);
        }
        for (let y = 0; y < height; y++) {
          tryPushExt(y * width);
          tryPushExt(y * width + (width - 1));
        }
        while (head < tail) {
          const pos = queue[head++];
          const px = pos % width;
          const py = (pos / width) | 0;
          if (px > 0) tryPushExt(pos - 1);
          if (px < width - 1) tryPushExt(pos + 1);
          if (py > 0) tryPushExt(pos - width);
          if (py < height - 1) tryPushExt(pos + width);
        }

        let regionCount = 0;
        for (let i = 0; i < total; i++) if (regionMask[i] === 1) regionCount++;
        if (regionCount > total * 0.04) {
          for (let i = 0; i < total; i++) {
            if (exteriorMask[i] === 1) {
              out[i * 4 + 3] = 0;
            }
          }
          if (options.edgeFeather > 0) {
            featherAlphaMask(out, width, height, options.edgeFeather);
          }
          if (options.defringe) {
            defringeEdges(out, width, height, bg);
          }
          return out;
        }
      }
    }
  }

  // Path B: Perimeter Flood-Fill Background Removal + Optional Interior Hole Punch
  // When preserving multi-color objects (e.g. off-white fuselage on pure-white canvas),
  // measure perimeter backdrop spread and compute a Sobel edge barrier so foreground parts are not eroded.
  let effectiveTol = options.tolerance;
  const preserveObj = Boolean(options.preserveMultiColorObject && !options.useLocalCropBg);
  if (preserveObj) {
    const pDists: number[] = [];
    const sampleP = (x: number, y: number) => {
      const idx = (y * width + x) * 4;
      if (sourceData[idx + 3] < 20) return;
      pDists.push(
        Math.max(
          Math.abs(sourceData[idx] - bg[0]),
          Math.abs(sourceData[idx + 1] - bg[1]),
          Math.abs(sourceData[idx + 2] - bg[2])
        )
      );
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
    if (options.tolerance <= 45) {
      const cap = p90 <= 4 ? Math.max(5, Math.round(p90 + 3)) : Math.max(8, Math.round(p90 + 8));
      effectiveTol = Math.min(options.tolerance, cap);
    }
  }

  const effectiveTolSq = effectiveTol * effectiveTol * 3;
  const strictSeedTolSq = 3 * 3 * 3;

  let cropEdgeMag: Uint16Array | null = null;
  if (preserveObj && width > 2 && height > 2) {
    cropEdgeMag = new Uint16Array(total);
    const lumaAt = (px: number, py: number) => {
      const i = (py * width + px) * 4;
      return (sourceData[i] * 77 + sourceData[i + 1] * 150 + sourceData[i + 2] * 29) >> 8;
    };
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const gx =
          -lumaAt(x - 1, y - 1) + lumaAt(x + 1, y - 1) -
          2 * lumaAt(x - 1, y) + 2 * lumaAt(x + 1, y) -
          lumaAt(x - 1, y + 1) + lumaAt(x + 1, y + 1);
        const gy =
          -lumaAt(x - 1, y - 1) - 2 * lumaAt(x, y - 1) - lumaAt(x + 1, y - 1) +
          lumaAt(x - 1, y + 1) + 2 * lumaAt(x, y + 1) + lumaAt(x + 1, y + 1);
        cropEdgeMag[y * width + x] = Math.abs(gx) + Math.abs(gy);
      }
    }
  }

  const bgMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const isBgLike = (pos: number, customTolSq: number): boolean => {
    const idx = pos * 4;
    if (sourceData[idx + 3] < 16) return true;
    const dist = colorDistanceSq(
      sourceData[idx],
      sourceData[idx + 1],
      sourceData[idx + 2],
      bg[0],
      bg[1],
      bg[2]
    );
    if (preserveObj) {
      if (dist <= strictSeedTolSq) return true;
      if (cropEdgeMag && cropEdgeMag[pos] > 36) return false;
    }
    return dist <= customTolSq;
  };

  const pushSeed = (pos: number) => {
    if (bgMask[pos] === 0 && isBgLike(pos, effectiveTolSq)) {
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

    if (px > 0) pushSeed(pos - 1);
    if (px < width - 1) pushSeed(pos + 1);
    if (py > 0) pushSeed(pos - width);
    if (py < height - 1) pushSeed(pos + width);
  }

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

  // If isolating a multi-color object with an anchor seedPoint (and not punching holes),
  // keep the connected foreground component(s) touching seedPoint so unrelated floating corner text/icons are stripped cleanly.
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
        for (let i = 0; i < total; i++) {
          if (fgMask[i] === 0) {
            out[i * 4 + 3] = 0;
          }
        }
      }
    }
  }

  if (options.edgeFeather > 0) {
    featherAlphaMask(out, width, height, options.edgeFeather);
  }
  if (options.defringe) {
    defringeEdges(out, width, height, bg);
  }

  return out;
}

function featherAlphaMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(3, Math.max(1, Math.round(radius)));
  const alphaCopy = new Uint8ClampedArray(width * height);
  for (let i = 0; i < alphaCopy.length; i++) {
    alphaCopy[i] = rgba[i * 4 + 3];
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const a = alphaCopy[idx];
      if (a === 0) continue;

      let transparentNeighbors = 0;
      let totalNeighbors = 0;
      for (let dy = -r; dy <= r; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -r; dx <= r; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          totalNeighbors++;
          if (alphaCopy[ny * width + nx] === 0) {
            transparentNeighbors++;
          }
        }
      }

      if (transparentNeighbors > 0) {
        const ratio = 1 - transparentNeighbors / Math.max(1, totalNeighbors);
        rgba[idx * 4 + 3] = Math.round(a * Math.min(1, ratio * 1.35));
      }
    }
  }
}

function defringeEdges(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  bg: [number, number, number]
): void {
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = (y * width + x) * 4;
      const a = rgba[idx + 3];
      if (a > 10 && a < 245) {
        const alphaNorm = a / 255;
        rgba[idx] = Math.min(255, Math.max(0, Math.round((rgba[idx] - bg[0] * (1 - alphaNorm)) / alphaNorm)));
        rgba[idx + 1] = Math.min(255, Math.max(0, Math.round((rgba[idx + 1] - bg[1] * (1 - alphaNorm)) / alphaNorm)));
        rgba[idx + 2] = Math.min(255, Math.max(0, Math.round((rgba[idx + 2] - bg[2] * (1 - alphaNorm)) / alphaNorm)));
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

interface RagSegmentationResult {
  workW: number;
  workH: number;
  scaleX: number;
  scaleY: number;
  bg: [number, number, number];
  bgMask: Uint8Array;
  leafMap: Int32Array;
  leafStats: LeafRegionStats[];
  mergedRootOfLeaf: Int32Array;
  mergedObjects: Map<number, LeafRegionStats & { isMultiColor: boolean; leafIds: number[] }>;
}

function runObjectRagSegmentation(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 36
): RagSegmentationResult {
  const MAX_WORK_DIM = 320;
  const maxDim = Math.max(width, height);
  const downScale = maxDim > MAX_WORK_DIM ? MAX_WORK_DIM / maxDim : 1;
  const workW = Math.max(1, Math.round(width * downScale));
  const workH = Math.max(1, Math.round(height * downScale));
  const scaleX = width / workW;
  const scaleY = height / workH;
  const workTotal = workW * workH;

  // Build working RGBA buffer
  let workData: Uint8ClampedArray;
  if (workW === width && workH === height) {
    workData = data;
  } else {
    workData = new Uint8ClampedArray(workTotal * 4);
    for (let y = 0; y < workH; y++) {
      const sy = Math.min(height - 1, Math.floor(y * scaleY));
      for (let x = 0; x < workW; x++) {
        const sx = Math.min(width - 1, Math.floor(x * scaleX));
        const sIdx = (sy * width + sx) * 4;
        const dIdx = (y * workW + x) * 4;
        workData[dIdx] = data[sIdx];
        workData[dIdx + 1] = data[sIdx + 1];
        workData[dIdx + 2] = data[sIdx + 2];
        workData[dIdx + 3] = data[sIdx + 3];
      }
    }
  }

  const bg = estimateBackgroundColor(workData, workW, workH);

  // Measure actual background color spread along the image perimeter so clean white/dark
  // backdrops don't accidentally swallow light-grey or off-white parts of foreground objects
  const borderDists: number[] = [];
  const sampleBorder = (x: number, y: number) => {
    const idx = (y * workW + x) * 4;
    if (workData[idx + 3] < 20) return;
    const dr = Math.abs(workData[idx] - bg[0]);
    const dg = Math.abs(workData[idx + 1] - bg[1]);
    const db = Math.abs(workData[idx + 2] - bg[2]);
    borderDists.push(Math.max(dr, dg, db));
  };
  for (let x = 0; x < workW; x += 2) {
    sampleBorder(x, 0);
    sampleBorder(x, workH - 1);
  }
  for (let y = 0; y < workH; y += 2) {
    sampleBorder(0, y);
    sampleBorder(workW - 1, y);
  }
  borderDists.sort((a, b) => a - b);
  const p92Spread = borderDists.length > 0 ? borderDists[Math.floor(borderDists.length * 0.92)] : 0;
  const strictBgTol = Math.min(tolerance, Math.max(10, Math.round(p92Spread + 10)));
  const bgTolSq = strictBgTol * strictBgTol * 3;
  const ultraStrictBgTolSq = 8 * 8 * 3;

  // Compute Sobel gradient magnitude on working grid to prevent background flood from leaking across crisp object edges
  const edgeMag = new Uint16Array(workTotal);
  const lum = (px: number, py: number) => {
    const i = (py * workW + px) * 4;
    return (workData[i] * 77 + workData[i + 1] * 150 + workData[i + 2] * 29) >> 8;
  };
  for (let y = 1; y < workH - 1; y++) {
    for (let x = 1; x < workW - 1; x++) {
      const gx =
        -lum(x - 1, y - 1) + lum(x + 1, y - 1) -
        2 * lum(x - 1, y) + 2 * lum(x + 1, y) -
        lum(x - 1, y + 1) + lum(x + 1, y + 1);
      const gy =
        -lum(x - 1, y - 1) - 2 * lum(x, y - 1) - lum(x + 1, y - 1) +
        lum(x - 1, y + 1) + 2 * lum(x, y + 1) + lum(x + 1, y + 1);
      edgeMag[y * workW + x] = Math.abs(gx) + Math.abs(gy);
    }
  }

  // 1. Flood-fill exterior canvas backdrop from all 4 image edges
  const bgMask = new Uint8Array(workTotal);
  const queue = new Int32Array(workTotal);
  let head = 0;
  let tail = 0;

  const isWorkBg = (pos: number) => {
    const idx = pos * 4;
    if (workData[idx + 3] < 20) return true;
    const dist = colorDistanceSq(
      workData[idx],
      workData[idx + 1],
      workData[idx + 2],
      bg[0],
      bg[1],
      bg[2]
    );
    if (dist <= ultraStrictBgTolSq) return true;
    if (edgeMag[pos] > 90) return false;
    return dist <= bgTolSq;
  };

  const pushBg = (pos: number) => {
    if (bgMask[pos] === 0 && isWorkBg(pos)) {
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
    if (px > 0) pushBg(pos - 1);
    if (px < workW - 1) pushBg(pos + 1);
    if (py > 0) pushBg(pos - workW);
    if (py < workH - 1) pushBg(pos + workW);
  }

  // 2. Partition foreground pixels into color-coherent leaf regions (superpixels)
  const leafMap = new Int32Array(workTotal).fill(-1);
  const leafStats: LeafRegionStats[] = [];
  const leafTol = Math.max(22, Math.round(tolerance * 0.72));
  const leafTolSq = leafTol * leafTol * 3;
  const stepTolSq = Math.max(480, leafTolSq * 0.65);

  for (let y = 0; y < workH; y++) {
    for (let x = 0; x < workW; x++) {
      const startPos = y * workW + x;
      if (bgMask[startPos] === 1 || leafMap[startPos] !== -1) continue;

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
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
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
    const meanR = s.sumR / Math.max(1, s.area);
    const meanG = s.sumG / Math.max(1, s.area);
    const meanB = s.sumB / Math.max(1, s.area);
    return { bw, bh, boxArea, fillRatio, aspect, circularity, meanR, meanG, meanB };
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

  // Build adjacency list per leaf
  const edges: Array<{ a: number; b: number; shared: number }> = [];
  for (const [key, shared] of edgeMap.entries()) {
    const a = Math.floor(key / numLeaves);
    const b = key % numLeaves;
    edges.push({ a, b, shared });
  }
  edges.sort((e1, e2) => e2.shared - e1.shared);

  // Pass 1: Absorb tiny specks / text strokes / internal highlights into strongest touching neighbor
  const speckThreshold = Math.max(10, Math.round(workTotal * 0.0022));
  const bestNeighborForTiny = new Map<number, { neighbor: number; shared: number }>();
  for (const e of edges) {
    if (leafStats[e.a].area <= speckThreshold) {
      const prev = bestNeighborForTiny.get(e.a);
      if (!prev || e.shared > prev.shared) {
        bestNeighborForTiny.set(e.a, { neighbor: e.b, shared: e.shared });
      }
    }
    if (leafStats[e.b].area <= speckThreshold) {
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

  // Track which leaf regions are genuine UI Container Cards strictly enclosing contrasting geometric UI pills/buttons
  const containerCardMinArea = Math.max(120, Math.round(workTotal * 0.075));
  const enclosesChild = new Uint8Array(numLeaves);
  for (let j = 0; j < numLeaves; j++) {
    const outer = leafStats[j];
    if (outer.area < containerCardMinArea) continue;
    const outerW = outer.maxX - outer.minX + 1;
    const outerH = outer.maxY - outer.minY + 1;
    const outerFill = outer.area / Math.max(1, outerW * outerH);
    if (outerFill < 0.72) continue;

    const oR = outer.sumR / outer.area;
    const oG = outer.sumG / outer.area;
    const oB = outer.sumB / outer.area;

    for (let i = 0; i < numLeaves; i++) {
      if (i === j) continue;
      const inner = leafStats[i];
      if (inner.area < Math.max(24, Math.round(workTotal * 0.01))) continue;
      if (outer.area < inner.area * 2.5) continue;
      const innerW = inner.maxX - inner.minX + 1;
      const innerH = inner.maxY - inner.minY + 1;
      if (innerW < outerW * 0.15 || innerH < outerH * 0.12) continue;
      const innerFill = inner.area / Math.max(1, innerW * innerH);
      if (innerFill < 0.62) continue;
      const cDiff = colorDistanceSq(
        oR,
        oG,
        oB,
        inner.sumR / inner.area,
        inner.sumG / inner.area,
        inner.sumB / inner.area
      );
      if (cDiff > 2000 && boxOverlapFraction(inner, outer) >= 0.8) {
        enclosesChild[j] = 1;
        break;
      }
    }
  }

  // Pass 1b: Dissolve thin dark outlines / strokes (e.g. illustration outlines) into adjacent non-container object parts
  // so outlines bridge adjacent parts of the same object (tail + fuselage + wings) instead of splitting them
  const isThinOutlineLeaf = (s: LeafRegionStats) => {
    const bw = s.maxX - s.minX + 1;
    const bh = s.maxY - s.minY + 1;
    const fill = s.area / Math.max(1, bw * bh);
    const thickness = (2 * s.area) / Math.max(1, s.perimeter);
    return thickness <= 3.6 && fill < 0.35 && s.area < workTotal * 0.08;
  };
  for (const e of edges) {
    const ra = find(e.a);
    const rb = find(e.b);
    if (ra === rb) continue;
    const aIsContainer = groupStats[ra].leafIds.some((lid) => enclosesChild[lid] === 1);
    const bIsContainer = groupStats[rb].leafIds.some((lid) => enclosesChild[lid] === 1);
    if (isThinOutlineLeaf(leafStats[e.a]) && !bIsContainer && !aIsContainer) {
      unionGroups(ra, rb);
    } else if (isThinOutlineLeaf(leafStats[e.b]) && !aIsContainer && !bIsContainer) {
      unionGroups(ra, rb);
    }
  }

  // Pass 2: Merge multi-color parts of unified objects while protecting UI cards & enclosed UI pills
  const largeCardMinArea = Math.max(80, Math.round(workTotal * 0.05));
  const uiChildMinArea = Math.max(20, Math.round(workTotal * 0.0035));

  for (const e of edges) {
    const ra = find(e.a);
    const rb = find(e.b);
    if (ra === rb) continue;

    const ga = groupStats[ra];
    const gb = groupStats[rb];
    const pa = computeGroupProps(ga);
    const pb = computeGroupProps(gb);

    const aBoxPerim = 2 * (pa.bw + pa.bh);
    const bBoxPerim = 2 * (pb.bw + pb.bh);
    const minPerim = Math.max(1, Math.min(aBoxPerim, bBoxPerim));
    const contactRatio = e.shared / minPerim;

    const aIsLargeGeom = ga.area >= largeCardMinArea && pa.fillRatio >= 0.72 && pa.aspect <= 5.5;
    const bIsLargeGeom = gb.area >= largeCardMinArea && pb.fillRatio >= 0.72 && pb.aspect <= 5.5;

    // Barrier 1: Two large geometric shapes/cards never merge together
    if (aIsLargeGeom && bIsLargeGeom) {
      continue;
    }

    // Barrier 2: Distinct geometric UI pill/button/circle strictly enclosed inside a larger geometric container
    const colorDiffSq = colorDistanceSq(pa.meanR, pa.meanG, pa.meanB, pb.meanR, pb.meanG, pb.meanB);
    if (
      gb.area >= largeCardMinArea * 0.6 &&
      pb.fillRatio >= 0.66 &&
      ga.area >= uiChildMinArea &&
      gb.area >= ga.area * 2.4 &&
      boxOverlapFraction(ga, gb) >= 0.8 &&
      (pa.fillRatio >= 0.68 || pa.circularity >= 0.68) &&
      colorDiffSq > 2000
    ) {
      continue;
    }
    if (
      ga.area >= largeCardMinArea * 0.6 &&
      pa.fillRatio >= 0.66 &&
      gb.area >= uiChildMinArea &&
      ga.area >= gb.area * 2.4 &&
      boxOverlapFraction(gb, ga) >= 0.8 &&
      (pb.fillRatio >= 0.68 || pb.circularity >= 0.68) &&
      colorDiffSq > 2000
    ) {
      continue;
    }

    // Barrier 3: Genuine UI container card (with enclosed contrasting UI pills/buttons) never merges with external objects/cards
    const aHasChild = ga.leafIds.some((lid) => enclosesChild[lid] === 1);
    const bHasChild = gb.leafIds.some((lid) => enclosesChild[lid] === 1);
    if (
      ga.area >= containerCardMinArea &&
      pa.fillRatio >= 0.7 &&
      aHasChild &&
      boxOverlapFraction(gb, ga) < 0.65
    ) {
      continue;
    }
    if (
      gb.area >= containerCardMinArea &&
      pb.fillRatio >= 0.7 &&
      bHasChild &&
      boxOverlapFraction(ga, gb) < 0.65
    ) {
      continue;
    }

    // Barrier 4: Two sizable independent objects that only graze at a tiny 1-4px corner
    if (
      ga.area >= workTotal * 0.015 &&
      gb.area >= workTotal * 0.015 &&
      e.shared < 7 &&
      contactRatio < 0.025
    ) {
      continue;
    }

    // Merge touching parts (e.g. wing-to-fuselage, tail-to-body, limbs-to-torso) into one unified multi-color object
    if (
      e.shared >= 7 ||
      contactRatio >= 0.028 ||
      ga.area < uiChildMinArea ||
      gb.area < uiChildMinArea
    ) {
      unionGroups(ra, rb);
    }
  }

  const mergedRootOfLeaf = new Int32Array(numLeaves);
  const mergedObjects = new Map<number, LeafRegionStats & { isMultiColor: boolean; leafIds: number[] }>();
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
  };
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

  // Build working-resolution binary mask of the merged object for shape classification
  const gW = Math.max(1, grp.maxX - grp.minX + 1);
  const gH = Math.max(1, grp.maxY - grp.minY + 1);
  const subMask = new Uint8Array(gW * gH);
  for (let wy = grp.minY; wy <= grp.maxY; wy++) {
    for (let wx = grp.minX; wx <= grp.maxX; wx++) {
      const lid = rag.leafMap[wy * rag.workW + wx];
      if (lid >= 0 && leafSet.has(lid)) {
        subMask[(wy - grp.minY) * gW + (wx - grp.minX)] = 1;
      }
    }
  }

  const geo = classifyGeometry(subMask, gW, gH);
  const scaleArea = rag.scaleX * rag.scaleY;
  const fullArea = Math.max(1, Math.round(geo.area * scaleArea));

  // If the object is multi-color and touches multiple shapes/parts, classify as organic object unless strictly geometric
  const finalShape: ShapeGeometry =
    grp.isMultiColor && geo.fillRatio < 0.72 && geo.circularity < 0.76
      ? 'organic'
      : geo.shape;
  const finalCategory: LayerCategory =
    finalShape === 'organic' ? 'object' : geo.category;

  const seedPoint =
    typeof seedFullX === 'number' && typeof seedFullY === 'number'
      ? {
          x: Math.max(0, Math.min(bw - 1, Math.round(seedFullX) - bx)),
          y: Math.max(0, Math.min(bh - 1, Math.round(seedFullY) - by)),
        }
      : undefined;

  // Verify color count inside group to know if multi-color object preservation is required
  const isMultiColorObject = grp.isMultiColor || finalCategory === 'object';

  void data;
  return {
    bbox: { x: bx, y: by, width: bw, height: bh },
    shape: finalShape,
    category: finalCategory,
    area: fullArea,
    circularity: geo.circularity,
    fillRatio: geo.fillRatio,
    seedPoint,
    bgColor: rag.bg,
    isMultiColorObject,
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
