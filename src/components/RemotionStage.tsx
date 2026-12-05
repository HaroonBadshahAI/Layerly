import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import {
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  SlidersHorizontal,
  Undo2,
  Video,
  X,
} from 'lucide-react';
import { LayerComposition } from '../remotion/LayerComposition';
import type { CompositionConfig, ExtractedLayer } from '../types/layers';
import type { VideoExportFormat } from '../utils/videoRenderer';

interface RemotionStageProps {
  leftOpen: boolean;
  rightOpen: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  layers: ExtractedLayer[];
  config: CompositionConfig;
  selectedLayerId: string | null;
  onSelectLayer: (id: string) => void;
  onUpdateConfig: (patch: Partial<CompositionConfig>) => void;
  onUpdateLayerTiming: (
    id: string,
    patch: { startFrame?: number; durationFrames?: number },
    commit?: boolean
  ) => void;
  onApplyStagger: (staggerFrames: number) => void;
  onExportVideo: (format: VideoExportFormat) => void;
  onCancelMp4: () => void;
  isExportingMp4: boolean;
  mp4Progress: number;
  mp4Phase: string;
}

export const RemotionStage: React.FC<RemotionStageProps> = ({
  leftOpen,
  rightOpen,
  onToggleLeft,
  onToggleRight,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  layers,
  config,
  selectedLayerId,
  onSelectLayer,
  onUpdateConfig,
  onUpdateLayerTiming,
  onApplyStagger,
  onExportVideo,
  onCancelMp4,
  isExportingMp4,
  mp4Progress,
  mp4Phase,
}) => {
  const playerRef = useRef<PlayerRef | null>(null);
  const [isPlaying, setIsPlaying] = useState(true);
  const [currentFrame, setCurrentFrame] = useState(0);
  const [exportFormat, setExportFormat] = useState<VideoExportFormat>('mp4');

  const [timelineDrag, setTimelineDrag] = useState<{
    kind: 'move' | 'resize' | 'scrub';
    layerId?: string;
    laneEl: HTMLElement;
    startClientX: number;
    origStart: number;
    origDuration: number;
  } | null>(null);
  const timelineDragRef = useRef(timelineDrag);
  timelineDragRef.current = timelineDrag;
  const latestTimingRef = useRef({ onUpdateLayerTiming, config });
  latestTimingRef.current = { onUpdateLayerTiming, config };

  useEffect(() => {
    const player = playerRef.current;
    if (!player) return;

    const onFrameUpdate = (e: { detail: { frame: number } }) => {
      setCurrentFrame(e.detail.frame);
    };
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);

    player.addEventListener('frameupdate', onFrameUpdate);
    player.addEventListener('play', onPlay);
    player.addEventListener('pause', onPause);
    return () => {
      player.removeEventListener('frameupdate', onFrameUpdate);
      player.removeEventListener('play', onPlay);
      player.removeEventListener('pause', onPause);
    };
  }, []);

  const inputProps = useMemo(
    () => ({
      layers,
      config,
      selectedLayerId,
    }),
    [layers, config, selectedLayerId]
  );

  const togglePlay = () => {
    const player = playerRef.current;
    if (!player) return;
    if (isPlaying) {
      player.pause();
    } else {
      player.play();
    }
  };

  const restartPlayback = () => {
    const player = playerRef.current;
    if (!player) return;
    player.seekTo(0);
    player.play();
  };

  const seekToFrame = (frame: number) => {
    const clamped = Math.max(0, Math.min(config.durationInFrames - 1, Math.round(frame)));
    const player = playerRef.current;
    if (player) {
      player.seekTo(clamped);
    }
    setCurrentFrame(clamped);
  };

  const isDraggingTimeline = Boolean(timelineDrag);
  useEffect(() => {
    if (!isDraggingTimeline) return;

    const computeFrameFromX = (laneEl: HTMLElement, clientX: number) => {
      const rect = laneEl.getBoundingClientRect();
      const norm = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      return Math.round(norm * (latestTimingRef.current.config.durationInFrames - 1));
    };

    const handlePointerMove = (e: PointerEvent) => {
      const active = timelineDragRef.current;
      if (!active) return;
      const total = Math.max(8, latestTimingRef.current.config.durationInFrames);

      if (active.kind === 'scrub') {
        const frame = computeFrameFromX(active.laneEl, e.clientX);
        const player = playerRef.current;
        if (player) player.seekTo(frame);
        setCurrentFrame(frame);
        return;
      }

      if (!active.layerId) return;
      const rect = active.laneEl.getBoundingClientRect();
      const dxFrames = Math.round(((e.clientX - active.startClientX) / Math.max(1, rect.width)) * total);

      if (active.kind === 'move') {
        const nextStart = Math.max(0, Math.min(total - 8, active.origStart + dxFrames));
        latestTimingRef.current.onUpdateLayerTiming(
          active.layerId,
          { startFrame: nextStart },
          false
        );
      } else if (active.kind === 'resize') {
        const nextDur = Math.max(8, Math.min(total - active.origStart, active.origDuration + dxFrames));
        latestTimingRef.current.onUpdateLayerTiming(
          active.layerId,
          { durationFrames: nextDur },
          false
        );
      }
    };

    const handlePointerUp = (e: PointerEvent) => {
      const active = timelineDragRef.current;
      setTimelineDrag(null);
      if (!active) return;
      const total = Math.max(8, latestTimingRef.current.config.durationInFrames);

      if (active.kind === 'scrub') {
        const frame = computeFrameFromX(active.laneEl, e.clientX);
        const player = playerRef.current;
        if (player) player.seekTo(frame);
        setCurrentFrame(frame);
        return;
      }

      if (!active.layerId) return;
      const rect = active.laneEl.getBoundingClientRect();
      const dxFrames = Math.round(((e.clientX - active.startClientX) / Math.max(1, rect.width)) * total);

      if (active.kind === 'move') {
        const nextStart = Math.max(0, Math.min(total - 8, active.origStart + dxFrames));
        latestTimingRef.current.onUpdateLayerTiming(
          active.layerId,
          { startFrame: nextStart },
          true
        );
      } else if (active.kind === 'resize') {
        const nextDur = Math.max(8, Math.min(total - active.origStart, active.origDuration + dxFrames));
        latestTimingRef.current.onUpdateLayerTiming(
          active.layerId,
          { durationFrames: nextDur },
          true
        );
      }
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [isDraggingTimeline]);

  const orderedLayers = [...layers].sort((a, b) => a.zIndex - b.zIndex);

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-zinc-50 dark:bg-[#090A0D] overflow-hidden">
      {/* Minimalist Stage Toolbar */}
      <div className="h-11 px-2 sm:px-3 border-b border-zinc-200 dark:border-white/[0.06] bg-white dark:bg-[#0E1014] flex items-center justify-between gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onToggleLeft}
          aria-expanded={leftOpen}
          aria-label={leftOpen ? 'Hide Layers & Scan sidebar' : 'Show Layers & Scan sidebar'}
          title={leftOpen ? 'Hide Layers & Scan sidebar' : 'Show Layers & Scan sidebar'}
          className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            leftOpen
              ? 'bg-zinc-200/80 text-zinc-900 dark:bg-white/[0.08] dark:text-zinc-100'
              : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-white/[0.05]'
          }`}
        >
          <PanelLeft className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">Layers</span>
        </button>

        <div className="flex-1 min-w-0 flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? 'Pause Remotion preview' : 'Play Remotion preview'}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-orange-500 hover:bg-orange-400 text-zinc-950 font-semibold text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {isPlaying ? 'Pause' : 'Play'}
            </button>
            <button
              type="button"
              onClick={restartPlayback}
              aria-label="Restart from frame 0"
              title="Restart from frame 0"
              className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-zinc-600 hover:text-zinc-950 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:text-white dark:hover:bg-white/[0.06] text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="hidden 2xl:inline">Restart</span>
            </button>
            <span className="font-mono text-[11px] text-zinc-500 px-1 whitespace-nowrap tabular-nums">
              {String(currentFrame).padStart(3, '0')}/{config.durationInFrames}f
            </span>

            <div
              className="h-4 w-px bg-zinc-200 dark:bg-white/[0.08] mx-0.5 shrink-0"
              aria-hidden="true"
            />

            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={onUndo}
                disabled={!canUndo}
                aria-label="Undo"
                title="Undo (Ctrl+Z)"
                className="p-1.5 rounded-lg text-zinc-700 hover:text-zinc-950 hover:bg-zinc-100 disabled:text-zinc-300 dark:text-zinc-300 dark:hover:text-white dark:hover:bg-white/[0.06] dark:disabled:text-zinc-600 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onRedo}
                disabled={!canRedo}
                aria-label="Redo"
                title="Redo (Ctrl+Shift+Z)"
                className="p-1.5 rounded-lg text-zinc-700 hover:text-zinc-950 hover:bg-zinc-100 disabled:text-zinc-300 dark:text-zinc-300 dark:hover:text-white dark:hover:bg-white/[0.06] dark:disabled:text-zinc-600 disabled:hover:bg-transparent transition-colors cursor-pointer disabled:cursor-not-allowed"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 ml-auto shrink-0">
            <div className="flex items-center gap-0.5 p-0.5 bg-zinc-100 dark:bg-[#151820] rounded-lg">
              {(['transparent', 'white', 'dark'] as const).map((bg) => (
                <button
                  key={bg}
                  type="button"
                  onClick={() => onUpdateConfig({ backgroundType: bg })}
                  className={`px-2 py-1 rounded-md text-xs font-medium capitalize transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    config.backgroundType === bg
                      ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                      : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  {bg}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => onApplyStagger(config.staggerFrames)}
              className="hidden xl:flex items-center gap-1.5 px-2 py-1 rounded-lg bg-zinc-100 hover:bg-zinc-200 text-zinc-700 dark:bg-[#151820] dark:hover:bg-[#1E222D] dark:text-zinc-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
              <span>Stagger {config.staggerFrames}f</span>
            </button>

            {isExportingMp4 ? (
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-100 dark:bg-[#151820] border border-emerald-500/35 text-xs text-zinc-900 dark:text-zinc-100 whitespace-nowrap shrink-0">
                <div className="w-3 h-3 border-2 border-emerald-500 dark:border-emerald-400 border-t-transparent rounded-full animate-spin" />
                <span className="font-mono tabular-nums">{mp4Progress}%</span>
                <span className="hidden xl:inline text-zinc-600 dark:text-zinc-300 max-w-[120px] truncate">
                  {mp4Phase}
                </span>
                <button
                  type="button"
                  onClick={onCancelMp4}
                  aria-label="Cancel MP4 export"
                  className="ml-1 text-zinc-500 hover:text-rose-500 dark:text-zinc-400 dark:hover:text-rose-400 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <div className="flex items-center gap-1 shrink-0">
                <select
                  aria-label="Video export format"
                  value={exportFormat}
                  onChange={(e) => setExportFormat(e.target.value as VideoExportFormat)}
                  className="px-2 py-1 rounded-lg bg-zinc-100 dark:bg-[#151820] border border-zinc-200 dark:border-white/[0.08] text-xs font-medium text-zinc-800 dark:text-zinc-200 focus:border-orange-500 focus:outline-none cursor-pointer"
                >
                  <option value="mp4">MP4</option>
                  <option value="webm">WebM α</option>
                  <option value="gif">GIF</option>
                </select>
                <button
                  type="button"
                  disabled={layers.filter((l) => l.visible && l.previewDataUrl).length === 0}
                  onClick={() => onExportVideo(exportFormat)}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 disabled:opacity-40 font-semibold text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Video className="w-3.5 h-3.5" />
                  <span>Export {exportFormat.toUpperCase()}</span>
                </button>
              </div>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onToggleRight}
          aria-expanded={rightOpen}
          aria-label={rightOpen ? 'Hide inspector sidebar' : 'Show inspector sidebar'}
          title={rightOpen ? 'Hide inspector sidebar' : 'Show inspector sidebar'}
          className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            rightOpen
              ? 'bg-zinc-200/80 text-zinc-900 dark:bg-white/[0.08] dark:text-zinc-100'
              : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-white/[0.05]'
          }`}
        >
          <PanelRight className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">Inspector</span>
        </button>
      </div>

      {/* Remotion Player Viewport */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-6 bg-zinc-200/70 dark:bg-[#08090C] overflow-hidden">
        <div
          className="w-full h-full flex items-center justify-center"
          data-testid="remotion-player-container"
        >
          <div
            style={{
              aspectRatio: `${config.width} / ${config.height}`,
              maxHeight: '100%',
              maxWidth: '100%',
            }}
            className="w-full max-w-[760px] rounded-xl overflow-hidden border border-zinc-300 dark:border-white/[0.08] shadow-2xl"
          >
            <Player
              ref={playerRef}
              component={LayerComposition}
              inputProps={inputProps}
              durationInFrames={config.durationInFrames}
              compositionWidth={config.width}
              compositionHeight={config.height}
              fps={config.fps}
              loop
              autoPlay
              acknowledgeRemotionLicense
              style={{ width: '100%', height: '100%' }}
            />
          </div>
        </div>
      </div>

      {/* Interactive Timeline Scrubber & Layer Tracks */}
      <div className="h-52 border-t border-zinc-200 dark:border-white/[0.06] bg-white dark:bg-[#0E1014] flex flex-col shrink-0">
        <div className="px-4 py-2 border-b border-zinc-200 dark:border-white/[0.05] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 sm:gap-3 text-xs">
            <span className="font-medium text-zinc-800 dark:text-zinc-200">Timeline</span>
            <span className="text-zinc-400 dark:text-zinc-600" aria-hidden="true">
              ·
            </span>
            <div className="flex items-center gap-0.5 bg-zinc-100 dark:bg-[#151820] p-0.5 rounded-md">
              {([30, 60] as const).map((fpsVal) => (
                <button
                  key={fpsVal}
                  type="button"
                  onClick={() => {
                    const sec = Math.max(2, Math.round(config.durationInFrames / config.fps));
                    onUpdateConfig({ fps: fpsVal, durationInFrames: sec * fpsVal });
                  }}
                  className={`px-1.5 py-0.5 rounded font-mono text-[11px] cursor-pointer ${
                    config.fps === fpsVal
                      ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                      : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  {fpsVal}fps
                </button>
              ))}
            </div>
            <div className="flex items-center gap-0.5 bg-zinc-100 dark:bg-[#151820] p-0.5 rounded-md">
              {([2, 4, 6] as const).map((secVal) => {
                const targetFrames = secVal * config.fps;
                const isActive = Math.abs(config.durationInFrames - targetFrames) < 5;
                return (
                  <button
                    key={secVal}
                    type="button"
                    onClick={() => onUpdateConfig({ durationInFrames: targetFrames })}
                    className={`px-1.5 py-0.5 rounded font-mono text-[11px] cursor-pointer ${
                      isActive
                        ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                        : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                    }`}
                  >
                    {secVal}s
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex items-center gap-3 flex-1 max-w-md min-w-[180px]">
            <label
              htmlFor="timeline-scrubber"
              className="text-xs text-zinc-500 dark:text-zinc-400 whitespace-nowrap"
            >
              Scrub
            </label>
            <input
              id="timeline-scrubber"
              type="range"
              min={0}
              max={config.durationInFrames - 1}
              value={currentFrame}
              onChange={(e) => seekToFrame(Number(e.target.value))}
              className="w-full accent-orange-500 cursor-pointer"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-3 sm:px-4 py-2 space-y-1">
          {/* Interactive Timeline Ruler for Direct Scrubbing */}
          <div className="flex items-center gap-2 sm:gap-3 h-5 px-2 select-none">
            <span className="w-24 sm:w-44 text-[10px] font-mono uppercase tracking-wider text-zinc-400 shrink-0">
              Drag bar or ruler
            </span>
            <div
              data-testid="timeline-ruler"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                const laneEl = e.currentTarget;
                const rect = laneEl.getBoundingClientRect();
                const norm = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                seekToFrame(norm * (config.durationInFrames - 1));
                setTimelineDrag({
                  kind: 'scrub',
                  laneEl,
                  startClientX: e.clientX,
                  origStart: 0,
                  origDuration: 0,
                });
              }}
              className="flex-1 h-4 bg-zinc-100 dark:bg-[#14171F] rounded relative cursor-ew-resize flex items-center justify-between px-1.5 text-[10px] font-mono text-zinc-500"
            >
              <span>0f</span>
              <span>{Math.round(config.durationInFrames * 0.25)}f</span>
              <span>{Math.round(config.durationInFrames * 0.5)}f</span>
              <span>{Math.round(config.durationInFrames * 0.75)}f</span>
              <span>{config.durationInFrames}f</span>
              <div
                style={{ left: `${(currentFrame / Math.max(1, config.durationInFrames)) * 100}%` }}
                className="absolute top-0 bottom-0 w-0.5 bg-orange-500 pointer-events-none"
              />
            </div>
            <div className="w-16 shrink-0" aria-hidden="true" />
          </div>

          {orderedLayers.map((layer) => {
            const total = Math.max(1, config.durationInFrames);
            const startPct = (layer.motion.startFrame / total) * 100;
            const widthPct = Math.max(
              4,
              Math.min(100 - startPct, (layer.motion.durationFrames / total) * 100)
            );
            const isSelected = layer.id === selectedLayerId;

            return (
              <div
                key={layer.id}
                className={`flex items-center gap-2 sm:gap-3 h-7 px-2 rounded-md transition-colors ${
                  isSelected
                    ? 'bg-zinc-100 dark:bg-white/[0.06]'
                    : 'hover:bg-zinc-50 dark:hover:bg-white/[0.03]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectLayer(layer.id)}
                  className="w-24 sm:w-44 text-left text-xs text-zinc-800 dark:text-zinc-200 truncate cursor-pointer shrink-0"
                >
                  {layer.name}
                </button>
                <div
                  onPointerDown={(e) => {
                    if (e.button !== 0 || e.target !== e.currentTarget) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const norm = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
                    seekToFrame(norm * (config.durationInFrames - 1));
                  }}
                  className="flex-1 h-4 bg-zinc-200/80 dark:bg-[#151820] rounded-full relative overflow-hidden select-none cursor-pointer"
                >
                  <div
                    data-testid={`timeline-bar-${layer.id}`}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      e.preventDefault();
                      onSelectLayer(layer.id);
                      const laneEl = e.currentTarget.parentElement;
                      if (!laneEl) return;
                      setTimelineDrag({
                        kind: 'move',
                        layerId: layer.id,
                        laneEl,
                        startClientX: e.clientX,
                        origStart: layer.motion.startFrame,
                        origDuration: layer.motion.durationFrames,
                      });
                    }}
                    style={{
                      left: `${startPct}%`,
                      width: `${widthPct}%`,
                    }}
                    className={`absolute top-0.5 bottom-0.5 rounded-full cursor-grab active:cursor-grabbing flex items-center justify-end ${
                      isSelected ? 'bg-orange-500' : 'bg-zinc-400 dark:bg-zinc-500/80 hover:bg-zinc-500'
                    }`}
                  >
                    <div
                      data-testid={`timeline-resize-${layer.id}`}
                      title="Drag to resize layer animation duration"
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        e.stopPropagation();
                        e.preventDefault();
                        onSelectLayer(layer.id);
                        const laneEl = e.currentTarget.parentElement?.parentElement;
                        if (!laneEl) return;
                        setTimelineDrag({
                          kind: 'resize',
                          layerId: layer.id,
                          laneEl,
                          startClientX: e.clientX,
                          origStart: layer.motion.startFrame,
                          origDuration: layer.motion.durationFrames,
                        });
                      }}
                      className="w-2 h-full rounded-r-full bg-black/20 hover:bg-black/40 cursor-ew-resize shrink-0"
                    />
                  </div>
                  <div
                    style={{ left: `${(currentFrame / total) * 100}%` }}
                    className="absolute top-0 bottom-0 w-px bg-zinc-900 dark:bg-white pointer-events-none"
                  />
                </div>
                <div className="flex items-center gap-1 w-16 justify-end shrink-0">
                  <label className="sr-only" htmlFor={`start-frame-${layer.id}`}>
                    Start frame for {layer.name}
                  </label>
                  <input
                    id={`start-frame-${layer.id}`}
                    type="number"
                    min={0}
                    max={config.durationInFrames - 8}
                    value={layer.motion.startFrame}
                    onChange={(e) =>
                      onUpdateLayerTiming(
                        layer.id,
                        { startFrame: Math.max(0, Number(e.target.value)) },
                        true
                      )
                    }
                    className="w-12 px-1.5 py-0.5 rounded bg-zinc-100 dark:bg-[#151820] border border-zinc-200 dark:border-white/[0.07] text-xs font-mono text-zinc-900 dark:text-zinc-200 text-right focus:border-orange-500 focus:outline-none tabular-nums"
                  />
                  <span className="text-[11px] font-mono text-zinc-500">f</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

