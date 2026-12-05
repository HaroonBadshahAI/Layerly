import React, { useEffect, useState } from 'react';
import {
  AlignHorizontalJustifyCenter,
  AlignHorizontalJustifyEnd,
  AlignHorizontalJustifyStart,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  Download,
  Lock,
  PanelRightClose,
  Sparkles,
  SquareX,
  Unlock,
  Wand2,
  X,
} from 'lucide-react';
import type {
  CleanupOptions,
  ExitEffect,
  ExtractedLayer,
  LayerBlendMode,
  LoopEffect,
  MotionConfig,
  MotionPreset,
} from '../types/layers';
import { BLEND_MODE_OPTIONS, normalizeBlendMode } from '../utils/blendModes';
import type { AlignOperation } from '../utils/canvasGuides';

interface LayerInspectorProps {
  isOpen: boolean;
  onClose: () => void;
  workspaceMode: 'canvas' | 'remotion';
  aiEnabled: boolean;
  layer: ExtractedLayer | null;
  onUpdateLayerMeta: (
    id: string,
    patch: Partial<Pick<ExtractedLayer, 'name' | 'category' | 'shape' | 'blendMode'>>
  ) => void;
  onToggleLock?: (id: string) => void;
  onAlignLayer?: (id: string, op: AlignOperation) => void;
  onUpdateCleanup: (id: string, patch: Partial<CleanupOptions>) => void;
  onUpdateMotion: (id: string, patch: Partial<MotionConfig>) => void;
  onAiRefineLayer: (id: string) => void;
  onStopAi: () => void;
  onDownloadLayerPng: (layer: ExtractedLayer) => void;
  onInpaintBackdrop?: (id: string) => void;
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
  workspaceMode,
  aiEnabled,
  layer,
  onUpdateLayerMeta,
  onToggleLock,
  onAlignLayer,
  onUpdateCleanup,
  onUpdateMotion,
  onAiRefineLayer,
  onStopAi,
  onDownloadLayerPng,
  onInpaintBackdrop,
  isRefining,
  refinementNote,
}) => {
  const [checkerMode, setCheckerMode] = useState<'dark' | 'light'>('dark');
  const [activeTab, setActiveTab] = useState<'cleanup' | 'motion'>(
    workspaceMode === 'remotion' ? 'motion' : 'cleanup'
  );

  useEffect(() => {
    setActiveTab(workspaceMode === 'remotion' ? 'motion' : 'cleanup');
  }, [workspaceMode]);

  if (!isOpen) return null;

  if (!layer) {
    return (
      <aside
        aria-label="Layer inspector sidebar"
        className="fixed inset-y-0 right-0 z-[60] lg:static lg:z-auto w-[296px] max-w-[85vw] border-l border-zinc-200 dark:border-white/[0.06] bg-white dark:bg-[#0E1014] flex flex-col shrink-0 shadow-2xl lg:shadow-none"
      >
        <div className="h-11 px-4 border-b border-zinc-200 dark:border-white/[0.06] flex items-center justify-between">
          <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-200">
            Inspector
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Collapse inspector sidebar"
            className="p-1.5 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] rounded-md transition-colors cursor-pointer"
          >
            <PanelRightClose className="w-3.5 h-3.5 hidden lg:block" />
            <X className="w-4 h-4 lg:hidden" />
          </button>
        </div>
        <div className="flex-1 p-6 flex flex-col items-center justify-center text-center">
          <Wand2 className="w-5 h-5 text-zinc-400 dark:text-zinc-600 mb-3" />
          <h3 className="text-sm font-semibold text-zinc-800 dark:text-zinc-200 mb-1">
            No Layer Selected
          </h3>
          <p className="text-xs text-zinc-500 leading-relaxed">
            Pick a layer or click an element with Smart Select to refine its transparent cutout and animation.
          </p>
        </div>
      </aside>
    );
  }

  return (
    <aside
      aria-label="Layer inspector sidebar"
      className="fixed inset-y-0 right-0 z-[60] lg:static lg:z-auto w-[296px] max-w-[85vw] border-l border-zinc-200 dark:border-white/[0.06] bg-white dark:bg-[#0E1014] flex flex-col shrink-0 overflow-y-auto shadow-2xl lg:shadow-none"
    >
      <div className="h-11 px-4 border-b border-zinc-200 dark:border-white/[0.06] flex items-center justify-between shrink-0">
        <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-200">
          Inspector
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Collapse inspector sidebar"
          className="p-1.5 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] rounded-md transition-colors cursor-pointer"
        >
          <PanelRightClose className="w-3.5 h-3.5 hidden lg:block" />
          <X className="w-4 h-4 lg:hidden" />
        </button>
      </div>

      {/* Transparent Cutout Preview */}
      <div className="p-4 border-b border-zinc-200 dark:border-white/[0.06] space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
            Cutout Preview
          </h2>
          <div className="flex items-center gap-0.5 p-0.5 bg-zinc-100 dark:bg-[#151820] rounded-md">
            <button
              type="button"
              onClick={() => setCheckerMode('dark')}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer ${
                checkerMode === 'dark'
                  ? 'bg-white dark:bg-[#252A36] text-zinc-900 dark:text-white shadow-xs dark:shadow-none'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              Dark
            </button>
            <button
              type="button"
              onClick={() => setCheckerMode('light')}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer ${
                checkerMode === 'light'
                  ? 'bg-white dark:bg-[#252A36] text-zinc-900 dark:text-white shadow-xs dark:shadow-none'
                  : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              Light
            </button>
          </div>
        </div>

        <div
          data-testid="layer-transparent-preview"
          className={`h-28 rounded-lg border border-zinc-200 dark:border-white/[0.06] flex items-center justify-center p-2.5 overflow-hidden ${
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
            <span className="text-xs text-zinc-500">Rendering cutout...</span>
          )}
        </div>

        <div className="space-y-1.5">
          <label className="sr-only" htmlFor="layer-name-input">
            Layer name
          </label>
          <input
            id="layer-name-input"
            type="text"
            value={layer.name}
            disabled={layer.locked}
            onChange={(e) => onUpdateLayerMeta(layer.id, { name: e.target.value })}
            className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-50 dark:bg-[#151820] border border-zinc-300 dark:border-white/[0.07] focus:border-orange-500 focus:outline-none disabled:opacity-60 text-xs font-medium text-zinc-900 dark:text-zinc-100"
          />
          <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-500 font-mono">
            <span>
              {Math.round(layer.bbox.width)} × {Math.round(layer.bbox.height)} px · z:{layer.zIndex} · {layer.shape}
            </span>
            {onToggleLock && (
              <button
                type="button"
                onClick={() => onToggleLock(layer.id)}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-sans font-medium cursor-pointer ${
                  layer.locked
                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
                }`}
              >
                {layer.locked ? (
                  <>
                    <Lock className="w-3 h-3" />
                    Locked
                  </>
                ) : (
                  <>
                    <Unlock className="w-3 h-3" />
                    Lock
                  </>
                )}
              </button>
            )}
          </div>

          {onAlignLayer && (
            <div
              role="group"
              aria-label="Align layer to canvas"
              className="grid grid-cols-6 gap-1 pt-0.5"
            >
              {(
                [
                  { op: 'left', label: 'Align left edge', Icon: AlignHorizontalJustifyStart },
                  { op: 'center-x', label: 'Center horizontally', Icon: AlignHorizontalJustifyCenter },
                  { op: 'right', label: 'Align right edge', Icon: AlignHorizontalJustifyEnd },
                  { op: 'top', label: 'Align top edge', Icon: AlignVerticalJustifyStart },
                  { op: 'center-y', label: 'Center vertically', Icon: AlignVerticalJustifyCenter },
                  { op: 'bottom', label: 'Align bottom edge', Icon: AlignVerticalJustifyEnd },
                ] as const
              ).map(({ op, label, Icon }) => (
                <button
                  key={op}
                  type="button"
                  disabled={layer.locked}
                  onClick={() => onAlignLayer(layer.id, op)}
                  aria-label={label}
                  title={label}
                  className="flex items-center justify-center py-1.5 rounded-md bg-zinc-50 hover:bg-zinc-200/80 dark:bg-[#151820] dark:hover:bg-[#1E222D] text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white border border-zinc-200/80 dark:border-white/[0.06] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
                >
                  <Icon className="w-3.5 h-3.5" />
                </button>
              ))}
            </div>
          )}

          <div className="flex items-center justify-between gap-2 pt-1">
            <label
              htmlFor="layer-blend-mode-select"
              className="text-xs text-zinc-600 dark:text-zinc-400 shrink-0"
            >
              Blend Mode
            </label>
            <select
              id="layer-blend-mode-select"
              disabled={layer.locked}
              value={normalizeBlendMode(layer.blendMode)}
              onChange={(e) =>
                onUpdateLayerMeta(layer.id, {
                  blendMode: e.target.value as LayerBlendMode,
                })
              }
              className="w-36 px-2 py-1 rounded-md bg-zinc-50 dark:bg-[#151820] border border-zinc-300 dark:border-white/[0.07] text-xs font-medium text-zinc-900 dark:text-zinc-100 focus:border-orange-500 focus:outline-none disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              {BLEND_MODE_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onDownloadLayerPng(layer)}
          className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-zinc-100 hover:bg-zinc-200/80 dark:bg-[#151820] dark:hover:bg-[#1D212C] text-zinc-900 dark:text-zinc-100 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
        >
          <Download className="w-3.5 h-3.5 text-orange-500 dark:text-orange-400" />
          Download Transparent PNG
        </button>
      </div>

      {/* Inspector Tab Switcher */}
      <div className="px-4 pt-3 pb-1 shrink-0">
        <div className="grid grid-cols-2 gap-1 p-0.5 bg-zinc-100 dark:bg-[#151820] rounded-lg">
          <button
            type="button"
            onClick={() => setActiveTab('cleanup')}
            className={`py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'cleanup'
                ? 'bg-white dark:bg-[#252A36] text-zinc-900 dark:text-white shadow-xs dark:shadow-none'
                : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            Edge Cleanup
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('motion')}
            className={`py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'motion'
                ? 'bg-white dark:bg-[#252A36] text-zinc-900 dark:text-white shadow-xs dark:shadow-none'
                : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
            }`}
          >
            Animation
          </button>
        </div>
      </div>

      {activeTab === 'cleanup' ? (
        <div className="p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
              Background &amp; Alpha
            </h3>
            {isRefining ? (
              <button
                type="button"
                onClick={onStopAi}
                className="flex items-center gap-1 text-xs font-medium text-rose-600 dark:text-rose-400 hover:text-rose-500 dark:hover:text-rose-300 whitespace-nowrap cursor-pointer"
              >
                <SquareX className="w-3.5 h-3.5" />
                Stop AI
              </button>
            ) : (
              <button
                type="button"
                disabled={layer.locked}
                onClick={() => onAiRefineLayer(layer.id)}
                title="Refine foreground cutout using free OpenCV 5 GrabCut matte separation"
                className="flex items-center gap-1 text-xs font-medium text-orange-600 dark:text-orange-400 hover:text-orange-500 dark:hover:text-orange-300 disabled:text-zinc-400 dark:disabled:text-zinc-600 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Auto-Refine
              </button>
            )}
          </div>

          {refinementNote && (
            <p className="text-xs text-zinc-700 dark:text-zinc-300 bg-zinc-50 dark:bg-white/[0.04] border border-zinc-200 dark:border-white/[0.08] rounded-lg px-2.5 py-2 leading-relaxed">
              {refinementNote}
            </p>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="tolerance-slider" className="text-zinc-700 dark:text-zinc-300">
                Color Tolerance
              </label>
              <span className="font-mono text-zinc-500 dark:text-zinc-400">{layer.cleanup.tolerance}</span>
            </div>
            <input
              id="tolerance-slider"
              type="range"
              min={0}
              max={110}
              disabled={layer.locked}
              value={layer.cleanup.tolerance}
              onChange={(e) =>
                onUpdateCleanup(layer.id, { tolerance: Number(e.target.value) })
              }
              className="w-full accent-orange-500 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="feather-slider" className="text-zinc-700 dark:text-zinc-300">
                Edge Feather
              </label>
              <span className="font-mono text-zinc-500 dark:text-zinc-400">{layer.cleanup.edgeFeather} px</span>
            </div>
            <input
              id="feather-slider"
              type="range"
              min={0}
              max={3}
              step={1}
              disabled={layer.locked}
              value={layer.cleanup.edgeFeather}
              onChange={(e) =>
                onUpdateCleanup(layer.id, { edgeFeather: Number(e.target.value) })
              }
              className="w-full accent-orange-500 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="mask-expand-slider" className="text-zinc-700 dark:text-zinc-300">
                Mask Expand / Contract
              </label>
              <span className="font-mono text-zinc-500 dark:text-zinc-400">
                {(layer.cleanup.maskExpand ?? 0) > 0
                  ? `+${layer.cleanup.maskExpand} px`
                  : `${layer.cleanup.maskExpand ?? 0} px`}
              </span>
            </div>
            <input
              id="mask-expand-slider"
              type="range"
              min={-4}
              max={4}
              step={1}
              disabled={layer.locked}
              value={layer.cleanup.maskExpand ?? 0}
              onChange={(e) =>
                onUpdateCleanup(layer.id, { maskExpand: Number(e.target.value) })
              }
              className="w-full accent-orange-500 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            />
          </div>

          <div className="space-y-2.5 pt-1 border-t border-zinc-200/80 dark:border-white/[0.05]">
            <label className="flex items-center justify-between gap-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer pt-1">
              <span>Punch Interior Holes</span>
              <input
                type="checkbox"
                disabled={layer.locked}
                checked={layer.cleanup.punchInteriorHoles}
                onChange={(e) =>
                  onUpdateCleanup(layer.id, { punchInteriorHoles: e.target.checked })
                }
                className="accent-orange-500 rounded cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              />
            </label>
            <label className="flex items-center justify-between gap-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
              <span>Preserve Enclosed Icons/Text</span>
              <input
                type="checkbox"
                disabled={layer.locked}
                checked={layer.cleanup.preserveEnclosedChildren}
                onChange={(e) =>
                  onUpdateCleanup(layer.id, {
                    preserveEnclosedChildren: e.target.checked,
                  })
                }
                className="accent-orange-500 rounded cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              />
            </label>
            <label className="flex items-center justify-between gap-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
              <span>De-fringe Edge Halo</span>
              <input
                type="checkbox"
                disabled={layer.locked}
                checked={layer.cleanup.defringe}
                onChange={(e) =>
                  onUpdateCleanup(layer.id, { defringe: e.target.checked })
                }
                className="accent-orange-500 rounded cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              />
            </label>
            <label className="flex items-center justify-between gap-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
              <span>Strip Local Card Backdrop</span>
              <input
                type="checkbox"
                disabled={layer.locked}
                checked={Boolean(layer.cleanup.useLocalCropBg)}
                onChange={(e) =>
                  onUpdateCleanup(layer.id, { useLocalCropBg: e.target.checked })
                }
                className="accent-orange-500 rounded cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              />
            </label>
            <label className="flex items-center justify-between gap-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
              <span>OpenCV GrabCut Matte</span>
              <input
                type="checkbox"
                disabled={layer.locked}
                checked={Boolean(layer.cleanup.openCvGrabCut)}
                onChange={(e) =>
                  onUpdateCleanup(layer.id, { openCvGrabCut: e.target.checked })
                }
                className="accent-orange-500 rounded cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              />
            </label>
            <label className="flex items-center justify-between gap-2 text-xs text-zinc-700 dark:text-zinc-300 cursor-pointer">
              <span>OpenCV Guided Alpha Filter</span>
              <input
                type="checkbox"
                disabled={layer.locked}
                checked={Boolean(layer.cleanup.openCvAdaptiveMatte)}
                onChange={(e) =>
                  onUpdateCleanup(layer.id, { openCvAdaptiveMatte: e.target.checked })
                }
                className="accent-orange-500 rounded cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              />
            </label>
          </div>

          {onInpaintBackdrop && !layer.isParentBase && !layer.inpaintMask && (
            <div className="pt-2 border-t border-zinc-200/80 dark:border-white/[0.05]">
              <button
                type="button"
                disabled={layer.locked}
                onClick={() => onInpaintBackdrop(layer.id)}
                className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-zinc-100 hover:bg-zinc-200/80 dark:bg-[#151820] dark:hover:bg-[#1D212C] border border-zinc-200 dark:border-white/[0.06] text-zinc-900 dark:text-zinc-100 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Wand2 className="w-3.5 h-3.5 text-orange-500 dark:text-orange-400 shrink-0" />
                <span>Heal Backdrop Behind Layer</span>
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="p-4 space-y-3.5">
          <div className="space-y-1">
            <label htmlFor="motion-preset-select" className="text-xs text-zinc-500 dark:text-zinc-400">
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
              className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-50 dark:bg-[#151820] border border-zinc-300 dark:border-white/[0.07] text-xs text-zinc-900 dark:text-zinc-100 focus:border-orange-500 focus:outline-none cursor-pointer"
            >
              {MOTION_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label htmlFor="loop-effect-select" className="text-xs text-zinc-500 dark:text-zinc-400">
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
                className="w-full px-2 py-1.5 rounded-lg bg-zinc-50 dark:bg-[#151820] border border-zinc-300 dark:border-white/[0.07] text-xs text-zinc-900 dark:text-zinc-100 focus:border-orange-500 focus:outline-none cursor-pointer"
              >
                {LOOP_EFFECTS.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label htmlFor="exit-effect-select" className="text-xs text-zinc-500 dark:text-zinc-400">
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
                className="w-full px-2 py-1.5 rounded-lg bg-zinc-50 dark:bg-[#151820] border border-zinc-300 dark:border-white/[0.07] text-xs text-zinc-900 dark:text-zinc-100 focus:border-orange-500 focus:outline-none cursor-pointer"
              >
                {EXIT_EFFECTS.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label htmlFor="motion-start-frame" className="text-xs text-zinc-500 dark:text-zinc-400">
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
                className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-50 dark:bg-[#151820] border border-zinc-300 dark:border-white/[0.07] text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:border-orange-500 focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="motion-damping" className="text-xs text-zinc-500 dark:text-zinc-400">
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
                className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-50 dark:bg-[#151820] border border-zinc-300 dark:border-white/[0.07] text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:border-orange-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label htmlFor="motion-stiffness" className="text-xs text-zinc-500 dark:text-zinc-400">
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
                className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-50 dark:bg-[#151820] border border-zinc-300 dark:border-white/[0.07] text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:border-orange-500 focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="motion-distance" className="text-xs text-zinc-500 dark:text-zinc-400">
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
                className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-50 dark:bg-[#151820] border border-zinc-300 dark:border-white/[0.07] text-xs font-mono text-zinc-900 dark:text-zinc-100 focus:border-orange-500 focus:outline-none"
              />
            </div>
          </div>

          {layer.motion.loopEffect && layer.motion.loopEffect !== 'none' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label htmlFor="loop-intensity-slider" className="text-zinc-700 dark:text-zinc-300">
                  Loop Intensity
                </label>
                <span className="font-mono text-zinc-500 dark:text-zinc-400">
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
      )}
    </aside>
  );
};

