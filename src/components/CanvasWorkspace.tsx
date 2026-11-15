import React, { useEffect, useRef, useState } from 'react';
import {
  Crosshair,
  Eraser,
  Eye,
  Layers,
  Maximize2,
  MousePointer,
  Paintbrush,
  PanelLeft,
  PanelRight,
  Redo2,
  SquareDashedMousePointer,
  SquareX,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  ExtractedLayer,
  LayerMaskRegion,
  PixelBox,
  SourceImageAsset,
} from '../types/layers';
import { decodeMaskRegionIntoBox } from '../utils/layerMasks';
import { computeSnapBox, type SnapGuide } from '../utils/canvasGuides';

export type CanvasToolMode =
  | 'smart-select'
  | 'smart-brush'
  | 'manual-crop'
  | 'eraser'
  | 'inspect';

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
  activeSelectionMask: LayerMaskRegion | null;
  onSmartBrushCommit: (
    points: Array<{ x: number; y: number }>,
    mode: 'add' | 'subtract',
    brushSize: number,
    autoCompleteObject: boolean
  ) => void;
  onExtractSmartBrushSelection: () => void;
  onClearSmartBrushSelection: () => void;
  onLayerEraseCommit: (
    layerId: string,
    strokePoints: Array<{ x: number; y: number }>,
    eraserSize: number,
    erasedFeather: number
  ) => void;
  onLockedLayerAttempt?: (layerName: string) => void;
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
  activeSelectionMask,
  onSmartBrushCommit,
  onExtractSmartBrushSelection,
  onClearSmartBrushSelection,
  onLayerEraseCommit,
  onLockedLayerAttempt,
  isProcessing,
  processingLabel,
  onStopAi,
  onUploadClick,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [zoom, setZoom] = useState<number>(1);
  const [viewMode, setViewMode] = useState<'source' | 'isolated' | 'matte'>('source');
  const [hoveredLayerId, setHoveredLayerId] = useState<string | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);
  const [clickPulse, setClickPulse] = useState<{ x: number; y: number } | null>(null);

  const [brushMode, setBrushMode] = useState<'add' | 'subtract'>('add');
  const [brushSize, setBrushSize] = useState<number>(28);
  const [autoCompleteObject, setAutoCompleteObject] = useState<boolean>(true);
  const [eraserSize, setEraserSize] = useState<number>(24);
  const [eraserFeather, setEraserFeather] = useState<number>(0);
  const [dimOtherLayers, setDimOtherLayers] = useState<boolean>(true);
  const [cursorImgPos, setCursorImgPos] = useState<{ x: number; y: number } | null>(null);
  const [isBrushDragging, setIsBrushDragging] = useState<boolean>(false);
  const [isErasingDragging, setIsErasingDragging] = useState<boolean>(false);
  const [strokeDrawTick, setStrokeDrawTick] = useState<number>(0);
  const [spaceHeld, setSpaceHeld] = useState<boolean>(false);
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);

  const panOriginRef = useRef<{
    clientX: number;
    clientY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  const [activeInteraction, setActiveInteraction] = useState<{
    kind: 'move' | 'resize';
    id: string;
    handle?: ResizeHandle;
    startClientX: number;
    startClientY: number;
    origBox: PixelBox;
  } | null>(null);

  const brushStrokeRef = useRef<Array<{ x: number; y: number }>>([]);
  const eraseStrokeRef = useRef<{
    layerId: string;
    points: Array<{ x: number; y: number }>;
  } | null>(null);

  const latestCallbacksRef = useRef({
    onManualBoxCreate,
    onUpdateLayerBox,
    onSmartBrushCommit,
    onExtractSmartBrushSelection,
    onClearSmartBrushSelection,
    onLayerEraseCommit,
  });
  latestCallbacksRef.current = {
    onManualBoxCreate,
    onUpdateLayerBox,
    onSmartBrushCommit,
    onExtractSmartBrushSelection,
    onClearSmartBrushSelection,
    onLayerEraseCommit,
  };

  const dragStartRef = useRef(dragStart);
  dragStartRef.current = dragStart;
  const interactionRef = useRef(activeInteraction);
  interactionRef.current = activeInteraction;

  // Automatically show the cutouts composite when switching to Eraser so
  // erased pixels and parent-layer restoration are immediately visible.
  useEffect(() => {
    if (toolMode === 'eraser' && viewMode === 'source') {
      setViewMode('isolated');
    }
  }, [toolMode, viewMode]);

  useEffect(() => {
    const active = layers.find((l) => l.id === selectedLayerId);
    if (active) {
      setEraserFeather(active.cleanup.erasedFeather ?? 0);
    }
  }, [selectedLayerId, layers]);

  // Spacebar hold for hand panning + pan pointer listeners
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.tagName === 'BUTTON' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      setSpaceHeld(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpaceHeld(false);
      }
    };
    const onBlur = () => {
      setSpaceHeld(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  useEffect(() => {
    if (!isPanning) return;
    const onMove = (e: PointerEvent) => {
      const origin = panOriginRef.current;
      const vp = viewportRef.current;
      if (!origin || !vp) return;
      vp.scrollLeft = origin.scrollLeft - (e.clientX - origin.clientX);
      vp.scrollTop = origin.scrollTop - (e.clientY - origin.clientY);
    };
    const onUp = () => {
      panOriginRef.current = null;
      setIsPanning(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [isPanning]);

  // Enter extracts and Escape clears an active Smart Brush selection
  useEffect(() => {
    if (toolMode !== 'smart-brush' || !activeSelectionMask) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        latestCallbacksRef.current.onExtractSmartBrushSelection();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        latestCallbacksRef.current.onClearSmartBrushSelection();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toolMode, activeSelectionMask]);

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
    clientY: number,
    altKey = false
  ): { box: PixelBox; guides: SnapGuide[] } => {
    const el = stageRef.current;
    if (!el || !sourceAsset) return { box: interaction.origBox, guides: [] };
    const rect = el.getBoundingClientRect();
    const scaleX = sourceAsset.width / Math.max(1, rect.width);
    const scaleY = sourceAsset.height / Math.max(1, rect.height);
    const dx = Math.round((clientX - interaction.startClientX) * scaleX);
    const dy = Math.round((clientY - interaction.startClientY) * scaleY);
    const orig = interaction.origBox;

    if (interaction.kind === 'move') {
      const nx = Math.max(0, Math.min(sourceAsset.width - orig.width, orig.x + dx));
      const ny = Math.max(0, Math.min(sourceAsset.height - orig.height, orig.y + dy));
      const rawBox = { ...orig, x: nx, y: ny };
      const otherBoxes = layers
        .filter((l) => l.visible && l.id !== interaction.id && !l.isParentBase)
        .map((l) => l.bbox);
      const snapped = computeSnapBox({
        box: rawBox,
        otherBoxes,
        canvasWidth: sourceAsset.width,
        canvasHeight: sourceAsset.height,
        thresholdPx: 6,
        disabled: altKey,
      });
      return { box: snapped.snappedBox, guides: snapped.guides };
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
      box: {
        x: left,
        y: top,
        width: Math.max(minSize, right - left),
        height: Math.max(minSize, bottom - top),
      },
      guides: [],
    };
  };

  const isDraggingMarquee = Boolean(dragStart);
  const isDraggingBox = Boolean(activeInteraction);

  useEffect(() => {
    if (!isDraggingMarquee && !isDraggingBox && !isBrushDragging && !isErasingDragging) {
      return;
    }

    const handlePointerMove = (e: PointerEvent) => {
      if (interactionRef.current) {
        const res = computeUpdatedBox(interactionRef.current, e.clientX, e.clientY, e.altKey);
        setSnapGuides(res.guides);
        latestCallbacksRef.current.onUpdateLayerBox(interactionRef.current.id, res.box, false);
        return;
      }
      if (dragStartRef.current) {
        setDragCurrent(computeImageCoords(e.clientX, e.clientY));
        return;
      }
      if (isBrushDragging) {
        const pt = computeImageCoords(e.clientX, e.clientY);
        const pts = brushStrokeRef.current;
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 2) {
          pts.push(pt);
          setCursorImgPos(pt);
          setStrokeDrawTick((t) => t + 1);
        }
        return;
      }
      if (isErasingDragging && eraseStrokeRef.current) {
        const pt = computeImageCoords(e.clientX, e.clientY);
        const pts = eraseStrokeRef.current.points;
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 2) {
          pts.push(pt);
          setCursorImgPos(pt);
          setStrokeDrawTick((t) => t + 1);
        }
      }
    };

    const handlePointerUp = (e: PointerEvent) => {
      if (interactionRef.current) {
        const res = computeUpdatedBox(interactionRef.current, e.clientX, e.clientY, e.altKey);
        setSnapGuides([]);
        latestCallbacksRef.current.onUpdateLayerBox(interactionRef.current.id, res.box, true);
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
        return;
      }
      if (isBrushDragging) {
        const pts = [...brushStrokeRef.current];
        brushStrokeRef.current = [];
        setIsBrushDragging(false);
        setStrokeDrawTick((t) => t + 1);
        if (pts.length > 0) {
          latestCallbacksRef.current.onSmartBrushCommit(
            pts,
            brushMode,
            brushSize,
            autoCompleteObject
          );
        }
        return;
      }
      if (isErasingDragging) {
        const activeErase = eraseStrokeRef.current;
        eraseStrokeRef.current = null;
        setIsErasingDragging(false);
        setStrokeDrawTick((t) => t + 1);
        if (activeErase && activeErase.points.length > 0) {
          latestCallbacksRef.current.onLayerEraseCommit(
            activeErase.layerId,
            activeErase.points,
            eraserSize,
            eraserFeather
          );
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
  }, [
    isDraggingMarquee,
    isDraggingBox,
    isBrushDragging,
    isErasingDragging,
    brushMode,
    brushSize,
    autoCompleteObject,
    eraserSize,
    eraserFeather,
  ]);

  // Render Smart Brush active mask, live brush/eraser stroke preview, and brush cursor ring
  useEffect(() => {
    const canvas = maskCanvasRef.current;
    if (!canvas || !sourceAsset) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = sourceAsset.width;
    const H = sourceAsset.height;
    ctx.clearRect(0, 0, W, H);

    // 1. Render committed Smart Brush selection mask + crisp boundary contour
    if (activeSelectionMask) {
      const { bbox } = activeSelectionMask;
      const subMask = decodeMaskRegionIntoBox(activeSelectionMask, bbox);
      if (subMask && bbox.width > 0 && bbox.height > 0) {
        const imgData = ctx.createImageData(bbox.width, bbox.height);
        const dst = imgData.data;
        const bw = bbox.width;
        const bh = bbox.height;

        for (let y = 0; y < bh; y++) {
          const row = y * bw;
          for (let x = 0; x < bw; x++) {
            const idx = row + x;
            if (!subMask[idx]) continue;
            const isEdge =
              x === 0 ||
              y === 0 ||
              x === bw - 1 ||
              y === bh - 1 ||
              !subMask[idx - 1] ||
              !subMask[idx + 1] ||
              !subMask[idx - bw] ||
              !subMask[idx + bw];
            const p = idx * 4;
            if (isEdge) {
              dst[p] = 249;
              dst[p + 1] = 115;
              dst[p + 2] = 22;
              dst[p + 3] = 235;
            } else {
              dst[p] = 251;
              dst[p + 1] = 146;
              dst[p + 2] = 60;
              dst[p + 3] = 84;
            }
          }
        }
        ctx.putImageData(imgData, bbox.x, bbox.y);
      }
    }

    // 2. Render live Smart Brush drag stroke
    if (isBrushDragging && brushStrokeRef.current.length > 0) {
      const pts = brushStrokeRef.current;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = brushSize;
      ctx.strokeStyle =
        brushMode === 'add' ? 'rgba(249, 115, 22, 0.45)' : 'rgba(56, 189, 248, 0.5)';
      ctx.fillStyle = ctx.strokeStyle;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      if (pts.length === 1) {
        ctx.arc(pts[0].x, pts[0].y, brushSize / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // 3. Render live Eraser drag stroke
    if (isErasingDragging && eraseStrokeRef.current && eraseStrokeRef.current.points.length > 0) {
      const pts = eraseStrokeRef.current.points;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = eraserSize;
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.55)';
      ctx.fillStyle = 'rgba(244, 63, 94, 0.55)';
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      if (pts.length === 1) {
        ctx.arc(pts[0].x, pts[0].y, eraserSize / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // 4. Render circular brush cursor preview ring
    if ((toolMode === 'smart-brush' || toolMode === 'eraser') && cursorImgPos) {
      const diameter = toolMode === 'smart-brush' ? brushSize : eraserSize;
      const radius = Math.max(2, diameter / 2);
      ctx.save();
      ctx.lineWidth = Math.max(1.5, W / 640);
      ctx.strokeStyle =
        toolMode === 'eraser'
          ? 'rgba(244, 63, 94, 0.92)'
          : brushMode === 'subtract'
          ? 'rgba(56, 189, 248, 0.92)'
          : 'rgba(249, 115, 22, 0.95)';
      ctx.beginPath();
      ctx.arc(cursorImgPos.x, cursorImgPos.y, radius, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 255, 255, 0.78)';
      ctx.lineWidth = Math.max(1, W / 960);
      ctx.beginPath();
      ctx.arc(cursorImgPos.x, cursorImgPos.y, Math.max(1, radius - 1.5), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }, [
    sourceAsset,
    activeSelectionMask,
    toolMode,
    brushMode,
    brushSize,
    eraserSize,
    cursorImgPos,
    isBrushDragging,
    isErasingDragging,
    strokeDrawTick,
  ]);

  if (!sourceAsset) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-8 bg-zinc-50 dark:bg-[#090A0D] text-center">
        <div className="max-w-sm space-y-4">
          <div className="w-11 h-11 rounded-xl bg-white dark:bg-[#13151B] border border-zinc-200 dark:border-white/[0.08] flex items-center justify-center mx-auto text-zinc-700 dark:text-zinc-200">
            <Layers className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Load an image to separate layers
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              Upload a UI mockup, geometric graphic, or object illustration to isolate transparent PNG layers.
            </p>
          </div>
          <button
            type="button"
            onClick={onUploadClick}
            className="px-4 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 font-semibold text-xs transition-colors cursor-pointer"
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

  const selectedLayer = layers.find((l) => l.id === selectedLayerId && l.visible) ?? null;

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

    if (toolMode === 'smart-brush') {
      e.preventDefault();
      brushStrokeRef.current = [pt];
      setCursorImgPos(pt);
      setIsBrushDragging(true);
      setStrokeDrawTick((t) => t + 1);
      return;
    }

    if (toolMode === 'manual-crop') {
      e.preventDefault();
      setDragStart(pt);
      setDragCurrent(pt);
      return;
    }

    if (toolMode === 'eraser') {
      e.preventDefault();
      let targetLayer = selectedLayer;
      if (!targetLayer) {
        const hit = pickSmallestContainingLayer(pt.x, pt.y);
        if (hit) {
          onSelectLayer(hit.id);
          targetLayer = hit;
        }
      }
      if (!targetLayer) return;
      if (targetLayer.locked) {
        onLockedLayerAttempt?.(targetLayer.name);
        return;
      }
      eraseStrokeRef.current = { layerId: targetLayer.id, points: [pt] };
      setCursorImgPos(pt);
      setIsErasingDragging(true);
      setStrokeDrawTick((t) => t + 1);
      return;
    }

    if (toolMode === 'inspect') {
      const hit = pickSmallestContainingLayer(pt.x, pt.y);
      if (hit) {
        e.preventDefault();
        onSelectLayer(hit.id);
        if (hit.locked) {
          onLockedLayerAttempt?.(hit.name);
          return;
        }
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

  const helperLabel =
    toolMode === 'smart-select'
      ? 'Smart Select'
      : toolMode === 'smart-brush'
      ? 'Smart Brush'
      : toolMode === 'manual-crop'
      ? 'Box Crop'
      : toolMode === 'eraser'
      ? 'Layer Eraser'
      : 'Select & Move';

  const helperText =
    toolMode === 'smart-select'
      ? 'Click any object, card, or shape to extract a transparent layer'
      : toolMode === 'smart-brush'
      ? autoCompleteObject
        ? 'Brush any part of an object to automatically select the complete object with clean edges'
        : 'Paint locally to refine boundaries with +/-, then Extract Layer'
      : toolMode === 'manual-crop'
      ? 'Drag across any region to crop a clean transparent cutout'
      : toolMode === 'eraser'
      ? 'Paint on the selected layer to erase pixels — removed parts automatically restore to the parent layer'
      : 'Drag a box to reposition or pull handles to resize';

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-zinc-50 dark:bg-[#090A0D] relative overflow-hidden">
      {/* Studio Toolbar */}
      <div className="h-11 px-2 sm:px-3 border-b border-zinc-200 dark:border-white/[0.06] bg-white dark:bg-[#0E1014] flex items-center justify-between gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onToggleLeft}
          aria-expanded={leftOpen}
          aria-label={leftOpen ? 'Hide layers sidebar' : 'Show layers sidebar'}
          title={leftOpen ? 'Hide layers sidebar' : 'Show layers sidebar'}
          className={`flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            leftOpen
              ? 'bg-zinc-200/80 text-zinc-900 dark:bg-white/[0.08] dark:text-zinc-100'
              : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-white/[0.05]'
          }`}
        >
          <PanelLeft className="w-3.5 h-3.5" />
          <span className="hidden 2xl:inline">Layers</span>
        </button>

        <div className="flex-1 min-w-0 flex items-center justify-between gap-1.5 overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-1 shrink-0">
            {/* Primary Canvas Tools */}
            <div className="flex items-center gap-0.5 p-0.5 bg-zinc-100 dark:bg-[#151820] rounded-lg">
              <button
                type="button"
                onClick={() => onToolModeChange('smart-select')}
                aria-label="Smart Select tool"
                className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] xl:text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  toolMode === 'smart-select'
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                <Crosshair className="w-3.5 h-3.5" />
                <span>Smart</span>
                <span className="hidden 2xl:inline">Select</span>
              </button>
              <button
                type="button"
                onClick={() => onToolModeChange('smart-brush')}
                aria-label="Smart Brush Selection tool"
                className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] xl:text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  toolMode === 'smart-brush'
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                <Paintbrush className="w-3.5 h-3.5" />
                <span className="hidden 2xl:inline">Smart</span>
                <span>Brush</span>
              </button>
              <button
                type="button"
                onClick={() => onToolModeChange('manual-crop')}
                aria-label="Box Crop tool"
                className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] xl:text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  toolMode === 'manual-crop'
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                <SquareDashedMousePointer className="w-3.5 h-3.5" />
                <span className="hidden 2xl:inline">Box</span>
                <span>Crop</span>
              </button>
              <button
                type="button"
                onClick={() => onToolModeChange('eraser')}
                aria-label="Layer Eraser tool"
                className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] xl:text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  toolMode === 'eraser'
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                <Eraser className="w-3.5 h-3.5" />
                <span>Eraser</span>
              </button>
              <button
                type="button"
                onClick={() => onToolModeChange('inspect')}
                aria-label="Inspect and Move Layers tool"
                className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] xl:text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  toolMode === 'inspect'
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                <MousePointer className="w-3.5 h-3.5" />
                <span className="hidden 2xl:inline">Select &amp;</span>
                <span>Move</span>
              </button>
            </div>

            <div
              className="h-4 w-px bg-zinc-200 dark:bg-white/[0.08] mx-0.5 shrink-0"
              aria-hidden="true"
            />

            {/* Undo / Redo */}
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={onUndo}
                disabled={!canUndo}
                aria-label="Undo"
                title="Undo (Ctrl+Z)"
                className="flex items-center gap-1 px-1.5 py-1.5 rounded-lg text-xs font-medium text-zinc-700 hover:text-zinc-950 hover:bg-zinc-100 disabled:text-zinc-300 dark:text-zinc-300 dark:hover:text-white dark:hover:bg-white/[0.06] dark:disabled:text-zinc-600 disabled:hover:bg-transparent transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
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
                className="flex items-center gap-1 px-1.5 py-1.5 rounded-lg text-xs font-medium text-zinc-700 hover:text-zinc-950 hover:bg-zinc-100 disabled:text-zinc-300 dark:text-zinc-300 dark:hover:text-white dark:hover:bg-white/[0.06] dark:disabled:text-zinc-600 disabled:hover:bg-transparent transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed"
              >
                <Redo2 className="w-3.5 h-3.5" />
                <span className="hidden 2xl:inline">Redo</span>
              </button>
            </div>
          </div>

          <div className="flex items-center gap-1.5 ml-auto shrink-0">
            <div className="flex items-center gap-0.5 p-0.5 bg-zinc-100 dark:bg-[#151820] rounded-lg">
              <button
                type="button"
                onClick={() => setViewMode('source')}
                className={`px-2 py-1 rounded-md text-[11px] xl:text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  viewMode === 'source'
                    ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                Source
              </button>
              <button
                type="button"
                onClick={() => setViewMode('isolated')}
                className={`flex items-center gap-1 px-2 py-1 rounded-md text-[11px] xl:text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  viewMode === 'isolated'
                    ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                <Eye className="w-3 h-3" />
                <span>Cutouts</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('matte')}
                className={`px-2 py-1 rounded-md text-[11px] xl:text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  viewMode === 'matte'
                    ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                    : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                }`}
              >
                Matte
              </button>
            </div>

            <div className="hidden md:flex items-center gap-0.5 bg-zinc-100 dark:bg-[#151820] rounded-lg px-1 py-0.5">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.4, Number((z - 0.15).toFixed(2))))}
                aria-label="Zoom out"
                className="p-1 text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white rounded cursor-pointer"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="font-mono text-[11px] text-zinc-700 dark:text-zinc-300 w-9 text-center tabular-nums">
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(3, Number((z + 0.15).toFixed(2))))}
                aria-label="Zoom in"
                className="p-1 text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white rounded cursor-pointer"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                aria-label="Reset zoom"
                className="p-1 text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white rounded cursor-pointer"
              >
                <Maximize2 className="w-3 h-3" />
              </button>
            </div>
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

      {/* Contextual Brush / Eraser Options Strip */}
      {toolMode === 'smart-brush' && (
        <div className="px-4 py-1.5 border-b border-zinc-200 dark:border-white/[0.06] bg-zinc-50 dark:bg-[#0C0E13] flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-0.5 p-0.5 bg-zinc-200/70 dark:bg-[#151820] rounded-md">
              <button
                type="button"
                onClick={() => setBrushMode('add')}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  brushMode === 'add'
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                + Add
              </button>
              <button
                type="button"
                onClick={() => setBrushMode('subtract')}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  brushMode === 'subtract'
                    ? 'bg-sky-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                − Subtract
              </button>
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="smart-brush-size"
                className="text-[11px] text-zinc-600 dark:text-zinc-400 whitespace-nowrap"
              >
                Brush Size
              </label>
              <input
                id="smart-brush-size"
                type="range"
                min={8}
                max={96}
                step={2}
                value={brushSize}
                onChange={(e) => setBrushSize(Number(e.target.value))}
                className="w-24 accent-orange-500 cursor-pointer"
              />
              <span className="font-mono text-[11px] text-zinc-700 dark:text-zinc-300 w-9 tabular-nums">
                {brushSize}px
              </span>
            </div>

            <label className="flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoCompleteObject}
                onChange={(e) => setAutoCompleteObject(e.target.checked)}
                className="accent-orange-500 rounded cursor-pointer"
              />
              Auto-Object
            </label>
          </div>

          <div className="flex items-center gap-1.5">
            {activeSelectionMask ? (
              <>
                <button
                  type="button"
                  onClick={onClearSmartBrushSelection}
                  className="px-2.5 py-1 rounded-md border border-zinc-200 dark:border-white/[0.08] bg-white hover:bg-zinc-100 dark:bg-[#151820] dark:hover:bg-[#1E222D] text-zinc-700 dark:text-zinc-200 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer"
                >
                  Clear
                </button>
                <button
                  type="button"
                  onClick={onExtractSmartBrushSelection}
                  className="px-2.5 py-1 rounded-md bg-orange-500 hover:bg-orange-400 text-zinc-950 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer"
                >
                  Extract Layer
                </button>
              </>
            ) : (
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {autoCompleteObject
                  ? 'Brush any small part of an object to cover and select the whole object'
                  : 'Paint locally to adjust selection boundaries'}
              </span>
            )}
          </div>
        </div>
      )}

      {toolMode === 'eraser' && (
        <div className="px-4 py-1.5 border-b border-zinc-200 dark:border-white/[0.06] bg-zinc-50 dark:bg-[#0C0E13] flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="text-[11px] text-zinc-600 dark:text-zinc-300">
              {selectedLayer ? (
                <>
                  Erasing:{' '}
                  <strong className="font-semibold text-zinc-900 dark:text-white">
                    {selectedLayer.name}
                  </strong>
                </>
              ) : (
                <span className="text-amber-600 dark:text-amber-400">
                  Select a cropped layer (or click one on canvas) to erase
                </span>
              )}
            </span>

            <div className="flex items-center gap-2">
              <label
                htmlFor="layer-eraser-size"
                className="text-[11px] text-zinc-600 dark:text-zinc-400 whitespace-nowrap"
              >
                Eraser Size
              </label>
              <input
                id="layer-eraser-size"
                type="range"
                min={6}
                max={80}
                step={2}
                value={eraserSize}
                onChange={(e) => setEraserSize(Number(e.target.value))}
                className="w-24 accent-rose-500 cursor-pointer"
              />
              <span className="font-mono text-[11px] text-zinc-700 dark:text-zinc-300 w-9 tabular-nums">
                {eraserSize}px
              </span>
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="layer-eraser-softness"
                className="text-[11px] text-zinc-600 dark:text-zinc-400 whitespace-nowrap"
              >
                Softness
              </label>
              <input
                id="layer-eraser-softness"
                type="range"
                min={0}
                max={3}
                step={1}
                value={eraserFeather}
                onChange={(e) => setEraserFeather(Number(e.target.value))}
                className="w-16 accent-rose-500 cursor-pointer"
              />
              <span className="font-mono text-[11px] text-zinc-700 dark:text-zinc-300 w-7 tabular-nums">
                {eraserFeather}px
              </span>
            </div>
          </div>

          <label className="flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={dimOtherLayers}
              onChange={(e) => setDimOtherLayers(e.target.checked)}
              className="accent-orange-500 rounded cursor-pointer"
            />
            Dim other layers
          </label>
        </div>
      )}

      {/* Quiet Helper Strip */}
      <div className="px-4 py-1.5 border-b border-zinc-200/80 dark:border-white/[0.04] bg-zinc-50/80 dark:bg-[#0B0C10] flex items-center justify-between text-[11px] text-zinc-500 dark:text-zinc-400 shrink-0 gap-2">
        <div className="flex items-center gap-2 truncate min-w-0">
          <span className="text-zinc-800 dark:text-zinc-200 font-medium whitespace-nowrap">
            {helperLabel}
          </span>
          <span className="hidden sm:inline text-zinc-400 dark:text-zinc-600" aria-hidden="true">
            ·
          </span>
          <span className="hidden sm:inline truncate text-zinc-500">{helperText}</span>
        </div>
        <div className="font-mono text-zinc-500 whitespace-nowrap shrink-0 tabular-nums">
          {sourceAsset.width} × {sourceAsset.height} · {layers.length} layers
        </div>
      </div>

      {/* Interactive Viewport Stage */}
      <div
        ref={viewportRef}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            const factor = e.deltaY < 0 ? 1.1 : 0.9;
            setZoom((z) => Math.max(0.4, Math.min(3, Number((z * factor).toFixed(2)))));
          }
        }}
        onPointerDownCapture={(e) => {
          const vp = viewportRef.current;
          if (!vp) return;
          if (e.button === 1 || (spaceHeld && e.button === 0)) {
            e.preventDefault();
            e.stopPropagation();
            panOriginRef.current = {
              clientX: e.clientX,
              clientY: e.clientY,
              scrollLeft: vp.scrollLeft,
              scrollTop: vp.scrollTop,
            };
            setIsPanning(true);
          }
        }}
        className="flex-1 overflow-auto flex items-center justify-center p-4 sm:p-8 checkerboard-bg relative"
      >
        <div
          ref={stageRef}
          data-testid="interactive-canvas-stage"
          onPointerDown={handleStagePointerDown}
          onPointerMove={(e) => {
            if (toolMode === 'smart-brush' || toolMode === 'eraser') {
              setCursorImgPos(computeImageCoords(e.clientX, e.clientY));
            }
          }}
          onPointerLeave={() => setCursorImgPos(null)}
          style={{
            width:
              zoom <= 1
                ? `min(100%, ${Math.round(780 * zoom)}px)`
                : `${Math.round(780 * zoom)}px`,
            aspectRatio: `${sourceAsset.width} / ${sourceAsset.height}`,
            cursor: isPanning
              ? 'grabbing'
              : spaceHeld
              ? 'grab'
              : toolMode === 'smart-brush' || toolMode === 'eraser'
              ? 'none'
              : toolMode === 'smart-select' || toolMode === 'manual-crop'
              ? 'crosshair'
              : activeInteraction?.kind === 'move'
              ? 'grabbing'
              : 'default',
            touchAction: 'none',
          }}
          className="relative isolate select-none shadow-2xl border border-zinc-300 dark:border-white/[0.1] rounded-lg overflow-hidden shrink-0 transition-transform duration-100"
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
            <div
              data-testid={viewMode === 'matte' ? 'alpha-matte-stage' : 'cutouts-composite-stage'}
              className={`w-full h-full relative ${
                viewMode === 'matte' ? 'bg-[#050608]' : 'checkerboard-light'
              }`}
            >
              {sortedLayers
                .filter((l) => l.visible && l.previewDataUrl)
                .map((layer) => {
                  const leftPct = (layer.bbox.x / sourceAsset.width) * 100;
                  const topPct = (layer.bbox.y / sourceAsset.height) * 100;
                  const widthPct = (layer.bbox.width / sourceAsset.width) * 100;
                  const heightPct = (layer.bbox.height / sourceAsset.height) * 100;
                  const isDimmed =
                    toolMode === 'eraser' &&
                    dimOtherLayers &&
                    selectedLayerId !== null &&
                    layer.id !== selectedLayerId;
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
                        opacity: isDimmed ? 0.35 : 1,
                        filter:
                          viewMode === 'matte'
                            ? 'brightness(0) invert(1)'
                            : 'drop-shadow(0 4px 12px rgba(0,0,0,0.22))',
                      }}
                      className="absolute object-fill pointer-events-none transition-opacity"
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
                  if (target.locked) {
                    onLockedLayerAttempt?.(target.name);
                    return;
                  }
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
                  if (layer.locked) {
                    onLockedLayerAttempt?.(layer.name);
                    return;
                  }
                  const step = e.shiftKey ? 10 : 2;
                  let nx = layer.bbox.x;
                  let ny = layer.bbox.y;
                  if (e.key === 'ArrowLeft') nx = Math.max(0, nx - step);
                  else if (e.key === 'ArrowRight')
                    nx = Math.min(sourceAsset.width - layer.bbox.width, nx + step);
                  else if (e.key === 'ArrowUp') ny = Math.max(0, ny - step);
                  else if (e.key === 'ArrowDown')
                    ny = Math.min(sourceAsset.height - layer.bbox.height, ny + step);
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
                    : 'rgba(161, 161, 170, 0.35)',
                  backgroundColor: isSelected
                    ? toolMode === 'eraser' || viewMode === 'matte'
                      ? 'transparent'
                      : 'rgba(249, 115, 22, 0.06)'
                    : isHovered && viewMode !== 'matte'
                    ? 'rgba(255, 255, 255, 0.04)'
                    : 'transparent',
                  pointerEvents: toolMode === 'inspect' ? 'auto' : 'none',
                  cursor: toolMode === 'inspect' ? 'grab' : 'inherit',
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

          {/* Smart Snap Alignment Guides */}
          {snapGuides.map((g, idx) =>
            g.axis === 'x' ? (
              <div
                key={`gx-${idx}-${g.pos}`}
                style={{ left: `${(g.pos / sourceAsset.width) * 100}%` }}
                className="absolute top-0 bottom-0 w-px bg-orange-500/90 pointer-events-none z-50"
              />
            ) : (
              <div
                key={`gy-${idx}-${g.pos}`}
                style={{ top: `${(g.pos / sourceAsset.height) * 100}%` }}
                className="absolute left-0 right-0 h-px bg-orange-500/90 pointer-events-none z-50"
              />
            )
          )}

          {/* Smart Brush Selection Mask & Live Stroke/Cursor Overlay */}
          <canvas
            ref={maskCanvasRef}
            width={sourceAsset.width}
            height={sourceAsset.height}
            data-testid="smart-brush-overlay-canvas"
            className="absolute inset-0 w-full h-full pointer-events-none z-40"
          />

          {/* Selected Layer Resize Handles Overlay */}
          {toolMode === 'inspect' && selectedLayer && !selectedLayer.locked && (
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
            <div className="absolute inset-0 bg-zinc-950/60 dark:bg-black/70 flex items-center justify-center z-50">
              <div className="px-4 py-3 rounded-xl bg-white dark:bg-[#111318] border border-zinc-200 dark:border-white/[0.1] flex items-center gap-3 shadow-2xl">
                <div className="w-4 h-4 border-2 border-orange-500 border-t-transparent rounded-full animate-spin shrink-0" />
                <span className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                  {processingLabel}
                </span>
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
