import JSZip from 'jszip';
import type {
  CleanupOptions,
  CodeSceneSpec,
  CompositionConfig,
  ExtractedLayer,
  MotionStyleTheme,
  NormalizedBox,
  PixelBox,
} from '../types/layers';
import {
  applyTransparentCleanup,
  estimateBackgroundColor,
  scanConnectedComponents,
  smartSelectAtPoint,
} from './segmentation';
import { analyzeLayersToCodeSpec } from './imageToCode';
import { generateRemotionCode, sanitizeLayerFilename } from './remotionCodegen';

export interface LoadedSourceCanvas {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  imageData: ImageData;
  width: number;
  height: number;
  bgColor: [number, number, number];
}

export async function loadImageToCanvas(url: string): Promise<LoadedSourceCanvas> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        reject(new Error('Could not initialize 2D canvas context.'));
        return;
      }
      ctx.drawImage(img, 0, 0);
      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const bgColor = estimateBackgroundColor(imageData.data, canvas.width, canvas.height);
      resolve({
        canvas,
        ctx,
        imageData,
        width: canvas.width,
        height: canvas.height,
        bgColor,
      });
    };
    img.onerror = () => reject(new Error(`Failed to load source image: ${url}`));
    img.src = url;
  });
}

export function normalizedBoxToPixelBox(
  box: NormalizedBox,
  width: number,
  height: number
): PixelBox {
  const xmin = Math.max(0, Math.min(999, box.xmin));
  const ymin = Math.max(0, Math.min(999, box.ymin));
  const xmax = Math.max(xmin + 1, Math.min(1000, box.xmax));
  const ymax = Math.max(ymin + 1, Math.min(1000, box.ymax));

  const x = Math.round((xmin / 1000) * width);
  const y = Math.round((ymin / 1000) * height);
  const w = Math.max(8, Math.round(((xmax - xmin) / 1000) * width));
  const h = Math.max(8, Math.round(((ymax - ymin) / 1000) * height));

  return {
    x: Math.min(width - 8, x),
    y: Math.min(height - 8, y),
    width: Math.min(width - Math.min(width - 8, x), w),
    height: Math.min(height - Math.min(height - 8, y), h),
  };
}

/**
 * Renders a transparent PNG Data URL for a given bounding box & cleanup configuration.
 */
export function renderLayerTransparentPng(
  source: LoadedSourceCanvas,
  bbox: PixelBox,
  cleanup: CleanupOptions
): string {
  const x = Math.max(0, Math.min(source.width - 1, Math.round(bbox.x)));
  const y = Math.max(0, Math.min(source.height - 1, Math.round(bbox.y)));
  const w = Math.max(1, Math.min(source.width - x, Math.round(bbox.width)));
  const h = Math.max(1, Math.min(source.height - y, Math.round(bbox.height)));

  const cropCanvas = document.createElement('canvas');
  cropCanvas.width = w;
  cropCanvas.height = h;
  const cropCtx = cropCanvas.getContext('2d', { willReadFrequently: true });
  if (!cropCtx) return '';

  const rawCrop = source.ctx.getImageData(x, y, w, h);
  const cleanedPixels = applyTransparentCleanup(rawCrop.data, w, h, {
    ...cleanup,
    bgColor: cleanup.bgColor ?? source.bgColor,
  });

  const outData = new ImageData(new Uint8ClampedArray(cleanedPixels), w, h);
  cropCtx.putImageData(outData, 0, 0);
  return cropCanvas.toDataURL('image/png');
}

export function runLocalShapeScan(source: LoadedSourceCanvas, tolerance = 38) {
  return scanConnectedComponents(
    source.imageData.data,
    source.width,
    source.height,
    tolerance,
    Math.max(120, Math.round(source.width * source.height * 0.0004))
  );
}

export function runLocalSmartSelect(
  source: LoadedSourceCanvas,
  pxX: number,
  pxY: number,
  tolerance = 36
) {
  return smartSelectAtPoint(
    source.imageData.data,
    source.width,
    source.height,
    pxX,
    pxY,
    tolerance
  );
}

export function downloadDataUrl(dataUrl: string, filename: string): void {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

export async function exportRemotionZipBundle(
  layers: ExtractedLayer[],
  config: CompositionConfig,
  projectName: string
): Promise<void> {
  const zip = new JSZip();
  const layersFolder = zip.folder('public/layers');
  const activeLayers = [...layers]
    .filter((l) => l.visible && l.previewDataUrl)
    .sort((a, b) => a.zIndex - b.zIndex);

  activeLayers.forEach((layer, idx) => {
    if (!layer.previewDataUrl || !layersFolder) return;
    const base64 = layer.previewDataUrl.split(',')[1];
    if (base64) {
      layersFolder.file(sanitizeLayerFilename(layer.name, idx), base64, { base64: true });
    }
  });

  const tsxCode = generateRemotionCode(layers, config);
  zip.file('src/LayerMotionScene.tsx', tsxCode);
  zip.file(
    'layers-manifest.json',
    JSON.stringify(
      {
        projectName,
        composition: config,
        layers: activeLayers.map((l, idx) => ({
          id: l.id,
          name: l.name,
          file: sanitizeLayerFilename(l.name, idx),
          category: l.category,
          shape: l.shape,
          bbox: l.bbox,
          zIndex: l.zIndex,
          motion: l.motion,
        })),
      },
      null,
      2
    )
  );

  const blob = await zip.generateAsync({ type: 'blob' });
  const blobUrl = URL.createObjectURL(blob);
  downloadDataUrl(blobUrl, `${projectName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-remotion-pack.zip`);
  setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
}

export function analyzeSourceToCodeSpec(
  source: LoadedSourceCanvas,
  layers: ExtractedLayer[],
  config: CompositionConfig,
  theme: MotionStyleTheme = 'clean-ui'
): CodeSceneSpec {
  return analyzeLayersToCodeSpec(
    {
      data: source.imageData.data,
      width: source.width,
      height: source.height,
    },
    layers,
    config,
    theme
  );
}

