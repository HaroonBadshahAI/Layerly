import React, { useEffect, useState } from 'react';
import { Check, Copy, Download, FileArchive, Video, X } from 'lucide-react';
import type { CompositionConfig, ExtractedLayer } from '../types/layers';
import { generateRemotionCode, sanitizeLayerFilename } from '../utils/remotionCodegen';
import type { VideoExportFormat } from '../utils/videoRenderer';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  layers: ExtractedLayer[];
  config: CompositionConfig;
  onDownloadSingle: (layer: ExtractedLayer, index: number) => void;
  onDownloadZipBundle: () => Promise<void>;
  onDownloadVideo: (format: VideoExportFormat) => Promise<void>;
  onCancelMp4: () => void;
  isExportingMp4: boolean;
  mp4Progress: number;
  mp4Phase: string;
}

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  onClose,
  layers,
  config,
  onDownloadSingle,
  onDownloadZipBundle,
  onDownloadVideo,
  onCancelMp4,
  isExportingMp4,
  mp4Progress,
  mp4Phase,
}) => {
  const [activeTab, setActiveTab] = useState<'assets' | 'code'>('assets');
  const [videoFormat, setVideoFormat] = useState<VideoExportFormat>('mp4');
  const [copied, setCopied] = useState(false);
  const [isZipping, setIsZipping] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const activeLayers = [...layers]
    .filter((l) => l.visible && l.previewDataUrl)
    .sort((a, b) => a.zIndex - b.zIndex);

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
    try {
      await onDownloadZipBundle();
    } finally {
      setIsZipping(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Export transparent assets and Remotion code"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[70] bg-zinc-950/50 dark:bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-4xl max-h-[88vh] bg-white dark:bg-[#0E1014] border border-zinc-200 dark:border-white/[0.08] rounded-2xl flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-zinc-200 dark:border-white/[0.06] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-zinc-900 dark:text-zinc-100">
              Export Transparent Layer Pack
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5 font-mono tabular-nums">
              {activeLayers.length} transparent PNG assets · {config.width}×{config.height} · {config.fps} fps
            </p>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            {isExportingMp4 ? (
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-zinc-100 dark:bg-[#151820] border border-emerald-500/35 text-xs text-zinc-900 dark:text-zinc-100 whitespace-nowrap">
                <div className="w-3.5 h-3.5 border-2 border-emerald-500 dark:border-emerald-400 border-t-transparent rounded-full animate-spin" />
                <span className="font-mono tabular-nums">{mp4Progress}%</span>
                <span className="hidden sm:inline text-zinc-600 dark:text-zinc-300">{mp4Phase}</span>
                <button
                  type="button"
                  onClick={onCancelMp4}
                  className="ml-1 text-zinc-500 hover:text-rose-500 dark:text-zinc-400 dark:hover:text-rose-400 cursor-pointer"
                  aria-label="Cancel MP4 export"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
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
                  disabled={activeLayers.length === 0}
                  onClick={() => void onDownloadVideo(videoFormat)}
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
            )}
            <button
              type="button"
              disabled={isZipping || activeLayers.length === 0}
              onClick={handleZip}
              className="flex items-center gap-2 px-3.5 py-2 rounded-lg bg-zinc-900 hover:bg-zinc-800 text-white dark:bg-zinc-100 dark:hover:bg-white dark:text-zinc-950 disabled:opacity-45 font-semibold text-xs transition-colors whitespace-nowrap cursor-pointer"
            >
              <FileArchive className="w-4 h-4" />
              {isZipping ? 'Bundling ZIP...' : 'Download Remotion Pack (.zip)'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close export modal"
              className="p-2 text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-white rounded-lg dark:hover:bg-white/[0.06] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="px-6 py-2.5 border-b border-zinc-200 dark:border-white/[0.06] bg-zinc-50 dark:bg-[#0B0C10] flex items-center justify-between">
          <div className="flex items-center gap-1 p-0.5 bg-zinc-200/70 dark:bg-[#151820] rounded-lg">
            <button
              type="button"
              onClick={() => setActiveTab('assets')}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'assets'
                  ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              Transparent PNGs ({activeLayers.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('code')}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'code'
                  ? 'bg-white text-zinc-900 shadow-xs dark:shadow-none dark:bg-[#252A36] dark:text-white'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              Remotion Composition (.tsx)
            </button>
          </div>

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
                          {sanitizeLayerFilename(layer.name, index)} · {Math.round(layer.bbox.width)}×{Math.round(layer.bbox.height)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onDownloadSingle(layer, index)}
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
          ) : (
            <pre className="p-4 rounded-lg bg-zinc-50 dark:bg-[#090A0D] border border-zinc-200 dark:border-white/[0.08] text-xs font-mono text-zinc-800 dark:text-zinc-200 overflow-x-auto leading-relaxed">
              <code>{remotionCode}</code>
            </pre>
          )}
        </div>
      </div>
    </div>
  );
};
