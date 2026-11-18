import React, { useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Combine,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  ImagePlus,
  Lock,
  PanelLeftClose,
  RotateCcw,
  Save,
  ScanSearch,
  Search,
  Shapes,
  Sparkles,
  SquareX,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import type { ExtractedLayer, ScanFilterMode, SourceImageAsset } from '../types/layers';
import { filterLayersByName } from '../utils/layerOps';
import type { SavedProjectSummary } from '../utils/projectStorage';

interface LeftToolRailProps {
  isOpen: boolean;
  onClose: () => void;
  aiEnabled: boolean;
  onToggleAi: (enabled: boolean) => void;
  onStopAi: () => void;
  sourceAsset: SourceImageAsset | null;
  isCustomSource: boolean;
  onResetDefaultSource: () => void;
  onUploadFile: (file: File) => void;
  scanFilter: ScanFilterMode;
  onScanFilterChange: (mode: ScanFilterMode) => void;
  onAiAutoScan: () => void;
  onQuickShapeScan: () => void;
  isProcessing: boolean;
  layers: ExtractedLayer[];
  selectedLayerId: string | null;
  selectedLayerIds: string[];
  onSelectLayer: (id: string, additive?: boolean) => void;
  onToggleVisibility: (id: string) => void;
  onToggleLock: (id: string) => void;
  onMoveLayerZ: (id: string, direction: 'up' | 'down') => void;
  onDuplicateLayer: (id: string) => void;
  onMergeSelectedLayers: () => void;
  onDeleteSelectedLayers: () => void;
  onDeleteLayer: (id: string) => void;
  onClearAllLayers: () => void;
  savedProjects: SavedProjectSummary[];
  onSaveProjectSnapshot: (name: string) => Promise<void>;
  onLoadSavedProject: (id: string) => Promise<void>;
  onDeleteSavedProject: (id: string) => Promise<void>;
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
  sourceAsset,
  isCustomSource,
  onResetDefaultSource,
  onUploadFile,
  scanFilter,
  onScanFilterChange,
  onAiAutoScan,
  onQuickShapeScan,
  isProcessing,
  layers,
  selectedLayerId,
  selectedLayerIds,
  onSelectLayer,
  onToggleVisibility,
  onToggleLock,
  onMoveLayerZ,
  onDuplicateLayer,
  onMergeSelectedLayers,
  onDeleteSelectedLayers,
  onDeleteLayer,
  onClearAllLayers,
  savedProjects,
  onSaveProjectSnapshot,
  onLoadSavedProject,
  onDeleteSavedProject,
}) => {
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [projectsOpen, setProjectsOpen] = useState(false);
  const [projectNameDraft, setProjectNameDraft] = useState('');
  const [isSavingProject, setIsSavingProject] = useState(false);
  const [layerSearchQuery, setLayerSearchQuery] = useState('');

  useEffect(() => {
    if (projectsOpen && !projectNameDraft && sourceAsset?.name) {
      setProjectNameDraft(sourceAsset.name);
    }
  }, [projectsOpen, projectNameDraft, sourceAsset?.name]);

  const sortedTopDown = [...layers].sort((a, b) => b.zIndex - a.zIndex);
  const trimmedSearchQuery = layerSearchQuery.trim();
  const filteredTopDown = filterLayersByName(sortedTopDown, layerSearchQuery);
  const parentIds = new Set(
    layers.map((l) => l.parentLayerId).filter((id): id is string => Boolean(id))
  );
  const multiSelectedSet = new Set(selectedLayerIds);
  const mergeableCount = layers.filter(
    (l) => multiSelectedSet.has(l.id) && !l.isParentBase
  ).length;

  if (!isOpen) return null;

  return (
    <aside
      aria-label="Layers and auto-scan sidebar"
      className="fixed inset-y-0 left-0 z-[60] lg:static lg:z-auto w-[264px] max-w-[85vw] border-r border-zinc-200 dark:border-white/[0.06] bg-white dark:bg-[#0E1014] flex flex-col shrink-0 overflow-hidden shadow-2xl lg:shadow-none"
    >
      {/* Sidebar Header */}
      <div className="h-11 px-4 border-b border-zinc-200 dark:border-white/[0.06] flex items-center justify-between shrink-0">
        <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-200">
          Layers &amp; Scan
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Collapse layers sidebar"
          className="p-1.5 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] rounded-md transition-colors cursor-pointer"
        >
          <PanelLeftClose className="w-3.5 h-3.5 hidden lg:block" />
          <X className="w-4 h-4 lg:hidden" />
        </button>
      </div>

      {/* Source Input & Projects */}
      <div className="p-3.5 border-b border-zinc-200 dark:border-white/[0.06] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium text-zinc-500 dark:text-zinc-400">Source Image</h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setProjectsOpen((v) => !v)}
              aria-expanded={projectsOpen}
              className={`flex items-center gap-1 text-[11px] font-medium transition-colors cursor-pointer ${
                projectsOpen
                  ? 'text-orange-600 dark:text-orange-400'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              <FolderOpen className="w-3 h-3" />
              <span>Projects{savedProjects.length > 0 ? ` (${savedProjects.length})` : ''}</span>
            </button>
            {isCustomSource && (
              <button
                type="button"
                onClick={onResetDefaultSource}
                title="Reset to default image"
                className="flex items-center gap-1 text-[11px] font-medium text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Reset
              </button>
            )}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-1 text-xs font-medium text-orange-600 dark:text-orange-400 hover:text-orange-500 dark:hover:text-orange-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ImagePlus className="w-3.5 h-3.5" />
              Upload
            </button>
          </div>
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

        {sourceAsset && (
          <div className="px-2.5 py-2 rounded-lg bg-zinc-50 dark:bg-[#151820] border border-zinc-200/80 dark:border-white/[0.06] flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-zinc-800 dark:text-zinc-200 truncate">
              {sourceAsset.name}
            </span>
            <span className="text-[11px] font-mono text-zinc-500 shrink-0">
              {sourceAsset.width}×{sourceAsset.height}
            </span>
          </div>
        )}

        {projectsOpen && (
          <div className="p-2.5 rounded-lg bg-zinc-50 dark:bg-[#13161D] border border-zinc-200 dark:border-white/[0.08] space-y-2">
            <form
              className="flex items-center gap-1.5"
              onSubmit={async (e) => {
                e.preventDefault();
                if (!sourceAsset || isSavingProject) return;
                setIsSavingProject(true);
                try {
                  await onSaveProjectSnapshot(projectNameDraft.trim() || sourceAsset.name);
                  setProjectNameDraft('');
                } finally {
                  setIsSavingProject(false);
                }
              }}
            >
              <input
                type="text"
                aria-label="Snapshot name"
                placeholder="Snapshot name..."
                value={projectNameDraft}
                onChange={(e) => setProjectNameDraft(e.target.value)}
                className="flex-1 min-w-0 px-2 py-1 rounded-md bg-white dark:bg-[#0E1014] border border-zinc-200 dark:border-white/[0.08] text-xs text-zinc-900 dark:text-zinc-100 focus:border-orange-500 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!sourceAsset || isSavingProject}
                className="flex items-center gap-1 px-2 py-1 rounded-md bg-orange-500 hover:bg-orange-400 disabled:opacity-45 text-zinc-950 font-semibold text-[11px] whitespace-nowrap cursor-pointer"
              >
                <Save className="w-3 h-3" />
                Save
              </button>
            </form>

            {savedProjects.length === 0 ? (
              <p className="text-[11px] text-zinc-500 text-center py-1.5">
                No saved snapshots yet.
              </p>
            ) : (
              <div className="max-h-36 overflow-y-auto space-y-1">
                {savedProjects.map((proj) => (
                  <div
                    key={proj.id}
                    className="flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-md bg-white dark:bg-[#0E1014] border border-zinc-200/80 dark:border-white/[0.05] hover:border-orange-500/40"
                  >
                    <button
                      type="button"
                      onClick={async () => {
                        await onLoadSavedProject(proj.id);
                        setProjectsOpen(false);
                      }}
                      className="flex-1 min-w-0 text-left cursor-pointer"
                    >
                      <div className="text-[11px] font-medium text-zinc-900 dark:text-zinc-100 truncate">
                        {proj.name}
                      </div>
                      <div className="text-[10px] font-mono text-zinc-500 truncate">
                        {proj.layerCount} layers · {proj.sourceWidth}×{proj.sourceHeight}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDeleteSavedProject(proj.id)}
                      aria-label={`Delete project ${proj.name}`}
                      className="p-1 text-zinc-400 hover:text-rose-500 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Auto-Scan Controls & Optional AI Switch */}
      <div className="p-3.5 border-b border-zinc-200 dark:border-white/[0.06] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium text-zinc-500 dark:text-zinc-400">Auto-Scan</h2>
          <div
            role="group"
            aria-label="AI Assist mode"
            className="flex items-center gap-0.5 p-0.5 bg-zinc-100 dark:bg-[#151820] rounded-md"
          >
            <button
              type="button"
              onClick={() => onToggleAi(true)}
              aria-pressed={aiEnabled}
              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                aiEnabled
                  ? 'bg-orange-500 text-zinc-950 font-semibold'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              AI On
            </button>
            <button
              type="button"
              onClick={() => onToggleAi(false)}
              aria-pressed={!aiEnabled}
              className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                !aiEnabled
                  ? 'bg-white dark:bg-[#252A36] text-zinc-900 dark:text-zinc-100 font-semibold shadow-xs dark:shadow-none'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
              }`}
            >
              AI Off
            </button>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-0.5 p-0.5 bg-zinc-100 dark:bg-[#151820] rounded-lg">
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
              className={`py-1 rounded-md text-[11px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                scanFilter === item.id
                  ? 'bg-white dark:bg-[#252A36] text-zinc-900 dark:text-white shadow-xs dark:shadow-none'
                  : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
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
              className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 disabled:bg-zinc-100 dark:disabled:bg-[#151820] disabled:text-zinc-400 dark:disabled:text-zinc-500 text-zinc-950 font-semibold text-xs whitespace-nowrap transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {aiEnabled ? 'AI Auto-Scan Layers' : 'AI Auto-Scan (Off)'}
            </button>
          )}
          <button
            type="button"
            disabled={isProcessing}
            onClick={onQuickShapeScan}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-zinc-100 hover:bg-zinc-200/80 dark:bg-[#151820] dark:hover:bg-[#1C202B] disabled:opacity-50 text-zinc-800 dark:text-zinc-200 font-medium text-xs transition-colors whitespace-nowrap cursor-pointer"
          >
            <Shapes className="w-3.5 h-3.5 text-zinc-500 dark:text-zinc-400" />
            Quick Shape Scan (Local)
          </button>
        </div>
      </div>

      {/* Separated Layers Stack */}
      <div className="flex-1 min-h-0 flex flex-col">
        <div className="px-4 py-2.5 border-b border-zinc-200/80 dark:border-white/[0.05] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs">
            <h2 className="font-medium text-zinc-800 dark:text-zinc-300">Separated Layers</h2>
            <span className="font-mono text-zinc-500">
              {trimmedSearchQuery ? `${filteredTopDown.length}/${layers.length}` : layers.length}
            </span>
          </div>
          {layers.length > 0 && (
            <button
              type="button"
              onClick={onClearAllLayers}
              className="text-[11px] font-medium text-zinc-500 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer"
            >
              Clear
            </button>
          )}
        </div>

        <div className="px-3 py-2 border-b border-zinc-200/80 dark:border-white/[0.05]">
          <div className="relative flex items-center">
            <Search
              className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-500 absolute left-2.5 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Filter layers by name"
              placeholder="Search layers by name..."
              value={layerSearchQuery}
              onChange={(e) => setLayerSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && layerSearchQuery) {
                  e.stopPropagation();
                  setLayerSearchQuery('');
                }
              }}
              className="w-full pl-8 pr-7 py-1.5 rounded-md bg-zinc-50 dark:bg-[#151820] border border-zinc-200 dark:border-white/[0.08] text-xs text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:border-orange-500 focus:outline-none [&::-webkit-search-cancel-button]:appearance-none"
            />
            {layerSearchQuery && (
              <button
                type="button"
                onClick={() => setLayerSearchQuery('')}
                aria-label="Clear layer search"
                className="absolute right-1.5 p-0.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 rounded cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {selectedLayerIds.length >= 2 && (
          <div className="px-3 py-1.5 border-b border-zinc-200/80 dark:border-white/[0.06] bg-orange-500/8 dark:bg-orange-500/10 flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-zinc-700 dark:text-zinc-200 font-mono">
              {selectedLayerIds.length} selected
            </span>
            <div className="flex items-center gap-1.5">
              {mergeableCount >= 2 && (
                <button
                  type="button"
                  onClick={onMergeSelectedLayers}
                  className="flex items-center gap-1 px-2 py-0.5 rounded bg-orange-500 hover:bg-orange-400 text-zinc-950 font-semibold text-[11px] cursor-pointer"
                >
                  <Combine className="w-3 h-3" />
                  Merge ({mergeableCount})
                </button>
              )}
              <button
                type="button"
                onClick={onDeleteSelectedLayers}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-rose-600/15 hover:bg-rose-600/25 text-rose-700 dark:text-rose-300 font-medium text-[11px] cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                Delete ({selectedLayerIds.length})
              </button>
            </div>
          </div>
        )}

        {sortedTopDown.length === 0 ? (
          <div className="p-6 text-center text-xs text-zinc-500 space-y-2">
            <ScanSearch className="w-6 h-6 mx-auto text-zinc-400 dark:text-zinc-600" />
            <p className="leading-relaxed">
              No layers yet. Click any element with Smart Select, paint with Smart Brush, or run Quick Shape Scan.
            </p>
          </div>
        ) : filteredTopDown.length === 0 ? (
          <div className="p-6 text-center text-xs text-zinc-500 space-y-2">
            <Search className="w-5 h-5 mx-auto text-zinc-400 dark:text-zinc-600" />
            <p className="leading-relaxed">
              No layers match &ldquo;{trimmedSearchQuery}&rdquo;.
            </p>
            <button
              type="button"
              onClick={() => setLayerSearchQuery('')}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-100 dark:bg-[#151820] hover:bg-zinc-200 dark:hover:bg-[#1C202B] text-zinc-700 dark:text-zinc-200 font-medium text-[11px] transition-colors cursor-pointer"
            >
              Clear search
            </button>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
            {filteredTopDown.map((layer) => {
              const isPrimary = layer.id === selectedLayerId;
              const isMultiSelected = multiSelectedSet.has(layer.id);
              const isParent = Boolean(layer.isParentBase) || parentIds.has(layer.id);
              const roleLabel = isParent
                ? 'Parent'
                : layer.parentLayerId
                ? 'Child'
                : null;

              return (
                <div
                  key={layer.id}
                  className={`group flex items-center gap-1.5 px-2 py-1.5 rounded-lg transition-colors ${
                    isPrimary
                      ? 'bg-orange-500/15 dark:bg-white/[0.1] ring-1 ring-orange-500/40'
                      : isMultiSelected
                      ? 'bg-orange-500/8 dark:bg-orange-500/15 ring-1 ring-orange-500/25'
                      : 'hover:bg-zinc-100 dark:hover:bg-white/[0.04]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={(e) => onSelectLayer(layer.id, e.shiftKey || e.metaKey || e.ctrlKey)}
                    className="flex items-center gap-2 flex-1 min-w-0 text-left cursor-pointer"
                  >
                    <div className="w-7 h-7 rounded-md checkerboard-bg border border-zinc-200 dark:border-white/[0.06] flex items-center justify-center shrink-0 overflow-hidden p-0.5">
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
                      <div
                        className={`text-xs font-medium truncate ${
                          layer.visible
                            ? 'text-zinc-900 dark:text-zinc-100'
                            : 'text-zinc-400 dark:text-zinc-500 line-through'
                        }`}
                      >
                        {layer.name}
                      </div>
                      <div className="text-[11px] text-zinc-500 flex items-center gap-1 truncate font-mono">
                        <span>{CATEGORY_LABELS[layer.category]}</span>
                        <span aria-hidden="true">·</span>
                        <span>{layer.shape}</span>
                        {roleLabel && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-orange-600 dark:text-orange-400">{roleLabel}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </button>

                  <div
                    className={`items-center shrink-0 transition-opacity ${
                      isPrimary || isMultiSelected || layer.locked
                        ? 'flex'
                        : 'flex sm:hidden group-hover:flex group-focus-within:flex'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onDuplicateLayer(layer.id)}
                      aria-label={`Duplicate ${layer.name}`}
                      title="Duplicate layer (Ctrl+D)"
                      className="p-0.5 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 rounded cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleLock(layer.id)}
                      aria-label={layer.locked ? `Unlock ${layer.name}` : `Lock ${layer.name}`}
                      aria-pressed={layer.locked}
                      title={layer.locked ? 'Unlock layer' : 'Lock layer'}
                      className={`p-0.5 rounded cursor-pointer ${
                        layer.locked
                          ? 'text-amber-600 dark:text-amber-400 hover:text-amber-500'
                          : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100'
                      }`}
                    >
                      {layer.locked ? (
                        <Lock className="w-3 h-3" />
                      ) : (
                        <Unlock className="w-3 h-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onMoveLayerZ(layer.id, 'up')}
                      aria-label={`Bring ${layer.name} forward`}
                      className="p-0.5 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 rounded cursor-pointer"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onMoveLayerZ(layer.id, 'down')}
                      aria-label={`Send ${layer.name} backward`}
                      className="p-0.5 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 rounded cursor-pointer"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleVisibility(layer.id)}
                      aria-label={
                        layer.visible ? `Hide ${layer.name}` : `Show ${layer.name}`
                      }
                      className="p-0.5 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 rounded cursor-pointer"
                    >
                      {layer.visible ? (
                        <Eye className="w-3.5 h-3.5" />
                      ) : (
                        <EyeOff className="w-3.5 h-3.5 text-zinc-400 dark:text-zinc-600" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteLayer(layer.id)}
                      aria-label={`Delete ${layer.name}`}
                      className="p-0.5 text-zinc-500 dark:text-zinc-400 hover:text-rose-600 dark:hover:text-rose-400 rounded cursor-pointer"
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

