import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import {
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Video,
  X,
} from 'lucide-react';
import { LayerComposition } from '../remotion/LayerComposition';
import type { CompositionConfig, ExtractedLayer } from '../types/layers';

interface RemotionStageProps {
  leftOpen: boolean;
  rightOpen: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  layers: ExtractedLayer[];
  config: CompositionConfig;
  selectedLayerId: string | null;
  onSelectLayer: (id: string) => void;
  onUpdateConfig: (patch: Partial<CompositionConfig>) => void;
  onUpdateLayerStartFrame: (id: string, startFrame: number) => void;
  onApplyStagger: (staggerFrames: number) => void;
  onExportMp4: () => void;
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
  layers,
  config,
  selectedLayerId,
  onSelectLayer,
  onUpdateConfig,
  onUpdateLayerStartFrame,
  onApplyStagger,
  onExportMp4,
  onCancelMp4,
  isExportingMp4,
  mp4Progress,
  mp4Phase,
}) => {
  const playerRef = useRef<PlayerRef | null>(null);
  const [isPlaying, setIsPlaying] = useState(true);
  const [currentFrame, setCurrentFrame] = useState(0);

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
    const player = playerRef.current;
    if (!player) return;
    player.seekTo(frame);
    setCurrentFrame(frame);
  };

  const orderedLayers = [...layers].sort((a, b) => a.zIndex - b.zIndex);

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-[#0D1017] overflow-hidden">
      {/* Stage Controls Toolbar */}
      <div className="min-h-12 px-3 sm:px-4 py-2 border-b border-slate-800/80 bg-[#111621] flex flex-wrap items-center justify-between gap-2 sm:gap-3 shrink-0">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={onToggleLeft}
            aria-expanded={leftOpen}
            aria-label={leftOpen ? 'Hide layers sidebar' : 'Show layers sidebar'}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              leftOpen
                ? 'border-slate-700 bg-slate-800/70 text-slate-100'
                : 'border-slate-800 bg-[#0B0E15] text-slate-300 hover:text-white hover:border-slate-700'
            }`}
          >
            <PanelLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Layers</span>
          </button>

          <button
            type="button"
            onClick={togglePlay}
            aria-label={isPlaying ? 'Pause Remotion preview' : 'Play Remotion preview'}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-orange-500 hover:bg-orange-400 text-slate-950 font-semibold text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            {isPlaying ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            onClick={restartPlayback}
            aria-label="Restart from frame 0"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md border border-slate-700 hover:border-slate-500 text-slate-200 text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Restart</span>
          </button>
          <span className="font-mono text-xs text-slate-300 px-1 sm:px-2 whitespace-nowrap">
            {String(currentFrame).padStart(3, '0')} / {config.durationInFrames}f
          </span>
        </div>

        <div className="flex items-center gap-2 ml-auto flex-wrap">
          <div className="flex items-center gap-1 p-1 bg-[#0B0E15] rounded-lg border border-slate-800/80">
            {(['transparent', 'white', 'dark'] as const).map((bg) => (
              <button
                key={bg}
                type="button"
                onClick={() => onUpdateConfig({ backgroundType: bg })}
                className={`px-2 sm:px-2.5 py-1 rounded-md text-xs font-medium capitalize transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  config.backgroundType === bg
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {bg}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onApplyStagger(config.staggerFrames)}
            className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 hover:border-slate-500 text-slate-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-orange-400" />
            Auto-Stagger ({config.staggerFrames}f)
          </button>

          {isExportingMp4 ? (
            <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-slate-800 border border-orange-500/50 text-xs text-slate-100 whitespace-nowrap shrink-0">
              <div className="w-3 h-3 border-2 border-orange-400 border-t-transparent rounded-full animate-spin" />
              <span className="font-mono">{mp4Progress}%</span>
              <span className="hidden md:inline text-slate-300 max-w-[140px] truncate">{mp4Phase}</span>
              <button
                type="button"
                onClick={onCancelMp4}
                aria-label="Cancel MP4 export"
                className="ml-1 text-slate-400 hover:text-rose-400 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={layers.filter((l) => l.visible && l.previewDataUrl).length === 0}
              onClick={onExportMp4}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Video className="w-3.5 h-3.5" />
              <span>Download MP4</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleRight}
            aria-expanded={rightOpen}
            aria-label={rightOpen ? 'Hide inspector sidebar' : 'Show inspector sidebar'}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              rightOpen
                ? 'border-slate-700 bg-slate-800/70 text-slate-100'
                : 'border-slate-800 bg-[#0B0E15] text-slate-300 hover:text-white hover:border-slate-700'
            }`}
          >
            <PanelRight className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Inspector</span>
          </button>
        </div>
      </div>

      {/* Remotion Player Viewport */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-5 bg-[#090C12] overflow-hidden">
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
            className="w-full max-w-[760px] rounded-lg overflow-hidden border border-slate-800 shadow-2xl"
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
      <div className="h-52 border-t border-slate-800 bg-[#111621] flex flex-col shrink-0">
        <div className="px-4 py-2 border-b border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 sm:gap-3 text-xs">
            <span className="font-semibold text-slate-200">Remotion Timeline</span>
            <span className="text-slate-500" aria-hidden="true">·</span>
            <div className="flex items-center gap-1 bg-[#0B0E15] p-0.5 rounded border border-slate-800">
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
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {fpsVal}fps
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1 bg-[#0B0E15] p-0.5 rounded border border-slate-800">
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
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {secVal}s
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex items-center gap-3 flex-1 max-w-md min-w-[180px]">
            <label htmlFor="timeline-scrubber" className="text-xs text-slate-400 whitespace-nowrap">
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

        <div className="flex-1 overflow-y-auto px-3 sm:px-4 py-2 space-y-1.5">
          {orderedLayers.map((layer) => {
            const startPct = (layer.motion.startFrame / config.durationInFrames) * 100;
            const widthPct = Math.max(
              8,
              Math.min(100 - startPct, (layer.motion.durationFrames / config.durationInFrames) * 100)
            );
            const isSelected = layer.id === selectedLayerId;

            return (
              <div
                key={layer.id}
                className={`flex items-center gap-2 sm:gap-3 h-7 px-2 rounded transition-colors ${
                  isSelected ? 'bg-slate-800/90' : 'hover:bg-slate-800/40'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectLayer(layer.id)}
                  className="w-24 sm:w-44 text-left text-xs text-slate-200 truncate cursor-pointer shrink-0"
                >
                  {layer.name}
                </button>
                <div className="flex-1 h-4 bg-[#0B0E15] rounded relative overflow-hidden border border-slate-800/80">
                  <div
                    style={{
                      left: `${startPct}%`,
                      width: `${widthPct}%`,
                    }}
                    className={`absolute top-0.5 bottom-0.5 rounded-sm ${
                      isSelected ? 'bg-orange-500' : 'bg-sky-500/75'
                    }`}
                  />
                  {/* Playhead indicator */}
                  <div
                    style={{ left: `${(currentFrame / config.durationInFrames) * 100}%` }}
                    className="absolute top-0 bottom-0 w-px bg-white/80 pointer-events-none"
                  />
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <label className="sr-only" htmlFor={`start-frame-${layer.id}`}>
                    Start frame for {layer.name}
                  </label>
                  <input
                    id={`start-frame-${layer.id}`}
                    type="number"
                    min={0}
                    max={config.durationInFrames - 10}
                    value={layer.motion.startFrame}
                    onChange={(e) =>
                      onUpdateLayerStartFrame(layer.id, Math.max(0, Number(e.target.value)))
                    }
                    className="w-12 px-1.5 py-0.5 rounded bg-[#0B0E15] border border-slate-700 text-xs font-mono text-slate-200 text-right"
                  />
                  <span className="text-[11px] font-mono text-slate-500">f</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
