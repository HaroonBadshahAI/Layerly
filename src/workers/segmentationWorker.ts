import type { LayerMaskRegion, PixelBox } from '../types/layers';
import {
  buildRagObjectMaskAtPoints,
  type DetectedRegion,
  type RagSegmentationResult,
  runObjectRagSegmentation,
  scanConnectedComponents,
} from '../utils/segmentation';
import {
  computeBrushEdgeMap,
  computeSmartBrushSelection,
  createMaskRegionFromFullMask,
  decodeMaskRegionIntoBox,
} from '../utils/layerMasks';

interface CachedSourceEntry {
  sourceKey: string;
  width: number;
  height: number;
  bgColor: [number, number, number];
  rgba: Uint8ClampedArray;
  edgeMap?: Uint16Array;
  rag?: RagSegmentationResult;
}

let cachedSource: CachedSourceEntry | null = null;

function ensureEdgeMap(entry: CachedSourceEntry): Uint16Array {
  if (!entry.edgeMap) {
    entry.edgeMap = computeBrushEdgeMap(entry.rgba, entry.width, entry.height);
  }
  return entry.edgeMap;
}

function ensureRag(entry: CachedSourceEntry): RagSegmentationResult {
  if (!entry.rag) {
    entry.rag = runObjectRagSegmentation(entry.rgba, entry.width, entry.height, 36);
  }
  return entry.rag;
}

export type SegmentationWorkerRequest =
  | {
      id: number;
      type: 'SET_SOURCE';
      sourceKey: string;
      width: number;
      height: number;
      bgColor: [number, number, number];
      rgbaBuffer: ArrayBuffer;
      prewarmRag?: boolean;
    }
  | {
      id: number;
      type: 'SMART_BRUSH';
      sourceKey: string;
      points: Array<{ x: number; y: number }>;
      mode: 'add' | 'subtract';
      brushSize: number;
      autoCompleteObject: boolean;
      existingRegion: LayerMaskRegion | null;
      excludeRegions: LayerMaskRegion[];
    }
  | {
      id: number;
      type: 'SHAPE_SCAN';
      sourceKey: string;
      tolerance: number;
    };

export type SegmentationWorkerResponse =
  | { id: number; ok: true; type: 'SET_SOURCE' }
  | { id: number; ok: true; type: 'SMART_BRUSH'; region: LayerMaskRegion | null }
  | { id: number; ok: true; type: 'SHAPE_SCAN'; regions: DetectedRegion[] }
  | { id: number; ok: false; error: string };

self.onmessage = (event: MessageEvent<SegmentationWorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'SET_SOURCE') {
      cachedSource = {
        sourceKey: msg.sourceKey,
        width: msg.width,
        height: msg.height,
        bgColor: msg.bgColor,
        rgba: new Uint8ClampedArray(msg.rgbaBuffer),
      };
      if (msg.prewarmRag) {
        ensureEdgeMap(cachedSource);
        ensureRag(cachedSource);
      }
      const res: SegmentationWorkerResponse = {
        id: msg.id,
        ok: true,
        type: 'SET_SOURCE',
      };
      self.postMessage(res);
      return;
    }

    if (!cachedSource || cachedSource.sourceKey !== msg.sourceKey) {
      throw new Error('Worker source buffer not initialized.');
    }

    if (msg.type === 'SMART_BRUSH') {
      const { width, height, rgba, bgColor } = cachedSource;
      const edgeMap = ensureEdgeMap(cachedSource);
      const fullBox: PixelBox = { x: 0, y: 0, width, height };
      const existingMask = msg.existingRegion
        ? decodeMaskRegionIntoBox(msg.existingRegion, fullBox)
        : null;

      let ragGuideMask: Uint8Array | null = null;
      let excludeMask: Uint8Array | null = null;

      if (msg.mode === 'add') {
        if (msg.autoCompleteObject) {
          const rag = ensureRag(cachedSource);
          ragGuideMask = buildRagObjectMaskAtPoints(
            rag,
            rgba,
            edgeMap,
            width,
            height,
            msg.points
          );
        }

        if (msg.excludeRegions.length > 0) {
          excludeMask = new Uint8Array(width * height);
          for (const reg of msg.excludeRegions) {
            const decoded = decodeMaskRegionIntoBox(reg, reg.bbox);
            if (!decoded) continue;
            for (let ly = 0; ly < reg.bbox.height; ly++) {
              const gy = reg.bbox.y + ly;
              if (gy < 0 || gy >= height) continue;
              for (let lx = 0; lx < reg.bbox.width; lx++) {
                const gx = reg.bbox.x + lx;
                if (gx < 0 || gx >= width) continue;
                if (decoded[ly * reg.bbox.width + lx]) {
                  excludeMask[gy * width + gx] = 1;
                }
              }
            }
          }
        }
      }

      const nextFullMask = computeSmartBrushSelection({
        rgba,
        edgeMap,
        width,
        height,
        points: msg.points,
        brushSize: msg.brushSize,
        mode: msg.mode,
        existingMask,
        autoCompleteObject: msg.autoCompleteObject,
        ragGuideMask,
        excludeMask,
        canvasBgColor: bgColor,
      });

      const region = createMaskRegionFromFullMask(nextFullMask, width, height) ?? null;
      const res: SegmentationWorkerResponse = {
        id: msg.id,
        ok: true,
        type: 'SMART_BRUSH',
        region,
      };
      self.postMessage(res);
      return;
    }

    if (msg.type === 'SHAPE_SCAN') {
      const regions = scanConnectedComponents(
        cachedSource.rgba,
        cachedSource.width,
        cachedSource.height,
        msg.tolerance
      );
      const res: SegmentationWorkerResponse = {
        id: msg.id,
        ok: true,
        type: 'SHAPE_SCAN',
        regions,
      };
      self.postMessage(res);
    }
  } catch (err) {
    const res: SegmentationWorkerResponse = {
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Segmentation worker failed.',
    };
    self.postMessage(res);
  }
};
