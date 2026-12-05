export type SidebarSectionId = 'source' | 'auto-scan' | 'separated-layers';

export const DEFAULT_SIDEBAR_SECTION_ORDER: readonly SidebarSectionId[] = [
  'source',
  'auto-scan',
  'separated-layers',
];

export const SIDEBAR_LAYOUT_STORAGE_KEY = 'layermotion:left-sidebar-layout:v1';

export interface SidebarSectionLayoutState {
  order: SidebarSectionId[];
  minimized: Record<SidebarSectionId, boolean>;
  hidden: Record<SidebarSectionId, boolean>;
}

const VALID_SECTION_IDS = new Set<SidebarSectionId>(DEFAULT_SIDEBAR_SECTION_ORDER);

export function createDefaultSidebarLayoutState(): SidebarSectionLayoutState {
  return {
    order: [...DEFAULT_SIDEBAR_SECTION_ORDER],
    minimized: {
      source: false,
      'auto-scan': false,
      'separated-layers': false,
    },
    hidden: {
      source: false,
      'auto-scan': false,
      'separated-layers': false,
    },
  };
}

export function normalizeSidebarLayoutState(raw: unknown): SidebarSectionLayoutState {
  const defaults = createDefaultSidebarLayoutState();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }

  const candidate = raw as Partial<SidebarSectionLayoutState>;
  const seen = new Set<SidebarSectionId>();
  const normalizedOrder: SidebarSectionId[] = [];

  if (Array.isArray(candidate.order)) {
    for (const item of candidate.order) {
      if (typeof item === 'string' && VALID_SECTION_IDS.has(item as SidebarSectionId)) {
        const id = item as SidebarSectionId;
        if (!seen.has(id)) {
          seen.add(id);
          normalizedOrder.push(id);
        }
      }
    }
  }

  for (const fallbackId of DEFAULT_SIDEBAR_SECTION_ORDER) {
    if (!seen.has(fallbackId)) {
      normalizedOrder.push(fallbackId);
    }
  }

  const rawMin = (candidate.minimized && typeof candidate.minimized === 'object'
    ? candidate.minimized
    : {}) as Partial<Record<SidebarSectionId, unknown>>;
  const rawHidden = (candidate.hidden && typeof candidate.hidden === 'object'
    ? candidate.hidden
    : {}) as Partial<Record<SidebarSectionId, unknown>>;

  return {
    order: normalizedOrder,
    minimized: {
      source: Boolean(rawMin.source),
      'auto-scan': Boolean(rawMin['auto-scan']),
      'separated-layers': Boolean(rawMin['separated-layers']),
    },
    hidden: {
      source: Boolean(rawHidden.source),
      'auto-scan': Boolean(rawHidden['auto-scan']),
      'separated-layers': Boolean(rawHidden['separated-layers']),
    },
  };
}

export function parseStoredSidebarLayout(rawJson: string | null): SidebarSectionLayoutState {
  if (!rawJson) return createDefaultSidebarLayoutState();
  try {
    return normalizeSidebarLayoutState(JSON.parse(rawJson));
  } catch {
    return createDefaultSidebarLayoutState();
  }
}

export function toggleSectionMinimized(
  state: SidebarSectionLayoutState,
  id: SidebarSectionId
): SidebarSectionLayoutState {
  return {
    ...state,
    minimized: {
      ...state.minimized,
      [id]: !state.minimized[id],
    },
  };
}

export function setAllSectionsMinimized(
  state: SidebarSectionLayoutState,
  minimized: boolean
): SidebarSectionLayoutState {
  return {
    ...state,
    minimized: {
      source: minimized,
      'auto-scan': minimized,
      'separated-layers': minimized,
    },
  };
}

export function setSectionHidden(
  state: SidebarSectionLayoutState,
  id: SidebarSectionId,
  hidden: boolean
): SidebarSectionLayoutState {
  return {
    ...state,
    hidden: {
      ...state.hidden,
      [id]: hidden,
    },
  };
}

export function showAllSections(
  state: SidebarSectionLayoutState
): SidebarSectionLayoutState {
  return {
    ...state,
    hidden: {
      source: false,
      'auto-scan': false,
      'separated-layers': false,
    },
  };
}

export function moveSectionInOrder(
  order: readonly SidebarSectionId[],
  id: SidebarSectionId,
  direction: 'up' | 'down'
): SidebarSectionId[] {
  const index = order.indexOf(id);
  if (index === -1) return [...order];
  const nextIndex = direction === 'up' ? index - 1 : index + 1;
  if (nextIndex < 0 || nextIndex >= order.length) return [...order];

  const copy = [...order];
  const [moved] = copy.splice(index, 1);
  copy.splice(nextIndex, 0, moved);
  return copy;
}

export function reorderSectionByDrop(
  order: readonly SidebarSectionId[],
  draggedId: SidebarSectionId,
  targetId: SidebarSectionId,
  position: 'above' | 'below'
): SidebarSectionId[] {
  if (draggedId === targetId) return [...order];
  const fromIdx = order.indexOf(draggedId);
  const targetIdx = order.indexOf(targetId);
  if (fromIdx === -1 || targetIdx === -1) return [...order];

  const withoutDragged = order.filter((item) => item !== draggedId);
  const adjustedTargetIdx = withoutDragged.indexOf(targetId);
  const insertAt = position === 'above' ? adjustedTargetIdx : adjustedTargetIdx + 1;

  const result = [...withoutDragged];
  result.splice(insertAt, 0, draggedId);
  return result;
}

export function getHiddenSectionIds(
  state: SidebarSectionLayoutState
): SidebarSectionId[] {
  return state.order.filter((id) => state.hidden[id]);
}

export function getVisibleSectionIds(
  state: SidebarSectionLayoutState
): SidebarSectionId[] {
  return state.order.filter((id) => !state.hidden[id]);
}

export function isDefaultSidebarLayout(
  state: SidebarSectionLayoutState
): boolean {
  return (
    state.order.every((id, idx) => id === DEFAULT_SIDEBAR_SECTION_ORDER[idx]) &&
    DEFAULT_SIDEBAR_SECTION_ORDER.every(
      (id) => !state.minimized[id] && !state.hidden[id]
    )
  );
}
