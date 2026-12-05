import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Combine,
  Copy,
  Eye,
  EyeOff,
  FolderOpen,
  GripVertical,
  ImagePlus,
  Lock,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  RotateCcw,
  Save,
  ScanSearch,
  Search,
  Shapes,
  SlidersHorizontal,
  Sparkles,
  SquareX,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import type { ExtractedLayer, ScanFilterMode, SourceImageAsset } from '../types/layers';
import {
  countLayersByCategory,
  filterLayersByCategoryAndName,
} from '../utils/layerOps';
import type { SavedProjectSummary } from '../utils/projectStorage';
import {
  createDefaultSidebarLayoutState,
  getHiddenSectionIds,
  getVisibleSectionIds,
  isDefaultSidebarLayout,
  moveSectionInOrder,
  parseStoredSidebarLayout,
  reorderSectionByDrop,
  setAllSectionsMinimized,
  setSectionHidden,
  showAllSections,
  SIDEBAR_LAYOUT_STORAGE_KEY,
  toggleSectionMinimized,
  type SidebarSectionId,
  type SidebarSectionLayoutState,
} from '../utils/sidebarSections';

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
  onReorderLayer: (draggedId: string, targetId: string, position: 'above' | 'below') => void;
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

const SECTION_LABELS: Record<SidebarSectionId, string> = {
  source: 'Source Image',
  'auto-scan': 'Auto-Scan',
  'separated-layers': 'Separated Layers',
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
  onReorderLayer,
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
  const [sectionsMenuOpen, setSectionsMenuOpen] = useState(false);

  // Layer-row DnD state
  const [draggedLayerId, setDraggedLayerId] = useState<string | null>(null);
  const draggedLayerIdRef = React.useRef<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    id: string;
    position: 'above' | 'below';
  } | null>(null);

  // Section-level minimize, hide/show, and arrange state
  const [layoutState, setLayoutState] = useState<SidebarSectionLayoutState>(() => {
    if (typeof window === 'undefined') return createDefaultSidebarLayoutState();
    return parseStoredSidebarLayout(
      window.localStorage.getItem(SIDEBAR_LAYOUT_STORAGE_KEY)
    );
  });
  const [draggedSectionId, setDraggedSectionId] = useState<SidebarSectionId | null>(null);
  const draggedSectionIdRef = React.useRef<SidebarSectionId | null>(null);
  const [sectionDropTarget, setSectionDropTarget] = useState<{
    id: SidebarSectionId;
    position: 'above' | 'below';
  } | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(
        SIDEBAR_LAYOUT_STORAGE_KEY,
        JSON.stringify(layoutState)
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [layoutState]);

  const updateLayout = useCallback(
    (updater: (prev: SidebarSectionLayoutState) => SidebarSectionLayoutState) => {
      setLayoutState((prev) => updater(prev));
    },
    []
  );

  useEffect(() => {
    if (projectsOpen && !projectNameDraft && sourceAsset?.name) {
      setProjectNameDraft(sourceAsset.name);
    }
  }, [projectsOpen, projectNameDraft, sourceAsset?.name]);

  const sortedTopDown = [...layers].sort((a, b) => b.zIndex - a.zIndex);
  const categoryCounts = countLayersByCategory(sortedTopDown);
  const trimmedSearchQuery = layerSearchQuery.trim();
  const hasActiveFilter = scanFilter !== 'all' || trimmedSearchQuery.length > 0;
  const filteredTopDown = filterLayersByCategoryAndName(
    sortedTopDown,
    scanFilter,
    layerSearchQuery
  );
  const parentIds = new Set(
    layers.map((l) => l.parentLayerId).filter((id): id is string => Boolean(id))
  );
  const multiSelectedSet = new Set(selectedLayerIds);
  const mergeableCount = layers.filter(
    (l) => multiSelectedSet.has(l.id) && !l.isParentBase
  ).length;

  const visibleSections = getVisibleSectionIds(layoutState);
  const hiddenSections = getHiddenSectionIds(layoutState);
  const allVisibleMinimized =
    visibleSections.length > 0 &&
    visibleSections.every((id) => layoutState.minimized[id]);
  const isCustomLayout = !isDefaultSidebarLayout(layoutState);

  if (!isOpen) return null;

  const renderSectionHeader = (
    sectionId: SidebarSectionId,
    opts?: {
      summary?: React.ReactNode;
      extraActions?: React.ReactNode;
    }
  ) => {
    const label = SECTION_LABELS[sectionId];
    const isMinimized = layoutState.minimized[sectionId];
    const isBeingDragged = draggedSectionId === sectionId;

    return (
      <div
        draggable
        onDragStart={(e) => {
          draggedSectionIdRef.current = sectionId;
          setDraggedSectionId(sectionId);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('application/x-sidebar-section', sectionId);
        }}
        onDragEnd={() => {
          draggedSectionIdRef.current = null;
          setDraggedSectionId(null);
          setSectionDropTarget(null);
        }}
        className={`px-3 py-2 flex items-center justify-between gap-1 select-none transition-colors ${
          isMinimized ? '' : 'border-b border-zinc-200/80 dark:border-white/[0.05]'
        } ${
          isBeingDragged
            ? 'bg-orange-500/10'
            : 'bg-zinc-50/70 dark:bg-[#11141B]/70'
        }`}
      >
        <div className="flex items-center gap-1 min-w-0 flex-1">
          <span
            aria-hidden="true"
            title={`Drag to arrange ${label}`}
            className="cursor-grab active:cursor-grabbing text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 shrink-0 py-0.5"
          >
            <GripVertical className="w-3.5 h-3.5" />
          </span>
          <button
            type="button"
            onClick={() =>
              updateLayout((prev) => toggleSectionMinimized(prev, sectionId))
            }
            aria-expanded={!isMinimized}
            aria-label={isMinimized ? `Expand ${label}` : `Minimize ${label}`}
            title={isMinimized ? `Expand ${label}` : `Minimize ${label}`}
            className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer group"
          >
            {isMinimized ? (
              <ChevronRight className="w-3.5 h-3.5 text-zinc-400 group-hover:text-zinc-700 dark:group-hover:text-zinc-200 shrink-0" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 text-zinc-400 group-hover:text-zinc-700 dark:group-hover:text-zinc-200 shrink-0" />
            )}
            <h2 className="text-xs font-medium text-zinc-700 dark:text-zinc-300 group-hover:text-zinc-950 dark:group-hover:text-white truncate">
              {label}
            </h2>
            {opts?.summary}
          </button>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {opts?.extraActions}
          <button
            type="button"
            onClick={() =>
              updateLayout((prev) => setSectionHidden(prev, sectionId, true))
            }
            aria-label={`Hide ${label} section`}
            title={`Hide ${label} section`}
            className="p-1 text-zinc-400 hover:text-zinc-800 dark:text-zinc-500 dark:hover:text-zinc-200 hover:bg-zinc-200/70 dark:hover:bg-white/[0.06] rounded transition-colors cursor-pointer"
          >
            <EyeOff className="w-3 h-3" />
          </button>
        </div>
      </div>
    );
  };

  const renderSourceSectionBody = () => (
    <div className="p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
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
        </div>
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex items-center gap-1 text-xs font-medium text-orange-600 dark:text-orange-400 hover:text-orange-500 dark:hover:text-orange-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <ImagePlus className="w-3.5 h-3.5" />
          Upload
        </button>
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
  );

  const renderAutoScanSectionBody = () => (
    <div className="p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
          Detection engine
        </span>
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

      <div className="space-y-1">
        <div className="flex items-center justify-between text-[10px] text-zinc-500 dark:text-zinc-400">
          <span>Filter layers &amp; scan scope</span>
          {scanFilter !== 'all' && (
            <button
              type="button"
              onClick={() => onScanFilterChange('all')}
              className="text-orange-600 dark:text-orange-400 hover:underline cursor-pointer"
            >
              Show all
            </button>
          )}
        </div>
        <div
          role="tablist"
          aria-label="Category filter and scan scope"
          className="grid grid-cols-4 gap-0.5 p-0.5 bg-zinc-100 dark:bg-[#151820] rounded-lg"
        >
          {(
            [
              { id: 'all', label: 'All', title: 'Show and scan all categories' },
              {
                id: 'ui-element',
                label: 'UI',
                title: 'Filter and scan UI elements (buttons, pills, cards, text, icons)',
              },
              {
                id: 'shape',
                label: 'Shape',
                title: 'Filter and scan geometric shapes (circles, stars, squares, polygons)',
              },
              {
                id: 'object',
                label: 'Object',
                title: 'Filter and scan illustrations and physical objects',
              },
            ] as const
          ).map((item) => {
            const count = categoryCounts[item.id];
            const isActive = scanFilter === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                title={item.title}
                onClick={() => onScanFilterChange(item.id)}
                className={`py-1 px-0.5 rounded-md text-[10.5px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center justify-center gap-0.5 ${
                  isActive
                    ? 'bg-white dark:bg-[#252A36] text-zinc-900 dark:text-white shadow-xs dark:shadow-none font-semibold'
                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                }`}
              >
                <span>{item.label}</span>
                <span className="font-mono text-[9.5px] opacity-65 tabular-nums">
                  {count}
                </span>
              </button>
            );
          })}
        </div>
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
            onClick={onAiAutoScan}
            title="Free Local Auto-Scan using OpenCV 5 + DETR + SlimSAM (zero paid APIs)"
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 font-semibold text-xs whitespace-nowrap transition-colors cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Auto-Scan Layers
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
  );

  const renderSeparatedLayersBody = () => (
    <div className="flex-1 min-h-0 flex flex-col">
      <div className="px-3 py-2 border-b border-zinc-200/80 dark:border-white/[0.05] shrink-0">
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
        <div className="px-3 py-1.5 border-b border-zinc-200/80 dark:border-white/[0.06] bg-orange-500/8 dark:bg-orange-500/10 flex items-center justify-between gap-2 shrink-0">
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
        <div className="p-5 text-center text-xs text-zinc-500 space-y-2">
          <ScanSearch className="w-6 h-6 mx-auto text-zinc-400 dark:text-zinc-600" />
          <p className="leading-relaxed">
            No layers yet. Click any element with Smart Select, paint with Smart Brush, or run Quick Shape Scan.
          </p>
        </div>
      ) : filteredTopDown.length === 0 ? (
        <div className="p-5 text-center text-xs text-zinc-500 space-y-2">
          <Search className="w-5 h-5 mx-auto text-zinc-400 dark:text-zinc-600" />
          <p className="leading-relaxed">
            {trimmedSearchQuery && scanFilter !== 'all'
              ? `No ${CATEGORY_LABELS[scanFilter]} layers match "${trimmedSearchQuery}".`
              : trimmedSearchQuery
              ? `No layers match "${trimmedSearchQuery}".`
              : `No ${CATEGORY_LABELS[scanFilter as ExtractedLayer['category']]} layers extracted yet.`}
          </p>
          <div className="flex items-center justify-center gap-2 flex-wrap">
            {trimmedSearchQuery && (
              <button
                type="button"
                onClick={() => setLayerSearchQuery('')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-100 dark:bg-[#151820] hover:bg-zinc-200 dark:hover:bg-[#1C202B] text-zinc-700 dark:text-zinc-200 font-medium text-[11px] transition-colors cursor-pointer"
              >
                Clear search
              </button>
            )}
            {scanFilter !== 'all' && (
              <button
                type="button"
                onClick={() => onScanFilterChange('all')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-orange-500/15 hover:bg-orange-500/25 text-orange-600 dark:text-orange-400 font-medium text-[11px] transition-colors cursor-pointer"
              >
                Show All ({layers.length})
              </button>
            )}
          </div>
        </div>
      ) : (
        <div
          data-testid="separated-layers-list"
          className="flex-1 min-h-0 overflow-y-auto p-2 space-y-0.5"
        >
          {filteredTopDown.map((layer) => {
            const isPrimary = layer.id === selectedLayerId;
            const isMultiSelected = multiSelectedSet.has(layer.id);
            const isParent = Boolean(layer.isParentBase) || parentIds.has(layer.id);
            const roleLabel = isParent
              ? 'Parent'
              : layer.parentLayerId
              ? 'Child'
              : null;
            const isBeingDragged = draggedLayerId === layer.id;
            const dropPosHere =
              dropTarget && dropTarget.id === layer.id && !isBeingDragged
                ? dropTarget.position
                : null;

            const computeDropPos = (e: React.DragEvent<HTMLDivElement>): 'above' | 'below' => {
              const rect = e.currentTarget.getBoundingClientRect();
              return e.clientY < rect.top + rect.height / 2 ? 'above' : 'below';
            };

            return (
              <div
                key={layer.id}
                data-testid={`layer-row-${layer.id}`}
                data-layer-id={layer.id}
                data-z-index={layer.zIndex}
                draggable
                onDragStart={(e) => {
                  e.stopPropagation();
                  draggedSectionIdRef.current = null;
                  draggedLayerIdRef.current = layer.id;
                  setDraggedLayerId(layer.id);
                  e.dataTransfer.effectAllowed = 'move';
                  e.dataTransfer.setData('text/plain', layer.id);
                }}
                onDragOver={(e) => {
                  const activeId = draggedLayerIdRef.current;
                  if (!activeId || activeId === layer.id) {
                    if (dropTarget?.id === layer.id) setDropTarget(null);
                    return;
                  }
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'move';
                  const pos = computeDropPos(e);
                  if (!dropTarget || dropTarget.id !== layer.id || dropTarget.position !== pos) {
                    setDropTarget({ id: layer.id, position: pos });
                  }
                }}
                onDragLeave={(e) => {
                  if (
                    dropTarget?.id === layer.id &&
                    !e.currentTarget.contains(e.relatedTarget as Node | null)
                  ) {
                    setDropTarget(null);
                  }
                }}
                onDrop={(e) => {
                  const activeLayerId = draggedLayerIdRef.current;
                  if (!activeLayerId) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const sourceId = activeLayerId || e.dataTransfer.getData('text/plain');
                  const pos =
                    dropTarget?.id === layer.id ? dropTarget.position : computeDropPos(e);
                  draggedLayerIdRef.current = null;
                  setDraggedLayerId(null);
                  setDropTarget(null);
                  if (sourceId && sourceId !== layer.id) {
                    onReorderLayer(sourceId, layer.id, pos);
                  }
                }}
                onDragEnd={(e) => {
                  e.stopPropagation();
                  draggedLayerIdRef.current = null;
                  setDraggedLayerId(null);
                  setDropTarget(null);
                }}
                className={`relative group flex items-center gap-1.5 px-1.5 py-1.5 rounded-lg transition-colors ${
                  isBeingDragged
                    ? 'opacity-45 ring-1 ring-orange-500/50 bg-orange-500/10'
                    : isPrimary
                    ? 'bg-orange-500/15 dark:bg-white/[0.1] ring-1 ring-orange-500/40'
                    : isMultiSelected
                    ? 'bg-orange-500/8 dark:bg-orange-500/15 ring-1 ring-orange-500/25'
                    : 'hover:bg-zinc-100 dark:hover:bg-white/[0.04]'
                }`}
              >
                {dropPosHere === 'above' && (
                  <div
                    data-testid="layer-drop-indicator-above"
                    aria-hidden="true"
                    className="pointer-events-none absolute left-1 right-1 -top-0.5 h-[2px] bg-orange-500 rounded-full z-20 shadow-[0_0_6px_rgba(249,115,22,0.75)]"
                  >
                    <span className="absolute -left-0.5 -top-[3px] w-2 h-2 rounded-full bg-orange-500" />
                  </div>
                )}
                {dropPosHere === 'below' && (
                  <div
                    data-testid="layer-drop-indicator-below"
                    aria-hidden="true"
                    className="pointer-events-none absolute left-1 right-1 -bottom-0.5 h-[2px] bg-orange-500 rounded-full z-20 shadow-[0_0_6px_rgba(249,115,22,0.75)]"
                  >
                    <span className="absolute -left-0.5 -top-[3px] w-2 h-2 rounded-full bg-orange-500" />
                  </div>
                )}

                <span
                  aria-hidden="true"
                  title="Drag to reorder layer stack"
                  className="cursor-grab active:cursor-grabbing text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300 shrink-0 py-1"
                >
                  <GripVertical className="w-3.5 h-3.5" />
                </span>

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
                        draggable={false}
                        className="max-w-full max-h-full object-contain pointer-events-none"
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
                      <span aria-hidden="true">·</span>
                      <span>z{layer.zIndex}</span>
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
  );

  return (
    <aside
      aria-label="Layers and auto-scan sidebar"
      className="fixed inset-y-0 left-0 z-[60] lg:static lg:z-auto w-[264px] max-w-[85vw] border-r border-zinc-200 dark:border-white/[0.06] bg-white dark:bg-[#0E1014] flex flex-col shrink-0 overflow-hidden shadow-2xl lg:shadow-none"
    >
      {/* Hidden source file uploader remains mounted even if Source Image section is hidden/minimized */}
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

      {/* Sidebar Header (Layers & Scan) */}
      <div className="h-11 px-3 border-b border-zinc-200 dark:border-white/[0.06] flex items-center justify-between gap-1.5 shrink-0">
        <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-200 truncate">
          Layers &amp; Scan
        </span>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => setSectionsMenuOpen((v) => !v)}
            aria-expanded={sectionsMenuOpen}
            aria-label="Arrange or hide/show sidebar sections"
            title="Arrange, minimize, or hide/show sections"
            className={`relative flex items-center gap-1 px-1.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
              sectionsMenuOpen || hiddenSections.length > 0
                ? 'bg-orange-500/15 text-orange-600 dark:text-orange-400'
                : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06]'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Layout</span>
            {hiddenSections.length > 0 && (
              <span className="font-mono text-[10px] px-1 rounded bg-orange-500 text-zinc-950 font-semibold leading-tight">
                -{hiddenSections.length}
              </span>
            )}
          </button>

          {visibleSections.length > 0 && (
            <button
              type="button"
              onClick={() =>
                updateLayout((prev) =>
                  setAllSectionsMinimized(prev, !allVisibleMinimized)
                )
              }
              aria-label={
                allVisibleMinimized
                  ? 'Expand all sidebar sections'
                  : 'Minimize all sidebar sections'
              }
              title={
                allVisibleMinimized
                  ? 'Expand all sections'
                  : 'Minimize all sections'
              }
              className="p-1.5 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] rounded-md transition-colors cursor-pointer"
            >
              {allVisibleMinimized ? (
                <Maximize2 className="w-3.5 h-3.5" />
              ) : (
                <Minimize2 className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onClose}
            aria-label="Hide Layers & Scan sidebar"
            title="Hide Layers & Scan sidebar"
            className="p-1.5 text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-white/[0.06] rounded-md transition-colors cursor-pointer"
          >
            <PanelLeftClose className="w-3.5 h-3.5 hidden lg:block" />
            <X className="w-4 h-4 lg:hidden" />
          </button>
        </div>
      </div>

      {/* Section Arrange & Visibility Manager */}
      {sectionsMenuOpen && (
        <div
          data-testid="sidebar-layout-manager"
          className="px-3 py-2.5 border-b border-zinc-200 dark:border-white/[0.08] bg-zinc-50/90 dark:bg-[#13161D] space-y-2 shrink-0"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-200">
              Arrange &amp; Show Sections
            </span>
            <div className="flex items-center gap-2">
              {isCustomLayout && (
                <button
                  type="button"
                  onClick={() => setLayoutState(createDefaultSidebarLayoutState())}
                  className="text-[10.5px] font-medium text-orange-600 dark:text-orange-400 hover:underline cursor-pointer"
                >
                  Reset
                </button>
              )}
              <button
                type="button"
                onClick={() => setSectionsMenuOpen(false)}
                aria-label="Close layout panel"
                className="p-0.5 text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-100 rounded cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="space-y-1">
            {layoutState.order.map((sectionId, idx) => {
              const label = SECTION_LABELS[sectionId];
              const isHidden = layoutState.hidden[sectionId];
              const isMinimized = layoutState.minimized[sectionId];
              return (
                <div
                  key={sectionId}
                  data-testid={`layout-row-${sectionId}`}
                  className={`flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-md border text-[11px] ${
                    isHidden
                      ? 'bg-zinc-100/70 dark:bg-[#0E1014]/60 border-zinc-200/70 dark:border-white/[0.04] text-zinc-400 dark:text-zinc-500'
                      : 'bg-white dark:bg-[#0E1014] border-zinc-200 dark:border-white/[0.08] text-zinc-800 dark:text-zinc-200'
                  }`}
                >
                  <span className="font-medium truncate flex-1">{label}</span>
                  <div className="flex items-center gap-0.5 shrink-0">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() =>
                        updateLayout((prev) => ({
                          ...prev,
                          order: moveSectionInOrder(prev.order, sectionId, 'up'),
                        }))
                      }
                      aria-label={`Move ${label} up`}
                      title={`Move ${label} up`}
                      className="p-1 rounded text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white disabled:opacity-30 cursor-pointer disabled:cursor-default"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === layoutState.order.length - 1}
                      onClick={() =>
                        updateLayout((prev) => ({
                          ...prev,
                          order: moveSectionInOrder(prev.order, sectionId, 'down'),
                        }))
                      }
                      aria-label={`Move ${label} down`}
                      title={`Move ${label} down`}
                      className="p-1 rounded text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white disabled:opacity-30 cursor-pointer disabled:cursor-default"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={isHidden}
                      onClick={() =>
                        updateLayout((prev) => toggleSectionMinimized(prev, sectionId))
                      }
                      aria-label={
                        isMinimized
                          ? `Expand ${label} section from layout`
                          : `Minimize ${label} section from layout`
                      }
                      title={
                        isMinimized
                          ? `Expand ${label} section`
                          : `Minimize ${label} section`
                      }
                      className="p-1 rounded text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white disabled:opacity-30 cursor-pointer disabled:cursor-default"
                    >
                      {isMinimized ? (
                        <ChevronRight className="w-3 h-3" />
                      ) : (
                        <ChevronDown className="w-3 h-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateLayout((prev) =>
                          setSectionHidden(prev, sectionId, !isHidden)
                        )
                      }
                      aria-label={
                        isHidden ? `Show ${label} section` : `Hide ${label} section`
                      }
                      title={
                        isHidden ? `Show ${label} section` : `Hide ${label} section`
                      }
                      className={`p-1 rounded cursor-pointer ${
                        isHidden
                          ? 'text-zinc-400 hover:text-orange-500'
                          : 'text-orange-600 dark:text-orange-400 hover:bg-orange-500/10'
                      }`}
                    >
                      {isHidden ? (
                        <EyeOff className="w-3 h-3" />
                      ) : (
                        <Eye className="w-3 h-3" />
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* One-click restore strip when one or more sections are hidden */}
      {hiddenSections.length > 0 && !sectionsMenuOpen && (
        <div
          data-testid="hidden-sections-bar"
          className="px-3 py-1.5 border-b border-zinc-200 dark:border-white/[0.06] bg-zinc-50 dark:bg-[#12151C] flex items-center gap-1.5 flex-wrap shrink-0"
        >
          <span className="text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
            Hidden:
          </span>
          {hiddenSections.map((sectionId) => (
            <button
              key={sectionId}
              type="button"
              onClick={() =>
                updateLayout((prev) => setSectionHidden(prev, sectionId, false))
              }
              aria-label={`Show ${SECTION_LABELS[sectionId]} section`}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-white dark:bg-[#191D26] border border-zinc-200 dark:border-white/[0.08] hover:border-orange-500/50 text-[10.5px] font-medium text-zinc-700 dark:text-zinc-200 transition-colors cursor-pointer"
            >
              <Eye className="w-2.5 h-2.5 text-orange-500" />
              <span>{SECTION_LABELS[sectionId]}</span>
            </button>
          ))}
        </div>
      )}

      {/* Arrangeable, Minimizable Sections */}
      <div className="flex-1 min-h-0 flex flex-col overflow-y-auto">
        {visibleSections.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
            <EyeOff className="w-6 h-6 text-zinc-400 dark:text-zinc-600" />
            <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
              All sidebar sections are currently hidden.
            </p>
            <button
              type="button"
              onClick={() => updateLayout(showAllSections)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-400 text-zinc-950 font-semibold text-xs cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              Show All Sections
            </button>
          </div>
        ) : (
          visibleSections.map((sectionId) => {
            const isMinimized = layoutState.minimized[sectionId];
            const isSeparatedExpanded =
              sectionId === 'separated-layers' && !isMinimized;
            const dropPosHere =
              sectionDropTarget &&
              sectionDropTarget.id === sectionId &&
              draggedSectionId !== sectionId
                ? sectionDropTarget.position
                : null;

            const computeSectionDropPos = (
              e: React.DragEvent<HTMLElement>
            ): 'above' | 'below' => {
              const rect = e.currentTarget.getBoundingClientRect();
              return e.clientY < rect.top + rect.height / 2 ? 'above' : 'below';
            };

            const summary =
              sectionId === 'source' && isMinimized && sourceAsset ? (
                <span className="text-[10px] font-mono text-zinc-400 dark:text-zinc-500 truncate">
                  {sourceAsset.width}×{sourceAsset.height}
                </span>
              ) : sectionId === 'auto-scan' && isMinimized ? (
                <span className="text-[10px] font-mono text-zinc-400 dark:text-zinc-500 shrink-0">
                  {aiEnabled ? 'AI On' : 'AI Off'}
                </span>
              ) : sectionId === 'separated-layers' ? (
                <span className="text-[11px] font-mono text-zinc-500 tabular-nums shrink-0">
                  {hasActiveFilter
                    ? `${filteredTopDown.length}/${layers.length}`
                    : layers.length}
                </span>
              ) : null;

            const extraActions =
              sectionId === 'separated-layers' && layers.length > 0 ? (
                <button
                  type="button"
                  onClick={onClearAllLayers}
                  className="text-[11px] font-medium text-zinc-500 hover:text-rose-600 dark:hover:text-rose-400 transition-colors cursor-pointer px-1"
                >
                  Clear
                </button>
              ) : null;

            return (
              <section
                key={sectionId}
                data-testid={`sidebar-section-${sectionId}`}
                aria-label={SECTION_LABELS[sectionId]}
                onDragOver={(e) => {
                  const activeSection = draggedSectionIdRef.current;
                  if (!activeSection || activeSection === sectionId) {
                    if (sectionDropTarget?.id === sectionId) {
                      setSectionDropTarget(null);
                    }
                    return;
                  }
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  const pos = computeSectionDropPos(e);
                  if (
                    !sectionDropTarget ||
                    sectionDropTarget.id !== sectionId ||
                    sectionDropTarget.position !== pos
                  ) {
                    setSectionDropTarget({ id: sectionId, position: pos });
                  }
                }}
                onDragLeave={(e) => {
                  if (
                    sectionDropTarget?.id === sectionId &&
                    !e.currentTarget.contains(e.relatedTarget as Node | null)
                  ) {
                    setSectionDropTarget(null);
                  }
                }}
                onDrop={(e) => {
                  const activeSection = draggedSectionIdRef.current;
                  if (!activeSection) return;
                  e.preventDefault();
                  const pos =
                    sectionDropTarget?.id === sectionId
                      ? sectionDropTarget.position
                      : computeSectionDropPos(e);
                  draggedSectionIdRef.current = null;
                  setDraggedSectionId(null);
                  setSectionDropTarget(null);
                  if (activeSection !== sectionId) {
                    updateLayout((prev) => ({
                      ...prev,
                      order: reorderSectionByDrop(
                        prev.order,
                        activeSection,
                        sectionId,
                        pos
                      ),
                    }));
                  }
                }}
                className={`relative border-b border-zinc-200 dark:border-white/[0.06] ${
                  isSeparatedExpanded
                    ? 'flex-1 min-h-[200px] flex flex-col'
                    : 'shrink-0'
                }`}
              >
                {dropPosHere === 'above' && (
                  <div
                    data-testid={`section-drop-indicator-above-${sectionId}`}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-1 right-1 top-0 h-[2px] bg-orange-500 rounded-full z-30 shadow-[0_0_6px_rgba(249,115,22,0.8)]"
                  />
                )}
                {dropPosHere === 'below' && (
                  <div
                    data-testid={`section-drop-indicator-below-${sectionId}`}
                    aria-hidden="true"
                    className="pointer-events-none absolute left-1 right-1 bottom-0 h-[2px] bg-orange-500 rounded-full z-30 shadow-[0_0_6px_rgba(249,115,22,0.8)]"
                  />
                )}

                {renderSectionHeader(sectionId, { summary, extraActions })}

                {!isMinimized && (
                  <>
                    {sectionId === 'source' && renderSourceSectionBody()}
                    {sectionId === 'auto-scan' && renderAutoScanSectionBody()}
                    {sectionId === 'separated-layers' &&
                      renderSeparatedLayersBody()}
                  </>
                )}
              </section>
            );
          })
        )}
      </div>
    </aside>
  );
};
