export type ExportPipelineKind = 'video' | 'zip' | 'png';

export type ExportStepId =
  | 'preparing'
  | 'rendering'
  | 'uploading'
  | 'palette'
  | 'encoding'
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
  batchCurrent?: number;
  batchTotal?: number;
  memoryMb?: number | null;
  elapsedMs?: number;
}

export function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  const safeSize = Math.max(1, Math.floor(chunkSize));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    out.push(items.slice(i, i + safeSize));
  }
  return out;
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
    return 76 + Math.round(ratio * 10); // 76..86%
  }
  return 86 + Math.round(ratio * 10); // 86..96%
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
      return 2 + Math.round(ratio * 4); // 2..6%
    case 'streaming':
      return 6 + Math.round(ratio * 74); // 6..80%
    case 'palette':
      return 80 + Math.round(ratio * 4); // 80..84%
    case 'encoding':
      return 82 + Math.round(ratio * 12); // 82..94%
    case 'metadata':
      return 94 + Math.round(ratio * 3); // 94..97%
    case 'downloading':
      return 97 + Math.round(ratio * 3); // 97..100%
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
