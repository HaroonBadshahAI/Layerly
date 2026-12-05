import type { LayerCategory, ShapeGeometry } from '../types/layers';

export interface MaskShapeMetrics {
  area: number;
  fillRatio: number;
  aspect: number;
  topEdgeContactRatio: number;
  bottomEdgeContactRatio: number;
  leftEdgeContactRatio: number;
  rightEdgeContactRatio: number;
  minEdgeContactRatio: number;
  avgEdgeContactRatio: number;
  cornerFillRatio: number;
  starPeaks: number;
  starPeakValleyRatio: number;
  approximateSolidity: number;
}

interface Pt2D {
  x: number;
  y: number;
}

function cross2D(o: Pt2D, a: Pt2D, b: Pt2D): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function computeConvexHullArea(points: Pt2D[]): number {
  if (points.length < 3) return 0;
  const sorted = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  const lower: Pt2D[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Pt2D[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  if (hull.length < 3) return 0;
  let twiceArea = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    twiceArea += a.x * b.y - b.x * a.y;
  }
  return Math.abs(twiceArea) * 0.5;
}

/**
 * Pure deterministic geometric inspector over a binary foreground mask:
 * measures sharp vs rounded corner contact, corner-tip fill, radial star peaks/valleys,
 * and convex-hull solidity so stars, triangles, polygons, capsules/pills, circles,
 * sharp squares/rectangles, and rounded squares/rectangles separate cleanly.
 */
export function analyzeMaskShapeMetrics(
  mask: Uint8Array,
  width: number,
  height: number
): MaskShapeMetrics {
  const empty: MaskShapeMetrics = {
    area: 0,
    fillRatio: 0,
    aspect: 1,
    topEdgeContactRatio: 0,
    bottomEdgeContactRatio: 0,
    leftEdgeContactRatio: 0,
    rightEdgeContactRatio: 0,
    minEdgeContactRatio: 0,
    avgEdgeContactRatio: 0,
    cornerFillRatio: 0,
    starPeaks: 0,
    starPeakValleyRatio: 1,
    approximateSolidity: 1,
  };
  if (width <= 0 || height <= 0 || mask.length < width * height) return empty;

  let area = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let sumX = 0;
  let sumY = 0;

  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (mask[row + x] > 0) {
        area++;
        sumX += x;
        sumY += y;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (area === 0 || maxX < minX || maxY < minY) return empty;

  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const fillRatio = area / Math.max(1, bw * bh);
  const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
  const cx = sumX / area;
  const cy = sumY / area;

  const stripX = Math.max(1, Math.min(2, Math.floor(bw * 0.025)));
  const stripY = Math.max(1, Math.min(2, Math.floor(bh * 0.025)));

  let topHits = 0;
  let bottomHits = 0;
  for (let x = minX; x <= maxX; x++) {
    let hitT = false;
    for (let dy = 0; dy < stripY; dy++) {
      if (mask[(minY + dy) * width + x] > 0) {
        hitT = true;
        break;
      }
    }
    if (hitT) topHits++;

    let hitB = false;
    for (let dy = 0; dy < stripY; dy++) {
      if (mask[(maxY - dy) * width + x] > 0) {
        hitB = true;
        break;
      }
    }
    if (hitB) bottomHits++;
  }

  let leftHits = 0;
  let rightHits = 0;
  for (let y = minY; y <= maxY; y++) {
    const row = y * width;
    let hitL = false;
    for (let dx = 0; dx < stripX; dx++) {
      if (mask[row + minX + dx] > 0) {
        hitL = true;
        break;
      }
    }
    if (hitL) leftHits++;

    let hitR = false;
    for (let dx = 0; dx < stripX; dx++) {
      if (mask[row + maxX - dx] > 0) {
        hitR = true;
        break;
      }
    }
    if (hitR) rightHits++;
  }

  const topEdgeContactRatio = topHits / bw;
  const bottomEdgeContactRatio = bottomHits / bw;
  const leftEdgeContactRatio = leftHits / bh;
  const rightEdgeContactRatio = rightHits / bh;
  const minEdgeContactRatio = Math.min(
    topEdgeContactRatio,
    bottomEdgeContactRatio,
    leftEdgeContactRatio,
    rightEdgeContactRatio
  );
  const avgEdgeContactRatio =
    (topEdgeContactRatio + bottomEdgeContactRatio + leftEdgeContactRatio + rightEdgeContactRatio) / 4;

  const cSize = Math.max(2, Math.min(10, Math.round(Math.min(bw, bh) * 0.08)));
  let cornerFg = 0;
  let cornerTotal = 0;
  const cornerOrigins = [
    [minX, minY],
    [maxX - cSize + 1, minY],
    [minX, maxY - cSize + 1],
    [maxX - cSize + 1, maxY - cSize + 1],
  ];
  for (const [ox, oy] of cornerOrigins) {
    for (let dy = 0; dy < cSize; dy++) {
      const yy = Math.max(minY, Math.min(maxY, oy + dy));
      const row = yy * width;
      for (let dx = 0; dx < cSize; dx++) {
        const xx = Math.max(minX, Math.min(maxX, ox + dx));
        cornerTotal++;
        if (mask[row + xx] > 0) cornerFg++;
      }
    }
  }
  const cornerFillRatio = cornerTotal > 0 ? cornerFg / cornerTotal : 0;

  const hullSamples: Pt2D[] = [];
  const yStep = Math.max(1, Math.floor(bh / 140));
  for (let y = minY; y <= maxY; y += yStep) {
    const row = y * width;
    let firstX = -1;
    let lastX = -1;
    for (let x = minX; x <= maxX; x++) {
      if (mask[row + x] > 0) {
        if (firstX < 0) firstX = x;
        lastX = x;
      }
    }
    if (firstX >= 0) {
      hullSamples.push({ x: firstX, y });
      if (lastX !== firstX) hullSamples.push({ x: lastX, y });
    }
  }
  const hullArea = computeConvexHullArea(hullSamples);
  const approximateSolidity = hullArea > 0 ? Math.min(1, area / hullArea) : 1;

  const BINS = 72;
  const radBins = new Float64Array(BINS);
  const stepScan = Math.max(1, Math.floor(Math.min(bw, bh) / 140));
  for (let y = minY; y <= maxY; y += stepScan) {
    const row = y * width;
    for (let x = minX; x <= maxX; x += stepScan) {
      if (mask[row + x] <= 0) continue;
      const isEdge =
        x === minX ||
        x === maxX ||
        y === minY ||
        y === maxY ||
        mask[row + x - 1] === 0 ||
        mask[row + x + 1] === 0 ||
        mask[(y - 1) * width + x] === 0 ||
        mask[(y + 1) * width + x] === 0 ||
        stepScan > 1;
      if (!isEdge) continue;
      const dx = x - cx;
      const dy = y - cy;
      const r = Math.hypot(dx, dy);
      let ang = Math.atan2(dy, dx);
      if (ang < 0) ang += Math.PI * 2;
      const bin = Math.min(BINS - 1, Math.floor((ang / (Math.PI * 2)) * BINS));
      if (r > radBins[bin]) radBins[bin] = r;
    }
  }

  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < BINS; i++) {
      if (radBins[i] === 0) {
        const prev = radBins[(i - 1 + BINS) % BINS];
        const next = radBins[(i + 1) % BINS];
        if (prev > 0 && next > 0) radBins[i] = (prev + next) * 0.5;
        else if (prev > 0) radBins[i] = prev;
        else if (next > 0) radBins[i] = next;
      }
    }
  }

  const smooth = new Float64Array(BINS);
  let maxR = 0;
  let minR = Infinity;
  for (let i = 0; i < BINS; i++) {
    const p = radBins[(i - 1 + BINS) % BINS];
    const c = radBins[i];
    const n = radBins[(i + 1) % BINS];
    smooth[i] = p * 0.22 + c * 0.56 + n * 0.22;
    if (smooth[i] > maxR) maxR = smooth[i];
    if (smooth[i] > 0 && smooth[i] < minR) minR = smooth[i];
  }
  if (!Number.isFinite(minR) || minR <= 0) minR = maxR;

  let starPeaks = 0;
  let peakSum = 0;
  let valleySum = 0;
  let valleyCount = 0;
  const minPeakRatio = Math.max(0.14, ((maxR - minR) / Math.max(1, maxR)) * 0.35);

  for (let i = 0; i < BINS; i++) {
    const cur = smooth[i];
    const p1 = smooth[(i - 1 + BINS) % BINS];
    const p2 = smooth[(i - 2 + BINS) % BINS];
    const n1 = smooth[(i + 1) % BINS];
    const n2 = smooth[(i + 2) % BINS];
    if (cur >= p1 && cur > p2 && cur >= n1 && cur > n2 && cur - minR > maxR * minPeakRatio * 0.45) {
      starPeaks++;
      peakSum += cur;
    } else if (cur <= p1 && cur < p2 && cur <= n1 && cur < n2) {
      valleySum += cur;
      valleyCount++;
    }
  }

  const avgPeak = starPeaks > 0 ? peakSum / starPeaks : maxR;
  const avgValley = valleyCount > 0 ? valleySum / valleyCount : minR;
  const starPeakValleyRatio = avgValley > 0 ? avgPeak / avgValley : 1;

  return {
    area,
    fillRatio,
    aspect,
    topEdgeContactRatio,
    bottomEdgeContactRatio,
    leftEdgeContactRatio,
    rightEdgeContactRatio,
    minEdgeContactRatio,
    avgEdgeContactRatio,
    cornerFillRatio,
    starPeaks,
    starPeakValleyRatio,
    approximateSolidity,
  };
}

export function formatShapeLayerLabel(params: {
  shape: ShapeGeometry;
  isChild?: boolean;
  hasChildren?: boolean;
  width?: number;
  height?: number;
  totalArea?: number;
}): string {
  const { shape, isChild = false, hasChildren = false, width = 0, height = 0, totalArea = 0 } = params;
  const area = width * height;
  const hasRealCardDimensions =
    width >= 140 && height >= 100 && (totalArea <= 0 || area >= totalArea * 0.035);
  const hasRealCardChildren = hasChildren && hasRealCardDimensions;
  const isCardSizedContainer =
    hasRealCardChildren || (totalArea > 0 && area >= totalArea * 0.045 && width >= 140 && height >= 100);

  switch (shape) {
    case 'circle':
      return 'Circle Shape';
    case 'star':
      return isChild ? 'Star Sticker' : 'Star Shape';
    case 'triangle':
      return 'Triangle Shape';
    case 'polygon':
      return 'Polygon Shape';
    case 'pill':
      return 'Capsule Pill Button';
    case 'text':
      return 'Typography Block';
    case 'icon':
      return isChild ? 'UI Icon / Sticker' : 'Icon / Sticker';
    case 'square':
      if (hasRealCardChildren && !isChild) return 'UI Card (Sharp)';
      return isChild && width <= 112 ? 'UI Tile (Sharp)' : 'Square (Sharp)';
    case 'rounded-square':
      if (hasRealCardChildren && !isChild) return 'UI Card (Rounded)';
      return isChild && width <= 112 ? 'UI Tile (Rounded)' : 'Rounded Square';
    case 'rectangle':
      if (isCardSizedContainer && !isChild) return 'UI Card (Sharp)';
      return isChild ? 'UI Panel (Sharp)' : 'Rectangle (Sharp)';
    case 'rounded-rectangle':
      if (isCardSizedContainer && !isChild) return 'UI Card (Rounded)';
      return isChild ? 'UI Panel (Rounded)' : 'Rounded Rectangle';
    case 'organic':
    default:
      return isChild ? 'UI Element' : 'Graphic Object';
  }
}

export function classifyContourGeometry(params: {
  area: number;
  perimeter: number;
  width: number;
  height: number;
  vertices: number;
  isChild?: boolean;
  isWordLine?: boolean;
  solidity?: number;
  cornerFillRatio?: number;
  minEdgeContactRatio?: number;
  avgEdgeContactRatio?: number;
  starPeaks?: number;
  starPeakValleyRatio?: number;
}): {
  shape: ShapeGeometry;
  category: LayerCategory;
  fillRatio: number;
  circularity: number;
  hasRoundedCorners: boolean;
} {
  const {
    area,
    perimeter,
    width,
    height,
    vertices,
    isChild = false,
    isWordLine = false,
    solidity = 0.96,
    cornerFillRatio,
    minEdgeContactRatio,
    avgEdgeContactRatio,
    starPeaks = 0,
    starPeakValleyRatio = 1,
  } = params;
  const w = Math.max(1, width);
  const h = Math.max(1, height);
  const fillRatio = area / (w * h);
  const aspect = Math.max(w, h) / Math.min(w, h);
  const circularity = perimeter > 0 ? (4 * Math.PI * area) / (perimeter * perimeter) : 0;

  if (isWordLine) {
    return { shape: 'text', category: 'ui-element', fillRatio, circularity, hasRoundedCorners: false };
  }

  // 1. Star shapes (4, 5, 6, 8 points)
  if (
    aspect <= 1.65 &&
    solidity < 0.83 &&
    starPeaks >= 4 &&
    starPeakValleyRatio >= 1.24 &&
    fillRatio >= 0.22 &&
    fillRatio <= 0.72
  ) {
    return { shape: 'star', category: 'shape', fillRatio, circularity, hasRoundedCorners: false };
  }

  // 2. Triangles
  if (
    aspect <= 1.75 &&
    ((vertices === 3 && solidity >= 0.76 && fillRatio >= 0.30 && fillRatio <= 0.68) ||
      (starPeaks === 3 && solidity >= 0.82 && fillRatio >= 0.35 && fillRatio <= 0.65 && circularity < 0.78))
  ) {
    return { shape: 'triangle', category: 'shape', fillRatio, circularity, hasRoundedCorners: false };
  }

  // 3. Polygons (pentagon, hexagon, heptagon, diamond) checked before circle since regular hexagon circularity is ~0.907
  if (
    aspect < 1.48 &&
    solidity >= 0.85 &&
    ((vertices >= 5 &&
      vertices <= 7 &&
      circularity >= 0.64 &&
      circularity < 0.94 &&
      fillRatio >= 0.56 &&
      fillRatio <= 0.87) ||
      (vertices === 4 && fillRatio >= 0.40 && fillRatio <= 0.64 && (cornerFillRatio ?? 0) < 0.35))
  ) {
    return { shape: 'polygon', category: 'shape', fillRatio, circularity, hasRoundedCorners: false };
  }

  // 4. Circles & near-circular badges
  if (
    aspect <= 1.24 &&
    circularity >= 0.78 &&
    solidity >= 0.88 &&
    fillRatio >= 0.62 &&
    fillRatio <= 0.855
  ) {
    return { shape: 'circle', category: 'shape', fillRatio, circularity, hasRoundedCorners: true };
  }

  // 5. Capsules & Pills: elongated with semicircular endcaps (short-side edge contact <= 0.56; wide pills reach fillRatio ~0.96)
  const hasCapsuleEndcaps =
    minEdgeContactRatio !== undefined
      ? minEdgeContactRatio <= 0.56 && (avgEdgeContactRatio ?? 0.5) < 0.82
      : vertices >= 5 && fillRatio <= 0.91;
  if (
    aspect >= 1.48 &&
    solidity >= 0.88 &&
    fillRatio >= 0.68 &&
    fillRatio <= 0.975 &&
    hasCapsuleEndcaps
  ) {
    return { shape: 'pill', category: 'ui-element', fillRatio, circularity, hasRoundedCorners: true };
  }

  // 6. Sharp vs Rounded Squares & Rectangles
  if (solidity >= 0.85 && fillRatio >= 0.76 && (vertices <= 12 || fillRatio >= 0.88)) {
    const isSharp =
      cornerFillRatio !== undefined && minEdgeContactRatio !== undefined
        ? cornerFillRatio >= 0.86 && minEdgeContactRatio >= 0.85
        : vertices <= 5 && fillRatio >= 0.94;

    if (aspect <= 1.22) {
      return {
        shape: isSharp ? 'square' : 'rounded-square',
        category: isChild ? 'ui-element' : 'shape',
        fillRatio,
        circularity,
        hasRoundedCorners: !isSharp,
      };
    }

    return {
      shape: isSharp ? 'rectangle' : 'rounded-rectangle',
      category: isChild ? 'ui-element' : 'shape',
      fillRatio,
      circularity,
      hasRoundedCorners: !isSharp,
    };
  }

  // 7. Small Icons / Stickers
  if (w <= 112 && h <= 112 && area < 9500) {
    return { shape: 'icon', category: 'ui-element', fillRatio, circularity, hasRoundedCorners: false };
  }

  // 8. Complex Organic Shapes / Physical Objects
  return {
    shape: 'organic',
    category: isChild ? 'ui-element' : 'object',
    fillRatio,
    circularity,
    hasRoundedCorners: false,
  };
}
