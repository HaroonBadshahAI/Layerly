import type { PixelBox } from '../types/layers';

export interface SnapGuide {
  axis: 'x' | 'y';
  pos: number;
}

export type AlignOperation =
  | 'left'
  | 'center-x'
  | 'right'
  | 'top'
  | 'center-y'
  | 'bottom';

export function computeSnapBox(params: {
  box: PixelBox;
  otherBoxes: PixelBox[];
  canvasWidth: number;
  canvasHeight: number;
  thresholdPx?: number;
  disabled?: boolean;
}): { snappedBox: PixelBox; guides: SnapGuide[] } {
  const {
    box,
    otherBoxes,
    canvasWidth,
    canvasHeight,
    thresholdPx = 6,
    disabled = false,
  } = params;

  if (disabled) {
    return { snappedBox: box, guides: [] };
  }

  const xTargets: number[] = [0, canvasWidth / 2, canvasWidth];
  const yTargets: number[] = [0, canvasHeight / 2, canvasHeight];

  for (const other of otherBoxes) {
    xTargets.push(other.x, other.x + other.width / 2, other.x + other.width);
    yTargets.push(other.y, other.y + other.height / 2, other.y + other.height);
  }

  const boxLeft = box.x;
  const boxCenterX = box.x + box.width / 2;
  const boxRight = box.x + box.width;

  let bestDx = 0;
  let bestAbsX = thresholdPx + 1;
  let guideX: number | null = null;

  for (const target of xTargets) {
    const candidates = [
      { delta: target - boxLeft, guide: target },
      { delta: target - boxCenterX, guide: target },
      { delta: target - boxRight, guide: target },
    ];
    for (const c of candidates) {
      const abs = Math.abs(c.delta);
      if (abs <= thresholdPx && abs < bestAbsX) {
        bestAbsX = abs;
        bestDx = Math.round(c.delta);
        guideX = Math.round(c.guide);
      }
    }
  }

  const boxTop = box.y;
  const boxCenterY = box.y + box.height / 2;
  const boxBottom = box.y + box.height;

  let bestDy = 0;
  let bestAbsY = thresholdPx + 1;
  let guideY: number | null = null;

  for (const target of yTargets) {
    const candidates = [
      { delta: target - boxTop, guide: target },
      { delta: target - boxCenterY, guide: target },
      { delta: target - boxBottom, guide: target },
    ];
    for (const c of candidates) {
      const abs = Math.abs(c.delta);
      if (abs <= thresholdPx && abs < bestAbsY) {
        bestAbsY = abs;
        bestDy = Math.round(c.delta);
        guideY = Math.round(c.guide);
      }
    }
  }

  const clampedX = Math.max(
    0,
    Math.min(Math.max(0, canvasWidth - box.width), Math.round(box.x + bestDx))
  );
  const clampedY = Math.max(
    0,
    Math.min(Math.max(0, canvasHeight - box.height), Math.round(box.y + bestDy))
  );

  const guides: SnapGuide[] = [];
  if (guideX !== null) guides.push({ axis: 'x', pos: guideX });
  if (guideY !== null) guides.push({ axis: 'y', pos: guideY });

  return {
    snappedBox: {
      ...box,
      x: clampedX,
      y: clampedY,
    },
    guides,
  };
}

export function computeAlignBox(
  box: PixelBox,
  canvasWidth: number,
  canvasHeight: number,
  op: AlignOperation
): PixelBox {
  const maxX = Math.max(0, canvasWidth - box.width);
  const maxY = Math.max(0, canvasHeight - box.height);
  switch (op) {
    case 'left':
      return { ...box, x: 0 };
    case 'center-x':
      return { ...box, x: Math.max(0, Math.min(maxX, Math.round((canvasWidth - box.width) / 2))) };
    case 'right':
      return { ...box, x: maxX };
    case 'top':
      return { ...box, y: 0 };
    case 'center-y':
      return { ...box, y: Math.max(0, Math.min(maxY, Math.round((canvasHeight - box.height) / 2))) };
    case 'bottom':
      return { ...box, y: maxY };
  }
}
