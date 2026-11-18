import type { CompositionConfig, ExtractedLayer } from '../types/layers';
import { getBlendModeCanvasOperation } from './blendModes';
import { computeLayerFrameTransform } from './motionMath';
import {
  buildFrameTransformSignature,
  computeCompositionSegments,
  computeExportEtaAndRate,
  computeGifFramePlan,
  computeStreamingPipelinePercent,
  dataUrlToUint8Array,
  formatElapsedTime,
  formatExportLogEntry,
  packBinaryFrameBatch,
  readJsHeapMemoryMb,
  shouldPauseForServerBackpressure,
  type BinaryFrameItem,
  type ExportPauseController,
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
  pauseController?: ExportPauseController;
}

export interface VideoExportOptions extends Mp4ExportOptions {
  format?: VideoExportFormat;
}

/**
 * High-speed streaming video renderer:
 * - Pre-scales layer sprites once onto CPU-fast canvases (`willReadFrequently: true`)
 * - Processes composition in bounded sequential segments to keep memory flat on long timelines
 * - Supports cooperative pause/resume checkpoints between frames/segments and polling
 * - Skips identical settled frames via quantized transform signatures (`0ms` reuse)
 * - Streams compact binary batches concurrently into live FFmpeg `image2pipe`
 */
export async function exportCompositionVideo({
  layers,
  config,
  projectName,
  format = 'mp4',
  onProgress,
  onDetail,
  signal,
  pauseController,
}: VideoExportOptions): Promise<void> {
  const startedAt = performance.now();
  const formatLabel = format.toUpperCase();
  const activeLayers = [...layers]
    .filter((l) => l.visible && Boolean(l.previewDataUrl))
    .sort((a, b) => a.zIndex - b.zIndex);

  if (activeLayers.length === 0) {
    throw new Error(`No visible layers available to render ${formatLabel} video.`);
  }

  const timelineFrames = Math.max(1, config.durationInFrames);
  const gifPlan =
    format === 'gif'
      ? computeGifFramePlan(timelineFrames, config.fps, 15)
      : null;
  const exportFps = gifPlan ? gifPlan.gifFps : Math.max(10, Math.min(60, config.fps));
  const frameSchedule = gifPlan
    ? gifPlan.sourceFrameIndices
    : Array.from({ length: timelineFrames }, (_, i) => i);
  const totalExportFrames = frameSchedule.length;
  const segments = computeCompositionSegments(totalExportFrames);
  const totalSegments = Math.max(1, segments.length);

  let highestPct = 2;
  let lastPreviewDataUrl: string | undefined;

  const getActiveElapsedMs = () =>
    Math.max(
      0,
      Math.round(performance.now() - startedAt - (pauseController?.getTotalPausedMs() ?? 0))
    );

  const emit = (
    partial: Omit<
      ExportStageDetail,
      'kind' | 'formatLabel' | 'memoryMb' | 'elapsedMs' | 'previewDataUrl'
    > & { previewDataUrl?: string }
  ) => {
    const memoryMb = readJsHeapMemoryMb();
    const elapsedMs = getActiveElapsedMs();
    highestPct = Math.max(highestPct, partial.pct);
    if (partial.previewDataUrl) {
      lastPreviewDataUrl = partial.previewDataUrl;
    }
    const full: ExportStageDetail = {
      kind: 'video',
      formatLabel,
      exportFps,
      paused: Boolean(pauseController?.isPaused()),
      memoryMb,
      elapsedMs,
      ...partial,
      pct: partial.step === 'done' ? 100 : highestPct,
      previewDataUrl: partial.previewDataUrl ?? lastPreviewDataUrl,
    };
    onProgress?.(full.pct, full.detail);
    onDetail?.(full);
  };

  emit({
    step: 'preparing',
    pct: 2,
    title: 'Preparing Layer Sprites',
    detail: `Pre-scaling ${activeLayers.length} transparent layers across ${totalSegments} segments...`,
    frameCurrent: 0,
    frameTotal: totalExportFrames,
    renderedCurrent: 0,
    encodedCurrent: 0,
    dedupedFrames: 0,
    segmentCurrent: 1,
    segmentTotal: totalSegments,
    segmentFrameCurrent: 0,
    segmentFrameTotal: segments[0]?.frameCount ?? totalExportFrames,
    milestone: `Preparing ${activeLayers.length} layers (${totalSegments} sequential segments)`,
  });

  const maxDim = format === 'gif' ? 600 : format === 'webm' ? 768 : 1280;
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
      totalFrames: totalExportFrames,
      timelineFrames,
      segments: totalSegments,
      fps: exportFps,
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

  // Lightweight live preview canvas for transparent PNG pipelines so UI preview updates fast
  const previewCanvas = document.createElement('canvas');
  const previewScale = Math.min(1, 480 / Math.max(outWidth, outHeight));
  previewCanvas.width = Math.max(2, Math.round(outWidth * previewScale));
  previewCanvas.height = Math.max(2, Math.round(outHeight * previewScale));
  const previewCtx = previewCanvas.getContext('2d', { willReadFrequently: true });

  const preserveAlpha =
    (format === 'webm' || format === 'gif') && config.backgroundType === 'transparent';
  const bgFill =
    config.backgroundType === 'white'
      ? '#FFFFFF'
      : config.backgroundType === 'custom'
      ? config.customBgColor
      : '#0D1017';

  const encodePng = format === 'gif' || (format === 'webm' && preserveAlpha);
  const safeBase =
    projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') ||
    'layer-motion-animation';
  const filename = `${safeBase}.${format}`;

  emit({
    step: 'preparing',
    pct: 4,
    title: 'Starting Live Encoder Pipeline',
    detail: `Initializing live ${formatLabel} FFmpeg stream (${outWidth}×${outHeight} @ ${exportFps}fps)...`,
    frameCurrent: 0,
    frameTotal: totalExportFrames,
    renderedCurrent: 0,
    encodedCurrent: 0,
    dedupedFrames: 0,
    segmentCurrent: 1,
    segmentTotal: totalSegments,
    segmentFrameCurrent: 0,
    segmentFrameTotal: segments[0]?.frameCount ?? totalExportFrames,
    milestone: `Opened live ${formatLabel} stream (${outWidth}×${outHeight} @ ${exportFps} fps)`,
  });

  const startRes = await fetch('/api/export/video/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      format,
      fps: exportFps,
      totalFrames: totalExportFrames,
      transparent: preserveAlpha,
      ext: encodePng ? 'png' : 'jpg',
      filename,
      streaming: true,
    }),
    signal,
  });

  if (!startRes.ok) {
    throw new Error(await readErrorMessage(startRes, `Failed to start ${formatLabel} export.`));
  }

  const { jobId, streamingPipe } = (await startRes.json()) as {
    jobId: string;
    streamingPipe?: boolean;
  };
  console.info(
    formatExportLogEntry('JobInitialized', {
      jobId,
      format: formatLabel,
      streamingPipe: Boolean(streamingPipe),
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

  // Concurrent binary batch queue (up to 3 uploads in flight so rendering overlaps with HTTP + FFmpeg)
  const maxBatchFrames = encodePng ? 8 : 16;
  const maxBatchBytes = 900_000;
  const maxInFlightUploads = 3;
  const estTotalBatches = Math.max(1, Math.ceil(totalExportFrames / maxBatchFrames));

  let pendingBatch: BinaryFrameItem[] = [];
  let pendingBatchBytes = 0;
  let batchCountQueued = 0;
  let serverEncodedFrame = 0;
  let serverQueuedPipeFrames = 0;
  let dedupedFrames = 0;
  const inFlightUploads = new Set<Promise<void>>();

  const sendBinaryBatch = async (
    batchItems: BinaryFrameItem[],
    batchNum: number,
    byteTotal: number
  ) => {
    if (signal?.aborted) {
      throw new Error(`${formatLabel} export cancelled.`);
    }
    const uploadStart = performance.now();
    const packed = packBinaryFrameBatch(batchItems);
    const chunkRes = await fetch(`/api/export/video/chunk-bin/${encodeURIComponent(jobId)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: packed,
      signal,
    });
    if (!chunkRes.ok) {
      throw new Error(
        await readErrorMessage(chunkRes, `Failed streaming ${formatLabel} frame batch.`)
      );
    }
    const chunkJson = (await chunkRes.json()) as {
      encodedFrame?: number;
      receivedFrames?: number;
      queuedPipeFrames?: number;
    };
    if (typeof chunkJson.encodedFrame === 'number') {
      serverEncodedFrame = Math.max(serverEncodedFrame, chunkJson.encodedFrame);
    }
    if (typeof chunkJson.queuedPipeFrames === 'number') {
      serverQueuedPipeFrames = chunkJson.queuedPipeFrames;
    }
    const uploadMs = Math.round(performance.now() - uploadStart);
    console.info(
      formatExportLogEntry('ChunkUploaded', {
        jobId,
        batch: batchNum,
        frames: batchItems.length,
        payloadKb: Math.round(byteTotal / 1024),
        uploadMs,
        encodedFrame: serverEncodedFrame,
        queuedPipeFrames: serverQueuedPipeFrames,
        jsHeapMb: readJsHeapMemoryMb(),
      })
    );
  };

  const enqueueBatch = async (forceWaitAll = false) => {
    if (pendingBatch.length > 0) {
      while (inFlightUploads.size >= maxInFlightUploads) {
        await Promise.race(inFlightUploads);
      }
      const batchItems = pendingBatch;
      const batchBytes = pendingBatchBytes;
      pendingBatch = [];
      pendingBatchBytes = 0;
      batchCountQueued += 1;
      const batchNum = batchCountQueued;

      const uploadPromise = sendBinaryBatch(batchItems, batchNum, batchBytes).finally(() => {
        inFlightUploads.delete(uploadPromise);
      });
      inFlightUploads.add(uploadPromise);
    }

    if (forceWaitAll && inFlightUploads.size > 0) {
      await Promise.all(inFlightUploads);
    }
  };

  const waitForSegmentBackpressure = async (
    segmentNumber: number,
    segmentFrameCount: number,
    renderedSoFar: number
  ) => {
    if (!streamingPipe) return;
    let checks = 0;
    while (
      shouldPauseForServerBackpressure(serverQueuedPipeFrames, segmentFrameCount) &&
      checks < 60
    ) {
      if (signal?.aborted) {
        throw new Error(`${formatLabel} export cancelled.`);
      }
      if (pauseController?.isPaused()) {
        await pauseController.waitIfPaused(signal);
        if (signal?.aborted) {
          throw new Error(`${formatLabel} export cancelled.`);
        }
      }
      checks += 1;
      await new Promise((r) => setTimeout(r, 150));
      if (signal?.aborted) {
        throw new Error(`${formatLabel} export cancelled.`);
      }
      const statusRes = await fetch(`/api/export/video/status/${encodeURIComponent(jobId)}`, {
        signal,
      });
      if (!statusRes.ok) break;
      const st = (await statusRes.json()) as {
        encodedFrame?: number;
        queuedPipeFrames?: number;
        status?: string;
        error?: string;
      };
      if (st.status === 'error') {
        throw new Error(st.error || `${formatLabel} video encoding failed.`);
      }
      if (typeof st.encodedFrame === 'number') {
        serverEncodedFrame = Math.max(serverEncodedFrame, st.encodedFrame);
      }
      serverQueuedPipeFrames = st.queuedPipeFrames ?? 0;

      const elapsedNow = getActiveElapsedMs();
      const rate = computeExportEtaAndRate({
        completedUnits: Math.max(1, renderedSoFar),
        totalUnits: totalExportFrames,
        elapsedMs: elapsedNow,
      });
      emit({
        step: 'encoding',
        pct: computeStreamingPipelinePercent({
          renderedFrames: renderedSoFar,
          encodedFrames: serverEncodedFrame,
          totalFrames: totalExportFrames,
        }),
        title: `Segment ${segmentNumber}/${totalSegments} Encoder Pacing`,
        detail: `Flushed Segment ${segmentNumber}/${totalSegments} · FFmpeg caught up to frame ${serverEncodedFrame}/${totalExportFrames}`,
        frameCurrent: renderedSoFar,
        frameTotal: totalExportFrames,
        renderedCurrent: renderedSoFar,
        encodedCurrent: serverEncodedFrame,
        segmentCurrent: segmentNumber,
        segmentTotal: totalSegments,
        segmentFrameCurrent: segmentFrameCount,
        segmentFrameTotal: segmentFrameCount,
        dedupedFrames,
        fpsRate: rate.unitsPerSec,
        etaMs: rate.etaMs,
      });
    }
  };

  const checkpointPause = async (params: {
    renderedSoFar: number;
    segmentNumber: number;
    segmentLocalCurrent: number;
    segmentFrameTotal: number;
    stageLabel: 'rendering' | 'encoding';
  }): Promise<boolean> => {
    if (!pauseController?.isPaused()) return false;
    const prePausePct = highestPct;
    console.info(
      formatExportLogEntry('Paused', {
        jobId,
        segment: `${params.segmentNumber}/${totalSegments}`,
        frame: `${params.renderedSoFar}/${totalExportFrames}`,
        encodedServer: serverEncodedFrame,
        activeElapsedMs: getActiveElapsedMs(),
      })
    );
    emit({
      step: 'paused',
      paused: true,
      pct: prePausePct,
      title: `Export Paused · Segment ${params.segmentNumber}/${totalSegments}`,
      detail: `Encoding halted cleanly at frame ${params.renderedSoFar}/${totalExportFrames}. Resume anytime or return to studio.`,
      frameCurrent: params.renderedSoFar,
      frameTotal: totalExportFrames,
      renderedCurrent: params.renderedSoFar,
      encodedCurrent: serverEncodedFrame,
      segmentCurrent: params.segmentNumber,
      segmentTotal: totalSegments,
      segmentFrameCurrent: params.segmentLocalCurrent,
      segmentFrameTotal: params.segmentFrameTotal,
      dedupedFrames,
      etaMs: null,
      milestone: `Paused cleanly at Segment ${params.segmentNumber}/${totalSegments} (frame ${params.renderedSoFar}/${totalExportFrames})`,
    });

    const pausedDeltaMs = await pauseController.waitIfPaused(signal);
    if (signal?.aborted) {
      throw new Error(`${formatLabel} export cancelled.`);
    }

    console.info(
      formatExportLogEntry('Resumed', {
        jobId,
        segment: `${params.segmentNumber}/${totalSegments}`,
        frame: `${params.renderedSoFar}/${totalExportFrames}`,
        pausedDeltaMs,
      })
    );
    const rateNow = computeExportEtaAndRate({
      completedUnits: Math.max(1, params.renderedSoFar),
      totalUnits: totalExportFrames,
      elapsedMs: getActiveElapsedMs(),
    });
    emit({
      step: params.stageLabel,
      paused: false,
      pct: prePausePct,
      title: `Resuming Segment ${params.segmentNumber}/${totalSegments}`,
      detail: `Resumed live ${formatLabel} export at frame ${params.renderedSoFar}/${totalExportFrames}...`,
      frameCurrent: params.renderedSoFar,
      frameTotal: totalExportFrames,
      renderedCurrent: params.renderedSoFar,
      encodedCurrent: serverEncodedFrame,
      segmentCurrent: params.segmentNumber,
      segmentTotal: totalSegments,
      segmentFrameCurrent: params.segmentLocalCurrent,
      segmentFrameTotal: params.segmentFrameTotal,
      dedupedFrames,
      fpsRate: rateNow.unitsPerSec,
      etaMs: rateNow.etaMs,
      milestone: `Resumed export after ${formatElapsedTime(pausedDeltaMs)} pause`,
    });
    return true;
  };

  let lastSignature: string | null = null;
  let hasPriorFrame = false;
  let lastFrameDataUrl: string | undefined;

  try {
    // Process timeline in sequential bounded segments to keep client & server RAM bounded on long exports
    for (const seg of segments) {
      if (signal?.aborted) {
        throw new Error(`${formatLabel} export cancelled.`);
      }
      await checkpointPause({
        renderedSoFar: seg.startIndex,
        segmentNumber: seg.segmentNumber,
        segmentLocalCurrent: 0,
        segmentFrameTotal: seg.frameCount,
        stageLabel: serverEncodedFrame > 0 ? 'encoding' : 'rendering',
      });

      console.info(
        formatExportLogEntry('SegmentStart', {
          jobId,
          segment: `${seg.segmentNumber}/${seg.totalSegments}`,
          range: `${seg.startIndex + 1}-${seg.endIndex}`,
          segmentFrames: seg.frameCount,
          jsHeapMb: readJsHeapMemoryMb(),
          elapsedMs: getActiveElapsedMs(),
        })
      );

      for (let exportIdx = seg.startIndex; exportIdx < seg.endIndex; exportIdx++) {
        if (signal?.aborted) {
          throw new Error(`${formatLabel} export cancelled.`);
        }
        await checkpointPause({
          renderedSoFar: exportIdx,
          segmentNumber: seg.segmentNumber,
          segmentLocalCurrent: exportIdx - seg.startIndex,
          segmentFrameTotal: seg.frameCount,
          stageLabel: serverEncodedFrame > 0 ? 'encoding' : 'rendering',
        });

        const sourceFrame = frameSchedule[exportIdx];
        const segLocalCurrent = exportIdx - seg.startIndex + 1;
        const tDrawStart = performance.now();

        const frameTransforms = loadedImages.map(({ layer, sprite, drawW, drawH }) => ({
          layer,
          sprite,
          drawW,
          drawH,
          tf: computeLayerFrameTransform(layer.motion, sourceFrame, config.fps, timelineFrames),
        }));

        const sig = buildFrameTransformSignature(
          frameTransforms.map((item) => ({
            layerId: item.layer.id,
            ...item.tf,
          }))
        );

        let frameBytes: Uint8Array;
        let isRepeatFrame = false;
        let drawMs = 0;
        let encodeMs = 0;
        let previewForFrame: string | undefined;

        if (sig === lastSignature && hasPriorFrame && exportIdx > 0) {
          // 0-byte repeat marker: server pipe/disk encoder reuses previous encoded buffer with zero network transfer
          frameBytes = new Uint8Array(0);
          isRepeatFrame = true;
          dedupedFrames += 1;
        } else {
          ctx.save();
          if (preserveAlpha) {
            ctx.clearRect(0, 0, outWidth, outHeight);
          } else {
            ctx.fillStyle = bgFill;
            ctx.fillRect(0, 0, outWidth, outHeight);
          }

          for (const { layer, sprite, drawW, drawH, tf } of frameTransforms) {
            if (tf.opacity <= 0.005) continue;

            const cx = (layer.bbox.x + layer.bbox.width / 2) * renderScaleX;
            const cy = (layer.bbox.y + layer.bbox.height / 2) * renderScaleY;

            ctx.save();
            ctx.globalAlpha = tf.opacity;
            ctx.globalCompositeOperation = getBlendModeCanvasOperation(layer.blendMode);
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
            : canvas.toDataURL('image/jpeg', 0.85);
          const tEncEnd = performance.now();

          drawMs = Math.round(tEncStart - tDrawStart);
          encodeMs = Math.round(tEncEnd - tEncStart);
          frameBytes = dataUrlToUint8Array(frameUrl);
          lastSignature = sig;
          hasPriorFrame = true;
          lastFrameDataUrl = frameUrl;
        }

        // Capture lightweight UI preview every 4 newly rendered frames (or segment/timeline bounds)
        if (
          !isRepeatFrame &&
          (exportIdx === seg.startIndex ||
            exportIdx % 4 === 0 ||
            exportIdx === seg.endIndex - 1)
        ) {
          if (!encodePng && lastFrameDataUrl) {
            previewForFrame = lastFrameDataUrl;
          } else if (previewCtx) {
            previewCtx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
            if (!preserveAlpha) {
              previewCtx.fillStyle = bgFill;
              previewCtx.fillRect(0, 0, previewCanvas.width, previewCanvas.height);
            }
            previewCtx.drawImage(canvas, 0, 0, previewCanvas.width, previewCanvas.height);
            previewForFrame = previewCanvas.toDataURL('image/png');
          }
        }

        pendingBatch.push({ index: exportIdx, bytes: frameBytes });
        pendingBatchBytes += frameBytes.byteLength;

        if (
          exportIdx === 0 ||
          (exportIdx + 1) % 15 === 0 ||
          exportIdx === seg.endIndex - 1
        ) {
          console.info(
            formatExportLogEntry('FrameRendered', {
              segment: `${seg.segmentNumber}/${seg.totalSegments}`,
              frame: `${exportIdx + 1}/${totalExportFrames}`,
              dedupedFrames,
              drawMs,
              encodeMs,
              frameKb: Math.round(frameBytes.byteLength / 1024),
              encodedServer: serverEncodedFrame,
              jsHeapMb: readJsHeapMemoryMb(),
              elapsedMs: Math.round(performance.now() - startedAt),
            })
          );
        }

        // Flush batch cleanly on size/count limit or end of the current sequential segment
        if (
          pendingBatch.length >= maxBatchFrames ||
          pendingBatchBytes >= maxBatchBytes ||
          exportIdx === seg.endIndex - 1
        ) {
          await enqueueBatch(false);
        }

        if (exportIdx % 4 === 0 || exportIdx === seg.endIndex - 1) {
          const elapsedNow = getActiveElapsedMs();
          const rate = computeExportEtaAndRate({
            completedUnits: Math.max(1, exportIdx + 1),
            totalUnits: totalExportFrames,
            elapsedMs: elapsedNow,
          });
          const pct = computeStreamingPipelinePercent({
            renderedFrames: exportIdx + 1,
            encodedFrames: serverEncodedFrame,
            totalFrames: totalExportFrames,
          });
          emit({
            step: serverEncodedFrame > 0 ? 'encoding' : 'rendering',
            pct,
            title:
              serverEncodedFrame > 0
                ? `Segment ${seg.segmentNumber}/${seg.totalSegments} · Live ${formatLabel}`
                : `Segment ${seg.segmentNumber}/${seg.totalSegments} · Rendering`,
            detail: `Segment ${seg.segmentNumber}/${seg.totalSegments} (${segLocalCurrent}/${seg.frameCount}) · Rendered ${exportIdx + 1}/${totalExportFrames} · Encoded ${serverEncodedFrame}/${totalExportFrames}`,
            frameCurrent: exportIdx + 1,
            frameTotal: totalExportFrames,
            renderedCurrent: exportIdx + 1,
            encodedCurrent: serverEncodedFrame,
            batchCurrent: batchCountQueued,
            batchTotal: estTotalBatches,
            segmentCurrent: seg.segmentNumber,
            segmentTotal: seg.totalSegments,
            segmentFrameCurrent: segLocalCurrent,
            segmentFrameTotal: seg.frameCount,
            dedupedFrames,
            fpsRate: rate.unitsPerSec,
            etaMs: rate.etaMs,
            previewDataUrl: previewForFrame,
            milestone:
              exportIdx === 0
                ? `Started Segment 1/${seg.totalSegments} synthesis`
                : dedupedFrames > 0 && exportIdx === totalExportFrames - 1
                ? `Instant-cached ${dedupedFrames} identical hold frames (0 ms)`
                : undefined,
          });
          await new Promise((r) => setTimeout(r, 0));
        }
      }

      // Drain and synchronize the active segment before moving to the next segment
      await enqueueBatch(true);
      await waitForSegmentBackpressure(seg.segmentNumber, seg.frameCount, seg.endIndex);

      // Explicitly release transient segment data URLs and yield briefly for browser GC headroom
      lastFrameDataUrl = undefined;
      pendingBatch = [];
      pendingBatchBytes = 0;

      console.info(
        formatExportLogEntry('SegmentCompleted', {
          jobId,
          segment: `${seg.segmentNumber}/${seg.totalSegments}`,
          rendered: `${seg.endIndex}/${totalExportFrames}`,
          encodedServer: serverEncodedFrame,
          queuedPipeFrames: serverQueuedPipeFrames,
          dedupedFrames,
          jsHeapMb: readJsHeapMemoryMb(),
          elapsedMs: getActiveElapsedMs(),
        })
      );

      if (seg.segmentNumber < seg.totalSegments) {
        const segElapsed = getActiveElapsedMs();
        const segRate = computeExportEtaAndRate({
          completedUnits: Math.max(1, seg.endIndex),
          totalUnits: totalExportFrames,
          elapsedMs: segElapsed,
        });
        emit({
          step: serverEncodedFrame > 0 ? 'encoding' : 'rendering',
          pct: computeStreamingPipelinePercent({
            renderedFrames: seg.endIndex,
            encodedFrames: serverEncodedFrame,
            totalFrames: totalExportFrames,
          }),
          title: `Segment ${seg.segmentNumber}/${seg.totalSegments} Flushed`,
          detail: `Completed Segment ${seg.segmentNumber}/${seg.totalSegments} · Starting next segment...`,
          frameCurrent: seg.endIndex,
          frameTotal: totalExportFrames,
          renderedCurrent: seg.endIndex,
          encodedCurrent: serverEncodedFrame,
          segmentCurrent: seg.segmentNumber,
          segmentTotal: seg.totalSegments,
          segmentFrameCurrent: seg.frameCount,
          segmentFrameTotal: seg.frameCount,
          dedupedFrames,
          fpsRate: segRate.unitsPerSec,
          etaMs: segRate.etaMs,
          milestone: `Flushed Segment ${seg.segmentNumber}/${seg.totalSegments} (frames ${seg.startIndex + 1}–${seg.endIndex})`,
        });
        await new Promise((r) => setTimeout(r, 8));
      }
    }

    const encodeTitle =
      format === 'webm'
        ? 'Encoding Transparent WebM'
        : format === 'gif'
        ? 'Encoding Animated GIF'
        : 'Encoding H.264 MP4';

    console.info(
      formatExportLogEntry('ServerEncodeStart', {
        jobId,
        format: formatLabel,
        totalFrames: totalExportFrames,
        segments: totalSegments,
        dedupedFrames,
        batchesSent: batchCountQueued,
        alreadyEncoded: serverEncodedFrame,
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

    let lastProgressAt = Date.now();
    let lastObservedFrame = serverEncodedFrame;
    let lastLoggedPhase = '';
    let pollCount = 0;

    while (true) {
      if (signal?.aborted) {
        throw new Error(`${formatLabel} export cancelled.`);
      }
      const didPauseInPoll = await checkpointPause({
        renderedSoFar: totalExportFrames,
        segmentNumber: totalSegments,
        segmentLocalCurrent: segments[totalSegments - 1]?.frameCount ?? totalExportFrames,
        segmentFrameTotal: segments[totalSegments - 1]?.frameCount ?? totalExportFrames,
        stageLabel: 'encoding',
      });
      if (didPauseInPoll) {
        lastProgressAt = Date.now();
      }
      if (Date.now() - lastProgressAt > 120_000) {
        throw new Error(`${formatLabel} encoding stalled without encoder progress.`);
      }
      await new Promise((r) => setTimeout(r, 220));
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
        receivedFrames?: number;
        encodedFrame: number;
        totalFrames: number;
        error?: string;
      };

      pollCount += 1;
      const serverPhase = statusJson.phase ?? statusJson.status;
      if (
        statusJson.encodedFrame > lastObservedFrame ||
        serverPhase !== lastLoggedPhase
      ) {
        lastProgressAt = Date.now();
      }

      if (
        statusJson.encodedFrame !== lastObservedFrame ||
        serverPhase !== lastLoggedPhase ||
        pollCount % 10 === 0
      ) {
        lastObservedFrame = statusJson.encodedFrame;
        lastLoggedPhase = serverPhase;
        console.info(
          formatExportLogEntry('EncodePoll', {
            jobId,
            status: statusJson.status,
            phase: serverPhase,
            encodedFrame: `${statusJson.encodedFrame}/${statusJson.totalFrames}`,
            jsHeapMb: readJsHeapMemoryMb(),
            elapsedMs: getActiveElapsedMs(),
          })
        );
      }

      if (statusJson.status === 'error') {
        throw new Error(statusJson.error || `${formatLabel} video encoding failed.`);
      }
      if (statusJson.status === 'done') {
        break;
      }

      const elapsedNow = getActiveElapsedMs();
      const rate = computeExportEtaAndRate({
        completedUnits: Math.max(1, statusJson.encodedFrame),
        totalUnits: statusJson.totalFrames,
        elapsedMs: elapsedNow,
      });

      if (serverPhase === 'palette') {
        emit({
          step: 'palette',
          pct: computeStreamingPipelinePercent({
            renderedFrames: totalExportFrames,
            encodedFrames: statusJson.encodedFrame,
            totalFrames: totalExportFrames,
            serverPhase: 'palette',
          }),
          title: 'Generating Color Palette',
          detail: 'Analyzing colors across frames for crisp GIF palette...',
          frameCurrent: totalExportFrames,
          frameTotal: totalExportFrames,
          renderedCurrent: totalExportFrames,
          encodedCurrent: statusJson.encodedFrame,
          dedupedFrames,
          segmentCurrent: totalSegments,
          segmentTotal: totalSegments,
          fpsRate: rate.unitsPerSec,
          etaMs: rate.etaMs,
          milestone: 'Optimizing adaptive GIF color palette',
        });
      } else if (serverPhase === 'metadata') {
        emit({
          step: 'metadata',
          pct: 96,
          title: 'Writing Metadata & Fast-Start Index',
          detail: `Finalizing ${formatLabel} container headers...`,
          frameCurrent: statusJson.totalFrames,
          frameTotal: statusJson.totalFrames,
          renderedCurrent: totalExportFrames,
          encodedCurrent: statusJson.totalFrames,
          dedupedFrames,
          segmentCurrent: totalSegments,
          segmentTotal: totalSegments,
          fpsRate: rate.unitsPerSec,
          etaMs: 300,
          milestone: `Writing ${formatLabel} container headers & moov atom`,
        });
      } else {
        const encPct = computeStreamingPipelinePercent({
          renderedFrames: totalExportFrames,
          encodedFrames: statusJson.encodedFrame,
          totalFrames: totalExportFrames,
          serverPhase: 'encoding',
        });
        emit({
          step: 'encoding',
          pct: encPct,
          title: encodeTitle,
          detail: `Encoding Frame ${statusJson.encodedFrame} / ${statusJson.totalFrames}`,
          frameCurrent: statusJson.encodedFrame,
          frameTotal: statusJson.totalFrames,
          renderedCurrent: totalExportFrames,
          encodedCurrent: statusJson.encodedFrame,
          dedupedFrames,
          segmentCurrent: totalSegments,
          segmentTotal: totalSegments,
          fpsRate: rate.unitsPerSec,
          etaMs: rate.etaMs,
        });
      }
    }

    emit({
      step: 'metadata',
      pct: 97,
      title: 'Finalizing Stream & Container',
      detail: `Preparing ${filename} for download...`,
      frameCurrent: totalExportFrames,
      frameTotal: totalExportFrames,
      renderedCurrent: totalExportFrames,
      encodedCurrent: totalExportFrames,
      dedupedFrames,
      etaMs: 200,
    });

    const dlRes = await fetch(`/api/export/video/download/${encodeURIComponent(jobId)}`, {
      signal,
    });
    if (!dlRes.ok) {
      throw new Error(await readErrorMessage(dlRes, `Failed to download ${formatLabel}.`));
    }

    emit({
      step: 'downloading',
      pct: 99,
      title: `Downloading ${formatLabel}`,
      detail: `Saving ${filename} to your device...`,
      frameCurrent: totalExportFrames,
      frameTotal: totalExportFrames,
      renderedCurrent: totalExportFrames,
      encodedCurrent: totalExportFrames,
      dedupedFrames,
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

    const totalMs = getActiveElapsedMs();
    const finalRate = computeExportEtaAndRate({
      completedUnits: totalExportFrames,
      totalUnits: totalExportFrames,
      elapsedMs: totalMs,
    });

    console.info(
      formatExportLogEntry('Completed', {
        jobId,
        format: formatLabel,
        filename,
        sizeKb: Math.round(blob.size / 1024),
        dedupedFrames,
        totalElapsedMs: totalMs,
        jsHeapMb: readJsHeapMemoryMb(),
      })
    );

    emit({
      step: 'done',
      pct: 100,
      title: `${formatLabel} Export Complete`,
      detail: `Saved ${filename} (${Math.round(blob.size / 1024)} KB)`,
      frameCurrent: totalExportFrames,
      frameTotal: totalExportFrames,
      renderedCurrent: totalExportFrames,
      encodedCurrent: totalExportFrames,
      dedupedFrames,
      segmentCurrent: totalSegments,
      segmentTotal: totalSegments,
      fpsRate: finalRate.unitsPerSec,
      etaMs: 0,
      outputBytes: blob.size,
      milestone: `Export complete · ${filename} ready`,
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
    lastFrameDataUrl = undefined;
    pendingBatch = [];
    canvas.width = 0;
    canvas.height = 0;
    previewCanvas.width = 0;
    previewCanvas.height = 0;
    for (const item of loadedImages) {
      if (item.sprite instanceof HTMLCanvasElement) {
        item.sprite.width = 0;
        item.sprite.height = 0;
      }
    }
  }
}

export async function exportCompositionToMp4(options: Mp4ExportOptions): Promise<void> {
  return exportCompositionVideo({ ...options, format: 'mp4' });
}
