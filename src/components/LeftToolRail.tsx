import React from 'react';
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  ImagePlus,
  PanelLeftClose,
  ScanSearch,
  Shapes,
  Sparkles,
  SquareX,
  Trash2,
  X,
} from 'lucide-react';
import type { ExtractedLayer, ScanFilterMode } from '../types/layers';

interface LeftToolRailProps {
  isOpen: boolean;
  onClose: () => void;
  aiEnabled: boolean;
  onToggleAi: (enabled: boolean) => void;
  onStopAi: () => void;
  activeSampleId: string;
  onSelectSample: (sampleId: string) => void;
  onUploadFile: (file: File) => void;
  scanFilter: ScanFilterMode;
  onScanFilterChange: (mode: ScanFilterMode) => void;
  onAiAutoScan: () => void;
  onQuickShapeScan: () => void;
  isProcessing: boolean;
  layers: ExtractedLayer[];
  selectedLayerId: string | null;
  onSelectLayer: (id: string) => void;
  onToggleVisibility: (id: string) => void;
  onMoveLayerZ: (id: string, direction: 'up' | 'down') => void;
  onDeleteLayer: (id: string) => void;
  onClearAllLayers: () => void;
}

const CATEGORY_LABELS: Record<ExtractedLayer['category'], string> = {
  'ui-element': 'UI',
  shape: 'Shape',
  object: 'Object',
};

export const LeftToolRail: React.FC<LeftToolRailProps> = ({
  isOpen,
  onClose,
  aiEnabled,
  onToggleAi,
  onStopAi,
  activeSampleId,
  onSelectSample,
  onUploadFile,
  scanFilter,
  onScanFilterChange,
  onAiAutoScan,
  onQuickShapeScan,
  isProcessing,
  layers,
  selectedLayerId,
  onSelectLayer,
  onToggleVisibility,
  onMoveLayerZ,
  onDeleteLayer,
  onClearAllLayers,
}) => {
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const sortedTopDown = [...layers].sort((a, b) => b.zIndex - a.zIndex);

  if (!isOpen) return null;

  return (
    <aside
      aria-label="Layers and auto-scan sidebar"
      className="fixed inset-y-0 left-0 z-[60] lg:static lg:z-auto w-[272px] max-w-[85vw] border-r border-white/[0.07] bg-[#101217] flex flex-col shrink-0 overflow-hidden shadow-2xl lg:shadow-none"
    >
      {/* Sidebar Header */}
      <div className="h-11 px-3.5 border-b border-white/[0.07] flex items-center justify-between bg-[#0E1015] shrink-0">
        <span className="text-xs font-semibold text-zinc-200 tracking-wide">
          Layers &amp; Scan
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Collapse layers sidebar"
          className="p-1.5 text-zinc-400 hover:text-zinc-100 hover:bg-white/[0.06] rounded-md transition-colors cursor-pointer"
        >
          <PanelLeftClose className="w-3.5 h-3.5 hidden lg:block" />
          <X className="w-4 h-4 lg:hidden" />
        </button>
      </div>

      {/* Source Input & Samples */}
      <div className="p-3.5 border-b border-white/[0.07] space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-medium text-zinc-400">Source Asset</h2>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="flex items-center gap-1.5 text-xs font-medium text-orange-400 hover:text-orange-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ImagePlus className="w-3.5 h-3.5" />
            Upload Image
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            aria-label="Upload source image"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onUploadFile(file);
              e.target.value = '';
            }}
          />
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => onSelectSample('google-stitch-thumbnail')}
            className={`px-2 py-2 rounded-lg border text-left text-xs transition-colors cursor-pointer ${
              activeSampleId === 'google-stitch-thumbnail'
                ? 'border-orange-500/60 bg-orange-500/[0.08] text-zinc-100'
                : 'border-white/[0.07] bg-[#0B0D11] text-zinc-400 hover:text-zinc-200 hover:border-white/[0.14]'
            }`}
          >
            <div className="font-medium truncate">Stitch AI</div>
            <div className="text-[10px] text-zinc-500 truncate">Portrait · UI</div>
          </button>
          <button
            type="button"
            onClick={() => onSelectSample('flight-boarding-card')}
            className={`px-2 py-2 rounded-lg border text-left text-xs transition-colors cursor-pointer ${
              activeSampleId === 'flight-boarding-card'
                ? 'border-orange-500/60 bg-orange-500/[0.08] text-zinc-100'
                : 'border-white/[0.07] bg-[#0B0D11] text-zinc-400 hover:text-zinc-200 hover:border-white/[0.14]'
            }`}
          >
            <div className="font-medium truncate">Flight</div>
            <div className="text-[10px] text-zinc-500 truncate">Plane · Card</div>
          </button>
          <button
            type="button"
            onClick={() => onSelectSample('ui-shapes-board')}
            className={`px-2 py-2 rounded-lg border text-left text-xs transition-colors cursor-pointer ${
              activeSampleId === 'ui-shapes-board'
                ? 'border-orange-500/60 bg-orange-500/[0.08] text-zinc-100'
                : 'border-white/[0.07] bg-[#0B0D11] text-zinc-400 hover:text-zinc-200 hover:border-white/[0.14]'
            }`}
          >
            <div className="font-medium truncate">Shapes</div>
            <div className="text-[10px] text-zinc-500 truncate">Circle · Card</div>
          </button>
        </div>
      </div>

      {/* Auto-Scan Controls & Optional AI Switch */}
      <div className="p-3.5 border-b border-white/[0.07] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium text-zinc-400">Auto-Scan</h2>
          <div
            role="group"
            aria-label="AI Assist mode"
            className="flex items-center gap-0.5 p-0.5 bg-[#0B0D11] rounded-md border border-white/[0.08]"
          >
            <button
              type="button"
              onClick={() => onToggleAi(true)}
              aria-pressed={aiEnabled}
              className={`px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer ${
                aiEnabled
                  ? 'bg-orange-500 text-zinc-950 font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              AI On
            </button>
            <button
              type="button"
              onClick={() => onToggleAi(false)}
              aria-pressed={!aiEnabled}
              className={`px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer ${
                !aiEnabled
                  ? 'bg-white/[0.12] text-zinc-100 font-semibold'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              AI Off
            </button>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-1 p-1 bg-[#0B0D11] rounded-lg border border-white/[0.07]">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'ui-element', label: 'UI' },
              { id: 'shape', label: 'Shape' },
              { id: 'object', label: 'Object' },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => onScanFilterChange(item.id)}
              className={`py-1 rounded text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                scanFilter === item.id
                  ? 'bg-[#1D2029] text-white'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="space-y-1.5">
          {isProcessing ? (
            <button
              type="button"
              onClick={onStopAi}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-semibold text-xs whitespace-nowrap cursor-pointer"
            >
              <SquareX className="w-3.5 h-3.5" />
              Stop Processing
            </button>
          ) : (
            <button
              type="button"
              disabled={!aiEnabled}
              onClick={onAiAutoScan}
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 disabled:bg-[#181B22] disabled:text-zinc-500 text-zinc-950 font-semibold text-xs whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {aiEnabled ? 'AI Auto-Scan Layers' : 'AI Auto-Scan (Off)'}
            </button>
          )}
          <button
            type="button"
            disabled={isProcessing}
            onClick={onQuickShapeScan}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-white/[0.09] hover:border-white/[0.18] bg-[#0B0D11] hover:bg-[#14171F] disabled:opacity-50 text-zinc-200 font-medium text-xs transition-colors whitespace-nowrap cursor-pointer"
          >
            <Shapes className="w-3.5 h-3.5 text-sky-400" />
            Quick Shape Scan (Local)
          </button>
        </div>
      </div>

      {/* Separated Layers Stack */}
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="px-3.5 py-2.5 border-b border-white/[0.06] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs">
            <h2 className="font-medium text-zinc-300">Separated Layers</h2>
            <span className="font-mono text-zinc-500">{layers.length}</span>
          </div>
          {layers.length > 0 && (
            <button
              type="button"
              onClick={onClearAllLayers}
              className="text-[11px] font-medium text-zinc-400 hover:text-rose-400 transition-colors cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>

        {sortedTopDown.length === 0 ? (
          <div className="p-6 text-center text-xs text-zinc-500 space-y-2">
            <ScanSearch className="w-6 h-6 mx-auto text-zinc-600" />
            <p className="leading-relaxed">
              No layers separated yet. Run Quick Shape Scan, enable AI Auto-Scan, or click an element with Smart Select.
            </p>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
            {sortedTopDown.map((layer) => {
              const isSelected = layer.id === selectedLayerId;
              return (
                <div
                  key={layer.id}
                  className={`group flex items-center gap-2 p-1.5 rounded-lg border transition-colors ${
                    isSelected
                      ? 'bg-[#181B23] border-orange-500/50'
                      : 'bg-transparent border-transparent hover:bg-white/[0.04]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectLayer(layer.id)}
                    className="flex items-center gap-2.5 flex-1 min-w-0 text-left cursor-pointer"
                  >
                    <div className="w-8 h-8 rounded checkerboard-bg border border-white/[0.08] flex items-center justify-center shrink-0 overflow-hidden p-0.5">
                      {layer.previewDataUrl ? (
                        <img
                          src={layer.previewDataUrl}
                          alt={layer.name}
                          className="max-w-full max-h-full object-contain"
                        />
                      ) : (
                        <span className="text-[10px] text-zinc-500">PNG</span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-zinc-100 truncate">
                        {layer.name}
                      </div>
                      <div className="text-[11px] text-zinc-500 flex items-center gap-1.5 truncate font-mono">
                        <span>{CATEGORY_LABELS[layer.category]}</span>
                        <span aria-hidden="true">·</span>
                        <span>{layer.shape}</span>
                      </div>
                    </div>
                  </button>

                  <div
                    className={`flex items-center gap-0.5 shrink-0 transition-opacity ${
                      isSelected ? 'opacity-100' : 'opacity-50 group-hover:opacity-100'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onMoveLayerZ(layer.id, 'up')}
                      aria-label={`Bring ${layer.name} forward`}
                      className="p-1 text-zinc-400 hover:text-zinc-100 rounded cursor-pointer"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onMoveLayerZ(layer.id, 'down')}
                      aria-label={`Send ${layer.name} backward`}
                      className="p-1 text-zinc-400 hover:text-zinc-100 rounded cursor-pointer"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleVisibility(layer.id)}
                      aria-label={
                        layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`
                      }
                      className="p-1 text-zinc-400 hover:text-zinc-100 rounded cursor-pointer"
                    >
                      {layer.visible ? (
                        <Eye className="w-3.5 h-3.5" />
                      ) : (
                        <EyeOff className="w-3.5 h-3.5 text-zinc-600" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteLayer(layer.id)}
                      aria-label={`Delete ${layer.name}`}
                      className="p-1 text-zinc-400 hover:text-rose-400 rounded cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </aside>
  );
};
