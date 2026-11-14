import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Layers, Play, Code2, Download, AlertCircle, Info, X } from 'lucide-react';
import type {
  CleanupOptions,
  CodeSceneSpec,
  CompositionConfig,
  ExtractedLayer,
  MotionConfig,
  MotionStyleTheme,
  PixelBox,
  ScanFilterMode,
  SourceImageAsset,
} from './types/layers';
import {
  DEFAULT_FLIGHT_ASSET_URL,
  DEFAULT_STITCH_ASSET_URL,
  SAMPLE_SCENES,
  createShapesAndUiSampleUrl,
} from './utils/presets';
import {
  analyzeManualCropBox,
  analyzeSourceToCodeSpec,
  downloadDataUrl,
  exportRemotionZipBundle,
  loadImageToCanvas,
  normalizedBoxToPixelBox,
  renderLayerTransparentPng,
  runLocalShapeScan,
  runLocalSmartSelect,
  type LoadedSourceCanvas,
} from './utils/canvasProcessor';
import { findDuplicateCroppedLayer } from './utils/segmentation';
import { generateRealCodeFromSpec, type CodeOutputFormat } from './utils/imageToCode';
import { parseGeminiApiError } from './utils/aiErrors';
import { exportCompositionToMp4 } from './utils/videoRenderer';
import { sanitizeLayerFilename } from './utils/remotionCodegen';
import { LeftToolRail } from './components/LeftToolRail';
import { CanvasWorkspace, type CanvasToolMode } from './components/CanvasWorkspace';
import { RemotionStage } from './components/RemotionStage';
import { ImageToCodeWorkspace } from './components/ImageToCodeWorkspace';
import { LayerInspector } from './components/LayerInspector';
import { ExportModal } from './components/ExportModal';

type WorkspaceMode = 'canvas' | 'remotion' | 'code';

function createResizedDataUrl(source: LoadedSourceCanvas, maxDim = 1024): string {
  const scale = Math.min(1, maxDim / Math.max(source.width, source.height));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const tmp = document.createElement('canvas');
  tmp.width = w;
  tmp.height = h;
  const ctx = tmp.getContext('2d');
  if (!ctx) return source.canvas.toDataURL('image/png');
  ctx.drawImage(source.canvas, 0, 0, w, h);
  return tmp.toDataURL('image/jpeg', 0.88);
}

let layerCounter = 1;
function nextLayerId(): string {
  layerCounter += 1;
  return `layer-${Date.now()}-${layerCounter}`;
}

export default function App() {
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
  const sourceCanvasRef = useRef<LoadedSourceCanvas | null>(null);

  const [layers, setLayers] = useState<ExtractedLayer[]>([]);
  const layersRef = useRef<ExtractedLayer[]>(layers);
  layersRef.current = layers;

  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [aiEnabled, setAiEnabled] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('layermotion:ai-enabled');
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });
  const aiAbortRef = useRef<AbortController | null>(null);

  const [isProcessing, setIsProcessing] = useState(false);
  const [processingLabel, setProcessingLabel] = useState('Scanning layers...');
  const [isRefining, setIsRefining] = useState(false);
  const [refinementNote, setRefinementNote] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);

  const [isExportingMp4, setIsExportingMp4] = useState(false);
  const [mp4Progress, setMp4Progress] = useState(0);
  const [mp4Phase, setMp4Phase] = useState('');
  const mp4AbortRef = useRef<AbortController | null>(null);

  const [codeTheme, setCodeTheme] = useState<MotionStyleTheme>('clean-ui');
  const [codeFormat, setCodeFormat] = useState<CodeOutputFormat>('remotion-tsx');
  const [aiGeneratedCode, setAiGeneratedCode] = useState<string | null>(null);
  const [isGeneratingAiCode, setIsGeneratingAiCode] = useState(false);

  const [compConfig, setCompConfig] = useState<CompositionConfig>({
    width: 1672,
    height: 941,
    fps: 30,
    durationInFrames: 120,
    backgroundType: 'transparent',
    customBgColor: '#0D1017',
    staggerFrames: 6,
  });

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
      },
      startFrame: number
    ): ExtractedLayer => {
      const cleanup: CleanupOptions = {
        tolerance: spec.cleanup?.tolerance ?? 24,
        edgeFeather: spec.cleanup?.edgeFeather ?? 1,
        punchInteriorHoles: spec.cleanup?.punchInteriorHoles ?? false,
        preserveEnclosedChildren: spec.cleanup?.preserveEnclosedChildren ?? true,
        defringe: spec.cleanup?.defringe ?? true,
        seedPoint: spec.cleanup?.seedPoint,
        bgColor: loaded.bgColor,
        useLocalCropBg: spec.cleanup?.useLocalCropBg,
        preserveMultiColorObject: spec.cleanup?.preserveMultiColorObject,
      };
      const previewDataUrl = renderLayerTransparentPng(loaded, spec.bbox, cleanup);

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
        previewDataUrl,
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

  const handleToggleAi = useCallback(
    (enabled: boolean) => {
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
    },
    []
  );

  const loadSourceUrl = useCallback(
    async (
      url: string,
      name: string,
      sampleId: string,
      presetId?: string
    ) => {
      setIsProcessing(true);
      setProcessingLabel('Loading source graphic...');
      setErrorBanner(null);
      setInfoBanner(null);
      setRefinementNote(null);
      setAiGeneratedCode(null);

      try {
        const loaded = await loadImageToCanvas(url);
        sourceCanvasRef.current = loaded;
        setSourceAsset({
          id: sampleId,
          name,
          url,
          width: loaded.width,
          height: loaded.height,
        });
        setCompConfig((prev) => ({
          ...prev,
          width: loaded.width,
          height: loaded.height,
        }));

        const sample = SAMPLE_SCENES.find((s) => s.id === presetId);
        if (sample) {
          const presetStagger = sample.defaultLayers.length >= 10 ? 3 : 6;
          const initialLayers = sample.defaultLayers.map((def, idx) => {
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

            return buildLayerFromSpec(
              loaded,
              {
                name: def.name,
                category: def.category,
                shape: def.shape,
                bbox,
                zIndex: def.zIndex,
                preset: def.preset,
                sourceMethod: 'ai-scan',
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
          });
          setLayers(initialLayers);
          setSelectedLayerId(initialLayers[initialLayers.length - 1]?.id ?? null);
        } else {
          // Run deterministic shape & object scan for custom or Shapes & UI sample
          const detected = runLocalShapeScan(loaded, 38);
          const scannedLayers = detected.map((reg, idx) => {
            const isObj = reg.category === 'object' || Boolean(reg.isMultiColorObject);
            return buildLayerFromSpec(
              loaded,
              {
                name: isObj
                  ? `Object ${idx + 1} (${reg.shape})`
                  : `${reg.shape.charAt(0).toUpperCase() + reg.shape.slice(1)} Layer ${idx + 1}`,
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
                cleanup: {
                  seedPoint: reg.seedPoint,
                  punchInteriorHoles: false,
                  preserveEnclosedChildren: true,
                  preserveMultiColorObject: isObj,
                },
              },
              idx * 6
            );
          });
          setLayers(scannedLayers);
          setSelectedLayerId(scannedLayers[0]?.id ?? null);
        }
      } catch (err) {
        setErrorBanner(
          err instanceof Error ? err.message : 'Unable to load source image.'
        );
      } finally {
        setIsProcessing(false);
      }
    },
    [buildLayerFromSpec]
  );

  // Load the uploaded Google Stitch graphic on first mount
  useEffect(() => {
    void loadSourceUrl(
      DEFAULT_STITCH_ASSET_URL,
      'Google Stitch — Build UI with AI',
      'google-stitch-thumbnail',
      'google-stitch-thumbnail'
    );
  }, [loadSourceUrl]);

  const handleSelectSample = (sampleId: string) => {
    setActiveSampleId(sampleId);
    if (sampleId === 'google-stitch-thumbnail') {
      void loadSourceUrl(
        DEFAULT_STITCH_ASSET_URL,
        'Google Stitch — Build UI with AI',
        'google-stitch-thumbnail',
        'google-stitch-thumbnail'
      );
    } else if (sampleId === 'flight-boarding-card') {
      void loadSourceUrl(
        DEFAULT_FLIGHT_ASSET_URL,
        'Flight Confirmation Graphic',
        'flight-boarding-card',
        'flight-boarding-card'
      );
    } else if (sampleId === 'ui-shapes-board') {
      const shapesUrl = createShapesAndUiSampleUrl();
      void loadSourceUrl(shapesUrl, 'UI & Geometric Shapes', 'ui-shapes-board');
    }
  };

  const handleUploadFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setActiveSampleId('custom-upload');
        void loadSourceUrl(reader.result, file.name, `upload-${Date.now()}`);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleQuickShapeScan = () => {
    const loaded = sourceCanvasRef.current;
    if (!loaded) return;
    setErrorBanner(null);
    setInfoBanner(null);

    const detected = runLocalShapeScan(loaded, 38);
    const filtered =
      scanFilter === 'all'
        ? detected
        : detected.filter((r) => r.category === scanFilter);

    const current = layersRef.current;
    const accumulated = [...current];
    let maxZ = current.reduce((m, l) => Math.max(m, l.zIndex), 0);
    const newLayers: ExtractedLayer[] = [];
    let firstExisting: ExtractedLayer | null = null;
    let skipped = 0;

    for (const reg of filtered) {
      const dup = findDuplicateCroppedLayer(reg.bbox, accumulated);
      if (dup) {
        skipped += 1;
        if (!firstExisting) firstExisting = dup;
        continue;
      }

      maxZ += 1;
      const idx = current.length + newLayers.length;
      const isObj = reg.category === 'object' || Boolean(reg.isMultiColorObject);
      const created = buildLayerFromSpec(
        loaded,
        {
          name: isObj
            ? `Object ${idx + 1} (${reg.shape})`
            : `${reg.shape.charAt(0).toUpperCase() + reg.shape.slice(1)} ${idx + 1}`,
          category: reg.category,
          shape: reg.shape,
          bbox: reg.bbox,
          zIndex: maxZ,
          preset:
            reg.shape === 'circle' || reg.shape === 'pill'
              ? 'pop-spring'
              : isObj
              ? 'scale-fade'
              : 'slide-up',
          sourceMethod: 'shape-scan',
          cleanup: {
            seedPoint: reg.seedPoint,
            punchInteriorHoles: false,
            preserveEnclosedChildren: true,
            preserveMultiColorObject: isObj,
          },
        },
        idx * compConfig.staggerFrames
      );
      newLayers.push(created);
      accumulated.push(created);
    }

    if (newLayers.length === 0) {
      if (firstExisting) setSelectedLayerId(firstExisting.id);
      setInfoBanner(
        'All detected elements are already cropped. Use Clear on Separated Layers to re-scan from scratch.'
      );
      return;
    }

    setLayers((prev) => [...prev, ...newLayers]);
    setSelectedLayerId(newLayers[0].id);
    if (skipped > 0) {
      setInfoBanner(
        `Added ${newLayers.length} new layer(s) (big objects first); skipped ${skipped} already-cropped element(s).`
      );
    }
  };

  const handleAiAutoScan = async () => {
    const loaded = sourceCanvasRef.current;
    if (!loaded) return;

    if (!aiEnabled) {
      setInfoBanner('AI Assist is Off. Enable AI On or run Quick Shape Scan (Local).');
      return;
    }

    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;

    setIsProcessing(true);
    setProcessingLabel('AI scanning UI elements, shapes, and objects...');
    setErrorBanner(null);
    setInfoBanner(null);

    try {
      const imageDataUrl = createResizedDataUrl(loaded, 1024);
      const res = await fetch('/api/ai/scan-layers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl, filterMode: scanFilter }),
        signal: controller.signal,
      });

      const payload = (await res.json()) as {
        error?: string;
        code?: string;
        layers?: Array<{
          name: string;
          category: ExtractedLayer['category'];
          shape: ExtractedLayer['shape'];
          ymin: number;
          xmin: number;
          ymax: number;
          xmax: number;
          zIndex: number;
          preset: MotionConfig['preset'];
          punchInteriorHoles: boolean;
          preserveEnclosedChildren: boolean;
          confidence?: number;
        }>;
      };

      if (!res.ok) {
        if (res.status === 429 || payload.code === 'QUOTA_EXCEEDED') {
          handleToggleAi(false);
          handleQuickShapeScan();
          setInfoBanner(
            payload.error ||
              'Gemini free-tier quota reached — switched to Local mode and scanned shapes locally.'
          );
          return;
        }
        throw new Error(payload.error || 'AI layer scan failed.');
      }

      const aiItems = payload.layers ?? [];
      if (aiItems.length === 0) {
        throw new Error('AI scan returned zero layers. Try Quick Shape Scan or Smart Select.');
      }

      const current = layersRef.current;
      const accumulated = [...current];
      let maxZ = current.reduce((m, l) => Math.max(m, l.zIndex), 0);
      const newLayers: ExtractedLayer[] = [];
      let firstExisting: ExtractedLayer | null = null;
      let skipped = 0;

      // Prioritize big complete objects first while preserving zIndex back-to-front ordering
      const sortedAiItems = [...aiItems].sort((a, b) => {
        const areaA = (a.xmax - a.xmin) * (a.ymax - a.ymin);
        const areaB = (b.xmax - b.xmin) * (b.ymax - b.ymin);
        return areaB - areaA;
      });

      for (const item of sortedAiItems) {
        const bbox = normalizedBoxToPixelBox(
          {
            ymin: item.ymin,
            xmin: item.xmin,
            ymax: item.ymax,
            xmax: item.xmax,
          },
          loaded.width,
          loaded.height
        );

        const dup = findDuplicateCroppedLayer(bbox, accumulated);
        if (dup) {
          skipped += 1;
          if (!firstExisting) firstExisting = dup;
          continue;
        }

        maxZ += 1;
        const idx = current.length + newLayers.length;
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
            confidence: item.confidence ?? 0.95,
            cleanup: {
              punchInteriorHoles: item.punchInteriorHoles,
              preserveEnclosedChildren: item.preserveEnclosedChildren,
              preserveMultiColorObject: item.category === 'object',
            },
          },
          idx * compConfig.staggerFrames
        );
        newLayers.push(created);
        accumulated.push(created);
      }

      if (newLayers.length === 0) {
        if (firstExisting) setSelectedLayerId(firstExisting.id);
        setInfoBanner(
          'All AI-detected elements are already cropped. Use Clear on Separated Layers to re-scan.'
        );
        return;
      }

      setLayers((prev) => [...prev, ...newLayers]);
      setSelectedLayerId(newLayers[0].id);
      if (skipped > 0) {
        setInfoBanner(
          `Added ${newLayers.length} new AI layer(s) (big objects first); skipped ${skipped} already-cropped element(s).`
        );
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      const parsedErr = parseGeminiApiError(err);
      if (parsedErr.code === 'QUOTA_EXCEEDED') {
        handleToggleAi(false);
        handleQuickShapeScan();
        setInfoBanner(parsedErr.userMessage);
        return;
      }
      setErrorBanner(
        `${parsedErr.userMessage} Quick Shape Scan and Smart Select remain available locally.`
      );
    } finally {
      if (aiAbortRef.current === controller) {
        aiAbortRef.current = null;
      }
      setIsProcessing(false);
    }
  };

  const handleSmartSelectClick = async (pxX: number, pxY: number) => {
    const loaded = sourceCanvasRef.current;
    if (!loaded) return;
    setErrorBanner(null);
    setInfoBanner(null);

    // 1. Object-first Smart Select (groups multi-color objects, prioritizes big objects, isolates enclosed UI pills when clicked)
    let localReg = runLocalSmartSelect(loaded, pxX, pxY, 36);
    const current = layersRef.current;

    if (localReg) {
      const duplicate = findDuplicateCroppedLayer(localReg.bbox, current);
      if (duplicate) {
        if (localReg.childCandidate && !findDuplicateCroppedLayer(localReg.childCandidate.bbox, current)) {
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

    const maxZ = current.reduce((m, l) => Math.max(m, l.zIndex), 0);

    let createdId: string | null = null;
    if (localReg) {
      const isObj = localReg.category === 'object' || Boolean(localReg.isMultiColorObject);
      const localLayer = buildLayerFromSpec(
        loaded,
        {
          name: isObj
            ? `Smart Object (${localReg.shape})`
            : `Smart Selected ${
                localReg.shape.charAt(0).toUpperCase() + localReg.shape.slice(1)
              }`,
          category: localReg.category,
          shape: localReg.shape,
          bbox: localReg.bbox,
          zIndex: maxZ + 1,
          preset: isObj ? 'scale-fade' : 'pop-spring',
          sourceMethod: 'smart-select',
          cleanup: {
            seedPoint: localReg.seedPoint,
            preserveEnclosedChildren: true,
            punchInteriorHoles: false,
            preserveMultiColorObject: isObj,
          },
        },
        current.length * compConfig.staggerFrames
      );
      createdId = localLayer.id;
      setLayers((prev) => [...prev, localLayer]);
      setSelectedLayerId(localLayer.id);
    }

    // 2. Semantic AI Smart Selection only when local segmentation missed or grabbed a tiny fragment (<1.2% of image)
    const totalPixels = Math.max(1, loaded.width * loaded.height);
    const localArea = localReg ? localReg.bbox.width * localReg.bbox.height : 0;
    const needsAiFallback = !localReg || localArea / totalPixels < 0.012;
    if (!aiEnabled || !needsAiFallback) return;

    const controller = new AbortController();
    aiAbortRef.current = controller;

    try {
      const imageDataUrl = createResizedDataUrl(loaded, 960);
      const xNorm = (pxX / loaded.width) * 1000;
      const yNorm = (pxY / loaded.height) * 1000;

      const res = await fetch('/api/ai/smart-select', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageDataUrl, xNorm, yNorm }),
        signal: controller.signal,
      });

      if (res.status === 429) {
        const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
        handleToggleAi(false);
        setInfoBanner(
          errPayload.error ||
            'Gemini free-tier quota reached — switched to Local mode. Local Smart Select remains active.'
        );
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as {
        selection?: {
          name: string;
          category: ExtractedLayer['category'];
          shape: ExtractedLayer['shape'];
          ymin: number;
          xmin: number;
          ymax: number;
          xmax: number;
          preset: MotionConfig['preset'];
          punchInteriorHoles: boolean;
          preserveEnclosedChildren: boolean;
        };
      };
      const sel = data.selection;
      if (!sel) return;

      const aiBbox = normalizedBoxToPixelBox(
        { ymin: sel.ymin, xmin: sel.xmin, ymax: sel.ymax, xmax: sel.xmax },
        loaded.width,
        loaded.height
      );

      // Re-crop check against other existing layers using AI's refined box
      const otherLayers = layersRef.current.filter((l) => l.id !== createdId);
      const dupAi = findDuplicateCroppedLayer(aiBbox, otherLayers);
      if (dupAi) {
        if (createdId) {
          setLayers((prev) => prev.filter((l) => l.id !== createdId));
        }
        setSelectedLayerId(dupAi.id);
        setInfoBanner(
          `Already cropped: selected existing "${dupAi.name}" layer (duplicate crop prevented).`
        );
        return;
      }

      // Compute seed point relative to AI bounding box
      const localSeed = {
        x: Math.max(0, Math.min(aiBbox.width - 1, pxX - aiBbox.x)),
        y: Math.max(0, Math.min(aiBbox.height - 1, pxY - aiBbox.y)),
      };

      const refinedCleanup: CleanupOptions = {
        tolerance: 36,
        edgeFeather: 1,
        punchInteriorHoles: sel.punchInteriorHoles,
        preserveEnclosedChildren: sel.preserveEnclosedChildren,
        defringe: true,
        seedPoint: localSeed,
        bgColor: loaded.bgColor,
      };
      const previewDataUrl = renderLayerTransparentPng(loaded, aiBbox, refinedCleanup);

      if (createdId) {
        setLayers((prev) =>
          prev.map((l) =>
            l.id === createdId
              ? {
                  ...l,
                  name: sel.name,
                  category: sel.category,
                  shape: sel.shape,
                  bbox: aiBbox,
                  cleanup: refinedCleanup,
                  motion: { ...l.motion, preset: sel.preset },
                  previewDataUrl,
                }
              : l
          )
        );
      } else {
        const newAiLayer = buildLayerFromSpec(
          loaded,
          {
            name: sel.name,
            category: sel.category,
            shape: sel.shape,
            bbox: aiBbox,
            zIndex: maxZ + 1,
            preset: sel.preset,
            sourceMethod: 'smart-select',
            cleanup: refinedCleanup,
          },
          otherLayers.length * compConfig.staggerFrames
        );
        setLayers((prev) => [...prev, newAiLayer]);
        setSelectedLayerId(newAiLayer.id);
      }
    } catch {
      // Keep local Smart Selection result silently if AI endpoint is unavailable or aborted
    } finally {
      if (aiAbortRef.current === controller) {
        aiAbortRef.current = null;
      }
    }
  };

  const handleManualBoxCreate = (bbox: PixelBox) => {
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
    const created = buildLayerFromSpec(
      loaded,
      {
        name: `Cropped ${labelShape} ${layersRef.current.length + 1}`,
        category: analysis.category,
        shape: analysis.shape,
        bbox,
        zIndex: maxZ + 1,
        preset: analysis.shape === 'circle' || analysis.shape === 'pill' ? 'pop-spring' : 'scale-fade',
        sourceMethod: 'manual-crop',
        cleanup: analysis.cleanup,
      },
      layersRef.current.length * compConfig.staggerFrames
    );
    setLayers((prev) => [...prev, created]);
    setSelectedLayerId(created.id);
  };

  const handleUpdateLayerBox = (id: string, bbox: PixelBox, commit = true) => {
    const loaded = sourceCanvasRef.current;
    setLayers((prev) =>
      prev.map((layer) => {
        if (layer.id !== id) return layer;
        if (!commit) {
          return { ...layer, bbox };
        }
        const previewDataUrl = loaded
          ? renderLayerTransparentPng(loaded, bbox, layer.cleanup)
          : layer.previewDataUrl;
        return { ...layer, bbox, previewDataUrl };
      })
    );
  };

  const handleDownloadLayerPng = useCallback(
    (layer: ExtractedLayer, indexHint?: number) => {
      const loaded = sourceCanvasRef.current;
      const url =
        layer.previewDataUrl ||
        (loaded ? renderLayerTransparentPng(loaded, layer.bbox, layer.cleanup) : '');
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
    const loaded = sourceCanvasRef.current;
    setLayers((prev) =>
      prev.map((layer) => {
        if (layer.id !== id) return layer;
        const nextCleanup = { ...layer.cleanup, ...patch };
        const previewDataUrl = loaded
          ? renderLayerTransparentPng(loaded, layer.bbox, nextCleanup)
          : layer.previewDataUrl;
        return { ...layer, cleanup: nextCleanup, previewDataUrl };
      })
    );
  };

  const handleAiRefineLayer = async (id: string) => {
    if (!aiEnabled) {
      setInfoBanner('AI Assist is Off. Toggle AI On to use AI Refine.');
      return;
    }
    const layer = layersRef.current.find((l) => l.id === id);
    const loaded = sourceCanvasRef.current;
    if (!layer || !loaded || !layer.previewDataUrl) return;

    aiAbortRef.current?.abort();
    const controller = new AbortController();
    aiAbortRef.current = controller;

    setIsRefining(true);
    setRefinementNote(null);
    setErrorBanner(null);

    try {
      const res = await fetch('/api/ai/refine-layer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cropDataUrl: layer.previewDataUrl,
          layerName: layer.name,
        }),
        signal: controller.signal,
      });
      const data = (await res.json()) as {
        error?: string;
        code?: string;
        refinement?: {
          tolerance: number;
          edgeFeather: number;
          punchInteriorHoles: boolean;
          preserveEnclosedChildren: boolean;
          defringe: boolean;
          suggestedName: string;
          notes: string;
        };
      };
      if (!res.ok || !data.refinement) {
        if (res.status === 429 || data.code === 'QUOTA_EXCEEDED') {
          handleToggleAi(false);
          setInfoBanner(
            data.error ||
              'Gemini free-tier quota reached — switched to Local mode. Adjust Edge Cleanup sliders manually anytime.'
          );
          return;
        }
        throw new Error(data.error || 'AI Refine failed.');
      }

      const ref = data.refinement;
      const nextCleanup: CleanupOptions = {
        ...layer.cleanup,
        tolerance: ref.tolerance,
        edgeFeather: ref.edgeFeather,
        punchInteriorHoles: ref.punchInteriorHoles,
        preserveEnclosedChildren: ref.preserveEnclosedChildren,
        defringe: ref.defringe,
      };
      const previewDataUrl = renderLayerTransparentPng(loaded, layer.bbox, nextCleanup);

      setLayers((prev) =>
        prev.map((l) =>
          l.id === id
            ? {
                ...l,
                name: ref.suggestedName || l.name,
                cleanup: nextCleanup,
                previewDataUrl,
              }
            : l
        )
      );
      setRefinementNote(ref.notes);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setRefinementNote('AI refinement stopped.');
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
      setIsRefining(false);
    }
  };

  const handleExportMp4 = async () => {
    mp4AbortRef.current?.abort();
    const controller = new AbortController();
    mp4AbortRef.current = controller;

    setIsExportingMp4(true);
    setMp4Progress(2);
    setMp4Phase('Preparing frames...');
    setErrorBanner(null);

    try {
      await exportCompositionToMp4({
        layers: layersRef.current,
        config: compConfig,
        projectName: sourceAsset?.name ?? 'layer-motion-animation',
        onProgress: (pct, phase) => {
          setMp4Progress(pct);
          setMp4Phase(phase);
        },
        signal: controller.signal,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (
        (err instanceof DOMException && err.name === 'AbortError') ||
        msg === 'MP4 export cancelled.'
      ) {
        setInfoBanner('MP4 export cancelled.');
      } else {
        setErrorBanner(msg || 'Failed to export MP4 video.');
      }
    } finally {
      if (mp4AbortRef.current === controller) {
        mp4AbortRef.current = null;
      }
      setIsExportingMp4(false);
    }
  };

  const handleCancelMp4 = () => {
    mp4AbortRef.current?.abort();
    mp4AbortRef.current = null;
    setIsExportingMp4(false);
  };

  const handleMoveLayerZ = (id: string, direction: 'up' | 'down') => {
    setLayers((prev) => {
      const sorted = [...prev].sort((a, b) => a.zIndex - b.zIndex);
      const idx = sorted.findIndex((l) => l.id === id);
      if (idx < 0) return prev;
      const swapIdx = direction === 'up' ? idx + 1 : idx - 1;
      if (swapIdx < 0 || swapIdx >= sorted.length) return prev;

      const copy = [...sorted];
      const temp = copy[idx];
      copy[idx] = copy[swapIdx];
      copy[swapIdx] = temp;

      return copy.map((l, i) => ({ ...l, zIndex: i + 1 }));
    });
  };

  const handleApplyStagger = (staggerFrames: number) => {
    setLayers((prev) => {
      const sorted = [...prev].sort((a, b) => a.zIndex - b.zIndex);
      const map = new Map(
        sorted.map((l, idx) => [l.id, idx * staggerFrames])
      );
      return prev.map((l) => ({
        ...l,
        motion: { ...l.motion, startFrame: map.get(l.id) ?? l.motion.startFrame },
      }));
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
    <div className="h-screen w-screen flex flex-col bg-[#090A0D] text-zinc-100 overflow-hidden">
      {/* Top Bar Contract: 3 zones separated by gap-8 on desktop */}
      <header className="h-13 px-2.5 sm:px-3 md:px-5 border-b border-white/[0.07] bg-[#0B0C10] flex items-center justify-between gap-1.5 sm:gap-3 md:gap-8 shrink-0">
        {/* Zone 1: Single text element wordmark */}
        <a
          href="/"
          className="font-display text-sm sm:text-base md:text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          LayerMotion
        </a>

        {/* Zone 2: Clean single-line workspace navigation */}
        <nav className="flex items-center gap-2 sm:gap-5 md:gap-7 text-[11px] sm:text-xs md:text-sm font-medium min-w-0">
          <button
            type="button"
            onClick={() => setWorkspaceMode('canvas')}
            className={`flex items-center gap-1 sm:gap-1.5 py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              workspaceMode === 'canvas'
                ? 'border-orange-500 text-white'
                : 'border-transparent text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <Layers className="w-3.5 h-3.5 md:w-4 md:h-4 shrink-0" />
            <span>Scan</span>
            <span className="hidden sm:inline">&amp; Crop</span>
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceMode('remotion')}
            className={`flex items-center gap-1 sm:gap-1.5 py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              workspaceMode === 'remotion'
                ? 'border-orange-500 text-white'
                : 'border-transparent text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <Play className="w-3.5 h-3.5 md:w-4 md:h-4 shrink-0" />
            <span>Remotion</span>
            <span className="hidden sm:inline">Stage</span>
          </button>
          <button
            type="button"
            onClick={() => setWorkspaceMode('code')}
            className={`flex items-center gap-1 sm:gap-1.5 py-1.5 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              workspaceMode === 'code'
                ? 'border-orange-500 text-white'
                : 'border-transparent text-zinc-400 hover:text-zinc-100'
            }`}
          >
            <Code2 className="w-3.5 h-3.5 md:w-4 md:h-4 shrink-0" />
            <span className="sm:hidden">Code</span>
            <span className="hidden sm:inline">Image → Code</span>
          </button>
        </nav>

        {/* Zone 3: Primary CTA */}
        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={() => setExportModalOpen(true)}
            className="flex items-center gap-1 sm:gap-1.5 md:gap-2 px-2.5 sm:px-3 md:px-4 py-1.5 md:py-2 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 font-semibold text-[11px] sm:text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>Export</span>
            <span className="hidden sm:inline">Layer Pack</span>
          </button>
        </div>
      </header>

      {/* Non-blocking Error & Info Banners */}
      {errorBanner && (
        <div className="px-4 py-2 bg-rose-950/60 border-b border-rose-500/30 flex items-center justify-between gap-4 text-xs text-rose-200 shrink-0">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{errorBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            aria-label="Dismiss alert"
            className="p-1 text-rose-300 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {infoBanner && !errorBanner && (
        <div
          role="status"
          className="px-4 py-2 bg-[#141720] border-b border-white/[0.08] flex items-center justify-between gap-4 text-xs text-zinc-200 shrink-0"
        >
          <div className="flex items-center gap-2">
            <Info className="w-4 h-4 text-sky-400 shrink-0" />
            <span>{infoBanner}</span>
          </div>
          <button
            type="button"
            onClick={() => setInfoBanner(null)}
            aria-label="Dismiss notice"
            className="p-1 text-zinc-400 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Main 3-Pane Studio */}
      <main className="flex-1 min-h-0 flex overflow-hidden relative">
        {/* Mobile/Tablet Drawer Scrim */}
        {(leftSidebarOpen || rightSidebarOpen) && (
          <div
            aria-hidden="true"
            onClick={() => {
              setLeftSidebarOpen(false);
              setRightSidebarOpen(false);
            }}
            className="fixed inset-0 z-50 bg-black/60 lg:hidden"
          />
        )}

        <LeftToolRail
          isOpen={leftSidebarOpen}
          onClose={() => setLeftSidebarOpen(false)}
          aiEnabled={aiEnabled}
          onToggleAi={handleToggleAi}
          onStopAi={handleStopAi}
          activeSampleId={activeSampleId}
          onSelectSample={handleSelectSample}
          onUploadFile={handleUploadFile}
          scanFilter={scanFilter}
          onScanFilterChange={setScanFilter}
          onAiAutoScan={() => void handleAiAutoScan()}
          onQuickShapeScan={handleQuickShapeScan}
          isProcessing={isProcessing}
          layers={layers}
          selectedLayerId={selectedLayerId}
          onSelectLayer={(id) => {
            setSelectedLayerId(id);
            setRefinementNote(null);
          }}
          onToggleVisibility={(id) =>
            setLayers((prev) =>
              prev.map((l) => (l.id === id ? { ...l, visible: !l.visible } : l))
            )
          }
          onMoveLayerZ={handleMoveLayerZ}
          onDeleteLayer={(id) => {
            setLayers((prev) => prev.filter((l) => l.id !== id));
            if (selectedLayerId === id) setSelectedLayerId(null);
          }}
          onClearAllLayers={() => {
            setLayers([]);
            setSelectedLayerId(null);
            setRefinementNote(null);
            setInfoBanner(null);
          }}
        />

        {workspaceMode === 'canvas' ? (
          <CanvasWorkspace
            leftOpen={leftSidebarOpen}
            rightOpen={rightSidebarOpen}
            onToggleLeft={() => setLeftSidebarOpen((v) => !v)}
            onToggleRight={() => setRightSidebarOpen((v) => !v)}
            sourceAsset={sourceAsset}
            layers={layers}
            selectedLayerId={selectedLayerId}
            toolMode={toolMode}
            onToolModeChange={setToolMode}
            onSelectLayer={(id) => {
              setSelectedLayerId(id);
              setRefinementNote(null);
            }}
            onSmartSelectClick={(x, y) => void handleSmartSelectClick(x, y)}
            onManualBoxCreate={handleManualBoxCreate}
            onUpdateLayerBox={handleUpdateLayerBox}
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
            layers={layers}
            config={compConfig}
            selectedLayerId={selectedLayerId}
            onSelectLayer={setSelectedLayerId}
            onUpdateConfig={(patch) =>
              setCompConfig((prev) => ({ ...prev, ...patch }))
            }
            onUpdateLayerStartFrame={(id, startFrame) =>
              setLayers((prev) =>
                prev.map((l) =>
                  l.id === id
                    ? { ...l, motion: { ...l.motion, startFrame } }
                    : l
                )
              )
            }
            onApplyStagger={handleApplyStagger}
            onExportMp4={() => void handleExportMp4()}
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
              setLayers((prev) =>
                prev.map((l) => (l.id === id ? { ...l, ...patch } : l))
              )
            }
            onUpdateCleanup={handleUpdateCleanup}
            onUpdateMotion={(id, patch) =>
              setLayers((prev) =>
                prev.map((l) =>
                  l.id === id ? { ...l, motion: { ...l.motion, ...patch } } : l
                )
              )
            }
            onAiRefineLayer={(id) => void handleAiRefineLayer(id)}
            onStopAi={handleStopAi}
            onDownloadLayerPng={(layer) => handleDownloadLayerPng(layer)}
            isRefining={isRefining}
            refinementNote={refinementNote}
          />
        )}
      </main>

      <ExportModal
        isOpen={exportModalOpen}
        onClose={() => setExportModalOpen(false)}
        layers={layers}
        config={compConfig}
        onDownloadSingle={(layer, index) => handleDownloadLayerPng(layer, index)}
        onDownloadZipBundle={() =>
          exportRemotionZipBundle(
            layers,
            compConfig,
            sourceAsset?.name ?? 'layer-motion-project'
          )
        }
        onDownloadMp4={handleExportMp4}
        onCancelMp4={handleCancelMp4}
        isExportingMp4={isExportingMp4}
        mp4Progress={mp4Progress}
        mp4Phase={mp4Phase}
      />
    </div>
  );
}
