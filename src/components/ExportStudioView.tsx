import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  FileArchive,
  Film,
  Layers,
  Lock,
  Pause,
  Play,
  ShieldCheck,
  X,
  Zap,
} from 'lucide-react';
import type { CompositionConfig } from '../types/layers';
import {
  formatElapsedTime,
  type ExportStageDetail,
  type ExportStepId,
} from '../utils/videoExportHelpers';

export interface ExportMilestoneItem {
  id: number;
  text: string;
  elapsedLabel: string;
}

interface ExportStudioViewProps {
  detail: ExportStageDetail;
  config: CompositionConfig;
  projectName: string;
  isExporting: boolean;
  isPaused?: boolean;
  lockNudge: boolean;
  milestones: ExportMilestoneItem[];
  onPause?: () => void;
  onResume?: () => void;
  onReturnToStudio?: () => void;
  onCancel?: () => void;
  onBackToAssets: () => void;
  onDoneClose: () => void;
}

interface PipelineStageItem {
  id: string;
  label: string;
  steps: ExportStepId[];
}

function getStagesForDetail(detail: ExportStageDetail): PipelineStageItem[] {
  if (detail.kind === 'zip') {
    return [
      { id: 'prep', label: 'Collect PNGs', steps: ['preparing'] },
      { id: 'meta', label: 'Code & Manifest', steps: ['metadata'] },
      { id: 'zip', label: 'Compress ZIP', steps: ['compressing'] },
      { id: 'dl', label: 'Save File', steps: ['downloading', 'done'] },
    ];
  }
  if (detail.formatLabel === 'GIF') {
    return [
      { id: 'prep', label: 'Prepare', steps: ['preparing'] },
      { id: 'stream', label: 'Render', steps: ['rendering', 'uploading'] },
      { id: 'enc', label: 'Palette & GIF', steps: ['palette', 'encoding'] },
      { id: 'meta', label: 'Finalize', steps: ['metadata'] },
      { id: 'dl', label: 'Download', steps: ['downloading', 'done'] },
    ];
  }
  return [
    { id: 'prep', label: 'Prepare', steps: ['preparing'] },
    { id: 'stream', label: 'Render', steps: ['rendering', 'uploading'] },
    { id: 'enc', label: `Encode ${detail.formatLabel}`, steps: ['encoding'] },
    { id: 'meta', label: 'Finalize', steps: ['metadata'] },
    { id: 'dl', label: 'Download', steps: ['downloading', 'done'] },
  ];
}

export const ExportStudioView: React.FC<ExportStudioViewProps> = ({
  detail,
  config,
  projectName,
  isExporting,
  isPaused = false,
  lockNudge,
  milestones,
  onPause,
  onResume,
  onReturnToStudio,
  onCancel,
  onBackToAssets,
  onDoneClose,
}) => {
  const isComplete = detail.step === 'done';
  const pausedState = Boolean(isPaused || detail.paused || detail.step === 'paused');
  const [liveElapsedMs, setLiveElapsedMs] = useState<number>(detail.elapsedMs ?? 0);

  useEffect(() => {
    if (typeof detail.elapsedMs === 'number') {
      setLiveElapsedMs(detail.elapsedMs);
    }
  }, [detail.elapsedMs]);

  useEffect(() => {
    if (!isExporting || pausedState || isComplete) return;
    const baseElapsed = detail.elapsedMs ?? 0;
    const tickStart = performance.now();
    const timer = window.setInterval(() => {
      setLiveElapsedMs(baseElapsed + (performance.now() - tickStart));
    }, 100);
    return () => window.clearInterval(timer);
  }, [isExporting, pausedState, isComplete, detail.elapsedMs]);

  const totalUnits = Math.max(1, detail.frameTotal ?? 1);
  const renderedUnits = Math.min(
    totalUnits,
    detail.renderedCurrent ?? detail.frameCurrent ?? 0
  );
  const encodedUnits = Math.min(
    totalUnits,
    detail.encodedCurrent ?? (isComplete ? totalUnits : 0)
  );
  const renderedPct = Math.round((renderedUnits / totalUnits) * 100);
  const encodedPct = Math.round((encodedUnits / totalUnits) * 100);

  const stages = getStagesForDetail(detail);
  const resolvedStageStep: ExportStepId =
    detail.step === 'paused' ? (encodedUnits > 0 ? 'encoding' : 'rendering') : detail.step;
  const activeStageIndex = stages.findIndex((s) => s.steps.includes(resolvedStageStep));

  const pct = Math.max(0, Math.min(100, Math.round(detail.pct)));
  const ringRadius = 46;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - pct / 100);

  const rateLabel =
    detail.kind === 'zip'
      ? `${renderedUnits}/${totalUnits} PNGs`
      : pausedState
      ? 'Halted'
      : detail.fpsRate && detail.fpsRate > 0
      ? `${detail.fpsRate.toFixed(1)} fps`
      : 'Warming up';

  const etaLabel = isComplete
    ? 'Completed'
    : pausedState
    ? 'Paused'
    : typeof detail.etaMs === 'number' && detail.etaMs > 0
    ? `~${formatElapsedTime(detail.etaMs)}`
    : detail.etaMs === 0
    ? 'Finalizing'
    : 'Estimating...';

  const savedOrSizeLabel = isComplete && detail.outputBytes
    ? `${Math.round(detail.outputBytes / 1024)} KB`
    : detail.kind === 'zip'
    ? 'DEFLATE Fast'
    : `${detail.dedupedFrames ?? 0} cached`;

  const savedOrSizeTitle = isComplete && detail.outputBytes
    ? 'File Size'
    : detail.kind === 'zip'
    ? 'Compression'
    : 'Instant Cached';

  return (
    <div
      data-testid="export-studio-view"
      className="export-studio-enter flex-1 min-h-0 flex flex-col overflow-y-auto bg-zinc-50/70 dark:bg-[#0B0D12]"
    >
      {/* Top Workspace Lock / Pause Strip */}
      <div
        className={`px-4 sm:px-6 py-2.5 border-b border-zinc-200 dark:border-white/[0.06] flex flex-wrap items-center justify-between gap-2 text-xs transition-colors ${
          lockNudge
            ? 'bg-orange-500/15 text-orange-900 dark:text-orange-200 export-lock-nudge'
            : isComplete
            ? 'bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
            : pausedState
            ? 'bg-amber-500/12 text-amber-900 dark:text-amber-200'
            : 'bg-white/80 dark:bg-[#10131A] text-zinc-600 dark:text-zinc-300'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {isComplete ? (
            <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          ) : pausedState ? (
            <Pause className="w-3.5 h-3.5 text-amber-500 shrink-0" />
          ) : (
            <Lock className="w-3.5 h-3.5 text-orange-500 shrink-0" />
          )}
          <span className="truncate font-medium">
            {isComplete
              ? 'Export finalized cleanly. Your workspace is ready to unlock.'
              : pausedState
              ? 'Export paused — heavy rendering halted. Return to the studio UI or resume anytime.'
              : lockNudge
              ? 'Export in progress — pause or cancel below before returning to the studio.'
              : 'Workspace editing locked during export to protect layer timing and frame accuracy.'}
          </span>
        </div>
        <div className="flex items-center gap-2 font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400 shrink-0">
          <span>{detail.formatLabel}</span>
          <span aria-hidden="true">·</span>
          <span>
            {config.width}×{config.height}
          </span>
          <span aria-hidden="true">·</span>
          <span>{formatElapsedTime(liveElapsedMs)}</span>
        </div>
      </div>

      {/* Main Split Studio Stage */}
      <div className="flex-1 p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left: Live Animated Frame Monitor */}
        <div className="lg:col-span-6 flex flex-col justify-between rounded-xl border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#0E1118] overflow-hidden">
          <div className="px-4 py-2.5 border-b border-zinc-200 dark:border-white/[0.06] flex items-center justify-between text-xs">
            <div className="flex items-center gap-2 font-medium text-zinc-900 dark:text-zinc-100 truncate">
              {detail.kind === 'zip' ? (
                <FileArchive className="w-3.5 h-3.5 text-orange-500 shrink-0" />
              ) : (
                <Film className="w-3.5 h-3.5 text-orange-500 shrink-0" />
              )}
              <span className="truncate">{projectName || 'LayerMotion Scene'}</span>
            </div>
            <span className="font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400 shrink-0">
              {detail.kind === 'zip'
                ? `Asset ${renderedUnits}/${totalUnits}`
                : `Frame ${renderedUnits}/${totalUnits}`}
            </span>
          </div>

          <div className="flex-1 min-h-[220px] p-4 flex items-center justify-center checkerboard-bg relative overflow-hidden">
            <div
              style={{
                aspectRatio: `${config.width} / ${config.height}`,
              }}
              className="relative w-full max-h-[280px] rounded-lg overflow-hidden border border-zinc-300/80 dark:border-white/[0.12] bg-zinc-950 flex items-center justify-center shadow-lg"
            >
              {detail.previewDataUrl ? (
                <img
                  src={detail.previewDataUrl}
                  alt="Live exported frame preview"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-contain"
                />
              ) : (
                <div className="flex flex-col items-center gap-2 text-zinc-500 text-xs">
                  <Layers className="w-7 h-7 opacity-60" />
                  <span>Preparing frame buffer...</span>
                </div>
              )}

              {/* Optical scan beam during active rendering/encoding */}
              {!isComplete && isExporting && !pausedState && (
                <div
                  aria-hidden="true"
                  className="export-scan-beam pointer-events-none absolute inset-x-0 top-0 h-16 bg-gradient-to-b from-transparent via-orange-500/20 to-transparent border-b border-orange-400/50"
                />
              )}

              {/* Corner Studio Framing Brackets */}
              <div
                aria-hidden="true"
                className={`pointer-events-none absolute top-2 left-2 w-3 h-3 border-t-2 border-l-2 border-white/45 ${
                  !isComplete && isExporting && !pausedState ? 'export-bracket-pulse' : ''
                }`}
              />
              <div
                aria-hidden="true"
                className={`pointer-events-none absolute top-2 right-2 w-3 h-3 border-t-2 border-r-2 border-white/45 ${
                  !isComplete && isExporting && !pausedState ? 'export-bracket-pulse' : ''
                }`}
              />
              <div
                aria-hidden="true"
                className={`pointer-events-none absolute bottom-2 left-2 w-3 h-3 border-b-2 border-l-2 border-white/45 ${
                  !isComplete && isExporting && !pausedState ? 'export-bracket-pulse' : ''
                }`}
              />
              <div
                aria-hidden="true"
                className={`pointer-events-none absolute bottom-2 right-2 w-3 h-3 border-b-2 border-r-2 border-white/45 ${
                  !isComplete && isExporting && !pausedState ? 'export-bracket-pulse' : ''
                }`}
              />

              {/* Bottom Scrim Overlay HUD (hidden once completion or paused scrim appears) */}
              {!isComplete && !pausedState && (
                <div className="pointer-events-none absolute inset-x-0 bottom-0 px-3 py-2 bg-gradient-to-t from-black/80 via-black/45 to-transparent flex items-center justify-between text-[11px] font-mono tabular-nums text-zinc-200">
                  <span>LIVE OUTPUT MONITOR</span>
                  <span>
                    {detail.exportFps ?? config.fps} FPS · {detail.formatLabel}
                  </span>
                </div>
              )}

              {/* Paused Overlay inside Monitor */}
              {!isComplete && pausedState && (
                <div className="absolute inset-0 bg-zinc-950/70 flex flex-col items-center justify-center gap-2 text-white p-4 text-center">
                  <div className="w-11 h-11 rounded-full bg-amber-500/20 border border-amber-400/60 flex items-center justify-center">
                    <Pause className="w-5 h-5 text-amber-300" />
                  </div>
                  <div className="font-display text-sm font-semibold">Export Paused</div>
                  <div className="max-w-[250px] text-xs text-zinc-300 font-mono tabular-nums leading-relaxed">
                    Halted cleanly at frame {renderedUnits}/{totalUnits}
                  </div>
                </div>
              )}

              {/* Completion Overlay inside Monitor */}
              {isComplete && (
                <div className="absolute inset-0 bg-zinc-950/75 flex flex-col items-center justify-center gap-2 text-white p-4 text-center">
                  <div className="w-12 h-12 rounded-full bg-emerald-500/20 border border-emerald-400/60 flex items-center justify-center">
                    <CheckCircle2 className="w-7 h-7 text-emerald-400" />
                  </div>
                  <div className="font-display text-sm font-semibold">
                    {detail.formatLabel} Downloaded
                  </div>
                  <div className="max-w-[260px] text-xs text-zinc-300 font-mono tabular-nums leading-relaxed break-words">
                    {detail.detail}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Connected Stage Stepper Track */}
          <div className="px-4 py-3 border-t border-zinc-200 dark:border-white/[0.06] bg-zinc-50/70 dark:bg-[#0B0D12]">
            <div className="relative flex items-center justify-between gap-1">
              {/* Background Track Line */}
              <div
                aria-hidden="true"
                className="absolute left-4 right-4 top-3 h-0.5 bg-zinc-200 dark:bg-white/[0.08]"
              />
              {/* Active Progress Fill Track Line */}
              <div
                aria-hidden="true"
                style={{
                  width: `${
                    isComplete
                      ? 100
                      : activeStageIndex <= 0
                      ? 0
                      : Math.min(100, (activeStageIndex / Math.max(1, stages.length - 1)) * 100)
                  }%`,
                }}
                className={`absolute left-4 top-3 h-0.5 transition-all duration-300 ${
                  isComplete ? 'bg-emerald-500' : pausedState ? 'bg-amber-500' : 'bg-orange-500'
                }`}
              />

              {stages.map((stage, idx) => {
                const done = isComplete || (activeStageIndex >= 0 && idx < activeStageIndex);
                const current = !isComplete && idx === activeStageIndex;
                return (
                  <div
                    key={stage.id}
                    className="relative z-10 flex flex-col items-center gap-1.5 min-w-0 flex-1"
                  >
                    <div className="relative flex items-center justify-center">
                      {current && !pausedState && (
                        <span
                          aria-hidden="true"
                          className="export-step-halo absolute inset-0 rounded-full bg-orange-500/40"
                        />
                      )}
                      <div
                        className={`relative w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-mono border transition-transform duration-200 ${
                          done
                            ? 'bg-emerald-500 border-emerald-400 text-white scale-100'
                            : current && pausedState
                            ? 'bg-amber-500 border-amber-300 text-zinc-950 font-bold scale-105'
                            : current
                            ? 'bg-orange-500 border-orange-300 text-zinc-950 font-bold scale-110'
                            : 'bg-white dark:bg-[#151820] border-zinc-300 dark:border-white/[0.12] text-zinc-400 dark:text-zinc-500'
                        }`}
                      >
                        {done ? (
                          <Check className="w-3.5 h-3.5" />
                        ) : current && pausedState ? (
                          <Pause className="w-3 h-3" />
                        ) : (
                          idx + 1
                        )}
                      </div>
                    </div>
                    <span
                      className={`text-[10px] sm:text-[11px] text-center truncate max-w-full ${
                        done
                          ? 'text-emerald-700 dark:text-emerald-300 font-medium'
                          : current
                          ? 'text-zinc-900 dark:text-white font-semibold'
                          : 'text-zinc-400 dark:text-zinc-500'
                      }`}
                    >
                      {stage.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right: Kinetic Ring, Dual Streams, Stats & Milestones */}
        <div className="lg:col-span-6 flex flex-col justify-between gap-4 rounded-xl border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#0E1118] p-5">
          {/* Kinetic Circular Ring + Headline */}
          <div className="flex items-center gap-5">
            <div className="relative w-28 h-28 shrink-0 flex items-center justify-center">
              <svg className="w-28 h-28 -rotate-90" viewBox="0 0 112 112" aria-hidden="true">
                <defs>
                  <linearGradient id="exportRingGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop
                      offset="0%"
                      stopColor={isComplete ? '#10B981' : pausedState ? '#F59E0B' : '#F97316'}
                    />
                    <stop
                      offset="100%"
                      stopColor={isComplete ? '#34D399' : pausedState ? '#FBBF24' : '#FB923C'}
                    />
                  </linearGradient>
                </defs>
                <circle
                  cx="56"
                  cy="56"
                  r={ringRadius}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="7"
                  className="text-zinc-200 dark:text-white/[0.07]"
                />
                <circle
                  cx="56"
                  cy="56"
                  r={ringRadius}
                  fill="none"
                  stroke="url(#exportRingGrad)"
                  strokeWidth="7"
                  strokeLinecap="round"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                  className="transition-[stroke-dashoffset] duration-300 ease-out"
                />
              </svg>
              <div className="absolute inset-0 flex flex-col items-center justify-center">
                <span
                  data-testid="export-studio-pct"
                  className="font-display text-2xl font-bold tracking-tight text-zinc-900 dark:text-white tabular-nums"
                >
                  {pct}%
                </span>
                <span className="text-[10px] font-mono uppercase text-zinc-500 dark:text-zinc-400 tabular-nums">
                  {formatElapsedTime(liveElapsedMs)}
                </span>
              </div>
            </div>

            <div className="min-w-0 flex-1">
              <div className="text-xs font-mono text-zinc-500 dark:text-zinc-400">
                {detail.formatLabel} Pipeline
              </div>
              <h3 className="font-display text-lg font-semibold text-zinc-900 dark:text-white leading-snug mt-0.5">
                {detail.title}
              </h3>
              <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1 line-clamp-2">
                {detail.detail}
              </p>
            </div>
          </div>

          {/* Dual Real-Time Stream Bars */}
          <div className="space-y-3 py-3 border-y border-zinc-200 dark:border-white/[0.06]">
            <div>
              <div className="flex items-center justify-between text-xs mb-1 gap-2">
                <span className="font-medium text-zinc-700 dark:text-zinc-200 truncate">
                  {detail.kind === 'zip'
                    ? 'Asset Collection'
                    : detail.segmentTotal && detail.segmentTotal > 1
                    ? `Frame Synthesis · Segment ${detail.segmentCurrent ?? 1}/${detail.segmentTotal}`
                    : 'Frame Synthesis & Stream'}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400 shrink-0">
                  {renderedUnits} / {totalUnits} ({renderedPct}%)
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-zinc-200/80 dark:bg-white/[0.07] overflow-hidden relative">
                <div
                  style={{ width: `${Math.max(2, renderedPct)}%` }}
                  className={`h-full rounded-full transition-[width] duration-200 relative overflow-hidden ${
                    pausedState ? 'bg-amber-500' : 'bg-orange-500'
                  }`}
                >
                  {!isComplete && !pausedState && renderedPct < 100 && (
                    <div className="export-beam-slide absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-white/45 to-transparent" />
                  )}
                </div>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="font-medium text-zinc-700 dark:text-zinc-200">
                  {detail.kind === 'zip'
                    ? 'DEFLATE Compression'
                    : `Live ${detail.formatLabel} Encoder`}
                </span>
                <span className="font-mono text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                  {encodedUnits} / {totalUnits} ({encodedPct}%)
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-zinc-200/80 dark:bg-white/[0.07] overflow-hidden relative">
                <div
                  style={{ width: `${Math.max(encodedPct > 0 ? 2 : 0, encodedPct)}%` }}
                  className={`h-full rounded-full transition-[width] duration-200 relative overflow-hidden ${
                    isComplete
                      ? 'bg-emerald-500'
                      : pausedState
                      ? 'bg-amber-400'
                      : 'bg-amber-500 dark:bg-emerald-500'
                  }`}
                >
                  {!isComplete && !pausedState && encodedPct > 0 && encodedPct < 100 && (
                    <div className="export-beam-slide absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-white/45 to-transparent" />
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* 3-Cell Tabular Telemetry Strip */}
          <div className="grid grid-cols-3 divide-x divide-zinc-200 dark:divide-white/[0.08] border border-zinc-200 dark:border-white/[0.08] rounded-lg bg-zinc-50/80 dark:bg-[#0B0D12]">
            <div className="px-3 py-2.5">
              <div className="flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                <Zap className="w-3 h-3 text-orange-500 shrink-0" />
                <span>Throughput</span>
              </div>
              <div className="text-xs sm:text-sm font-mono font-semibold text-zinc-900 dark:text-zinc-100 mt-0.5 tabular-nums truncate">
                {rateLabel}
              </div>
            </div>
            <div className="px-3 py-2.5">
              <div className="flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                <Clock className="w-3 h-3 text-zinc-500 dark:text-zinc-400 shrink-0" />
                <span>Est. Remaining</span>
              </div>
              <div className="text-xs sm:text-sm font-mono font-semibold text-zinc-900 dark:text-zinc-100 mt-0.5 tabular-nums truncate">
                {etaLabel}
              </div>
            </div>
            <div className="px-3 py-2.5">
              <div className="flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                <Layers className="w-3 h-3 text-emerald-500 shrink-0" />
                <span>{savedOrSizeTitle}</span>
              </div>
              <div className="text-xs sm:text-sm font-mono font-semibold text-zinc-900 dark:text-zinc-100 mt-0.5 tabular-nums truncate">
                {savedOrSizeLabel}
              </div>
            </div>
          </div>

          {/* Recent Live Milestones */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              Pipeline Activity
            </div>
            <div className="space-y-1 max-h-24 overflow-y-auto">
              {milestones.slice(-4).map((m) => (
                <div
                  key={m.id}
                  className="export-milestone-in flex items-center justify-between gap-3 text-xs text-zinc-700 dark:text-zinc-300"
                >
                  <span className="truncate">{m.text}</span>
                  <span className="font-mono text-[11px] text-zinc-400 dark:text-zinc-500 tabular-nums shrink-0">
                    {m.elapsedLabel}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Footer Controls */}
          <div className="pt-2 flex flex-wrap items-center justify-end gap-2.5">
            {isComplete ? (
              <>
                <button
                  type="button"
                  onClick={onBackToAssets}
                  className="px-4 py-2 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 hover:bg-zinc-100 dark:bg-[#151820] dark:hover:bg-[#1E222D] text-xs font-medium text-zinc-800 dark:text-zinc-200 transition-colors cursor-pointer whitespace-nowrap"
                >
                  Export Another Format
                </button>
                <button
                  type="button"
                  onClick={onDoneClose}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                >
                  Done &amp; Unlock Studio
                </button>
              </>
            ) : pausedState ? (
              <>
                {onReturnToStudio && (
                  <button
                    type="button"
                    onClick={onReturnToStudio}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-zinc-200 dark:border-white/[0.1] bg-zinc-50 hover:bg-zinc-100 dark:bg-[#151820] dark:hover:bg-[#1E222D] text-xs font-medium text-zinc-800 dark:text-zinc-200 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    <span>Return to Studio UI</span>
                  </button>
                )}
                {onResume && (
                  <button
                    type="button"
                    onClick={onResume}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Resume Export</span>
                  </button>
                )}
                {onCancel && (
                  <button
                    type="button"
                    onClick={onCancel}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-rose-300 dark:border-rose-500/35 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-900/50 text-rose-700 dark:text-rose-200 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Cancel</span>
                  </button>
                )}
              </>
            ) : (
              <>
                {onPause && detail.kind === 'video' && (
                  <button
                    type="button"
                    onClick={onPause}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-amber-300 dark:border-amber-500/35 bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/40 dark:hover:bg-amber-900/50 text-amber-800 dark:text-amber-200 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    <span>Pause Export</span>
                  </button>
                )}
                {onCancel && (
                  <button
                    type="button"
                    onClick={onCancel}
                    className="flex items-center gap-1.5 px-4 py-2 rounded-lg border border-rose-300 dark:border-rose-500/35 bg-rose-50 hover:bg-rose-100 dark:bg-rose-950/40 dark:hover:bg-rose-900/50 text-rose-700 dark:text-rose-200 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>Cancel Export &amp; Unlock Studio</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
