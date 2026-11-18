import type { LayerMaskRegion, PersistedLayer, PixelBox } from '../types/layers';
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

