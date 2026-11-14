import React, { useEffect, useRef, useState } from 'react';
import {
  Crosshair,
  Eye,
  Layers,
  MousePointer,
  PanelLeft,
  PanelRight,
  Redo2,
  SquareDashedMousePointer,
  SquareX,
  Undo2,
  ZoomIn,
  ZoomOut,
  Maximize2,
} from 'lucide-react';
import type { ExtractedLayer, PixelBox, SourceImageAsset } from '../types/layers';

export type CanvasToolMode = 'smart-select' | 'manual-crop' | 'inspect';
type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

interface CanvasWorkspaceProps {
  leftOpen: boolean;
  rightOpen: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  sourceAsset: SourceImageAsset | null;
  layers: ExtractedLayer[];
  selectedLayerId: string | null;
  toolMode: CanvasToolMode;
  onToolModeChange: (mode: CanvasToolMode) => void;
  onSelectLayer: (id: string) => void;
  onSmartSelectClick: (pxX: number, pxY: number) => void;
  onManualBoxCreate: (bbox: PixelBox) => void;
  onUpdateLayerBox: (id: string, bbox: PixelBox, commit?: boolean) => void;
  isProcessing: boolean;
  processingLabel: string;
  onStopAi: () => void;
  onUploadClick: () => void;
}

const CATEGORY_COLORS: Record<ExtractedLayer['category'], string> = {
  'ui-element': '#F97316',
  shape: '#38BDF8',
  object: '#10B981',
};

const HANDLE_CURSORS: Record<ResizeHandle, string> = {
  nw: 'nwse-resize',
  n: 'ns-resize',
  ne: 'nesw-resize',
  e: 'ew-resize',
  se: 'nwse-resize',
  s: 'ns-resize',
  sw: 'nesw-resize',
  w: 'ew-resize',
};

const HANDLE_POSITIONS: Array<{
  id: ResizeHandle;
  style: React.CSSProperties;
}> = [
  { id: 'nw', style: { top: -4, left: -4 } },
  { id: 'n', style: { top: -4, left: '50%', transform: 'translateX(-50%)' } },
  { id: 'ne', style: { top: -4, right: -4 } },
  { id: 'e', style: { top: '50%', right: -4, transform: 'translateY(-50%)' } },
  { id: 'se', style: { bottom: -4, right: -4 } },
  { id: 's', style: { bottom: -4, left: '50%', transform: 'translateX(-50%)' } },
  { id: 'sw', style: { bottom: -4, left: -4 } },
  { id: 'w', style: { top: '50%', left: -4, transform: 'translateY(-50%)' } },
];

export const CanvasWorkspace: React.FC<CanvasWorkspaceProps> = ({
  leftOpen,
  rightOpen,
  onToggleLeft,
  onToggleRight,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  sourceAsset,
  layers,
  selectedLayerId,
  toolMode,
  onToolModeChange,
  onSelectLayer,
  onSmartSelectClick,
  onManualBoxCreate,
  onUpdateLayerBox,
  isProcessing,
  processingLabel,
  onStopAi,
  onUploadClick,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState<number>(1);
  const [viewMode, setViewMode] = useState<'source' | 'isolated'>('source');
  const [hoveredLayerId, setHoveredLayerId] = useState<string | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);
  const [clickPulse, setClickPulse] = useState<{ x: number; y: number } | null>(null);
  const [activeInteraction, setActiveInteraction] = useState<{
    kind: 'move' | 'resize';
    id: string;
    handle?: ResizeHandle;
    startClientX: number;
    startClientY: number;
    origBox: PixelBox;
  } | null>(null);

  const latestCallbacksRef = useRef({
    onManualBoxCreate,
    onUpdateLayerBox,
  });
  latestCallbacksRef.current = {
    onManualBoxCreate,
    onUpdateLayerBox,
  };

  const dragStartRef = useRef(dragStart);
  dragStartRef.current = dragStart;
  const dragCurrentRef = useRef(dragCurrent);
  dragCurrentRef.current = dragCurrent;
  const interactionRef = useRef(activeInteraction);
  interactionRef.current = activeInteraction;

  const computeImageCoords = (clientX: number, clientY: number): { x: number; y: number } => {
    const el = stageRef.current;
    if (!el || !sourceAsset) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const normX = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const normY = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    return {
      x: Math.round(normX * sourceAsset.width),
      y: Math.round(normY * sourceAsset.height),
    };
  };

  const computeUpdatedBox = (
    interaction: NonNullable<typeof activeInteraction>,
    clientX: number,
    clientY: number
  ): PixelBox => {
    const el = stageRef.current;
    if (!el || !sourceAsset) return interaction.origBox;
    const rect = el.getBoundingClientRect();
    const scaleX = sourceAsset.width / Math.max(1, rect.width);
    const scaleY = sourceAsset.height / Math.max(1, rect.height);
    const dx = Math.round((clientX - interaction.startClientX) * scaleX);
    const dy = Math.round((clientY - interaction.startClientY) * scaleY);
    const orig = interaction.origBox;

    if (interaction.kind === 'move') {
      const nx = Math.max(0, Math.min(sourceAsset.width - orig.width, orig.x + dx));
      const ny = Math.max(0, Math.min(sourceAsset.height - orig.height, orig.y + dy));
      return { ...orig, x: nx, y: ny };
    }

    const minSize = 12;
    let left = orig.x;
    let top = orig.y;
    let right = orig.x + orig.width;
    let bottom = orig.y + orig.height;
    const handle = interaction.handle ?? 'se';

    if (handle.includes('w')) {
      left = Math.max(0, Math.min(right - minSize, orig.x + dx));
    }
    if (handle.includes('e')) {
      right = Math.min(sourceAsset.width, Math.max(left + minSize, orig.x + orig.width + dx));
    }
    if (handle.includes('n')) {
      top = Math.max(0, Math.min(bottom - minSize, orig.y + dy));
    }
    if (handle.includes('s')) {
      bottom = Math.min(sourceAsset.height, Math.max(top + minSize, orig.y + orig.height + dy));
    }

    return {
      x: left,
      y: top,
      width: Math.max(minSize, right - left),
      height: Math.max(minSize, bottom - top),
    };
  };

  const isDraggingMarquee = Boolean(dragStart);
  const isDraggingBox = Boolean(activeInteraction);

  useEffect(() => {
    if (!isDraggingMarquee && !isDraggingBox) return;

    const handlePointerMove = (e: PointerEvent) => {
      if (interactionRef.current) {
        const nextBox = computeUpdatedBox(interactionRef.current, e.clientX, e.clientY);
        latestCallbacksRef.current.onUpdateLayerBox(interactionRef.current.id, nextBox, false);
        return;
      }
      if (dragStartRef.current) {
        setDragCurrent(computeImageCoords(e.clientX, e.clientY));
      }
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (interactionRef.current) {
        const finalBox = computeUpdatedBox(interactionRef.current, e.clientX, e.clientY);
        latestCallbacksRef.current.onUpdateLayerBox(interactionRef.current.id, finalBox, true);
        setActiveInteraction(null);
        return;
      }
      if (dragStartRef.current) {
        const endPt = computeImageCoords(e.clientX, e.clientY);
        const startPt = dragStartRef.current;
        const x = Math.min(startPt.x, endPt.x);
        const y = Math.min(startPt.y, endPt.y);
        const width = Math.abs(endPt.x - startPt.x);
        const height = Math.abs(endPt.y - startPt.y);
        setDragStart(null);
        setDragCurrent(null);
        if (width >= 10 && height >= 10) {
          latestCallbacksRef.current.onManualBoxCreate({ x, y, width, height });
        }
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
  });

  if (!sourceAsset) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-[#090A0D] text-center">
        <div className="max-w-sm space-y-4">
          <div className="w-11 h-11 rounded-xl bg-[#13151B] border border-white/[0.08] flex items-center justify-center mx-auto text-zinc-200">
            <Layers className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-zinc-100">
              Load an image to separate layers
            </h2>
            <p className="text-xs text-zinc-400 leading-relaxed">
              Upload a UI mockup, geometric graphic, or object illustration to isolate transparent PNG layers.
            </p>
          </div>
          <button
            type="button"
            onClick={onUploadClick}
            className="px-4 py-2 rounded-lg bg-zinc-100 hover:bg-white text-zinc-950 font-semibold text-xs transition-colors cursor-pointer"
          >
            Upload Image
          </button>
        </div>
      </div>
    );
  }

  const pickSmallestContainingLayer = (px: number, py: number): ExtractedLayer | null => {
    const matches = layers.filter(
      (l) =>
        l.visible &&
        px >= l.bbox.x &&
        px <= l.bbox.x + l.bbox.width &&
        py >= l.bbox.y &&
        py <= l.bbox.y + l.bbox.height
    );
    if (matches.length === 0) return null;
    matches.sort((a, b) => {
      const areaA = a.bbox.width * a.bbox.height;
      const areaB = b.bbox.width * b.bbox.height;
      if (Math.abs(areaA - areaB) > 250) return areaA - areaB;
      return b.zIndex - a.zIndex;
    });
    return matches[0];
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isProcessing) return;
    if (e.button !== 0) return;
    const pt = computeImageCoords(e.clientX, e.clientY);

    if (toolMode === 'smart-select') {
      setClickPulse(pt);
      setTimeout(() => setClickPulse(null), 650);
      onSmartSelectClick(pt.x, pt.y);
      return;
    }

    if (toolMode === 'manual-crop') {
      e.preventDefault();
      setDragStart(pt);
      setDragCurrent(pt);
      return;
    }

    if (toolMode === 'inspect') {
      const hit = pickSmallestContainingLayer(pt.x, pt.y);
      if (hit) {
        e.preventDefault();
        onSelectLayer(hit.id);
        setActiveInteraction({
          kind: 'move',
          id: hit.id,
          startClientX: e.clientX,
          startClientY: e.clientY,
          origBox: hit.bbox,
        });
      }
    }
  };

  const marqueeBox =
    dragStart && dragCurrent
      ? {
          x: Math.min(dragStart.x, dragCurrent.x),
          y: Math.min(dragStart.y, dragCurrent.y),
          width: Math.abs(dragCurrent.x - dragStart.x),
          height: Math.abs(dragCurrent.y - dragStart.y),
        }
      : null;

  const sortedLayers = [...layers].sort((a, b) => a.zIndex - b.zIndex);
  const selectedLayer = layers.find((l) => l.id === selectedLayerId && l.visible) ?? null;

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-[#090A0D] relative overflow-hidden">
      {/* Minimalist Studio Toolbar */}
      <div className="h-11 px-3 border-b border-white/[0.06] bg-[#0E1014] flex items-center justify-between gap-2 shrink-0 overflow-x-auto">
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={onToggleLeft}
            aria-expanded={leftOpen}
            aria-label={leftOpen ? 'Hide layers sidebar' : 'Show layers sidebar'}
            title={leftOpen ? 'Hide layers sidebar' : 'Show layers sidebar'}
            className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              leftOpen
                ? 'bg-white/[0.08] text-zinc-100'
                : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05]'
            }`}
          >
            <PanelLeft className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Layers</span>
          </button>

          <div className="h-4 w-px bg-white/[0.08] mx-0.5 shrink-0" aria-hidden="true" />

          {/* Primary Selection Tools */}
          <div className="flex items-center gap-0.5 p-0.5 bg-[#151820] rounded-lg">
            <button
              type="button"
              onClick={() => onToolModeChange('smart-select')}
              aria-label="Smart Select tool"
              className={`flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                toolMode === 'smart-select'
                  ? 'bg-orange-500 text-zinc-950 font-semibold'
                  : 'text-zinc-300 hover:text-white'
              }`}
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Smart Select</span>
              <span className="sm:hidden">Smart</span>
            </button>
            <button
              type="button"
              onClick={() => onToolModeChange('manual-crop')}
              aria-label="Box Crop tool"
              className={`flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                toolMode === 'manual-crop'
                  ? 'bg-orange-500 text-zinc-950 font-semibold'
                  : 'text-zinc-300 hover:text-white'
              }`}
            >
              <SquareDashedMousePointer className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Box Crop</span>
              <span className="sm:hidden">Crop</span>
            </button>
            <button
              type="button"
              onClick={() => onToolModeChange('inspect')}
              aria-label="Inspect and Move Layers tool"
              className={`flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                toolMode === 'inspect'
                  ? 'bg-orange-500 text-zinc-950 font-semibold'
                  : 'text-zinc-300 hover:text-white'
              }`}
            >
              <MousePointer className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Select &amp; Move</span>
              <span className="xl:hidden">Move</span>
            </button>
          </div>

          <div className="h-4 w-px bg-white/[0.08] mx-0.5 shrink-0" aria-hidden="true" />

          {/* Undo / Redo */}
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              aria-label="Undo"
              title="Undo (Ctrl+Z)"
              className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-zinc-300 hover:text-white hover:bg-white/[0.06] disabled:text-zinc-600 disabled:hover:bg-transparent transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
            >
              <Undo2 className="w-3.5 h-3.5" />
              <span className="hidden 2xl:inline">Undo</span>
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              aria-label="Redo"
              title="Redo (Ctrl+Shift+Z)"
              className="flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium text-zinc-300 hover:text-white hover:bg-white/[0.06] disabled:text-zinc-600 disabled:hover:bg-transparent transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
            >
              <Redo2 className="w-3.5 h-3.5" />
              <span className="hidden 2xl:inline">Redo</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-1.5 ml-auto shrink-0">
          <div className="flex items-center gap-0.5 p-0.5 bg-[#151820] rounded-lg">
            <button
              type="button"
              onClick={() => setViewMode('source')}
              className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'source'
                  ? 'bg-[#252A36] text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Source
            </button>
            <button
              type="button"
              onClick={() => setViewMode('isolated')}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'isolated'
                  ? 'bg-[#252A36] text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Eye className="w-3 h-3" />
              <span>Cutouts</span>
            </button>
          </div>

          <div className="hidden md:flex items-center gap-0.5 bg-[#151820] rounded-lg px-1 py-0.5">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))}
              aria-label="Zoom out"
              className="p-1 text-zinc-400 hover:text-white rounded cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono text-[11px] text-zinc-300 w-10 text-center">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2, Number((z + 0.15).toFixed(2))))}
              aria-label="Zoom in"
              className="p-1 text-zinc-400 hover:text-white rounded cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              aria-label="Reset zoom"
              className="p-1 text-zinc-400 hover:text-white rounded cursor-pointer"
            >
              <Maximize2 className="w-3 h-3" />
            </button>
          </div>

          <button
            type="button"
            onClick={onToggleRight}
            aria-expanded={rightOpen}
            aria-label={rightOpen ? 'Hide inspector sidebar' : 'Show inspector sidebar'}
            title={rightOpen ? 'Hide inspector sidebar' : 'Show inspector sidebar'}
            className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              rightOpen
                ? 'bg-white/[0.08] text-zinc-100'
                : 'text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.05]'
            }`}
          >
            <PanelRight className="w-3.5 h-3.5" />
            <span className="hidden 2xl:inline">Inspector</span>
          </button>
        </div>
      </div>

      {/* Quiet Helper Strip */}
      <div className="px-4 py-1.5 border-b border-white/[0.04] bg-[#0B0C10] flex items-center justify-between text-[11px] text-zinc-400 shrink-0 gap-2">
        <div className="flex items-center gap-2 truncate min-w-0">
          <span className="text-zinc-200 font-medium whitespace-nowrap">
            {toolMode === 'smart-select'
              ? 'Smart Select'
              : toolMode === 'manual-crop'
              ? 'Box Crop'
              : 'Select & Move'}
          </span>
          <span className="hidden sm:inline text-zinc-600" aria-hidden="true">·</span>
          <span className="hidden sm:inline truncate text-zinc-500">
            {toolMode === 'smart-select'
              ? 'Click any object, card, or shape to extract a transparent layer'
              : toolMode === 'manual-crop'
              ? 'Drag across any region to crop a clean transparent cutout'
              : 'Drag a box to reposition or pull handles to resize'}
          </span>
        </div>
        <div className="font-mono text-zinc-500 whitespace-nowrap shrink-0">
          {sourceAsset.width} × {sourceAsset.height} · {layers.length} layers
        </div>
      </div>

      {/* Interactive Viewport Stage */}
      <div className="flex-1 overflow-auto flex items-center justify-center p-4 sm:p-8 checkerboard-bg relative">
        <div
          ref={stageRef}
          data-testid="interactive-canvas-stage"
          onPointerDown={handleStagePointerDown}
          style={{
            width:
              zoom <= 1
                ? `min(100%, ${Math.round(780 * zoom)}px)`
                : `${Math.round(780 * zoom)}px`,
            aspectRatio: `${sourceAsset.width} / ${sourceAsset.height}`,
            cursor:
              toolMode === 'smart-select' || toolMode === 'manual-crop'
                ? 'crosshair'
                : activeInteraction?.kind === 'move'
                ? 'grabbing'
                : 'default',
            touchAction: 'none',
          }}
          className="relative isolate select-none shadow-2xl border border-white/[0.1] rounded-lg overflow-hidden shrink-0 transition-transform duration-100"
        >
          {viewMode === 'source' ? (
            <img
              src={sourceAsset.url}
              alt={sourceAsset.name}
              referrerPolicy="no-referrer"
              draggable={false}
              className="w-full h-full object-fill block pointer-events-none"
            />
          ) : (
            <div className="w-full h-full checkerboard-light relative">
              {sortedLayers
                .filter((l) => l.visible && l.previewDataUrl)
                .map((layer) => {
                  const leftPct = (layer.bbox.x / sourceAsset.width) * 100;
                  const topPct = (layer.bbox.y / sourceAsset.height) * 100;
                  const widthPct = (layer.bbox.width / sourceAsset.width) * 100;
                  const heightPct = (layer.bbox.height / sourceAsset.height) * 100;
                  return (
                    <img
                      key={layer.id}
                      src={layer.previewDataUrl}
                      alt={layer.name}
                      draggable={false}
                      style={{
                        left: `${leftPct}%`,
                        top: `${topPct}%`,
                        width: `${widthPct}%`,
                        height: `${heightPct}%`,
                        zIndex: layer.zIndex,
                      }}
                      className="absolute object-fill pointer-events-none drop-shadow-[0_4px_12px_rgba(0,0,0,0.3)]"
                    />
                  );
                })}
            </div>
          )}

          {/* Bounding Box Overlays */}
          {sortedLayers.map((layer) => {
            if (!layer.visible) return null;
            const leftPct = (layer.bbox.x / sourceAsset.width) * 100;
            const topPct = (layer.bbox.y / sourceAsset.height) * 100;
            const widthPct = (layer.bbox.width / sourceAsset.width) * 100;
            const heightPct = (layer.bbox.height / sourceAsset.height) * 100;
            const isSelected = layer.id === selectedLayerId;
            const isHovered = layer.id === hoveredLayerId;
            const color = CATEGORY_COLORS[layer.category];

            return (
              <div
                key={layer.id}
                role="button"
                tabIndex={toolMode === 'inspect' ? 0 : -1}
                aria-label={`Select layer ${layer.name}`}
                onMouseEnter={() => {
                  if (toolMode === 'inspect') setHoveredLayerId(layer.id);
                }}
                onMouseLeave={() => {
                  if (hoveredLayerId === layer.id) setHoveredLayerId(null);
                }}
                onPointerDown={(e) => {
                  if (toolMode !== 'inspect' || e.button !== 0) return;
                  e.stopPropagation();
                  e.preventDefault();
                  const pt = computeImageCoords(e.clientX, e.clientY);
                  const target = pickSmallestContainingLayer(pt.x, pt.y) ?? layer;
                  onSelectLayer(target.id);
                  setActiveInteraction({
                    kind: 'move',
                    id: target.id,
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    origBox: target.bbox,
                  });
                }}
                onKeyDown={(e) => {
                  if (toolMode !== 'inspect') return;
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectLayer(layer.id);
                    return;
                  }
                  const step = e.shiftKey ? 10 : 2;
                  let nx = layer.bbox.x;
                  let ny = layer.bbox.y;
                  if (e.key === 'ArrowLeft') nx = Math.max(0, nx - step);
                  else if (e.key === 'ArrowRight') nx = Math.min(sourceAsset.width - layer.bbox.width, nx + step);
                  else if (e.key === 'ArrowUp') ny = Math.max(0, ny - step);
                  else if (e.key === 'ArrowDown') ny = Math.min(sourceAsset.height - layer.bbox.height, ny + step);
                  else return;
                  e.preventDefault();
                  onUpdateLayerBox(layer.id, { ...layer.bbox, x: nx, y: ny }, true);
                }}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  width: `${widthPct}%`,
                  height: `${heightPct}%`,
                  borderColor: isSelected
                    ? '#F97316'
                    : isHovered
                    ? color
                    : 'rgba(255, 255, 255, 0.22)',
                  backgroundColor: isSelected
                    ? 'rgba(249, 115, 22, 0.06)'
                    : isHovered
                    ? 'rgba(255, 255, 255, 0.04)'
                    : 'transparent',
                  pointerEvents: toolMode === 'inspect' ? 'auto' : 'none',
                  cursor: toolMode === 'inspect' ? 'grab' : 'default',
                  zIndex: 10 + layer.zIndex,
                }}
                className={`absolute border transition-colors ${
                  isSelected
                    ? 'border-[1.5px] shadow-[0_0_0_1px_rgba(249,115,22,0.35)]'
                    : ''
                }`}
              >
                {(isSelected || isHovered) && (
                  <div
                    style={{
                      backgroundColor: isSelected ? '#F97316' : color,
                      top: topPct < 6 ? 4 : -22,
                    }}
                    className={`absolute ${
                      leftPct > 65 ? 'right-0' : 'left-0'
                    } max-w-[200px] truncate px-1.5 py-0.5 rounded text-[11px] font-medium text-zinc-950 whitespace-nowrap shadow-sm pointer-events-none z-50`}
                  >
                    {layer.name} · {layer.shape}
                  </div>
                )}
              </div>
            );
          })}

          {/* Selected Layer Resize Handles Overlay */}
          {toolMode === 'inspect' && selectedLayer && (
            <div
              data-testid="selected-layer-handles"
              style={{
                left: `${(selectedLayer.bbox.x / sourceAsset.width) * 100}%`,
                top: `${(selectedLayer.bbox.y / sourceAsset.height) * 100}%`,
                width: `${(selectedLayer.bbox.width / sourceAsset.width) * 100}%`,
                height: `${(selectedLayer.bbox.height / sourceAsset.height) * 100}%`,
                zIndex: 55,
              }}
              className="absolute pointer-events-none border-[1.5px] border-orange-400"
            >
              {HANDLE_POSITIONS.map((h) => (
                <div
                  key={h.id}
                  data-testid={`resize-handle-${h.id}`}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.stopPropagation();
                    e.preventDefault();
                    setActiveInteraction({
                      kind: 'resize',
                      handle: h.id,
                      id: selectedLayer.id,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      origBox: selectedLayer.bbox,
                    });
                  }}
                  style={{
                    ...h.style,
                    cursor: HANDLE_CURSORS[h.id],
                  }}
                  className="absolute w-2.5 h-2.5 rounded-sm bg-white border border-orange-500 shadow pointer-events-auto"
                />
              ))}
            </div>
          )}

          {/* Manual Marquee Box */}
          {marqueeBox && (
            <div
              style={{
                left: `${(marqueeBox.x / sourceAsset.width) * 100}%`,
                top: `${(marqueeBox.y / sourceAsset.height) * 100}%`,
                width: `${(marqueeBox.width / sourceAsset.width) * 100}%`,
                height: `${(marqueeBox.height / sourceAsset.height) * 100}%`,
              }}
              className="absolute border-[1.5px] border-orange-400 bg-orange-500/12 z-50 pointer-events-none"
            >
              <div className="absolute -top-6 left-0 px-1.5 py-0.5 rounded bg-orange-500 text-[10px] font-mono font-semibold text-zinc-950 whitespace-nowrap">
                {marqueeBox.width} × {marqueeBox.height}
              </div>
            </div>
          )}

          {/* Smart Select Click Pulse */}
          {clickPulse && (
            <div
              style={{
                left: `${(clickPulse.x / sourceAsset.width) * 100}%`,
                top: `${(clickPulse.y / sourceAsset.height) * 100}%`,
              }}
              className="absolute -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full border-2 border-orange-400 bg-orange-400/20 animate-ping z-50 pointer-events-none"
            />
          )}

          {/* Loading Overlay */}
          {isProcessing && (
            <div className="absolute inset-0 bg-black/70 flex items-center justify-center z-50">
              <div className="px-4 py-3 rounded-xl bg-[#111318] border border-white/[0.1] flex items-center gap-3 shadow-2xl">
                <div className="w-4 h-4 border-2 border-orange-500 border-t-transparent rounded-full animate-spin shrink-0" />
                <span className="text-xs font-medium text-zinc-100">{processingLabel}</span>
                <button
                  type="button"
                  onClick={onStopAi}
                  className="ml-2 flex items-center gap-1 px-2.5 py-1 rounded-md bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  <SquareX className="w-3.5 h-3.5" />
                  Stop
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

