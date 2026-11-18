import type { PixelBox } from '../types/layers';

export const MIN_CANVAS_ZOOM = 0.1;
export const MAX_CANVAS_ZOOM = 8;
export const BASE_CANVAS_WIDTH = 780;

export const ZOOM_PRESETS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 6, 8] as const;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(MIN_CANVAS_ZOOM, Math.min(MAX_CANVAS_ZOOM, Number(zoom.toFixed(2))));
}

/**
 * Steps zoom smoothly through standard creative-studio preset stops (25%..800%).
 */
export function stepZoom(currentZoom: number, direction: 'in' | 'out'): number {
  const z = clampZoom(currentZoom);
  const eps = 0.02;
  if (direction === 'in') {
    for (const preset of ZOOM_PRESETS) {
      if (preset > z + eps) return preset;
    }
    return MAX_CANVAS_ZOOM;
  }
  for (let i = ZOOM_PRESETS.length - 1; i >= 0; i--) {
    if (ZOOM_PRESETS[i] < z - eps) return ZOOM_PRESETS[i];
  }
  return MIN_CANVAS_ZOOM;
}

/**
 * Computes the rendered stage width/height in CSS pixels for a given zoom factor.
 */
export function computeStagePixelSize(
  imageWidth: number,
  imageHeight: number,
  zoom: number,
  baseWidth: number = BASE_CANVAS_WIDTH
): { width: number; height: number } {
  const safeW = Math.max(1, imageWidth);
  const safeH = Math.max(1, imageHeight);
  const width = Math.max(40, Math.round(baseWidth * clampZoom(zoom)));
  const height = Math.max(40, Math.round((width * safeH) / safeW));
  return { width, height };
}

/**
 * Computes the zoom factor that fits the entire image stage cleanly inside the viewport.
 */
export function computeFitZoom(params: {
  viewportWidth: number;
  viewportHeight: number;
  imageWidth: number;
  imageHeight: number;
  baseWidth?: number;
  padding?: number;
}): number {
  const {
    viewportWidth,
    viewportHeight,
    imageWidth,
    imageHeight,
    baseWidth = BASE_CANVAS_WIDTH,
    padding = 48,
  } = params;
  if (viewportWidth <= 0 || viewportHeight <= 0 || imageWidth <= 0 || imageHeight <= 0) {
    return 1;
  }
  const availW = Math.max(80, viewportWidth - padding * 2);
  const availH = Math.max(80, viewportHeight - padding * 2);
  const fitWidthByW = availW;
  const fitWidthByH = (availH * imageWidth) / imageHeight;
  const targetWidth = Math.min(fitWidthByW, fitWidthByH);
  return clampZoom(targetWidth / baseWidth);
}

/**
 * Computes scrollLeft/scrollTop so normalized stage point (normX, normY) stays anchored
 * under (pointerOffsetX, pointerOffsetY) inside the scrollable viewport after zoom changes.
 */
export function computeAnchoredScroll(params: {
  normX: number;
  normY: number;
  stageWidth: number;
  stageHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  pointerOffsetX: number;
  pointerOffsetY: number;
  stagePadding?: number;
}): { scrollLeft: number; scrollTop: number } {
  const {
    normX,
    normY,
    stageWidth,
    stageHeight,
    viewportWidth,
    viewportHeight,
    pointerOffsetX,
    pointerOffsetY,
    stagePadding = 32,
  } = params;

  const totalW = Math.max(viewportWidth, stageWidth + stagePadding * 2);
  const totalH = Math.max(viewportHeight, stageHeight + stagePadding * 2);
  const stageLeft = Math.max(stagePadding, (totalW - stageWidth) / 2);
  const stageTop = Math.max(stagePadding, (totalH - stageHeight) / 2);

  const maxScrollLeft = Math.max(0, totalW - viewportWidth);
  const maxScrollTop = Math.max(0, totalH - viewportHeight);

  const targetLeft = stageLeft + normX * stageWidth - pointerOffsetX;
  const targetTop = stageTop + normY * stageHeight - pointerOffsetY;

  return {
    scrollLeft: Math.max(0, Math.min(maxScrollLeft, Math.round(targetLeft))),
    scrollTop: Math.max(0, Math.min(maxScrollTop, Math.round(targetTop))),
  };
}

/**
 * Computes optimal zoom and centered scroll target to frame a specific layer bounding box.
 */
export function computeZoomToSelection(params: {
  bbox: PixelBox;
  imageWidth: number;
  imageHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  baseWidth?: number;
  padding?: number;
  stagePadding?: number;
}): { zoom: number; scrollLeft: number; scrollTop: number } {
  const {
    bbox,
    imageWidth,
    imageHeight,
    viewportWidth,
    viewportHeight,
    baseWidth = BASE_CANVAS_WIDTH,
    padding = 96,
    stagePadding = 32,
  } = params;

  const boxW = Math.max(16, bbox.width);
  const boxH = Math.max(16, bbox.height);
  const availW = Math.max(80, viewportWidth - padding);
  const availH = Math.max(80, viewportHeight - padding);

  const targetStageWForW = (availW * imageWidth) / boxW;
  const targetStageWForH = ((availH * imageHeight) / boxH) * (imageWidth / Math.max(1, imageHeight));
  const desiredStageW = Math.min(targetStageWForW, targetStageWForH);
  const zoom = clampZoom(desiredStageW / baseWidth);

  const { width: stageWidth, height: stageHeight } = computeStagePixelSize(
    imageWidth,
    imageHeight,
    zoom,
    baseWidth
  );

  const normX = (bbox.x + bbox.width / 2) / Math.max(1, imageWidth);
  const normY = (bbox.y + bbox.height / 2) / Math.max(1, imageHeight);

  const { scrollLeft, scrollTop } = computeAnchoredScroll({
    normX,
    normY,
    stageWidth,
    stageHeight,
    viewportWidth,
    viewportHeight,
    pointerOffsetX: viewportWidth / 2,
    pointerOffsetY: viewportHeight / 2,
    stagePadding,
  });

  return { zoom, scrollLeft, scrollTop };
}
