import type {
  LayerCategory,
  LayerMaskRegion,
  PersistedLayer,
  PixelBox,
  ScanFilterMode,
} from '../types/layers';
import {
  createMaskRegionFromSubMask,
  decodeMaskRegionIntoBox,
  unionBoxes,
} from './layerMasks';

/**
 * Clones a persisted layer cleanly without altering its source-aligned mask coordinates.
 */
export function duplicateLayerRecord(
  layer: PersistedLayer,
  newId: string,
  nextZIndex: number
): PersistedLayer {
  return {
    ...layer,
    id: newId,
    name: `${layer.name} Copy`,
    zIndex: nextZIndex,
    locked: false,
    isParentBase: false,
    cleanup: { ...layer.cleanup },
    motion: { ...layer.motion },
    bbox: { ...layer.bbox },
    selectionMask: layer.selectionMask
      ? {
          bbox: { ...layer.selectionMask.bbox },
          rle: [...layer.selectionMask.rle],
        }
      : undefined,
    erasedMask: layer.erasedMask
      ? {
          bbox: { ...layer.erasedMask.bbox },
          rle: [...layer.erasedMask.rle],
        }
      : undefined,
    restoredMask: layer.restoredMask
      ? {
          bbox: { ...layer.restoredMask.bbox },
          rle: [...layer.restoredMask.rle],
        }
      : undefined,
  };
}

/**
 * Pure merge helper combining 2+ selected layers using per-layer opaque masks into
 * a single unified layer with combined selectionMask and union bounding box.
 */
export function buildMergedLayerRecord(params: {
  layersToMerge: PersistedLayer[];
  layerOpaqueMasks: Array<{ layer: PersistedLayer; mask: LayerMaskRegion | null }>;
  newId: string;
}): PersistedLayer | null {
  const { layersToMerge, layerOpaqueMasks, newId } = params;
  if (layersToMerge.length < 2) return null;

  let mergedBox: PixelBox | null = null;
  for (const item of layerOpaqueMasks) {
    const b = item.mask?.bbox ?? item.layer.bbox;
    mergedBox = mergedBox ? unionBoxes(mergedBox, b) : { ...b };
  }
  if (!mergedBox || mergedBox.width <= 0 || mergedBox.height <= 0) return null;

  const w = Math.round(mergedBox.width);
  const h = Math.round(mergedBox.height);
  const combined = new Uint8Array(w * h);

  for (const item of layerOpaqueMasks) {
    if (item.mask) {
      const decoded = decodeMaskRegionIntoBox(item.mask, mergedBox);
      if (decoded) {
        for (let i = 0; i < combined.length; i++) {
          if (decoded[i]) combined[i] = 1;
        }
      }
    } else {
      const lb = item.layer.bbox;
      const x0 = Math.max(0, Math.round(lb.x - mergedBox.x));
      const y0 = Math.max(0, Math.round(lb.y - mergedBox.y));
      const x1 = Math.min(w, Math.round(lb.x + lb.width - mergedBox.x));
      const y1 = Math.min(h, Math.round(lb.y + lb.height - mergedBox.y));
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          combined[y * w + x] = 1;
        }
      }
    }
  }

  const selectionMask = createMaskRegionFromSubMask(combined, mergedBox);
  if (!selectionMask) return null;

  const sortedByZ = [...layersToMerge].sort((a, b) => a.zIndex - b.zIndex);
  const topLayer = sortedByZ[sortedByZ.length - 1];
  const baseLayer = sortedByZ[0];
  const maxFeather = Math.max(...layersToMerge.map((l) => l.cleanup.edgeFeather ?? 1));

  return {
    id: newId,
    name: `${topLayer.name} + ${layersToMerge.length - 1}`,
    category: topLayer.category,
    shape: 'organic',
    bbox: selectionMask.bbox,
    zIndex: topLayer.zIndex,
    visible: true,
    locked: false,
    confidence: topLayer.confidence,
    sourceMethod: 'smart-brush',
    parentLayerId: baseLayer.parentLayerId ?? null,
    selectionMask,
    cleanup: {
      tolerance: 0,
      edgeFeather: maxFeather,
      maskExpand: 0,
      punchInteriorHoles: false,
      preserveEnclosedChildren: true,
      defringe: true,
      preserveMultiColorObject: true,
    },
    motion: { ...topLayer.motion },
  };
}

/**
 * Filters layers by a case-insensitive trimmed substring match on layer name.
 */
export function filterLayersByName<T extends { name: string }>(
  layers: readonly T[],
  query: string
): T[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...layers];
  return layers.filter((layer) => layer.name.toLowerCase().includes(normalized));
}

export interface CategoryLayerCounts {
  all: number;
  'ui-element': number;
  shape: number;
  object: number;
}

/**
 * Counts separated layers by category so All / UI / Shape / Object tabs display live totals.
 */
export function countLayersByCategory<T extends { category: LayerCategory }>(
  layers: readonly T[]
): CategoryLayerCounts {
  const counts: CategoryLayerCounts = {
    all: layers.length,
    'ui-element': 0,
    shape: 0,
    object: 0,
  };
  for (const layer of layers) {
    if (layer.category === 'ui-element') counts['ui-element']++;
    else if (layer.category === 'shape') counts.shape++;
    else if (layer.category === 'object') counts.object++;
  }
  return counts;
}

/**
 * Filters layers by both active category tab (All / UI / Shape / Object) and search query.
 */
export function filterLayersByCategoryAndName<T extends { name: string; category: LayerCategory }>(
  layers: readonly T[],
  categoryFilter: ScanFilterMode,
  query: string
): T[] {
  const byCategory =
    categoryFilter === 'all'
      ? layers
      : layers.filter((layer) => layer.category === categoryFilter);
  return filterLayersByName(byCategory, query);
}

/**
 * Reorders layers visually from a top-down Layers panel drop (highest zIndex at top,
 * lowest zIndex = 1 at bottom) and reassigns contiguous zIndex values (1..N) across
 * the full stack while preserving non-filtered layer ordering.
 */
export function reorderLayersByDrop<T extends { id: string; zIndex: number }>(
  layers: readonly T[],
  draggedId: string,
  targetId: string,
  position: 'above' | 'below'
): T[] {
  if (!draggedId || !targetId || draggedId === targetId || layers.length < 2) {
    return [...layers];
  }

  const topDown = [...layers].sort((a, b) => b.zIndex - a.zIndex);
  const fromIdx = topDown.findIndex((l) => l.id === draggedId);
  const initialTargetIdx = topDown.findIndex((l) => l.id === targetId);
  if (fromIdx < 0 || initialTargetIdx < 0) {
    return [...layers];
  }

  const [moved] = topDown.splice(fromIdx, 1);
  const targetIdxAfterRemoval = topDown.findIndex((l) => l.id === targetId);
  if (targetIdxAfterRemoval < 0) {
    return [...layers];
  }

  const insertIdx =
    position === 'above' ? targetIdxAfterRemoval : targetIdxAfterRemoval + 1;
  topDown.splice(insertIdx, 0, moved);

  const total = topDown.length;
  const updated = topDown.map((layer, idx) => ({
    ...layer,
    zIndex: total - idx,
  }));

  const prevZById = new Map(layers.map((l) => [l.id, l.zIndex]));
  const changed = updated.some((l) => prevZById.get(l.id) !== l.zIndex);
  return changed ? updated : [...layers];
}
