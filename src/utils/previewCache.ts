import type { LayerMaskRegion, PersistedLayer } from '../types/layers';
import {
  dataUrlToBlob,
  renderLayerRgbaBuffer,
  type LoadedSourceCanvas,
} from './canvasProcessor';

function hashMaskRegion(region: LayerMaskRegion | undefined): string {
  if (!region) return '-';
  let h = 2166136261;
  const rle = region.rle;
  for (let i = 0; i < rle.length; i++) {
    h ^= rle[i];
    h = Math.imul(h, 16777619);
  }
  return `${region.bbox.x},${region.bbox.y},${region.bbox.width},${region.bbox.height}:${rle.length}:${h >>> 0}`;
}

export function computeLayerRenderKey(
  sourceKey: string,
  layer: Pick<
    PersistedLayer,
    | 'bbox'
    | 'cleanup'
    | 'isParentBase'
    | 'selectionMask'
    | 'erasedMask'
    | 'restoredMask'
    | 'inpaintMask'
  >
): string {
  const c = layer.cleanup;
  return [
    sourceKey,
    layer.bbox.x,
    layer.bbox.y,
    layer.bbox.width,
    layer.bbox.height,
    layer.isParentBase ? 1 : 0,
    c.tolerance,
    c.edgeFeather,
    Math.round(c.maskExpand ?? 0),
    Math.round(c.erasedFeather ?? 0),
    c.punchInteriorHoles ? 1 : 0,
    c.preserveEnclosedChildren ? 1 : 0,
    c.defringe ? 1 : 0,
    c.useLocalCropBg ? 1 : 0,
    c.preserveMultiColorObject ? 1 : 0,
    c.openCvGrabCut ? 1 : 0,
    c.openCvAdaptiveMatte ? 1 : 0,
    c.seedPoint ? `${c.seedPoint.x},${c.seedPoint.y}` : '-',
    c.bgColor ? c.bgColor.join(',') : '-',
    hashMaskRegion(layer.selectionMask),
    hashMaskRegion(layer.erasedMask),
    hashMaskRegion(layer.restoredMask),
    hashMaskRegion(layer.inpaintMask),
  ].join('|');
}

export class LayerPreviewCache {
  private readonly maxEntries: number;
  private readonly cache = new Map<string, string>();
  private readonly pendingRevoke = new Set<string>();

  constructor(maxEntries = 180) {
    this.maxEntries = maxEntries;
  }

  getCached(key: string): string | undefined {
    const existing = this.cache.get(key);
    if (!existing) return undefined;
    // Refresh LRU order
    this.cache.delete(key);
    this.cache.set(key, existing);
    return existing;
  }

  getOrRender(
    sourceKey: string,
    loaded: LoadedSourceCanvas,
    layer: PersistedLayer
  ): string {
    const key = computeLayerRenderKey(sourceKey, layer);
    const hit = this.getCached(key);
    if (hit) return hit;

    const { dataUrl } = renderLayerRgbaBuffer(loaded, layer.bbox, layer.cleanup, {
      isParentBase: layer.isParentBase,
      selectionMask: layer.selectionMask,
      erasedMask: layer.erasedMask,
      restoredMask: layer.restoredMask,
      inpaintMask: layer.inpaintMask,
    });

    if (!dataUrl) return '';
    const blob = dataUrlToBlob(dataUrl);
    const url = blob ? URL.createObjectURL(blob) : dataUrl;

    this.cache.set(key, url);
    if (this.cache.size > this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        const oldestUrl = this.cache.get(oldestKey);
        this.cache.delete(oldestKey);
        if (oldestUrl && oldestUrl.startsWith('blob:')) {
          // Delay revocation briefly so any in-flight React frame swap completes cleanly
          this.pendingRevoke.add(oldestUrl);
          setTimeout(() => {
            if (this.pendingRevoke.has(oldestUrl)) {
              URL.revokeObjectURL(oldestUrl);
              this.pendingRevoke.delete(oldestUrl);
            }
          }, 15000);
        }
      }
    }

    return url;
  }

  clear(): void {
    for (const url of this.cache.values()) {
      if (url.startsWith('blob:')) {
        URL.revokeObjectURL(url);
      }
    }
    this.cache.clear();
    for (const url of this.pendingRevoke) {
      URL.revokeObjectURL(url);
    }
    this.pendingRevoke.clear();
  }
}

export async function urlToBase64DataUrl(url: string): Promise<string> {
  if (url.startsWith('data:')) return url;
  const res = await fetch(url);
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to encode blob as data URL.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read blob preview.'));
    reader.readAsDataURL(blob);
  });
}
