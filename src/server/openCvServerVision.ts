import cvModule from '@techstark/opencv-js';
import type { LayerCategory, PixelBox, ShapeGeometry } from '../types/layers';
import {
  analyzeMaskShapeMetrics,
  classifyContourGeometry,
  formatShapeLayerLabel,
  snapMaskToTightBox,
  type SnappedMaskResult,
  type VisionCandidate,
} from '../utils/visionFusion';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cachedCvPromise: Promise<any> | null = null;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getOpenCv(): Promise<any> {
  if (!cachedCvPromise) {
    cachedCvPromise = (async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const mod = cvModule as any;
      if (mod?.Mat) return mod;
      const resolved = await mod;
      if (resolved?.Mat) return resolved;
      throw new Error('Failed to initialize OpenCV WASM module.');
    })();
  }
  return cachedCvPromise;
}

/**
 * Classifies a cropped binary foreground mask using real OpenCV 5 contours + convexHull + approxPolyDP
 * combined with corner-radius and radial-star peak metrics.
 */
export async function classifyMaskWithOpenCv(
  mask: Uint8Array,
  width: number,
  height: number,
  options?: { isChild?: boolean; totalCanvasArea?: number }
): Promise<{
  shape: ShapeGeometry;
  category: LayerCategory;
  name: string;
  hasRoundedCorners: boolean;
}> {
  const metrics = analyzeMaskShapeMetrics(mask, width, height);
  const fallbackPerimeter = 2 * (width + height);

  try {
    const cv = await getOpenCv();
    const bin = new cv.Mat(height, width, cv.CV_8UC1);
    const contours = new cv.MatVector();
    const hierarchy = new cv.Mat();
    try {
      const binData = bin.data;
      for (let i = 0; i < width * height; i++) {
        binData[i] = mask[i] > 0 ? 255 : 0;
      }
      cv.findContours(bin, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

      let bestIdx = -1;
      let bestArea = -1;
      for (let i = 0; i < contours.size(); i++) {
        const c = contours.get(i);
        try {
          const a = Math.abs(cv.contourArea(c, false));
          if (a > bestArea) {
            bestArea = a;
            bestIdx = i;
          }
        } finally {
          c.delete();
        }
      }

      if (bestIdx >= 0 && bestArea > 0) {
        const bestCnt = contours.get(bestIdx);
        const approx = new cv.Mat();
        const hull = new cv.Mat();
        try {
          const peri = Math.max(4, cv.arcLength(bestCnt, true));
          cv.approxPolyDP(bestCnt, approx, 0.02 * peri, true);
          cv.convexHull(bestCnt, hull, false, true);
          const hullArea = Math.abs(cv.contourArea(hull, false));
          const solidity =
            hullArea > 0
              ? Math.min(metrics.approximateSolidity, Math.min(1, bestArea / hullArea))
              : metrics.approximateSolidity;

          const geo = classifyContourGeometry({
            area: bestArea,
            perimeter: peri,
            width,
            height,
            vertices: approx.rows,
            isChild: options?.isChild,
            solidity,
            cornerFillRatio: metrics.cornerFillRatio,
            minEdgeContactRatio: metrics.minEdgeContactRatio,
            avgEdgeContactRatio: metrics.avgEdgeContactRatio,
            starPeaks: metrics.starPeaks,
            starPeakValleyRatio: metrics.starPeakValleyRatio,
          });
          return {
            shape: geo.shape,
            category: geo.category,
            name: formatShapeLayerLabel({
              shape: geo.shape,
              isChild: options?.isChild,
              width,
              height,
              totalArea: options?.totalCanvasArea,
            }),
            hasRoundedCorners: geo.hasRoundedCorners,
          };
        } finally {
          approx.delete();
          hull.delete();
          bestCnt.delete();
        }
      }
    } finally {
      bin.delete();
      contours.delete();
      hierarchy.delete();
    }
  } catch {
    // Fall back to pure-TS metrics classification below
  }

  const geo = classifyContourGeometry({
    area: metrics.area,
    perimeter: fallbackPerimeter,
    width,
    height,
    vertices: metrics.starPeaks >= 3 ? metrics.starPeaks : 8,
    isChild: options?.isChild,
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
    name: formatShapeLayerLabel({
      shape: geo.shape,
      isChild: options?.isChild,
      width,
      height,
      totalArea: options?.totalCanvasArea,
    }),
    hasRoundedCorners: geo.hasRoundedCorners,
  };
}

/**
 * Projects a binary mask from `(workW x workH)` sub-region `[rx, ry, rw, rh]`
 * onto full `(origW x origH)` pixel space and snaps tight bounds + RLE mask.
 */
function buildFullResSelectionFromWorkMask(
  workSubMask: Uint8Array,
  rw: number,
  rh: number,
  rx: number,
  ry: number,
  scaleX: number,
  scaleY: number,
  origW: number,
  origH: number
): SnappedMaskResult | null {
  const ox0 = Math.max(0, Math.floor(rx * scaleX));
  const oy0 = Math.max(0, Math.floor(ry * scaleY));
  const ox1 = Math.min(origW, Math.ceil((rx + rw) * scaleX));
  const oy1 = Math.min(origH, Math.ceil((ry + rh) * scaleY));
  const ow = Math.max(1, ox1 - ox0);
  const oh = Math.max(1, oy1 - oy0);

  const fullSub = new Uint8Array(ow * oh);
  for (let ly = 0; ly < oh; ly++) {
    const gy = oy0 + ly;
    const wy = Math.min(rh - 1, Math.max(0, Math.floor(gy / scaleY) - ry));
    const dstRow = ly * ow;
    const srcRow = wy * rw;
    for (let lx = 0; lx < ow; lx++) {
      const gx = ox0 + lx;
      const wx = Math.min(rw - 1, Math.max(0, Math.floor(gx / scaleX) - rx));
      if (workSubMask[srcRow + wx]) {
        fullSub[dstRow + lx] = 1;
      }
    }
  }

  return snapMaskToTightBox(fullSub, ow, oh, ox0, oy0);
}

/**
 * Multi-Scale Real OpenCV 5 Structural, UI, Shape & Typography Scanner.
 * Works on dark UIs, light UIs, gradients, and photos without assuming a flat image-border color.
 */
export async function detectOpenCvUiAndShapes(
  rgba: Uint8ClampedArray,
  origW: number,
  origH: number
): Promise<{
  candidates: VisionCandidate[];
  workW: number;
  workH: number;
}> {
  const cv = await getOpenCv();
  if (origW <= 0 || origH <= 0) {
    return { candidates: [], workW: 0, workH: 0 };
  }

  const MAX_WORK_DIM = 840;
  const maxDim = Math.max(origW, origH);
  const downScale = maxDim > MAX_WORK_DIM ? MAX_WORK_DIM / maxDim : 1;
  const workW = Math.max(1, Math.round(origW * downScale));
  const workH = Math.max(1, Math.round(origH * downScale));
  const scaleX = origW / workW;
  const scaleY = origH / workH;
  const workTotal = workW * workH;
  const origTotal = origW * origH;

  const srcRgba = new cv.Mat(origH, origW, cv.CV_8UC4);
  srcRgba.data.set(rgba);

  const workRgba = new cv.Mat();
  const rgb = new cv.Mat();
  const bilateral = new cv.Mat();
  const lab = new cv.Mat();
  const gray = new cv.Mat();
  const labPlanes = new cv.MatVector();
  const edgeL = new cv.Mat();
  const edgeA = new cv.Mat();
  const edgeB = new cv.Mat();
  const edgeCombined = new cv.Mat();
  const edgeClosed = new cv.Mat();
  const kernel3 = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3));
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();

  const textMask = new cv.Mat.zeros(workH, workW, cv.CV_8UC1);
  const threshDark = new cv.Mat();
  const threshLight = new cv.Mat();
  const glyphClosed = new cv.Mat();
  const textContours = new cv.MatVector();
  const textHierarchy = new cv.Mat();
  const horizKernel = cv.getStructuringElement(
    cv.MORPH_RECT,
    new cv.Size(Math.max(18, Math.round(workW * 0.032)), 2)
  );

  const candidates: VisionCandidate[] = [];

  try {
    if (workW !== origW || workH !== origH) {
      cv.resize(srcRgba, workRgba, new cv.Size(workW, workH), 0, 0, cv.INTER_AREA);
    } else {
      srcRgba.copyTo(workRgba);
    }

    cv.cvtColor(workRgba, rgb, cv.COLOR_RGBA2RGB);
    cv.cvtColor(rgb, gray, cv.COLOR_RGB2GRAY);
    cv.bilateralFilter(rgb, bilateral, 5, 34, 34);
    cv.cvtColor(bilateral, lab, cv.COLOR_RGB2Lab);
    cv.split(lab, labPlanes);

    const chanL = labPlanes.get(0);
    const chanA = labPlanes.get(1);
    const chanB = labPlanes.get(2);
    try {
      cv.Canny(chanL, edgeL, 20, 68);
      cv.Canny(chanA, edgeA, 14, 48);
      cv.Canny(chanB, edgeB, 14, 48);
    } finally {
      chanL.delete();
      chanA.delete();
      chanB.delete();
    }

    cv.bitwise_or(edgeL, edgeA, edgeCombined);
    cv.bitwise_or(edgeCombined, edgeB, edgeCombined);
    cv.morphologyEx(edgeCombined, edgeClosed, cv.MORPH_CLOSE, kernel3);

    // 1. Hierarchical Structural Contour Extraction (cards, pills, circles, stars, triangles, sharp/rounded rects/squares, icons, organic objects)
    cv.findContours(edgeClosed, contours, hierarchy, cv.RETR_TREE, cv.CHAIN_APPROX_SIMPLE);

    const minContourArea = Math.max(96, Math.round(workTotal * 0.00035));
    const maxContourArea = workTotal * 0.84;

    const parentInfo = new Array<{ area: number; width: number; height: number } | null>(contours.size()).fill(null);
    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i);
      try {
        const r = cv.boundingRect(c);
        parentInfo[i] = {
          area: Math.abs(cv.contourArea(c, false)),
          width: r.width,
          height: r.height,
        };
      } finally {
        c.delete();
      }
    }

    const hasRealContainedChild = (contourIdx: number, pArea: number, pW: number, pH: number): boolean => {
      let cIdx = hierarchy.intPtr(0, contourIdx)[2];
      while (cIdx >= 0) {
        const cInfo = parentInfo[cIdx];
        if (cInfo) {
          const isSameWall =
            Math.abs(pW - cInfo.width) <= Math.max(10, Math.round(pW * 0.08)) &&
            Math.abs(pH - cInfo.height) <= Math.max(10, Math.round(pH * 0.08));
          if (!isSameWall && cInfo.area >= minContourArea && cInfo.area <= pArea * 0.72) {
            return true;
          }
        }
        cIdx = hierarchy.intPtr(0, cIdx)[0];
      }
      return false;
    };

    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const approx = new cv.Mat();
      const hull = new cv.Mat();
      try {
        const rect = cv.boundingRect(cnt);
        if (rect.width < 12 || rect.height < 12) continue;
        if (rect.width >= workW * 0.96 && rect.height >= workH * 0.96) continue;

        const area = Math.abs(cv.contourArea(cnt, false));
        const peri = cv.arcLength(cnt, true);
        if (area < minContourArea || area > maxContourArea || peri < 26) continue;

        const hPtr = hierarchy.intPtr(0, i);
        const parentIdx = hPtr[3];
        const isChildRaw = parentIdx >= 0;
        let isChild = false;

        if (isChildRaw) {
          const pInfo = parentInfo[parentIdx];
          if (!pInfo) continue;
          // 1. Drop Canny inner-wall double-edge duplicates tracing the same shape/card perimeter
          const isCannyInnerWallDuplicate =
            Math.abs(pInfo.width - rect.width) <= Math.max(10, Math.round(rect.width * 0.08)) &&
            Math.abs(pInfo.height - rect.height) <= Math.max(10, Math.round(rect.height * 0.08));
          // 2. Keep genuine nested buttons, tiles, icons, stickers inside real UI cards; drop tiny holes in small shapes
          const parentIsRealContainer =
            pInfo.width >= 140 &&
            pInfo.height >= 100 &&
            pInfo.area >= workTotal * 0.025 &&
            area <= pInfo.area * 0.72;
          if (isCannyInnerWallDuplicate || !parentIsRealContainer) {
            continue;
          }
          isChild = true;
        }

        // Render filled contour inside rect onto binary sub-mask first so corner-radius + radial star metrics see true mask shape
        const maskCanvas = new cv.Mat.zeros(rect.height, rect.width, cv.CV_8UC1);
        const singleVec = new cv.MatVector();
        singleVec.push_back(cnt);
        try {
          cv.drawContours(
            maskCanvas,
            singleVec,
            0,
            new cv.Scalar(255),
            -1,
            cv.LINE_8,
            new cv.Mat(),
            0,
            new cv.Point(-rect.x, -rect.y)
          );
          const workSub = new Uint8Array(rect.width * rect.height);
          const rawMask = maskCanvas.data;
          let fgWork = 0;
          for (let p = 0; p < workSub.length; p++) {
            if (rawMask[p] > 0) {
              workSub[p] = 1;
              fgWork++;
            }
          }
          if (fgWork < 32) continue;

          cv.approxPolyDP(cnt, approx, 0.02 * peri, true);
          const vertices = approx.rows;
          cv.convexHull(cnt, hull, false, true);
          const hullArea = Math.abs(cv.contourArea(hull, false));
          const metrics = analyzeMaskShapeMetrics(workSub, rect.width, rect.height);
          const solidity =
            hullArea > 0
              ? Math.min(metrics.approximateSolidity, Math.min(1, area / hullArea))
              : metrics.approximateSolidity;

          const geo = classifyContourGeometry({
            area,
            perimeter: peri,
            width: rect.width,
            height: rect.height,
            vertices,
            isChild,
            solidity,
            cornerFillRatio: metrics.cornerFillRatio,
            minEdgeContactRatio: metrics.minEdgeContactRatio,
            avgEdgeContactRatio: metrics.avgEdgeContactRatio,
            starPeaks: metrics.starPeaks,
            starPeakValleyRatio: metrics.starPeakValleyRatio,
          });

          // Skip noisy unclosed slivers unless sizable or cleanly shaped
          if (geo.fillRatio < 0.16 && area < workTotal * 0.015) continue;

          const snapped = buildFullResSelectionFromWorkMask(
            workSub,
            rect.width,
            rect.height,
            rect.x,
            rect.y,
            scaleX,
            scaleY,
            origW,
            origH
          );
          if (!snapped) continue;

          const isCardContainer =
            !isChild &&
            snapped.bbox.width >= 140 &&
            snapped.bbox.height >= 100 &&
            snapped.bbox.width * snapped.bbox.height >= origTotal * 0.025 &&
            hasRealContainedChild(i, area, rect.width, rect.height);
          const hasChildren = isCardContainer;
          const isUiShape =
            geo.category === 'ui-element' ||
            geo.shape === 'pill' ||
            hasChildren;

          const isCrispShape =
            geo.shape === 'circle' ||
            geo.shape === 'star' ||
            geo.shape === 'triangle' ||
            geo.shape === 'polygon' ||
            geo.shape === 'pill' ||
            geo.shape === 'square' ||
            geo.shape === 'rounded-square' ||
            geo.shape === 'rectangle' ||
            geo.shape === 'rounded-rectangle';

          const confidence = Math.min(
            0.95,
            0.72 + (isCrispShape ? 0.16 : 0.06) + (isChild ? 0.04 : 0)
          );

          candidates.push({
            name: formatShapeLayerLabel({
              shape: geo.shape,
              isChild,
              hasChildren,
              width: snapped.bbox.width,
              height: snapped.bbox.height,
              totalArea: origTotal,
            }),
            category: geo.category,
            shape: geo.shape,
            bbox: snapped.bbox,
            confidence,
            source: isUiShape ? 'opencv-ui' : 'opencv-shape',
            selectionMask: snapped.selectionMask,
            isMultiColorObject: geo.category === 'object' || hasChildren,
            punchInteriorHoles: false,
            preserveEnclosedChildren: true,
          });
        } finally {
          singleVec.delete();
          maskCanvas.delete();
        }
      } finally {
        approx.delete();
        hull.delete();
        cnt.delete();
      }
    }

    // 2. Morphological Top-Hat & Black-Hat Typography Extraction (immune to dark/light card border halos)
    const strokeKernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(13, 13));
    const glyphBoxes: PixelBox[] = [];
    try {
      cv.morphologyEx(gray, threshLight, cv.MORPH_TOPHAT, strokeKernel);
      cv.morphologyEx(gray, threshDark, cv.MORPH_BLACKHAT, strokeKernel);
      cv.threshold(threshLight, threshLight, 40, 255, cv.THRESH_BINARY);
      cv.threshold(threshDark, threshDark, 40, 255, cv.THRESH_BINARY);

      const collectGlyphs = (binMat: typeof threshDark) => {
        const gContours = new cv.MatVector();
        const gHier = new cv.Mat();
        try {
          cv.findContours(binMat, gContours, gHier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
          for (let i = 0; i < gContours.size(); i++) {
            const gc = gContours.get(i);
            try {
              const r = cv.boundingRect(gc);
              const area = Math.abs(cv.contourArea(gc, false));
              const maxH = Math.max(30, Math.round(workH * 0.16));
              const maxW = Math.max(36, Math.round(workW * 0.16));
              const boxFill = area / Math.max(1, r.width * r.height);
              // Allow narrow vertical glyphs like 'I', 'l', '1' while filtering solid square blocks
              const isSolidLargeBlock = boxFill >= 0.9 && r.width > 12 && r.height > 12;
              if (
                r.height >= 7 &&
                r.height <= maxH &&
                r.width >= 2 &&
                r.width <= maxW &&
                area >= 10 &&
                !isSolidLargeBlock
              ) {
                glyphBoxes.push({ x: r.x, y: r.y, width: r.width, height: r.height });
                const single = new cv.MatVector();
                single.push_back(gc);
                try {
                  cv.drawContours(textMask, single, 0, new cv.Scalar(255), -1);
                } finally {
                  single.delete();
                }
              }
            } finally {
              gc.delete();
            }
          }
        } finally {
          gContours.delete();
          gHier.delete();
        }
      };

      collectGlyphs(threshDark);
      collectGlyphs(threshLight);
    } finally {
      strokeKernel.delete();
    }

    cv.morphologyEx(textMask, glyphClosed, cv.MORPH_CLOSE, horizKernel);
    cv.findContours(glyphClosed, textContours, textHierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    for (let i = 0; i < textContours.size(); i++) {
      const tc = textContours.get(i);
      try {
        const rect = cv.boundingRect(tc);
        const area = Math.abs(cv.contourArea(tc, false));
        if (
          rect.width < Math.max(32, rect.height * 1.25) ||
          rect.height < 11 ||
          rect.height > workH * 0.18 ||
          rect.width > workW * 0.78 ||
          area < 140
        ) {
          continue;
        }
        let glyphsInside = 0;
        for (const g of glyphBoxes) {
          if (
            g.x >= rect.x - 2 &&
            g.y >= rect.y - 2 &&
            g.x + g.width <= rect.x + rect.width + 2 &&
            g.y + g.height <= rect.y + rect.height + 2
          ) {
            glyphsInside++;
          }
        }
        if (glyphsInside < 3) continue;

        const sub = new Uint8Array(rect.width * rect.height);
        const rawText = textMask.data;
        let fg = 0;
        for (let y = 0; y < rect.height; y++) {
          const sRow = (rect.y + y) * workW + rect.x;
          const dRow = y * rect.width;
          for (let x = 0; x < rect.width; x++) {
            if (rawText[sRow + x] > 0) {
              sub[dRow + x] = 1;
              fg++;
            }
          }
        }
        if (fg < 48) continue;

        const snapped = buildFullResSelectionFromWorkMask(
          sub,
          rect.width,
          rect.height,
          rect.x,
          rect.y,
          scaleX,
          scaleY,
          origW,
          origH
        );
        if (!snapped) continue;

        candidates.push({
          name: 'Typography Block',
          category: 'ui-element',
          shape: 'text',
          bbox: snapped.bbox,
          confidence: 0.86,
          source: 'opencv-text',
          selectionMask: snapped.selectionMask,
          isMultiColorObject: true,
          punchInteriorHoles: true,
          preserveEnclosedChildren: false,
        });
      } finally {
        tc.delete();
      }
    }
  } finally {
    srcRgba.delete();
    workRgba.delete();
    rgb.delete();
    bilateral.delete();
    lab.delete();
    gray.delete();
    labPlanes.delete();
    edgeL.delete();
    edgeA.delete();
    edgeB.delete();
    edgeCombined.delete();
    edgeClosed.delete();
    kernel3.delete();
    contours.delete();
    hierarchy.delete();
    textMask.delete();
    threshDark.delete();
    threshLight.delete();
    glyphClosed.delete();
    textContours.delete();
    textHierarchy.delete();
    horizKernel.delete();
  }

  return { candidates, workW, workH };
}

/**
 * Runs real OpenCV 5 `cv.grabCut` inside a bounding box (with small exterior context)
 * to extract a crisp foreground segmentation mask without assuming a flat white backdrop.
 */
export async function runOpenCvBoxGrabCut(
  rgba: Uint8ClampedArray,
  origW: number,
  origH: number,
  bbox: PixelBox
): Promise<SnappedMaskResult | null> {
  const cv = await getOpenCv();
  const bx = Math.max(0, Math.min(origW - 1, Math.round(bbox.x)));
  const by = Math.max(0, Math.min(origH - 1, Math.round(bbox.y)));
  const bw = Math.max(4, Math.min(origW - bx, Math.round(bbox.width)));
  const bh = Math.max(4, Math.min(origH - by, Math.round(bbox.height)));

  const pad = Math.max(4, Math.min(20, Math.round(Math.min(bw, bh) * 0.08)));
  const px0 = Math.max(0, bx - pad);
  const py0 = Math.max(0, by - pad);
  const px1 = Math.min(origW, bx + bw + pad);
  const py1 = Math.min(origH, by + bh + pad);
  const pw = px1 - px0;
  const ph = py1 - py0;

  const MAX_PATCH = 420;
  const scale = Math.max(pw, ph) > MAX_PATCH ? MAX_PATCH / Math.max(pw, ph) : 1;
  const sw = Math.max(8, Math.round(pw * scale));
  const sh = Math.max(8, Math.round(ph * scale));

  // Extract patch RGBA
  const patchBuf = new Uint8ClampedArray(pw * ph * 4);
  for (let y = 0; y < ph; y++) {
    const srcStart = ((py0 + y) * origW + px0) * 4;
    patchBuf.set(rgba.subarray(srcStart, srcStart + pw * 4), y * pw * 4);
  }

  const patchRgba = new cv.Mat(ph, pw, cv.CV_8UC4);
  patchRgba.data.set(patchBuf);
  const resizedRgba = new cv.Mat();
  const rgb = new cv.Mat();
  const mask = new cv.Mat(sh, sw, cv.CV_8UC1);
  const bgdModel = new cv.Mat();
  const fgdModel = new cv.Mat();

  try {
    if (sw !== pw || sh !== ph) {
      cv.resize(patchRgba, resizedRgba, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA);
    } else {
      patchRgba.copyTo(resizedRgba);
    }
    cv.cvtColor(resizedRgba, rgb, cv.COLOR_RGBA2RGB);

    const relX0 = Math.round((bx - px0) * scale);
    const relY0 = Math.round((by - py0) * scale);
    const relX1 = Math.round((bx + bw - px0) * scale);
    const relY1 = Math.round((by + bh - py0) * scale);
    const rw = Math.max(2, relX1 - relX0);
    const rh = Math.max(2, relY1 - relY0);

    const maskData = mask.data;
    maskData.fill(cv.GC_BGD);

    for (let y = relY0; y < relY1 && y < sh; y++) {
      for (let x = relX0; x < relX1 && x < sw; x++) {
        const edgeDist = Math.min(x - relX0, relX1 - 1 - x, y - relY0, relY1 - 1 - y);
        const minSpan = Math.min(rw, rh);
        if (edgeDist <= Math.max(1, Math.floor(minSpan * 0.05))) {
          maskData[y * sw + x] = cv.GC_PR_BGD;
        } else if (edgeDist >= Math.max(3, Math.floor(minSpan * 0.24))) {
          maskData[y * sw + x] = cv.GC_FGD;
        } else {
          maskData[y * sw + x] = cv.GC_PR_FGD;
        }
      }
    }

    cv.grabCut(rgb, mask, new cv.Rect(0, 0, sw, sh), bgdModel, fgdModel, 3, cv.GC_INIT_WITH_MASK);

    // Project back into exact bbox (bw x bh)
    const boxMask = new Uint8Array(bw * bh);
    let fgCount = 0;
    for (let ly = 0; ly < bh; ly++) {
      const sy = Math.min(sh - 1, Math.max(0, Math.floor(((by + ly - py0) / ph) * sh)));
      const rowOff = ly * bw;
      for (let lx = 0; lx < bw; lx++) {
        const sx = Math.min(sw - 1, Math.max(0, Math.floor(((bx + lx - px0) / pw) * sw)));
        const val = maskData[sy * sw + sx];
        if (val === cv.GC_FGD || val === cv.GC_PR_FGD) {
          boxMask[rowOff + lx] = 1;
          fgCount++;
        }
      }
    }

    if (fgCount < Math.max(16, bw * bh * 0.04)) return null;
    return snapMaskToTightBox(boxMask, bw, bh, bx, by, true);
  } catch {
    return null;
  } finally {
    patchRgba.delete();
    resizedRgba.delete();
    rgb.delete();
    mask.delete();
    bgdModel.delete();
    fgdModel.delete();
  }
}
