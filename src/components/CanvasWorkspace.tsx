import React, { useRef, useState } from 'react';
import {
  Crosshair,
  Eye,
  Layers,
  MousePointer,
  PanelLeft,
  PanelRight,
  SquareDashedMousePointer,
  SquareX,
  ZoomIn,
  ZoomOut,
  Maximize2,
} from 'lucide-react';
import type { ExtractedLayer, PixelBox, SourceImageAsset } from '../types/layers';

export type CanvasToolMode = 'smart-select' | 'manual-crop' | 'inspect';

interface CanvasWorkspaceProps {
  leftOpen: boolean;
  rightOpen: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  sourceAsset: SourceImageAsset | null;
  layers: ExtractedLayer[];
  selectedLayerId: string | null;
  toolMode: CanvasToolMode;
  onToolModeChange: (mode: CanvasToolMode) => void;
  onSelectLayer: (id: string) => void;
  onSmartSelectClick: (pxX: number, pxY: number) => void;
  onManualBoxCreate: (bbox: PixelBox) => void;
  onUpdateLayerBox: (id: string, bbox: PixelBox) => void;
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

export const CanvasWorkspace: React.FC<CanvasWorkspaceProps> = ({
  leftOpen,
  rightOpen,
  onToggleLeft,
  onToggleRight,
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
  const [movingBox, setMovingBox] = useState<{
    id: string;
    startClientX: number;
    startClientY: number;
    origBox: PixelBox;
  } | null>(null);

  if (!sourceAsset) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-[#0D1017] text-center">
        <div className="max-w-md border border-slate-800 bg-[#131822] rounded-xl p-8">
          <div className="w-12 h-12 rounded-lg bg-slate-800/80 border border-slate-700 flex items-center justify-center mx-auto mb-4 text-orange-400">
            <Layers className="w-6 h-6" />
          </div>
          <h2 className="text-lg font-semibold text-slate-100 mb-2">
            Load an image to separate layers
          </h2>
          <p className="text-sm text-slate-400 mb-6">
            Upload a UI mockup, geometric graphic, or object illustration to auto-crop elements into transparent PNG layers for Remotion.
          </p>
          <button
            type="button"
            onClick={onUploadClick}
            className="px-5 py-2.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-slate-950 font-semibold text-sm transition-colors cursor-pointer"
          >
            Upload Image
          </button>
        </div>
      </div>
    );
  }

  const getImageCoordinates = (clientX: number, clientY: number): { x: number; y: number } => {
    const el = stageRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    const normX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const normY = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return {
      x: Math.round(normX * sourceAsset.width),
      y: Math.round(normY * sourceAsset.height),
    };
  };

  const handleStageMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (isProcessing) return;
    if (e.button !== 0) return;
    const pt = getImageCoordinates(e.clientX, e.clientY);

    if (toolMode === 'smart-select') {
      setClickPulse(pt);
      setTimeout(() => setClickPulse(null), 650);
      onSmartSelectClick(pt.x, pt.y);
      return;
    }

    if (toolMode === 'manual-crop') {
      setDragStart(pt);
      setDragCurrent(pt);
    }
  };

  const handleStageMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (movingBox && stageRef.current) {
      const rect = stageRef.current.getBoundingClientRect();
      const scaleX = sourceAsset.width / rect.width;
      const scaleY = sourceAsset.height / rect.height;
      const dx = Math.round((e.clientX - movingBox.startClientX) * scaleX);
      const dy = Math.round((e.clientY - movingBox.startClientY) * scaleY);
      const nx = Math.max(
        0,
        Math.min(sourceAsset.width - movingBox.origBox.width, movingBox.origBox.x + dx)
      );
      const ny = Math.max(
        0,
        Math.min(sourceAsset.height - movingBox.origBox.height, movingBox.origBox.y + dy)
      );
      onUpdateLayerBox(movingBox.id, {
        ...movingBox.origBox,
        x: nx,
        y: ny,
      });
      return;
    }

    if (toolMode === 'manual-crop' && dragStart) {
      setDragCurrent(getImageCoordinates(e.clientX, e.clientY));
    }
  };

  const handleStageMouseUp = () => {
    if (movingBox) {
      setMovingBox(null);
      return;
    }

    if (toolMode === 'manual-crop' && dragStart && dragCurrent) {
      const x = Math.min(dragStart.x, dragCurrent.x);
      const y = Math.min(dragStart.y, dragCurrent.y);
      const width = Math.abs(dragCurrent.x - dragStart.x);
      const height = Math.abs(dragCurrent.y - dragStart.y);
      if (width >= 14 && height >= 14) {
        onManualBoxCreate({ x, y, width, height });
      }
      setDragStart(null);
      setDragCurrent(null);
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

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-[#0D1017] relative overflow-hidden">
      {/* Canvas Sub-Toolbar */}
      <div className="min-h-12 px-3 sm:px-4 py-2 border-b border-slate-800/80 bg-[#111621] flex flex-wrap items-center justify-between gap-2 sm:gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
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

          <div className="flex items-center gap-1 p-1 bg-[#0B0E15] rounded-lg border border-slate-800/80">
            <button
              type="button"
              onClick={() => onToolModeChange('smart-select')}
              aria-label="Smart Select tool"
              className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                toolMode === 'smart-select'
                  ? 'bg-orange-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <Crosshair className="w-3.5 h-3.5" />
              Smart Select
            </button>
            <button
              type="button"
              onClick={() => onToolModeChange('manual-crop')}
              aria-label="Box Crop tool"
              className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                toolMode === 'manual-crop'
                  ? 'bg-orange-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <SquareDashedMousePointer className="w-3.5 h-3.5" />
              Box Crop
            </button>
            <button
              type="button"
              onClick={() => onToolModeChange('inspect')}
              aria-label="Inspect and Move Layers tool"
              className={`flex items-center gap-1.5 px-2.5 sm:px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                toolMode === 'inspect'
                  ? 'bg-orange-500 text-slate-950 font-semibold'
                  : 'text-slate-300 hover:text-white hover:bg-slate-800/60'
              }`}
            >
              <MousePointer className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Select &amp; Move</span>
              <span className="sm:hidden">Move</span>
            </button>
          </div>
        </div>

        {/* View Mode: Original Source vs Isolated Transparent Cutouts */}
        <div className="flex items-center gap-2 ml-auto">
          <div className="flex items-center gap-1 p-1 bg-[#0B0E15] rounded-lg border border-slate-800/80">
            <button
              type="button"
              onClick={() => setViewMode('source')}
              className={`px-2 sm:px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'source'
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span className="hidden sm:inline">Source Overlay</span>
              <span className="sm:hidden">Source</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('isolated')}
              className={`flex items-center gap-1.5 px-2 sm:px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                viewMode === 'isolated'
                  ? 'bg-slate-800 text-slate-100'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Transparent Cutouts</span>
              <span className="sm:hidden">Cutouts</span>
            </button>
          </div>

          <div className="hidden md:flex items-center gap-1 border border-slate-800/80 bg-[#0B0E15] rounded-lg px-1.5 py-1">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))}
              aria-label="Zoom out"
              className="p-1 text-slate-400 hover:text-white rounded cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="font-mono text-xs text-slate-300 w-12 text-center">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2, Number((z + 0.15).toFixed(2))))}
              aria-label="Zoom in"
              className="p-1 text-slate-400 hover:text-white rounded cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              aria-label="Reset zoom"
              className="p-1 text-slate-400 hover:text-white rounded cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>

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

      {/* Contextual Helper Strip (clean unboxed text) */}
      <div className="px-3 sm:px-4 py-2 border-b border-slate-800/50 bg-[#0F141E] flex items-center justify-between text-xs text-slate-400 shrink-0 gap-2">
        <div className="flex items-center gap-2 truncate min-w-0">
          <span className="text-slate-200 font-medium whitespace-nowrap">
            {toolMode === 'smart-select'
              ? 'Smart Select active'
              : toolMode === 'manual-crop'
              ? 'Box Crop active'
              : 'Select & Move active'}
          </span>
          <span className="hidden sm:inline" aria-hidden="true">·</span>
          <span className="hidden sm:inline truncate">
            {toolMode === 'smart-select'
              ? 'Click any button, card, shape, or object to auto-isolate its transparent layer'
              : toolMode === 'manual-crop'
              ? 'Drag a rectangle around any element to extract a new transparent asset'
              : 'Click a bounding box to inspect or drag to reposition'}
          </span>
        </div>
        <div className="font-mono text-slate-400 whitespace-nowrap shrink-0">
          {sourceAsset.width} × {sourceAsset.height} px · {layers.length} layers
        </div>
      </div>

      {/* Interactive Viewport Stage */}
      <div className="flex-1 overflow-auto flex items-center justify-center p-3 sm:p-6 checkerboard-bg relative">
        <div
          ref={stageRef}
          data-testid="interactive-canvas-stage"
          onMouseDown={handleStageMouseDown}
          onMouseMove={handleStageMouseMove}
          onMouseUp={handleStageMouseUp}
          onMouseLeave={() => {
            if (movingBox) setMovingBox(null);
            if (dragStart) {
              setDragStart(null);
              setDragCurrent(null);
            }
          }}
          style={{
            width:
              zoom <= 1
                ? `min(100%, ${Math.round(780 * zoom)}px)`
                : `${Math.round(780 * zoom)}px`,
            aspectRatio: `${sourceAsset.width} / ${sourceAsset.height}`,
            cursor:
              toolMode === 'smart-select'
                ? 'crosshair'
                : toolMode === 'manual-crop'
                ? 'crosshair'
                : 'default',
          }}
          className="relative isolate select-none shadow-2xl border border-slate-700/70 rounded-md overflow-hidden shrink-0 transition-transform duration-100"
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
                      className="absolute object-fill pointer-events-none drop-shadow-[0_4px_12px_rgba(0,0,0,0.35)]"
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
                tabIndex={0}
                aria-label={`Select layer ${layer.name}`}
                onMouseEnter={() => setHoveredLayerId(layer.id)}
                onMouseLeave={() => setHoveredLayerId(null)}
                onMouseDown={(e) => {
                  if (toolMode === 'inspect') {
                    e.stopPropagation();
                    onSelectLayer(layer.id);
                    setMovingBox({
                      id: layer.id,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      origBox: layer.bbox,
                    });
                  } else if (toolMode === 'smart-select') {
                    // Let clicks fall through to smart-select coordinates unless clicking label badge
                  }
                }}
                onClick={(e) => {
                  if (toolMode === 'inspect') {
                    e.stopPropagation();
                    onSelectLayer(layer.id);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectLayer(layer.id);
                  }
                }}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  width: `${widthPct}%`,
                  height: `${heightPct}%`,
                  borderColor: isSelected ? '#F97316' : isHovered ? color : `${color}88`,
                  backgroundColor: isSelected
                    ? 'rgba(249, 115, 22, 0.08)'
                    : isHovered
                    ? 'rgba(255, 255, 255, 0.06)'
                    : 'transparent',
                  pointerEvents: toolMode === 'inspect' ? 'auto' : 'none',
                  zIndex: isSelected ? 40 : 10 + layer.zIndex,
                }}
                className={`absolute border-[1.5px] transition-colors ${
                  isSelected ? 'border-solid shadow-[0_0_0_1px_rgba(249,115,22,0.4)]' : 'border-dashed'
                }`}
              >
                {(isSelected || isHovered) && (
                  <div
                    style={{ backgroundColor: isSelected ? '#F97316' : color }}
                    className="absolute -top-6 left-0 px-1.5 py-0.5 rounded text-[11px] font-medium text-slate-950 whitespace-nowrap shadow-sm pointer-events-none"
                  >
                    {layer.name} · {layer.shape}
                  </div>
                )}
              </div>
            );
          })}

          {/* Manual Marquee Box */}
          {marqueeBox && (
            <div
              style={{
                left: `${(marqueeBox.x / sourceAsset.width) * 100}%`,
                top: `${(marqueeBox.y / sourceAsset.height) * 100}%`,
                width: `${(marqueeBox.width / sourceAsset.width) * 100}%`,
                height: `${(marqueeBox.height / sourceAsset.height) * 100}%`,
              }}
              className="absolute border-2 border-orange-400 bg-orange-500/15 z-50 pointer-events-none"
            />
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
            <div className="absolute inset-0 bg-slate-950/65 backdrop-blur-[2px] flex items-center justify-center z-50">
              <div className="px-5 py-3.5 rounded-lg bg-[#141923] border border-slate-700 flex items-center gap-3 shadow-xl">
                <div className="w-4 h-4 border-2 border-orange-500 border-t-transparent rounded-full animate-spin shrink-0" />
                <span className="text-sm font-medium text-slate-100">{processingLabel}</span>
                <button
                  type="button"
                  onClick={onStopAi}
                  className="ml-2 flex items-center gap-1 px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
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
