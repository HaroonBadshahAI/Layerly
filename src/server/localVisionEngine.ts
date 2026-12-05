import { createHash } from 'crypto';
import os from 'os';
import path from 'path';
import {
  AutoProcessor,
  env,
  pipeline,
  RawImage,
  SamModel,
} from '@huggingface/transformers';
import type {
  ExtractedLayer,
  LayerCategory,
  LayerMaskRegion,
  MotionPreset,
  NormalizedBox,
  PixelBox,
  ScanFilterMode,
  ShapeGeometry,
} from '../types/layers';
import { decodeMaskRegionIntoBox } from '../utils/layerMasks';
import {
  formatCocoObjectLabel,
  mergeAndDeduplicateVisionDetections,
  pickBestSamMask,
  shouldSuppressDetrShapeHallucination,
  snapMaskToTightBox,
  type VisionCandidate,
} from '../utils/visionFusion';
import {
  classifyMaskWithOpenCv,
  detectOpenCvUiAndShapes,
  runOpenCvBoxGrabCut,
} from './openCvServerVision';

env.cacheDir = path.join(os.tmpdir(), 'layermotion-hf-cache');

interface DetrBox {
  xmin: number;
  ymin: number;
  xmax: number;
  ymax: number;
}

interface DetrPrediction {
  score: number;
  label: string;
  box: DetrBox;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type ObjectDetectionPipeline = (input: any, opts?: Record<string, unknown>) => Promise<DetrPrediction[]>;

interface CachedImageContext {
  hash: string;
  width: number;
  height: number;
  rawImage: RawImage;
  rgba: Uint8ClampedArray;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  embeddingsPromise: Promise<{ embeddings: Record<string, any>; originalSizes: any; reshapedInputSizes: any }>;
  openCvPromise: Promise<{ candidates: VisionCandidate[]; workW: number; workH: number }>;
  detrPromise: Promise<DetrPrediction[]>;
  lastUsedAt: number;
}

let detectorPromise: Promise<ObjectDetectionPipeline> | null = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let samPairPromise: Promise<{ model: any; processor: any }> | null = null;

const MAX_CACHED_IMAGES = 6;
const imageContextCache = new Map<string, CachedImageContext>();

async function getDetector(): Promise<ObjectDetectionPipeline> {
  if (!detectorPromise) {
    detectorPromise = pipeline('object-detection', 'Xenova/detr-resnet-50', {
      dtype: 'q8',
    }) as unknown as Promise<ObjectDetectionPipeline>;
  }
  return detectorPromise;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function getSamPair(): Promise<{ model: any; processor: any }> {
  if (!samPairPromise) {
    samPairPromise = (async () => {
      const [model, processor] = await Promise.all([
        SamModel.from_pretrained('Xenova/slimsam-77-uniform', { dtype: 'q8' }),
        AutoProcessor.from_pretrained('Xenova/slimsam-77-uniform'),
      ]);
      return { model, processor };
    })();
  }
  return samPairPromise;
}

function rawImageToRgba(img: RawImage): Uint8ClampedArray {
  const { width, height, channels, data } = img;
  const total = width * height;
  if (channels === 4) {
    return new Uint8ClampedArray(data);
  }
  const rgba = new Uint8ClampedArray(total * 4);
  if (channels === 3) {
    for (let i = 0; i < total; i++) {
      const s = i * 3;
      const d = i * 4;
      rgba[d] = data[s];
      rgba[d + 1] = data[s + 1];
      rgba[d + 2] = data[s + 2];
      rgba[d + 3] = 255;
    }
  } else {
    for (let i = 0; i < total; i++) {
      const v = data[i * channels];
      const d = i * 4;
      rgba[d] = v;
      rgba[d + 1] = v;
      rgba[d + 2] = v;
      rgba[d + 3] = 255;
    }
  }
  return rgba;
}

async function decodeDataUrlToRawImage(imageDataUrl: string): Promise<{
  hash: string;
  rawImage: RawImage;
  rgba: Uint8ClampedArray;
}> {
  const match = imageDataUrl.match(/^data:([^;]+);base64,(.+)$/);
  const base64Body = match ? match[2] : imageDataUrl;
  const mime = match ? match[1] : 'image/png';
  const buf = Buffer.from(base64Body, 'base64');
  const hash = createHash('sha256').update(buf).digest('hex').slice(0, 24);
  const blob = new Blob([buf], { type: mime });
  const rawImage = await RawImage.fromBlob(blob);
  const rgba = rawImageToRgba(rawImage);
  return { hash, rawImage, rgba };
}

function pruneImageCacheIfNeeded() {
  while (imageContextCache.size > MAX_CACHED_IMAGES) {
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [k, v] of imageContextCache.entries()) {
      if (v.lastUsedAt < oldestTs) {
        oldestTs = v.lastUsedAt;
        oldestKey = k;
      }
    }
    if (oldestKey) {
      imageContextCache.delete(oldestKey);
    } else {
      break;
    }
  }
}

async function getOrCreateImageContext(imageDataUrl: string): Promise<CachedImageContext> {
  const { hash, rawImage, rgba } = await decodeDataUrlToRawImage(imageDataUrl);
  const existing = imageContextCache.get(hash);
  if (existing) {
    existing.lastUsedAt = Date.now();
    return existing;
  }

  const embeddingsPromise = (async () => {
    const { model, processor } = await getSamPair();
    const imgInputs = await processor(rawImage);
    const embeddings = await model.get_image_embeddings(imgInputs);
    return {
      embeddings,
      originalSizes: imgInputs.original_sizes,
      reshapedInputSizes: imgInputs.reshaped_input_sizes,
    };
  })();

  const openCvPromise = detectOpenCvUiAndShapes(rgba, rawImage.width, rawImage.height);

  const detrPromise = (async () => {
    const detector = await getDetector();
    return detector(rawImage, { threshold: 0.42, percentage: true });
  })();

  const ctx: CachedImageContext = {
    hash,
    width: rawImage.width,
    height: rawImage.height,
    rawImage,
    rgba,
    embeddingsPromise,
    openCvPromise,
    detrPromise,
    lastUsedAt: Date.now(),
  };

  imageContextCache.set(hash, ctx);
  pruneImageCacheIfNeeded();
  return ctx;
}

/**
 * Finds the best interior foreground point inside `bbox` (biased toward central pixels
 * that contrast with the box's perimeter color) so SlimSAM receives a strong positive seed.
 */
function findInteriorSalientSeed(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  bbox: PixelBox
): { x: number; y: number } {
  const x0 = Math.max(0, Math.round(bbox.x));
  const y0 = Math.max(0, Math.round(bbox.y));
  const x1 = Math.min(imgW - 1, Math.round(bbox.x + bbox.width - 1));
  const y1 = Math.min(imgH - 1, Math.round(bbox.y + bbox.height - 1));

  // Sample corners of box as local backdrop reference
  const corners = [
    [x0, y0],
    [x1, y0],
    [x0, y1],
    [x1, y1],
  ];
  let br = 0;
  let bg = 0;
  let bb = 0;
  for (const [cx, cy] of corners) {
    const idx = (cy * imgW + cx) * 4;
    br += rgba[idx];
    bg += rgba[idx + 1];
    bb += rgba[idx + 2];
  }
  br /= 4;
  bg /= 4;
  bb /= 4;

  const cx = Math.round((x0 + x1) / 2);
  const cy = Math.round((y0 + y1) / 2);
  const spanX = Math.max(2, Math.round((x1 - x0) * 0.25));
  const spanY = Math.max(2, Math.round((y1 - y0) * 0.25));

  let bestX = cx;
  let bestY = cy;
  let bestScore = -1;
  const stepX = Math.max(1, Math.floor((spanX * 2) / 6));
  const stepY = Math.max(1, Math.floor((spanY * 2) / 6));

  for (let y = Math.max(y0, cy - spanY); y <= Math.min(y1, cy + spanY); y += stepY) {
    for (let x = Math.max(x0, cx - spanX); x <= Math.min(x1, cx + spanX); x += stepX) {
      const idx = (y * imgW + x) * 4;
      const dr = rgba[idx] - br;
      const dg = rgba[idx + 1] - bg;
      const db = rgba[idx + 2] - bb;
      const dist = dr * dr + dg * dg + db * db;
      const centerDist = Math.hypot((x - cx) / Math.max(1, spanX), (y - cy) / Math.max(1, spanY));
      const score = dist * (1.2 - centerDist * 0.2);
      if (score > bestScore) {
        bestScore = score;
        bestX = x;
        bestY = y;
      }
    }
  }

  return { x: bestX, y: bestY };
}

/**
 * Generates positive SlimSAM prompt coordinates spanning upper, middle, and lower
 * regions of a semantic detection box so multi-color / pale objects (e.g. a person
 * wearing a white shirt on a light wall) get complete silhouette coverage.
 */
function buildObjectPromptPoints(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  bbox: PixelBox
): Array<[number, number]> {
  const salient = findInteriorSalientSeed(rgba, imgW, imgH, bbox);
  const pts: Array<[number, number]> = [[salient.x, salient.y]];

  const candidates: Array<[number, number]> = [
    [Math.round(bbox.x + bbox.width * 0.5), Math.round(bbox.y + bbox.height * 0.25)],
    [Math.round(bbox.x + bbox.width * 0.5), Math.round(bbox.y + bbox.height * 0.52)],
    [Math.round(bbox.x + bbox.width * 0.5), Math.round(bbox.y + bbox.height * 0.78)],
    [Math.round(bbox.x + bbox.width * 0.36), Math.round(bbox.y + bbox.height * 0.55)],
    [Math.round(bbox.x + bbox.width * 0.64), Math.round(bbox.y + bbox.height * 0.55)],
  ];

  // Estimate outer corner color so we avoid adding backdrop corners
  const cx0 = Math.max(0, Math.round(bbox.x));
  const cy0 = Math.max(0, Math.round(bbox.y));
  const cx1 = Math.min(imgW - 1, Math.round(bbox.x + bbox.width - 1));
  const cy1 = Math.min(imgH - 1, Math.round(bbox.y + bbox.height - 1));
  let br = 0;
  let bg = 0;
  let bb = 0;
  for (const [kx, ky] of [
    [cx0, cy0],
    [cx1, cy0],
    [cx0, cy1],
    [cx1, cy1],
  ]) {
    const idx = (ky * imgW + kx) * 4;
    br += rgba[idx];
    bg += rgba[idx + 1];
    bb += rgba[idx + 2];
  }
  br /= 4;
  bg /= 4;
  bb /= 4;

  for (const [px, py] of candidates) {
    const x = Math.max(0, Math.min(imgW - 1, px));
    const y = Math.max(0, Math.min(imgH - 1, py));
    if (pts.some(([ox, oy]) => Math.hypot(ox - x, oy - y) < 12)) continue;
    const idx = (y * imgW + x) * 4;
    const dr = rgba[idx] - br;
    const dg = rgba[idx + 1] - bg;
    const db = rgba[idx + 2] - bb;
    const isCentralCore =
      x >= bbox.x + bbox.width * 0.32 &&
      x <= bbox.x + bbox.width * 0.68 &&
      y >= bbox.y + bbox.height * 0.25 &&
      y <= bbox.y + bbox.height * 0.80;
    if (dr * dr + dg * dg + db * db >= 225 || isCentralCore) {
      pts.push([x, y]);
    }
  }

  return pts;
}

async function runSamPointPrompt(
  ctx: CachedImageContext,
  points: Array<[number, number]>,
  labels: number[],
  options?: {
    clickX?: number;
    clickY?: number;
    maxCoverage?: number;
    preferSmallestValid?: boolean;
  }
) {
  const { model, processor } = await getSamPair();
  const { embeddings, originalSizes, reshapedInputSizes } = await ctx.embeddingsPromise;

  const ptInputs = await processor(ctx.rawImage, {
    input_points: [points],
    input_labels: [labels],
  });

  const outputs = await model({
    ...embeddings,
    input_points: ptInputs.input_points,
    input_labels: ptInputs.input_labels,
  });

  const masks = await processor.post_process_masks(
    outputs.pred_masks,
    originalSizes,
    reshapedInputSizes
  );
  const maskTensor = masks[0];
  const dims = maskTensor.dims as number[]; // [1, 3, H, W]
  const numMasks = dims[1] ?? 3;
  const h = dims[2] ?? ctx.height;
  const w = dims[3] ?? ctx.width;

  return pickBestSamMask({
    masksTensorData: maskTensor.data as ArrayLike<number>,
    numMasks,
    width: w,
    height: h,
    iouScores: outputs.iou_scores.data as ArrayLike<number>,
    clickX: options?.clickX,
    clickY: options?.clickY,
    maxCoverage: options?.maxCoverage,
    preferSmallestValid: options?.preferSmallestValid,
  });
}

function clampMaskToBox(
  fullMask: Uint8Array,
  imgW: number,
  imgH: number,
  box: PixelBox,
  marginFrac = 0.05,
  fillHoles = true
): ReturnType<typeof snapMaskToTightBox> {
  const padX = Math.max(4, Math.round(box.width * marginFrac));
  const padY = Math.max(4, Math.round(box.height * marginFrac));
  const x0 = Math.max(0, Math.round(box.x) - padX);
  const y0 = Math.max(0, Math.round(box.y) - padY);
  const x1 = Math.min(imgW, Math.round(box.x + box.width) + padX);
  const y1 = Math.min(imgH, Math.round(box.y + box.height) + padY);
  const rw = Math.max(1, x1 - x0);
  const rh = Math.max(1, y1 - y0);

  const sub = new Uint8Array(rw * rh);
  for (let ly = 0; ly < rh; ly++) {
    const srcRow = (y0 + ly) * imgW + x0;
    const dstRow = ly * rw;
    for (let lx = 0; lx < rw; lx++) {
      sub[dstRow + lx] = fullMask[srcRow + lx];
    }
  }
  return snapMaskToTightBox(sub, rw, rh, x0, y0, fillHoles);
}

export interface VisionLayerPayload {
  name: string;
  category: LayerCategory;
  shape: ShapeGeometry;
  bbox: PixelBox;
  zIndex: number;
  preset: MotionPreset;
  confidence: number;
  selectionMask?: LayerMaskRegion;
  isMultiColorObject: boolean;
  punchInteriorHoles: boolean;
  preserveEnclosedChildren: boolean;
}

function computeBoxRgbStdDev(
  rgba: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  bbox: PixelBox
): number {
  const x0 = Math.max(0, Math.round(bbox.x + bbox.width * 0.12));
  const y0 = Math.max(0, Math.round(bbox.y + bbox.height * 0.12));
  const x1 = Math.min(imgW - 1, Math.round(bbox.x + bbox.width * 0.88));
  const y1 = Math.min(imgH - 1, Math.round(bbox.y + bbox.height * 0.88));
  const stepX = Math.max(1, Math.floor((x1 - x0) / 14));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 14));

  let n = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumR2 = 0;
  let sumG2 = 0;
  let sumB2 = 0;

  for (let y = y0; y <= y1; y += stepY) {
    for (let x = x0; x <= x1; x += stepX) {
      const idx = (y * imgW + x) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      n++;
      sumR += r;
      sumG += g;
      sumB += b;
      sumR2 += r * r;
      sumG2 += g * g;
      sumB2 += b * b;
    }
  }
  if (n < 4) return 50;
  const varR = Math.max(0, sumR2 / n - (sumR / n) ** 2);
  const varG = Math.max(0, sumG2 / n - (sumG / n) ** 2);
  const varB = Math.max(0, sumB2 / n - (sumB / n) ** 2);
  return Math.sqrt((varR + varG + varB) / 3);
}

/**
 * Fast OpenCV 5 Shape, Corner Radius, Star, Triangle & UI Scanner (`Quick Shape Scan`).
 */
export async function scanShapesWithLocalVision(
  imageDataUrl: string,
  filterMode: ScanFilterMode = 'all'
): Promise<{
  width: number;
  height: number;
  layers: VisionLayerPayload[];
  engineSummary: string;
}> {
  const { rawImage, rgba } = await decodeDataUrlToRawImage(imageDataUrl);
  const { width, height } = rawImage;
  const cvResult = await detectOpenCvUiAndShapes(rgba, width, height);
  const fused = mergeAndDeduplicateVisionDetections(
    cvResult.candidates,
    filterMode,
    width,
    height,
    30
  );

  const layers: VisionLayerPayload[] = fused.map((item, idx) => ({
    name: item.name,
    category: item.category,
    shape: item.shape,
    bbox: item.bbox,
    zIndex: idx + 1,
    preset: item.preset ?? 'pop-spring',
    confidence: Number(item.confidence.toFixed(3)),
    selectionMask: item.selectionMask,
    isMultiColorObject: item.isMultiColorObject ?? item.category === 'object',
    punchInteriorHoles: item.punchInteriorHoles ?? false,
    preserveEnclosedChildren: item.preserveEnclosedChildren ?? true,
  }));

  return {
    width,
    height,
    layers,
    engineSummary: 'OpenCV 5 Shape, Corner & UI Scanner (Local)',
  };
}

/**
 * Full Free Open-Source Auto-Scan Pipeline (Zero Paid APIs):
 * 1. Runs DETR object detector (`Xenova/detr-resnet-50`) for physical/scene objects.
 * 2. Runs Real OpenCV 5 WASM multi-scale Lab Canny + contour hierarchy + corner radius/star/triangle + adaptive typography scan.
 * 3. Runs SlimSAM (`Xenova/slimsam-77-uniform`) with cached image embeddings to generate
 *    pixel-accurate segmentation masks (`selectionMask` RLE) for objects & complex graphics.
 */
export async function scanLayersWithLocalVision(
  imageDataUrl: string,
  filterMode: ScanFilterMode = 'all'
): Promise<{
  width: number;
  height: number;
  layers: VisionLayerPayload[];
  engineSummary: string;
}> {
  const ctx = await getOrCreateImageContext(imageDataUrl);
  const { width, height, rgba } = ctx;

  const [detrRaw, cvResult] = await Promise.all([
    ctx.detrPromise.catch(() => [] as DetrPrediction[]),
    ctx.openCvPromise.catch(() => ({ candidates: [] as VisionCandidate[], workW: width, workH: height })),
  ]);

  const candidates: VisionCandidate[] = [...cvResult.candidates];

  // Refine DETR semantic object boxes using SlimSAM pixel-level masks
  if (filterMode === 'all' || filterMode === 'object') {
    const sortedDetr = [...detrRaw]
      .filter((d) => d.score >= 0.45)
      .sort((a, b) => b.score - a.score)
      .slice(0, 12);

    for (const det of sortedDetr) {
      const xmin = Math.max(0, Math.min(1, det.box.xmin));
      const ymin = Math.max(0, Math.min(1, det.box.ymin));
      const xmax = Math.max(xmin + 0.01, Math.min(1, det.box.xmax));
      const ymax = Math.max(ymin + 0.01, Math.min(1, det.box.ymax));

      const rawBox: PixelBox = {
        x: Math.round(xmin * width),
        y: Math.round(ymin * height),
        width: Math.max(12, Math.round((xmax - xmin) * width)),
        height: Math.max(12, Math.round((ymax - ymin) * height)),
      };
      if (rawBox.width * rawBox.height > width * height * 0.90) continue;

      const rgbStd = computeBoxRgbStdDev(rgba, width, height, rawBox);
      if (
        shouldSuppressDetrShapeHallucination({
          detrLabel: det.label,
          detrScore: det.score,
          detrBox: rawBox,
          rgbStdDev: rgbStd,
          cvCandidates: cvResult.candidates,
        })
      ) {
        continue;
      }

      const posPoints = buildObjectPromptPoints(rgba, width, height, rawBox);
      const seed = { x: posPoints[0][0], y: posPoints[0][1] };
      const padOut = 8;
      const negPoints: Array<[number, number]> = [
        [Math.max(0, rawBox.x - padOut), Math.max(0, rawBox.y - padOut)],
        [Math.min(width - 1, rawBox.x + rawBox.width + padOut), Math.max(0, rawBox.y - padOut)],
        [Math.max(0, rawBox.x - padOut), Math.min(height - 1, rawBox.y + rawBox.height + padOut)],
        [
          Math.min(width - 1, rawBox.x + rawBox.width + padOut),
          Math.min(height - 1, rawBox.y + rawBox.height + padOut),
        ],
      ];

      let snapped = null;
      try {
        const samRes = await runSamPointPrompt(
          ctx,
          [...posPoints, ...negPoints],
          [...posPoints.map(() => 1), 0, 0, 0, 0],
          {
            clickX: seed.x,
            clickY: seed.y,
            maxCoverage: Math.min(0.86, ((rawBox.width * rawBox.height) / (width * height)) * 1.45),
          }
        );
        if (samRes && samRes.iou >= 0.72) {
          snapped = clampMaskToBox(samRes.mask, width, height, rawBox, 0.04, true);
        }
      } catch {
        // Fall through to GrabCut fallback
      }

      if (!snapped || snapped.foregroundCount < rawBox.width * rawBox.height * 0.12) {
        const grabSnapped = await runOpenCvBoxGrabCut(rgba, width, height, rawBox);
        if (grabSnapped) snapped = grabSnapped;
      }

      candidates.push({
        name: formatCocoObjectLabel(det.label),
        category: 'object',
        shape: 'organic',
        bbox: snapped ? snapped.bbox : rawBox,
        confidence: Math.min(0.99, det.score),
        source: 'neural-object',
        selectionMask: snapped?.selectionMask,
        isMultiColorObject: true,
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        preset: 'scale-fade',
      });
    }
  }

  const fused = mergeAndDeduplicateVisionDetections(candidates, filterMode, width, height, 26);

  const layers: VisionLayerPayload[] = fused.map((item, idx) => ({
    name: item.name,
    category: item.category,
    shape: item.shape,
    bbox: item.bbox,
    zIndex: idx + 1,
    preset: item.preset ?? 'scale-fade',
    confidence: Number(item.confidence.toFixed(3)),
    selectionMask: item.selectionMask,
    isMultiColorObject: item.isMultiColorObject ?? item.category === 'object',
    punchInteriorHoles: item.punchInteriorHoles ?? false,
    preserveEnclosedChildren: item.preserveEnclosedChildren ?? true,
  }));

  return {
    width,
    height,
    layers,
    engineSummary: 'OpenCV 5 + DETR + SlimSAM (Free Local AI)',
  };
}

/**
 * Free Pixel-Accurate Smart Select at click `(xNorm, yNorm)` using SlimSAM + OpenCV UI hierarchy.
 */
export async function smartSelectWithLocalVision(
  imageDataUrl: string,
  xNorm: number,
  yNorm: number
): Promise<VisionLayerPayload | null> {
  const ctx = await getOrCreateImageContext(imageDataUrl);
  const { width, height } = ctx;
  const px = Math.max(0, Math.min(width - 1, Math.round((xNorm / 1000) * width)));
  const py = Math.max(0, Math.min(height - 1, Math.round((yNorm / 1000) * height)));

  const [samRes, cvResult, detrRaw] = await Promise.all([
    runSamPointPrompt(ctx, [[px, py]], [1], {
      clickX: px,
      clickY: py,
      maxCoverage: 0.72,
    }).catch(() => null),
    ctx.openCvPromise.catch(() => ({ candidates: [] as VisionCandidate[], workW: width, workH: height })),
    ctx.detrPromise.catch(() => [] as DetrPrediction[]),
  ]);

  // Deduplicate OpenCV candidates first so inner glyphs ('R' inside 'FREE' pill) never override their parent pill
  const cleanCvCandidates = mergeAndDeduplicateVisionDetections(
    cvResult.candidates,
    'all',
    width,
    height,
    40
  );

  // Check if user clicked inside a crisp OpenCV UI element / shape (pill, button, card, star, circle, tile, text)
  let smallestCvUi: VisionCandidate | null = null;
  let smallestCvArea = Infinity;
  for (const cand of cleanCvCandidates) {
    const b = cand.bbox;
    if (px < b.x || px > b.x + b.width || py < b.y || py > b.y + b.height) continue;
    const area = b.width * b.height;
    if (area > width * height * 0.62) continue;
    if (cand.selectionMask && cand.shape !== 'text') {
      const decoded = decodeMaskRegionIntoBox(cand.selectionMask, b);
      const localIdx = (py - b.y) * b.width + (px - b.x);
      if (decoded && decoded[localIdx] === 0) continue;
    }
    if (area < smallestCvArea) {
      smallestCvArea = area;
      smallestCvUi = cand;
    }
  }

  // Check if click lands inside a genuine DETR semantic object (ignoring flat-shape hallucinations like "Stop Sign" on circles)
  let matchingDetr: { label: string; score: number; box: PixelBox } | null = null;
  for (const det of detrRaw) {
    if (det.score < 0.50) continue;
    const x0 = Math.max(0, Math.round(det.box.xmin * width));
    const y0 = Math.max(0, Math.round(det.box.ymin * height));
    const x1 = Math.min(width, Math.round(det.box.xmax * width));
    const y1 = Math.min(height, Math.round(det.box.ymax * height));
    if (px >= x0 && px <= x1 && py >= y0 && py <= y1) {
      const box: PixelBox = { x: x0, y: y0, width: Math.max(12, x1 - x0), height: Math.max(12, y1 - y0) };
      if (
        shouldSuppressDetrShapeHallucination({
          detrLabel: det.label,
          detrScore: det.score,
          detrBox: box,
          rgbStdDev: computeBoxRgbStdDev(ctx.rgba, width, height, box),
          cvCandidates: cleanCvCandidates,
        })
      ) {
        continue;
      }
      if (!matchingDetr || det.score > matchingDetr.score) {
        matchingDetr = {
          label: formatCocoObjectLabel(det.label),
          score: det.score,
          box,
        };
      }
    }
  }

  let samSnapped = samRes
    ? snapMaskToTightBox(samRes.mask, width, height, 0, 0, true)
    : null;

  const isCrispBadgeOrShape =
    smallestCvUi !== null &&
    smallestCvUi.shape !== 'organic' &&
    smallestCvUi.confidence >= 0.78;

  // If clicking inside a sizable card/panel on a small contrasting icon, sticker, or nested element
  // that SAM initially merged with the card, isolate it cleanly using local negative ring prompts on the card surface.
  const isContainerCard =
    smallestCvUi !== null &&
    smallestCvArea >= width * height * 0.04 &&
    (smallestCvUi.shape === 'rectangle' ||
      smallestCvUi.shape === 'rounded-rectangle' ||
      smallestCvUi.shape === 'square' ||
      smallestCvUi.shape === 'rounded-square');

  if (
    smallestCvUi &&
    isContainerCard &&
    !matchingDetr &&
    (!samSnapped || samSnapped.foregroundCount >= smallestCvArea * 0.52)
  ) {
    const cardBox = smallestCvUi.bbox;
    const clickOff = (py * width + px) * 4;
    const cr = ctx.rgba[clickOff];
    const cg = ctx.rgba[clickOff + 1];
    const cb = ctx.rgba[clickOff + 2];

    const ringDist = Math.max(18, Math.round(Math.min(cardBox.width, cardBox.height) * 0.14));
    const cardNegs: Array<[number, number]> = [];
    for (const [dx, dy] of [
      [-ringDist, 0],
      [ringDist, 0],
      [0, -ringDist],
      [0, ringDist],
      [-ringDist * 1.4, -ringDist * 1.4],
      [ringDist * 1.4, ringDist * 1.4],
    ]) {
      const nx = Math.max(
        cardBox.x + 2,
        Math.min(cardBox.x + cardBox.width - 3, Math.round(px + dx))
      );
      const ny = Math.max(
        cardBox.y + 2,
        Math.min(cardBox.y + cardBox.height - 3, Math.round(py + dy))
      );
      const nOff = (ny * width + nx) * 4;
      const dist = Math.hypot(
        ctx.rgba[nOff] - cr,
        ctx.rgba[nOff + 1] - cg,
        ctx.rgba[nOff + 2] - cb
      );
      if (dist >= 24) {
        cardNegs.push([nx, ny]);
      }
    }

    if (cardNegs.length >= 2) {
      try {
        const nestedSam = await runSamPointPrompt(
          ctx,
          [[px, py], ...cardNegs],
          [1, ...cardNegs.map(() => 0)],
          {
            clickX: px,
            clickY: py,
            maxCoverage: Math.min(0.45, (smallestCvArea * 0.52) / Math.max(1, width * height)),
            preferSmallestValid: true,
          }
        );
        if (nestedSam) {
          const nestedSnapped = snapMaskToTightBox(nestedSam.mask, width, height, 0, 0, true);
          if (
            nestedSnapped &&
            nestedSnapped.foregroundCount >= 48 &&
            nestedSnapped.foregroundCount <= smallestCvArea * 0.45
          ) {
            samSnapped = nestedSnapped;
          }
        }
      } catch {
        // Keep existing mask
      }
    }
  }

  // If user clicked inside a strong DETR object (e.g. a screen thumbnail on a Laptop or shirt on a Person)
  // rather than a distinct crisp UI badge, expand partial single-click SAM masks to the complete DETR object
  if (matchingDetr && matchingDetr.score >= 0.65 && !(isCrispBadgeOrShape && smallestCvArea < (matchingDetr.box.width * matchingDetr.box.height) * 0.4)) {
    const detrArea = matchingDetr.box.width * matchingDetr.box.height;
    if (!samSnapped || samSnapped.foregroundCount < detrArea * 0.25) {
      const posPoints = buildObjectPromptPoints(ctx.rgba, width, height, matchingDetr.box);
      const padOut = 8;
      const negPoints: Array<[number, number]> = [
        [Math.max(0, matchingDetr.box.x - padOut), Math.max(0, matchingDetr.box.y - padOut)],
        [
          Math.min(width - 1, matchingDetr.box.x + matchingDetr.box.width + padOut),
          Math.max(0, matchingDetr.box.y - padOut),
        ],
        [
          Math.max(0, matchingDetr.box.x - padOut),
          Math.min(height - 1, matchingDetr.box.y + matchingDetr.box.height + padOut),
        ],
        [
          Math.min(width - 1, matchingDetr.box.x + matchingDetr.box.width + padOut),
          Math.min(height - 1, matchingDetr.box.y + matchingDetr.box.height + padOut),
        ],
      ];
      try {
        const fullSam = await runSamPointPrompt(
          ctx,
          [[px, py], ...posPoints, ...negPoints],
          [1, ...posPoints.map(() => 1), 0, 0, 0, 0],
          {
            clickX: px,
            clickY: py,
            maxCoverage: Math.min(0.86, (detrArea / (width * height)) * 1.45),
          }
        );
        if (fullSam && fullSam.iou >= 0.72) {
          const fullSnapped = clampMaskToBox(
            fullSam.mask,
            width,
            height,
            matchingDetr.box,
            0.04,
            true
          );
          if (fullSnapped && fullSnapped.foregroundCount > (samSnapped?.foregroundCount ?? 0)) {
            samSnapped = fullSnapped;
          }
        }
      } catch {
        // Keep existing mask or fall through to GrabCut
      }
      if (!samSnapped || samSnapped.foregroundCount < detrArea * 0.16) {
        const grab = await runOpenCvBoxGrabCut(ctx.rgba, width, height, matchingDetr.box);
        if (grab) samSnapped = grab;
      }
    }
  }

  // Prefer crisp OpenCV shape / UI control when SAM expanded larger or matches the exact shape cleanly
  if (
    smallestCvUi &&
    (smallestCvUi.shape === 'text' ||
      !samSnapped ||
      (isCrispBadgeOrShape &&
        (!matchingDetr || smallestCvArea < (matchingDetr.box.width * matchingDetr.box.height) * 0.4) &&
        samSnapped.foregroundCount >= smallestCvArea * 0.55 &&
        !(isContainerCard && samSnapped.foregroundCount <= smallestCvArea * 0.48)))
  ) {
    return {
      name: smallestCvUi.name,
      category: smallestCvUi.category,
      shape: smallestCvUi.shape,
      bbox: smallestCvUi.bbox,
      zIndex: 1,
      preset:
        smallestCvUi.shape === 'pill' ||
        smallestCvUi.shape === 'circle' ||
        smallestCvUi.shape === 'star' ||
        smallestCvUi.shape === 'triangle'
          ? 'pop-spring'
          : 'scale-fade',
      confidence: smallestCvUi.confidence,
      selectionMask: smallestCvUi.selectionMask,
      isMultiColorObject: Boolean(smallestCvUi.isMultiColorObject),
      punchInteriorHoles: Boolean(smallestCvUi.punchInteriorHoles),
      preserveEnclosedChildren: smallestCvUi.preserveEnclosedChildren ?? true,
    };
  }

  if (samSnapped) {
    const decodedSam = decodeMaskRegionIntoBox(samSnapped.selectionMask, samSnapped.bbox);
    const cvGeo = decodedSam
      ? await classifyMaskWithOpenCv(decodedSam, samSnapped.bbox.width, samSnapped.bbox.height, {
          isChild: Boolean(isContainerCard && samSnapped.foregroundCount <= smallestCvArea * 0.52),
          totalCanvasArea: width * height,
        })
      : {
          shape: 'organic' as ShapeGeometry,
          category: 'object' as LayerCategory,
          name: 'Smart Object',
          hasRoundedCorners: false,
        };

    const finalCat: LayerCategory = matchingDetr ? 'object' : cvGeo.category;
    const finalShape: ShapeGeometry = matchingDetr ? 'organic' : cvGeo.shape;
    const finalName =
      matchingDetr?.label ??
      (smallestCvUi?.name && samSnapped.foregroundCount <= smallestCvArea * 1.8 && samSnapped.foregroundCount >= smallestCvArea * 0.65
        ? smallestCvUi.name
        : cvGeo.name);

    return {
      name: finalName,
      category: finalCat,
      shape: finalShape,
      bbox: samSnapped.bbox,
      zIndex: 1,
      preset:
        finalShape === 'circle' ||
        finalShape === 'pill' ||
        finalShape === 'star' ||
        finalShape === 'triangle'
          ? 'pop-spring'
          : 'scale-fade',
      confidence: Math.min(0.99, samRes?.iou ?? matchingDetr?.score ?? 0.9),
      selectionMask: samSnapped.selectionMask,
      isMultiColorObject: finalCat === 'object',
      punchInteriorHoles: false,
      preserveEnclosedChildren: true,
    };
  }

  if (smallestCvUi) {
    return {
      name: smallestCvUi.name,
      category: smallestCvUi.category,
      shape: smallestCvUi.shape,
      bbox: smallestCvUi.bbox,
      zIndex: 1,
      preset: 'pop-spring',
      confidence: smallestCvUi.confidence,
      selectionMask: smallestCvUi.selectionMask,
      isMultiColorObject: Boolean(smallestCvUi.isMultiColorObject),
      punchInteriorHoles: false,
      preserveEnclosedChildren: true,
    };
  }

  return null;
}

/**
 * Free Auto-Crop Segmentation inside a user-drawn Box Crop (`boxNorm`) using SlimSAM + OpenCV GrabCut & OpenCV Shape Classification.
 */
export async function segmentBoxWithLocalVision(
  imageDataUrl: string,
  boxNorm: NormalizedBox
): Promise<{
  name: string;
  bbox: PixelBox;
  category: LayerCategory;
  shape: ShapeGeometry;
  selectionMask?: LayerMaskRegion;
  confidence: number;
} | null> {
  const ctx = await getOrCreateImageContext(imageDataUrl);
  const { width, height, rgba } = ctx;

  const x0 = Math.max(0, Math.min(width - 4, Math.round((boxNorm.xmin / 1000) * width)));
  const y0 = Math.max(0, Math.min(height - 4, Math.round((boxNorm.ymin / 1000) * height)));
  const x1 = Math.max(x0 + 4, Math.min(width, Math.round((boxNorm.xmax / 1000) * width)));
  const y1 = Math.max(y0 + 4, Math.min(height, Math.round((boxNorm.ymax / 1000) * height)));

  const rawBox: PixelBox = {
    x: x0,
    y: y0,
    width: x1 - x0,
    height: y1 - y0,
  };

  const seed = findInteriorSalientSeed(rgba, width, height, rawBox);
  const negPoints: Array<[number, number]> = [
    [Math.max(0, rawBox.x - 4), Math.max(0, rawBox.y - 4)],
    [Math.min(width - 1, rawBox.x + rawBox.width + 4), Math.max(0, rawBox.y - 4)],
    [Math.max(0, rawBox.x - 4), Math.min(height - 1, rawBox.y + rawBox.height + 4)],
    [
      Math.min(width - 1, rawBox.x + rawBox.width + 4),
      Math.min(height - 1, rawBox.y + rawBox.height + 4),
    ],
  ];

  let snapped = null;
  let iou = 0.85;
  try {
    const samRes = await runSamPointPrompt(
      ctx,
      [[seed.x, seed.y], ...negPoints],
      [1, 0, 0, 0, 0],
      {
        clickX: seed.x,
        clickY: seed.y,
        maxCoverage: 0.90,
      }
    );
    if (samRes && samRes.iou >= 0.72) {
      snapped = clampMaskToBox(samRes.mask, width, height, rawBox, 0);
      iou = samRes.iou;
    }
  } catch {
    // Fallback to OpenCV GrabCut below
  }

  if (!snapped || snapped.foregroundCount < rawBox.width * rawBox.height * 0.08) {
    snapped = await runOpenCvBoxGrabCut(rgba, width, height, rawBox);
  }

  if (!snapped) return null;

  const decodedBox = decodeMaskRegionIntoBox(snapped.selectionMask, snapped.bbox);
  const cvGeo = decodedBox
    ? await classifyMaskWithOpenCv(decodedBox, snapped.bbox.width, snapped.bbox.height, {
        totalCanvasArea: width * height,
      })
    : {
        shape: 'organic' as ShapeGeometry,
        category: 'object' as LayerCategory,
        name: 'Cropped Object',
        hasRoundedCorners: false,
      };

  return {
    name: cvGeo.name,
    bbox: snapped.bbox,
    category: cvGeo.category,
    shape: cvGeo.shape,
    selectionMask: snapped.selectionMask,
    confidence: Number(iou.toFixed(3)),
  };
}

/**
 * Free OpenCV + SlimSAM layer edge cleanup & semantic name suggestion (replaces paid AI Refine).
 */
export async function refineLayerWithLocalVision(
  cropDataUrl: string,
  layerName: string
): Promise<{
  tolerance: number;
  edgeFeather: number;
  punchInteriorHoles: boolean;
  preserveEnclosedChildren: boolean;
  defringe: boolean;
  suggestedName: string;
  notes: string;
  selectionMask?: LayerMaskRegion;
}> {
  const { rawImage, rgba } = await decodeDataUrlToRawImage(cropDataUrl);
  const w = rawImage.width;
  const h = rawImage.height;
  const grab = await runOpenCvBoxGrabCut(rgba, w, h, { x: 0, y: 0, width: w, height: h });

  return {
    tolerance: 24,
    edgeFeather: 1,
    punchInteriorHoles: false,
    preserveEnclosedChildren: true,
    defringe: true,
    suggestedName: layerName,
    notes: grab
      ? 'Refined alpha silhouette using OpenCV 5 GrabCut foreground separation + edge defringing.'
      : 'Applied crisp edge feathering and halo defringing (OpenCV local refine).',
    selectionMask: grab?.selectionMask,
  };
}
