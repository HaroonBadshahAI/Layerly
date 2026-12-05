import type { PixelBox } from '../types/layers';

export type SnapAnchorKind = 'canvas-center' | 'canvas-edge' | 'layer-center' | 'layer-edge';
export type SnapEdgeRelation = 'left' | 'center' | 'right' | 'top' | 'bottom';

export interface SnapAnchorPoint {
  x: number;
  y: number;
}

export interface SnapGuide {
  axis: 'x' | 'y';
  pos: number;
  kind: SnapAnchorKind;
  sourceEdge: SnapEdgeRelation;
  targetEdge: SnapEdgeRelation;
  spanStart: number;
  spanEnd: number;
  label: string;
  anchors: SnapAnchorPoint[];
}

export type AlignOperation =
  | 'left'
  | 'center-x'
  | 'right'
  | 'top'
  | 'center-y'
  | 'bottom';

interface AxisTarget {
  pos: number;
  kind: SnapAnchorKind;
  targetEdge: SnapEdgeRelation;
  spanStart: number;
  spanEnd: number;
  orthoMid: number;
}

function kindPriority(kind: SnapAnchorKind, sourceEdge: SnapEdgeRelation, targetEdge: SnapEdgeRelation): number {
  if (kind === 'canvas-center' && sourceEdge === 'center') return 4;
  if (kind === 'layer-center' && sourceEdge === 'center' && targetEdge === 'center') return 3;
  if (kind === 'layer-edge') return 2;
  if (kind === 'layer-center') return 1.5;
  if (kind === 'canvas-center') return 1;
  return 0.5;
}

function buildXTargets(otherBoxes: PixelBox[], canvasWidth: number, canvasHeight: number): AxisTarget[] {
  const targets: AxisTarget[] = [
    {
      pos: 0,
      kind: 'canvas-edge',
      targetEdge: 'left',
      spanStart: 0,
      spanEnd: canvasHeight,
      orthoMid: canvasHeight / 2,
    },
    {
      pos: canvasWidth / 2,
      kind: 'canvas-center',
      targetEdge: 'center',
      spanStart: 0,
      spanEnd: canvasHeight,
      orthoMid: canvasHeight / 2,
    },
    {
      pos: canvasWidth,
      kind: 'canvas-edge',
      targetEdge: 'right',
      spanStart: 0,
      spanEnd: canvasHeight,
      orthoMid: canvasHeight / 2,
    },
  ];

  for (const other of otherBoxes) {
    const start = other.y;
    const end = other.y + other.height;
    const mid = other.y + other.height / 2;
    targets.push(
      { pos: other.x, kind: 'layer-edge', targetEdge: 'left', spanStart: start, spanEnd: end, orthoMid: mid },
      {
        pos: other.x + other.width / 2,
        kind: 'layer-center',
        targetEdge: 'center',
        spanStart: start,
        spanEnd: end,
        orthoMid: mid,
      },
      {
        pos: other.x + other.width,
        kind: 'layer-edge',
        targetEdge: 'right',
        spanStart: start,
        spanEnd: end,
        orthoMid: mid,
      }
    );
  }
  return targets;
}

function buildYTargets(otherBoxes: PixelBox[], canvasWidth: number, canvasHeight: number): AxisTarget[] {
  const targets: AxisTarget[] = [
    {
      pos: 0,
      kind: 'canvas-edge',
      targetEdge: 'top',
      spanStart: 0,
      spanEnd: canvasWidth,
      orthoMid: canvasWidth / 2,
    },
    {
      pos: canvasHeight / 2,
      kind: 'canvas-center',
      targetEdge: 'center',
      spanStart: 0,
      spanEnd: canvasWidth,
      orthoMid: canvasWidth / 2,
    },
    {
      pos: canvasHeight,
      kind: 'canvas-edge',
      targetEdge: 'bottom',
      spanStart: 0,
      spanEnd: canvasWidth,
      orthoMid: canvasWidth / 2,
    },
  ];

  for (const other of otherBoxes) {
    const start = other.x;
    const end = other.x + other.width;
    const mid = other.x + other.width / 2;
    targets.push(
      { pos: other.y, kind: 'layer-edge', targetEdge: 'top', spanStart: start, spanEnd: end, orthoMid: mid },
      {
        pos: other.y + other.height / 2,
        kind: 'layer-center',
        targetEdge: 'center',
        spanStart: start,
        spanEnd: end,
        orthoMid: mid,
      },
      {
        pos: other.y + other.height,
        kind: 'layer-edge',
        targetEdge: 'bottom',
        spanStart: start,
        spanEnd: end,
        orthoMid: mid,
      }
    );
  }
  return targets;
}

function formatGuideLabel(
  kind: SnapAnchorKind,
  sourceEdge: SnapEdgeRelation,
  targetEdge: SnapEdgeRelation
): string {
  if (kind === 'canvas-center') return 'Canvas Center';
  if (kind === 'canvas-edge') return 'Canvas Edge';
  if (sourceEdge === 'center' && targetEdge === 'center') return 'Center Align';
  return 'Edge Align';
}

function finalizeAxisGuide(params: {
  axis: 'x' | 'y';
  snappedBox: PixelBox;
  targets: AxisTarget[];
  canvasWidth: number;
  canvasHeight: number;
  preferredSourceEdge: SnapEdgeRelation | null;
  preferredTargetPos: number | null;
  activeEdges?: SnapEdgeRelation[];
}): SnapGuide | null {
  const {
    axis,
    snappedBox,
    targets,
    canvasWidth,
    canvasHeight,
    preferredSourceEdge,
    preferredTargetPos,
    activeEdges,
  } = params;

  const boxSources: Array<{ edge: SnapEdgeRelation; pos: number }> =
    axis === 'x'
      ? [
          { edge: 'left', pos: snappedBox.x },
          { edge: 'center', pos: snappedBox.x + snappedBox.width / 2 },
          { edge: 'right', pos: snappedBox.x + snappedBox.width },
        ]
      : [
          { edge: 'top', pos: snappedBox.y },
          { edge: 'center', pos: snappedBox.y + snappedBox.height / 2 },
          { edge: 'bottom', pos: snappedBox.y + snappedBox.height },
        ];

  const allowedSources = activeEdges
    ? boxSources.filter((s) => activeEdges.includes(s.edge))
    : boxSources;

  let chosenSource: { edge: SnapEdgeRelation; pos: number } | null = null;
  let chosenMatches: AxisTarget[] = [];
  let bestScore = -1;

  for (const src of allowedSources) {
    const matched = targets.filter((t) => Math.abs(t.pos - src.pos) <= 0.55);
    if (matched.length === 0) continue;

    for (const m of matched) {
      const isPreferred =
        preferredSourceEdge === src.edge &&
        preferredTargetPos !== null &&
        Math.abs(m.pos - preferredTargetPos) <= 0.55;
      const score =
        kindPriority(m.kind, src.edge, m.targetEdge) + (isPreferred ? 10 : 0);
      if (score > bestScore) {
        bestScore = score;
        chosenSource = src;
        chosenMatches = matched.filter((t) => Math.abs(t.pos - m.pos) <= 0.55);
      }
    }
  }

  if (!chosenSource || chosenMatches.length === 0) return null;

  // Pick representative match for kind/label
  let primary = chosenMatches[0];
  let primaryScore = kindPriority(primary.kind, chosenSource.edge, primary.targetEdge);
  for (const m of chosenMatches) {
    const s = kindPriority(m.kind, chosenSource.edge, m.targetEdge);
    if (s > primaryScore) {
      primary = m;
      primaryScore = s;
    }
  }

  const orthoMax = axis === 'x' ? canvasHeight : canvasWidth;
  const boxSpanStart = axis === 'x' ? snappedBox.y : snappedBox.x;
  const boxSpanEnd =
    axis === 'x' ? snappedBox.y + snappedBox.height : snappedBox.x + snappedBox.width;
  const boxOrthoMid = (boxSpanStart + boxSpanEnd) / 2;

  const hasCanvasSpan = chosenMatches.some(
    (m) => m.kind === 'canvas-center' || m.kind === 'canvas-edge'
  );

  const spanStart = hasCanvasSpan
    ? 0
    : Math.max(0, Math.min(boxSpanStart, ...chosenMatches.map((m) => m.spanStart)));
  const spanEnd = hasCanvasSpan
    ? orthoMax
    : Math.min(orthoMax, Math.max(boxSpanEnd, ...chosenMatches.map((m) => m.spanEnd)));

  const guidePos = Number.isInteger(primary.pos * 2) ? primary.pos : Math.round(primary.pos);
  const anchors: SnapAnchorPoint[] = [];

  if (axis === 'x') {
    anchors.push({ x: guidePos, y: boxOrthoMid });
    for (const m of chosenMatches) {
      if (m.kind === 'layer-center' || m.kind === 'layer-edge') {
        anchors.push({ x: guidePos, y: m.orthoMid });
      }
    }
  } else {
    anchors.push({ x: boxOrthoMid, y: guidePos });
    for (const m of chosenMatches) {
      if (m.kind === 'layer-center' || m.kind === 'layer-edge') {
        anchors.push({ x: m.orthoMid, y: guidePos });
      }
    }
  }

  return {
    axis,
    pos: guidePos,
    kind: primary.kind,
    sourceEdge: chosenSource.edge,
    targetEdge: primary.targetEdge,
    spanStart,
    spanEnd,
    label: formatGuideLabel(primary.kind, chosenSource.edge, primary.targetEdge),
    anchors,
  };
}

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

  const xTargets = buildXTargets(otherBoxes, canvasWidth, canvasHeight);
  const yTargets = buildYTargets(otherBoxes, canvasWidth, canvasHeight);

  const boxLeft = box.x;
  const boxCenterX = box.x + box.width / 2;
  const boxRight = box.x + box.width;

  let bestDx = 0;
  let bestAbsX = thresholdPx + 0.5;
  let bestPriorityX = -1;
  let preferredXEdge: SnapEdgeRelation | null = null;
  let preferredXPos: number | null = null;

  for (const target of xTargets) {
    const candidates: Array<{ edge: SnapEdgeRelation; delta: number }> = [
      { edge: 'left', delta: target.pos - boxLeft },
      { edge: 'center', delta: target.pos - boxCenterX },
      { edge: 'right', delta: target.pos - boxRight },
    ];
    for (const c of candidates) {
      const abs = Math.abs(c.delta);
      if (abs > thresholdPx) continue;
      const prio = kindPriority(target.kind, c.edge, target.targetEdge);
      if (abs + 0.25 < bestAbsX || (Math.abs(abs - bestAbsX) <= 0.25 && prio > bestPriorityX)) {
        bestAbsX = abs;
        bestPriorityX = prio;
        bestDx = Math.round(c.delta);
        preferredXEdge = c.edge;
        preferredXPos = target.pos;
      }
    }
  }

  const boxTop = box.y;
  const boxCenterY = box.y + box.height / 2;
  const boxBottom = box.y + box.height;

  let bestDy = 0;
  let bestAbsY = thresholdPx + 0.5;
  let bestPriorityY = -1;
  let preferredYEdge: SnapEdgeRelation | null = null;
  let preferredYPos: number | null = null;

  for (const target of yTargets) {
    const candidates: Array<{ edge: SnapEdgeRelation; delta: number }> = [
      { edge: 'top', delta: target.pos - boxTop },
      { edge: 'center', delta: target.pos - boxCenterY },
      { edge: 'bottom', delta: target.pos - boxBottom },
    ];
    for (const c of candidates) {
      const abs = Math.abs(c.delta);
      if (abs > thresholdPx) continue;
      const prio = kindPriority(target.kind, c.edge, target.targetEdge);
      if (abs + 0.25 < bestAbsY || (Math.abs(abs - bestAbsY) <= 0.25 && prio > bestPriorityY)) {
        bestAbsY = abs;
        bestPriorityY = prio;
        bestDy = Math.round(c.delta);
        preferredYEdge = c.edge;
        preferredYPos = target.pos;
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

  const snappedBox: PixelBox = {
    ...box,
    x: clampedX,
    y: clampedY,
  };

  const guides: SnapGuide[] = [];
  const xGuide = finalizeAxisGuide({
    axis: 'x',
    snappedBox,
    targets: xTargets,
    canvasWidth,
    canvasHeight,
    preferredSourceEdge: preferredXEdge,
    preferredTargetPos: preferredXPos,
  });
  if (xGuide) guides.push(xGuide);

  const yGuide = finalizeAxisGuide({
    axis: 'y',
    snappedBox,
    targets: yTargets,
    canvasWidth,
    canvasHeight,
    preferredSourceEdge: preferredYEdge,
    preferredTargetPos: preferredYPos,
  });
  if (yGuide) guides.push(yGuide);

  return { snappedBox, guides };
}

export function computeSnapResizeBox(params: {
  origBox: PixelBox;
  handle: 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
  dx: number;
  dy: number;
  minSize?: number;
  otherBoxes: PixelBox[];
  canvasWidth: number;
  canvasHeight: number;
  thresholdPx?: number;
  disabled?: boolean;
}): { snappedBox: PixelBox; guides: SnapGuide[] } {
  const {
    origBox,
    handle,
    dx,
    dy,
    minSize = 12,
    otherBoxes,
    canvasWidth,
    canvasHeight,
    thresholdPx = 6,
    disabled = false,
  } = params;

  let left = origBox.x;
  let top = origBox.y;
  let right = origBox.x + origBox.width;
  let bottom = origBox.y + origBox.height;

  if (handle.includes('w')) {
    left = Math.max(0, Math.min(right - minSize, origBox.x + dx));
  }
  if (handle.includes('e')) {
    right = Math.min(canvasWidth, Math.max(left + minSize, origBox.x + origBox.width + dx));
  }
  if (handle.includes('n')) {
    top = Math.max(0, Math.min(bottom - minSize, origBox.y + dy));
  }
  if (handle.includes('s')) {
    bottom = Math.min(canvasHeight, Math.max(top + minSize, origBox.y + origBox.height + dy));
  }

  if (disabled) {
    return {
      snappedBox: {
        x: left,
        y: top,
        width: Math.max(minSize, right - left),
        height: Math.max(minSize, bottom - top),
      },
      guides: [],
    };
  }

  const xTargets = buildXTargets(otherBoxes, canvasWidth, canvasHeight);
  const yTargets = buildYTargets(otherBoxes, canvasWidth, canvasHeight);

  const activeXEdges: SnapEdgeRelation[] = [];
  let preferredXEdge: SnapEdgeRelation | null = null;
  let preferredXPos: number | null = null;

  if (handle.includes('w')) {
    activeXEdges.push('left');
    let bestAbs = thresholdPx + 0.5;
    let bestPrio = -1;
    let snappedLeft = left;
    for (const t of xTargets) {
      const cand = Math.round(t.pos);
      if (cand < 0 || cand > right - minSize) continue;
      const abs = Math.abs(t.pos - left);
      if (abs > thresholdPx) continue;
      const prio = kindPriority(t.kind, 'left', t.targetEdge);
      if (abs + 0.25 < bestAbs || (Math.abs(abs - bestAbs) <= 0.25 && prio > bestPrio)) {
        bestAbs = abs;
        bestPrio = prio;
        snappedLeft = cand;
        preferredXEdge = 'left';
        preferredXPos = t.pos;
      }
    }
    left = snappedLeft;
  } else if (handle.includes('e')) {
    activeXEdges.push('right');
    let bestAbs = thresholdPx + 0.5;
    let bestPrio = -1;
    let snappedRight = right;
    for (const t of xTargets) {
      const cand = Math.round(t.pos);
      if (cand < left + minSize || cand > canvasWidth) continue;
      const abs = Math.abs(t.pos - right);
      if (abs > thresholdPx) continue;
      const prio = kindPriority(t.kind, 'right', t.targetEdge);
      if (abs + 0.25 < bestAbs || (Math.abs(abs - bestAbs) <= 0.25 && prio > bestPrio)) {
        bestAbs = abs;
        bestPrio = prio;
        snappedRight = cand;
        preferredXEdge = 'right';
        preferredXPos = t.pos;
      }
    }
    right = snappedRight;
  }

  const activeYEdges: SnapEdgeRelation[] = [];
  let preferredYEdge: SnapEdgeRelation | null = null;
  let preferredYPos: number | null = null;

  if (handle.includes('n')) {
    activeYEdges.push('top');
    let bestAbs = thresholdPx + 0.5;
    let bestPrio = -1;
    let snappedTop = top;
    for (const t of yTargets) {
      const cand = Math.round(t.pos);
      if (cand < 0 || cand > bottom - minSize) continue;
      const abs = Math.abs(t.pos - top);
      if (abs > thresholdPx) continue;
      const prio = kindPriority(t.kind, 'top', t.targetEdge);
      if (abs + 0.25 < bestAbs || (Math.abs(abs - bestAbs) <= 0.25 && prio > bestPrio)) {
        bestAbs = abs;
        bestPrio = prio;
        snappedTop = cand;
        preferredYEdge = 'top';
        preferredYPos = t.pos;
      }
    }
    top = snappedTop;
  } else if (handle.includes('s')) {
    activeYEdges.push('bottom');
    let bestAbs = thresholdPx + 0.5;
    let bestPrio = -1;
    let snappedBottom = bottom;
    for (const t of yTargets) {
      const cand = Math.round(t.pos);
      if (cand < top + minSize || cand > canvasHeight) continue;
      const abs = Math.abs(t.pos - bottom);
      if (abs > thresholdPx) continue;
      const prio = kindPriority(t.kind, 'bottom', t.targetEdge);
      if (abs + 0.25 < bestAbs || (Math.abs(abs - bestAbs) <= 0.25 && prio > bestPrio)) {
        bestAbs = abs;
        bestPrio = prio;
        snappedBottom = cand;
        preferredYEdge = 'bottom';
        preferredYPos = t.pos;
      }
    }
    bottom = snappedBottom;
  }

  const snappedBox: PixelBox = {
    x: left,
    y: top,
    width: Math.max(minSize, right - left),
    height: Math.max(minSize, bottom - top),
  };

  const guides: SnapGuide[] = [];
  if (activeXEdges.length > 0) {
    const xGuide = finalizeAxisGuide({
      axis: 'x',
      snappedBox,
      targets: xTargets,
      canvasWidth,
      canvasHeight,
      preferredSourceEdge: preferredXEdge,
      preferredTargetPos: preferredXPos,
      activeEdges: activeXEdges,
    });
    if (xGuide) guides.push(xGuide);
  }
  if (activeYEdges.length > 0) {
    const yGuide = finalizeAxisGuide({
      axis: 'y',
      snappedBox,
      targets: yTargets,
      canvasWidth,
      canvasHeight,
      preferredSourceEdge: preferredYEdge,
      preferredTargetPos: preferredYPos,
      activeEdges: activeYEdges,
    });
    if (yGuide) guides.push(yGuide);
  }

  return { snappedBox, guides };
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
