import JSZip from 'jszip';
import type {
  CleanupOptions,
  CodeSceneSpec,
  CompositionConfig,
  ExtractedLayer,
  LayerMaskRegion,
  MotionStyleTheme,
  NormalizedBox,
  PixelBox,
} from '../types/layers';
import {
  applyTransparentCleanup,
  buildExternalIntruderMaskForBox,
  buildRagObjectMaskAtPoints,
  classifyGeometry,
  colorDistanceSq,
  estimateBackgroundColor,
  type RagSegmentationResult,
  runObjectRagSegmentation,
  scanConnectedComponents,
  smartSelectAtPoint,
} from './segmentation';
import { analyzeLayersToCodeSpec } from './imageToCode';
import { generateRemotionCode, sanitizeLayerFilename } from './remotionCodegen';
import { buildBatchZipPlan, type BatchZipOrganization } from './batchExport';
import { readJsHeapMemoryMb, type ExportStageDetail } from './videoExportHelpers';
import {
  applyLayerMasksToRgba,
  computeBrushEdgeMap,
  createMaskRegionFromSubMask,
  decodeMaskRegionIntoBox,
} from './layerMasks';
import { inpaintTeleaRegion } from './openCvEngine';

export interface LoadedSourceCanvas {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  imageData: ImageData;
  width: number;
  height: number;
  bgColor: [number, number, number];
}

const sourceEdgeMapCache = new WeakMap<LoadedSourceCanvas, Uint16Array>();
const sourceRagCache = new WeakMap<LoadedSourceCanvas, RagSegmentationResult>();

export function getSourceEdgeMap(source: LoadedSourceCanvas): Uint16Array {
  let cached = sourceEdgeMapCache.get(source);
  if (!cached) {
    cached = computeBrushEdgeMap(source.imageData.data, source.width, source.height);
    sourceEdgeMapCache.set(source, cached);
  }
  return cached;
}

export function getSourceRagSegmentation(source: LoadedSourceCanvas): RagSegmentationResult {
  let cached = sourceRagCache.get(source);
  if (!cached) {
    cached = runObjectRagSegmentation(source.imageData.data, source.width, source.height, 36);
    sourceRagCache.set(source, cached);
  }
  return cached;
}

export function computeSmartBrushRagGuideMask(
  source: LoadedSourceCanvas,
  points: Array<{ x: number; y: number }>
): Uint8Array | null {
  const rag = getSourceRagSegmentation(source);
  const edgeMap = getSourceEdgeMap(source);
  return buildRagObjectMaskAtPoints(
    rag,
    source.imageData.data,
    edgeMap,
    source.width,
    source.height,
    points
  );
}

export async function loadImageToCanvas(url: string): Promise<LoadedSourceCanvas> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        reject(new Error('Could not initialize 2D canvas context.'));
        return;
      }
      ctx.drawImage(img, 0, 0);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const bgColor = estimateBackgroundColor(imageData.data, canvas.width, canvas.height);
      resolve({
        canvas,
        ctx,
        imageData,
        width: canvas.width,
        height: canvas.height,
        bgColor,
      });
    };
    img.onerror = () => reject(new Error(`Failed to load source image: ${url}`));
    img.src = url;
  });
}

export function normalizedBoxToPixelBox(
  box: NormalizedBox,
  width: number,
  height: number
): PixelBox {
  const xmin = Math.max(0, Math.min(999, box.xmin));
  const ymin = Math.max(0, Math.min(999, box.ymin));
  const xmax = Math.max(xmin + 1, Math.min(1000, box.xmax));
  const ymax = Math.max(ymin + 1, Math.min(1000, box.ymax));

  const x = Math.round((xmin / 1000) * width);
  const y = Math.round((ymin / 1000) * height);
  const w = Math.max(8, Math.round(((xmax - xmin) / 1000) * width));
  const h = Math.max(8, Math.round(((ymax - ymin) / 1000) * height));

  return {
    x: Math.min(width - 8, x),
    y: Math.min(height - 8, y),
    width: Math.min(width - Math.min(width - 8, x), w),
    height: Math.min(height - Math.min(height - 8, y), h),
  };
}

export type LayerMaskSet = Pick<
  ExtractedLayer,
  'isParentBase' | 'selectionMask' | 'erasedMask' | 'restoredMask' | 'inpaintMask'
>;

export function renderLayerRgbaBuffer(
  source: LoadedSourceCanvas,
  bbox: PixelBox,
  cleanup: CleanupOptions,
  masks?: LayerMaskSet
): { rgba: Uint8ClampedArray; width: number; height: number; dataUrl: string } {
  const x = Math.max(0, Math.min(source.width - 1, Math.round(bbox.x)));
  const y = Math.max(0, Math.min(source.height - 1, Math.round(bbox.y)));
  const w = Math.max(1, Math.min(source.width - x, Math.round(bbox.width)));
  const h = Math.max(1, Math.min(source.height - y, Math.round(bbox.height)));

  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = w;
  cropCanvas.height = h;
  const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });
  if (!cropCtx) {
    return { rgba: new Uint8ClampedArray(w * h * 4), width: w, height: h, dataUrl: '' };
  }

  let rawCropData: Uint8ClampedArray;
  if (masks?.inpaintMask) {
    const margin = 12;
    const px0 = Math.max(0, x - margin);
    const py0 = Math.max(0, y - margin);
    const px1 = Math.min(source.width, x + w + margin);
    const py1 = Math.min(source.height, y + h + margin);
    const pw = Math.max(1, px1 - px0);
    const ph = Math.max(1, py1 - py0);
    const patch = source.ctx.getImageData(px0, py0, pw, ph);
    const holeSub = decodeMaskRegionIntoBox(masks.inpaintMask, {
      x: px0,
      y: py0,
      width: pw,
      height: ph,
    });
    const healedPatch = holeSub
      ? inpaintTeleaRegion(patch.data, pw, ph, holeSub, 6)
      : patch.data;

    rawCropData = new Uint8ClampedArray(w * h * 4);
    const offX = x - px0;
    const offY = y - py0;
    for (let ly = 0; ly < h; ly++) {
      const py = Math.min(ph - 1, Math.max(0, offY + ly));
      for (let lx = 0; lx < w; lx++) {
        const px = Math.min(pw - 1, Math.max(0, offX + lx));
        const sIdx = (py * pw + px) * 4;
        const dIdx = (ly * w + lx) * 4;
        rawCropData[dIdx] = healedPatch[sIdx];
        rawCropData[dIdx + 1] = healedPatch[sIdx + 1];
        rawCropData[dIdx + 2] = healedPatch[sIdx + 2];
        rawCropData[dIdx + 3] = 255;
      }
    }
  } else {
    rawCropData = source.ctx.getImageData(x, y, w, h).data;
  }

  const cleanedPixels = masks?.inpaintMask
    ? new Uint8ClampedArray(rawCropData)
    : applyTransparentCleanup(rawCropData, w, h, {
        ...cleanup,
        bgColor: cleanup.bgColor ?? source.bgColor,
      });

  const hasMaskAdjustments =
    Boolean(
      masks &&
        (masks.isParentBase ||
          masks.selectionMask ||
          masks.erasedMask ||
          masks.restoredMask)
    ) || Math.round(cleanup.maskExpand ?? 0) !== 0;

  const finalPixels = hasMaskAdjustments
    ? applyLayerMasksToRgba({
        cleanedCropRgba: cleanedPixels,
        sourceCropRgba: rawCropData,
        bbox: { x, y, width: w, height: h },
        isParentBase: masks?.isParentBase,
        selectionMask: masks?.selectionMask,
        restoredMask: masks?.restoredMask,
        erasedMask: masks?.erasedMask,
        edgeFeather: cleanup.edgeFeather,
        defringe: cleanup.defringe,
        maskExpand: cleanup.maskExpand,
        erasedFeather: cleanup.erasedFeather,
      })
    : cleanedPixels;

  const rgbaCopy = new Uint8ClampedArray(finalPixels);
  cropCtx.putImageData(new ImageData(rgbaCopy, w, h), 0, 0);
  return {
    rgba: rgbaCopy,
    width: w,
    height: h,
    dataUrl: cropCanvas.toDataURL('image/png'),
  };
}

/**
 * Renders a transparent PNG Data URL for a given bounding box, cleanup options, and optional layer masks.
 */
export function renderLayerTransparentPng(
  source: LoadedSourceCanvas,
  bbox: PixelBox,
  cleanup: CleanupOptions,
  masks?: LayerMaskSet
): string {
  return renderLayerRgbaBuffer(source, bbox, cleanup, masks).dataUrl;
}

/**
 * Computes a tight binary LayerMaskRegion matching the currently opaque pixels (> 8 alpha) of `layer`.
 */
export function computeLayerOpaqueMaskRegion(
  source: LoadedSourceCanvas,
  layer: ExtractedLayer
): LayerMaskRegion | undefined {
  const { rgba, width, height } = renderLayerRgbaBuffer(
    source,
    layer.bbox,
    layer.cleanup,
    {
      isParentBase: layer.isParentBase,
      selectionMask: layer.selectionMask,
      erasedMask: layer.erasedMask,
      restoredMask: layer.restoredMask,
    }
  );
  const opaqueSubMask = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) {
    if (rgba[i * 4 + 3] > 8) opaqueSubMask[i] = 1;
  }
  return createMaskRegionFromSubMask(opaqueSubMask, layer.bbox);
}

/**
 * Uses OpenCV Telea Fast-Marching Inpainting (`inpaintTeleaRegion`) to heal the
 * background behind `layer.bbox` by removing the layer's opaque silhouette and
 * reconstructing background pixels from the surrounding margin.
 */
export function renderOpenCvInpaintedBackdrop(
  source: LoadedSourceCanvas,
  layer: ExtractedLayer
): { bbox: PixelBox; dataUrl: string } | null {
  const { rgba: layerRgba, width: lw, height: lh } = renderLayerRgbaBuffer(
    source,
    layer.bbox,
    layer.cleanup,
    {
      isParentBase: layer.isParentBase,
      selectionMask: layer.selectionMask,
      erasedMask: layer.erasedMask,
      restoredMask: layer.restoredMask,
    }
  );

  // Add context margin around the layer bbox so Telea Fast Marching has clean exterior background samples
  const margin = 12;
  const px0 = Math.max(0, Math.round(layer.bbox.x) - margin);
  const py0 = Math.max(0, Math.round(layer.bbox.y) - margin);
  const px1 = Math.min(source.width, Math.round(layer.bbox.x + layer.bbox.width) + margin);
  const py1 = Math.min(source.height, Math.round(layer.bbox.y + layer.bbox.height) + margin);
  const pw = Math.max(1, px1 - px0);
  const ph = Math.max(1, py1 - py0);

  const patchData = source.ctx.getImageData(px0, py0, pw, ph);
  const holeMask = new Uint8Array(pw * ph);
  const offsetX = Math.round(layer.bbox.x) - px0;
  const offsetY = Math.round(layer.bbox.y) - py0;

  let holeCount = 0;
  for (let ly = 0; ly < lh; ly++) {
    const py = offsetY + ly;
    if (py < 0 || py >= ph) continue;
    for (let lx = 0; lx < lw; lx++) {
      const px = offsetX + lx;
      if (px < 0 || px >= pw) continue;
      if (layerRgba[(ly * lw + lx) * 4 + 3] > 16) {
        holeMask[py * pw + px] = 1;
        holeCount++;
      }
    }
  }

  if (holeCount === 0) return null;

  const healedRgba = inpaintTeleaRegion(patchData.data, pw, ph, holeMask, 6);

  // Crop back to the exact layer.bbox (or slight 2px pad) so it sits seamlessly behind the layer
  const outCanvas = document.createElement('canvas');
  outCanvas.width = lw;
  outCanvas.height = lh;
  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return null;

  const croppedHealed = new Uint8ClampedArray(lw * lh * 4);
  for (let ly = 0; ly < lh; ly++) {
    const py = Math.min(ph - 1, Math.max(0, offsetY + ly));
    for (let lx = 0; lx < lw; lx++) {
      const px = Math.min(pw - 1, Math.max(0, offsetX + lx));
      const srcIdx = (py * pw + px) * 4;
      const dstIdx = (ly * lw + lx) * 4;
      croppedHealed[dstIdx] = healedRgba[srcIdx];
      croppedHealed[dstIdx + 1] = healedRgba[srcIdx + 1];
      croppedHealed[dstIdx + 2] = healedRgba[srcIdx + 2];
      croppedHealed[dstIdx + 3] = 255;
    }
  }

  outCtx.putImageData(new ImageData(croppedHealed, lw, lh), 0, 0);
  return {
    bbox: {
      x: Math.round(layer.bbox.x),
      y: Math.round(layer.bbox.y),
      width: lw,
      height: lh,
    },
    dataUrl: outCanvas.toDataURL('image/png'),
  };
}

export function computeBoxExternalIntruderMask(
  source: LoadedSourceCanvas,
  bbox: PixelBox,
  seedPoint?: { x: number; y: number }
): LayerMaskRegion | undefined {
  const rag = getSourceRagSegmentation(source);
  return buildExternalIntruderMaskForBox(
    rag,
    source.imageData.data,
    source.width,
    source.height,
    bbox,
    seedPoint
  );
}

/**
 * Analyzes a user-drawn Box Crop region to pick smart edge-cleanup defaults and detect the cropped shape.
 */
export function analyzeManualCropBox(
  source: LoadedSourceCanvas,
  bbox: PixelBox
): {
  category: ExtractedLayer['category'];
  shape: ExtractedLayer['shape'];
  cleanup: Partial<CleanupOptions>;
  erasedMask?: LayerMaskRegion;
} {
  const x = Math.max(0, Math.min(source.width - 1, Math.round(bbox.x)));
  const y = Math.max(0, Math.min(source.height - 1, Math.round(bbox.y)));
  const w = Math.max(2, Math.min(source.width - x, Math.round(bbox.width)));
  const h = Math.max(2, Math.min(source.height - y, Math.round(bbox.height)));

  const rawCrop = source.ctx.getImageData(x, y, w, h);
  const data = rawCrop.data;
  const localBg = estimateBackgroundColor(data, w, h);

  let perimCount = 0;
  let canvasBgCount = 0;
  let localBgCount = 0;
  const sampleEdge = (px: number, py: number) => {
    perimCount++;
    const idx = (py * w + px) * 4;
    if (data[idx + 3] < 20) {
      canvasBgCount++;
      localBgCount++;
      return;
    }
    if (
      colorDistanceSq(
        data[idx],
        data[idx + 1],
        data[idx + 2],
        source.bgColor[0],
        source.bgColor[1],
        source.bgColor[2]
      ) <= 26 * 26 * 3
    ) {
      canvasBgCount++;
    }
    if (
      colorDistanceSq(
        data[idx],
        data[idx + 1],
        data[idx + 2],
        localBg[0],
        localBg[1],
        localBg[2]
      ) <= 22 * 22 * 3
    ) {
      localBgCount++;
    }
  };
  const stepX = Math.max(1, Math.floor(w / 24));
  const stepY = Math.max(1, Math.floor(h / 24));
  for (let px = 0; px < w; px += stepX) {
    sampleEdge(px, 0);
    sampleEdge(px, h - 1);
  }
  for (let py = 0; py < h; py += stepY) {
    sampleEdge(0, py);
    sampleEdge(w - 1, py);
  }

  const canvasBgFrac = perimCount > 0 ? canvasBgCount / perimCount : 0;
  const localBgFrac = perimCount > 0 ? localBgCount / perimCount : 0;

  // Find interior pixel most distinct from localBg as automatic anchor seedPoint
  let bestSeed = { x: Math.floor(w / 2), y: Math.floor(h / 2) };
  let maxDistSq = -1;
  const gxStart = Math.max(1, Math.floor(w * 0.2));
  const gxEnd = Math.min(w - 2, Math.ceil(w * 0.8));
  const gyStart = Math.max(1, Math.floor(h * 0.2));
  const gyEnd = Math.min(h - 2, Math.ceil(h * 0.8));
  const gStepX = Math.max(1, Math.floor((gxEnd - gxStart) / 8));
  const gStepY = Math.max(1, Math.floor((gyEnd - gyStart) / 8));

  for (let py = gyStart; py <= gyEnd; py += gStepY) {
    for (let px = gxStart; px <= gxEnd; px += gStepX) {
      const idx = (py * w + px) * 4;
      if (data[idx + 3] < 20) continue;
      const d = colorDistanceSq(data[idx], data[idx + 1], data[idx + 2], localBg[0], localBg[1], localBg[2]);
      if (d > maxDistSq) {
        maxDistSq = d;
        bestSeed = { x: px, y: py };
      }
    }
  }

  let cleanup: Partial<CleanupOptions>;
  if (canvasBgFrac >= 0.42) {
    cleanup = {
      tolerance: 26,
      edgeFeather: 1,
      punchInteriorHoles: false,
      preserveEnclosedChildren: true,
      defringe: true,
      useLocalCropBg: false,
      preserveMultiColorObject: true,
      seedPoint: bestSeed,
    };
  } else if (localBgFrac >= 0.42 && maxDistSq >= 64) {
    cleanup = {
      tolerance: 28,
      edgeFeather: 1,
      punchInteriorHoles: false,
      preserveEnclosedChildren: true,
      defringe: true,
      useLocalCropBg: true,
      preserveMultiColorObject: false,
      seedPoint: bestSeed,
    };
  } else {
    // Tight interior crop with no uniform backdrop: preserve 100% opaque pixels
    cleanup = {
      tolerance: 0,
      edgeFeather: 0,
      punchInteriorHoles: false,
      preserveEnclosedChildren: true,
      defringe: false,
      preserveMultiColorObject: true,
    };
  }

  const cleaned = applyTransparentCleanup(data, w, h, {
    tolerance: cleanup.tolerance ?? 26,
    edgeFeather: cleanup.edgeFeather ?? 1,
    punchInteriorHoles: false,
    preserveEnclosedChildren: true,
    defringe: cleanup.defringe ?? true,
    bgColor: source.bgColor,
    useLocalCropBg: cleanup.useLocalCropBg,
    preserveMultiColorObject: cleanup.preserveMultiColorObject,
    seedPoint: cleanup.seedPoint,
  });

  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (cleaned[i * 4 + 3] >= 24) mask[i] = 1;
  }
  const geo = classifyGeometry(mask, w, h);
  const erasedMask = computeBoxExternalIntruderMask(source, bbox, cleanup.seedPoint);

  return {
    category: geo.category,
    shape: geo.shape,
    cleanup,
    erasedMask,
  };
}

export function runLocalShapeScan(source: LoadedSourceCanvas, tolerance = 38) {
  return scanConnectedComponents(
    source.imageData.data,
    source.width,
    source.height,
    tolerance,
    Math.max(120, Math.round(source.width * source.height * 0.0004))
  );
}

export function runLocalSmartSelect(
  source: LoadedSourceCanvas,
  pxX: number,
  pxY: number,
  tolerance = 36
) {
  return smartSelectAtPoint(
    source.imageData.data,
    source.width,
    source.height,
    pxX,
    pxY,
    tolerance
  );
}

export function dataUrlToBlob(dataUrl: string): Blob | null {
  if (!dataUrl.startsWith('data:')) return null;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return null;
  const header = dataUrl.slice(5, commaIdx);
  const body = dataUrl.slice(commaIdx + 1);
  const mime = header.split(';')[0] || 'application/octet-stream';
  const isBase64 = header.includes(';base64');

  if (isBase64) {
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }

  return new Blob([decodeURIComponent(body)], { type: mime });
}

export function downloadDataUrl(dataUrl: string, filename: string): void {
  let href = dataUrl;
  let shouldRevoke = false;
  if (dataUrl.startsWith('data:')) {
    const blob = dataUrlToBlob(dataUrl);
    if (blob) {
      href = URL.createObjectURL(blob);
      shouldRevoke = true;
    }
  }

  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    link.remove();
  }, 300);
  if (shouldRevoke) {
    setTimeout(() => URL.revokeObjectURL(href), 15000);
  }
}

export async function exportRemotionZipBundle(
  layers: ExtractedLayer[],
  config: CompositionConfig,
  projectName: string,
  onDetail?: (detail: ExportStageDetail) => void
): Promise<void> {
  const startedAt = performance.now();
  const activeLayers = [...layers]
    .filter((l) => l.visible && l.previewDataUrl)
    .sort((a, b) => a.zIndex - b.zIndex);

  if (activeLayers.length === 0) {
    throw new Error('No visible layers available to package into ZIP.');
  }

  const emit = (partial: Omit<ExportStageDetail, 'kind' | 'formatLabel' | 'memoryMb' | 'elapsedMs'>) => {
    onDetail?.({
      kind: 'zip',
      formatLabel: 'ZIP',
      memoryMb: readJsHeapMemoryMb(),
      elapsedMs: Math.round(performance.now() - startedAt),
      ...partial,
    });
  };

  emit({
    step: 'preparing',
    pct: 5,
    title: 'Collecting Layer PNGs',
    detail: `Packaging ${activeLayers.length} transparent PNG assets...`,
    frameCurrent: 0,
    frameTotal: activeLayers.length,
    renderedCurrent: 0,
    encodedCurrent: 0,
    previewDataUrl: activeLayers[0]?.previewDataUrl,
    milestone: `Preparing ${activeLayers.length} transparent layer assets`,
  });

  const zip = new JSZip();
  const layersFolder = zip.folder('public/layers');

  let collectedCount = 0;
  await Promise.all(
    activeLayers.map(async (layer, idx) => {
      if (!layer.previewDataUrl || !layersFolder) return;
      const filename = sanitizeLayerFilename(layer.name, idx);
      if (layer.previewDataUrl.startsWith('data:')) {
        const base64 = layer.previewDataUrl.split(',')[1];
        if (base64) {
          layersFolder.file(filename, base64, { base64: true });
        }
      } else {
        const response = await fetch(layer.previewDataUrl);
        if (!response.ok) {
          throw new Error(`Failed reading layer asset "${layer.name}" for ZIP archive.`);
        }
        const buf = await response.arrayBuffer();
        layersFolder.file(filename, buf);
      }

      collectedCount += 1;
      emit({
        step: 'preparing',
        pct: 5 + Math.round((collectedCount / activeLayers.length) * 20),
        title: 'Collecting Layer PNGs',
        detail: `Added asset ${collectedCount} / ${activeLayers.length} (${filename})`,
        frameCurrent: collectedCount,
        frameTotal: activeLayers.length,
        renderedCurrent: collectedCount,
        encodedCurrent: 0,
        previewDataUrl: layer.previewDataUrl,
      });
    })
  );

  emit({
    step: 'metadata',
    pct: 28,
    title: 'Writing Remotion Code & Manifest',
    detail: 'Generating src/LayerMotionScene.tsx and layers-manifest.json...',
    frameCurrent: activeLayers.length,
    frameTotal: activeLayers.length,
    renderedCurrent: activeLayers.length,
    encodedCurrent: 0,
    milestone: 'Generated src/LayerMotionScene.tsx & layers-manifest.json',
  });

  const tsxCode = generateRemotionCode(layers, config);
  zip.file('src/LayerMotionScene.tsx', tsxCode);
  zip.file(
    'layers-manifest.json',
    JSON.stringify(
      {
        projectName,
        composition: config,
        layers: activeLayers.map((l, idx) => ({
          id: l.id,
          name: l.name,
          file: sanitizeLayerFilename(l.name, idx),
          category: l.category,
          shape: l.shape,
          bbox: l.bbox,
          zIndex: l.zIndex,
          motion: l.motion,
        })),
      },
      null,
      2
    )
  );

  let lastZipPct = 30;
  const blob = await zip.generateAsync(
    {
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 3 },
    },
    (meta) => {
      const nextPct = 30 + Math.round((meta.percent / 100) * 65);
      if (nextPct !== lastZipPct) {
        lastZipPct = nextPct;
        emit({
          step: 'compressing',
          pct: nextPct,
          title: 'Compressing ZIP Archive',
          detail: `Deflating archive (${Math.round(meta.percent)}%)${meta.currentFile ? ` · ${meta.currentFile}` : ''}`,
          frameCurrent: activeLayers.length,
          frameTotal: activeLayers.length,
          renderedCurrent: activeLayers.length,
          encodedCurrent: Math.round((meta.percent / 100) * activeLayers.length),
        });
      }
    }
  );

  const safeZipName = `${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'layer-motion-project'}-remotion-pack.zip`;

  emit({
    step: 'downloading',
    pct: 97,
    title: 'Downloading ZIP Pack',
    detail: `Saving ${safeZipName} (${Math.round(blob.size / 1024)} KB)...`,
    frameCurrent: activeLayers.length,
    frameTotal: activeLayers.length,
    renderedCurrent: activeLayers.length,
    encodedCurrent: activeLayers.length,
    milestone: `Archive compressed (${Math.round(blob.size / 1024)} KB)`,
  });

  const blobUrl = URL.createObjectURL(blob);
  downloadDataUrl(blobUrl, safeZipName);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);

  emit({
    step: 'done',
    pct: 100,
    title: 'ZIP Pack Exported',
    detail: `Downloaded ${safeZipName} (${Math.round(blob.size / 1024)} KB)`,
    frameCurrent: activeLayers.length,
    frameTotal: activeLayers.length,
    renderedCurrent: activeLayers.length,
    encodedCurrent: activeLayers.length,
    outputBytes: blob.size,
    milestone: `Saved ${safeZipName}`,
  });
}

export async function exportBatchLayersZip(
  layers: ExtractedLayer[],
  selectedIds: ReadonlySet<string>,
  projectName: string,
  organization: BatchZipOrganization = 'by-category',
  onDetail?: (detail: ExportStageDetail) => void
): Promise<void> {
  const startedAt = performance.now();
  const plan = buildBatchZipPlan({
    layers,
    selectedIds,
    projectName,
    organization,
  });

  if (plan.entries.length === 0) {
    throw new Error('Select at least one visible layer to export as a batch ZIP.');
  }

  const total = plan.entries.length;
  const emit = (partial: Omit<ExportStageDetail, 'kind' | 'formatLabel' | 'memoryMb' | 'elapsedMs'>) => {
    onDetail?.({
      kind: 'zip',
      formatLabel: 'BATCH ZIP',
      memoryMb: readJsHeapMemoryMb(),
      elapsedMs: Math.round(performance.now() - startedAt),
      ...partial,
    });
  };

  emit({
    step: 'preparing',
    pct: 6,
    title: 'Preparing Batch PNG Selection',
    detail: `Collecting ${total} selected transparent PNG${total === 1 ? '' : 's'}...`,
    frameCurrent: 0,
    frameTotal: total,
    renderedCurrent: 0,
    encodedCurrent: 0,
    previewDataUrl: plan.entries[0]?.layer.previewDataUrl,
    milestone: `Queued ${total} selected layer PNG${total === 1 ? '' : 's'}`,
  });

  const zip = new JSZip();
  let collected = 0;

  await Promise.all(
    plan.entries.map(async (entry) => {
      const src = entry.layer.previewDataUrl;
      if (!src) return;
      if (src.startsWith('data:')) {
        const base64 = src.split(',')[1];
        if (base64) {
          zip.file(entry.archivePath, base64, { base64: true });
        }
      } else {
        const response = await fetch(src);
        if (!response.ok) {
          throw new Error(`Failed reading layer asset "${entry.layer.name}" for batch ZIP.`);
        }
        const buf = await response.arrayBuffer();
        zip.file(entry.archivePath, buf);
      }

      collected += 1;
      emit({
        step: 'preparing',
        pct: 6 + Math.round((collected / total) * 28),
        title: 'Packaging Selected PNGs',
        detail: `Added ${collected} / ${total} (${entry.archivePath})`,
        frameCurrent: collected,
        frameTotal: total,
        renderedCurrent: collected,
        encodedCurrent: 0,
        previewDataUrl: src,
      });
    })
  );

  zip.file('batch-manifest.json', plan.manifestJson);

  emit({
    step: 'metadata',
    pct: 36,
    title: 'Organizing Batch Archive',
    detail: `Writing batch-manifest.json (${organization === 'by-category' ? 'grouped by category' : 'flat folder'})...`,
    frameCurrent: total,
    frameTotal: total,
    renderedCurrent: total,
    encodedCurrent: 0,
    milestone: 'Organized layer folders & batch-manifest.json',
  });

  let lastZipPct = 38;
  const blob = await zip.generateAsync(
    {
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 3 },
    },
    (meta) => {
      const nextPct = 38 + Math.round((meta.percent / 100) * 57);
      if (nextPct !== lastZipPct) {
        lastZipPct = nextPct;
        emit({
          step: 'compressing',
          pct: nextPct,
          title: 'Compressing Batch ZIP',
          detail: `Deflating ${total} PNGs (${Math.round(meta.percent)}%)${
            meta.currentFile ? ` · ${meta.currentFile}` : ''
          }`,
          frameCurrent: total,
          frameTotal: total,
          renderedCurrent: total,
          encodedCurrent: Math.round((meta.percent / 100) * total),
        });
      }
    }
  );

  emit({
    step: 'downloading',
    pct: 97,
    title: 'Downloading Batch ZIP',
    detail: `Saving ${plan.zipFilename} (${Math.round(blob.size / 1024)} KB)...`,
    frameCurrent: total,
    frameTotal: total,
    renderedCurrent: total,
    encodedCurrent: total,
    milestone: `Archive compressed (${Math.round(blob.size / 1024)} KB)`,
  });

  const blobUrl = URL.createObjectURL(blob);
  downloadDataUrl(blobUrl, plan.zipFilename);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);

  emit({
    step: 'done',
    pct: 100,
    title: 'Batch PNG ZIP Ready',
    detail: `Downloaded ${plan.zipFilename} (${total} PNG${total === 1 ? '' : 's'}, ${Math.round(blob.size / 1024)} KB)`,
    frameCurrent: total,
    frameTotal: total,
    renderedCurrent: total,
    encodedCurrent: total,
    outputBytes: blob.size,
    milestone: `Saved ${plan.zipFilename}`,
  });
}

export function analyzeSourceToCodeSpec(
  source: LoadedSourceCanvas,
  layers: ExtractedLayer[],
  config: CompositionConfig,
  theme: MotionStyleTheme = 'clean-ui'
): CodeSceneSpec {
  return analyzeLayersToCodeSpec(
    {
      data: source.imageData.data,
      width: source.width,
      height: source.height,
    },
    layers,
    config,
    theme
  );
}

