import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  Crosshair,
  Eraser,
  Eye,
  Focus,
  Grid3x3,
  Hand,
  Lasso,
  Layers,
  Magnet,
  Map as MapIcon,
  Maximize2,
  Minus,
  MousePointer,
  Paintbrush,
  PanelLeft,
  PanelRight,
  Pipette,
  Plus,
  Redo2,
  RotateCcw,
  Save,
  Scan,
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
import { getBlendModeCssValue } from '../utils/blendModes';
import {
  computeSnapBox,
  computeSnapResizeBox,
  type SnapGuide,
} from '../utils/canvasGuides';
import {
  BASE_CANVAS_WIDTH,
  clampZoom,
  computeAnchoredScroll,
  computeFitZoom,
  computeStagePixelSize,
  computeZoomToSelection,
  stepZoom,
  ZOOM_PRESETS,
} from '../utils/canvasViewport';

import { simplifyPolygonPoints } from '../utils/manualSelection';

export type CanvasToolMode =
  | 'smart-select'
  | 'smart-brush'
  | 'color-select'
  | 'freehand-crop'
  | 'manual-crop'
  | 'eraser'
  | 'inspect'
  | 'pan';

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
  onColorSelectClick: (
    pxX: number,
    pxY: number,
    options: { tolerance: number; contiguous: boolean; fillHoles: boolean }
  ) => void;
  onFreehandCropCreate: (
    points: Array<{ x: number; y: number }>,
    options: { stripLocalBg: boolean; feather: number }
  ) => void;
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
  brushSavedLayerName?: string | null;
  onLayerEraseCommit: (
    layerId: string,
    strokePoints: Array<{ x: number; y: number }>,
    eraserSize: number,
    erasedFeather: number
  ) => void;
  eraserUnsavedCount?: number;
  eraserSavedLayerName?: string | null;
  onSaveEraserEdits?: () => void;
  onDiscardEraserEdits?: () => void;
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
  onColorSelectClick,
  onFreehandCropCreate,
  onManualBoxCreate,
  onUpdateLayerBox,
  activeSelectionMask,
  onSmartBrushCommit,
  onExtractSmartBrushSelection,
  onClearSmartBrushSelection,
  brushSavedLayerName = null,
  onLayerEraseCommit,
  eraserUnsavedCount = 0,
  eraserSavedLayerName = null,
  onSaveEraserEdits,
  onDiscardEraserEdits,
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
  const [showGrid, setShowGrid] = useState<boolean>(false);
  const [showBounds, setShowBounds] = useState<boolean>(true);
  const [snapEnabled, setSnapEnabled] = useState<boolean>(true);
  const snapEnabledRef = useRef<boolean>(snapEnabled);
  snapEnabledRef.current = snapEnabled;
  const [showMinimap, setShowMinimap] = useState<boolean>(true);
  const [zoomMenuOpen, setZoomMenuOpen] = useState<boolean>(false);
  const [hoveredLayerId, setHoveredLayerId] = useState<string | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(null);
  const [dragCurrent, setDragCurrent] = useState<{ x: number; y: number } | null>(null);
  const [clickPulse, setClickPulse] = useState<{ x: number; y: number } | null>(null);

  const [brushMode, setBrushMode] = useState<'add' | 'subtract'>('add');
  const [brushSize, setBrushSize] = useState<number>(28);
  const [autoCompleteObject, setAutoCompleteObject] = useState<boolean>(true);
  const [colorTolerance, setColorTolerance] = useState<number>(28);
  const [colorContiguous, setColorContiguous] = useState<boolean>(true);
  const [colorFillHoles, setColorFillHoles] = useState<boolean>(true);
  const [freehandStripBg, setFreehandStripBg] = useState<boolean>(false);
  const [freehandFeather, setFreehandFeather] = useState<number>(1);
  const [eraserSize, setEraserSize] = useState<number>(24);
  const [eraserFeather, setEraserFeather] = useState<number>(0);
  const [dimOtherLayers, setDimOtherLayers] = useState<boolean>(true);
  const [cursorImgPos, setCursorImgPos] = useState<{ x: number; y: number } | null>(null);
  const [livePointerCoords, setLivePointerCoords] = useState<{ x: number; y: number } | null>(null);
  const [isBrushDragging, setIsBrushDragging] = useState<boolean>(false);
  const [isFreehandDragging, setIsFreehandDragging] = useState<boolean>(false);
  const [isErasingDragging, setIsErasingDragging] = useState<boolean>(false);
  const [spaceHeld, setSpaceHeld] = useState<boolean>(false);
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const [isMinimapDragging, setIsMinimapDragging] = useState<boolean>(false);
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([]);
  const [viewportMetrics, setViewportMetrics] = useState<{
    scrollLeft: number;
    scrollTop: number;
    scrollWidth: number;
    scrollHeight: number;
    clientWidth: number;
    clientHeight: number;
  }>({
    scrollLeft: 0,
    scrollTop: 0,
    scrollWidth: 0,
    scrollHeight: 0,
    clientWidth: 0,
    clientHeight: 0,
  });

  const zoomMenuRef = useRef<HTMLDivElement | null>(null);
  const minimapRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollRef = useRef<{ scrollLeft: number; scrollTop: number } | null>(null);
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
  const freehandStrokeRef = useRef<Array<{ x: number; y: number }>>([]);
  const eraseStrokeRef = useRef<{
    layerId: string;
    points: Array<{ x: number; y: number }>;
  } | null>(null);
  const isBrushDraggingRef = useRef<boolean>(false);
  const isFreehandDraggingRef = useRef<boolean>(false);
  const isErasingDraggingRef = useRef<boolean>(false);
  const cursorImgPosRef = useRef<{ x: number; y: number } | null>(null);
  const strokeCleanupRef = useRef<(() => void) | null>(null);

  const sourceAssetRef = useRef(sourceAsset);
  sourceAssetRef.current = sourceAsset;
  const activeSelectionMaskRef = useRef(activeSelectionMask);
  activeSelectionMaskRef.current = activeSelectionMask;
  const toolModeRef = useRef(toolMode);
  toolModeRef.current = toolMode;
  const brushModeRef = useRef(brushMode);
  brushModeRef.current = brushMode;
  const brushSizeRef = useRef(brushSize);
  brushSizeRef.current = brushSize;
  const autoCompleteObjectRef = useRef(autoCompleteObject);
  autoCompleteObjectRef.current = autoCompleteObject;
  const freehandStripBgRef = useRef(freehandStripBg);
  freehandStripBgRef.current = freehandStripBg;
  const freehandFeatherRef = useRef(freehandFeather);
  freehandFeatherRef.current = freehandFeather;
  const eraserSizeRef = useRef(eraserSize);
  eraserSizeRef.current = eraserSize;
  const eraserFeatherRef = useRef(eraserFeather);
  eraserFeatherRef.current = eraserFeather;

  const latestCallbacksRef = useRef({
    onFreehandCropCreate,
    onManualBoxCreate,
    onUpdateLayerBox,
    onSmartBrushCommit,
    onExtractSmartBrushSelection,
    onClearSmartBrushSelection,
    onLayerEraseCommit,
  });
  latestCallbacksRef.current = {
    onFreehandCropCreate,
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

  // Automatically show the cutouts composite when switching into Eraser so
  // erased pixels and parent-layer restoration are immediately visible,
  // while still allowing manual switching back to Source/Matte afterwards.
  const prevToolModeRef = useRef<CanvasToolMode>(toolMode);
  useEffect(() => {
    if (prevToolModeRef.current !== 'eraser' && toolMode === 'eraser' && viewMode === 'source') {
      setViewMode('isolated');
    }
    prevToolModeRef.current = toolMode;
  }, [toolMode, viewMode]);

  useEffect(() => {
    const active = layers.find((l) => l.id === selectedLayerId);
    if (active) {
      setEraserFeather(active.cleanup.erasedFeather ?? 0);
    }
  }, [selectedLayerId, layers]);

  const syncViewportMetrics = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    setViewportMetrics({
      scrollLeft: vp.scrollLeft,
      scrollTop: vp.scrollTop,
      scrollWidth: vp.scrollWidth,
      scrollHeight: vp.scrollHeight,
      clientWidth: vp.clientWidth,
      clientHeight: vp.clientHeight,
    });
  }, []);

  const applyAnchoredZoom = useCallback(
    (nextZoom: number, anchorClient?: { clientX: number; clientY: number }) => {
      const clamped = clampZoom(nextZoom);
      const vp = viewportRef.current;
      const st = stageRef.current;
      if (!vp || !st || !sourceAsset) {
        setZoom(clamped);
        return;
      }

      const vpRect = vp.getBoundingClientRect();
      const stRect = st.getBoundingClientRect();
      const pointerX = anchorClient
        ? anchorClient.clientX
        : vpRect.left + vpRect.width / 2;
      const pointerY = anchorClient
        ? anchorClient.clientY
        : vpRect.top + vpRect.height / 2;

      const normX = Math.max(0, Math.min(1, (pointerX - stRect.left) / Math.max(1, stRect.width)));
      const normY = Math.max(0, Math.min(1, (pointerY - stRect.top) / Math.max(1, stRect.height)));
      const nextSize = computeStagePixelSize(
        sourceAsset.width,
        sourceAsset.height,
        clamped,
        BASE_CANVAS_WIDTH
      );
      const stagePadding = window.innerWidth >= 640 ? 32 : 16;

      pendingScrollRef.current = computeAnchoredScroll({
        normX,
        normY,
        stageWidth: nextSize.width,
        stageHeight: nextSize.height,
        viewportWidth: vp.clientWidth,
        viewportHeight: vp.clientHeight,
        pointerOffsetX: pointerX - vpRect.left,
        pointerOffsetY: pointerY - vpRect.top,
        stagePadding,
      });
      setZoom(clamped);
    },
    [sourceAsset]
  );

  const handleFitToScreen = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp || !sourceAsset) {
      setZoom(1);
      return;
    }
    const pad = window.innerWidth >= 640 ? 48 : 24;
    const fitZoom = computeFitZoom({
      viewportWidth: vp.clientWidth,
      viewportHeight: vp.clientHeight,
      imageWidth: sourceAsset.width,
      imageHeight: sourceAsset.height,
      baseWidth: BASE_CANVAS_WIDTH,
      padding: pad,
    });
    pendingScrollRef.current = { scrollLeft: 0, scrollTop: 0 };
    setZoom(fitZoom);
  }, [sourceAsset]);

  const handleZoomToSelection = useCallback(() => {
    const vp = viewportRef.current;
    const active = layers.find((l) => l.id === selectedLayerId && l.visible);
    if (!vp || !sourceAsset || !active) return;
    const stagePadding = window.innerWidth >= 640 ? 32 : 16;
    const target = computeZoomToSelection({
      bbox: active.bbox,
      imageWidth: sourceAsset.width,
      imageHeight: sourceAsset.height,
      viewportWidth: vp.clientWidth,
      viewportHeight: vp.clientHeight,
      baseWidth: BASE_CANVAS_WIDTH,
      padding: 96,
      stagePadding,
    });
    pendingScrollRef.current = {
      scrollLeft: target.scrollLeft,
      scrollTop: target.scrollTop,
    };
    setZoom(target.zoom);
  }, [layers, selectedLayerId, sourceAsset]);

  useLayoutEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    if (pendingScrollRef.current) {
      vp.scrollLeft = pendingScrollRef.current.scrollLeft;
      vp.scrollTop = pendingScrollRef.current.scrollTop;
      pendingScrollRef.current = null;
    }
    syncViewportMetrics();
  }, [zoom, sourceAsset, syncViewportMetrics]);

  // Keep viewport metrics synced on resize
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    syncViewportMetrics();
    const ro = new ResizeObserver(() => syncViewportMetrics());
    ro.observe(vp);
    return () => ro.disconnect();
  }, [syncViewportMetrics, sourceAsset]);

  // Non-passive wheel handler so Ctrl/Cmd+Wheel (and trackpad pinch) & Alt+Wheel zoom smoothly without page zoom
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        applyAnchoredZoom(zoom * factor, { clientX: e.clientX, clientY: e.clientY });
      }
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [zoom, applyAnchoredZoom]);

  // Close zoom preset menu on outside click
  useEffect(() => {
    if (!zoomMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (zoomMenuRef.current && !zoomMenuRef.current.contains(e.target as Node)) {
        setZoomMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onDown);
    return () => window.removeEventListener('pointerdown', onDown);
  }, [zoomMenuOpen]);

  const computeImageCoords = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const el = stageRef.current;
      const asset = sourceAssetRef.current;
      if (!el || !asset) return { x: 0, y: 0 };
      const rect = el.getBoundingClientRect();
      const normX = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const normY = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
      return {
        x: Math.round(normX * asset.width),
        y: Math.round(normY * asset.height),
      };
    },
    []
  );

  const redrawMaskOverlay = useCallback(() => {
    const canvas = maskCanvasRef.current;
    const asset = sourceAssetRef.current;
    if (!canvas || !asset) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const W = asset.width;
    const H = asset.height;
    ctx.clearRect(0, 0, W, H);

    // 1. Render committed Smart Brush selection mask + crisp boundary contour
    const activeMask = activeSelectionMaskRef.current;
    if (activeMask) {
      const { bbox } = activeMask;
      const subMask = decodeMaskRegionIntoBox(activeMask, bbox);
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

    // 2. Render live Smart Brush drag stroke (Subtract visibly cuts into active mask!)
    if (isBrushDraggingRef.current && brushStrokeRef.current.length > 0) {
      const pts = brushStrokeRef.current;
      const currentBrushSize = brushSizeRef.current;
      const uiScale = Math.max(1, W / 960);
      const isSubtract = brushModeRef.current === 'subtract';

      const traceStrokePath = () => {
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        if (pts.length === 1) {
          ctx.arc(pts[0].x, pts[0].y, currentBrushSize / 2, 0, Math.PI * 2);
        } else {
          for (let i = 1; i < pts.length; i++) {
            ctx.lineTo(pts[i].x, pts[i].y);
          }
        }
      };

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      if (isSubtract) {
        // Punch out subtracted area from the orange mask preview so removal is immediately visible
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.lineWidth = currentBrushSize;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.88)';
        ctx.fillStyle = 'rgba(0, 0, 0, 0.88)';
        traceStrokePath();
        if (pts.length === 1) ctx.fill();
        else ctx.stroke();
        ctx.restore();

        // Draw sky-blue subtract wash + dashed spine so removed path stands out clearly
        ctx.lineWidth = currentBrushSize;
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
        ctx.fillStyle = 'rgba(56, 189, 248, 0.28)';
        traceStrokePath();
        if (pts.length === 1) ctx.fill();
        else ctx.stroke();

        if (pts.length > 1) {
          ctx.setLineDash([6 * uiScale, 5 * uiScale]);
          ctx.lineWidth = Math.max(2, 2.2 * uiScale);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.96)';
          traceStrokePath();
          ctx.stroke();
          ctx.setLineDash([]);
        }
      } else {
        ctx.lineWidth = currentBrushSize;
        ctx.strokeStyle = 'rgba(249, 115, 22, 0.44)';
        ctx.fillStyle = 'rgba(249, 115, 22, 0.44)';
        traceStrokePath();
        if (pts.length === 1) ctx.fill();
        else ctx.stroke();

        if (pts.length > 1) {
          ctx.lineWidth = Math.max(2, 2.2 * uiScale);
          ctx.strokeStyle = 'rgba(255, 237, 213, 0.95)';
          traceStrokePath();
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 3. Render live Eraser drag stroke
    if (
      isErasingDraggingRef.current &&
      eraseStrokeRef.current &&
      eraseStrokeRef.current.points.length > 0
    ) {
      const pts = eraseStrokeRef.current.points;
      const currentEraserSize = eraserSizeRef.current;
      const uiScale = Math.max(1, W / 960);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = currentEraserSize;
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.52)';
      ctx.fillStyle = 'rgba(244, 63, 94, 0.52)';
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      if (pts.length === 1) {
        ctx.arc(pts[0].x, pts[0].y, currentEraserSize / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.stroke();
        ctx.setLineDash([5 * uiScale, 4 * uiScale]);
        ctx.lineWidth = Math.max(1.8, 2 * uiScale);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) {
          ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }

    // 3b. Render live Freehand Lasso polygon stroke + auto-close guide + start anchor
    if (isFreehandDraggingRef.current && freehandStrokeRef.current.length > 0) {
      const pts = freehandStrokeRef.current;
      const strokeScale = Math.max(1.5, W / 560);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      if (pts.length >= 3) {
        ctx.closePath();
        ctx.fillStyle = 'rgba(249, 115, 22, 0.2)';
        ctx.fill();
      }

      // Solid active boundary
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(pts[i].x, pts[i].y);
      }
      ctx.lineWidth = strokeScale;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(249, 115, 22, 0.96)';
      ctx.stroke();

      // Dashed closing line back to start point
      if (pts.length >= 2) {
        const last = pts[pts.length - 1];
        ctx.beginPath();
        ctx.setLineDash([strokeScale * 3, strokeScale * 2.5]);
        ctx.moveTo(last.x, last.y);
        ctx.lineTo(pts[0].x, pts[0].y);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.lineWidth = strokeScale * 0.9;
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // Start anchor dot
      ctx.beginPath();
      ctx.arc(pts[0].x, pts[0].y, strokeScale * 2.4, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF';
      ctx.fill();
      ctx.lineWidth = strokeScale * 0.9;
      ctx.strokeStyle = '#F97316';
      ctx.stroke();
      ctx.restore();
    }

    // 4. Render unmistakable brush cursor preview ring with center +/- signifier & mode tag
    const currentToolMode = toolModeRef.current;
    const currentCursorPos = cursorImgPosRef.current;
    if ((currentToolMode === 'smart-brush' || currentToolMode === 'eraser') && currentCursorPos) {
      const uiScale = Math.max(1, W / 960);
      const diameter =
        currentToolMode === 'smart-brush' ? brushSizeRef.current : eraserSizeRef.current;
      const radius = Math.max(4, diameter / 2);
      const isEraser = currentToolMode === 'eraser';
      const isSubtract = !isEraser && brushModeRef.current === 'subtract';
      const primaryColor = isEraser
        ? '#F43F5E'
        : isSubtract
        ? '#38BDF8'
        : '#F97316';
      const modeTag = isEraser ? '− ERASE' : isSubtract ? '− SUB' : '+ ADD';

      ctx.save();
      // Subtle interior wash to distinguish mode at a glance
      ctx.fillStyle = isEraser
        ? 'rgba(244, 63, 94, 0.12)'
        : isSubtract
        ? 'rgba(56, 189, 248, 0.14)'
        : 'rgba(249, 115, 22, 0.12)';
      ctx.beginPath();
      ctx.arc(currentCursorPos.x, currentCursorPos.y, radius, 0, Math.PI * 2);
      ctx.fill();

      // Outer color ring (dashed for Subtract / Erase, solid for Add)
      ctx.lineWidth = Math.max(2, 1.8 * uiScale);
      ctx.strokeStyle = primaryColor;
      if (isSubtract || isEraser) {
        ctx.setLineDash([4 * uiScale, 3 * uiScale]);
      }
      ctx.beginPath();
      ctx.arc(currentCursorPos.x, currentCursorPos.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // White inner hairline for contrast on dark backgrounds
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = Math.max(1, 0.9 * uiScale);
      ctx.beginPath();
      ctx.arc(currentCursorPos.x, currentCursorPos.y, Math.max(2, radius - 1.5 * uiScale), 0, Math.PI * 2);
      ctx.stroke();

      // Center '+' or '−' glyph with dark shadow halo
      const arm = Math.max(4, Math.min(radius * 0.55, 7 * uiScale));
      const drawSymbol = (color: string, width: number) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(currentCursorPos.x - arm, currentCursorPos.y);
        ctx.lineTo(currentCursorPos.x + arm, currentCursorPos.y);
        if (!isSubtract && !isEraser) {
          ctx.moveTo(currentCursorPos.x, currentCursorPos.y - arm);
          ctx.lineTo(currentCursorPos.x, currentCursorPos.y + arm);
        }
        ctx.stroke();
      };
      drawSymbol('rgba(9, 10, 13, 0.85)', Math.max(3, 3.2 * uiScale));
      drawSymbol('#FFFFFF', Math.max(1.5, 1.6 * uiScale));

      // Floating mode badge next to cursor ring (clamped inside canvas bounds)
      const fontSize = Math.round(10.5 * uiScale);
      ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
      const textWidth = ctx.measureText(modeTag).width;
      const padX = 5 * uiScale;
      const badgeW = textWidth + padX * 2;
      const badgeH = fontSize + 6 * uiScale;
      let badgeX = currentCursorPos.x + radius + 6 * uiScale;
      let badgeY = currentCursorPos.y - radius - badgeH * 0.4;
      if (badgeX + badgeW > W - 4) {
        badgeX = currentCursorPos.x - radius - badgeW - 6 * uiScale;
      }
      if (badgeY < 4) {
        badgeY = currentCursorPos.y + radius + 6 * uiScale;
      }
      if (badgeY + badgeH > H - 4) {
        badgeY = H - badgeH - 4;
      }

      ctx.fillStyle = primaryColor;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 4 * uiScale);
      } else {
        ctx.rect(badgeX, badgeY, badgeW, badgeH);
      }
      ctx.fill();

      ctx.fillStyle = isEraser ? '#FFFFFF' : '#090A0D';
      ctx.textBaseline = 'middle';
      ctx.fillText(modeTag, badgeX + padX, badgeY + badgeH / 2 + 0.5);
      ctx.restore();
    }
  }, []);

  const cancelActiveStroke = useCallback(() => {
    strokeCleanupRef.current?.();
    strokeCleanupRef.current = null;
    brushStrokeRef.current = [];
    freehandStrokeRef.current = [];
    eraseStrokeRef.current = null;
    isBrushDraggingRef.current = false;
    isFreehandDraggingRef.current = false;
    isErasingDraggingRef.current = false;
    setIsBrushDragging(false);
    setIsFreehandDragging(false);
    setIsErasingDragging(false);
    redrawMaskOverlay();
  }, [redrawMaskOverlay]);

  const startStrokeListeners = useCallback(() => {
    strokeCleanupRef.current?.();

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (strokeCleanupRef.current === cleanup) {
        strokeCleanupRef.current = null;
      }
    };

    const onMove = (e: PointerEvent) => {
      if (isBrushDraggingRef.current) {
        const pt = computeImageCoords(e.clientX, e.clientY);
        const pts = brushStrokeRef.current;
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 2) {
          pts.push(pt);
          cursorImgPosRef.current = pt;
          setCursorImgPos(pt);
          redrawMaskOverlay();
        }
        return;
      }
      if (isFreehandDraggingRef.current) {
        const pt = computeImageCoords(e.clientX, e.clientY);
        const pts = freehandStrokeRef.current;
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 3) {
          pts.push(pt);
          setLivePointerCoords(pt);
          redrawMaskOverlay();
        }
        return;
      }
      if (isErasingDraggingRef.current && eraseStrokeRef.current) {
        const pt = computeImageCoords(e.clientX, e.clientY);
        const pts = eraseStrokeRef.current.points;
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 2) {
          pts.push(pt);
          cursorImgPosRef.current = pt;
          setCursorImgPos(pt);
          redrawMaskOverlay();
        }
      }
    };

    const onUp = (e: PointerEvent) => {
      cleanup();

      if (isBrushDraggingRef.current) {
        const pts = [...brushStrokeRef.current];
        brushStrokeRef.current = [];
        isBrushDraggingRef.current = false;
        setIsBrushDragging(false);
        redrawMaskOverlay();
        if (pts.length > 0) {
          latestCallbacksRef.current.onSmartBrushCommit(
            pts,
            brushModeRef.current,
            brushSizeRef.current,
            autoCompleteObjectRef.current
          );
        }
        return;
      }

      if (isFreehandDraggingRef.current) {
        const endPt = computeImageCoords(e.clientX, e.clientY);
        const raw = [...freehandStrokeRef.current, endPt];
        freehandStrokeRef.current = [];
        isFreehandDraggingRef.current = false;
        setIsFreehandDragging(false);
        redrawMaskOverlay();
        const pts = simplifyPolygonPoints(raw, 2);
        if (pts.length >= 3) {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          for (const p of pts) {
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
          }
          if (maxX - minX >= 8 && maxY - minY >= 8) {
            latestCallbacksRef.current.onFreehandCropCreate(pts, {
              stripLocalBg: freehandStripBgRef.current,
              feather: freehandFeatherRef.current,
            });
          }
        }
        return;
      }

      if (isErasingDraggingRef.current) {
        const activeErase = eraseStrokeRef.current;
        eraseStrokeRef.current = null;
        isErasingDraggingRef.current = false;
        setIsErasingDragging(false);
        redrawMaskOverlay();
        if (activeErase && activeErase.points.length > 0) {
          latestCallbacksRef.current.onLayerEraseCommit(
            activeErase.layerId,
            activeErase.points,
            eraserSizeRef.current,
            eraserFeatherRef.current
          );
        }
      }
    };

    const onCancel = () => {
      cancelActiveStroke();
    };

    strokeCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  }, [computeImageCoords, redrawMaskOverlay, cancelActiveStroke]);

  // Cancel any in-progress stroke if toolMode or sourceAsset changes, or on unmount
  useEffect(() => {
    cancelActiveStroke();
  }, [toolMode, sourceAsset?.id, cancelActiveStroke]);

  useEffect(() => {
    return () => {
      strokeCleanupRef.current?.();
      strokeCleanupRef.current = null;
    };
  }, []);

  // Spacebar hold for hand panning + canvas studio keyboard shortcuts
  useEffect(() => {
    const isTypingTarget = (target: HTMLElement | null) =>
      Boolean(
        target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
      );

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (isTypingTarget(target)) return;

      if (e.code === 'Space' && !e.repeat) {
        if (target?.tagName === 'BUTTON') return;
        e.preventDefault();
        setSpaceHeld(true);
        return;
      }

      if (e.key === 'Escape') {
        if (
          isFreehandDraggingRef.current ||
          isBrushDraggingRef.current ||
          isErasingDraggingRef.current
        ) {
          e.preventDefault();
          cancelActiveStroke();
          return;
        }
        if (zoomMenuOpen) {
          setZoomMenuOpen(false);
          return;
        }
      }

      const mod = e.ctrlKey || e.metaKey;
      if (e.key === '=' || e.key === '+' || (mod && (e.key === '=' || e.key === '+'))) {
        e.preventDefault();
        applyAnchoredZoom(stepZoom(zoom, 'in'));
        return;
      }
      if (e.key === '-' || e.key === '_' || (mod && e.key === '-')) {
        e.preventDefault();
        applyAnchoredZoom(stepZoom(zoom, 'out'));
        return;
      }
      if (mod && e.key === '0') {
        e.preventDefault();
        handleFitToScreen();
        return;
      }
      if (mod || e.altKey) return;

      if (e.key === '0' || e.key.toLowerCase() === 'f') {
        e.preventDefault();
        handleFitToScreen();
      } else if (e.key === '1') {
        e.preventDefault();
        applyAnchoredZoom(1);
      } else if (e.shiftKey && (e.key === '2' || e.key === '@')) {
        e.preventDefault();
        handleZoomToSelection();
      } else if (e.key.toLowerCase() === 'h') {
        e.preventDefault();
        onToolModeChange('pan');
      } else if (e.key.toLowerCase() === 'v') {
        e.preventDefault();
        onToolModeChange('inspect');
      } else if (e.key.toLowerCase() === 'c') {
        e.preventDefault();
        onToolModeChange('color-select');
      } else if (e.key.toLowerCase() === 'l') {
        e.preventDefault();
        onToolModeChange('freehand-crop');
      } else if (e.key.toLowerCase() === 'g') {
        e.preventDefault();
        setShowGrid((g) => !g);
      } else if (e.key.toLowerCase() === 'o') {
        e.preventDefault();
        setShowBounds((b) => !b);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpaceHeld(false);
      }
    };
    const onBlur = () => {
      setSpaceHeld(false);
      if (
        isFreehandDraggingRef.current ||
        isBrushDraggingRef.current ||
        isErasingDraggingRef.current
      ) {
        cancelActiveStroke();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [
    zoom,
    zoomMenuOpen,
    applyAnchoredZoom,
    handleFitToScreen,
    handleZoomToSelection,
    onToolModeChange,
    cancelActiveStroke,
  ]);

  useEffect(() => {
    if (!isPanning) return;
    const onMove = (e: PointerEvent) => {
      const origin = panOriginRef.current;
      const vp = viewportRef.current;
      if (!origin || !vp) return;
      vp.scrollLeft = origin.scrollLeft - (e.clientX - origin.clientX);
      vp.scrollTop = origin.scrollTop - (e.clientY - origin.clientY);
      syncViewportMetrics();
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
  }, [isPanning, syncViewportMetrics]);

  // Minimap click & drag navigation
  const jumpScrollFromMinimap = useCallback(
    (clientX: number, clientY: number) => {
      const mini = minimapRef.current;
      const vp = viewportRef.current;
      if (!mini || !vp) return;
      const rect = mini.getBoundingClientRect();
      const normX = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const normY = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
      const maxLeft = Math.max(0, vp.scrollWidth - vp.clientWidth);
      const maxTop = Math.max(0, vp.scrollHeight - vp.clientHeight);
      vp.scrollLeft = Math.max(0, Math.min(maxLeft, Math.round(normX * vp.scrollWidth - vp.clientWidth / 2)));
      vp.scrollTop = Math.max(0, Math.min(maxTop, Math.round(normY * vp.scrollHeight - vp.clientHeight / 2)));
      syncViewportMetrics();
    },
    [syncViewportMetrics]
  );

  useEffect(() => {
    if (!isMinimapDragging) return;
    const onMove = (e: PointerEvent) => jumpScrollFromMinimap(e.clientX, e.clientY);
    const onUp = () => setIsMinimapDragging(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [isMinimapDragging, jumpScrollFromMinimap]);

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
    const snapThresholdPx = Math.max(4, Math.min(18, Math.round(7 * ((scaleX + scaleY) / 2))));
    const snapDisabled = altKey || !snapEnabledRef.current;
    const otherBoxes = layers
      .filter((l) => l.visible && l.id !== interaction.id && !l.isParentBase)
      .map((l) => l.bbox);

    if (interaction.kind === 'move') {
      const nx = Math.max(0, Math.min(sourceAsset.width - orig.width, orig.x + dx));
      const ny = Math.max(0, Math.min(sourceAsset.height - orig.height, orig.y + dy));
      const rawBox = { ...orig, x: nx, y: ny };
      const snapped = computeSnapBox({
        box: rawBox,
        otherBoxes,
        canvasWidth: sourceAsset.width,
        canvasHeight: sourceAsset.height,
        thresholdPx: snapThresholdPx,
        disabled: snapDisabled,
      });
      return { box: snapped.snappedBox, guides: snapped.guides };
    }

    const snappedResize = computeSnapResizeBox({
      origBox: orig,
      handle: interaction.handle ?? 'se',
      dx,
      dy,
      minSize: 12,
      otherBoxes,
      canvasWidth: sourceAsset.width,
      canvasHeight: sourceAsset.height,
      thresholdPx: snapThresholdPx,
      disabled: snapDisabled,
    });
    return { box: snappedResize.snappedBox, guides: snappedResize.guides };
  };

  const isDraggingMarquee = Boolean(dragStart);
  const isDraggingBox = Boolean(activeInteraction);

  useEffect(() => {
    if (!isDraggingMarquee && !isDraggingBox) {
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
  }, [isDraggingMarquee, isDraggingBox, computeImageCoords]);

  // Keep Smart Brush mask overlay & brush cursor ring synced with React prop/state updates
  useEffect(() => {
    redrawMaskOverlay();
  }, [
    sourceAsset,
    activeSelectionMask,
    toolMode,
    brushMode,
    brushSize,
    eraserSize,
    cursorImgPos,
    isBrushDragging,
    isFreehandDragging,
    isErasingDragging,
    redrawMaskOverlay,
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

    if (toolMode === 'color-select') {
      setClickPulse(pt);
      setTimeout(() => setClickPulse(null), 650);
      onColorSelectClick(pt.x, pt.y, {
        tolerance: colorTolerance,
        contiguous: colorContiguous,
        fillHoles: colorFillHoles,
      });
      return;
    }

    if (toolMode === 'freehand-crop') {
      e.preventDefault();
      freehandStrokeRef.current = [pt];
      isFreehandDraggingRef.current = true;
      setIsFreehandDragging(true);
      startStrokeListeners();
      redrawMaskOverlay();
      return;
    }

    if (toolMode === 'smart-brush') {
      e.preventDefault();
      brushStrokeRef.current = [pt];
      cursorImgPosRef.current = pt;
      isBrushDraggingRef.current = true;
      setCursorImgPos(pt);
      setIsBrushDragging(true);
      startStrokeListeners();
      redrawMaskOverlay();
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
      cursorImgPosRef.current = pt;
      isErasingDraggingRef.current = true;
      setCursorImgPos(pt);
      setIsErasingDragging(true);
      startStrokeListeners();
      redrawMaskOverlay();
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
      : toolMode === 'color-select'
      ? 'Color Select'
      : toolMode === 'freehand-crop'
      ? 'Freehand Crop'
      : toolMode === 'manual-crop'
      ? 'Box Crop'
      : toolMode === 'eraser'
      ? 'Layer Eraser'
      : toolMode === 'pan'
      ? 'Hand / Pan'
      : 'Select & Move';

  const helperText =
    toolMode === 'smart-select'
      ? 'Click any object, card, or shape to extract a transparent layer'
      : toolMode === 'smart-brush'
      ? autoCompleteObject
        ? 'Brush any part of an object to automatically select the complete object with clean edges'
        : 'Paint locally to refine boundaries with +/-, then Extract Layer'
      : toolMode === 'color-select'
      ? colorContiguous
        ? 'Click any colored region to select connected matching pixels'
        : 'Click any color to extract all matching pixels across the entire image'
      : toolMode === 'freehand-crop'
      ? 'Draw freely around any complex shape or object — release to auto-close & crop'
      : toolMode === 'manual-crop'
      ? 'Drag across any region to crop a clean transparent cutout'
      : toolMode === 'eraser'
      ? 'Paint on the selected layer to erase pixels — removed parts automatically restore to the parent layer'
      : toolMode === 'pan'
      ? 'Drag canvas to pan · Ctrl/Cmd+Wheel or +/- to zoom · F to fit'
      : snapEnabled
      ? 'Drag a box or resize handle to align with Smart Snap (hold Alt to bypass)'
      : 'Drag a box to reposition or pull handles to resize (Smart Snap off)';

  const stageSize = computeStagePixelSize(
    sourceAsset.width,
    sourceAsset.height,
    zoom,
    BASE_CANVAS_WIDTH
  );
  const overflowsViewport =
    viewportMetrics.scrollWidth > viewportMetrics.clientWidth + 4 ||
    viewportMetrics.scrollHeight > viewportMetrics.clientHeight + 4;

  return (
    <div className="flex-1 flex flex-col min-w-0 bg-zinc-50 dark:bg-[#090A0D] relative overflow-hidden">
      {/* Studio Toolbar */}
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

        <div className="flex-1 min-w-0 flex items-center justify-between gap-1.5 overflow-x-auto no-scrollbar">
          <div className="flex items-center gap-1 shrink-0">
            {/* Primary Canvas Tools */}
            <div className="flex items-center gap-0.5 p-0.5 bg-zinc-100 dark:bg-[#151820] rounded-lg">
              <button
                type="button"
                onClick={() => onToolModeChange('smart-select')}
                aria-label="Smart Select tool"
                title="Smart Select"
                className={`flex items-center gap-1 px-1.5 xl:px-2 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
                title="Smart Brush"
                className={`flex items-center gap-1 px-1.5 xl:px-2 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
                onClick={() => onToolModeChange('color-select')}
                aria-label="Color Select tool"
                title="Color Select (C)"
                className={`flex items-center gap-1 px-1.5 xl:px-2 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  toolMode === 'color-select'
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                <Pipette className="w-3.5 h-3.5" />
                <span>Color</span>
              </button>
              <button
                type="button"
                onClick={() => onToolModeChange('freehand-crop')}
                aria-label="Freehand Crop tool"
                title="Freehand Lasso Crop (L)"
                className={`flex items-center gap-1 px-1.5 xl:px-2 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  toolMode === 'freehand-crop'
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                <Lasso className="w-3.5 h-3.5" />
                <span>Freehand</span>
              </button>
              <button
                type="button"
                onClick={() => onToolModeChange('manual-crop')}
                aria-label="Box Crop tool"
                title="Box Crop"
                className={`flex items-center gap-1 px-1.5 xl:px-2 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
                title="Layer Eraser"
                className={`flex items-center gap-1 px-1.5 xl:px-2 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
                title="Select & Move (V)"
                className={`flex items-center gap-1 px-1.5 xl:px-2 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  toolMode === 'inspect'
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                <MousePointer className="w-3.5 h-3.5" />
                <span className="hidden 2xl:inline">Select &amp;</span>
                <span>Move</span>
              </button>
              <button
                type="button"
                onClick={() => onToolModeChange('pan')}
                aria-label="Pan canvas tool"
                title="Hand / Pan (H or hold Space)"
                className={`flex items-center gap-1 px-1.5 xl:px-2 py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  toolMode === 'pan'
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                <Hand className="w-3.5 h-3.5" />
                <span className="hidden 2xl:inline">Pan</span>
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

      {toolMode === 'color-select' && (
        <div
          data-testid="color-select-options"
          className="px-4 py-1.5 border-b border-zinc-200 dark:border-white/[0.06] bg-zinc-50 dark:bg-[#0C0E13] flex flex-wrap items-center justify-between gap-3 text-xs shrink-0"
        >
          <div className="flex items-center gap-3 flex-wrap">
            <div
              role="group"
              aria-label="Color select scope"
              className="flex items-center gap-0.5 p-0.5 bg-zinc-200/70 dark:bg-[#151820] rounded-md"
            >
              <button
                type="button"
                onClick={() => setColorContiguous(true)}
                aria-pressed={colorContiguous}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  colorContiguous
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                Contiguous
              </button>
              <button
                type="button"
                onClick={() => setColorContiguous(false)}
                aria-pressed={!colorContiguous}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  !colorContiguous
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                Global Range
              </button>
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="color-select-tolerance"
                className="text-[11px] text-zinc-600 dark:text-zinc-400 whitespace-nowrap"
              >
                Tolerance
              </label>
              <input
                id="color-select-tolerance"
                type="range"
                min={6}
                max={90}
                step={2}
                value={colorTolerance}
                onChange={(e) => setColorTolerance(Number(e.target.value))}
                className="w-24 accent-orange-500 cursor-pointer"
              />
              <span className="font-mono text-[11px] text-zinc-700 dark:text-zinc-300 w-7 tabular-nums">
                {colorTolerance}
              </span>
            </div>

            <label className="flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={colorFillHoles}
                onChange={(e) => setColorFillHoles(e.target.checked)}
                className="accent-orange-500 rounded cursor-pointer"
              />
              Fill Holes
            </label>
          </div>

          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
            Click any colored area on the image to extract matching pixels immediately
          </span>
        </div>
      )}

      {toolMode === 'freehand-crop' && (
        <div
          data-testid="freehand-crop-options"
          className="px-4 py-1.5 border-b border-zinc-200 dark:border-white/[0.06] bg-zinc-50 dark:bg-[#0C0E13] flex flex-wrap items-center justify-between gap-3 text-xs shrink-0"
        >
          <div className="flex items-center gap-3 flex-wrap">
            <div
              role="group"
              aria-label="Freehand crop edge mode"
              className="flex items-center gap-0.5 p-0.5 bg-zinc-200/70 dark:bg-[#151820] rounded-md"
            >
              <button
                type="button"
                onClick={() => setFreehandStripBg(false)}
                aria-pressed={!freehandStripBg}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  !freehandStripBg
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                Exact Cutout
              </button>
              <button
                type="button"
                onClick={() => setFreehandStripBg(true)}
                aria-pressed={freehandStripBg}
                className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  freehandStripBg
                    ? 'bg-orange-500 text-zinc-950 font-semibold'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                Strip Local BG
              </button>
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="freehand-edge-feather"
                className="text-[11px] text-zinc-600 dark:text-zinc-400 whitespace-nowrap"
              >
                Edge Feather
              </label>
              <input
                id="freehand-edge-feather"
                type="range"
                min={0}
                max={3}
                step={1}
                value={freehandFeather}
                onChange={(e) => setFreehandFeather(Number(e.target.value))}
                className="w-16 accent-orange-500 cursor-pointer"
              />
              <span className="font-mono text-[11px] text-zinc-700 dark:text-zinc-300 w-7 tabular-nums">
                {freehandFeather}px
              </span>
            </div>
          </div>

          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
            Drag around any complex shape — release to auto-close &amp; crop (Esc cancels)
          </span>
        </div>
      )}

      {/* Contextual Brush / Eraser Options Strip */}
      {toolMode === 'smart-brush' && (
        <div
          data-testid="smart-brush-options"
          className="px-4 py-1.5 border-b border-zinc-200 dark:border-white/[0.06] bg-zinc-50 dark:bg-[#0C0E13] flex flex-wrap items-center justify-between gap-3 text-xs shrink-0"
        >
          <div className="flex items-center gap-3 flex-wrap">
            <div
              role="group"
              aria-label="Smart Brush paint mode"
              className="flex items-center gap-0.5 p-0.5 bg-zinc-200/70 dark:bg-[#151820] rounded-md"
            >
              <button
                type="button"
                data-testid="brush-mode-add"
                aria-pressed={brushMode === 'add'}
                onClick={() => setBrushMode('add')}
                className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  brushMode === 'add'
                    ? 'bg-orange-500 text-zinc-950 font-semibold shadow-xs'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                <Plus className="w-3 h-3" />
                <span>Add</span>
              </button>
              <button
                type="button"
                data-testid="brush-mode-subtract"
                aria-pressed={brushMode === 'subtract'}
                onClick={() => setBrushMode('subtract')}
                className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  brushMode === 'subtract'
                    ? 'bg-sky-500 text-zinc-950 font-semibold shadow-xs'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white'
                }`}
              >
                <Minus className="w-3 h-3" />
                <span>Subtract</span>
              </button>
            </div>

            <span
              data-testid="brush-active-mode-badge"
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-mono font-semibold whitespace-nowrap ${
                brushMode === 'add'
                  ? 'bg-orange-500/15 text-orange-700 dark:text-orange-300 border border-orange-500/30'
                  : 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30'
              }`}
            >
              {brushMode === 'add' ? '+ ADDING TO SELECTION' : '− SUBTRACTING FROM SELECTION'}
            </span>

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
                className={`w-24 cursor-pointer ${
                  brushMode === 'subtract' ? 'accent-sky-500' : 'accent-orange-500'
                }`}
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

          <div className="flex items-center gap-1.5 flex-wrap">
            {activeSelectionMask ? (
              <>
                <span
                  data-testid="smart-brush-unsaved-badge"
                  className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[11px] font-medium whitespace-nowrap tabular-nums"
                >
                  Unsaved selection ({activeSelectionMask.bbox.width}×{activeSelectionMask.bbox.height})
                </span>
                <button
                  type="button"
                  onClick={onUndo}
                  disabled={!canUndo}
                  className="px-2 py-1 rounded-md border border-zinc-200 dark:border-white/[0.08] bg-white hover:bg-zinc-100 dark:bg-[#151820] dark:hover:bg-[#1E222D] disabled:opacity-40 text-zinc-700 dark:text-zinc-200 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
                >
                  Undo
                </button>
                <button
                  type="button"
                  onClick={onClearSmartBrushSelection}
                  className="px-2.5 py-1 rounded-md border border-zinc-200 dark:border-white/[0.08] bg-white hover:bg-zinc-100 dark:bg-[#151820] dark:hover:bg-[#1E222D] text-zinc-700 dark:text-zinc-200 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer"
                >
                  Clear
                </button>
                <button
                  type="button"
                  data-testid="save-smart-brush-btn"
                  onClick={onExtractSmartBrushSelection}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-orange-500 hover:bg-orange-400 text-zinc-950 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer shadow-xs"
                >
                  <Save className="w-3.5 h-3.5" />
                  Save Brush Layer
                </button>
              </>
            ) : brushSavedLayerName ? (
              <span
                data-testid="smart-brush-saved-badge"
                className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold whitespace-nowrap"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Saved &ldquo;{brushSavedLayerName}&rdquo;
              </span>
            ) : (
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                {brushMode === 'add'
                  ? autoCompleteObject
                    ? 'Paint with + Add on an object, refine with − Subtract, then Save Brush Layer'
                    : 'Paint locally with + Add, trim with − Subtract, then Save Brush Layer'
                  : 'Paint over orange selection to subtract pixels, then Save Brush Layer'}
              </span>
            )}
          </div>
        </div>
      )}

      {toolMode === 'eraser' && (
        <div
          data-testid="eraser-options"
          className="px-4 py-1.5 border-b border-zinc-200 dark:border-white/[0.06] bg-zinc-50 dark:bg-[#0C0E13] flex flex-wrap items-center justify-between gap-3 text-xs shrink-0"
        >
          <div className="flex items-center gap-3 flex-wrap">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/15 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-[11px] font-mono font-semibold whitespace-nowrap">
              − ERASE BRUSH
            </span>

            <span className="text-[11px] text-zinc-600 dark:text-zinc-300">
              {selectedLayer ? (
                <>
                  Target:{' '}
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
                Size
              </label>
              <input
                id="layer-eraser-size"
                type="range"
                min={6}
                max={80}
                step={2}
                value={eraserSize}
                onChange={(e) => setEraserSize(Number(e.target.value))}
                className="w-20 accent-rose-500 cursor-pointer"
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

            <label className="flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={dimOtherLayers}
                onChange={(e) => setDimOtherLayers(e.target.checked)}
                className="accent-orange-500 rounded cursor-pointer"
              />
              Dim others
            </label>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {eraserUnsavedCount > 0 ? (
              <span
                data-testid="eraser-unsaved-badge"
                className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-500/30 text-amber-700 dark:text-amber-300 text-[11px] font-medium whitespace-nowrap tabular-nums"
              >
                Unsaved ({eraserUnsavedCount} stroke{eraserUnsavedCount === 1 ? '' : 's'})
              </span>
            ) : eraserSavedLayerName ? (
              <span
                data-testid="eraser-saved-badge"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold whitespace-nowrap"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                Saved &ldquo;{eraserSavedLayerName}&rdquo;
              </span>
            ) : null}

            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              className="px-2 py-1 rounded-md border border-zinc-200 dark:border-white/[0.08] bg-white hover:bg-zinc-100 dark:bg-[#151820] dark:hover:bg-[#1E222D] disabled:opacity-40 text-zinc-700 dark:text-zinc-200 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              Undo
            </button>

            {eraserUnsavedCount > 0 && onDiscardEraserEdits && (
              <button
                type="button"
                data-testid="discard-eraser-btn"
                onClick={onDiscardEraserEdits}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-zinc-200 dark:border-white/[0.08] bg-white hover:bg-rose-50 dark:bg-[#151820] dark:hover:bg-rose-950/40 text-zinc-700 hover:text-rose-700 dark:text-zinc-200 dark:hover:text-rose-300 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Discard
              </button>
            )}

            {onSaveEraserEdits && (
              <button
                type="button"
                data-testid="save-eraser-btn"
                disabled={eraserUnsavedCount === 0 && !selectedLayer}
                onClick={onSaveEraserEdits}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  eraserUnsavedCount > 0
                    ? 'bg-orange-500 hover:bg-orange-400 text-zinc-950 shadow-xs'
                    : 'bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                }`}
              >
                <Save className="w-3.5 h-3.5" />
                {eraserUnsavedCount > 0 ? 'Save Eraser Edits' : 'Save'}
              </button>
            )}
          </div>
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

      {/* Interactive Viewport Stage Wrapper (anchors floating coordinate & minimap HUDs) */}
      <div className="flex-1 min-h-0 relative flex overflow-hidden">
        <div
          ref={viewportRef}
          data-testid="canvas-viewport-scroll"
          onScroll={syncViewportMetrics}
          onPointerDownCapture={(e) => {
            const vp = viewportRef.current;
            if (!vp) return;
            if (e.button === 1 || (spaceHeld && e.button === 0) || (toolMode === 'pan' && e.button === 0)) {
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
          className="flex-1 overflow-auto flex checkerboard-bg relative"
        >
          <div className="m-auto p-4 sm:p-8 shrink-0">
            <div
              ref={stageRef}
              data-testid="interactive-canvas-stage"
              onPointerDown={handleStagePointerDown}
              onPointerMove={(e) => {
                const coords = computeImageCoords(e.clientX, e.clientY);
                setLivePointerCoords(coords);
                if (toolMode === 'smart-brush' || toolMode === 'eraser') {
                  cursorImgPosRef.current = coords;
                  setCursorImgPos(coords);
                }
              }}
              onPointerLeave={() => {
                cursorImgPosRef.current = null;
                setCursorImgPos(null);
                setLivePointerCoords(null);
              }}
              style={{
                width: `${stageSize.width}px`,
                height: `${stageSize.height}px`,
                cursor: isPanning
                  ? 'grabbing'
                  : spaceHeld || toolMode === 'pan'
                  ? 'grab'
                  : toolMode === 'smart-brush' || toolMode === 'eraser'
                  ? 'none'
                  : toolMode === 'smart-select' ||
                    toolMode === 'manual-crop' ||
                    toolMode === 'color-select' ||
                    toolMode === 'freehand-crop'
                  ? 'crosshair'
                  : activeInteraction?.kind === 'move'
                  ? 'grabbing'
                  : 'default',
                touchAction: 'none',
              }}
              className="relative isolate select-none shadow-2xl border border-zinc-300 dark:border-white/[0.1] rounded-lg overflow-hidden shrink-0"
            >
              {viewMode === 'source' ? (
                <img
                  src={sourceAsset.url}
                  alt={sourceAsset.name}
                  referrerPolicy="no-referrer"
                  draggable={false}
                  style={{ imageRendering: zoom >= 3 ? 'pixelated' : 'auto' }}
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
                            mixBlendMode:
                              viewMode === 'isolated'
                                ? getBlendModeCssValue(layer.blendMode)
                                : undefined,
                            imageRendering: zoom >= 3 ? 'pixelated' : 'auto',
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

              {/* Precision Composition & Pixel Grid Overlay */}
              {showGrid && (
                <div
                  data-testid="canvas-grid-overlay"
                  aria-hidden="true"
                  style={{
                    backgroundImage: `
                      linear-gradient(to right, rgba(249, 115, 22, 0.24) 1px, transparent 1px),
                      linear-gradient(to bottom, rgba(249, 115, 22, 0.24) 1px, transparent 1px),
                      linear-gradient(to right, rgba(255, 255, 255, 0.14) 1px, transparent 1px),
                      linear-gradient(to bottom, rgba(255, 255, 255, 0.14) 1px, transparent 1px)
                    `,
                    backgroundSize: '33.3333% 33.3333%, 33.3333% 33.3333%, 10% 10%, 10% 10%',
                  }}
                  className="absolute inset-0 pointer-events-none z-30"
                />
              )}

              {/* Bounding Box Overlays */}
              {showBounds &&
                sortedLayers.map((layer) => {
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

          {/* Precision Snap Alignment Guides (Center-to-Center, Edge-to-Edge, Canvas Center) */}
          {snapGuides.length > 0 && (
            <div
              data-testid="canvas-snap-guides"
              aria-hidden="true"
              className="absolute inset-0 pointer-events-none z-[60]"
            >
              {snapGuides.map((g, idx) => {
                const isCanvasCenter = g.kind === 'canvas-center';
                const isLayerCenter = g.kind === 'layer-center';
                const lineColor = isCanvasCenter ? '#38BDF8' : '#F97316';
                const badgeClass = isCanvasCenter
                  ? 'bg-sky-400 text-zinc-950'
                  : 'bg-orange-500 text-zinc-950';

                if (g.axis === 'x') {
                  const leftPct = (g.pos / sourceAsset.width) * 100;
                  const topPct = (g.spanStart / sourceAsset.height) * 100;
                  const heightPct = Math.max(0.5, ((g.spanEnd - g.spanStart) / sourceAsset.height) * 100);
                  const midYPct = Math.max(8, Math.min(92, topPct + heightPct / 2));
                  const placeLeft = leftPct > 84;

                  return (
                    <React.Fragment key={`gx-${idx}-${g.pos}`}>
                      {/* Full-canvas axis hairline */}
                      <div
                        style={{
                          left: `${leftPct}%`,
                          borderLeft: `1px dashed ${lineColor}`,
                          opacity: 0.32,
                        }}
                        className="absolute top-0 bottom-0 -translate-x-1/2"
                      />
                      {/* Primary aligned span line */}
                      <div
                        data-testid="snap-guide-x"
                        data-snap-kind={g.kind}
                        style={{
                          left: `${leftPct}%`,
                          top: `${topPct}%`,
                          height: `${heightPct}%`,
                          backgroundColor: lineColor,
                          boxShadow: isCanvasCenter
                            ? '0 0 6px rgba(56, 189, 248, 0.55)'
                            : '0 0 6px rgba(249, 115, 22, 0.45)',
                        }}
                        className="absolute w-[1.5px] -translate-x-1/2"
                      />
                      {/* Span end-ticks */}
                      {!isCanvasCenter && (
                        <>
                          <div
                            style={{
                              left: `${leftPct}%`,
                              top: `${topPct}%`,
                              backgroundColor: lineColor,
                            }}
                            className="absolute w-2.5 h-[1.5px] -translate-x-1/2 -translate-y-1/2"
                          />
                          <div
                            style={{
                              left: `${leftPct}%`,
                              top: `${topPct + heightPct}%`,
                              backgroundColor: lineColor,
                            }}
                            className="absolute w-2.5 h-[1.5px] -translate-x-1/2 -translate-y-1/2"
                          />
                        </>
                      )}
                      {/* Anchor markers on aligned layers */}
                      {g.anchors.map((a, aIdx) => (
                        <div
                          key={`ax-${idx}-${aIdx}`}
                          style={{
                            left: `${(a.x / sourceAsset.width) * 100}%`,
                            top: `${(a.y / sourceAsset.height) * 100}%`,
                            borderColor: lineColor,
                          }}
                          className={`absolute -translate-x-1/2 -translate-y-1/2 bg-white dark:bg-zinc-950 border-[1.5px] ${
                            isLayerCenter || isCanvasCenter
                              ? 'w-2 h-2 rotate-45'
                              : 'w-1.5 h-1.5 rounded-full'
                          }`}
                        />
                      ))}
                      {/* Alignment readout badge */}
                      <div
                        style={{
                          left: `${leftPct}%`,
                          top: isCanvasCenter ? '10px' : `${midYPct}%`,
                        }}
                        className={`absolute ${
                          isCanvasCenter ? '' : '-translate-y-1/2'
                        } ${
                          placeLeft ? '-translate-x-full -ml-2' : 'ml-2'
                        } px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold whitespace-nowrap shadow-md ${badgeClass}`}
                      >
                        {g.label}
                      </div>
                    </React.Fragment>
                  );
                }

                const topPct = (g.pos / sourceAsset.height) * 100;
                const leftPct = (g.spanStart / sourceAsset.width) * 100;
                const widthPct = Math.max(0.5, ((g.spanEnd - g.spanStart) / sourceAsset.width) * 100);
                const midXPct = Math.max(10, Math.min(90, leftPct + widthPct / 2));
                const placeAbove = topPct > 86;

                return (
                  <React.Fragment key={`gy-${idx}-${g.pos}`}>
                    {/* Full-canvas axis hairline */}
                    <div
                      style={{
                        top: `${topPct}%`,
                        borderTop: `1px dashed ${lineColor}`,
                        opacity: 0.32,
                      }}
                      className="absolute left-0 right-0 -translate-y-1/2"
                    />
                    {/* Primary aligned span line */}
                    <div
                      data-testid="snap-guide-y"
                      data-snap-kind={g.kind}
                      style={{
                        top: `${topPct}%`,
                        left: `${leftPct}%`,
                        width: `${widthPct}%`,
                        backgroundColor: lineColor,
                        boxShadow: isCanvasCenter
                          ? '0 0 6px rgba(56, 189, 248, 0.55)'
                          : '0 0 6px rgba(249, 115, 22, 0.45)',
                      }}
                      className="absolute h-[1.5px] -translate-y-1/2"
                    />
                    {/* Span end-ticks */}
                    {!isCanvasCenter && (
                      <>
                        <div
                          style={{
                            top: `${topPct}%`,
                            left: `${leftPct}%`,
                            backgroundColor: lineColor,
                          }}
                          className="absolute h-2.5 w-[1.5px] -translate-x-1/2 -translate-y-1/2"
                        />
                        <div
                          style={{
                            top: `${topPct}%`,
                            left: `${leftPct + widthPct}%`,
                            backgroundColor: lineColor,
                          }}
                          className="absolute h-2.5 w-[1.5px] -translate-x-1/2 -translate-y-1/2"
                        />
                      </>
                    )}
                    {/* Anchor markers on aligned layers */}
                    {g.anchors.map((a, aIdx) => (
                      <div
                        key={`ay-${idx}-${aIdx}`}
                        style={{
                          left: `${(a.x / sourceAsset.width) * 100}%`,
                          top: `${(a.y / sourceAsset.height) * 100}%`,
                          borderColor: lineColor,
                        }}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 bg-white dark:bg-zinc-950 border-[1.5px] ${
                          isLayerCenter || isCanvasCenter
                            ? 'w-2 h-2 rotate-45'
                            : 'w-1.5 h-1.5 rounded-full'
                        }`}
                      />
                    ))}
                    {/* Alignment readout badge */}
                    <div
                      style={{
                        top: `${topPct}%`,
                        left: isCanvasCenter ? '10px' : `${midXPct}%`,
                      }}
                      className={`absolute ${
                        isCanvasCenter ? '' : '-translate-x-1/2'
                      } ${
                        placeAbove ? '-translate-y-full -mt-2' : 'mt-2'
                      } px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold whitespace-nowrap shadow-md ${badgeClass}`}
                    >
                      {g.label}
                    </div>
                  </React.Fragment>
                );
              })}
            </div>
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

        {/* Floating Bottom-Left Live Pixel Coordinate & Selection Readout */}
        {(livePointerCoords || selectedLayer) && (
          <div className="absolute bottom-3 left-3 z-40 pointer-events-none flex items-center gap-2 px-2.5 py-1 rounded-lg bg-white/90 dark:bg-[#0E1014]/90 backdrop-blur-md border border-zinc-200 dark:border-white/[0.08] text-[11px] font-mono text-zinc-600 dark:text-zinc-300 shadow-lg tabular-nums">
            {livePointerCoords && (
              <span>
                X:{livePointerCoords.x} Y:{livePointerCoords.y}
              </span>
            )}
            {livePointerCoords && selectedLayer && (
              <span className="text-zinc-400 dark:text-zinc-600" aria-hidden="true">
                ·
              </span>
            )}
            {selectedLayer && (
              <span className="text-orange-600 dark:text-orange-400">
                {selectedLayer.bbox.width}×{selectedLayer.bbox.height}
              </span>
            )}
          </div>
        )}

        {/* Floating Bottom-Right Navigator Minimap + Modern Zoom & Overlay Controls Dock */}
        <div className="absolute bottom-3 right-3 z-40 flex flex-col items-end gap-2">
          {overflowsViewport && (
            showMinimap ? (
              <div
                data-testid="canvas-navigator-minimap"
                className="p-1.5 rounded-xl bg-white/95 dark:bg-[#0E1014]/95 backdrop-blur-md border border-zinc-200 dark:border-white/[0.1] shadow-2xl space-y-1"
              >
                <div className="flex items-center justify-between gap-2 px-0.5 text-[10px] font-mono text-zinc-500 dark:text-zinc-400">
                  <span>Navigator</span>
                  <button
                    type="button"
                    onClick={() => setShowMinimap(false)}
                    aria-label="Hide navigator minimap"
                    className="text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 cursor-pointer"
                  >
                    Hide
                  </button>
                </div>
                <div
                  ref={minimapRef}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    setIsMinimapDragging(true);
                    jumpScrollFromMinimap(e.clientX, e.clientY);
                  }}
                  style={{
                    width: 136,
                    aspectRatio: `${sourceAsset.width} / ${sourceAsset.height}`,
                  }}
                  className="relative rounded overflow-hidden border border-zinc-200 dark:border-white/[0.08] bg-zinc-900 cursor-crosshair select-none"
                >
                  <img
                    src={sourceAsset.url}
                    alt="Navigator overview"
                    draggable={false}
                    className="w-full h-full object-fill opacity-75 pointer-events-none"
                  />
                  {viewportMetrics.scrollWidth > 0 && viewportMetrics.scrollHeight > 0 && (
                    <div
                      style={{
                        left: `${(viewportMetrics.scrollLeft / viewportMetrics.scrollWidth) * 100}%`,
                        top: `${(viewportMetrics.scrollTop / viewportMetrics.scrollHeight) * 100}%`,
                        width: `${Math.min(100, (viewportMetrics.clientWidth / viewportMetrics.scrollWidth) * 100)}%`,
                        height: `${Math.min(100, (viewportMetrics.clientHeight / viewportMetrics.scrollHeight) * 100)}%`,
                      }}
                      className="absolute border-[1.5px] border-orange-400 bg-orange-500/20 pointer-events-none"
                    />
                  )}
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setShowMinimap(true)}
                aria-label="Show navigator minimap"
                className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/95 dark:bg-[#0E1014]/95 backdrop-blur-md border border-zinc-200 dark:border-white/[0.1] text-[11px] font-medium text-zinc-700 dark:text-zinc-200 shadow-lg cursor-pointer"
              >
                <MapIcon className="w-3.5 h-3.5 text-orange-500" />
                <span>Navigator</span>
              </button>
            )
          )}

          {/* Compact Canvas View & Zoom Controls Dock */}
          <div
            ref={zoomMenuRef}
            className="relative flex items-center gap-1 px-1.5 py-1 rounded-xl bg-white/95 dark:bg-[#0E1014]/95 backdrop-blur-md border border-zinc-200 dark:border-white/[0.1] shadow-2xl"
          >
            <button
              type="button"
              onClick={() => setShowGrid((g) => !g)}
              aria-label="Toggle canvas grid"
              aria-pressed={showGrid}
              title="Toggle Grid (G)"
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                showGrid
                  ? 'bg-orange-500/15 text-orange-600 dark:text-orange-400'
                  : 'text-zinc-500 hover:text-zinc-950 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-white/[0.06]'
              }`}
            >
              <Grid3x3 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setShowBounds((b) => !b)}
              aria-label="Toggle layer bounds"
              aria-pressed={showBounds}
              title="Show / Hide Layer Outlines (O)"
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                showBounds
                  ? 'bg-zinc-200/80 dark:bg-white/[0.1] text-zinc-900 dark:text-white'
                  : 'text-zinc-500 hover:text-zinc-950 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-white/[0.06]'
              }`}
            >
              <Scan className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setSnapEnabled((prev) => {
                  const next = !prev;
                  if (!next) setSnapGuides([]);
                  return next;
                });
              }}
              aria-label="Toggle smart snap guides"
              aria-pressed={snapEnabled}
              title={
                snapEnabled
                  ? 'Smart Snap Guides: On (hold Alt while dragging to bypass)'
                  : 'Smart Snap Guides: Off'
              }
              className={`p-1.5 rounded-lg transition-colors cursor-pointer ${
                snapEnabled
                  ? 'bg-orange-500/15 text-orange-600 dark:text-orange-400'
                  : 'text-zinc-500 hover:text-zinc-950 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-white/[0.06]'
              }`}
            >
              <Magnet className="w-3.5 h-3.5" />
            </button>

            <div
              className="h-4 w-px bg-zinc-200 dark:bg-white/[0.08] mx-0.5"
              aria-hidden="true"
            />

            <button
              type="button"
              onClick={() => applyAnchoredZoom(stepZoom(zoom, 'out'))}
              aria-label="Zoom out"
              title="Zoom Out (-)"
              className="p-1.5 text-zinc-500 hover:text-zinc-950 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-white/[0.06] rounded-lg transition-colors cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoomMenuOpen((o) => !o)}
              aria-label="Zoom presets"
              aria-expanded={zoomMenuOpen}
              aria-haspopup="menu"
              title="Zoom presets & Fit options"
              className="flex items-center gap-1 px-2 py-1 rounded-lg font-mono text-[11px] font-medium text-zinc-800 dark:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] tabular-nums cursor-pointer"
            >
              <span>{Math.round(zoom * 100)}%</span>
              <ChevronDown className="w-3 h-3 text-zinc-400" />
            </button>
            <button
              type="button"
              onClick={() => applyAnchoredZoom(stepZoom(zoom, 'in'))}
              aria-label="Zoom in"
              title="Zoom In (+)"
              className="p-1.5 text-zinc-500 hover:text-zinc-950 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-white/[0.06] rounded-lg transition-colors cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleFitToScreen}
              aria-label="Fit canvas to screen"
              title="Fit to screen (F)"
              className="p-1.5 text-zinc-500 hover:text-zinc-950 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-white/[0.06] rounded-lg transition-colors cursor-pointer"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={!selectedLayer}
              onClick={handleZoomToSelection}
              aria-label="Zoom to selected layer"
              title="Zoom to Selection (Shift+2)"
              className="p-1.5 text-zinc-500 hover:text-zinc-950 hover:bg-zinc-100 disabled:opacity-35 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-white/[0.06] rounded-lg transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <Focus className="w-3.5 h-3.5" />
            </button>

            {zoomMenuOpen && (
              <div
                role="menu"
                aria-label="Zoom presets menu"
                className="absolute right-0 bottom-full mb-2 w-48 py-1 rounded-xl bg-white dark:bg-[#13161D] border border-zinc-200 dark:border-white/[0.1] shadow-2xl z-[80] text-xs"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    handleFitToScreen();
                    setZoomMenuOpen(false);
                  }}
                  className="w-full px-3 py-1.5 flex items-center justify-between text-left text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
                >
                  <span>Fit to Screen</span>
                  <kbd className="text-[10px] font-mono text-zinc-400">F</kbd>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={!selectedLayer}
                  onClick={() => {
                    handleZoomToSelection();
                    setZoomMenuOpen(false);
                  }}
                  className="w-full px-3 py-1.5 flex items-center justify-between text-left text-zinc-800 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-white/[0.06] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                >
                  <span>Zoom to Selection</span>
                  <kbd className="text-[10px] font-mono text-zinc-400">⇧2</kbd>
                </button>
                <div className="my-1 border-t border-zinc-200 dark:border-white/[0.07]" />
                {ZOOM_PRESETS.map((preset) => {
                  const isActive = Math.abs(zoom - preset) < 0.02;
                  return (
                    <button
                      key={preset}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        applyAnchoredZoom(preset);
                        setZoomMenuOpen(false);
                      }}
                      className="w-full px-3 py-1 flex items-center justify-between text-left font-mono text-[11px] text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-white/[0.06] cursor-pointer"
                    >
                      <span>{Math.round(preset * 100)}%</span>
                      {isActive && <Check className="w-3 h-3 text-orange-500" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
