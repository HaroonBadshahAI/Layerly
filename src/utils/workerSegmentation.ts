import type { LayerMaskRegion, PixelBox } from '../types/layers';
import type { LoadedSourceCanvas } from './canvasProcessor';
import {
  computeSmartBrushRagGuideMask,
  getSourceEdgeMap,
  runLocalShapeScan,
} from './canvasProcessor';
import {
  computeSmartBrushSelection,
  createMaskRegionFromFullMask,
  decodeMaskRegionIntoBox,
} from './layerMasks';
import type { DetectedRegion } from './segmentation';
import type {
  SegmentationWorkerRequest,
  SegmentationWorkerResponse,
} from '../workers/segmentationWorker';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

class SegmentationWorkerClient {
  private worker: Worker | null = null;
  private reqCounter = 0;
  private syncedSourceKey: string | null = null;
  private pending = new Map<
    number,
    {
      resolve: (res: SegmentationWorkerResponse) => void;
      reject: (err: Error) => void;
    }
  >();

  private getWorker(): Worker | null {
    if (typeof Worker === 'undefined') return null;
    if (this.worker) return this.worker;
    try {
      const worker = new Worker(
        new URL('../workers/segmentationWorker.ts', import.meta.url),
        { type: 'module' }
      );
      worker.onmessage = (e: MessageEvent<SegmentationWorkerResponse>) => {
        const msg = e.data;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (!msg.ok) {
          entry.reject(new Error(msg.error));
        } else {
          entry.resolve(msg);
        }
      };
      worker.onerror = () => {
        for (const [, entry] of this.pending) {
          entry.reject(new Error('Segmentation worker encountered an error.'));
        }
        this.pending.clear();
        this.worker?.terminate();
        this.worker = null;
        this.syncedSourceKey = null;
      };
      this.worker = worker;
      return worker;
    } catch {
      return null;
    }
  }

  private send<T extends SegmentationWorkerResponse>(
    payload: DistributiveOmit<SegmentationWorkerRequest, 'id'>,
    transfer?: Transferable[]
  ): Promise<T> {
    const worker = this.getWorker();
    if (!worker) {
      return Promise.reject(new Error('Web Worker unavailable.'));
    }
    const id = ++this.reqCounter;
    const msg = { ...payload, id } as SegmentationWorkerRequest;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (res: SegmentationWorkerResponse) => void,
        reject,
      });
      if (transfer && transfer.length > 0) {
        worker.postMessage(msg, transfer);
      } else {
        worker.postMessage(msg);
      }
    });
  }

  async ensureSourceSynced(
    sourceKey: string,
    loaded: LoadedSourceCanvas,
    prewarmRag = false
  ): Promise<boolean> {
    if (this.syncedSourceKey === sourceKey && !prewarmRag) return true;
    const worker = this.getWorker();
    if (!worker) return false;

    if (this.syncedSourceKey === sourceKey && prewarmRag) {
      return true;
    }

    // Clone buffer before transferring so main thread keeps loaded.imageData intact
    const copy = new Uint8ClampedArray(loaded.imageData.data);
    this.syncedSourceKey = sourceKey;
    try {
      await this.send(
        {
          type: 'SET_SOURCE',
          sourceKey,
          width: loaded.width,
          height: loaded.height,
          bgColor: loaded.bgColor,
          rgbaBuffer: copy.buffer,
          prewarmRag,
        },
        [copy.buffer]
      );
      return true;
    } catch {
      this.syncedSourceKey = null;
      return false;
    }
  }

  async computeSmartBrush(params: {
    sourceKey: string;
    loaded: LoadedSourceCanvas;
    points: Array<{ x: number; y: number }>;
    mode: 'add' | 'subtract';
    brushSize: number;
    autoCompleteObject: boolean;
    existingRegion: LayerMaskRegion | null;
    excludeRegions: LayerMaskRegion[];
  }): Promise<LayerMaskRegion | null> {
    const {
      sourceKey,
      loaded,
      points,
      mode,
      brushSize,
      autoCompleteObject,
      existingRegion,
      excludeRegions,
    } = params;

    const synced = await this.ensureSourceSynced(sourceKey, loaded, false);
    if (synced) {
      try {
        const res = await this.send<
          Extract<SegmentationWorkerResponse, { type: 'SMART_BRUSH' }>
        >({
          type: 'SMART_BRUSH',
          sourceKey,
          points,
          mode,
          brushSize,
          autoCompleteObject,
          existingRegion,
          excludeRegions,
        });
        return res.region;
      } catch {
        // Fall back to synchronous main-thread execution below
      }
    }

    const edgeMap = getSourceEdgeMap(loaded);
    const fullBox: PixelBox = { x: 0, y: 0, width: loaded.width, height: loaded.height };
    const existingMask = existingRegion
      ? decodeMaskRegionIntoBox(existingRegion, fullBox)
      : null;

    let ragGuideMask: Uint8Array | null = null;
    let excludeMask: Uint8Array | null = null;
    if (mode === 'add') {
      if (autoCompleteObject) {
        ragGuideMask = computeSmartBrushRagGuideMask(loaded, points);
      }
      if (excludeRegions.length > 0) {
        excludeMask = new Uint8Array(loaded.width * loaded.height);
        for (const reg of excludeRegions) {
          const decoded = decodeMaskRegionIntoBox(reg, reg.bbox);
          if (!decoded) continue;
          for (let ly = 0; ly < reg.bbox.height; ly++) {
            const gy = reg.bbox.y + ly;
            if (gy < 0 || gy >= loaded.height) continue;
            for (let lx = 0; lx < reg.bbox.width; lx++) {
              const gx = reg.bbox.x + lx;
              if (gx < 0 || gx >= loaded.width) continue;
              if (decoded[ly * reg.bbox.width + lx]) {
                excludeMask[gy * loaded.width + gx] = 1;
              }
            }
          }
        }
      }
    }

    const nextFullMask = computeSmartBrushSelection({
      rgba: loaded.imageData.data,
      edgeMap,
      width: loaded.width,
      height: loaded.height,
      points,
      brushSize,
      mode,
      existingMask,
      autoCompleteObject,
      ragGuideMask,
      excludeMask,
      canvasBgColor: loaded.bgColor,
    });
    return createMaskRegionFromFullMask(nextFullMask, loaded.width, loaded.height) ?? null;
  }

  async scanShapes(
    sourceKey: string,
    loaded: LoadedSourceCanvas,
    tolerance = 38
  ): Promise<DetectedRegion[]> {
    const synced = await this.ensureSourceSynced(sourceKey, loaded, false);
    if (synced) {
      try {
        const res = await this.send<
          Extract<SegmentationWorkerResponse, { type: 'SHAPE_SCAN' }>
        >({
          type: 'SHAPE_SCAN',
          sourceKey,
          tolerance,
        });
        return res.regions;
      } catch {
        // Fall back to synchronous main-thread execution below
      }
    }
    return runLocalShapeScan(loaded, tolerance);
  }
}

export const segmentationWorkerClient = new SegmentationWorkerClient();
