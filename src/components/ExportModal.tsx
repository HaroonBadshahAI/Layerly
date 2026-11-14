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
      <div className="w-full max-w-4xl max-h-[88vh] bg-[#131822] border border-slate-800 rounded-xl flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-100">
              Export Transparent Layer Pack
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {activeLayers.length} transparent PNG assets · {config.width}×{config.height} · {config.fps} fps Remotion scene
            </p>
          </div>
          <div className="flex items-center gap-2 sm:gap-3 flex-wrap">
            {isExportingMp4 ? (
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-slate-800 border border-emerald-500/40 text-xs text-slate-100 whitespace-nowrap">
                <div className="w-3.5 h-3.5 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
                <span className="font-mono">{mp4Progress}%</span>
                <span className="hidden sm:inline text-slate-300">{mp4Phase}</span>
                <button
                  type="button"
                  onClick={onCancelMp4}
                  className="ml-1 text-slate-400 hover:text-rose-400 cursor-pointer"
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
                className="flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition-colors whitespace-nowrap cursor-pointer"
              >
                <Video className="w-4 h-4" />
                Download Video (.mp4)
              </button>
            )}
            <button
              type="button"
              disabled={isZipping || activeLayers.length === 0}
              onClick={handleZip}
              className="flex items-center gap-2 px-3 sm:px-4 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 disabled:opacity-50 text-slate-950 font-semibold text-xs transition-colors whitespace-nowrap cursor-pointer"
            >
              <FileArchive className="w-4 h-4" />
              {isZipping ? 'Bundling ZIP...' : 'Download Remotion Pack (.zip)'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close export modal"
              className="p-2 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="px-6 py-2.5 border-b border-slate-800/80 bg-[#0F141E] flex items-center justify-between">
          <div className="flex items-center gap-1 p-1 bg-[#0B0E15] rounded-lg border border-slate-800">
            <button
              type="button"
              onClick={() => setActiveTab('assets')}
              className={`px-3 py-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'assets'
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Transparent PNGs ({activeLayers.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('code')}
              className={`px-3 py-1 rounded text-xs font-medium transition-colors cursor-pointer ${
                activeTab === 'code'
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Remotion Composition (.tsx)
            </button>
          </div>

          {activeTab === 'code' && (
            <button
              type="button"
              onClick={handleCopyCode}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-700 hover:border-slate-500 text-xs text-slate-200 cursor-pointer"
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
              <div className="py-12 text-center text-sm text-slate-400">
                No visible layers to export. Scan or Smart Select an element first.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {activeLayers.map((layer, index) => (
                  <div
                    key={layer.id}
                    className="rounded-lg border border-slate-800 bg-[#0D1017] overflow-hidden flex flex-col"
                  >
                    <div className="h-32 checkerboard-bg p-3 flex items-center justify-center border-b border-slate-800/80">
                      <img
                        src={layer.previewDataUrl}
                        alt={layer.name}
                        className="max-w-full max-h-full object-contain"
                      />
                    </div>
                    <div className="p-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-100 truncate">
                          {layer.name}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 truncate">
                          {sanitizeLayerFilename(layer.name, index)} · {Math.round(layer.bbox.width)}×{Math.round(layer.bbox.height)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onDownloadSingle(layer, index)}
                        aria-label={`Download ${layer.name} PNG`}
                        className="p-2 rounded-md border border-slate-700 hover:border-orange-500 text-slate-200 hover:text-orange-400 transition-colors shrink-0 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            <pre className="p-4 rounded-lg bg-[#0B0E15] border border-slate-800 text-xs font-mono text-slate-200 overflow-x-auto leading-relaxed">
              <code>{remotionCode}</code>
            </pre>
          )}
        </div>
      </div>
    </div>
  );
};
