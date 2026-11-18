import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Download,
  FileArchive,
  FolderTree,
  Lock,
  Video,
  X,
} from 'lucide-react';
import type { CompositionConfig, ExtractedLayer } from '../types/layers';
import {
  buildBatchZipPlan,
  selectAllBatchLayers,
  toggleBatchLayerSelection,
  type BatchZipOrganization,
} from '../utils/batchExport';
import { generateRemotionCode, sanitizeLayerFilename } from '../utils/remotionCodegen';
import { formatElapsedTime, type ExportStageDetail } from '../utils/videoExportHelpers';
import type { VideoExportFormat } from '../utils/videoRenderer';
import { ExportStudioView, type ExportMilestoneItem } from './ExportStudioView';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  layers: ExtractedLayer[];
  config: CompositionConfig;
  projectName?: string;
  onDownloadSingle: (layer: ExtractedLayer, index: number) => void;
  onDownloadZipBundle: (onDetail?: (detail: ExportStageDetail) => void) => Promise<void>;
  onDownloadBatchZip: (
    selectedIds: ReadonlySet<string>,
    organization: BatchZipOrganization,
    onDetail?: (detail: ExportStageDetail) => void
  ) => Promise<void>;
  onDownloadVideo: (format: VideoExportFormat) => Promise<void>;
  onCancelMp4: () => void;
  onPauseMp4?: () => void;
  onResumeMp4?: () => void;
  onReturnToStudio?: () => void;
  isExportingMp4: boolean;
  isExportPaused?: boolean;
  mp4Progress: number;
  mp4Phase: string;
  exportDetail: ExportStageDetail | null;
  exportError: string | null;
  onDismissExportError: () => void;
  onClearExportDetail?: () => void;
  onZipStateChange?: (zipping: boolean) => void;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  onClose,
  layers,
  config,
  projectName = 'LayerMotion Scene',
  onDownloadSingle,
  onDownloadZipBundle,
  onDownloadBatchZip,
  onDownloadVideo,
  onCancelMp4,
  onPauseMp4,
  onResumeMp4,
  onReturnToStudio,
  isExportingMp4,
  isExportPaused = false,
  mp4Progress,
  mp4Phase,
  exportDetail,
  exportError,
  onDismissExportError,
  onClearExportDetail,
  onZipStateChange,
}) => {
  const [activeTab, setActiveTab] = useState<'assets' | 'batch' | 'code'>('assets');
  const [videoFormat, setVideoFormat] = useState<VideoExportFormat>('mp4');
  const [copied, setCopied] = useState(false);
  const [isZipping, setIsZipping] = useState(false);
  const [zipDetail, setZipDetail] = useState<ExportStageDetail | null>(null);
  const [zipError, setZipError] = useState<string | null>(null);
  const [downloadedSingleName, setDownloadedSingleName] = useState<string | null>(null);
  const [lockNudge, setLockNudge] = useState(false);
  const [milestones, setMilestones] = useState<ExportMilestoneItem[]>([]);
  const [batchOrganization, setBatchOrganization] =
    useState<BatchZipOrganization>('by-category');
  const [batchSelectedIds, setBatchSelectedIds] = useState<Set<string>>(() => new Set());
  const batchInitializedRef = useRef(false);
  const lastMilestoneRef = useRef<string>('');
  const milestoneSeqRef = useRef<number>(0);

  const activeLayers = useMemo(
    () =>
      [...layers]
        .filter((l) => l.visible && l.previewDataUrl)
        .sort((a, b) => a.zIndex - b.zIndex),
    [layers]
  );

  useEffect(() => {
    if (!isOpen) {
      batchInitializedRef.current = false;
      return;
    }
    const validIds = new Set(activeLayers.map((l) => l.id));
    if (!batchInitializedRef.current) {
      batchInitializedRef.current = true;
      setBatchSelectedIds(selectAllBatchLayers(activeLayers));
      return;
    }
    setBatchSelectedIds((prev) => {
      const next = new Set<string>();
      for (const id of prev) {
        if (validIds.has(id)) next.add(id);
      }
      return next;
    });
  }, [isOpen, activeLayers]);

  const batchPlan = useMemo(
    () =>
      buildBatchZipPlan({
        layers: activeLayers,
        selectedIds: batchSelectedIds,
        projectName,
        organization: batchOrganization,
      }),
    [activeLayers, batchSelectedIds, projectName, batchOrganization]
  );

  const batchPathByLayerId = useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of batchPlan.entries) {
      map.set(entry.layer.id, entry.archivePath);
    }
    return map;
  }, [batchPlan]);

  const isExportLocked = (isExportingMp4 && !isExportPaused) || isZipping;

  const triggerLockNudge = useCallback(() => {
    setLockNudge(true);
    window.setTimeout(() => setLockNudge(false), 450);
  }, []);

  const activeDetail: ExportStageDetail | null = useMemo(() => {
    if (isZipping && zipDetail) return zipDetail;
    if (exportDetail) return exportDetail;
    if (zipDetail) return zipDetail;
    if (isExportingMp4) {
      return {
        kind: 'video',
        formatLabel: videoFormat.toUpperCase(),
        step: 'encoding',
        pct: mp4Progress,
        title: 'Exporting Video',
        detail: mp4Phase || 'Processing...',
      };
    }
    return null;
  }, [isZipping, zipDetail, exportDetail, isExportingMp4, videoFormat, mp4Progress, mp4Phase]);

  useEffect(() => {
    if (!activeDetail) {
      setMilestones([]);
      lastMilestoneRef.current = '';
      return;
    }
    const text = activeDetail.milestone || activeDetail.title;
    if (!text || text === lastMilestoneRef.current) return;
    lastMilestoneRef.current = text;
    milestoneSeqRef.current += 1;
    const elapsedLabel = formatElapsedTime(activeDetail.elapsedMs ?? 0);
    setMilestones((prev) => {
      if (activeDetail.step === 'preparing' && activeDetail.pct <= 5) {
        return [{ id: milestoneSeqRef.current, text, elapsedLabel }];
      }
      return [...prev.slice(-7), { id: milestoneSeqRef.current, text, elapsedLabel }];
    });
  }, [activeDetail]);

  const handleSafeClose = useCallback(() => {
    if (isExportLocked) {
      triggerLockNudge();
      return;
    }
    if (isExportingMp4 && isExportPaused) {
      onReturnToStudio?.();
      return;
    }
    if (activeDetail?.step === 'done') {
      setZipDetail(null);
      onClearExportDetail?.();
    }
    onClose();
  }, [
    isExportLocked,
    isExportingMp4,
    isExportPaused,
    onReturnToStudio,
    triggerLockNudge,
    activeDetail?.step,
    onClearExportDetail,
    onClose,
  ]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        handleSafeClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, handleSafeClose]);

  if (!isOpen) return null;

  const remotionCode = generateRemotionCode(layers, config);

  const handleCopyCode = async () => {
    try {
      await navigator.clipboard.writeText(remotionCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback ignored
    }
  };

  const handleZip = async () => {
    setIsZipping(true);
    onZipStateChange?.(true);
    setZipError(null);
    setMilestones([]);
    lastMilestoneRef.current = '';
    onClearExportDetail?.();
    onDismissExportError();
    try {
      await onDownloadZipBundle((detail) => setZipDetail(detail));
    } catch (err) {
      setZipError(err instanceof Error ? err.message : 'Failed to build Remotion ZIP pack.');
      setZipDetail(null);
    } finally {
      setIsZipping(false);
      onZipStateChange?.(false);
    }
  };

  const handleBatchZip = async () => {
    if (batchSelectedIds.size === 0) {
      setZipError('Select at least one layer to download a Batch PNG ZIP.');
      return;
    }
    setIsZipping(true);
    onZipStateChange?.(true);
    setZipError(null);
    setMilestones([]);
    lastMilestoneRef.current = '';
    onClearExportDetail?.();
    onDismissExportError();
    try {
      await onDownloadBatchZip(batchSelectedIds, batchOrganization, (detail) =>
        setZipDetail(detail)
      );
    } catch (err) {
      setZipError(err instanceof Error ? err.message : 'Failed to build batch PNG ZIP.');
      setZipDetail(null);
    } finally {
      setIsZipping(false);
      onZipStateChange?.(false);
    }
  };

  const handleSingleClick = (layer: ExtractedLayer, index: number) => {
    setZipError(null);
    onDismissExportError();
    onDownloadSingle(layer, index);
    const filename = sanitizeLayerFilename(layer.name, index);
    setDownloadedSingleName(filename);
    setTimeout(() => {
      setDownloadedSingleName((curr) => (curr === filename ? null : curr));
    }, 2400);
  };

  const combinedError = exportError || zipError;
  const showStudioView = Boolean(activeDetail);
  const selectedBatchCount = batchPlan.entries.length;
  const allBatchSelected =
    activeLayers.length > 0 && selectedBatchCount === activeLayers.length;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Export transparent assets and Remotion code"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleSafeClose();
      }}
      className="fixed inset-0 z-[70] bg-zinc-950/75 dark:bg-black/85 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-4xl max-h-[90vh] bg-white dark:bg-[#0E1014] border border-zinc-200 dark:border-white/[0.08] rounded-2xl flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-zinc-200 dark:border-white/[0.06] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="font-display text-base font-semibold text-zinc-900 dark:text-zinc-100">
              {showStudioView
                ? activeDetail?.step === 'done'
                  ? 'Export Ready'
                  : isExportPaused
                  ? `Export Paused (${activeDetail?.formatLabel ?? ''})`
                  : `Exporting ${activeDetail?.formatLabel ?? ''} Studio View`
                : 'Export Transparent Layer Pack'}
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 font-mono tabular-nums">
              {activeLayers.length} transparent PNG assets · {config.width}×{config.height} ·{' '}
              {config.fps} fps
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {!showStudioView && (
              <>
                <div className="flex items-center rounded-lg bg-zinc-100 dark:bg-[#151820] p-0.5 gap-0.5">
                  {(['mp4', 'webm', 'gif'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() => setVideoFormat(fmt)}
                      aria-pressed={videoFormat === fmt}
                      className={`px-2 py-1 rounded-md text-[11px] font-medium uppercase transition-colors cursor-pointer ${
                        videoFormat === fmt
                          ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                          : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                      }`}
                    >
                      {fmt}
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={activeLayers.length === 0 || isZipping}
                    onClick={() => {
                      setZipError(null);
                      setZipDetail(null);
                      setMilestones([]);
                      lastMilestoneRef.current = '';
                      onDismissExportError();
                      void onDownloadVideo(videoFormat);
                    }}
                    className="flex items-center gap-1.5 ml-0.5 px-3 py-1.5 rounded-md bg-white hover:bg-zinc-50 text-zinc-900 dark:bg-[#1E222D] dark:hover:bg-[#262B38] dark:text-zinc-100 disabled:opacity-45 font-medium text-xs transition-colors whitespace-nowrap cursor-pointer shadow-xs dark:shadow-none"
                  >
                    <Video className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>
                      {videoFormat === 'webm'
                        ? 'WebM (Alpha)'
                        : videoFormat === 'gif'
                        ? 'Animated GIF'
                        : 'MP4 Video'}
                    </span>
                  </button>
                </div>
                <button
                  type="button"
                  disabled={isZipping || isExportingMp4 || activeLayers.length === 0}
                  onClick={handleZip}
                  className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 disabled:opacity-45 font-semibold text-xs transition-colors whitespace-nowrap cursor-pointer"
                >
                  <FileArchive className="w-4 h-4" />
                  <span>Download Remotion Pack (.zip)</span>
                </button>
              </>
            )}

            <button
              type="button"
              disabled={isExportLocked}
              onClick={handleSafeClose}
              aria-label={
                isExportLocked ? 'Export locked until completion or cancellation' : 'Close export modal'
              }
              title={
                isExportLocked ? 'Cancel export below before closing' : 'Close export modal'
              }
              className={`p-2 rounded-lg transition-colors ${
                isExportLocked
                  ? 'text-zinc-400 dark:text-zinc-600 cursor-not-allowed'
                  : 'text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-white dark:hover:bg-white/[0.06] cursor-pointer'
              }`}
            >
              {isExportLocked ? <Lock className="w-4 h-4" /> : <X className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Inline Error Feedback */}
        {combinedError && (
          <div className="px-4 sm:px-6 py-2.5 bg-rose-50 dark:bg-rose-950/50 border-b border-rose-200 dark:border-rose-500/25 flex items-center justify-between gap-3 text-xs text-rose-800 dark:text-rose-200">
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <span className="truncate">{combinedError}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setZipError(null);
                onDismissExportError();
              }}
              aria-label="Dismiss export error"
              className="p-1 text-rose-600 hover:text-rose-900 dark:text-rose-300 dark:hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Active / Completed Animated Studio View OR Asset, Batch & TSX Browser */}
        {showStudioView && activeDetail ? (
          <ExportStudioView
            detail={activeDetail}
            config={config}
            projectName={projectName}
            isExporting={isExportingMp4 || isZipping}
            isPaused={isExportPaused}
            lockNudge={lockNudge}
            milestones={milestones}
            onPause={isExportingMp4 && !isExportPaused ? onPauseMp4 : undefined}
            onResume={isExportingMp4 && isExportPaused ? onResumeMp4 : undefined}
            onReturnToStudio={isExportingMp4 && isExportPaused ? onReturnToStudio : undefined}
            onCancel={isExportingMp4 ? onCancelMp4 : undefined}
            onBackToAssets={() => {
              setZipDetail(null);
              onClearExportDetail?.();
            }}
            onDoneClose={handleSafeClose}
          />
        ) : (
          <>
            {/* Sub-tabs */}
            <div className="px-6 py-2.5 border-b border-zinc-200 dark:border-white/[0.06] bg-zinc-50 dark:bg-[#0B0C10] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 p-0.5 bg-zinc-200/70 dark:bg-[#151820] rounded-lg">
                <button
                  type="button"
                  onClick={() => setActiveTab('assets')}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    activeTab === 'assets'
                      ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                      : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  Transparent PNGs ({activeLayers.length})
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('batch')}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    activeTab === 'batch'
                      ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                      : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  Batch PNGs (.zip)
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('code')}
                  className={`px-3 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                    activeTab === 'code'
                      ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                      : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  Remotion Composition (.tsx)
                </button>
              </div>

              {downloadedSingleName && activeTab === 'assets' && (
                <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                  <Check className="w-3 h-3" />
                  Downloaded {downloadedSingleName}
                </span>
              )}

              {activeTab === 'batch' && activeLayers.length > 0 && (
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xs font-mono text-zinc-600 dark:text-zinc-400 tabular-nums">
                    {selectedBatchCount} of {activeLayers.length} selected
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setBatchSelectedIds(
                        allBatchSelected ? new Set() : selectAllBatchLayers(activeLayers)
                      )
                    }
                    className="px-2.5 py-1 rounded-md border border-zinc-200 dark:border-white/[0.08] bg-white hover:bg-zinc-100 dark:bg-[#151820] dark:hover:bg-[#1E222D] text-xs font-medium text-zinc-700 dark:text-zinc-200 transition-colors cursor-pointer"
                  >
                    {allBatchSelected ? 'Clear Selection' : 'Select All'}
                  </button>
                  <div className="flex items-center gap-1 text-xs">
                    <FolderTree className="w-3.5 h-3.5 text-zinc-400" aria-hidden="true" />
                    <label className="sr-only" htmlFor="batch-zip-folder-org">
                      ZIP folder structure
                    </label>
                    <select
                      id="batch-zip-folder-org"
                      value={batchOrganization}
                      onChange={(e) =>
                        setBatchOrganization(e.target.value as BatchZipOrganization)
                      }
                      className="px-2 py-1 rounded-md border border-zinc-200 dark:border-white/[0.08] bg-white dark:bg-[#151820] text-xs text-zinc-700 dark:text-zinc-200 focus:border-orange-500 focus:outline-none cursor-pointer"
                    >
                      <option value="by-category">Folders by Category</option>
                      <option value="flat">Single Folder (pngs/)</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    disabled={selectedBatchCount === 0 || isZipping || isExportingMp4}
                    onClick={handleBatchZip}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 disabled:opacity-45 font-semibold text-xs transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
                  >
                    <FileArchive className="w-3.5 h-3.5" />
                    <span>Download Batch ZIP ({selectedBatchCount})</span>
                  </button>
                </div>
              )}

              {activeTab === 'code' && (
                <button
                  type="button"
                  onClick={handleCopyCode}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-100 hover:bg-zinc-200 text-zinc-700 dark:bg-[#151820] dark:hover:bg-[#1E222D] dark:text-zinc-200 text-xs cursor-pointer"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-500 dark:text-emerald-400" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      Copy TSX
                    </>
                  )}
                </button>
              )}
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-6">
              {activeTab === 'assets' ? (
                activeLayers.length === 0 ? (
                  <div className="py-12 text-center text-sm text-zinc-500 dark:text-zinc-400">
                    No visible layers to export. Scan or Smart Select an element first.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {activeLayers.map((layer, index) => (
                      <div
                        key={layer.id}
                        className="rounded-lg border border-zinc-200 dark:border-white/[0.08] bg-zinc-50 dark:bg-[#0B0D11] overflow-hidden flex flex-col"
                      >
                        <div className="h-32 checkerboard-bg p-3 flex items-center justify-center border-b border-zinc-200 dark:border-white/[0.07]">
                          <img
                            src={layer.previewDataUrl}
                            alt={layer.name}
                            className="max-w-full max-h-full object-contain"
                          />
                        </div>
                        <div className="p-3 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">
                              {layer.name}
                            </div>
                            <div className="text-[11px] font-mono text-zinc-500 truncate tabular-nums">
                              {sanitizeLayerFilename(layer.name, index)} ·{' '}
                              {Math.round(layer.bbox.width)}×{Math.round(layer.bbox.height)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleSingleClick(layer, index)}
                            aria-label={`Download ${layer.name} PNG`}
                            className="p-2 rounded-md border border-zinc-200 dark:border-white/[0.09] hover:border-orange-500 text-zinc-700 hover:text-orange-600 dark:text-zinc-200 dark:hover:text-orange-400 transition-colors shrink-0 cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )
              ) : activeTab === 'batch' ? (
                activeLayers.length === 0 ? (
                  <div className="py-12 text-center text-sm text-zinc-500 dark:text-zinc-400">
                    No visible layers to batch export. Scan or Smart Select an element first.
                  </div>
                ) : (
                  <div className="space-y-3">
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      Choose which transparent layer PNGs to bundle into{' '}
                      <span className="font-mono text-zinc-700 dark:text-zinc-200">
                        {batchPlan.zipFilename}
                      </span>{' '}
                      alongside <span className="font-mono">batch-manifest.json</span>.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                      {activeLayers.map((layer, index) => {
                        const isChecked = batchSelectedIds.has(layer.id);
                        const archivePath =
                          batchPathByLayerId.get(layer.id) ??
                          sanitizeLayerFilename(layer.name, index);
                        return (
                          <div
                            key={layer.id}
                            className={`rounded-lg border overflow-hidden flex flex-col transition-colors ${
                              isChecked
                                ? 'border-orange-500/80 bg-orange-500/[0.04] dark:bg-orange-500/[0.06]'
                                : 'border-zinc-200 dark:border-white/[0.08] bg-zinc-50 dark:bg-[#0B0D11] opacity-75'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setBatchSelectedIds((prev) =>
                                  toggleBatchLayerSelection(prev, layer.id)
                                )
                              }
                              aria-pressed={isChecked}
                              aria-label={`Toggle ${layer.name} batch selection`}
                              className="h-28 checkerboard-bg p-3 flex items-center justify-center border-b border-zinc-200 dark:border-white/[0.07] cursor-pointer relative"
                            >
                              <img
                                src={layer.previewDataUrl}
                                alt={layer.name}
                                className="max-w-full max-h-full object-contain pointer-events-none"
                              />
                            </button>
                            <label className="p-3 flex items-center justify-between gap-2 cursor-pointer">
                              <div className="min-w-0">
                                <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100 truncate">
                                  {layer.name}
                                </div>
                                <div className="text-[11px] font-mono text-zinc-500 truncate tabular-nums">
                                  {archivePath} · {Math.round(layer.bbox.width)}×
                                  {Math.round(layer.bbox.height)}
                                </div>
                              </div>
                              <input
                                type="checkbox"
                                checked={isChecked}
                                aria-label={`Select ${layer.name} for batch export`}
                                onChange={() =>
                                  setBatchSelectedIds((prev) =>
                                    toggleBatchLayerSelection(prev, layer.id)
                                  )
                                }
                                className="w-4 h-4 accent-orange-500 rounded shrink-0 cursor-pointer"
                              />
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )
              ) : (
                <pre className="p-4 rounded-lg bg-zinc-50 dark:bg-[#090A0D] border border-zinc-200 dark:border-white/[0.08] text-xs font-mono text-zinc-800 dark:text-zinc-200 overflow-x-auto leading-relaxed">
                  <code>{remotionCode}</code>
                </pre>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
