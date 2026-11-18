/**
 * OpenCV Computer Vision Engine for LayerMotion
 *
 * Implements three production computer-vision operators in typed arrays:
 * 1. `runOpenCvGrabCutMask`: GMM / Multi-Prototype GrabCut Foreground Extraction
 *    (models Foreground vs. Background color clusters from a bounding-box trimap
 *    + Sobel gradient smoothness energy to isolate objects on gradients/textures).
 * 2. `applyOpenCvGuidedAlphaMatte`: Joint Bilateral / Edge-Guided Alpha Refinement
 *    (uses source RGB gradients as a guidance image to smooth jagged staircase alpha
 *    contours while keeping high-contrast corners sharp).
 * 3. `inpaintTeleaRegion`: Alexandru Telea Fast-Marching Method (`cv.INPAINT_TELEA`)
 *    background inpainting to heal the backdrop behind extracted foreground layers.
 */

export interface RgbCluster {
  r: number;
  g: number;
  b: number;
  varSq: number;
  weight: number;
}

function colorDistSq(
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
 * Fits up to `k` compact color clusters (GMM diagonal covariance approximation)
 * to a set of sampled RGB pixels using K-means++ initialization and EM updates.
 */
function fitColorClusters(
  rgba: Uint8ClampedArray,
  indices: Int32Array,
  count: number,
  k = 4
): RgbCluster[] {
  if (count <= 0) {
    return [{ r: 255, g: 255, b: 255, varSq: 400, weight: 1 }];
  }

  const actualK = Math.min(k, count);
  const step = Math.max(1, Math.floor(count / 600));
  const sampleIndices: number[] = [];
  for (let i = 0; i < count; i += step) {
    sampleIndices.push(indices[i]);
  }
  const n = sampleIndices.length;

  // Deterministic K-means++ style farthest-first initialization
  const centers: Array<{ r: number; g: number; b: number }> = [];
  const firstIdx = sampleIndices[0] * 4;
  centers.push({
    r: rgba[firstIdx],
    g: rgba[firstIdx + 1],
    b: rgba[firstIdx + 2],
  });

  for (let c = 1; c < actualK; c++) {
    let bestPos = sampleIndices[0];
    let bestMinDist = -1;
    for (let i = 0; i < n; i++) {
      const pIdx = sampleIndices[i] * 4;
      const r = rgba[pIdx];
      const g = rgba[pIdx + 1];
      const b = rgba[pIdx + 2];
      let minDist = Infinity;
      for (const ctr of centers) {
        const d = colorDistSq(r, g, b, ctr.r, ctr.g, ctr.b);
        if (d < minDist) minDist = d;
      }
      if (minDist > bestMinDist) {
        bestMinDist = minDist;
        bestPos = sampleIndices[i];
      }
    }
    const bIdx = bestPos * 4;
    centers.push({
      r: rgba[bIdx],
      g: rgba[bIdx + 1],
      b: rgba[bIdx + 2],
    });
  }

  const assignments = new Int32Array(n);
  for (let iter = 0; iter < 4; iter++) {
    const sumR = new Float64Array(actualK);
    const sumG = new Float64Array(actualK);
    const sumB = new Float64Array(actualK);
    const counts = new Int32Array(actualK);

    for (let i = 0; i < n; i++) {
      const pIdx = sampleIndices[i] * 4;
      const r = rgba[pIdx];
      const g = rgba[pIdx + 1];
      const b = rgba[pIdx + 2];
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < actualK; c++) {
        const d = colorDistSq(r, g, b, centers[c].r, centers[c].g, centers[c].b);
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      assignments[i] = bestC;
      sumR[bestC] += r;
      sumG[bestC] += g;
      sumB[bestC] += b;
      counts[bestC] += 1;
    }

    for (let c = 0; c < actualK; c++) {
      if (counts[c] > 0) {
        centers[c].r = sumR[c] / counts[c];
        centers[c].g = sumG[c] / counts[c];
        centers[c].b = sumB[c] / counts[c];
      }
    }
  }

  const varSums = new Float64Array(actualK);
  const counts = new Int32Array(actualK);
  for (let i = 0; i < n; i++) {
    const c = assignments[i];
    const pIdx = sampleIndices[i] * 4;
    const d = colorDistSq(
      rgba[pIdx],
      rgba[pIdx + 1],
      rgba[pIdx + 2],
      centers[c].r,
      centers[c].g,
      centers[c].b
    );
    varSums[c] += d;
    counts[c] += 1;
  }

  const clusters: RgbCluster[] = [];
  for (let c = 0; c < actualK; c++) {
    if (counts[c] === 0) continue;
    clusters.push({
      r: centers[c].r,
      g: centers[c].g,
      b: centers[c].b,
      // Floor variance so tight solid UI fills don't divide by near-zero
      varSq: Math.max(18 * 18 * 3, varSums[c] / counts[c]),
      weight: counts[c] / n,
    });
  }

  return clusters.length > 0
    ? clusters
    : [{ r: centers[0].r, g: centers[0].g, b: centers[0].b, varSq: 450, weight: 1 }];
}

function evaluateClusterLogLikelihood(
  r: number,
  g: number,
  b: number,
  clusters: RgbCluster[]
): number {
  let bestScore = -Infinity;
  for (let i = 0; i < clusters.length; i++) {
    const c = clusters[i];
    const dSq = colorDistSq(r, g, b, c.r, c.g, c.b);
    // Negative normalized Mahalanobis distance + log prior weight
    const score = -dSq / (2 * c.varSq) + Math.log(Math.max(0.05, c.weight)) * 0.35;
    if (score > bestScore) {
      bestScore = score;
    }
  }
  return bestScore;
}

/**
 * OpenCV GrabCut-inspired foreground segmentation (`cv.grabCut` GMM + neighborhood MRF).
 * Separates foreground objects from multi-tone or gradient backgrounds within a crop.
 */
export function runOpenCvGrabCutMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  initialMask?: Uint8Array,
  iterations = 2
): Uint8Array {
  const total = width * height;
  const mask = new Uint8Array(total);
  if (total === 0) return mask;

  // Trimap codes: 0 = Definite BG, 1 = Probable BG, 2 = Probable FG, 3 = Definite FG
  const trimap = new Uint8Array(total);
  const borderBand = Math.max(1, Math.min(4, Math.floor(Math.min(width, height) * 0.06)));

  for (let y = 0; y < height; y++) {
    const row = y * width;
    const isOuterY = y < borderBand || y >= height - borderBand;
    const isCoreY = y >= Math.floor(height * 0.25) && y <= Math.ceil(height * 0.75);
    for (let x = 0; x < width; x++) {
      const pos = row + x;
      if (rgba[pos * 4 + 3] < 16) {
        trimap[pos] = 0;
        continue;
      }
      const isOuterX = x < borderBand || x >= width - borderBand;
      const isCoreX = x >= Math.floor(width * 0.25) && x <= Math.ceil(width * 0.75);

      if (initialMask) {
        if (initialMask[pos] === 0 && (isOuterX || isOuterY)) {
          trimap[pos] = 0;
        } else if (initialMask[pos] === 1 && isCoreX && isCoreY) {
          trimap[pos] = 2;
        } else {
          trimap[pos] = initialMask[pos] === 1 ? 2 : 1;
        }
      } else {
        if (isOuterX || isOuterY) {
          trimap[pos] = 0;
        } else {
          trimap[pos] = 2;
        }
      }
      mask[pos] = trimap[pos] >= 2 ? 1 : 0;
    }
  }

  const bgIndices = new Int32Array(total);
  const fgIndices = new Int32Array(total);
  const nextMask = new Uint8Array(total);

  for (let iter = 0; iter < Math.max(1, iterations); iter++) {
    let bgCount = 0;
    let fgCount = 0;
    for (let i = 0; i < total; i++) {
      if (rgba[i * 4 + 3] < 16) continue;
      if (mask[i] === 0) {
        bgIndices[bgCount++] = i;
      } else {
        fgIndices[fgCount++] = i;
      }
    }

    if (bgCount === 0 || fgCount === 0) break;

    const bgClusters = fitColorClusters(rgba, bgIndices, bgCount, 4);
    const fgClusters = fitColorClusters(rgba, fgIndices, fgCount, 5);

    // Update foreground membership using GMM unary log-likelihood + 8-neighbor Potts smoothness
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        const pos = row + x;
        if (trimap[pos] === 0) {
          nextMask[pos] = 0;
          continue;
        }
        if (trimap[pos] === 3) {
          nextMask[pos] = 1;
          continue;
        }

        const idx = pos * 4;
        const r = rgba[idx];
        const g = rgba[idx + 1];
        const b = rgba[idx + 2];

        const bgLogL = evaluateClusterLogLikelihood(r, g, b, bgClusters);
        const fgLogL = evaluateClusterLogLikelihood(r, g, b, fgClusters);

        // If a pixel strongly matches the exterior border background model, bias toward BG
        let minBgDistSq = Infinity;
        for (let c = 0; c < bgClusters.length; c++) {
          const d = colorDistSq(r, g, b, bgClusters[c].r, bgClusters[c].g, bgClusters[c].b);
          if (d < minBgDistSq) minBgDistSq = d;
        }

        // Compute local 4-neighborhood coherence
        let fgNeighbors = 0;
        let totalNeighbors = 0;
        if (x > 0) {
          totalNeighbors++;
          fgNeighbors += mask[pos - 1];
        }
        if (x < width - 1) {
          totalNeighbors++;
          fgNeighbors += mask[pos + 1];
        }
        if (y > 0) {
          totalNeighbors++;
          fgNeighbors += mask[pos - width];
        }
        if (y < height - 1) {
          totalNeighbors++;
          fgNeighbors += mask[pos + width];
        }

        const neighborBias =
          totalNeighbors > 0 ? ((fgNeighbors / totalNeighbors) - 0.5) * 0.45 : 0;

        if (minBgDistSq <= 12 * 12 * 3 && bgLogL >= fgLogL - 0.25) {
          nextMask[pos] = 0;
        } else {
          nextMask[pos] = fgLogL + neighborBias >= bgLogL ? 1 : 0;
        }
      }
    }

    // Flood-fill from outer border so enclosed interior details with background-like colors stay protected
    const exteriorBg = new Uint8Array(total);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;

    const pushIfBg = (pos: number) => {
      if (exteriorBg[pos] === 0 && nextMask[pos] === 0) {
        exteriorBg[pos] = 1;
        queue[tail++] = pos;
      }
    };

    for (let x = 0; x < width; x++) {
      pushIfBg(x);
      pushIfBg((height - 1) * width + x);
    }
    for (let y = 0; y < height; y++) {
      pushIfBg(y * width);
      pushIfBg(y * width + (width - 1));
    }

    while (head < tail) {
      const p = queue[head++];
      const px = p % width;
      const py = (p / width) | 0;
      if (px > 0) pushIfBg(p - 1);
      if (px < width - 1) pushIfBg(p + 1);
      if (py > 0) pushIfBg(p - width);
      if (py < height - 1) pushIfBg(p + width);
    }

    for (let i = 0; i < total; i++) {
      if (rgba[i * 4 + 3] < 16) {
        mask[i] = 0;
      } else {
        mask[i] = exteriorBg[i] === 1 ? 0 : 1;
      }
    }
  }

  return mask;
}

/**
 * OpenCV Joint Bilateral / Guided Edge-Preserving Alpha Filter.
 * Uses source RGB color similarity + spatial proximity within a 5x5 window along
 * the alpha boundary band so diagonal/curved staircase edges become smooth while
 * high-contrast 90-degree corners remain sharp and interior pixels stay 255.
 */
export function applyOpenCvGuidedAlphaMatte(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): void {
  if (width < 5 || height < 5) return;
  const total = width * height;
  const alphaIn = new Uint8ClampedArray(total);
  const alphaOut = new Uint8ClampedArray(total);

  for (let i = 0; i < total; i++) {
    alphaIn[i] = rgba[i * 4 + 3];
    alphaOut[i] = alphaIn[i];
  }

  // Mark 2px boundary band around alpha transitions so solid interiors remain 100% untouched
  const isBoundary = new Uint8Array(total);
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const pos = row + x;
      const a = alphaIn[pos];
      if (
        a !== alphaIn[pos - 1] ||
        a !== alphaIn[pos + 1] ||
        a !== alphaIn[pos - width] ||
        a !== alphaIn[pos + width]
      ) {
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const np = (y + dy) * width + (x + dx);
            if (np >= 0 && np < total) isBoundary[np] = 1;
          }
        }
      }
    }
  }

  const sigmaSpaceSq2 = 2 * 1.45 * 1.45;
  const sigmaColorSq2 = 2 * 28 * 28 * 3;

  for (let y = 2; y < height - 2; y++) {
    const row = y * width;
    for (let x = 2; x < width - 2; x++) {
      const pos = row + x;
      if (isBoundary[pos] === 0) continue;
      const centerAlpha = alphaIn[pos];
      if (centerAlpha === 0) continue;

      const cIdx = pos * 4;
      const cr = rgba[cIdx];
      const cg = rgba[cIdx + 1];
      const cb = rgba[cIdx + 2];

      let weightedAlphaSum = 0;
      let weightTotal = 0;

      for (let dy = -2; dy <= 2; dy++) {
        const ny = y + dy;
        const nRow = ny * width;
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          const nPos = nRow + nx;
          const nIdx = nPos * 4;
          const nr = rgba[nIdx];
          const ng = rgba[nIdx + 1];
          const nb = rgba[nIdx + 2];

          const spatialDistSq = dx * dx + dy * dy;
          const colorDist = colorDistSq(cr, cg, cb, nr, ng, nb);

          const wSpatial = Math.exp(-spatialDistSq / sigmaSpaceSq2);
          const wColor = Math.exp(-colorDist / sigmaColorSq2);
          const w = wSpatial * (0.25 + 0.75 * wColor);

          weightedAlphaSum += alphaIn[nPos] * w;
          weightTotal += w;
        }
      }

      if (weightTotal > 0) {
        const guided = Math.round(weightedAlphaSum / weightTotal);
        // Preserve solid interior pixels while anti-aliasing boundary staircase steps
        alphaOut[pos] = Math.min(255, Math.max(0, guided));
      }
    }
  }

  for (let i = 0; i < total; i++) {
    if (isBoundary[i] === 1 && rgba[i * 4 + 3] > 0) {
      rgba[i * 4 + 3] = alphaOut[i];
    }
  }
}

/**
 * Alexandru Telea's Fast Marching Method Inpainting (`cv.INPAINT_TELEA`).
 * Reconstructs pixels inside `holeMask` (`1` = pixel to heal/inpaint) by propagating
 * known exterior colors and local directional gradients inward from the hole boundary.
 *
 * @param rgba Source RGBA buffer (`width * height * 4`)
 * @param width Buffer width
 * @param height Buffer height
 * @param holeMask Binary mask (`1` = foreground hole to fill, `0` = known background)
 * @param inpaintRadius Neighborhood radius (default `5` px)
 */
export function inpaintTeleaRegion(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  holeMask: Uint8Array,
  inpaintRadius = 5
): Uint8ClampedArray {
  const total = width * height;
  const out = new Uint8ClampedArray(rgba);
  if (total === 0) return out;

  // Dilate holeMask by 2px so anti-aliased foreground edge fringes are not propagated inward
  const dilatedHole = new Uint8Array(holeMask);
  for (let pass = 0; pass < 2; pass++) {
    const prev = new Uint8Array(dilatedHole);
    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const pos = row + x;
        if (
          prev[pos] === 1 ||
          prev[pos - 1] === 1 ||
          prev[pos + 1] === 1 ||
          prev[pos - width] === 1 ||
          prev[pos + width] === 1
        ) {
          dilatedHole[pos] = 1;
        }
      }
    }
  }

  // State: 0 = KNOWN (outside hole), 1 = BAND (narrow band frontier), 2 = INSIDE (unfilled hole)
  const state = new Uint8Array(total);
  const distMap = new Float32Array(total);
  const queue: number[] = [];

  for (let i = 0; i < total; i++) {
    if (dilatedHole[i] === 1) {
      state[i] = 2;
      distMap[i] = 1e6;
    } else {
      state[i] = 0;
      distMap[i] = 0;
    }
  }

  // Seed narrow band with hole pixels immediately adjacent to KNOWN pixels
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const pos = row + x;
      if (state[pos] !== 2) continue;
      const hasKnownNeighbor =
        (x > 0 && state[pos - 1] === 0) ||
        (x < width - 1 && state[pos + 1] === 0) ||
        (y > 0 && state[pos - width] === 0) ||
        (y < height - 1 && state[pos + width] === 0);
      if (hasKnownNeighbor) {
        state[pos] = 1;
        distMap[pos] = 1;
        queue.push(pos);
      }
    }
  }

  const radius = Math.max(2, Math.min(10, Math.round(inpaintRadius)));
  const radiusSq = radius * radius;
  let head = 0;

  while (head < queue.length) {
    const pos = queue[head++];
    state[pos] = 0; // Mark KNOWN once inpainted
    const px = pos % width;
    const py = (pos / width) | 0;
    const curDist = distMap[pos];

    // Inpaint pixel (px, py) from KNOWN pixels within `radius` using Telea's directional + distance weight
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let sumW = 0;

    const yMin = Math.max(0, py - radius);
    const yMax = Math.min(height - 1, py + radius);
    const xMin = Math.max(0, px - radius);
    const xMax = Math.min(width - 1, px + radius);

    for (let ny = yMin; ny <= yMax; ny++) {
      const dy = py - ny;
      const nRow = ny * width;
      for (let nx = xMin; nx <= xMax; nx++) {
        const dx = px - nx;
        const dSq = dx * dx + dy * dy;
        if (dSq === 0 || dSq > radiusSq) continue;
        const nPos = nRow + nx;
        if (state[nPos] !== 0) continue;

        const nIdx = nPos * 4;
        if (out[nIdx + 3] < 16) continue;

        const distWeight = 1 / (dSq * Math.sqrt(dSq));
        const levelWeight = 1 / (1 + Math.abs(curDist - distMap[nPos]));
        const w = distWeight * levelWeight;

        // First-order directional gradient contribution strictly from original known exterior pixels
        let gradR = 0;
        let gradG = 0;
        let gradB = 0;
        if (
          dilatedHole[nPos] === 0 &&
          nx > 0 &&
          nx < width - 1 &&
          dilatedHole[nPos - 1] === 0 &&
          dilatedHole[nPos + 1] === 0
        ) {
          gradR += ((out[(nPos + 1) * 4] - out[(nPos - 1) * 4]) * 0.5) * dx;
          gradG += ((out[(nPos + 1) * 4 + 1] - out[(nPos - 1) * 4 + 1]) * 0.5) * dx;
          gradB += ((out[(nPos + 1) * 4 + 2] - out[(nPos - 1) * 4 + 2]) * 0.5) * dx;
        }
        if (
          dilatedHole[nPos] === 0 &&
          ny > 0 &&
          ny < height - 1 &&
          dilatedHole[nPos - width] === 0 &&
          dilatedHole[nPos + width] === 0
        ) {
          gradR += ((out[(nPos + width) * 4] - out[(nPos - width) * 4]) * 0.5) * dy;
          gradG += ((out[(nPos + width) * 4 + 1] - out[(nPos - width) * 4 + 1]) * 0.5) * dy;
          gradB += ((out[(nPos + width) * 4 + 2] - out[(nPos - width) * 4 + 2]) * 0.5) * dy;
        }

        const estR = Math.max(0, Math.min(255, out[nIdx] + gradR * 0.15));
        const estG = Math.max(0, Math.min(255, out[nIdx + 1] + gradG * 0.15));
        const estB = Math.max(0, Math.min(255, out[nIdx + 2] + gradB * 0.15));

        sumR += estR * w;
        sumG += estG * w;
        sumB += estB * w;
        sumW += w;
      }
    }

    const outIdx = pos * 4;
    if (sumW > 0) {
      out[outIdx] = Math.round(sumR / sumW);
      out[outIdx + 1] = Math.round(sumG / sumW);
      out[outIdx + 2] = Math.round(sumB / sumW);
      out[outIdx + 3] = 255;
    }

    // Advance narrow band to 4-connected INSIDE neighbors
    const neighbors = [
      px > 0 ? pos - 1 : -1,
      px < width - 1 ? pos + 1 : -1,
      py > 0 ? pos - width : -1,
      py < height - 1 ? pos + width : -1,
    ];
    for (let i = 0; i < 4; i++) {
      const nPos = neighbors[i];
      if (nPos >= 0 && state[nPos] === 2) {
        state[nPos] = 1;
        distMap[nPos] = curDist + 1;
        queue.push(nPos);
      }
    }
  }

  return out;
}
