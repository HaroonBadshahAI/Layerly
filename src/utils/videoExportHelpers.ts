export type ExportPipelineKind = 'video' | 'zip' | 'png';

export type ExportStepId =
  | 'preparing'
  | 'rendering'
  | 'uploading'
  | 'palette'
  | 'encoding'
  | 'paused'
  | 'metadata'
  | 'compressing'
  | 'downloading'
  | 'done'
  | 'error';

export interface ExportStageDetail {
  kind: ExportPipelineKind;
  formatLabel: string;
  step: ExportStepId;
  pct: number;
  title: string;
  detail: string;
  frameCurrent?: number;
  frameTotal?: number;
  renderedCurrent?: number;
  encodedCurrent?: number;
  batchCurrent?: number;
  batchTotal?: number;
  dedupedFrames?: number;
  fpsRate?: number;
  exportFps?: number;
  etaMs?: number | null;
  segmentCurrent?: number;
  segmentTotal?: number;
  segmentFrameCurrent?: number;
  segmentFrameTotal?: number;
  paused?: boolean;
  previewDataUrl?: string;
  milestone?: string;
  outputBytes?: number;
  memoryMb?: number | null;
  elapsedMs?: number;
}

export interface ExportPauseController {
  isPaused: () => boolean;
  pause: () => void;
  resume: () => void;
  cancel: () => void;
  waitIfPaused: (signal?: AbortSignal) => Promise<number>;
  getTotalPausedMs: () => number;
}

export function createExportPauseController(nowFn: () => number = () => Date.now()): ExportPauseController {
  let paused = false;
  let pausedAt: number | null = null;
  let accumulatedPausedMs = 0;
  let waiters: Array<() => void> = [];

  const flushWaiters = () => {
    if (waiters.length === 0) return;
    const pending = waiters;
    waiters = [];
    for (const resolve of pending) {
      resolve();
    }
  };

  const settleElapsedPause = () => {
    if (pausedAt !== null) {
      accumulatedPausedMs += Math.max(0, nowFn() - pausedAt);
      pausedAt = null;
    }
  };

  return {
    isPaused: () => paused,
    pause: () => {
      if (paused) return;
      paused = true;
      pausedAt = nowFn();
    },
    resume: () => {
      if (!paused) return;
      paused = false;
      settleElapsedPause();
      flushWaiters();
    },
    cancel: () => {
      paused = false;
      settleElapsedPause();
      flushWaiters();
    },
    waitIfPaused: async (signal?: AbortSignal): Promise<number> => {
      if (!paused || signal?.aborted) return 0;
      const waitStarted = nowFn();
      await new Promise<void>((resolve) => {
        const onAbort = () => {
          waiters = waiters.filter((w) => w !== onWake);
          resolve();
        };
        const onWake = () => {
          signal?.removeEventListener('abort', onAbort);
          resolve();
        };
        waiters.push(onWake);
        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
        }
      });
      return Math.max(0, nowFn() - waitStarted);
    },
    getTotalPausedMs: () => {
      const liveDelta = paused && pausedAt !== null ? Math.max(0, nowFn() - pausedAt) : 0;
      return accumulatedPausedMs + liveDelta;
    },
  };
}

export interface CompositionSegment {
  segmentIndex: number;
  segmentNumber: number;
  totalSegments: number;
  startIndex: number;
  endIndex: number;
  frameCount: number;
}

export interface BinaryFrameItem {
  index: number;
  bytes: Uint8Array;
}

export interface TransformSignatureInput {
  layerId: string;
  opacity: number;
  translateX: number;
  translateY: number;
  scaleX: number;
  scaleY: number;
  rotateDeg: number;
  blurPx: number;
}

export function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  const safeSize = Math.max(1, Math.floor(chunkSize));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    out.push(items.slice(i, i + safeSize));
  }
  return out;
}

export function computeDefaultSegmentSize(totalFrames: number): number {
  const safeTotal = Math.max(1, Math.round(totalFrames));
  if (safeTotal <= 90) {
    return Math.max(15, Math.ceil(safeTotal / 3));
  }
  if (safeTotal <= 240) {
    return 40;
  }
  return 60;
}

/**
 * Splits a timeline into bounded, contiguous sequential segments so memory pressure
 * and upload batches stay strictly capped regardless of composition duration.
 */
export function computeCompositionSegments(
  totalFrames: number,
  preferredSegmentFrames?: number
): CompositionSegment[] {
  const safeTotal = Math.max(0, Math.round(totalFrames));
  if (safeTotal === 0) return [];

  const segmentSize =
    typeof preferredSegmentFrames === 'number' && Number.isFinite(preferredSegmentFrames)
      ? Math.max(1, Math.round(preferredSegmentFrames))
      : computeDefaultSegmentSize(safeTotal);

  const totalSegments = Math.ceil(safeTotal / segmentSize);
  const segments: CompositionSegment[] = [];

  for (let i = 0; i < totalSegments; i++) {
    const startIndex = i * segmentSize;
    const endIndex = Math.min(safeTotal, startIndex + segmentSize);
    segments.push({
      segmentIndex: i,
      segmentNumber: i + 1,
      totalSegments,
      startIndex,
      endIndex,
      frameCount: endIndex - startIndex,
    });
  }
  return segments;
}

export function shouldPauseForServerBackpressure(
  queuedPipeFrames: number,
  segmentFrameCount: number
): boolean {
  if (!Number.isFinite(queuedPipeFrames) || queuedPipeFrames <= 0) return false;
  const maxBuffered = Math.max(30, segmentFrameCount * 2);
  return queuedPipeFrames > maxBuffered;
}

export function dataUrlToUint8Array(dataUrl: string): Uint8Array {
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  if (typeof Buffer !== 'undefined' && typeof atob !== 'function') {
    return new Uint8Array(Buffer.from(base64, 'base64'));
  }
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Packs multiple indexed frame buffers into one compact binary payload:
 * [uint32LE count] + count * [uint32LE index, uint32LE byteLength, rawBytes...]
 */
export function packBinaryFrameBatch(items: BinaryFrameItem[]): ArrayBuffer {
  let totalBytes = 4;
  for (const item of items) {
    totalBytes += 8 + item.bytes.byteLength;
  }
  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);
  const out = new Uint8Array(buffer);
  view.setUint32(0, items.length, true);
  let offset = 4;
  for (const item of items) {
    view.setUint32(offset, item.index, true);
    view.setUint32(offset + 4, item.bytes.byteLength, true);
    offset += 8;
    out.set(item.bytes, offset);
    offset += item.bytes.byteLength;
  }
  return buffer;
}

export function unpackBinaryFrameBatch(raw: ArrayBuffer | Uint8Array): BinaryFrameItem[] {
  const viewBytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  if (viewBytes.byteLength < 4) {
    throw new Error('Truncated binary frame batch header.');
  }
  const view = new DataView(viewBytes.buffer, viewBytes.byteOffset, viewBytes.byteLength);
  const count = view.getUint32(0, true);
  const items: BinaryFrameItem[] = [];
  let offset = 4;
  for (let i = 0; i < count; i++) {
    if (offset + 8 > viewBytes.byteLength) {
      throw new Error('Truncated binary frame item header.');
    }
    const index = view.getUint32(offset, true);
    const byteLen = view.getUint32(offset + 4, true);
    offset += 8;
    if (offset + byteLen > viewBytes.byteLength) {
      throw new Error('Truncated binary frame item payload.');
    }
    items.push({
      index,
      bytes: viewBytes.subarray(offset, offset + byteLen),
    });
    offset += byteLen;
  }
  return items;
}

export function buildFrameTransformSignature(items: TransformSignatureInput[]): string {
  const parts: string[] = [];
  for (const item of items) {
    if (item.opacity <= 0.005) continue;
    parts.push(
      `${item.layerId}:${Math.round(item.opacity * 255)},${Math.round(item.translateX * 20)},${Math.round(item.translateY * 20)},${Math.round(item.scaleX * 500)},${Math.round(item.scaleY * 500)},${Math.round(item.rotateDeg * 20)},${Math.round(item.blurPx * 10)}`
    );
  }
  return parts.join('|');
}

export function computeGifFramePlan(
  totalFrames: number,
  sourceFps: number,
  maxGifFps = 15
): { gifFps: number; sourceFrameIndices: number[] } {
  const safeTotal = Math.max(1, Math.round(totalFrames));
  const safeFps = Math.max(10, Math.round(sourceFps) || 30);
  const gifFps = Math.min(safeFps, Math.max(10, maxGifFps));
  if (gifFps >= safeFps) {
    return {
      gifFps: safeFps,
      sourceFrameIndices: Array.from({ length: safeTotal }, (_, i) => i),
    };
  }
  const durationSec = safeTotal / safeFps;
  const outCount = Math.max(1, Math.round(durationSec * gifFps));
  const indices: number[] = [];
  for (let i = 0; i < outCount; i++) {
    const mapped =
      outCount === 1
        ? 0
        : Math.min(safeTotal - 1, Math.round((i / (outCount - 1)) * (safeTotal - 1)));
    indices.push(mapped);
  }
  return { gifFps, sourceFrameIndices: indices };
}

export function computeExportEtaAndRate(params: {
  completedUnits: number;
  totalUnits: number;
  elapsedMs: number;
}): { unitsPerSec: number; etaMs: number | null; etaLabel: string } {
  const { completedUnits, totalUnits, elapsedMs } = params;
  if (completedUnits < 2 || elapsedMs < 250 || totalUnits <= 0) {
    return { unitsPerSec: 0, etaMs: null, etaLabel: 'Estimating...' };
  }
  const elapsedSec = elapsedMs / 1000;
  const unitsPerSec = Math.round((completedUnits / elapsedSec) * 10) / 10;
  const remaining = Math.max(0, totalUnits - completedUnits);
  if (remaining === 0) {
    return { unitsPerSec, etaMs: 0, etaLabel: 'Almost done' };
  }
  const etaMs = Math.round((remaining / Math.max(0.1, completedUnits / elapsedSec)) * 1000);
  return {
    unitsPerSec,
    etaMs,
    etaLabel: `~${formatElapsedTime(etaMs)} left`,
  };
}

export function computeStreamingPipelinePercent(params: {
  renderedFrames: number;
  encodedFrames: number;
  totalFrames: number;
  serverPhase?: string;
}): number {
  const safeTotal = Math.max(1, params.totalFrames);
  const rRatio = Math.max(0, Math.min(1, params.renderedFrames / safeTotal));
  const eRatio = Math.max(0, Math.min(1, params.encodedFrames / safeTotal));
  if (params.serverPhase === 'metadata') {
    return 96;
  }
  if (params.serverPhase === 'done') {
    return 98;
  }
  if (params.serverPhase === 'palette') {
    // Palette analysis runs after render/upload finishes on GIF
    return Math.max(52, Math.min(72, Math.round(6 + rRatio * 46 + 14)));
  }
  const weighted = rRatio * 0.45 + eRatio * 0.55;
  return Math.max(4, Math.min(95, 4 + Math.round(weighted * 91)));
}

export function parseFfmpegProgressFrame(chunk: string): number | null {
  let latest: number | null = null;
  const regex = /^frame=\s*(\d+)/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(chunk)) !== null) {
    const val = Number.parseInt(match[1], 10);
    if (Number.isFinite(val)) {
      latest = val;
    }
  }
  return latest;
}

export function parseFfmpegProgressEnd(chunk: string): boolean {
  return /^progress=\s*end\b/m.test(chunk);
}

export function computeExportPercent(
  stage: 'upload' | 'encode',
  current: number,
  total: number
): number {
  const safeTotal = Math.max(1, total);
  const ratio = Math.max(0, Math.min(1, current / safeTotal));
  if (stage === 'upload') {
    return 76 + Math.round(ratio * 10);
  }
  return 86 + Math.round(ratio * 10);
}

export function computePipelinePercent(
  phase: 'preparing' | 'streaming' | 'palette' | 'encoding' | 'metadata' | 'downloading',
  current = 0,
  total = 1
): number {
  const safeTotal = Math.max(1, total);
  const ratio = Math.max(0, Math.min(1, current / safeTotal));
  switch (phase) {
    case 'preparing':
      return 2 + Math.round(ratio * 4);
    case 'streaming':
      return 6 + Math.round(ratio * 74);
    case 'palette':
      return 80 + Math.round(ratio * 4);
    case 'encoding':
      return 82 + Math.round(ratio * 12);
    case 'metadata':
      return 94 + Math.round(ratio * 3);
    case 'downloading':
      return 97 + Math.round(ratio * 3);
  }
}

export function readJsHeapMemoryMb(perfObj?: unknown): number | null {
  const target =
    perfObj ?? (typeof performance !== 'undefined' ? performance : undefined);
  if (!target || typeof target !== 'object') return null;
  const mem = (target as { memory?: { usedJSHeapSize?: unknown } }).memory;
  if (!mem || typeof mem.usedJSHeapSize !== 'number' || !Number.isFinite(mem.usedJSHeapSize)) {
    return null;
  }
  return Math.round((mem.usedJSHeapSize / (1024 * 1024)) * 10) / 10;
}

export function formatElapsedTime(ms: number): string {
  const safeMs = Math.max(0, ms);
  if (safeMs < 60_000) {
    return `${(safeMs / 1000).toFixed(1)}s`;
  }
  const totalSec = Math.floor(safeMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function formatExportLogEntry(
  event: string,
  payload: Record<string, string | number | boolean | null | undefined>
): string {
  const parts = Object.entries(payload)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${value === null ? 'n/a' : String(value)}`);
  return `[VideoExport] ${event}${parts.length > 0 ? ` | ${parts.join(' ')}` : ''}`;
}
