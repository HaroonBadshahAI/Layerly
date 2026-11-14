import React, { useState } from 'react';
import { Download, PanelRightClose, Sparkles, SquareX, Wand2, X } from 'lucide-react';
import type {
  CleanupOptions,
  ExitEffect,
  ExtractedLayer,
  LoopEffect,
  MotionConfig,
  MotionPreset,
} from '../types/layers';

interface LayerInspectorProps {
  isOpen: boolean;
  onClose: () => void;
  aiEnabled: boolean;
  layer: ExtractedLayer | null;
  onUpdateLayerMeta: (
    id: string,
    patch: Partial<Pick<ExtractedLayer, 'name' | 'category' | 'shape'>>
  ) => void;
  onUpdateCleanup: (id: string, patch: Partial<CleanupOptions>) => void;
  onUpdateMotion: (id: string, patch: Partial<MotionConfig>) => void;
  onAiRefineLayer: (id: string) => void;
  onStopAi: () => void;
  onDownloadLayerPng: (layer: ExtractedLayer) => void;
  isRefining: boolean;
  refinementNote: string | null;
}

const MOTION_PRESETS: Array<{ id: MotionPreset; label: string }> = [
  { id: 'pop-spring', label: 'Pop Spring' },
  { id: 'slide-up', label: 'Slide Up' },
  { id: 'slide-down', label: 'Slide Down' },
  { id: 'slide-left', label: 'Slide Left' },
  { id: 'slide-right', label: 'Slide Right' },
  { id: 'fly-diagonal', label: 'Fly Diagonal' },
  { id: 'scale-fade', label: 'Scale & Fade' },
  { id: 'rotate-in', label: 'Rotate In' },
  { id: 'flip-x', label: 'Flip Vertical' },
  { id: 'blur-reveal', label: 'Blur Reveal' },
  { id: 'float-idle', label: 'Float Only' },
  { id: 'none', label: 'Static' },
];

const LOOP_EFFECTS: Array<{ id: LoopEffect; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'float', label: 'Gentle Float' },
  { id: 'pulse', label: 'Subtle Pulse' },
  { id: 'sway', label: 'Pendulum Sway' },
  { id: 'spin-slow', label: 'Slow Spin' },
];

const EXIT_EFFECTS: Array<{ id: ExitEffect; label: string }> = [
  { id: 'none', label: 'None' },
  { id: 'fade-out', label: 'Fade Out' },
  { id: 'slide-down', label: 'Slide Down' },
  { id: 'scale-out', label: 'Scale Out' },
];

export const LayerInspector: React.FC<LayerInspectorProps> = ({
  isOpen,
  onClose,
  aiEnabled,
  layer,
  onUpdateLayerMeta,
  onUpdateCleanup,
  onUpdateMotion,
  onAiRefineLayer,
  onStopAi,
  onDownloadLayerPng,
  isRefining,
  refinementNote,
}) => {
  const [checkerMode, setCheckerMode] = useState<'dark' | 'light'>('dark');

  if (!isOpen) return null;

  if (!layer) {
    return (
      <aside
        aria-label="Layer inspector sidebar"
        className="fixed inset-y-0 right-0 z-[60] lg:static lg:z-auto w-80 max-w-[85vw] border-l border-slate-800/90 bg-[#111621] flex flex-col shrink-0 shadow-2xl lg:shadow-none"
      >
        <div className="px-4 py-2.5 border-b border-slate-800/80 flex items-center justify-between bg-[#0F141E]">
          <span className="text-xs font-semibold text-slate-200 tracking-wide">
            Inspector
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Collapse inspector sidebar"
            className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
          >
            <PanelRightClose className="w-4 h-4 hidden lg:block" />
            <X className="w-4 h-4 lg:hidden" />
          </button>
        </div>
        <div className="flex-1 p-6 flex flex-col items-center justify-center text-center">
          <Wand2 className="w-7 h-7 text-slate-600 mb-3" />
          <h3 className="text-sm font-semibold text-slate-200 mb-1">
            No Layer Selected
          </h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            Select a layer from the stack or click directly on an element using Smart Select to inspect its transparent cutout and Remotion animation.
          </p>
        </div>
      </aside>
    );
  }

  return (
    <aside
      aria-label="Layer inspector sidebar"
      className="fixed inset-y-0 right-0 z-[60] lg:static lg:z-auto w-80 max-w-[85vw] border-l border-slate-800/90 bg-[#111621] flex flex-col shrink-0 overflow-y-auto shadow-2xl lg:shadow-none"
    >
      <div className="px-4 py-2.5 border-b border-slate-800/80 flex items-center justify-between bg-[#0F141E] shrink-0">
        <span className="text-xs font-semibold text-slate-200 tracking-wide">
          Inspector
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Collapse inspector sidebar"
          className="p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 rounded-md transition-colors cursor-pointer"
        >
          <PanelRightClose className="w-4 h-4 hidden lg:block" />
          <X className="w-4 h-4 lg:hidden" />
        </button>
      </div>

      {/* Transparent Cutout Preview Header */}
      <div className="p-4 border-b border-slate-800/80 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-semibold text-slate-200">
            Transparent Asset Preview
          </h2>
          <div className="flex items-center gap-1 p-0.5 bg-[#0B0E15] rounded border border-slate-800">
            <button
              type="button"
              onClick={() => setCheckerMode('dark')}
              className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                checkerMode === 'dark' ? 'bg-slate-800 text-white' : 'text-slate-400'
              }`}
            >
              Dark
            </button>
            <button
              type="button"
              onClick={() => setCheckerMode('light')}
              className={`px-2 py-0.5 rounded text-[11px] cursor-pointer ${
                checkerMode === 'light' ? 'bg-slate-800 text-white' : 'text-slate-400'
              }`}
            >
              Light
            </button>
          </div>
        </div>

        <div
          data-testid="layer-transparent-preview"
          className={`h-36 rounded-lg border border-slate-800 flex items-center justify-center p-3 overflow-hidden ${
            checkerMode === 'dark' ? 'checkerboard-bg' : 'checkerboard-light'
          }`}
        >
          {layer.previewDataUrl ? (
            <img
              src={layer.previewDataUrl}
              alt={`${layer.name} transparent preview`}
              className="max-w-full max-h-full object-contain"
            />
          ) : (
            <span className="text-xs text-slate-500">Rendering cutout...</span>
          )}
        </div>

        <div className="space-y-2">
          <label className="sr-only" htmlFor="layer-name-input">
            Layer name
          </label>
          <input
            id="layer-name-input"
            type="text"
            value={layer.name}
            onChange={(e) => onUpdateLayerMeta(layer.id, { name: e.target.value })}
            className="w-full px-2.5 py-1.5 rounded-md bg-[#0B0E15] border border-slate-800 focus:border-orange-500 focus:outline-none text-sm font-medium text-slate-100"
          />
          <div className="flex items-center gap-2 text-xs text-slate-400 font-mono">
            <span>{Math.round(layer.bbox.width)} × {Math.round(layer.bbox.height)} px</span>
            <span aria-hidden="true">·</span>
            <span>z:{layer.zIndex}</span>
            <span aria-hidden="true">·</span>
            <span>{layer.shape}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onDownloadLayerPng(layer)}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-[#1A2232] hover:bg-[#232D42] border border-slate-700 text-slate-100 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-orange-400" />
          Download Transparent PNG
        </button>
      </div>

      {/* Automated Layer Cleanup Controls */}
      <div className="p-4 border-b border-slate-800/80 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-xs font-semibold text-slate-200">
            Background &amp; Edge Cleanup
          </h3>
          {isRefining ? (
            <button
              type="button"
              onClick={onStopAi}
              className="flex items-center gap-1 text-xs font-medium text-rose-400 hover:text-rose-300 whitespace-nowrap cursor-pointer"
            >
              <SquareX className="w-3.5 h-3.5" />
              Stop AI
            </button>
          ) : (
            <button
              type="button"
              disabled={!aiEnabled}
              onClick={() => onAiRefineLayer(layer.id)}
              className="flex items-center gap-1 text-xs font-medium text-orange-400 hover:text-orange-300 disabled:text-slate-600 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {aiEnabled ? 'AI Refine' : 'AI Off'}
            </button>
          )}
        </div>

        {refinementNote && (
          <p className="text-xs text-sky-300 bg-sky-500/10 border border-sky-500/20 rounded-md px-2.5 py-2 leading-relaxed">
            {refinementNote}
          </p>
        )}

        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="tolerance-slider" className="text-slate-300">
              Color Tolerance
            </label>
            <span className="font-mono text-slate-400">{layer.cleanup.tolerance}</span>
          </div>
          <input
            id="tolerance-slider"
            type="range"
            min={10}
            max={110}
            value={layer.cleanup.tolerance}
            onChange={(e) =>
              onUpdateCleanup(layer.id, { tolerance: Number(e.target.value) })
            }
            className="w-full accent-orange-500 cursor-pointer"
          />
        </div>

        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs">
            <label htmlFor="feather-slider" className="text-slate-300">
              Edge Feather
            </label>
            <span className="font-mono text-slate-400">{layer.cleanup.edgeFeather} px</span>
          </div>
          <input
            id="feather-slider"
            type="range"
            min={0}
            max={3}
            step={1}
            value={layer.cleanup.edgeFeather}
            onChange={(e) =>
              onUpdateCleanup(layer.id, { edgeFeather: Number(e.target.value) })
            }
            className="w-full accent-orange-500 cursor-pointer"
          />
        </div>

        <div className="space-y-2 pt-1">
          <label className="flex items-center justify-between gap-2 text-xs text-slate-300 cursor-pointer">
            <span>Punch Interior Holes</span>
            <input
              type="checkbox"
              checked={layer.cleanup.punchInteriorHoles}
              onChange={(e) =>
                onUpdateCleanup(layer.id, { punchInteriorHoles: e.target.checked })
              }
              className="accent-orange-500 rounded cursor-pointer"
            />
          </label>
          <label className="flex items-center justify-between gap-2 text-xs text-slate-300 cursor-pointer">
            <span>Preserve Enclosed Icons/Text</span>
            <input
              type="checkbox"
              checked={layer.cleanup.preserveEnclosedChildren}
              onChange={(e) =>
                onUpdateCleanup(layer.id, {
                  preserveEnclosedChildren: e.target.checked,
                })
              }
              className="accent-orange-500 rounded cursor-pointer"
            />
          </label>
          <label className="flex items-center justify-between gap-2 text-xs text-slate-300 cursor-pointer">
            <span>De-fringe Edge Halo</span>
            <input
              type="checkbox"
              checked={layer.cleanup.defringe}
              onChange={(e) =>
                onUpdateCleanup(layer.id, { defringe: e.target.checked })
              }
              className="accent-orange-500 rounded cursor-pointer"
            />
          </label>
          <label className="flex items-center justify-between gap-2 text-xs text-slate-300 cursor-pointer">
            <span>Strip Local Card Backdrop</span>
            <input
              type="checkbox"
              checked={Boolean(layer.cleanup.useLocalCropBg)}
              onChange={(e) =>
                onUpdateCleanup(layer.id, { useLocalCropBg: e.target.checked })
              }
              className="accent-orange-500 rounded cursor-pointer"
            />
          </label>
        </div>
      </div>

      {/* Extended Remotion Animation Features */}
      <div className="p-4 space-y-3">
        <h3 className="text-xs font-semibold text-slate-200">
          Remotion Animation
        </h3>

        <div className="space-y-1">
          <label htmlFor="motion-preset-select" className="text-xs text-slate-400">
            Entrance Preset
          </label>
          <select
            id="motion-preset-select"
            value={layer.motion.preset}
            onChange={(e) =>
              onUpdateMotion(layer.id, {
                preset: e.target.value as MotionPreset,
              })
            }
            className="w-full px-2.5 py-1.5 rounded-md bg-[#0B0E15] border border-slate-800 text-xs text-slate-100 focus:border-orange-500 focus:outline-none cursor-pointer"
          >
            {MOTION_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <label htmlFor="loop-effect-select" className="text-xs text-slate-400">
              Loop Effect
            </label>
            <select
              id="loop-effect-select"
              value={layer.motion.loopEffect ?? 'none'}
              onChange={(e) =>
                onUpdateMotion(layer.id, {
                  loopEffect: e.target.value as LoopEffect,
                })
              }
              className="w-full px-2 py-1.5 rounded-md bg-[#0B0E15] border border-slate-800 text-xs text-slate-100 focus:border-orange-500 focus:outline-none cursor-pointer"
            >
              {LOOP_EFFECTS.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="exit-effect-select" className="text-xs text-slate-400">
              Exit Outro
            </label>
            <select
              id="exit-effect-select"
              value={layer.motion.exitEffect ?? 'none'}
              onChange={(e) =>
                onUpdateMotion(layer.id, {
                  exitEffect: e.target.value as ExitEffect,
                })
              }
              className="w-full px-2 py-1.5 rounded-md bg-[#0B0E15] border border-slate-800 text-xs text-slate-100 focus:border-orange-500 focus:outline-none cursor-pointer"
            >
              {EXIT_EFFECTS.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <label htmlFor="motion-start-frame" className="text-xs text-slate-400">
              Start Frame
            </label>
            <input
              id="motion-start-frame"
              type="number"
              min={0}
              max={240}
              value={layer.motion.startFrame}
              onChange={(e) =>
                onUpdateMotion(layer.id, {
                  startFrame: Math.max(0, Number(e.target.value)),
                })
              }
              className="w-full px-2.5 py-1.5 rounded-md bg-[#0B0E15] border border-slate-800 text-xs font-mono text-slate-100"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="motion-damping" className="text-xs text-slate-400">
              Damping
            </label>
            <input
              id="motion-damping"
              type="number"
              min={5}
              max={40}
              value={layer.motion.damping}
              onChange={(e) =>
                onUpdateMotion(layer.id, {
                  damping: Math.max(5, Number(e.target.value)),
                })
              }
              className="w-full px-2.5 py-1.5 rounded-md bg-[#0B0E15] border border-slate-800 text-xs font-mono text-slate-100"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div className="space-y-1">
            <label htmlFor="motion-stiffness" className="text-xs text-slate-400">
              Stiffness
            </label>
            <input
              id="motion-stiffness"
              type="number"
              min={40}
              max={400}
              step={10}
              value={layer.motion.stiffness}
              onChange={(e) =>
                onUpdateMotion(layer.id, {
                  stiffness: Math.max(40, Number(e.target.value)),
                })
              }
              className="w-full px-2.5 py-1.5 rounded-md bg-[#0B0E15] border border-slate-800 text-xs font-mono text-slate-100"
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="motion-distance" className="text-xs text-slate-400">
              Travel (px)
            </label>
            <input
              id="motion-distance"
              type="number"
              min={10}
              max={300}
              step={8}
              value={layer.motion.distancePx ?? 64}
              onChange={(e) =>
                onUpdateMotion(layer.id, {
                  distancePx: Math.max(10, Number(e.target.value)),
                })
              }
              className="w-full px-2.5 py-1.5 rounded-md bg-[#0B0E15] border border-slate-800 text-xs font-mono text-slate-100"
            />
          </div>
        </div>

        {(layer.motion.loopEffect && layer.motion.loopEffect !== 'none') && (
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="loop-intensity-slider" className="text-slate-300">
                Loop Intensity
              </label>
              <span className="font-mono text-slate-400">
                {(layer.motion.loopIntensity ?? 1).toFixed(1)}×
              </span>
            </div>
            <input
              id="loop-intensity-slider"
              type="range"
              min={0.2}
              max={2}
              step={0.1}
              value={layer.motion.loopIntensity ?? 1}
              onChange={(e) =>
                onUpdateMotion(layer.id, { loopIntensity: Number(e.target.value) })
              }
              className="w-full accent-orange-500 cursor-pointer"
            />
          </div>
        )}
      </div>
    </aside>
  );
};
