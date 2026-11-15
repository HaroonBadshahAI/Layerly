import type { CompositionConfig, ExtractedLayer } from '../types/layers';
import { computeLayerFrameTransform } from './motionMath';
import { chunkArray, computeExportPercent } from './videoExportHelpers';

function loadLayerImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load layer asset for video export.'));
    img.src = src;
  });
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return fallback;
    try {
      const json = JSON.parse(text) as { error?: string };
      if (json.error) return json.error;
    } catch {
      // non-json proxy error page
    }
    return text.length > 220 ? `${fallback} (HTTP ${res.status})` : text;
  } catch {
    return `${fallback} (HTTP ${res.status})`;
  }
}

export type VideoExportFormat = 'mp4' | 'webm' | 'gif';

export interface Mp4ExportOptions {
  layers: ExtractedLayer[];
  config: CompositionConfig;
  projectName: string;
  onProgress?: (pct: number, phase: string) => void;
  signal?: AbortSignal;
}

export interface VideoExportOptions extends Mp4ExportOptions {
  format?: VideoExportFormat;
}

/**
 * Renders every animation frame of the Remotion layer composition onto an HTML5 canvas
 * using identical spring/interpolate transform math, uploads frames in small proxy-safe chunks,
 * and tracks live ffmpeg encoding progress before downloading the encoded file.
 */
export async function exportCompositionVideo({
  layers,
  config,
  projectName,
  format = 'mp4',
  onProgress,
  signal,
}: VideoExportOptions): Promise<void> {
  const formatLabel = format.toUpperCase();
  const activeLayers = [...layers]
    .filter((l) => l.visible && Boolean(l.previewDataUrl))
    .sort((a, b) => a.zIndex - b.zIndex);

  if (activeLayers.length === 0) {
    throw new Error(`No visible layers available to render ${formatLabel} video.`);
  }

  onProgress?.(5, 'Preparing layer assets...');
  const loadedImages = await Promise.all(
    activeLayers.map(async (layer) => ({
      layer,
      img: await loadLayerImage(layer.previewDataUrl!),
    }))
  );

  if (signal?.aborted) {
    throw new Error(`${formatLabel} export cancelled.`);
  }

  // Scale down gently if very large so encoding stays fast while keeping crisp aspect ratio;
  // enforce even dimensions required by H.264 / VP9.
  const maxDim = format === 'gif' ? 800 : 1280;
  const scale = Math.min(1, maxDim / Math.max(config.width, config.height));
  const outWidth = Math.max(2, Math.round(config.width * scale) & ~1);
  const outHeight = Math.max(2, Math.round(config.height * scale) & ~1);
  const renderScaleX = outWidth / config.width;
  const renderScaleY = outHeight / config.height;

  const canvas = document.createElement('canvas');
  canvas.width = outWidth;
  canvas.height = outHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error(`Could not create 2D context for ${formatLabel} rendering.`);
  }

  const preserveAlpha =
    (format === 'webm' || format === 'gif') && config.backgroundType === 'transparent';
  const bgFill =
    config.backgroundType === 'white'
      ? '#FFFFFF'
      : config.backgroundType === 'custom'
      ? config.customBgColor
      : '#0D1017';

  const frames: string[] = [];
  const totalFrames = Math.max(1, config.durationInFrames);
  const encodePng = format === 'webm' || format === 'gif';

  for (let frame = 0; frame < totalFrames; frame++) {
    if (signal?.aborted) {
      throw new Error(`${formatLabel} export cancelled.`);
    }

    ctx.save();
    if (preserveAlpha) {
      ctx.clearRect(0, 0, outWidth, outHeight);
    } else {
      ctx.fillStyle = bgFill;
      ctx.fillRect(0, 0, outWidth, outHeight);
    }

    for (const { layer, img } of loadedImages) {
      const tf = computeLayerFrameTransform(
        layer.motion,
        frame,
        config.fps,
        totalFrames
      );
      if (tf.opacity <= 0.005) continue;

      const cx = (layer.bbox.x + layer.bbox.width / 2) * renderScaleX;
      const cy = (layer.bbox.y + layer.bbox.height / 2) * renderScaleY;
      const w = layer.bbox.width * renderScaleX;
      const h = layer.bbox.height * renderScaleY;

      ctx.save();
      ctx.globalAlpha = tf.opacity;
      if (tf.blurPx > 0.1) {
        ctx.filter = `blur(${(tf.blurPx * renderScaleX).toFixed(1)}px)`;
      }
      ctx.translate(cx + tf.translateX * renderScaleX, cy + tf.translateY * renderScaleY);
      if (tf.rotateDeg !== 0) {
        ctx.rotate((tf.rotateDeg * Math.PI) / 180);
      }
      ctx.scale(tf.scaleX, tf.scaleY);
      ctx.drawImage(img, -w / 2, -h / 2, w, h);
      ctx.restore();
    }

    ctx.restore();
    frames.push(
      encodePng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.86)
    );

    if (frame % 6 === 0 || frame === totalFrames - 1) {
      const pct = 10 + Math.round(((frame + 1) / totalFrames) * 65);
      onProgress?.(pct, `Rendering frame ${frame + 1} / ${totalFrames}...`);
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  const safeBase =
    projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') ||
    'layer-motion-animation';
  const filename = `${safeBase}.${format}`;

  onProgress?.(76, 'Uploading frames...');
  const startRes = await fetch('/api/export/video/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format,
      fps: config.fps,
      totalFrames: frames.length,
      transparent: preserveAlpha,
      ext: encodePng ? 'png' : 'jpg',
      filename,
    }),
    signal,
  });

  if (!startRes.ok) {
    throw new Error(await readErrorMessage(startRes, `Failed to start ${formatLabel} export.`));
  }

  const { jobId } = (await startRes.json()) as { jobId: string };

  const cleanupRemoteJob = () => {
    void fetch(`/api/export/video/${encodeURIComponent(jobId)}`, { method: 'DELETE' }).catch(
      () => {}
    );
  };
  const onAbort = () => cleanupRemoteJob();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    // Keep each chunk well below Cloud Run / proxy 32 MiB request limits (~1-2 MB per POST)
    const batchSize = encodePng ? 4 : 10;
    const batches = chunkArray(frames, batchSize);
    let sentFrames = 0;

    for (const batch of batches) {
      if (signal?.aborted) {
        throw new Error(`${formatLabel} export cancelled.`);
      }
      const chunkRes = await fetch(`/api/export/video/chunk/${encodeURIComponent(jobId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          startIndex: sentFrames,
          frames: batch,
        }),
        signal,
      });
      if (!chunkRes.ok) {
        throw new Error(
          await readErrorMessage(chunkRes, `Failed uploading ${formatLabel} frames.`)
        );
      }
      sentFrames += batch.length;
      const pct = computeExportPercent('upload', sentFrames, frames.length);
      onProgress?.(pct, `Uploading frames (${sentFrames}/${frames.length})...`);
    }

    const encodeLabel =
      format === 'webm'
        ? 'Encoding transparent WebM...'
        : format === 'gif'
        ? 'Encoding palette GIF...'
        : 'Encoding H.264 MP4...';
    onProgress?.(86, encodeLabel);

    const finishRes = await fetch(`/api/export/video/finish/${encodeURIComponent(jobId)}`, {
      method: 'POST',
      signal,
    });
    if (!finishRes.ok) {
      throw new Error(await readErrorMessage(finishRes, `${formatLabel} encoding failed.`));
    }

    const pollDeadline = Date.now() + 5 * 60 * 1000;
    while (true) {
      if (signal?.aborted) {
        throw new Error(`${formatLabel} export cancelled.`);
      }
      if (Date.now() > pollDeadline) {
        throw new Error(`${formatLabel} encoding timed out.`);
      }
      await new Promise((r) => setTimeout(r, 350));
      if (signal?.aborted) {
        throw new Error(`${formatLabel} export cancelled.`);
      }

      const statusRes = await fetch(`/api/export/video/status/${encodeURIComponent(jobId)}`, {
        signal,
      });
      if (!statusRes.ok) {
        throw new Error(await readErrorMessage(statusRes, `Lost ${formatLabel} export status.`));
      }
      const statusJson = (await statusRes.json()) as {
        status: 'uploading' | 'encoding' | 'done' | 'error' | 'cancelled';
        encodedFrame: number;
        totalFrames: number;
        error?: string;
      };

      if (statusJson.status === 'error') {
        throw new Error(statusJson.error || `${formatLabel} video encoding failed.`);
      }
      if (statusJson.status === 'done') {
        break;
      }

      const encPct = computeExportPercent(
        'encode',
        statusJson.encodedFrame,
        statusJson.totalFrames
      );
      onProgress?.(
        encPct,
        statusJson.encodedFrame > 0
          ? `${encodeLabel} (${statusJson.encodedFrame}/${statusJson.totalFrames})`
          : encodeLabel
      );
    }

    onProgress?.(97, `Downloading ${formatLabel}...`);
    const dlRes = await fetch(`/api/export/video/download/${encodeURIComponent(jobId)}`, {
      signal,
    });
    if (!dlRes.ok) {
      throw new Error(await readErrorMessage(dlRes, `Failed to download ${formatLabel}.`));
    }

    const blob = await dlRes.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    onProgress?.(100, `${formatLabel} downloaded`);
  } catch (err) {
    cleanupRemoteJob();
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function exportCompositionToMp4(options: Mp4ExportOptions): Promise<void> {
  return exportCompositionVideo({ ...options, format: 'mp4' });
}

