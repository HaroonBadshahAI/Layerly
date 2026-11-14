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
 * Classifies a binary foreground mask's geometry into circle, square, rectangle, pill, or organic.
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

  // Check geometric primitives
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
 * Supports both perimeter background flood-fill and seed-based Smart Selection isolation
 * (keeping enclosed child graphics such as button text/icons while making exterior corners transparent).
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
  const bg = options.useLocalCropBg
    ? estimateBackgroundColor(sourceData, width, height)
    : options.bgColor ?? estimateBackgroundColor(sourceData, width, height);

  // Path A: Seed-based Smart Selection isolation (e.g., clicking a button inside a dark card)
  if (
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

    // If the seed color is substantially different from the outer crop background,
    // grow the element region from the seed, then optionally preserve enclosed children.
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

      // Compute final keepMask: if preserveEnclosedChildren is true,
      // flood-fill from crop perimeter over pixels NOT in regionMask to find true exterior!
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

        // Only apply isolation if the seed region genuinely enclosed something or had exterior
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

  // Path B: Standard Perimeter Flood-Fill Background Removal + Optional Interior Hole Punch
  const bgMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;

  const isBgLike = (pos: number, customTolSq: number): boolean => {
    const idx = pos * 4;
    if (sourceData[idx + 3] < 16) return true;
    return (
      colorDistanceSq(
        sourceData[idx],
        sourceData[idx + 1],
        sourceData[idx + 2],
        bg[0],
        bg[1],
        bg[2]
      ) <= customTolSq
    );
  };

  const pushSeed = (pos: number) => {
    if (bgMask[pos] === 0 && isBgLike(pos, tolSq)) {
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
    const holeTolSq = tolSq * 0.65;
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

      // Check if adjacent to a transparent pixel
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
        // Remove background color spill on semi-transparent edge pixels
        rgba[idx] = Math.min(255, Math.max(0, Math.round((rgba[idx] - bg[0] * (1 - alphaNorm)) / alphaNorm)));
        rgba[idx + 1] = Math.min(255, Math.max(0, Math.round((rgba[idx + 1] - bg[1] * (1 - alphaNorm)) / alphaNorm)));
        rgba[idx + 2] = Math.min(255, Math.max(0, Math.round((rgba[idx + 2] - bg[2] * (1 - alphaNorm)) / alphaNorm)));
      }
    }
  }
}

/**
 * Smart Selection from a user click coordinate (x, y) in pixel space.
 * Automatically isolates either a contrasting UI sub-element (button/card/icon)
 * OR a foreground object on the image background, returning a tight PixelBox and geometry classification.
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

  let sx = Math.max(0, Math.min(width - 1, Math.round(clickX)));
  let sy = Math.max(0, Math.min(height - 1, Math.round(clickY)));

  const bg = estimateBackgroundColor(data, width, height);
  const bgTolSq = tolerance * tolerance * 3;

  // If user clicked directly on background, search a small 16px spiral for nearest foreground pixel
  const isPixelBg = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    if (data[i + 3] < 20) return true;
    return colorDistanceSq(data[i], data[i + 1], data[i + 2], bg[0], bg[1], bg[2]) <= bgTolSq;
  };

  if (isPixelBg(sx, sy)) {
    let found = false;
    for (let rad = 2; rad <= 18 && !found; rad += 2) {
      for (let dy = -rad; dy <= rad && !found; dy += 2) {
        for (let dx = -rad; dx <= rad && !found; dx += 2) {
          const nx = sx + dx;
          const ny = sy + dy;
          if (nx >= 0 && nx < width && ny >= 0 && ny < height && !isPixelBg(nx, ny)) {
            sx = nx;
            sy = ny;
            found = true;
          }
        }
      }
    }
    if (!found) return null;
  }

  const sIdx = (sy * width + sx) * 4;
  let sr = data[sIdx];
  let sg = data[sIdx + 1];
  let sb = data[sIdx + 2];

  const runFloodFrom = (seedX: number, seedY: number, refR: number, refG: number, refB: number) => {
    const total = width * height;
    const visited = new Uint8Array(total);
    const mask = new Uint8Array(total);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;

    const startPos = seedY * width + seedX;
    visited[startPos] = 1;
    mask[startPos] = 1;
    queue[tail++] = startPos;

    const regionTolSq = Math.max(850, tolerance * tolerance * 3.4);
    let minX = seedX;
    let maxX = seedX;
    let minY = seedY;
    let maxY = seedY;
    let count = 0;

    while (head < tail) {
      const pos = queue[head++];
      count++;
      const px = pos % width;
      const py = (pos / width) | 0;

      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;

      const neighbors = [
        px > 0 ? pos - 1 : -1,
        px < width - 1 ? pos + 1 : -1,
        py > 0 ? pos - width : -1,
        py < height - 1 ? pos + width : -1,
      ];

      for (let i = 0; i < 4; i++) {
        const nPos = neighbors[i];
        if (nPos < 0 || visited[nPos] === 1) continue;
        visited[nPos] = 1;
        const nIdx = nPos * 4;
        if (data[nIdx + 3] < 20) continue;

        const distSeed = colorDistanceSq(data[nIdx], data[nIdx + 1], data[nIdx + 2], refR, refG, refB);
        if (distSeed <= regionTolSq) {
          mask[nPos] = 1;
          queue[tail++] = nPos;
        }
      }
    }

    return { mask, minX, maxX, minY, maxY, count };
  };

  let res = runFloodFrom(sx, sy, sr, sg, sb);

  // If user clicked directly on a small text stroke/icon inside a larger button/pill,
  // probe just outside the small glyph's bounding box for an enclosing non-background UI surface.
  const initW = res.maxX - res.minX + 1;
  const initH = res.maxY - res.minY + 1;
  if (initW <= 44 && initH <= 44 && res.count < 1100) {
    const probePoints = [
      { x: Math.min(width - 1, res.maxX + 6), y: sy },
      { x: Math.max(0, res.minX - 6), y: sy },
      { x: sx, y: Math.min(height - 1, res.maxY + 6) },
      { x: sx, y: Math.max(0, res.minY - 6) },
    ];
    for (const pt of probePoints) {
      if (isPixelBg(pt.x, pt.y)) continue;
      const pIdx = (pt.y * width + pt.x) * 4;
      const candidate = runFloodFrom(
        pt.x,
        pt.y,
        data[pIdx],
        data[pIdx + 1],
        data[pIdx + 2]
      );
      if (candidate.count > res.count * 2.5) {
        sx = pt.x;
        sy = pt.y;
        sr = data[pIdx];
        sg = data[pIdx + 1];
        sb = data[pIdx + 2];
        res = candidate;
        break;
      }
    }
  }

  const pad = 4;
  const bx = Math.max(0, res.minX - pad);
  const by = Math.max(0, res.minY - pad);
  const bw = Math.min(width - bx, res.maxX - res.minX + 1 + pad * 2);
  const bh = Math.min(height - by, res.maxY - res.minY + 1 + pad * 2);

  // Extract submask for classification
  const subMask = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      subMask[y * bw + x] = res.mask[(by + y) * width + (bx + x)];
    }
  }

  const geo = classifyGeometry(subMask, bw, bh);

  return {
    bbox: { x: bx, y: by, width: bw, height: bh },
    shape: geo.shape,
    category: geo.category,
    area: geo.area,
    circularity: geo.circularity,
    fillRatio: geo.fillRatio,
    seedPoint: { x: sx - bx, y: sy - by },
    bgColor: bg,
  };
}

/**
 * Deterministic local connected-component scanner to auto-detect separated shapes,
 * objects, and UI panels without requiring an external call.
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

  const bg = estimateBackgroundColor(data, width, height);
  const tolSq = tolerance * tolerance * 3;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const regions: DetectedRegion[] = [];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const startPos = y * width + x;
      if (visited[startPos] === 1) continue;
      visited[startPos] = 1;

      const idx = startPos * 4;
      if (data[idx + 3] < 20) continue;
      if (colorDistanceSq(data[idx], data[idx + 1], data[idx + 2], bg[0], bg[1], bg[2]) <= tolSq) {
        continue;
      }

      let head = 0;
      let tail = 0;
      queue[tail++] = startPos;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      const componentPixels: number[] = [];

      while (head < tail) {
        const pos = queue[head++];
        componentPixels.push(pos);
        const px = pos % width;
        const py = (pos / width) | 0;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;

        const neighbors = [
          px > 0 ? pos - 1 : -1,
          px < width - 1 ? pos + 1 : -1,
          py > 0 ? pos - width : -1,
          py < height - 1 ? pos + width : -1,
        ];

        for (let i = 0; i < 4; i++) {
          const nPos = neighbors[i];
          if (nPos < 0 || visited[nPos] === 1) continue;
          visited[nPos] = 1;
          const nIdx = nPos * 4;
          if (data[nIdx + 3] < 20) continue;
          if (
            colorDistanceSq(data[nIdx], data[nIdx + 1], data[nIdx + 2], bg[0], bg[1], bg[2]) > tolSq
          ) {
            queue[tail++] = nPos;
          }
        }
      }

      if (componentPixels.length < minArea) continue;

      const pad = 4;
      const bx = Math.max(0, minX - pad);
      const by = Math.max(0, minY - pad);
      const bw = Math.min(width - bx, maxX - minX + 1 + pad * 2);
      const bh = Math.min(height - by, maxY - minY + 1 + pad * 2);

      const subMask = new Uint8Array(bw * bh);
      for (const p of componentPixels) {
        const px = p % width;
        const py = (p / width) | 0;
        subMask[(py - by) * bw + (px - bx)] = 1;
      }

      const geo = classifyGeometry(subMask, bw, bh);
      regions.push({
        bbox: { x: bx, y: by, width: bw, height: bh },
        shape: geo.shape,
        category: geo.category,
        area: geo.area,
        circularity: geo.circularity,
        fillRatio: geo.fillRatio,
        bgColor: bg,
      });
    }
  }

  return regions;
}
