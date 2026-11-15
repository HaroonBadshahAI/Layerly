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
