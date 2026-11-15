import type { CompositionConfig, ExtractedLayer } from '../types/layers';
import { computeLayerFrameTransform } from './motionMath';
import {
  computePipelinePercent,
  formatExportLogEntry,
  readJsHeapMemoryMb,
  type ExportStageDetail,
} from './videoExportHelpers';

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
  onDetail?: (detail: ExportStageDetail) => void;
  signal?: AbortSignal;
}

export interface VideoExportOptions extends Mp4ExportOptions {
  format?: VideoExportFormat;
}

/**
 * Renders every animation frame of the Remotion layer composition onto an HTML5 canvas
 * using identical spring/interpolate transform math, streams frames in small proxy-safe chunks
 * as they are generated (constant memory usage), and tracks live ffmpeg encoding + metadata phases.
 */
export async function exportCompositionVideo({
  layers,
  config,
  projectName,
  format = 'mp4',
  onProgress,
  onDetail,
  signal,
}: VideoExportOptions): Promise<void> {
  const startedAt = performance.now();
  const formatLabel = format.toUpperCase();
  const activeLayers = [...layers]
    .filter((l) => l.visible && Boolean(l.previewDataUrl))
    .sort((a, b) => a.zIndex - b.zIndex);

  if (activeLayers.length === 0) {
    throw new Error(`No visible layers available to render ${formatLabel} video.`);
  }

  const emit = (partial: Omit<ExportStageDetail, 'kind' | 'formatLabel' | 'memoryMb' | 'elapsedMs'>) => {
    const memoryMb = readJsHeapMemoryMb();
    const elapsedMs = Math.round(performance.now() - startedAt);
    const full: ExportStageDetail = {
      kind: 'video',
      formatLabel,
      memoryMb,
      elapsedMs,
      ...partial,
    };
    onProgress?.(full.pct, full.detail);
    onDetail?.(full);
  };

  const totalFrames = Math.max(1, config.durationInFrames);

  emit({
    step: 'preparing',
    pct: computePipelinePercent('preparing', 0, 1),
    title: 'Preparing Layer Assets',
    detail: `Loading ${activeLayers.length} transparent layer assets...`,
    frameCurrent: 0,
    frameTotal: totalFrames,
  });

  const maxDim = format === 'gif' ? 800 : format === 'webm' ? 960 : 1280;
  const scale = Math.min(1, maxDim / Math.max(config.width, config.height));
  const outWidth = Math.max(2, Math.round(config.width * scale) & ~1);
  const outHeight = Math.max(2, Math.round(config.height * scale) & ~1);
  const renderScaleX = outWidth / config.width;
  const renderScaleY = outHeight / config.height;

  const loadedImages = await Promise.all(
    activeLayers.map(async (layer) => {
      const img = await loadLayerImage(layer.previewDataUrl!);
      const targetW = Math.max(1, Math.round(layer.bbox.width * renderScaleX));
      const targetH = Math.max(1, Math.round(layer.bbox.height * renderScaleY));
      const sprite = document.createElement('canvas');
      sprite.width = targetW;
      sprite.height = targetH;
      const sCtx = sprite.getContext('2d', { willReadFrequently: true });
      if (sCtx) {
        sCtx.drawImage(img, 0, 0, targetW, targetH);
      }
      return {
        layer,
        sprite: sCtx ? sprite : img,
        drawW: targetW,
        drawH: targetH,
      };
    })
  );

  if (signal?.aborted) {
    throw new Error(`${formatLabel} export cancelled.`);
  }

  console.info(
    formatExportLogEntry('Start', {
      format: formatLabel,
      totalFrames,
      fps: config.fps,
      dimensions: `${outWidth}x${outHeight}`,
      layers: loadedImages.length,
      jsHeapMb: readJsHeapMemoryMb(),
    })
  );

  const canvas = document.createElement('canvas');
  canvas.width = outWidth;
  canvas.height = outHeight;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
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

  const encodePng = format === 'webm' || format === 'gif';
  const safeBase =
    projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') ||
    'layer-motion-animation';
  const filename = `${safeBase}.${format}`;

  emit({
    step: 'preparing',
    pct: computePipelinePercent('preparing', 1, 1),
    title: 'Initializing Export Job',
    detail: `Creating ${formatLabel} session (${outWidth}×${outHeight}, ${totalFrames} frames)...`,
    frameCurrent: 0,
    frameTotal: totalFrames,
  });

  const startRes = await fetch('/api/export/video/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format,
      fps: config.fps,
      totalFrames,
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
  console.info(
    formatExportLogEntry('JobInitialized', {
      jobId,
      format: formatLabel,
      jsHeapMb: readJsHeapMemoryMb(),
    })
  );

  const cleanupRemoteJob = () => {
    void fetch(`/api/export/video/${encodeURIComponent(jobId)}`, { method: 'DELETE' }).catch(
      () => {}
    );
  };
  const onAbort = () => cleanupRemoteJob();
  signal?.addEventListener('abort', onAbort, { once: true });

  // Stream rendered chunks incrementally so we never hoard 120-360 base64 strings in JS heap.
  const maxBatchFrames = encodePng ? 4 : 10;
  const maxBatchBytes = 1_600_000;
  const estTotalBatches = Math.max(1, Math.ceil(totalFrames / maxBatchFrames));
  let pendingBatch: string[] = [];
  let pendingBatchBytes = 0;
  let pendingBatchStartIndex = 0;
  let batchCountSent = 0;

  const flushBatch = async (frameIndexCompleted: number) => {
    if (pendingBatch.length === 0) return;
    if (signal?.aborted) {
      throw new Error(`${formatLabel} export cancelled.`);
    }

    const batchToSend = pendingBatch;
    const batchStart = pendingBatchStartIndex;
    const batchBytes = pendingBatchBytes;
    pendingBatch = [];
    pendingBatchBytes = 0;
    pendingBatchStartIndex = frameIndexCompleted + 1;

    const batchNum = batchCountSent + 1;
    const uploadStart = performance.now();

    emit({
      step: 'uploading',
      pct: computePipelinePercent('streaming', frameIndexCompleted + 1, totalFrames),
      title: 'Uploading Frame Batch',
      detail: `Uploading batch ${batchNum} (frames ${batchStart + 1}–${frameIndexCompleted + 1} of ${totalFrames}, ${Math.round(batchBytes / 1024)} KB)...`,
      frameCurrent: frameIndexCompleted + 1,
      frameTotal: totalFrames,
      batchCurrent: batchNum,
      batchTotal: estTotalBatches,
    });

    const chunkRes = await fetch(`/api/export/video/chunk/${encodeURIComponent(jobId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        startIndex: batchStart,
        frames: batchToSend,
      }),
      signal,
    });
    if (!chunkRes.ok) {
      throw new Error(
        await readErrorMessage(chunkRes, `Failed uploading ${formatLabel} frames.`)
      );
    }

    batchCountSent = batchNum;
    const uploadMs = Math.round(performance.now() - uploadStart);
    console.info(
      formatExportLogEntry('ChunkUploaded', {
        jobId,
        batch: batchNum,
        range: `${batchStart + 1}-${frameIndexCompleted + 1}/${totalFrames}`,
        payloadKb: Math.round(batchBytes / 1024),
        uploadMs,
        jsHeapMb: readJsHeapMemoryMb(),
      })
    );
  };

  try {
    for (let frame = 0; frame < totalFrames; frame++) {
      if (signal?.aborted) {
        throw new Error(`${formatLabel} export cancelled.`);
      }

      const tDrawStart = performance.now();
      ctx.save();
      if (preserveAlpha) {
        ctx.clearRect(0, 0, outWidth, outHeight);
      } else {
        ctx.fillStyle = bgFill;
        ctx.fillRect(0, 0, outWidth, outHeight);
      }

      for (const { layer, sprite, drawW, drawH } of loadedImages) {
        const tf = computeLayerFrameTransform(
          layer.motion,
          frame,
          config.fps,
          totalFrames
        );
        if (tf.opacity <= 0.005) continue;

        const cx = (layer.bbox.x + layer.bbox.width / 2) * renderScaleX;
        const cy = (layer.bbox.y + layer.bbox.height / 2) * renderScaleY;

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
        ctx.drawImage(sprite, -drawW / 2, -drawH / 2, drawW, drawH);
        ctx.restore();
      }

      ctx.restore();
      const tEncStart = performance.now();
      const frameUrl = encodePng
        ? canvas.toDataURL('image/png')
        : canvas.toDataURL('image/jpeg', 0.86);
      const tEncEnd = performance.now();

      pendingBatch.push(frameUrl);
      pendingBatchBytes += frameUrl.length;

      if (frame === 0 || (frame + 1) % 12 === 0 || frame === totalFrames - 1) {
        console.info(
          formatExportLogEntry('FrameRendered', {
            frame: `${frame + 1}/${totalFrames}`,
            drawMs: Math.round(tEncStart - tDrawStart),
            encodeMs: Math.round(tEncEnd - tEncStart),
            frameKb: Math.round(frameUrl.length / 1024),
            pendingKb: Math.round(pendingBatchBytes / 1024),
            jsHeapMb: readJsHeapMemoryMb(),
            elapsedMs: Math.round(tEncEnd - startedAt),
          })
        );
      }

      if (frame % 4 === 0 || frame === totalFrames - 1) {
        emit({
          step: 'rendering',
          pct: computePipelinePercent('streaming', frame + 1, totalFrames),
          title: 'Rendering Animation Frames',
          detail: `Rendering Frame ${frame + 1} / ${totalFrames}`,
          frameCurrent: frame + 1,
          frameTotal: totalFrames,
          batchCurrent: batchCountSent,
          batchTotal: estTotalBatches,
        });
        await new Promise((r) => setTimeout(r, 0));
      }

      if (
        pendingBatch.length >= maxBatchFrames ||
        pendingBatchBytes >= maxBatchBytes ||
        frame === totalFrames - 1
      ) {
        await flushBatch(frame);
      }
    }

    const encodeTitle =
      format === 'webm'
        ? 'Encoding Transparent WebM'
        : format === 'gif'
        ? 'Encoding Animated GIF'
        : 'Encoding H.264 MP4';

    emit({
      step: format === 'gif' ? 'palette' : 'encoding',
      pct: computePipelinePercent(format === 'gif' ? 'palette' : 'encoding', 0, totalFrames),
      title: format === 'gif' ? 'Generating Color Palette' : encodeTitle,
      detail:
        format === 'gif'
          ? 'Building optimal color palette across rendered frames...'
          : `Starting ${formatLabel} encoder (0 / ${totalFrames} frames)...`,
      frameCurrent: 0,
      frameTotal: totalFrames,
    });

    console.info(
      formatExportLogEntry('ServerEncodeStart', {
        jobId,
        format: formatLabel,
        totalFrames,
        batchesSent: batchCountSent,
        jsHeapMb: readJsHeapMemoryMb(),
        elapsedMs: Math.round(performance.now() - startedAt),
      })
    );

    const finishRes = await fetch(`/api/export/video/finish/${encodeURIComponent(jobId)}`, {
      method: 'POST',
      signal,
    });
    if (!finishRes.ok) {
      throw new Error(await readErrorMessage(finishRes, `${formatLabel} encoding failed.`));
    }

    const pollDeadline = Date.now() + 5 * 60 * 1000;
    let lastLoggedFrame = -1;
    let lastLoggedPhase = '';
    let pollCount = 0;

    while (true) {
      if (signal?.aborted) {
        throw new Error(`${formatLabel} export cancelled.`);
      }
      if (Date.now() > pollDeadline) {
        throw new Error(`${formatLabel} encoding timed out.`);
      }
      await new Promise((r) => setTimeout(r, 300));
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
        phase?: 'uploading' | 'palette' | 'encoding' | 'metadata' | 'done' | 'error' | 'cancelled';
        encodedFrame: number;
        totalFrames: number;
        error?: string;
      };

      pollCount += 1;
      const serverPhase = statusJson.phase ?? statusJson.status;

      if (
        statusJson.encodedFrame !== lastLoggedFrame ||
        serverPhase !== lastLoggedPhase ||
        pollCount % 10 === 0
      ) {
        lastLoggedFrame = statusJson.encodedFrame;
        lastLoggedPhase = serverPhase;
        console.info(
          formatExportLogEntry('EncodePoll', {
            jobId,
            status: statusJson.status,
            phase: serverPhase,
            encodedFrame: `${statusJson.encodedFrame}/${statusJson.totalFrames}`,
            jsHeapMb: readJsHeapMemoryMb(),
            elapsedMs: Math.round(performance.now() - startedAt),
          })
        );
      }

      if (statusJson.status === 'error') {
        throw new Error(statusJson.error || `${formatLabel} video encoding failed.`);
      }
      if (statusJson.status === 'done') {
        break;
      }

      if (serverPhase === 'palette') {
        emit({
          step: 'palette',
          pct: computePipelinePercent('palette', 0.5, 1),
          title: 'Generating Color Palette',
          detail: 'Analyzing colors across frames for crisp GIF palette...',
          frameCurrent: 0,
          frameTotal: statusJson.totalFrames,
        });
      } else if (serverPhase === 'metadata') {
        emit({
          step: 'metadata',
          pct: computePipelinePercent('metadata', 1, 1),
          title: 'Writing Metadata',
          detail: `Finalizing ${formatLabel} container headers & fast-start index...`,
          frameCurrent: statusJson.totalFrames,
          frameTotal: statusJson.totalFrames,
        });
      } else {
        const encPct = computePipelinePercent(
          'encoding',
          statusJson.encodedFrame,
          statusJson.totalFrames
        );
        emit({
          step: 'encoding',
          pct: encPct,
          title: encodeTitle,
          detail:
            statusJson.encodedFrame > 0
              ? `Encoding Frame ${statusJson.encodedFrame} / ${statusJson.totalFrames}`
              : `Initializing ${formatLabel} frame encoder...`,
          frameCurrent: statusJson.encodedFrame,
          frameTotal: statusJson.totalFrames,
        });
      }
    }

    emit({
      step: 'metadata',
      pct: computePipelinePercent('metadata', 1, 1),
      title: 'Writing Metadata',
      detail: `Finalizing ${formatLabel} stream & preparing download...`,
      frameCurrent: totalFrames,
      frameTotal: totalFrames,
    });

    const dlRes = await fetch(`/api/export/video/download/${encodeURIComponent(jobId)}`, {
      signal,
    });
    if (!dlRes.ok) {
      throw new Error(await readErrorMessage(dlRes, `Failed to download ${formatLabel}.`));
    }

    emit({
      step: 'downloading',
      pct: 98,
      title: `Downloading ${formatLabel}`,
      detail: `Saving ${filename} to your device...`,
      frameCurrent: totalFrames,
      frameTotal: totalFrames,
    });

    const blob = await dlRes.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 250);
    setTimeout(() => URL.revokeObjectURL(url), 15000);

    console.info(
      formatExportLogEntry('Completed', {
        jobId,
        format: formatLabel,
        filename,
        sizeKb: Math.round(blob.size / 1024),
        totalElapsedMs: Math.round(performance.now() - startedAt),
        jsHeapMb: readJsHeapMemoryMb(),
      })
    );

    emit({
      step: 'done',
      pct: 100,
      title: `${formatLabel} Export Complete`,
      detail: `Downloaded ${filename} (${Math.round(blob.size / 1024)} KB)`,
      frameCurrent: totalFrames,
      frameTotal: totalFrames,
    });
  } catch (err) {
    console.warn(
      formatExportLogEntry('AbortedOrFailed', {
        jobId,
        format: formatLabel,
        reason: err instanceof Error ? err.message : 'unknown',
        elapsedMs: Math.round(performance.now() - startedAt),
        jsHeapMb: readJsHeapMemoryMb(),
      })
    );
    cleanupRemoteJob();
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function exportCompositionToMp4(options: Mp4ExportOptions): Promise<void> {
  return exportCompositionVideo({ ...options, format: 'mp4' });
}
