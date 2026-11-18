import type { ExtractedLayer, LayerCategory } from '../types/layers';
import { sanitizeLayerFilename } from './remotionCodegen';

export type BatchZipOrganization = 'by-category' | 'flat';

export interface BatchExportEntry {
  layer: ExtractedLayer;
  filename: string;
  folder: string;
  archivePath: string;
}

export interface BatchZipPlan {
  zipFilename: string;
  entries: BatchExportEntry[];
  manifestJson: string;
}

export function getLayerCategoryFolder(category: LayerCategory): string {
  switch (category) {
    case 'ui-element':
      return 'ui-elements';
    case 'shape':
      return 'shapes';
    case 'object':
      return 'objects';
    default:
      return 'layers';
  }
}

export function toggleBatchLayerSelection(
  current: ReadonlySet<string>,
  layerId: string
): Set<string> {
  const next = new Set(current);
  if (next.has(layerId)) {
    next.delete(layerId);
  } else {
    next.add(layerId);
  }
  return next;
}

export function selectAllBatchLayers(layers: ReadonlyArray<{ id: string }>): Set<string> {
  return new Set(layers.map((l) => l.id));
}

export function buildBatchZipPlan(params: {
  layers: ExtractedLayer[];
  selectedIds: ReadonlySet<string>;
  projectName: string;
  organization?: BatchZipOrganization;
}): BatchZipPlan {
  const { layers, selectedIds, projectName, organization = 'by-category' } = params;
  const eligible = [...layers]
    .filter((l) => l.visible && Boolean(l.previewDataUrl) && selectedIds.has(l.id))
    .sort((a, b) => a.zIndex - b.zIndex);

  const usedPaths = new Set<string>();
  const entries: BatchExportEntry[] = eligible.map((layer, idx) => {
    const baseFilename = sanitizeLayerFilename(layer.name, idx);
    const folder = organization === 'by-category' ? getLayerCategoryFolder(layer.category) : 'pngs';
    let candidatePath = `${folder}/${baseFilename}`;
    let dedupeIdx = 2;
    while (usedPaths.has(candidatePath)) {
      const stem = baseFilename.replace(/\.png$/i, '');
      candidatePath = `${folder}/${stem}-${dedupeIdx}.png`;
      dedupeIdx += 1;
    }
    usedPaths.add(candidatePath);
    const finalFilename = candidatePath.slice(folder.length + 1);
    return {
      layer,
      filename: finalFilename,
      folder,
      archivePath: candidatePath,
    };
  });

  const safeProjectSlug =
    projectName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'layer-motion-project';

  const manifestJson = JSON.stringify(
    {
      projectName,
      organization,
      exportedCount: entries.length,
      assets: entries.map((entry) => ({
        id: entry.layer.id,
        name: entry.layer.name,
        category: entry.layer.category,
        shape: entry.layer.shape,
        blendMode: entry.layer.blendMode ?? 'normal',
        zIndex: entry.layer.zIndex,
        bbox: entry.layer.bbox,
        file: entry.archivePath,
      })),
    },
    null,
    2
  );

  return {
    zipFilename: `${safeProjectSlug}-batch-pngs.zip`,
    entries,
    manifestJson,
  };
}
