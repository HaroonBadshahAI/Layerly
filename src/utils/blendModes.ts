import type { LayerBlendMode } from '../types/layers';

export interface BlendModeOption {
  id: LayerBlendMode;
  label: string;
  cssMixBlendMode: LayerBlendMode;
  canvasCompositeOp: GlobalCompositeOperation;
}

export const BLEND_MODE_OPTIONS: ReadonlyArray<BlendModeOption> = [
  { id: 'normal', label: 'Normal', cssMixBlendMode: 'normal', canvasCompositeOp: 'source-over' },
  { id: 'multiply', label: 'Multiply', cssMixBlendMode: 'multiply', canvasCompositeOp: 'multiply' },
  { id: 'screen', label: 'Screen', cssMixBlendMode: 'screen', canvasCompositeOp: 'screen' },
  { id: 'overlay', label: 'Overlay', cssMixBlendMode: 'overlay', canvasCompositeOp: 'overlay' },
  { id: 'darken', label: 'Darken', cssMixBlendMode: 'darken', canvasCompositeOp: 'darken' },
  { id: 'lighten', label: 'Lighten', cssMixBlendMode: 'lighten', canvasCompositeOp: 'lighten' },
  {
    id: 'color-dodge',
    label: 'Color Dodge',
    cssMixBlendMode: 'color-dodge',
    canvasCompositeOp: 'color-dodge',
  },
  {
    id: 'color-burn',
    label: 'Color Burn',
    cssMixBlendMode: 'color-burn',
    canvasCompositeOp: 'color-burn',
  },
  {
    id: 'hard-light',
    label: 'Hard Light',
    cssMixBlendMode: 'hard-light',
    canvasCompositeOp: 'hard-light',
  },
  {
    id: 'soft-light',
    label: 'Soft Light',
    cssMixBlendMode: 'soft-light',
    canvasCompositeOp: 'soft-light',
  },
  {
    id: 'difference',
    label: 'Difference',
    cssMixBlendMode: 'difference',
    canvasCompositeOp: 'difference',
  },
  {
    id: 'exclusion',
    label: 'Exclusion',
    cssMixBlendMode: 'exclusion',
    canvasCompositeOp: 'exclusion',
  },
];

const BLEND_MODE_MAP = new Map<LayerBlendMode, BlendModeOption>(
  BLEND_MODE_OPTIONS.map((opt) => [opt.id, opt])
);

export function normalizeBlendMode(mode?: string | null): LayerBlendMode {
  if (!mode) return 'normal';
  return BLEND_MODE_MAP.has(mode as LayerBlendMode) ? (mode as LayerBlendMode) : 'normal';
}

export function getBlendModeCssValue(mode?: LayerBlendMode | null): LayerBlendMode | undefined {
  const normalized = normalizeBlendMode(mode);
  return normalized === 'normal' ? undefined : normalized;
}

export function getBlendModeCanvasOperation(
  mode?: LayerBlendMode | null
): GlobalCompositeOperation {
  const normalized = normalizeBlendMode(mode);
  return BLEND_MODE_MAP.get(normalized)?.canvasCompositeOp ?? 'source-over';
}
