import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Layers, Play, Pause, Code2, Download, AlertCircle, Info, Sun, Moon, X } from 'lucide-react';
import type {
  AppTheme,
  CleanupOptions,
  CodeSceneSpec,
  CompositionConfig,
  ExtractedLayer,
  LayerMaskRegion,
  MotionConfig,
  MotionStyleTheme,
  PersistedLayer,
  PixelBox,
  ScanFilterMode,
  SourceImageAsset,
} from './types/layers';
import { DEFAULT_STITCH_ASSET_URL, SAMPLE_SCENES } from './utils/presets';
import {
  analyzeManualCropBox,
  analyzeSourceToCodeSpec,
  computeBoxExternalIntruderMask,
  computeLayerOpaqueMaskRegion,
  downloadDataUrl,
  exportBatchLayersZip,
  exportRemotionZipBundle,
  loadImageToCanvas,
  normalizedBoxToPixelBox,
  renderLayerRgbaBuffer,
  renderLayerTransparentPng,
  runLocalSmartSelect,
  type LoadedSourceCanvas,
} from './utils/canvasProcessor';
import {
  applyTransparentCleanup,
  classifyGeometry,
  findDuplicateCroppedLayer,
  type DetectedRegion,
} from './utils/segmentation';
import {
  computeColorSelectMask,
  rasterizeFreehandPolygonMask,
} from './utils/manualSelection';
import {
  computeEraserTransferMasks,
  computeInsertZOrderForOuterLayer,
  createMaskRegionFromSubMask,
  decodeMaskRegionIntoBox,
  findEnclosedChildLayers,
  maskRegionsEqual,
  mergeMaskRegions,
} from './utils/layerMasks';
import { LayerPreviewCache } from './utils/previewCache';
import { segmentationWorkerClient } from './utils/workerSegmentation';
import { scaleVisionBoxAndMask } from './utils/visionFusion';
import {
  clearWorkspaceFromIdb,
  createSavedProjectEntry,
  deleteNamedProjectFromIdb,
  listSavedProjectsFromIdb,
  loadNamedProjectFromIdb,
  loadWorkspaceFromIdb,
  saveNamedProjectToIdb,
  saveWorkspaceToIdb,
  serializeWorkspaceRecord,
  type SavedProjectSummary,
} from './utils/projectStorage';
import { generateRealCodeFromSpec, type CodeOutputFormat } from './utils/imageToCode';
import { parseGeminiApiError } from './utils/aiErrors';
import { exportCompositionVideo, type VideoExportFormat } from './utils/videoRenderer';
import {
  createExportPauseController,
  type ExportPauseController,
  type ExportStageDetail,
} from './utils/videoExportHelpers';
import { sanitizeLayerFilename } from './utils/remotionCodegen';
import { computeAlignBox, type AlignOperation } from './utils/canvasGuides';
import {
  buildMergedLayerRecord,
  duplicateLayerRecord,
  reorderLayersByDrop,
} from './utils/layerOps';
import { useStudioHistory } from './hooks/useStudioHistory';
import { LeftToolRail } from './components/LeftToolRail';
import { CanvasWorkspace, type CanvasToolMode } from './components/CanvasWorkspace';
import { RemotionStage } from './components/RemotionStage';
import { ImageToCodeWorkspace } from './components/ImageToCodeWorkspace';
import { LayerInspector } from './components/LayerInspector';
import { ExportModal } from './components/ExportModal';

type WorkspaceMode = 'canvas' | 'remotion' | 'code';

interface StudioSnapshot {
  layers: PersistedLayer[];
  selectedLayerId: string | null;
  compConfig: CompositionConfig;
  activeSelectionMask: LayerMaskRegion | null;
}

function boxesEqual(a: PixelBox, b: PixelBox): boolean {
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  );
}

function cleanupEqual(a: CleanupOptions, b: CleanupOptions): boolean {
  return (
    a.tolerance === b.tolerance &&
    a.edgeFeather === b.edgeFeather &&
    (a.erasedFeather ?? 0) === (b.erasedFeather ?? 0) &&
    (a.maskExpand ?? 0) === (b.maskExpand ?? 0) &&
    a.punchInteriorHoles === b.punchInteriorHoles &&
    a.preserveEnclosedChildren === b.preserveEnclosedChildren &&
    a.defringe === b.defringe &&
    Boolean(a.useLocalCropBg) === Boolean(b.useLocalCropBg) &&
    Boolean(a.preserveMultiColorObject) === Boolean(b.preserveMultiColorObject) &&
    Boolean(a.openCvGrabCut) === Boolean(b.openCvGrabCut) &&
    Boolean(a.openCvAdaptiveMatte) === Boolean(b.openCvAdaptiveMatte) &&
    a.seedPoint?.x === b.seedPoint?.x &&
    a.seedPoint?.y === b.seedPoint?.y
  );
}

function motionEqual(a: MotionConfig, b: MotionConfig): boolean {
  return (
    a.preset === b.preset &&
    a.startFrame === b.startFrame &&
    a.durationFrames === b.durationFrames &&
    a.damping === b.damping &&
    a.stiffness === b.stiffness &&
    a.distancePx === b.distancePx &&
    a.rotationDeg === b.rotationDeg &&
    a.loopEffect === b.loopEffect &&
    a.loopIntensity === b.loopIntensity &&
    a.exitEffect === b.exitEffect
  );
}

function layersEqual(a: PersistedLayer, b: PersistedLayer): boolean {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.category === b.category &&
    a.shape === b.shape &&
    a.zIndex === b.zIndex &&
    a.visible === b.visible &&
    a.locked === b.locked &&
    (a.blendMode ?? 'normal') === (b.blendMode ?? 'normal') &&
    (a.parentLayerId ?? null) === (b.parentLayerId ?? null) &&
    Boolean(a.isParentBase) === Boolean(b.isParentBase) &&
    boxesEqual(a.bbox, b.bbox) &&
    cleanupEqual(a.cleanup, b.cleanup) &&
    motionEqual(a.motion, b.motion) &&
    maskRegionsEqual(a.selectionMask, b.selectionMask) &&
    maskRegionsEqual(a.erasedMask, b.erasedMask) &&
    maskRegionsEqual(a.restoredMask, b.restoredMask) &&
    maskRegionsEqual(a.inpaintMask, b.inpaintMask)
  );
}

function areSnapshotsEqual(a: StudioSnapshot, b: StudioSnapshot): boolean {
  if (a === b) return true;
  if (a.selectedLayerId !== b.selectedLayerId) return false;
  if (
    !maskRegionsEqual(
      a.activeSelectionMask ?? undefined,
      b.activeSelectionMask ?? undefined
    )
  ) {
    return false;
  }
  const ca = a.compConfig;
  const cb = b.compConfig;
  if (
    ca.width !== cb.width ||
    ca.height !== cb.height ||
    ca.fps !== cb.fps ||
    ca.durationInFrames !== cb.durationInFrames ||
    ca.backgroundType !== cb.backgroundType ||
    ca.customBgColor !== cb.customBgColor ||
    ca.staggerFrames !== cb.staggerFrames
  ) {
    return false;
  }
  if (a.layers.length !== b.layers.length) return false;
  for (let i = 0; i < a.layers.length; i++) {
    if (!layersEqual(a.layers[i], b.layers[i])) return false;
  }
  return true;
}

function getLayerMaskSet(
  layer: Pick<
    PersistedLayer,
    'isParentBase' | 'selectionMask' | 'erasedMask' | 'restoredMask' | 'inpaintMask'
  >
) {
  return {
    isParentBase: layer.isParentBase,
    selectionMask: layer.selectionMask,
    erasedMask: layer.erasedMask,
    restoredMask: layer.restoredMask,
    inpaintMask: layer.inpaintMask,
  };
}

const INITIAL_COMP_CONFIG: CompositionConfig = {
  width: 1672,
  height: 941,
  fps: 30,
  durationInFrames: 120,
  backgroundType: 'transparent',
  customBgColor: '#0D1017',
  staggerFrames: 6,
};

const visionSnapshotCache = new WeakMap<
  LoadedSourceCanvas,
  { dataUrl: string; width: number; height: number }
>();

function getVisionSnapshot(
  source: LoadedSourceCanvas,
  maxDim = 1024
): { dataUrl: string; width: number; height: number } {
  const cached = visionSnapshotCache.get(source);
  if (cached) return cached;
  const scale = Math.min(1, maxDim / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  let dataUrl: string;
  if (w === source.width && h === source.height) {
    dataUrl = source.canvas.toDataURL('image/png');
  } else {
    const tmp = document.createElement('canvas');
    tmp.width = w;
    tmp.height = h;
    const ctx = tmp.getContext('2d');
    if (!ctx) {
      dataUrl = source.canvas.toDataURL('image/png');
    } else {
      ctx.drawImage(source.canvas, 0, 0, w, h);
      dataUrl = tmp.toDataURL('image/png');
    }
  }
  const entry = { dataUrl, width: w, height: h };
  visionSnapshotCache.set(source, entry);
  return entry;
}

function createResizedDataUrl(source: LoadedSourceCanvas, maxDim = 1024): string {
  return getVisionSnapshot(source, maxDim).dataUrl;
}

function createSourceCropPngDataUrl(
  source: LoadedSourceCanvas,
  bbox: PixelBox,
  maxDim = 840
): { dataUrl: string; width: number; height: number } {
  const sx = Math.max(0, Math.min(source.width - 1, Math.round(bbox.x)));
  const sy = Math.max(0, Math.min(source.height - 1, Math.round(bbox.y)));
  const sw = Math.max(1, Math.min(source.width - sx, Math.round(bbox.width)));
  const sh = Math.max(1, Math.min(source.height - sy, Math.round(bbox.height)));
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));
  const tmp = document.createElement('canvas');
  tmp.width = dw;
  tmp.height = dh;
  const ctx = tmp.getContext('2d');
  if (!ctx) {
    return { dataUrl: source.canvas.toDataURL('image/png'), width: sw, height: sh };
  }
  ctx.drawImage(source.canvas, sx, sy, sw, sh, 0, 0, dw, dh);
  return { dataUrl: tmp.toDataURL('image/png'), width: dw, height: dh };
}

interface VisionLayerResponseItem {
  name: string;
  category: ExtractedLayer['category'];
  shape: ExtractedLayer['shape'];
  bbox: PixelBox;
  zIndex: number;
  preset: MotionConfig['preset'];
  confidence?: number;
  selectionMask?: LayerMaskRegion;
  isMultiColorObject?: boolean;
  punchInteriorHoles?: boolean;
  preserveEnclosedChildren?: boolean;
}

let layerCounter = 1;
function nextLayerId(): string {
  layerCounter += 1;
  return `layer-${Date.now()}-${layerCounter}`;
}

export default function App() {
  const [theme, setTheme] = useState<AppTheme>(() => {
    try {
      const saved = localStorage.getItem('layermotion:theme');
      return saved === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('layermotion:theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  const [workspaceMode, setWorkspaceMode] = useState<WorkspaceMode>('canvas');
  const [toolMode, setToolMode] = useState<CanvasToolMode>('smart-select');
  const [leftSidebarOpen, setLeftSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );
  const [rightSidebarOpen, setRightSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const handleChange = (e: MediaQueryListEvent) => {
      setLeftSidebarOpen(e.matches);
      setRightSidebarOpen(e.matches);
    };
    mq.addEventListener('change', handleChange);
    return () => mq.removeEventListener('change', handleChange);
  }, []);

  const [activeSampleId, setActiveSampleId] = useState<string>('google-stitch-thumbnail');
  const [scanFilter, setScanFilter] = useState<ScanFilterMode>('all');

  const [sourceAsset, setSourceAsset] = useState<SourceImageAsset | null>(null);
  const sourceAssetRef = useRef<SourceImageAsset | null>(null);
  sourceAssetRef.current = sourceAsset;
  const sourceCanvasRef = useRef<LoadedSourceCanvas | null>(null);
  const sourceBlobRef = useRef<Blob | undefined>(undefined);
  const sourceObjectUrlRef = useRef<string | null>(null);
  const [sourceLoadVersion, setSourceLoadVersion] = useState(0);

  const previewCacheRef = useRef<LayerPreviewCache>(new LayerPreviewCache(180));
  const lastPreviewByIdRef = useRef<Map<string, string>>(new Map());
  const draggingLayerIdRef = useRef<string | null>(null);
  const dragBaseSnapshotRef = useRef<StudioSnapshot | null>(null);
  const hasHydratedRef = useRef<boolean>(false);

  const [isProcessing, setIsProcessing] = useState(false);
  const [processingLabel, setProcessingLabel] = useState('Scanning layers...');
  const [isRefining, setIsRefining] = useState(false);
  const [refinementNote, setRefinementNote] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);

  const [isExportingMp4, setIsExportingMp4] = useState(false);
  const [isExportPaused, setIsExportPaused] = useState(false);
  const [isZippingExport, setIsZippingExport] = useState(false);
  const [mp4Progress, setMp4Progress] = useState(0);
  const [mp4Phase, setMp4Phase] = useState('');
  const [exportDetail, setExportDetail] = useState<ExportStageDetail | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const mp4AbortRef = useRef<AbortController | null>(null);
  const exportPauseRef = useRef<ExportPauseController | null>(null);

  const isExportActive = isExportingMp4 || isZippingExport;
  const isExportActiveRef = useRef(isExportActive);
  isExportActiveRef.current = isExportActive;

  // Workspace editing is locked only while export encoding is actively running (unlocked when paused)
  const isExportLocked = (isExportingMp4 && !isExportPaused) || isZippingExport;
  const isExportLockedRef = useRef(isExportLocked);
  isExportLockedRef.current = isExportLocked;

  const [codeTheme, setCodeTheme] = useState<MotionStyleTheme>('clean-ui');
  const [codeFormat, setCodeFormat] = useState<CodeOutputFormat>('remotion-tsx');
  const [aiGeneratedCode, setAiGeneratedCode] = useState<string | null>(null);
  const [isGeneratingAiCode, setIsGeneratingAiCode] = useState(false);
  const [selectedLayerIds, setSelectedLayerIds] = useState<string[]>([]);
  const [savedProjects, setSavedProjects] = useState<SavedProjectSummary[]>([]);
  const [brushSavedLayerName, setBrushSavedLayerName] = useState<string | null>(null);
  const [eraserUnsavedCount, setEraserUnsavedCount] = useState<number>(0);
  const [eraserSavedLayerName, setEraserSavedLayerName] = useState<string | null>(null);
  const eraserLastLayerNameRef = useRef<string | null>(null);
  const eraserBaseSnapshotRef = useRef<StudioSnapshot | null>(null);

  const handleHistoryJump = useCallback(() => {
    dragBaseSnapshotRef.current = null;
    draggingLayerIdRef.current = null;
    setBrushSavedLayerName(null);
    setEraserSavedLayerName(null);
    setRefinementNote(null);
    setInfoBanner(null);
  }, []);

  const {
    historyRef,
    present,
    canUndo,
    canRedo,
    commitSnapshot,
    previewSnapshot,
    resetStudioSnapshot: resetHistorySnapshot,
    replaceWithBasePush,
    handleUndo,
    handleRedo,
  } = useStudioHistory<StudioSnapshot>(
    {
      layers: [],
      selectedLayerId: null,
      compConfig: INITIAL_COMP_CONFIG,
      activeSelectionMask: null,
    },
    areSnapshotsEqual,
    handleHistoryJump,
    isExportLocked
  );

  const resetStudioSnapshot = useCallback(
    (nextSnap: StudioSnapshot) => {
      dragBaseSnapshotRef.current = null;
      draggingLayerIdRef.current = null;
      resetHistorySnapshot(nextSnap);
    },
    [resetHistorySnapshot]
  );

  const setSelectedLayerId = useCallback(
    (id: string | null) => {
      previewSnapshot((curr) =>
        curr.selectedLayerId === id ? curr : { ...curr, selectedLayerId: id }
      );
      setSelectedLayerIds(id ? [id] : []);
    },
    [previewSnapshot]
  );

  const persistedLayers = present.layers;
  const selectedLayerId = present.selectedLayerId;
  const compConfig = present.compConfig;
  const activeSelectionMask = present.activeSelectionMask;

  useEffect(() => {
    const validSet = new Set(persistedLayers.map((l) => l.id));
    setSelectedLayerIds((prev) => {
      const filtered = prev.filter((id) => validSet.has(id));
      if (selectedLayerId && validSet.has(selectedLayerId) && !filtered.includes(selectedLayerId)) {
        return filtered.length <= 1 ? [selectedLayerId] : [selectedLayerId, ...filtered];
      }
      if (!selectedLayerId && filtered.length > 0 && filtered.length === prev.length) {
        return filtered;
      }
      if (
        filtered.length === prev.length &&
        filtered.every((v, idx) => v === prev[idx])
      ) {
        return prev;
      }
      return filtered;
    });
  }, [persistedLayers, selectedLayerId]);

  const handleSelectLayer = useCallback(
    (id: string, additive = false) => {
      if (!additive) {
        setSelectedLayerId(id);
        setRefinementNote(null);
        return;
      }
      setSelectedLayerIds((prev) => {
        const base = prev.length > 0 ? prev : selectedLayerId ? [selectedLayerId] : [];
        const exists = base.includes(id);
        const next = exists ? base.filter((x) => x !== id) : [...base, id];
        if (next.length === 0) return base;
        const nextPrimary = exists
          ? selectedLayerId === id
            ? next[next.length - 1]
            : selectedLayerId
          : id;
        previewSnapshot((curr) =>
          curr.selectedLayerId === nextPrimary
            ? curr
            : { ...curr, selectedLayerId: nextPrimary }
        );
        return next;
      });
      setRefinementNote(null);
    },
    [previewSnapshot, selectedLayerId, setSelectedLayerId]
  );

  // Derive render-ready layers with memoized ObjectURL previews (zero Base64 PNG strings stored in Undo history)
  const layers: ExtractedLayer[] = useMemo(() => {
    const loaded = sourceCanvasRef.current;
    const sourceKey = sourceAsset?.id ?? '';
    const nextMap = new Map<string, string>();
    const hydrated = persistedLayers.map((layer) => {
      let previewDataUrl: string | undefined;
      if (loaded) {
        if (draggingLayerIdRef.current === layer.id) {
          previewDataUrl = lastPreviewByIdRef.current.get(layer.id);
        }
        if (!previewDataUrl) {
          previewDataUrl = previewCacheRef.current.getOrRender(
            sourceKey,
            loaded,
            layer
          );
        }
      }
      if (previewDataUrl) {
        nextMap.set(layer.id, previewDataUrl);
      }
      return {
        ...layer,
        previewDataUrl,
      };
    });
    lastPreviewByIdRef.current = nextMap;
    return hydrated;
  }, [persistedLayers, sourceAsset?.id, sourceLoadVersion]);

  const layersRef = useRef<ExtractedLayer[]>(layers);
  layersRef.current = layers;

  const [aiEnabled, setAiEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('layermotion:ai-enabled');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const aiAbortRef = useRef<AbortController | null>(null);

  const buildLayerFromSpec = useCallback(
    (
      loaded: LoadedSourceCanvas,
      spec: {
        name: string;
        category: ExtractedLayer['category'];
        shape: ExtractedLayer['shape'];
        bbox: PixelBox;
        zIndex: number;
        preset: MotionConfig['preset'];
        sourceMethod: ExtractedLayer['sourceMethod'];
        cleanup?: Partial<CleanupOptions>;
        confidence?: number;
        parentLayerId?: string | null;
        isParentBase?: boolean;
        selectionMask?: LayerMaskRegion;
        erasedMask?: LayerMaskRegion;
        restoredMask?: LayerMaskRegion;
        inpaintMask?: LayerMaskRegion;
      },
      startFrame: number
    ): PersistedLayer => {
      const cleanup: CleanupOptions = {
        tolerance: spec.cleanup?.tolerance ?? 24,
        edgeFeather: spec.cleanup?.edgeFeather ?? 1,
        maskExpand: spec.cleanup?.maskExpand ?? 0,
        erasedFeather: spec.cleanup?.erasedFeather ?? (spec.erasedMask ? 1 : undefined),
        punchInteriorHoles: spec.cleanup?.punchInteriorHoles ?? false,
        preserveEnclosedChildren: spec.cleanup?.preserveEnclosedChildren ?? true,
        defringe: spec.cleanup?.defringe ?? true,
        seedPoint: spec.cleanup?.seedPoint,
        bgColor: loaded.bgColor,
        useLocalCropBg: spec.cleanup?.useLocalCropBg,
        preserveMultiColorObject: spec.cleanup?.preserveMultiColorObject,
        openCvGrabCut: spec.cleanup?.openCvGrabCut,
        openCvAdaptiveMatte: spec.cleanup?.openCvAdaptiveMatte ?? true,
      };

      return {
        id: nextLayerId(),
        name: spec.name,
        category: spec.category,
        shape: spec.shape,
        bbox: spec.bbox,
        zIndex: spec.zIndex,
        visible: true,
        locked: false,
        confidence: spec.confidence ?? 0.94,
        sourceMethod: spec.sourceMethod,
        parentLayerId: spec.parentLayerId ?? null,
        isParentBase: spec.isParentBase,
        selectionMask: spec.selectionMask,
        erasedMask: spec.erasedMask,
        restoredMask: spec.restoredMask,
        inpaintMask: spec.inpaintMask,
        cleanup,
        motion: {
          preset: spec.preset,
          startFrame,
          durationFrames: 30,
          damping: 14,
          stiffness: 135,
          distancePx: 64,
          rotationDeg: -18,
          loopEffect: 'none',
          loopIntensity: 1,
          exitEffect: 'none',
        },
      };
    },
    []
  );

  const handleStopAi = useCallback(() => {
    if (aiAbortRef.current) {
      aiAbortRef.current.abort();
      aiAbortRef.current = null;
    }
    setIsProcessing(false);
    setIsRefining(false);
    setIsGeneratingAiCode(false);
    setInfoBanner('AI processing stopped.');
  }, []);

  const handleToggleAi = useCallback((enabled: boolean) => {
    setAiEnabled(enabled);
    try {
      localStorage.setItem('layermotion:ai-enabled', String(enabled));
    } catch {
      // ignore storage errors
    }
    if (!enabled) {
      if (aiAbortRef.current) {
        aiAbortRef.current.abort();
        aiAbortRef.current = null;
      }
      setIsProcessing(false);
      setIsRefining(false);
      setInfoBanner('AI Assist turned Off — local scanning, cleanup, and MP4 export remain active.');
    } else {
      setInfoBanner(null);
    }
  }, []);

  const loadSourceUrl = useCallback(
    async (
      url: string,
      name: string,
      sampleId: string,
      presetId?: string,
      sourceBlob?: Blob
    ) => {
      setIsProcessing(true);
      setProcessingLabel('Loading source graphic...');
      setErrorBanner(null);
      setInfoBanner(null);
      setRefinementNote(null);
      setAiGeneratedCode(null);

      try {
        const loaded = await loadImageToCanvas(url);
        if (sourceObjectUrlRef.current && sourceObjectUrlRef.current !== url) {
          URL.revokeObjectURL(sourceObjectUrlRef.current);
          sourceObjectUrlRef.current = null;
        }
        sourceObjectUrlRef.current = url.startsWith('blob:') ? url : null;
        sourceBlobRef.current = sourceBlob;
        sourceCanvasRef.current = loaded;
        previewCacheRef.current.clear();
        lastPreviewByIdRef.current.clear();

        setSourceAsset({
          id: sampleId,
          name,
          url,
          width: loaded.width,
          height: loaded.height,
        });
        setSourceLoadVersion((v) => v + 1);

        // Pre-sync source buffer in background worker without blocking initial exports
        void segmentationWorkerClient.ensureSourceSynced(sampleId, loaded, false);

        const nextConfig: CompositionConfig = {
          ...historyRef.current.present.compConfig,
          width: loaded.width,
          height: loaded.height,
        };

        const sample = SAMPLE_SCENES.find((s) => s.id === presetId);
        if (sample) {
          const presetStagger = sample.defaultLayers.length >= 10 ? 3 : 6;
          let workingPresetLayers: PersistedLayer[] = [];
          for (let idx = 0; idx < sample.defaultLayers.length; idx++) {
            const def = sample.defaultLayers[idx];
            const bbox = normalizedBoxToPixelBox(def.box, loaded.width, loaded.height);
            const seedPoint = def.seedPointNorm
              ? {
                  x: Math.max(
                    0,
                    Math.min(
                      bbox.width - 1,
                      Math.round((def.seedPointNorm.x / 1000) * loaded.width) - bbox.x
                    )
                  ),
                  y: Math.max(
                    0,
                    Math.min(
                      bbox.height - 1,
                      Math.round((def.seedPointNorm.y / 1000) * loaded.height) - bbox.y
                    )
                  ),
                }
              : undefined;
            const erasedMask = computeBoxExternalIntruderMask(loaded, bbox, seedPoint);

            const created = buildLayerFromSpec(
              loaded,
              {
                name: def.name,
                category: def.category,
                shape: def.shape,
                bbox,
                zIndex: def.zIndex,
                preset: def.preset,
                sourceMethod: 'ai-scan',
                erasedMask,
                cleanup: {
                  tolerance: def.tolerance ?? 24,
                  punchInteriorHoles: def.punchInteriorHoles,
                  preserveEnclosedChildren: def.preserveEnclosedChildren,
                  preserveMultiColorObject:
                    def.preserveMultiColorObject ?? def.category === 'object',
                  useLocalCropBg: def.useLocalCropBg,
                  seedPoint,
                },
              },
              idx * presetStagger
            );
            workingPresetLayers.push(created);
          }
          resetStudioSnapshot({
            layers: workingPresetLayers,
            selectedLayerId: workingPresetLayers[workingPresetLayers.length - 1]?.id ?? null,
            compConfig: nextConfig,
            activeSelectionMask: null,
          });
        } else {
          // Run Free Local Vision (OpenCV 5 + DETR + SlimSAM) auto-scan on custom uploaded images
          setProcessingLabel('Scanning UI elements, shapes & objects (OpenCV 5 + SAM)...');
          let scannedFromVision = false;
          let workingScanned: PersistedLayer[] = [];

          try {
            const snap = getVisionSnapshot(loaded, 1024);
            const res = await fetch('/api/vision/scan-layers', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ imageDataUrl: snap.dataUrl, filterMode: 'all' }),
            });
            if (res.ok) {
              const payload = (await res.json()) as {
                width?: number;
                height?: number;
                layers?: VisionLayerResponseItem[];
              };
              const vW = payload.width ?? snap.width;
              const vH = payload.height ?? snap.height;
              const items = [...(payload.layers ?? [])].sort(
                (a, b) => b.bbox.width * b.bbox.height - a.bbox.width * a.bbox.height
              );
              if (items.length > 0) {
                scannedFromVision = true;
                for (let idx = 0; idx < items.length; idx++) {
                  const item = items[idx];
                  const rescaled = scaleVisionBoxAndMask(
                    item.bbox,
                    item.selectionMask,
                    vW,
                    vH,
                    loaded.width,
                    loaded.height
                  );
                  const bbox = rescaled.bbox;
                  if (findDuplicateCroppedLayer(bbox, workingScanned as ExtractedLayer[])) {
                    continue;
                  }
                  const enclosingParent = findEnclosingParentLayer(bbox, workingScanned);
                  const isObj =
                    item.category === 'object' || Boolean(item.isMultiColorObject);
                  const erasedMask = rescaled.selectionMask
                    ? undefined
                    : computeBoxExternalIntruderMask(loaded, bbox);
                  const created = buildLayerFromSpec(
                    loaded,
                    {
                      name: item.name,
                      category: item.category,
                      shape: item.shape,
                      bbox,
                      zIndex: idx + 1,
                      preset: item.preset,
                      sourceMethod: 'ai-scan',
                      confidence: item.confidence ?? 0.94,
                      parentLayerId: enclosingParent?.id ?? null,
                      selectionMask: rescaled.selectionMask,
                      erasedMask,
                      cleanup: {
                        punchInteriorHoles: item.punchInteriorHoles ?? false,
                        preserveEnclosedChildren: item.preserveEnclosedChildren ?? true,
                        preserveMultiColorObject: isObj,
                      },
                    },
                    idx * 6
                  );
                  const { updatedExisting, finalLayer } =
                    applyOuterLayerExclusionAndHierarchy(
                      loaded,
                      workingScanned,
                      created,
                      enclosingParent
                    );
                  workingScanned = [...updatedExisting, finalLayer];
                }
              }
            }
          } catch {
            // Fall through to local worker scan if server route unavailable
          }

          if (!scannedFromVision) {
            const detected = await segmentationWorkerClient.scanShapes(sampleId, loaded, 38);
            for (let idx = 0; idx < detected.length; idx++) {
              const reg = detected[idx];
              const isObj = reg.category === 'object' || Boolean(reg.isMultiColorObject);
              const enclosingParent = findEnclosingParentLayer(reg.bbox, workingScanned);
              const baseLabel =
                reg.label ??
                (isObj
                  ? `Object (${reg.shape})`
                  : `${reg.shape.charAt(0).toUpperCase() + reg.shape.slice(1)} Layer`);
              const created = buildLayerFromSpec(
                loaded,
                {
                  name: `${baseLabel} ${idx + 1}`,
                  category: reg.category,
                  shape: reg.shape,
                  bbox: reg.bbox,
                  zIndex: idx + 1,
                  preset:
                    reg.shape === 'circle' || reg.shape === 'pill'
                      ? 'pop-spring'
                      : isObj
                      ? 'scale-fade'
                      : 'slide-up',
                  sourceMethod: 'shape-scan',
                  parentLayerId: enclosingParent?.id ?? null,
                  erasedMask: reg.erasedMask,
                  cleanup: {
                    seedPoint: reg.seedPoint,
                    punchInteriorHoles: false,
                    preserveEnclosedChildren: true,
                    preserveMultiColorObject: isObj,
                  },
                },
                idx * 6
              );
              const { updatedExisting, finalLayer } = applyOuterLayerExclusionAndHierarchy(
                loaded,
                workingScanned,
                created,
                enclosingParent
              );
              workingScanned = [...updatedExisting, finalLayer];
            }
          }

          resetStudioSnapshot({
            layers: workingScanned,
            selectedLayerId: workingScanned[0]?.id ?? null,
            compConfig: nextConfig,
            activeSelectionMask: null,
          });
        }
      } catch (err) {
        setErrorBanner(
          err instanceof Error ? err.message : 'Unable to load source image.'
        );
      } finally {
        setIsProcessing(false);
      }
    },
    [buildLayerFromSpec, resetStudioSnapshot]
  );

  // Load saved project summaries & hydrate active workspace from IndexedDB on mount
  useEffect(() => {
    void listSavedProjectsFromIdb().then(setSavedProjects).catch(() => {});

    let cancelled = false;
    (async () => {
      const saved = await loadWorkspaceFromIdb();
      if (cancelled) return;

      if (saved && (saved.sourceBlob || saved.sourceUrl)) {
        try {
          const loadUrl = saved.sourceBlob
            ? URL.createObjectURL(saved.sourceBlob)
            : saved.sourceUrl!;
          const loaded = await loadImageToCanvas(loadUrl);
          if (cancelled) {
            if (saved.sourceBlob) URL.revokeObjectURL(loadUrl);
            return;
          }

          if (sourceObjectUrlRef.current) {
            URL.revokeObjectURL(sourceObjectUrlRef.current);
          }
          sourceObjectUrlRef.current = loadUrl.startsWith('blob:') ? loadUrl : null;
          sourceBlobRef.current = saved.sourceBlob;
          sourceCanvasRef.current = loaded;
          previewCacheRef.current.clear();
          lastPreviewByIdRef.current.clear();

          setActiveSampleId(saved.activeSampleId);
          setCodeTheme(saved.codeTheme);
          setCodeFormat(saved.codeFormat);
          setSourceAsset({
            id: saved.activeSampleId,
            name: saved.sourceName,
            url: loadUrl,
            width: loaded.width,
            height: loaded.height,
          });
          setSourceLoadVersion((v) => v + 1);
          void segmentationWorkerClient.ensureSourceSynced(
            saved.activeSampleId,
            loaded,
            false
          );

          resetStudioSnapshot({
            layers: saved.layers,
            selectedLayerId: saved.selectedLayerId,
            compConfig: saved.compConfig,
            activeSelectionMask: saved.activeSelectionMask,
          });
          hasHydratedRef.current = true;
          return;
        } catch {
          // Fall through to clean default source if saved blob failed to load
        }
      }

      await loadSourceUrl(
        DEFAULT_STITCH_ASSET_URL,
        'Google Stitch — Build UI with AI',
        'google-stitch-thumbnail',
        'google-stitch-thumbnail'
      );
      if (!cancelled) {
        hasHydratedRef.current = true;
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loadSourceUrl, resetStudioSnapshot]);

  // Auto-save active workspace (source Blob + semantic layer/mask state) to IndexedDB
  useEffect(() => {
    if (!hasHydratedRef.current || !sourceAsset) return;

    const buildRecord = () =>
      serializeWorkspaceRecord({
        activeSampleId,
        sourceName: sourceAsset.name,
        sourceWidth: sourceAsset.width,
        sourceHeight: sourceAsset.height,
        sourceUrl: sourceAsset.url.startsWith('blob:') ? undefined : sourceAsset.url,
        sourceBlob: sourceBlobRef.current,
        layers: present.layers,
        selectedLayerId: present.selectedLayerId,
        compConfig: present.compConfig,
        activeSelectionMask: present.activeSelectionMask,
        codeTheme,
        codeFormat,
      });

    const timer = window.setTimeout(() => {
      void saveWorkspaceToIdb(buildRecord());
    }, 350);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void saveWorkspaceToIdb(buildRecord());
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [activeSampleId, sourceAsset, present, codeTheme, codeFormat]);

  const flushWorkspaceSave = useCallback(
    async (snapOverride?: StudioSnapshot) => {
      const asset = sourceAssetRef.current;
      if (!asset) return;
      const snap = snapOverride ?? historyRef.current.present;
      const record = serializeWorkspaceRecord({
        activeSampleId,
        sourceName: asset.name,
        sourceWidth: asset.width,
        sourceHeight: asset.height,
        sourceUrl: asset.url.startsWith('blob:') ? undefined : asset.url,
        sourceBlob: sourceBlobRef.current,
        layers: snap.layers,
        selectedLayerId: snap.selectedLayerId,
        compConfig: snap.compConfig,
        activeSelectionMask: snap.activeSelectionMask,
        codeTheme,
        codeFormat,
      });
      await saveWorkspaceToIdb(record);
    },
    [activeSampleId, codeFormat, codeTheme, historyRef]
  );

  const handleResetDefaultSource = () => {
    setActiveSampleId('google-stitch-thumbnail');
    void clearWorkspaceFromIdb();
    void loadSourceUrl(
      DEFAULT_STITCH_ASSET_URL,
      'Google Stitch — Build UI with AI',
      'google-stitch-thumbnail',
      'google-stitch-thumbnail'
    );
  };

  const handleUploadFile = (file: File) => {
    const objectUrl = URL.createObjectURL(file);
    const sampleId = `upload-${Date.now()}`;
    setActiveSampleId(sampleId);
    void loadSourceUrl(objectUrl, file.name, sampleId, undefined, file);
  };

  const handleQuickShapeScan = async () => {
    const loaded = sourceCanvasRef.current;
    const asset = sourceAssetRef.current;
    if (!loaded || !asset) return;
    setErrorBanner(null);
    setInfoBanner(null);

    const current = historyRef.current.present.layers;
    let workingLayers: PersistedLayer[] = [...current];
    let maxZ = workingLayers.reduce((m, l) => Math.max(m, l.zIndex), 0);
    const createdIds: string[] = [];
    let firstExisting: PersistedLayer | null = null;
    let skipped = 0;

    // Try fast OpenCV 5 Shape, Corner Radius, Star, Triangle & UI scan first
    let usedOpenCvServer = false;
    try {
      const snap = getVisionSnapshot(loaded, 1024);
      const res = await fetch('/api/vision/scan-shapes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: snap.dataUrl, filterMode: scanFilter }),
      });
      if (res.ok && sourceAssetRef.current?.id === asset.id) {
        const payload = (await res.json()) as {
          width?: number;
          height?: number;
          layers?: VisionLayerResponseItem[];
        };
        const items = [...(payload.layers ?? [])].sort(
          (a, b) => b.bbox.width * b.bbox.height - a.bbox.width * a.bbox.height
        );
        if (items.length > 0) {
          usedOpenCvServer = true;
          const vW = payload.width ?? snap.width;
          const vH = payload.height ?? snap.height;

          for (const item of items) {
            const rescaled = scaleVisionBoxAndMask(
              item.bbox,
              item.selectionMask,
              vW,
              vH,
              loaded.width,
              loaded.height
            );
            const bbox = rescaled.bbox;
            const dup = findDuplicateCroppedLayer(bbox, workingLayers as ExtractedLayer[]);
            if (dup) {
              skipped += 1;
              if (!firstExisting) firstExisting = dup;
              continue;
            }

            maxZ += 1;
            const idx = workingLayers.length;
            const isObj = item.category === 'object' || Boolean(item.isMultiColorObject);
            const enclosingParent = findEnclosingParentLayer(bbox, workingLayers);
            const erasedMask = rescaled.selectionMask
              ? undefined
              : computeBoxExternalIntruderMask(loaded, bbox);

            const created = buildLayerFromSpec(
              loaded,
              {
                name: item.name,
                category: item.category,
                shape: item.shape,
                bbox,
                zIndex: maxZ,
                preset: item.preset,
                sourceMethod: 'shape-scan',
                confidence: item.confidence ?? 0.92,
                parentLayerId: enclosingParent?.id ?? null,
                selectionMask: rescaled.selectionMask,
                erasedMask,
                cleanup: {
                  punchInteriorHoles: item.punchInteriorHoles ?? false,
                  preserveEnclosedChildren: item.preserveEnclosedChildren ?? true,
                  preserveMultiColorObject: isObj,
                },
              },
              idx * compConfig.staggerFrames
            );
            const { updatedExisting, finalLayer } = applyOuterLayerExclusionAndHierarchy(
              loaded,
              workingLayers,
              created,
              enclosingParent
            );
            workingLayers = [...updatedExisting, finalLayer];
            createdIds.push(finalLayer.id);
          }
        }
      }
    } catch {
      // Fall back to worker scanShapes if server route is unavailable
    }

    if (!usedOpenCvServer) {
      const detected: DetectedRegion[] = await segmentationWorkerClient.scanShapes(
        asset.id,
        loaded,
        38
      );
      if (sourceAssetRef.current?.id !== asset.id) return;

      const filtered =
        scanFilter === 'all'
          ? detected
          : detected.filter((r) => r.category === scanFilter);

      for (const reg of filtered) {
        const dup = findDuplicateCroppedLayer(reg.bbox, workingLayers as ExtractedLayer[]);
        if (dup) {
          skipped += 1;
          if (!firstExisting) firstExisting = dup;
          continue;
        }

        maxZ += 1;
        const idx = workingLayers.length;
        const isObj = reg.category === 'object' || Boolean(reg.isMultiColorObject);
        const enclosingParent = findEnclosingParentLayer(reg.bbox, workingLayers);
        const baseLabel =
          reg.label ??
          (isObj
            ? `Object (${reg.shape})`
            : `${reg.shape.charAt(0).toUpperCase() + reg.shape.slice(1)}`);
        const created = buildLayerFromSpec(
          loaded,
          {
            name: `${baseLabel} ${idx + 1}`,
            category: reg.category,
            shape: reg.shape,
            bbox: reg.bbox,
            zIndex: maxZ,
            preset:
              reg.shape === 'circle' ||
              reg.shape === 'pill' ||
              reg.shape === 'star' ||
              reg.shape === 'triangle'
                ? 'pop-spring'
                : isObj
                ? 'scale-fade'
                : 'slide-up',
            sourceMethod: 'shape-scan',
            parentLayerId: enclosingParent?.id ?? null,
            erasedMask: reg.erasedMask,
            cleanup: {
              seedPoint: reg.seedPoint,
              punchInteriorHoles: false,
              preserveEnclosedChildren: true,
              preserveMultiColorObject: isObj,
            },
          },
          idx * compConfig.staggerFrames
        );
        const { updatedExisting, finalLayer } = applyOuterLayerExclusionAndHierarchy(
          loaded,
          workingLayers,
          created,
          enclosingParent
        );
        workingLayers = [...updatedExisting, finalLayer];
        createdIds.push(finalLayer.id);
      }
    }

    if (createdIds.length === 0) {
      if (firstExisting) setSelectedLayerId(firstExisting.id);
      setInfoBanner(
        'All detected elements are already cropped. Use Clear on Separated Layers to re-scan from scratch.'
      );
      return;
    }

    commitSnapshot((curr) => ({
      ...curr,
      layers: workingLayers,
      selectedLayerId: createdIds[0],
    }));
    if (skipped > 0) {
      setInfoBanner(
        `Added ${createdIds.length} new layer(s); skipped ${skipped} already-cropped element(s).`
      );
    }
  };

  const handleAiAutoScan = async () => {
    const loaded = sourceCanvasRef.current;
    if (!loaded) return;

    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;

    setIsProcessing(true);
    setProcessingLabel('Auto-scanning UI, shapes & objects (OpenCV 5 + DETR + SlimSAM)...');
    setErrorBanner(null);
    setInfoBanner(null);

    try {
      const snap = getVisionSnapshot(loaded, 1024);
      const res = await fetch('/api/vision/scan-layers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: snap.dataUrl, filterMode: scanFilter }),
        signal: controller.signal,
      });

      const payload = (await res.json()) as {
        error?: string;
        width?: number;
        height?: number;
        layers?: VisionLayerResponseItem[];
        engineSummary?: string;
      };

      if (!res.ok) {
        throw new Error(payload.error || 'Vision layer scan failed.');
      }

      const visionItems = payload.layers ?? [];
      if (visionItems.length === 0) {
        await handleQuickShapeScan();
        return;
      }

      const vW = payload.width ?? snap.width;
      const vH = payload.height ?? snap.height;

      const current = historyRef.current.present.layers;
      let workingLayers: PersistedLayer[] = [...current];
      let maxZ = workingLayers.reduce((m, l) => Math.max(m, l.zIndex), 0);
      const createdIds: string[] = [];
      let firstExisting: PersistedLayer | null = null;
      let skipped = 0;

      const sortedItems = [...visionItems].sort(
        (a, b) => b.bbox.width * b.bbox.height - a.bbox.width * a.bbox.height
      );

      for (const item of sortedItems) {
        const rescaled = scaleVisionBoxAndMask(
          item.bbox,
          item.selectionMask,
          vW,
          vH,
          loaded.width,
          loaded.height
        );
        const bbox = rescaled.bbox;

        const dup = findDuplicateCroppedLayer(bbox, workingLayers as ExtractedLayer[]);
        if (dup) {
          skipped += 1;
          if (!firstExisting) firstExisting = dup;
          continue;
        }

        maxZ += 1;
        const idx = workingLayers.length;
        const enclosingParent = findEnclosingParentLayer(bbox, workingLayers);
        const erasedMask = rescaled.selectionMask
          ? undefined
          : computeBoxExternalIntruderMask(loaded, bbox);
        const isObj = item.category === 'object' || Boolean(item.isMultiColorObject);

        const created = buildLayerFromSpec(
          loaded,
          {
            name: item.name,
            category: item.category,
            shape: item.shape,
            bbox,
            zIndex: current.length === 0 ? item.zIndex || idx + 1 : maxZ,
            preset: item.preset,
            sourceMethod: 'ai-scan',
            confidence: item.confidence ?? 0.94,
            parentLayerId: enclosingParent?.id ?? null,
            selectionMask: rescaled.selectionMask,
            erasedMask,
            cleanup: {
              punchInteriorHoles: item.punchInteriorHoles ?? false,
              preserveEnclosedChildren: item.preserveEnclosedChildren ?? true,
              preserveMultiColorObject: isObj,
            },
          },
          idx * compConfig.staggerFrames
        );
        const { updatedExisting, finalLayer } = applyOuterLayerExclusionAndHierarchy(
          loaded,
          workingLayers,
          created,
          enclosingParent
        );
        workingLayers = [...updatedExisting, finalLayer];
        createdIds.push(finalLayer.id);
      }

      if (createdIds.length === 0) {
        if (firstExisting) setSelectedLayerId(firstExisting.id);
        setInfoBanner(
          'All detected elements are already cropped. Use Clear on Separated Layers to re-scan.'
        );
        return;
      }

      commitSnapshot((curr) => ({
        ...curr,
        layers: workingLayers,
        selectedLayerId: createdIds[0],
      }));
      if (skipped > 0) {
        setInfoBanner(
          `Added ${createdIds.length} new layer(s) (${payload.engineSummary ?? 'OpenCV + SAM'}); skipped ${skipped} already-cropped element(s).`
        );
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      await handleQuickShapeScan();
      setInfoBanner(
        'Switched to browser-local shape scan fallback (server vision unavailable).'
      );
    } finally {
      if (aiAbortRef.current === controller) {
        aiAbortRef.current = null;
      }
      setIsProcessing(false);
    }
  };

  const findEnclosingParentLayer = (
    childBox: PixelBox,
    existingLayers: PersistedLayer[],
    excludeId?: string
  ): PersistedLayer | null => {
    const childArea = Math.max(1, childBox.width * childBox.height);
    const margin = 8;
    let best: PersistedLayer | null = null;
    let bestArea = Infinity;
    for (const candidate of existingLayers) {
      if (
        candidate.id === excludeId ||
        candidate.isParentBase ||
        !candidate.visible ||
        candidate.category === 'object'
      ) {
        continue;
      }
      const candArea = candidate.bbox.width * candidate.bbox.height;
      if (candArea < childArea * 1.35) continue;
      if (
        childBox.x < candidate.bbox.x - margin ||
        childBox.y < candidate.bbox.y - margin ||
        childBox.x + childBox.width > candidate.bbox.x + candidate.bbox.width + margin ||
        childBox.y + childBox.height > candidate.bbox.y + candidate.bbox.height + margin
      ) {
        continue;
      }
      const ix1 = Math.max(childBox.x, candidate.bbox.x);
      const iy1 = Math.max(childBox.y, candidate.bbox.y);
      const ix2 = Math.min(childBox.x + childBox.width, candidate.bbox.x + candidate.bbox.width);
      const iy2 = Math.min(childBox.y + childBox.height, candidate.bbox.y + candidate.bbox.height);
      if (ix2 <= ix1 || iy2 <= iy1) continue;
      const interArea = (ix2 - ix1) * (iy2 - iy1);
      if (interArea >= childArea * 0.8 && candArea < bestArea) {
        best = candidate;
        bestArea = candArea;
      }
    }
    return best;
  };

  const carveChildFromParentLayer = (
    loaded: LoadedSourceCanvas,
    existingLayers: PersistedLayer[],
    childLayer: PersistedLayer,
    parentId: string
  ): PersistedLayer[] => {
    const { rgba, width, height } = renderLayerRgbaBuffer(
      loaded,
      childLayer.bbox,
      childLayer.cleanup,
      getLayerMaskSet(childLayer)
    );
    const opaqueSubMask = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) {
      if (rgba[i * 4 + 3] > 8) opaqueSubMask[i] = 1;
    }
    const childRegion = createMaskRegionFromSubMask(opaqueSubMask, childLayer.bbox);
    if (!childRegion) return existingLayers;

    return existingLayers.map((layer) => {
      if (layer.id !== parentId) return layer;
      const nextErased = mergeMaskRegions(layer.erasedMask, childRegion, 'union');
      const nextRestored = mergeMaskRegions(layer.restoredMask, childRegion, 'subtract');
      return {
        ...layer,
        erasedMask: nextErased,
        restoredMask: nextRestored,
      };
    });
  };

  const applyOuterLayerExclusionAndHierarchy = (
    loaded: LoadedSourceCanvas,
    existingLayers: PersistedLayer[],
    createdLayer: PersistedLayer,
    enclosingParent: PersistedLayer | null
  ): {
    updatedExisting: PersistedLayer[];
    finalLayer: PersistedLayer;
    excludedCount: number;
  } => {
    let updatedExisting = existingLayers;
    let finalLayer = createdLayer;

    const excludeSet = new Set<string>([createdLayer.id]);
    if (enclosingParent) excludeSet.add(enclosingParent.id);

    const enclosedChildren =
      createdLayer.category === 'object'
        ? []
        : findEnclosedChildLayers(
            createdLayer.bbox,
            updatedExisting as ExtractedLayer[],
            excludeSet
          );

    if (enclosedChildren.length > 0) {
      let excludedUnionRegion: LayerMaskRegion | undefined;
      for (const child of enclosedChildren) {
        const childOpaque = computeLayerOpaqueMaskRegion(loaded, child);
        if (childOpaque) {
          excludedUnionRegion = mergeMaskRegions(excludedUnionRegion, childOpaque, 'union');
        }
      }

      if (excludedUnionRegion) {
        const nextErased = mergeMaskRegions(finalLayer.erasedMask, excludedUnionRegion, 'union');
        const nextRestored = mergeMaskRegions(
          finalLayer.restoredMask,
          excludedUnionRegion,
          'subtract'
        );
        finalLayer = {
          ...finalLayer,
          erasedMask: nextErased,
          restoredMask: nextRestored,
        };
      }

      const enclosedIds = new Set(enclosedChildren.map((c) => c.id));
      const zPlan = computeInsertZOrderForOuterLayer(
        updatedExisting as ExtractedLayer[],
        enclosedChildren,
        enclosingParent as ExtractedLayer | null
      );
      if (zPlan) {
        finalLayer = { ...finalLayer, zIndex: zPlan.outerZIndex };
      }

      updatedExisting = updatedExisting.map((layer) => {
        let nextZ = layer.zIndex;
        if (zPlan && !layer.isParentBase && layer.zIndex >= zPlan.zShiftThreshold) {
          nextZ = layer.zIndex + 1;
        }
        let nextParentId = layer.parentLayerId;
        if (
          enclosedIds.has(layer.id) &&
          (!layer.parentLayerId ||
            (enclosingParent && layer.parentLayerId === enclosingParent.id) ||
            !enclosedIds.has(layer.parentLayerId))
        ) {
          nextParentId = finalLayer.id;
        }
        if (nextZ !== layer.zIndex || nextParentId !== layer.parentLayerId) {
          return { ...layer, zIndex: nextZ, parentLayerId: nextParentId };
        }
        return layer;
      });
    }

    if (enclosingParent) {
      updatedExisting = carveChildFromParentLayer(
        loaded,
        updatedExisting,
        finalLayer,
        enclosingParent.id
      );
    }

    return {
      updatedExisting,
      finalLayer,
      excludedCount: enclosedChildren.length,
    };
  };

  const handleSmartSelectClick = async (pxX: number, pxY: number) => {
    const loaded = sourceCanvasRef.current;
    if (!loaded) return;
    setErrorBanner(null);
    setInfoBanner(null);

    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;

    // Delay loading overlay briefly so cached SlimSAM decodes (~400ms) feel instantaneous
    const slowTimer = window.setTimeout(() => {
      setProcessingLabel('Smart selecting object with SlimSAM + OpenCV...');
      setIsProcessing(true);
    }, 550);

    try {
      const snap = getVisionSnapshot(loaded, 1024);
      const xNorm = (pxX / loaded.width) * 1000;
      const yNorm = (pxY / loaded.height) * 1000;

      const res = await fetch('/api/vision/smart-select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: snap.dataUrl, xNorm, yNorm }),
        signal: controller.signal,
      });

      if (res.ok) {
        const data = (await res.json()) as { selection?: VisionLayerResponseItem | null };
        const sel = data.selection;
        if (sel) {
          const rescaled = scaleVisionBoxAndMask(
            sel.bbox,
            sel.selectionMask,
            snap.width,
            snap.height,
            loaded.width,
            loaded.height
          );
          const current = layersRef.current;
          const dup = findDuplicateCroppedLayer(rescaled.bbox, current);
          if (dup) {
            setSelectedLayerId(dup.id);
            setRefinementNote(null);
            setInfoBanner(
              `Already cropped: selected existing "${dup.name}" layer (duplicate crop prevented).`
            );
            return;
          }

          const maxZ = current.reduce((m, l) => Math.max(m, l.zIndex), 0);
          const isObj = sel.category === 'object' || Boolean(sel.isMultiColorObject);
          const enclosingParent = findEnclosingParentLayer(rescaled.bbox, current);
          const smartLayer = buildLayerFromSpec(
            loaded,
            {
              name: sel.name,
              category: sel.category,
              shape: sel.shape,
              bbox: rescaled.bbox,
              zIndex: maxZ + 1,
              preset: sel.preset,
              sourceMethod: 'smart-select',
              confidence: sel.confidence ?? 0.94,
              parentLayerId: enclosingParent?.id ?? null,
              selectionMask: rescaled.selectionMask,
              erasedMask: rescaled.selectionMask
                ? undefined
                : computeBoxExternalIntruderMask(loaded, rescaled.bbox),
              cleanup: {
                punchInteriorHoles: sel.punchInteriorHoles ?? false,
                preserveEnclosedChildren: sel.preserveEnclosedChildren ?? true,
                preserveMultiColorObject: isObj,
              },
            },
            current.length * compConfig.staggerFrames
          );

          let excludedCount = 0;
          commitSnapshot((curr) => {
            const exclusionRes = applyOuterLayerExclusionAndHierarchy(
              loaded,
              curr.layers,
              smartLayer,
              enclosingParent
            );
            excludedCount = exclusionRes.excludedCount;
            return {
              ...curr,
              layers: [...exclusionRes.updatedExisting, exclusionRes.finalLayer],
              selectedLayerId: exclusionRes.finalLayer.id,
            };
          });
          setSelectedLayerIds([smartLayer.id]);
          if (excludedCount > 0) {
            setInfoBanner(
              `Extracted "${smartLayer.name}" — excluded ${excludedCount} already-cropped inner layer${
                excludedCount === 1 ? '' : 's'
              }.`
            );
          }
          return;
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      // Fall through to local Smart Select fallback below
    } finally {
      window.clearTimeout(slowTimer);
      if (aiAbortRef.current === controller) {
        aiAbortRef.current = null;
      }
      setIsProcessing(false);
    }

    // Fallback: deterministic browser-local Smart Select when server vision returns null or offline
    let localReg = runLocalSmartSelect(loaded, pxX, pxY, 36);
    const current = layersRef.current;

    if (localReg) {
      const duplicate = findDuplicateCroppedLayer(localReg.bbox, current);
      if (duplicate) {
        if (
          localReg.childCandidate &&
          !findDuplicateCroppedLayer(localReg.childCandidate.bbox, current)
        ) {
          localReg = localReg.childCandidate;
        } else {
          setSelectedLayerId(duplicate.id);
          setRefinementNote(null);
          setInfoBanner(
            `Already cropped: selected existing "${duplicate.name}" layer (duplicate crop prevented).`
          );
          return;
        }
      }
    }

    if (!localReg) {
      setInfoBanner('No distinct foreground object detected at that point.');
      return;
    }

    const maxZ = current.reduce((m, l) => Math.max(m, l.zIndex), 0);
    const isObj = localReg.category === 'object' || Boolean(localReg.isMultiColorObject);
    const enclosingParent = findEnclosingParentLayer(localReg.bbox, current);
    const localLayer = buildLayerFromSpec(
      loaded,
      {
        name:
          localReg.label ??
          (isObj
            ? `Smart Object (${localReg.shape})`
            : `Smart Selected ${
                localReg.shape.charAt(0).toUpperCase() + localReg.shape.slice(1)
              }`),
        category: localReg.category,
        shape: localReg.shape,
        bbox: localReg.bbox,
        zIndex: maxZ + 1,
        preset: isObj ? 'scale-fade' : 'pop-spring',
        sourceMethod: 'smart-select',
        parentLayerId: enclosingParent?.id ?? null,
        erasedMask: localReg.erasedMask,
        cleanup: {
          seedPoint: localReg.seedPoint,
          preserveEnclosedChildren: true,
          punchInteriorHoles: false,
          preserveMultiColorObject: isObj,
        },
      },
      current.length * compConfig.staggerFrames
    );

    let excludedCount = 0;
    commitSnapshot((curr) => {
      const exclusionRes = applyOuterLayerExclusionAndHierarchy(
        loaded,
        curr.layers,
        localLayer,
        enclosingParent
      );
      excludedCount = exclusionRes.excludedCount;
      return {
        ...curr,
        layers: [...exclusionRes.updatedExisting, exclusionRes.finalLayer],
        selectedLayerId: exclusionRes.finalLayer.id,
      };
    });
    setSelectedLayerIds([localLayer.id]);
    if (excludedCount > 0) {
      setInfoBanner(
        `Extracted "${localLayer.name}" — excluded ${excludedCount} already-cropped inner layer${
          excludedCount === 1 ? '' : 's'
        }.`
      );
    }
  };

  const handleColorSelectClick = (
    pxX: number,
    pxY: number,
    options: { tolerance: number; contiguous: boolean; fillHoles: boolean }
  ) => {
    const loaded = sourceCanvasRef.current;
    if (!loaded) return;
    setErrorBanner(null);
    setInfoBanner(null);

    const res = computeColorSelectMask(
      loaded.imageData.data,
      loaded.width,
      loaded.height,
      pxX,
      pxY,
      options
    );
    if (!res) {
      setInfoBanner(
        'No matching color region detected at that point — try increasing Tolerance.'
      );
      return;
    }

    const maxZ = layersRef.current.reduce((m, l) => Math.max(m, l.zIndex), 0);
    const enclosingParent = findEnclosingParentLayer(res.bbox, layersRef.current);
    const labelShape = res.shape.charAt(0).toUpperCase() + res.shape.slice(1);
    const modePrefix = options.contiguous ? 'Color' : 'Global Color';

    const created = buildLayerFromSpec(
      loaded,
      {
        name: `${modePrefix} ${labelShape} ${layersRef.current.length + 1}`,
        category: res.category,
        shape: res.shape,
        bbox: res.bbox,
        zIndex: maxZ + 1,
        preset: res.shape === 'circle' || res.shape === 'pill' ? 'pop-spring' : 'scale-fade',
        sourceMethod: 'color-select',
        parentLayerId: enclosingParent?.id ?? null,
        selectionMask: res.selectionMask,
        cleanup: {
          tolerance: 0,
          edgeFeather: 1,
          maskExpand: 0,
          punchInteriorHoles: false,
          preserveEnclosedChildren: true,
          defringe: true,
          preserveMultiColorObject: true,
        },
      },
      layersRef.current.length * compConfig.staggerFrames
    );

    let excludedCount = 0;
    commitSnapshot((curr) => {
      const exclusionRes = applyOuterLayerExclusionAndHierarchy(
        loaded,
        curr.layers,
        created,
        enclosingParent
      );
      excludedCount = exclusionRes.excludedCount;
      return {
        ...curr,
        layers: [...exclusionRes.updatedExisting, exclusionRes.finalLayer],
        selectedLayerId: exclusionRes.finalLayer.id,
      };
    });
    setSelectedLayerIds([created.id]);

    if (scanFilter !== 'all' && scanFilter !== created.category) {
      setScanFilter('all');
    }

    if (excludedCount > 0) {
      setInfoBanner(
        `Extracted "${created.name}" (${res.foregroundCount} px) — excluded ${excludedCount} already-cropped inner layer${
          excludedCount === 1 ? '' : 's'
        }.`
      );
    }
  };

  const handleFreehandCropCreate = (
    points: Array<{ x: number; y: number }>,
    options: { stripLocalBg: boolean; feather: number }
  ) => {
    const loaded = sourceCanvasRef.current;
    if (!loaded) return;
    setErrorBanner(null);
    setInfoBanner(null);

    const res = rasterizeFreehandPolygonMask(loaded.width, loaded.height, points);
    if (!res) {
      setInfoBanner('Freehand outline too small — drag a wider loop around the target.');
      return;
    }

    let finalMask = res.selectionMask;
    let finalBbox = res.bbox;

    if (options.stripLocalBg) {
      const { x, y, width, height } = res.bbox;
      const cropRgba = new Uint8ClampedArray(width * height * 4);
      for (let row = 0; row < height; row++) {
        const srcStart = ((y + row) * loaded.width + x) * 4;
        cropRgba.set(
          loaded.imageData.data.subarray(srcStart, srcStart + width * 4),
          row * width * 4
        );
      }
      const cleaned = applyTransparentCleanup(cropRgba, width, height, {
        tolerance: 24,
        edgeFeather: 0,
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        defringe: false,
        useLocalCropBg: true,
        preserveMultiColorObject: true,
      });
      const subMask = decodeMaskRegionIntoBox(res.selectionMask, res.bbox);
      if (subMask) {
        let kept = 0;
        for (let i = 0; i < width * height; i++) {
          if (subMask[i] && cleaned[i * 4 + 3] <= 20) {
            subMask[i] = 0;
          }
          if (subMask[i]) kept++;
        }
        if (kept >= 16) {
          const snapped = createMaskRegionFromSubMask(subMask, res.bbox);
          if (snapped) {
            finalMask = snapped;
            finalBbox = snapped.bbox;
          }
        }
      }
    }

    const maxZ = layersRef.current.reduce((m, l) => Math.max(m, l.zIndex), 0);
    const enclosingParent = findEnclosingParentLayer(finalBbox, layersRef.current);
    const labelShape = res.shape.charAt(0).toUpperCase() + res.shape.slice(1);

    const created = buildLayerFromSpec(
      loaded,
      {
        name: `Freehand ${labelShape} ${layersRef.current.length + 1}`,
        category: res.category,
        shape: res.shape,
        bbox: finalBbox,
        zIndex: maxZ + 1,
        preset: res.shape === 'circle' || res.shape === 'pill' ? 'pop-spring' : 'scale-fade',
        sourceMethod: 'freehand-crop',
        parentLayerId: enclosingParent?.id ?? null,
        selectionMask: finalMask,
        cleanup: {
          tolerance: 0,
          edgeFeather: options.feather,
          maskExpand: 0,
          punchInteriorHoles: false,
          preserveEnclosedChildren: true,
          defringe: options.stripLocalBg,
          preserveMultiColorObject: true,
        },
      },
      layersRef.current.length * compConfig.staggerFrames
    );

    let excludedCount = 0;
    commitSnapshot((curr) => {
      const exclusionRes = applyOuterLayerExclusionAndHierarchy(
        loaded,
        curr.layers,
        created,
        enclosingParent
      );
      excludedCount = exclusionRes.excludedCount;
      return {
        ...curr,
        layers: [...exclusionRes.updatedExisting, exclusionRes.finalLayer],
        selectedLayerId: exclusionRes.finalLayer.id,
      };
    });
    setSelectedLayerIds([created.id]);

    if (scanFilter !== 'all' && scanFilter !== created.category) {
      setScanFilter('all');
    }

    if (excludedCount > 0) {
      setInfoBanner(
        `Extracted "${created.name}" — excluded ${excludedCount} already-cropped inner layer${
          excludedCount === 1 ? '' : 's'
        }.`
      );
    }
  };

  const handleManualBoxCreate = async (bbox: PixelBox) => {
    const loaded = sourceCanvasRef.current;
    if (!loaded) return;
    setInfoBanner(null);

    const duplicate = findDuplicateCroppedLayer(bbox, layersRef.current);
    if (duplicate) {
      setSelectedLayerId(duplicate.id);
      setRefinementNote(null);
      setInfoBanner(
        `Already cropped: selected existing "${duplicate.name}" layer (duplicate crop prevented).`
      );
      return;
    }

    const analysis = analyzeManualCropBox(loaded, bbox);
    const maxZ = layersRef.current.reduce((m, l) => Math.max(m, l.zIndex), 0);
    const labelShape = analysis.shape.charAt(0).toUpperCase() + analysis.shape.slice(1);
    const enclosingParent = findEnclosingParentLayer(bbox, layersRef.current);
    const created = buildLayerFromSpec(
      loaded,
      {
        name: `Cropped ${labelShape} ${layersRef.current.length + 1}`,
        category: analysis.category,
        shape: analysis.shape,
        bbox,
        zIndex: maxZ + 1,
        preset:
          analysis.shape === 'circle' || analysis.shape === 'pill'
            ? 'pop-spring'
            : 'scale-fade',
        sourceMethod: 'manual-crop',
        parentLayerId: enclosingParent?.id ?? null,
        erasedMask: analysis.erasedMask,
        cleanup: analysis.cleanup,
      },
      layersRef.current.length * compConfig.staggerFrames
    );
    let excludedCount = 0;
    commitSnapshot((curr) => {
      const res = applyOuterLayerExclusionAndHierarchy(
        loaded,
        curr.layers,
        created,
        enclosingParent
      );
      excludedCount = res.excludedCount;
      return {
        ...curr,
        layers: [...res.updatedExisting, res.finalLayer],
        selectedLayerId: res.finalLayer.id,
      };
    });
    setSelectedLayerIds([created.id]);
    if (excludedCount > 0) {
      setInfoBanner(
        `Extracted "${created.name}" — excluded ${excludedCount} already-cropped inner layer${
          excludedCount === 1 ? '' : 's'
        }.`
      );
    }

    // Upgrade the cropped region in-place with pixel-accurate SlimSAM + OpenCV GrabCut matte
    try {
      const snap = getVisionSnapshot(loaded, 1024);
      const boxNorm = {
        xmin: (bbox.x / loaded.width) * 1000,
        ymin: (bbox.y / loaded.height) * 1000,
        xmax: ((bbox.x + bbox.width) / loaded.width) * 1000,
        ymax: ((bbox.y + bbox.height) / loaded.height) * 1000,
      };
      const res = await fetch('/api/vision/segment-box', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl: snap.dataUrl, boxNorm }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        segment?: {
          name?: string;
          bbox: PixelBox;
          category: ExtractedLayer['category'];
          shape: ExtractedLayer['shape'];
          selectionMask?: LayerMaskRegion;
          confidence?: number;
        } | null;
      };
      const seg = data.segment;
      if (!seg?.selectionMask) return;

      const rescaled = scaleVisionBoxAndMask(
        seg.bbox,
        seg.selectionMask,
        snap.width,
        snap.height,
        loaded.width,
        loaded.height
      );
      if (!rescaled.selectionMask) return;

      previewSnapshot((curr) => ({
        ...curr,
        layers: curr.layers.map((l) =>
          l.id === created.id
            ? {
                ...l,
                name: seg.name ? `Cropped ${seg.name}` : l.name,
                category: seg.category,
                shape: seg.shape,
                bbox: rescaled.bbox,
                selectionMask: rescaled.selectionMask,
                erasedMask: undefined,
                confidence: seg.confidence ?? l.confidence,
              }
            : l
        ),
      }));
    } catch {
      // Keep local manual crop result silently if vision endpoint unavailable
    }
  };

  const handleSmartBrushCommit = async (
    points: Array<{ x: number; y: number }>,
    mode: 'add' | 'subtract',
    brushSize: number,
    autoCompleteObject: boolean
  ) => {
    const loaded = sourceCanvasRef.current;
    const asset = sourceAssetRef.current;
    if (!loaded || !asset || points.length === 0) return;
    setErrorBanner(null);
    setInfoBanner(null);
    setBrushSavedLayerName(null);

    const existingRegion = historyRef.current.present.activeSelectionMask;
    if (mode === 'subtract' && !existingRegion) {
      setInfoBanner(
        'No Smart Brush selection yet — paint with + Add first, then use − Subtract to trim areas out.'
      );
      return;
    }

    const excludeRegions: LayerMaskRegion[] = [];

    if (mode === 'add') {
      // Exclude already-cropped layers that are not the active brush stroke target
      const activeLayers = layersRef.current.filter((l) => l.visible && !l.isParentBase);
      for (const layer of activeLayers) {
        let hitsInLayer = 0;
        for (const pt of points) {
          if (
            pt.x >= layer.bbox.x &&
            pt.x <= layer.bbox.x + layer.bbox.width &&
            pt.y >= layer.bbox.y &&
            pt.y <= layer.bbox.y + layer.bbox.height
          ) {
            hitsInLayer += 1;
          }
        }
        if (hitsInLayer >= Math.max(1, Math.ceil(points.length * 0.5))) {
          continue;
        }
        const opaqueRegion = computeLayerOpaqueMaskRegion(loaded, layer);
        if (opaqueRegion) {
          excludeRegions.push(opaqueRegion);
        }
      }
    }

    const nextRegion = await segmentationWorkerClient.computeSmartBrush({
      sourceKey: asset.id,
      loaded,
      points,
      mode,
      brushSize,
      autoCompleteObject,
      existingRegion,
      excludeRegions,
    });
    if (sourceAssetRef.current?.id !== asset.id) return;

    commitSnapshot((curr) => ({
      ...curr,
      activeSelectionMask: nextRegion,
    }));
  };

  const handleClearSmartBrushSelection = () => {
    setBrushSavedLayerName(null);
    if (!historyRef.current.present.activeSelectionMask) return;
    commitSnapshot((curr) => ({
      ...curr,
      activeSelectionMask: null,
    }));
  };

  const handleExtractSmartBrushSelection = () => {
    const loaded = sourceCanvasRef.current;
    const region = historyRef.current.present.activeSelectionMask;
    if (!loaded || !region) return;
    setErrorBanner(null);
    setInfoBanner(null);

    const bbox = region.bbox;
    const subMask = decodeMaskRegionIntoBox(region, bbox);
    const geo = subMask
      ? classifyGeometry(subMask, bbox.width, bbox.height)
      : { category: 'object' as const, shape: 'organic' as const };

    const maxZ = layersRef.current.reduce((m, l) => Math.max(m, l.zIndex), 0);
    const enclosingParent = findEnclosingParentLayer(bbox, historyRef.current.present.layers);
    const labelShape = geo.shape.charAt(0).toUpperCase() + geo.shape.slice(1);

    const created = buildLayerFromSpec(
      loaded,
      {
        name: `Brush ${labelShape} ${layersRef.current.length + 1}`,
        category: geo.category,
        shape: geo.shape,
        bbox,
        zIndex: maxZ + 1,
        preset: geo.shape === 'circle' || geo.shape === 'pill' ? 'pop-spring' : 'scale-fade',
        sourceMethod: 'smart-brush',
        parentLayerId: enclosingParent?.id ?? null,
        selectionMask: region,
        cleanup: {
          tolerance: 0,
          edgeFeather: 1,
          maskExpand: 0,
          punchInteriorHoles: false,
          preserveEnclosedChildren: true,
          defringe: true,
          preserveMultiColorObject: true,
        },
      },
      layersRef.current.length * compConfig.staggerFrames
    );

    let excludedCount = 0;
    let savedSnap: StudioSnapshot | null = null;
    commitSnapshot((curr) => {
      const res = applyOuterLayerExclusionAndHierarchy(
        loaded,
        curr.layers,
        created,
        enclosingParent
      );
      excludedCount = res.excludedCount;
      const nextSnap: StudioSnapshot = {
        ...curr,
        layers: [...res.updatedExisting, res.finalLayer],
        selectedLayerId: res.finalLayer.id,
        activeSelectionMask: null,
      };
      savedSnap = nextSnap;
      return nextSnap;
    });
    setSelectedLayerIds([created.id]);
    setBrushSavedLayerName(created.name);
    if (savedSnap) {
      void flushWorkspaceSave(savedSnap);
    }
    setInfoBanner(
      excludedCount > 0
        ? `Saved brush layer "${created.name}" (excluded ${excludedCount} inner layer${
            excludedCount === 1 ? '' : 's'
          }).`
        : `Saved brush layer "${created.name}" to workspace.`
    );
  };

  const handleToggleLock = useCallback(
    (id: string) => {
      commitSnapshot((curr) => ({
        ...curr,
        layers: curr.layers.map((l) =>
          l.id === id ? { ...l, locked: !l.locked } : l
        ),
      }));
    },
    [commitSnapshot]
  );

  const handleLockedLayerAttempt = useCallback((layerName: string) => {
    setInfoBanner(
      `"${layerName}" is locked — unlock it in the Layers panel or Inspector to move, clean, or erase.`
    );
  }, []);

  const handleLayerEraseCommit = (
    layerId: string,
    strokePoints: Array<{ x: number; y: number }>,
    eraserSize: number,
    erasedFeather = 0
  ) => {
    const loaded = sourceCanvasRef.current;
    if (!loaded || strokePoints.length === 0) return;

    const currentLayers = historyRef.current.present.layers;
    const targetLayer = currentLayers.find((l) => l.id === layerId);
    if (!targetLayer) return;
    if (targetLayer.locked) {
      handleLockedLayerAttempt(targetLayer.name);
      return;
    }

    setErrorBanner(null);
    setInfoBanner(null);

    const { rgba } = renderLayerRgbaBuffer(
      loaded,
      targetLayer.bbox,
      targetLayer.cleanup,
      getLayerMaskSet(targetLayer)
    );

    // Resolve parent layer: explicit parent -> enclosing/base layer -> create Parent Base Layer
    let parentLayer: PersistedLayer | undefined = targetLayer.parentLayerId
      ? currentLayers.find(
          (l) => l.id === targetLayer.parentLayerId && l.id !== targetLayer.id
        )
      : undefined;

    if (!parentLayer && !targetLayer.isParentBase) {
      parentLayer =
        findEnclosingParentLayer(targetLayer.bbox, currentLayers, targetLayer.id) ??
        currentLayers.find((l) => l.isParentBase && l.id !== targetLayer.id);
    }

    const transfer = computeEraserTransferMasks({
      targetBbox: targetLayer.bbox,
      targetCurrentRgba: rgba,
      targetErasedMask: targetLayer.erasedMask,
      targetRestoredMask: targetLayer.restoredMask,
      strokePoints,
      eraserSize,
      parentBbox: parentLayer?.bbox,
      parentErasedMask: parentLayer?.erasedMask,
      parentRestoredMask: parentLayer?.restoredMask,
    });

    if (!transfer.erasedRegion) {
      return;
    }

    if (eraserBaseSnapshotRef.current === null) {
      eraserBaseSnapshotRef.current = historyRef.current.present;
    }
    eraserLastLayerNameRef.current = targetLayer.name;
    setEraserUnsavedCount((c) => c + 1);
    setEraserSavedLayerName(null);

    if (parentLayer) {
      const nextParentBbox = transfer.nextParentBbox ?? parentLayer.bbox;

      commitSnapshot((curr) => ({
        ...curr,
        layers: curr.layers.map((l) => {
          if (l.id === targetLayer.id) {
            return {
              ...l,
              parentLayerId: parentLayer!.id,
              erasedMask: transfer.nextTargetErasedMask,
              restoredMask: transfer.nextTargetRestoredMask,
              cleanup: {
                ...l.cleanup,
                erasedFeather,
              },
            };
          }
          if (l.id === parentLayer!.id) {
            return {
              ...l,
              bbox: nextParentBbox,
              erasedMask: transfer.nextParentErasedMask,
              restoredMask: transfer.nextParentRestoredMask,
            };
          }
          return l;
        }),
      }));
      return;
    }

    if (targetLayer.isParentBase) {
      commitSnapshot((curr) => ({
        ...curr,
        layers: curr.layers.map((l) =>
          l.id === targetLayer.id
            ? {
                ...l,
                erasedMask: transfer.nextTargetErasedMask,
                restoredMask: transfer.nextTargetRestoredMask,
                cleanup: {
                  ...l.cleanup,
                  erasedFeather,
                },
              }
            : l
        ),
      }));
      return;
    }

    // Create a Parent Base Layer beneath existing layers to hold the exact restored source pixels
    const parentBaseLayer = buildLayerFromSpec(
      loaded,
      {
        name: 'Parent Base Layer',
        category: 'object',
        shape: 'organic',
        bbox: transfer.nextParentBbox ?? transfer.erasedRegion.bbox,
        zIndex: 1,
        preset: 'none',
        sourceMethod: 'parent-base',
        isParentBase: true,
        restoredMask: transfer.nextParentRestoredMask,
        cleanup: {
          tolerance: 0,
          edgeFeather: 0,
          maskExpand: 0,
          punchInteriorHoles: false,
          preserveEnclosedChildren: true,
          defringe: false,
          preserveMultiColorObject: true,
        },
      },
      0
    );

    commitSnapshot((curr) => ({
      ...curr,
      layers: [
        parentBaseLayer,
        ...curr.layers.map((l) => {
          const bumpedZ = l.zIndex + 1;
          if (l.id === targetLayer.id) {
            return {
              ...l,
              zIndex: bumpedZ,
              parentLayerId: parentBaseLayer.id,
              erasedMask: transfer.nextTargetErasedMask,
              restoredMask: transfer.nextTargetRestoredMask,
              cleanup: {
                ...l.cleanup,
                erasedFeather,
              },
            };
          }
          return { ...l, zIndex: bumpedZ };
        }),
      ],
    }));
  };

  const handleSaveEraserEdits = useCallback(() => {
    const snap = historyRef.current.present;
    const activeName =
      eraserLastLayerNameRef.current ||
      snap.layers.find((l) => l.id === snap.selectedLayerId)?.name ||
      'Layer';
    void flushWorkspaceSave(snap);
    eraserBaseSnapshotRef.current = null;
    eraserLastLayerNameRef.current = activeName;
    setEraserUnsavedCount(0);
    setEraserSavedLayerName(activeName);
    setInfoBanner(`Saved brush & eraser edits on "${activeName}" to workspace.`);
  }, [flushWorkspaceSave, historyRef]);

  const handleDiscardEraserEdits = useCallback(() => {
    const baseSnap = eraserBaseSnapshotRef.current;
    eraserBaseSnapshotRef.current = null;
    setEraserUnsavedCount(0);
    setEraserSavedLayerName(null);
    if (!baseSnap) return;
    commitSnapshot(() => baseSnap);
    setInfoBanner('Discarded unsaved eraser strokes.');
  }, [commitSnapshot]);

  const handleUpdateLayerBox = (id: string, bbox: PixelBox, commit = true) => {
    const existing = historyRef.current.present.layers.find((l) => l.id === id);
    if (existing?.locked) {
      handleLockedLayerAttempt(existing.name);
      return;
    }

    if (!commit) {
      draggingLayerIdRef.current = id;
      if (dragBaseSnapshotRef.current === null) {
        dragBaseSnapshotRef.current = historyRef.current.present;
      }
      previewSnapshot((curr) => ({
        ...curr,
        layers: curr.layers.map((layer) =>
          layer.id === id ? { ...layer, bbox } : layer
        ),
      }));
      return;
    }

    draggingLayerIdRef.current = null;
    const baseSnap = dragBaseSnapshotRef.current;
    dragBaseSnapshotRef.current = null;

    if (baseSnap) {
      const origLayer = baseSnap.layers.find((l) => l.id === id);
      const changed =
        !origLayer ||
        origLayer.bbox.x !== bbox.x ||
        origLayer.bbox.y !== bbox.y ||
        origLayer.bbox.width !== bbox.width ||
        origLayer.bbox.height !== bbox.height;

      const updatedLayers = baseSnap.layers.map((layer) =>
        layer.id === id ? { ...layer, bbox } : layer
      );
      const nextSnap: StudioSnapshot = {
        ...baseSnap,
        layers: updatedLayers,
      };

      if (changed) {
        replaceWithBasePush(baseSnap, nextSnap);
      } else {
        previewSnapshot(() => nextSnap);
      }
      return;
    }

    // Direct commit (e.g., arrow-key nudge)
    commitSnapshot(
      (curr) => ({
        ...curr,
        layers: curr.layers.map((layer) =>
          layer.id === id ? { ...layer, bbox } : layer
        ),
      }),
      { coalesceKey: `nudge-${id}`, coalesceWindowMs: 450 }
    );
  };

  const handleAlignLayer = useCallback(
    (id: string, op: AlignOperation) => {
      const target = historyRef.current.present.layers.find((l) => l.id === id);
      if (!target) return;
      if (target.locked) {
        handleLockedLayerAttempt(target.name);
        return;
      }
      const nextBox = computeAlignBox(
        target.bbox,
        historyRef.current.present.compConfig.width,
        historyRef.current.present.compConfig.height,
        op
      );
      commitSnapshot((curr) => ({
        ...curr,
        layers: curr.layers.map((l) => (l.id === id ? { ...l, bbox: nextBox } : l)),
      }));
    },
    [commitSnapshot, handleLockedLayerAttempt, historyRef]
  );

  const handleDuplicateLayer = useCallback(
    (id: string) => {
      const target = historyRef.current.present.layers.find((l) => l.id === id);
      if (!target) return;
      const newId = nextLayerId();
      commitSnapshot((curr) => {
        const maxZ = curr.layers.reduce((m, l) => Math.max(m, l.zIndex), 0);
        const clone = duplicateLayerRecord(target, newId, maxZ + 1);
        return {
          ...curr,
          layers: [...curr.layers, clone],
          selectedLayerId: clone.id,
        };
      });
      setSelectedLayerIds([newId]);
      setRefinementNote(null);
    },
    [commitSnapshot, historyRef]
  );

  const handleMergeSelectedLayers = useCallback(() => {
    const loaded = sourceCanvasRef.current;
    if (!loaded) return;
    const selSet = new Set(selectedLayerIds);
    const toMerge = historyRef.current.present.layers.filter(
      (l) => selSet.has(l.id) && !l.isParentBase
    );
    if (toMerge.length < 2) return;

    const layerOpaqueMasks = toMerge.map((layer) => ({
      layer,
      mask: computeLayerOpaqueMaskRegion(loaded, layer as ExtractedLayer) ?? null,
    }));
    const newId = nextLayerId();
    const merged = buildMergedLayerRecord({
      layersToMerge: toMerge,
      layerOpaqueMasks,
      newId,
    });
    if (!merged) return;

    const mergedIds = new Set(toMerge.map((l) => l.id));
    commitSnapshot((curr) => {
      const remaining = curr.layers
        .filter((l) => !mergedIds.has(l.id))
        .map((l) =>
          l.parentLayerId && mergedIds.has(l.parentLayerId)
            ? { ...l, parentLayerId: merged.id }
            : l
        );
      return {
        ...curr,
        layers: [...remaining, merged],
        selectedLayerId: merged.id,
      };
    });
    setSelectedLayerIds([merged.id]);
    setInfoBanner(`Merged ${toMerge.length} layers into "${merged.name}".`);
  }, [commitSnapshot, historyRef, selectedLayerIds]);

  const handleDeleteSelectedLayers = useCallback(() => {
    if (selectedLayerIds.length === 0) return;
    const delSet = new Set(selectedLayerIds);
    commitSnapshot((curr) => {
      const remaining = curr.layers.filter((l) => !delSet.has(l.id));
      const nextSel =
        curr.selectedLayerId && !delSet.has(curr.selectedLayerId)
          ? curr.selectedLayerId
          : remaining[remaining.length - 1]?.id ?? null;
      return {
        ...curr,
        layers: remaining,
        selectedLayerId: nextSel,
      };
    });
    setSelectedLayerIds([]);
  }, [commitSnapshot, selectedLayerIds]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isExportLockedRef.current) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== 'd') return;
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
      const activeId = historyRef.current.present.selectedLayerId;
      if (!activeId) return;
      e.preventDefault();
      handleDuplicateLayer(activeId);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleDuplicateLayer, historyRef]);

  const handleUpdateLayerTiming = useCallback(
    (
      id: string,
      patch: { startFrame?: number; durationFrames?: number },
      commit = true
    ) => {
      if (!commit) {
        if (dragBaseSnapshotRef.current === null) {
          dragBaseSnapshotRef.current = historyRef.current.present;
        }
        previewSnapshot((curr) => ({
          ...curr,
          layers: curr.layers.map((l) =>
            l.id === id ? { ...l, motion: { ...l.motion, ...patch } } : l
          ),
        }));
        return;
      }

      const baseSnap = dragBaseSnapshotRef.current;
      dragBaseSnapshotRef.current = null;
      if (baseSnap) {
        const origLayer = baseSnap.layers.find((l) => l.id === id);
        const nextSnap: StudioSnapshot = {
          ...baseSnap,
          layers: baseSnap.layers.map((l) =>
            l.id === id ? { ...l, motion: { ...l.motion, ...patch } } : l
          ),
        };
        const changed =
          !origLayer ||
          origLayer.motion.startFrame !== (patch.startFrame ?? origLayer.motion.startFrame) ||
          origLayer.motion.durationFrames !==
            (patch.durationFrames ?? origLayer.motion.durationFrames);
        if (changed) {
          replaceWithBasePush(baseSnap, nextSnap);
        } else {
          previewSnapshot(() => nextSnap);
        }
        return;
      }

      commitSnapshot(
        (curr) => ({
          ...curr,
          layers: curr.layers.map((l) =>
            l.id === id ? { ...l, motion: { ...l.motion, ...patch } } : l
          ),
        }),
        { coalesceKey: `timing-${id}-${Object.keys(patch).sort().join(',')}`, coalesceWindowMs: 450 }
      );
    },
    [commitSnapshot, historyRef, previewSnapshot, replaceWithBasePush]
  );

  const handleSaveProjectSnapshot = useCallback(
    async (name: string) => {
      const asset = sourceAssetRef.current;
      if (!asset) return;
      const record = serializeWorkspaceRecord({
        activeSampleId,
        sourceName: asset.name,
        sourceWidth: asset.width,
        sourceHeight: asset.height,
        sourceUrl: asset.url.startsWith('blob:') ? undefined : asset.url,
        sourceBlob: sourceBlobRef.current,
        layers: historyRef.current.present.layers,
        selectedLayerId: historyRef.current.present.selectedLayerId,
        compConfig: historyRef.current.present.compConfig,
        activeSelectionMask: historyRef.current.present.activeSelectionMask,
        codeTheme,
        codeFormat,
      });
      const entry = createSavedProjectEntry({
        id: `proj-${Date.now()}`,
        name,
        record,
      });
      await saveNamedProjectToIdb(entry);
      const updated = await listSavedProjectsFromIdb();
      setSavedProjects(updated);
      setInfoBanner(`Saved project snapshot "${entry.name}".`);
    },
    [activeSampleId, codeFormat, codeTheme, historyRef]
  );

  const handleLoadSavedProject = useCallback(
    async (id: string) => {
      const entry = await loadNamedProjectFromIdb(id);
      if (!entry) {
        setErrorBanner('Could not load saved project snapshot.');
        return;
      }
      const saved = entry.record;
      const loadUrl = saved.sourceBlob
        ? URL.createObjectURL(saved.sourceBlob)
        : saved.sourceUrl ?? DEFAULT_STITCH_ASSET_URL;
      const loaded = await loadImageToCanvas(loadUrl);
      if (sourceObjectUrlRef.current && sourceObjectUrlRef.current !== loadUrl) {
        URL.revokeObjectURL(sourceObjectUrlRef.current);
      }
      sourceObjectUrlRef.current = loadUrl.startsWith('blob:') ? loadUrl : null;
      sourceBlobRef.current = saved.sourceBlob;
      sourceCanvasRef.current = loaded;
      previewCacheRef.current.clear();
      lastPreviewByIdRef.current.clear();

      setActiveSampleId(saved.activeSampleId);
      setCodeTheme(saved.codeTheme);
      setCodeFormat(saved.codeFormat);
      setAiGeneratedCode(null);
      setSourceAsset({
        id: saved.activeSampleId,
        name: saved.sourceName,
        url: loadUrl,
        width: loaded.width,
        height: loaded.height,
      });
      setSourceLoadVersion((v) => v + 1);
      void segmentationWorkerClient.ensureSourceSynced(saved.activeSampleId, loaded, false);

      resetStudioSnapshot({
        layers: saved.layers,
        selectedLayerId: saved.selectedLayerId,
        compConfig: saved.compConfig,
        activeSelectionMask: saved.activeSelectionMask,
      });
      setSelectedLayerIds(saved.selectedLayerId ? [saved.selectedLayerId] : []);
      void saveWorkspaceToIdb(saved);
      setInfoBanner(`Loaded project snapshot "${entry.name}".`);
    },
    [resetStudioSnapshot]
  );

  const handleDeleteSavedProject = useCallback(async (id: string) => {
    await deleteNamedProjectFromIdb(id);
    const updated = await listSavedProjectsFromIdb();
    setSavedProjects(updated);
  }, []);

  const handleDownloadLayerPng = useCallback(
    (layer: ExtractedLayer, indexHint?: number) => {
      const loaded = sourceCanvasRef.current;
      const url =
        layer.previewDataUrl ||
        (loaded
          ? renderLayerTransparentPng(loaded, layer.bbox, layer.cleanup, getLayerMaskSet(layer))
          : '');
      if (!url) {
        setErrorBanner('Could not generate transparent PNG for this layer.');
        return;
      }
      const idx =
        typeof indexHint === 'number'
          ? indexHint
          : Math.max(0, layersRef.current.findIndex((l) => l.id === layer.id));
      downloadDataUrl(url, sanitizeLayerFilename(layer.name, idx));
    },
    []
  );

  const handleUpdateCleanup = (id: string, patch: Partial<CleanupOptions>) => {
    const target = historyRef.current.present.layers.find((l) => l.id === id);
    if (target?.locked) {
      handleLockedLayerAttempt(target.name);
      return;
    }
    const keys = Object.keys(patch).sort().join(',');
    commitSnapshot(
      (curr) => ({
        ...curr,
        layers: curr.layers.map((layer) =>
          layer.id === id
            ? { ...layer, cleanup: { ...layer.cleanup, ...patch } }
            : layer
        ),
      }),
      { coalesceKey: `cleanup-${id}-${keys}`, coalesceWindowMs: 500 }
    );
  };

  const handleInpaintBackdropBehindLayer = (id: string) => {
    const loaded = sourceCanvasRef.current;
    const target = layersRef.current.find((l) => l.id === id);
    if (!loaded || !target) return;
    if (target.locked) {
      handleLockedLayerAttempt(target.name);
      return;
    }

    setErrorBanner(null);
    const holeRegion = computeLayerOpaqueMaskRegion(loaded, target);
    if (!holeRegion) {
      setInfoBanner(`Could not compute foreground mask for "${target.name}".`);
      return;
    }

    const existingHealed = target.parentLayerId
      ? layersRef.current.find(
          (l) => l.id === target.parentLayerId && Boolean(l.inpaintMask)
        )
      : undefined;

    if (existingHealed) {
      commitSnapshot((curr) => ({
        ...curr,
        layers: curr.layers.map((l) =>
          l.id === existingHealed.id
            ? { ...l, bbox: { ...target.bbox }, inpaintMask: holeRegion }
            : l
        ),
      }));
      setInfoBanner(
        `Updated healed backdrop behind "${target.name}" using OpenCV Telea Fast-Marching Inpainting.`
      );
      return;
    }

    const insertZ = Math.max(1, target.zIndex);
    const healedLayer = buildLayerFromSpec(
      loaded,
      {
        name: `Healed Backdrop (${target.name})`,
        category: 'shape',
        shape: 'rectangle',
        bbox: { ...target.bbox },
        zIndex: insertZ,
        preset: 'none',
        sourceMethod: 'parent-base',
        parentLayerId: target.parentLayerId ?? null,
        inpaintMask: holeRegion,
        cleanup: {
          tolerance: 0,
          edgeFeather: 0,
          maskExpand: 0,
          punchInteriorHoles: false,
          preserveEnclosedChildren: true,
          defringe: false,
          preserveMultiColorObject: true,
        },
      },
      0
    );

    commitSnapshot((curr) => ({
      ...curr,
      layers: [
        healedLayer,
        ...curr.layers.map((l) =>
          l.zIndex >= insertZ
            ? {
                ...l,
                zIndex: l.zIndex + 1,
                parentLayerId: l.id === target.id ? healedLayer.id : l.parentLayerId,
              }
            : l
        ),
      ],
    }));

    setInfoBanner(
      `Healed backdrop behind "${target.name}" using OpenCV Telea Fast-Marching Inpainting.`
    );
  };

  const handleAiRefineLayer = async (id: string) => {
    const layer = layersRef.current.find((l) => l.id === id);
    const loaded = sourceCanvasRef.current;
    if (!layer || !loaded) return;

    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;

    setIsRefining(true);
    setRefinementNote(null);
    setErrorBanner(null);

    try {
      const cropSnap = createSourceCropPngDataUrl(loaded, layer.bbox, 840);
      const res = await fetch('/api/vision/refine-layer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cropDataUrl: cropSnap.dataUrl,
          layerName: layer.name,
        }),
        signal: controller.signal,
      });
      const data = (await res.json()) as {
        error?: string;
        refinement?: {
          tolerance: number;
          edgeFeather: number;
          punchInteriorHoles: boolean;
          preserveEnclosedChildren: boolean;
          defringe: boolean;
          suggestedName: string;
          notes: string;
          selectionMask?: LayerMaskRegion;
        };
      };
      if (!res.ok || !data.refinement) {
        throw new Error(data.error || 'Matte refinement failed.');
      }

      const ref = data.refinement;
      let nextSelectionMask = layer.selectionMask;
      if (ref.selectionMask) {
        const rescaledCropMask = scaleVisionBoxAndMask(
          ref.selectionMask.bbox,
          ref.selectionMask,
          cropSnap.width,
          cropSnap.height,
          layer.bbox.width,
          layer.bbox.height
        );
        if (rescaledCropMask.selectionMask) {
          nextSelectionMask = {
            ...rescaledCropMask.selectionMask,
            bbox: {
              ...rescaledCropMask.selectionMask.bbox,
              x: layer.bbox.x + rescaledCropMask.selectionMask.bbox.x,
              y: layer.bbox.y + rescaledCropMask.selectionMask.bbox.y,
            },
          };
        }
      }

      const nextCleanup: CleanupOptions = {
        ...layer.cleanup,
        tolerance: ref.tolerance,
        edgeFeather: ref.edgeFeather,
        punchInteriorHoles: ref.punchInteriorHoles,
        preserveEnclosedChildren: ref.preserveEnclosedChildren,
        defringe: ref.defringe,
      };

      commitSnapshot((curr) => ({
        ...curr,
        layers: curr.layers.map((l) =>
          l.id === id
            ? {
                ...l,
                name: ref.suggestedName || l.name,
                selectionMask: nextSelectionMask,
                erasedMask: nextSelectionMask ? undefined : l.erasedMask,
                cleanup: nextCleanup,
              }
            : l
        ),
      }));
      setRefinementNote(ref.notes);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setRefinementNote('Matte refinement stopped.');
        return;
      }
      setErrorBanner(
        err instanceof Error ? err.message : 'Unable to refine layer matte.'
      );
    } finally {
      if (aiAbortRef.current === controller) {
        aiAbortRef.current = null;
      }
      setIsRefining(false);
    }
  };

  const handleExportVideo = async (format: VideoExportFormat = 'mp4') => {
    if (isExportActiveRef.current) {
      // If a paused export already exists, bring back its Studio View instead of launching a second concurrent export
      setExportModalOpen(true);
      return;
    }
    const label = format.toUpperCase();
    mp4AbortRef.current?.abort(new DOMException('Export cancelled by user.', 'AbortError'));
    const controller = new AbortController();
    mp4AbortRef.current = controller;
    const pauseCtrl = createExportPauseController();
    exportPauseRef.current = pauseCtrl;

    setExportModalOpen(true);
    setIsExportingMp4(true);
    setIsExportPaused(false);
    setMp4Progress(2);
    setMp4Phase(`Preparing ${label} frames...`);
    setExportError(null);
    setErrorBanner(null);
    setExportDetail({
      kind: 'video',
      formatLabel: label,
      exportFps: format === 'gif' ? Math.min(compConfig.fps, 15) : compConfig.fps,
      paused: false,
      step: 'preparing',
      pct: 2,
      title: 'Preparing Layer Sprites',
      detail: `Initializing live ${label} export studio...`,
      milestone: `Initialized ${label} export job`,
    });

    try {
      await exportCompositionVideo({
        layers: layersRef.current,
        config: compConfig,
        projectName: sourceAsset?.name ?? 'layer-motion-animation',
        format,
        onProgress: (pct, phase) => {
          setMp4Progress(pct);
          setMp4Phase(phase);
        },
        onDetail: (detail) => {
          setExportDetail(detail);
        },
        signal: controller.signal,
        pauseController: pauseCtrl,
      });
      setExportModalOpen(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        msg.endsWith('export cancelled.')
      ) {
        setInfoBanner(`${label} export cancelled.`);
        setExportDetail(null);
      } else {
        const finalMsg = msg || `Failed to export ${label} video.`;
        setErrorBanner(finalMsg);
        setExportError(finalMsg);
        setExportDetail(null);
        setExportModalOpen(true);
      }
    } finally {
      if (mp4AbortRef.current === controller) {
        mp4AbortRef.current = null;
      }
      if (exportPauseRef.current === pauseCtrl) {
        exportPauseRef.current = null;
      }
      setIsExportPaused(false);
      setIsExportingMp4(false);
    }
  };

  const handlePauseMp4 = () => {
    if (!exportPauseRef.current || !isExportingMp4) return;
    exportPauseRef.current.pause();
    setIsExportPaused(true);
  };

  const handleResumeMp4 = () => {
    if (!exportPauseRef.current || !isExportingMp4) return;
    setIsExportPaused(false);
    setExportModalOpen(true);
    exportPauseRef.current.resume();
  };

  const handleReturnToStudioFromExport = () => {
    if (!isExportPaused) return;
    setExportModalOpen(false);
  };

  const handleCancelMp4 = () => {
    exportPauseRef.current?.cancel();
    exportPauseRef.current = null;
    mp4AbortRef.current?.abort(new DOMException('Export cancelled by user.', 'AbortError'));
    mp4AbortRef.current = null;
    setIsExportPaused(false);
    setIsExportingMp4(false);
    setExportDetail(null);
  };

  const handleMoveLayerZ = (id: string, direction: 'up' | 'down') => {
    commitSnapshot((curr) => {
      const sorted = [...curr.layers].sort((a, b) => a.zIndex - b.zIndex);
      const idx = sorted.findIndex((l) => l.id === id);
      if (idx < 0) return curr;
      const swapIdx = direction === 'up' ? idx + 1 : idx - 1;
      if (swapIdx < 0 || swapIdx >= sorted.length) return curr;

      const copy = [...sorted];
      const temp = copy[idx];
      copy[idx] = copy[swapIdx];
      copy[swapIdx] = temp;

      return {
        ...curr,
        layers: copy.map((l, i) => ({ ...l, zIndex: i + 1 })),
      };
    });
  };

  const handleReorderLayer = useCallback(
    (draggedId: string, targetId: string, position: 'above' | 'below') => {
      commitSnapshot((curr) => {
        const reordered = reorderLayersByDrop(curr.layers, draggedId, targetId, position);
        return reordered === curr.layers
          ? curr
          : {
              ...curr,
              layers: reordered,
            };
      });
    },
    [commitSnapshot]
  );

  const handleApplyStagger = (staggerFrames: number) => {
    commitSnapshot((curr) => {
      const sorted = [...curr.layers].sort((a, b) => a.zIndex - b.zIndex);
      const map = new Map(sorted.map((l, idx) => [l.id, idx * staggerFrames]));
      return {
        ...curr,
        layers: curr.layers.map((l) => ({
          ...l,
          motion: { ...l.motion, startFrame: map.get(l.id) ?? l.motion.startFrame },
        })),
      };
    });
  };

  const selectedLayer = layers.find((l) => l.id === selectedLayerId) ?? null;

  const codeSpec: CodeSceneSpec | null = useMemo(() => {
    const loaded = sourceCanvasRef.current;
    if (!loaded || !sourceAsset) return null;
    return analyzeSourceToCodeSpec(loaded, layers, compConfig, codeTheme);
  }, [sourceAsset, layers, compConfig, codeTheme]);

  const generatedLocalCode = useMemo(() => {
    if (!codeSpec) return '// Upload or select an image to convert to code.';
    return generateRealCodeFromSpec(codeSpec, codeFormat);
  }, [codeSpec, codeFormat]);

  const handleGenerateAiCode = async () => {
    const loaded = sourceCanvasRef.current;
    if (!loaded || !aiEnabled) {
      setInfoBanner('AI Assist is Off. Enable AI On for semantic code generation or copy Vector + JSX code.');
      return;
    }

    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;
    setIsGeneratingAiCode(true);
    setErrorBanner(null);

    try {
      const imageDataUrl = createResizedDataUrl(loaded, 1024);
      const res = await fetch('/api/ai/image-to-code', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageDataUrl,
          styleTheme: codeTheme,
          outputFormat: codeFormat,
          width: compConfig.width,
          height: compConfig.height,
          layersSummary: layers.map((l) => ({
            name: l.name,
            category: l.category,
            shape: l.shape,
            bbox: l.bbox,
          })),
        }),
        signal: controller.signal,
      });

      const data = (await res.json()) as { error?: string; code?: string; codeType?: string };
      if (!res.ok) {
        if (res.status === 429) {
          handleToggleAi(false);
          setInfoBanner(
            data.error ||
              'Gemini free-tier quota reached — switched to Local mode. Vector + JSX code conversion remains active.'
          );
          return;
        }
        throw new Error(data.error || 'AI Image-to-Code failed.');
      }

      if (data.code) {
        setAiGeneratedCode(data.code);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      const parsedErr = parseGeminiApiError(err);
      if (parsedErr.code === 'QUOTA_EXCEEDED') {
        handleToggleAi(false);
        setInfoBanner(parsedErr.userMessage);
        return;
      }
      setErrorBanner(parsedErr.userMessage);
    } finally {
      if (aiAbortRef.current === controller) {
        aiAbortRef.current = null;
      }
      setIsGeneratingAiCode(false);
    }
  };

  return (
    <div className="h-screen w-screen flex flex-col bg-zinc-100 dark:bg-[#090A0D] text-zinc-900 dark:text-zinc-100 overflow-hidden">
      {/* Minimalist 3-Zone Studio Top Bar */}
      <header
        inert={isExportLocked || undefined}
        className={`h-12 px-2.5 sm:px-4 md:px-6 border-b border-zinc-200 dark:border-white/[0.06] bg-white dark:bg-[#0B0C10] flex items-center justify-between gap-2 sm:gap-4 md:gap-8 shrink-0 transition-opacity ${
          isExportLocked ? 'opacity-60 pointer-events-none select-none' : ''
        }`}
      >
        <a
          href="/"
          className="font-display text-sm sm:text-base font-bold tracking-tight text-zinc-900 dark:text-white whitespace-nowrap shrink-0"
        >
          LayerMotion
        </a>

        <nav className="flex items-center gap-2.5 sm:gap-6 md:gap-8 text-[11px] sm:text-xs md:text-[13px] font-medium min-w-0">
          <button
            type="button"
            onClick={() => setWorkspaceMode('canvas')}
            className={`flex items-center gap-1.5 py-1.5 border-b-[1.5px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              workspaceMode === 'canvas'
                ? 'border-orange-500 text-zinc-950 dark:text-white font-semibold'
                : 'border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
            }`}
          >
            <Layers className="hidden sm:block w-3.5 h-3.5 shrink-0" />
            <span>Scan</span>
            <span className="hidden sm:inline">&amp; Crop</span>
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceMode('remotion')}
            className={`flex items-center gap-1.5 py-1.5 border-b-[1.5px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              workspaceMode === 'remotion'
                ? 'border-orange-500 text-zinc-950 dark:text-white font-semibold'
                : 'border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
            }`}
          >
            <Play className="hidden sm:block w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Remotion</span>
            <span>Stage</span>
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceMode('code')}
            className={`flex items-center gap-1.5 py-1.5 border-b-[1.5px] transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              workspaceMode === 'code'
                ? 'border-orange-500 text-zinc-950 dark:text-white font-semibold'
                : 'border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
            }`}
          >
            <Code2 className="hidden sm:block w-3.5 h-3.5 shrink-0" />
            <span className="sm:hidden">Code</span>
            <span className="hidden sm:inline">Image → Code</span>
          </button>
        </nav>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            aria-label={theme === 'dark' ? 'Switch to Light theme' : 'Switch to Dark theme'}
            title={theme === 'dark' ? 'Switch to Light theme' : 'Switch to Dark theme'}
            className="flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-lg border border-zinc-200 dark:border-white/[0.08] bg-zinc-50 hover:bg-zinc-100 dark:bg-[#151820] dark:hover:bg-[#1E222D] text-zinc-700 dark:text-zinc-200 font-medium text-[11px] sm:text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                <span className="hidden sm:inline">Light</span>
              </>
            ) : (
              <>
                <Moon className="w-3.5 h-3.5 text-zinc-700 shrink-0" />
                <span className="hidden sm:inline">Dark</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={() => setExportModalOpen(true)}
            className="flex items-center gap-1.5 px-2.5 sm:px-3.5 py-1.5 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 font-semibold text-[11px] sm:text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>Export</span>
            <span className="hidden sm:inline">Layer Pack</span>
          </button>
        </div>
      </header>

      {isExportingMp4 && isExportPaused && !exportModalOpen && (
        <div
          role="status"
          data-testid="paused-export-banner"
          className="px-4 py-2 bg-amber-50 dark:bg-amber-950/45 border-b border-amber-200 dark:border-amber-500/30 flex flex-wrap items-center justify-between gap-3 text-xs text-amber-900 dark:text-amber-100 shrink-0"
        >
          <div className="flex items-center gap-2 min-w-0">
            <Pause className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
            <span className="font-medium truncate">
              {exportDetail?.formatLabel ?? 'Video'} export paused at{' '}
              <span className="font-mono tabular-nums">{Math.round(mp4Progress)}%</span>
              {exportDetail?.frameCurrent !== undefined && exportDetail?.frameTotal !== undefined
                ? ` · Frame ${exportDetail.frameCurrent}/${exportDetail.frameTotal}`
                : ''}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleResumeMp4}
              className="flex items-center gap-1.5 px-3 py-1 rounded-md bg-emerald-600 hover:bg-emerald-500 text-white font-semibold transition-colors cursor-pointer"
            >
              <Play className="w-3 h-3" />
              <span>Resume Export</span>
            </button>
            <button
              type="button"
              onClick={() => setExportModalOpen(true)}
              className="px-2.5 py-1 rounded-md border border-amber-300 dark:border-amber-500/40 bg-white/70 hover:bg-white dark:bg-white/[0.06] dark:hover:bg-white/[0.12] font-medium transition-colors cursor-pointer"
            >
              Open Export View
            </button>
            <button
              type="button"
              onClick={handleCancelMp4}
              className="px-2.5 py-1 rounded-md text-rose-700 hover:bg-rose-100 dark:text-rose-300 dark:hover:bg-rose-950/60 font-medium transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Non-blocking Error & Info Banners */}
      {errorBanner && (
        <div className="px-4 py-2 bg-rose-50 dark:bg-rose-950/50 border-b border-rose-200 dark:border-rose-500/25 flex items-center justify-between gap-4 text-xs text-rose-800 dark:text-rose-200 shrink-0">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
            <span>{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            aria-label="Dismiss alert"
            className="p-1 text-rose-600 hover:text-rose-900 dark:text-rose-300 dark:hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {infoBanner && !errorBanner && (
        <div
          role="status"
          className="px-4 py-2 bg-zinc-50 dark:bg-[#111318] border-b border-zinc-200 dark:border-white/[0.06] flex items-center justify-between gap-4 text-xs text-zinc-700 dark:text-zinc-300 shrink-0"
        >
          <div className="flex items-center gap-2">
            <Info className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400 shrink-0" />
            <span>{infoBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setInfoBanner(null)}
            aria-label="Dismiss notice"
            className="p-1 text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main 3-Pane Studio */}
      <main
        inert={isExportLocked || undefined}
        className={`flex-1 min-h-0 flex overflow-hidden relative transition-opacity ${
          isExportLocked ? 'opacity-60 pointer-events-none select-none' : ''
        }`}
      >
        {(leftSidebarOpen || rightSidebarOpen) && (
          <div
            aria-hidden="true"
            onClick={() => {
              setLeftSidebarOpen(false);
              setRightSidebarOpen(false);
            }}
            className="fixed inset-0 z-50 bg-black/45 dark:bg-black/60 lg:hidden"
          />
        )}

        <LeftToolRail
          isOpen={leftSidebarOpen}
          onClose={() => setLeftSidebarOpen(false)}
          aiEnabled={aiEnabled}
          onToggleAi={handleToggleAi}
          onStopAi={handleStopAi}
          sourceAsset={sourceAsset}
          isCustomSource={activeSampleId !== 'google-stitch-thumbnail'}
          onResetDefaultSource={handleResetDefaultSource}
          onUploadFile={handleUploadFile}
          scanFilter={scanFilter}
          onScanFilterChange={setScanFilter}
          onAiAutoScan={() => void handleAiAutoScan()}
          onQuickShapeScan={() => void handleQuickShapeScan()}
          isProcessing={isProcessing}
          layers={layers}
          selectedLayerId={selectedLayerId}
          selectedLayerIds={selectedLayerIds}
          onSelectLayer={handleSelectLayer}
          onToggleVisibility={(id) =>
            commitSnapshot((curr) => ({
              ...curr,
              layers: curr.layers.map((l) =>
                l.id === id ? { ...l, visible: !l.visible } : l
              ),
            }))
          }
          onToggleLock={handleToggleLock}
          onMoveLayerZ={handleMoveLayerZ}
          onReorderLayer={handleReorderLayer}
          onDuplicateLayer={handleDuplicateLayer}
          onMergeSelectedLayers={handleMergeSelectedLayers}
          onDeleteSelectedLayers={handleDeleteSelectedLayers}
          onDeleteLayer={(id) => {
            commitSnapshot((curr) => ({
              ...curr,
              layers: curr.layers.filter((l) => l.id !== id),
              selectedLayerId:
                curr.selectedLayerId === id ? null : curr.selectedLayerId,
            }));
          }}
          onClearAllLayers={() => {
            if (layersRef.current.length === 0 && !historyRef.current.present.activeSelectionMask) {
              return;
            }
            commitSnapshot((curr) => ({
              ...curr,
              layers: [],
              selectedLayerId: null,
              activeSelectionMask: null,
            }));
            setSelectedLayerIds([]);
            setBrushSavedLayerName(null);
            setEraserUnsavedCount(0);
            setEraserSavedLayerName(null);
            eraserBaseSnapshotRef.current = null;
            setRefinementNote(null);
            setInfoBanner(null);
          }}
          savedProjects={savedProjects}
          onSaveProjectSnapshot={handleSaveProjectSnapshot}
          onLoadSavedProject={handleLoadSavedProject}
          onDeleteSavedProject={handleDeleteSavedProject}
        />

        {workspaceMode === 'canvas' ? (
          <CanvasWorkspace
            leftOpen={leftSidebarOpen}
            rightOpen={rightSidebarOpen}
            onToggleLeft={() => setLeftSidebarOpen((v) => !v)}
            onToggleRight={() => setRightSidebarOpen((v) => !v)}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={handleUndo}
            onRedo={handleRedo}
            sourceAsset={sourceAsset}
            layers={layers}
            selectedLayerId={selectedLayerId}
            toolMode={toolMode}
            onToolModeChange={setToolMode}
            onSelectLayer={(id) => handleSelectLayer(id, false)}
            onSmartSelectClick={(x, y) => void handleSmartSelectClick(x, y)}
            onColorSelectClick={handleColorSelectClick}
            onFreehandCropCreate={handleFreehandCropCreate}
            onManualBoxCreate={handleManualBoxCreate}
            onUpdateLayerBox={handleUpdateLayerBox}
            activeSelectionMask={activeSelectionMask}
            onSmartBrushCommit={(pts, m, sz, auto) =>
              void handleSmartBrushCommit(pts, m, sz, auto)
            }
            onExtractSmartBrushSelection={handleExtractSmartBrushSelection}
            onClearSmartBrushSelection={handleClearSmartBrushSelection}
            brushSavedLayerName={brushSavedLayerName}
            onLayerEraseCommit={handleLayerEraseCommit}
            eraserUnsavedCount={eraserUnsavedCount}
            eraserSavedLayerName={eraserSavedLayerName}
            onSaveEraserEdits={handleSaveEraserEdits}
            onDiscardEraserEdits={handleDiscardEraserEdits}
            onLockedLayerAttempt={handleLockedLayerAttempt}
            isProcessing={isProcessing}
            processingLabel={processingLabel}
            onStopAi={handleStopAi}
            onUploadClick={() => {
              const input = document.querySelector<HTMLInputElement>(
                'input[type="file"]'
              );
              input?.click();
            }}
          />
        ) : workspaceMode === 'remotion' ? (
          <RemotionStage
            leftOpen={leftSidebarOpen}
            rightOpen={rightSidebarOpen}
            onToggleLeft={() => setLeftSidebarOpen((v) => !v)}
            onToggleRight={() => setRightSidebarOpen((v) => !v)}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={handleUndo}
            onRedo={handleRedo}
            layers={layers}
            config={compConfig}
            selectedLayerId={selectedLayerId}
            onSelectLayer={(id) => handleSelectLayer(id, false)}
            onUpdateConfig={(patch) =>
              commitSnapshot(
                (curr) => ({
                  ...curr,
                  compConfig: { ...curr.compConfig, ...patch },
                }),
                { coalesceKey: `comp-${Object.keys(patch).sort().join(',')}` }
              )
            }
            onUpdateLayerTiming={handleUpdateLayerTiming}
            onApplyStagger={handleApplyStagger}
            onExportVideo={(format) => void handleExportVideo(format)}
            onCancelMp4={handleCancelMp4}
            isExportingMp4={isExportingMp4}
            mp4Progress={mp4Progress}
            mp4Phase={mp4Phase}
          />
        ) : (
          <ImageToCodeWorkspace
            leftOpen={leftSidebarOpen}
            onToggleLeft={() => setLeftSidebarOpen((v) => !v)}
            sourceAsset={sourceAsset}
            layers={layers}
            selectedLayerId={selectedLayerId}
            onSelectLayer={setSelectedLayerId}
            codeSpec={codeSpec}
            generatedCode={generatedLocalCode}
            aiGeneratedCode={aiGeneratedCode}
            onClearAiCode={() => setAiGeneratedCode(null)}
            theme={codeTheme}
            onThemeChange={(t) => {
              setCodeTheme(t);
              setAiGeneratedCode(null);
            }}
            outputFormat={codeFormat}
            onFormatChange={(fmt) => {
              setCodeFormat(fmt);
              setAiGeneratedCode(null);
            }}
            aiEnabled={aiEnabled}
            isGeneratingAiCode={isGeneratingAiCode}
            onGenerateAiCode={() => void handleGenerateAiCode()}
            onStopAi={handleStopAi}
            onUploadClick={() => {
              const input = document.querySelector<HTMLInputElement>(
                'input[type="file"]'
              );
              input?.click();
            }}
          />
        )}

        {workspaceMode !== 'code' && (
          <LayerInspector
            isOpen={rightSidebarOpen}
            onClose={() => setRightSidebarOpen(false)}
            workspaceMode={workspaceMode}
            aiEnabled={aiEnabled}
            layer={selectedLayer}
            onUpdateLayerMeta={(id, patch) =>
              commitSnapshot(
                (curr) => ({
                  ...curr,
                  layers: curr.layers.map((l) =>
                    l.id === id ? { ...l, ...patch } : l
                  ),
                }),
                { coalesceKey: `meta-${id}-${Object.keys(patch).sort().join(',')}` }
              )
            }
            onToggleLock={handleToggleLock}
            onAlignLayer={handleAlignLayer}
            onUpdateCleanup={handleUpdateCleanup}
            onUpdateMotion={(id, patch) =>
              commitSnapshot(
                (curr) => ({
                  ...curr,
                  layers: curr.layers.map((l) =>
                    l.id === id
                      ? { ...l, motion: { ...l.motion, ...patch } }
                      : l
                  ),
                }),
                {
                  coalesceKey: `motion-${id}-${Object.keys(patch).sort().join(',')}`,
                  coalesceWindowMs: 500,
                }
              )
            }
            onAiRefineLayer={(id) => void handleAiRefineLayer(id)}
            onStopAi={handleStopAi}
            onDownloadLayerPng={(layer) => handleDownloadLayerPng(layer)}
            onInpaintBackdrop={handleInpaintBackdropBehindLayer}
            isRefining={isRefining}
            refinementNote={refinementNote}
          />
        )}
      </main>

      <ExportModal
        isOpen={exportModalOpen}
        onClose={() => {
          setExportDetail(null);
          setExportModalOpen(false);
        }}
        layers={layers}
        config={compConfig}
        projectName={sourceAsset?.name ?? 'layer-motion-project'}
        onDownloadSingle={(layer, index) => handleDownloadLayerPng(layer, index)}
        onDownloadZipBundle={(onDetail) =>
          exportRemotionZipBundle(
            layers,
            compConfig,
            sourceAsset?.name ?? 'layer-motion-project',
            onDetail
          )
        }
        onDownloadBatchZip={(selectedIds, organization, onDetail) =>
          exportBatchLayersZip(
            layers,
            selectedIds,
            sourceAsset?.name ?? 'layer-motion-project',
            organization,
            onDetail
          )
        }
        onDownloadVideo={(format) => handleExportVideo(format)}
        onCancelMp4={handleCancelMp4}
        onPauseMp4={handlePauseMp4}
        onResumeMp4={handleResumeMp4}
        onReturnToStudio={handleReturnToStudioFromExport}
        isExportingMp4={isExportingMp4}
        isExportPaused={isExportPaused}
        mp4Progress={mp4Progress}
        mp4Phase={mp4Phase}
        exportDetail={exportDetail}
        exportError={exportError}
        onDismissExportError={() => setExportError(null)}
        onClearExportDetail={() => setExportDetail(null)}
        onZipStateChange={setIsZippingExport}
      />
    </div>
  );
}

