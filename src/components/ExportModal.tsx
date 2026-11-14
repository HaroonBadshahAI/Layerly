import React, { useState } from 'react';
import { Check, Copy, Download, FileArchive, Video, X } from 'lucide-react';
import type { CompositionConfig, ExtractedLayer } from '../types/layers';
import { generateRemotionCode, sanitizeLayerFilename } from '../utils/remotionCodegen';

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  layers: ExtractedLayer[];
  config: CompositionConfig;
  onDownloadSingle: (layer: ExtractedLayer, index: number) => void;
  onDownloadZipBundle: () => Promise<void>;
  onDownloadMp4: () => Promise<void>;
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
  onDownloadMp4,
  onCancelMp4,
  isExportingMp4,
  mp4Progress,
  mp4Phase,
}) => {
  const [activeTab, setActiveTab] = useState<'assets' | 'code'>('assets');
  const [copied, setCopied] = useState(false);
  const [isZipping, setIsZipping] = useState(false);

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
      className="fixed inset-0 z-[70] bg-black/80 flex items-center justify-center p-4"
    >
      <div className="w-full max-w-4xl max-h-[88vh] bg-[#101217] border border-white/[0.1] rounded-xl flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-zinc-100">
              Export Transparent Layer Pack
            </h2>
            <p className="text-xs text-zinc-400 mt-0.5 font-mono">
              {activeLayers.length} transparent PNG assets · {config.width}×{config.height} · {config.fps} fps Remotion scene
            </p>
          </div>
          <div className="flex items-center gap-2 sm:gap-2.5 flex-wrap">
            {isExportingMp4 ? (
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#181B23] border border-emerald-500/40 text-xs text-zinc-100 whitespace-nowrap">
                <div className="w-3.5 h-3.5 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
                <span className="font-mono">{mp4Progress}%</span>
                <span className="hidden sm:inline text-zinc-300">{mp4Phase}</span>
                <button
                  type="button"
                  onClick={onCancelMp4}
                  className="ml-1 text-zinc-400 hover:text-rose-400 cursor-pointer"
                  aria-label="Cancel MP4 export"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={activeLayers.length === 0}
                onClick={() => void onDownloadMp4()}
                className="flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-zinc-950 font-semibold text-xs transition-colors whitespace-nowrap cursor-pointer"
              >
                <Video className="w-4 h-4" />
                Download Video (.mp4)
              </button>
            )}
            <button
              type="button"
              disabled={isZipping || activeLayers.length === 0}
              onClick={handleZip}
              className="flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-zinc-950 font-semibold text-xs transition-colors whitespace-nowrap cursor-pointer"
            >
              <FileArchive className="w-4 h-4" />
              {isZipping ? 'Bundling ZIP...' : 'Download Remotion Pack (.zip)'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close export modal"
              className="p-2 text-zinc-400 hover:text-white rounded-lg hover:bg-white/[0.06] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="px-6 py-2.5 border-b border-white/[0.07] bg-[#0D0F14] flex items-center justify-between">
          <div className="flex items-center gap-1 p-0.5 bg-[#090A0D] rounded-lg border border-white/[0.08]">
            <button
              type="button"
              onClick={() => setActiveTab('assets')}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'assets'
                  ? 'bg-[#1D2029] text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Transparent PNGs ({activeLayers.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('code')}
              className={`px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'code'
                  ? 'bg-[#1D2029] text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Remotion Composition (.tsx)
            </button>
          </div>

          {activeTab === 'code' && (
            <button
              type="button"
              onClick={handleCopyCode}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-white/[0.1] hover:border-white/[0.2] text-xs text-zinc-200 cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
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
              <div className="py-12 text-center text-sm text-zinc-400">
                No visible layers to export. Scan or Smart Select an element first.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {activeLayers.map((layer, index) => (
                  <div
                    key={layer.id}
                    className="rounded-lg border border-white/[0.08] bg-[#0B0D11] overflow-hidden flex flex-col"
                  >
                    <div className="h-32 checkerboard-bg p-3 flex items-center justify-center border-b border-white/[0.07]">
                      <img
                        src={layer.previewDataUrl}
                        alt={layer.name}
                        className="max-w-full max-h-full object-contain"
                      />
                    </div>
                    <div className="p-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-zinc-100 truncate">
                          {layer.name}
                        </div>
                        <div className="text-[11px] font-mono text-zinc-500 truncate">
                          {sanitizeLayerFilename(layer.name, index)} · {Math.round(layer.bbox.width)}×{Math.round(layer.bbox.height)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onDownloadSingle(layer, index)}
                        aria-label={`Download ${layer.name} PNG`}
                        className="p-2 rounded-md border border-white/[0.09] hover:border-orange-500 text-zinc-200 hover:text-orange-400 transition-colors shrink-0 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            <pre className="p-4 rounded-lg bg-[#090A0D] border border-white/[0.08] text-xs font-mono text-zinc-200 overflow-x-auto leading-relaxed">
              <code>{remotionCode}</code>
            </pre>
          )}
        </div>
      </div>
    </div>
  );
};
