export type LayerCategory = 'ui-element' | 'shape' | 'object';

export type ShapeGeometry =
  | 'rectangle'
  | 'rounded-rectangle'
  | 'square'
  | 'rounded-square'
  | 'circle'
  | 'pill'
  | 'star'
  | 'triangle'
  | 'polygon'
  | 'icon'
  | 'text'
  | 'organic';

export type MotionPreset =
  | 'pop-spring'
  | 'slide-up'
  | 'slide-down'
  | 'slide-left'
  | 'slide-right'
  | 'fly-diagonal'
  | 'scale-fade'
  | 'rotate-in'
  | 'flip-x'
  | 'blur-reveal'
  | 'float-idle'
  | 'none';

export type LoopEffect = 'none' | 'float' | 'pulse' | 'sway' | 'spin-slow';

export type ExitEffect = 'none' | 'fade-out' | 'slide-down' | 'scale-out';

export type ScanFilterMode = 'all' | 'ui-element' | 'shape' | 'object';

export type AppTheme = 'dark' | 'light';

export interface NormalizedBox {
  /** 0..1000 normalized coordinates */
  ymin: number;
  xmin: number;
  ymax: number;
  xmax: number;
}

export interface PixelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LayerMaskRegion {
  /** Bounding box in source image pixel coordinates */
  bbox: PixelBox;
  /** Run-length encoded binary mask (alternating runs starting with 0 count) */
  rle: number[];
}

export interface CleanupOptions {
  /** Color distance threshold for background removal (0-120) */
  tolerance: number;
  /** Soft edge anti-aliasing feather radius (0-3 px) */
  edgeFeather: number;
  /** Expand (+) or contract (-) foreground mask silhouette in pixels (-4..4) */
  maskExpand?: number;
  /** Softness feather radius (0-3 px) applied along erased mask boundaries */
  erasedFeather?: number;
  /** Remove enclosed background holes (e.g. inside rings, letters, gaps) */
  punchInteriorHoles: boolean;
  /** Keep enclosed contrasting child elements (e.g. text/icons inside a button) */
  preserveEnclosedChildren: boolean;
  /** Remove background color fringe from semi-transparent edges */
  defringe: boolean;
  /** Optional seed point in local crop coordinates for Smart Selection isolation */
  seedPoint?: { x: number; y: number };
  /** Optional explicit background RGB color if known */
  bgColor?: [number, number, number];
  /** Estimate background color from the crop's own perimeter instead of the full canvas backdrop */
  useLocalCropBg?: boolean;
  /** Preserve all multi-color object regions instead of isolating a single seed color */
  preserveMultiColorObject?: boolean;
  /** Apply OpenCV GrabCut GMM + MRF foreground extraction to strip multi-tone/gradient backdrops */
  openCvGrabCut?: boolean;
  /** Apply OpenCV Joint Bilateral / Guided edge-preserving alpha filter */
  openCvAdaptiveMatte?: boolean;
}

export interface MotionConfig {
  preset: MotionPreset;
  startFrame: number;
  durationFrames: number;
  damping: number;
  stiffness: number;
  distancePx?: number;
  rotationDeg?: number;
  loopEffect?: LoopEffect;
  loopIntensity?: number;
  exitEffect?: ExitEffect;
}

export type LayerBlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion';

export interface ExtractedLayer {
  id: string;
  name: string;
  category: LayerCategory;
  shape: ShapeGeometry;
  /** Pixel bounding box relative to source image natural dimensions */
  bbox: PixelBox;
  /** Z-order stack index (higher = rendered on top) */
  zIndex: number;
  visible: boolean;
  locked: boolean;
  /** CSS mix-blend-mode applied when compositing this layer over underlying layers */
  blendMode?: LayerBlendMode;
  confidence: number;
  sourceMethod:
    | 'ai-scan'
    | 'shape-scan'
    | 'smart-select'
    | 'smart-brush'
    | 'manual-crop'
    | 'color-select'
    | 'freehand-crop'
    | 'parent-base';
  /** Optional parent layer ID for child crops and non-destructive pixel restoration */
  parentLayerId?: string | null;
  /** Marks an auto-created parent base layer holding pixels restored from erased child layers */
  isParentBase?: boolean;
  /** Exact Smart Brush selection region mask in source coordinates */
  selectionMask?: LayerMaskRegion;
  /** Pixels erased from this layer (always rendered transparent in this layer) */
  erasedMask?: LayerMaskRegion;
  /** Pixels restored to this parent layer at exact original source coordinates */
  restoredMask?: LayerMaskRegion;
  /** Foreground silhouette mask healed via OpenCV Telea Fast-Marching Inpainting */
  inpaintMask?: LayerMaskRegion;
  cleanup: CleanupOptions;
  motion: MotionConfig;
  /** Transparent PNG data URL or cached ObjectURL */
  previewDataUrl?: string;
}

export type PersistedLayer = Omit<ExtractedLayer, 'previewDataUrl'>;

export interface CompositionConfig {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  backgroundType: 'transparent' | 'white' | 'dark' | 'custom';
  customBgColor: string;
  staggerFrames: number;
}

export interface SourceImageAsset {
  id: string;
  name: string;
  url: string;
  width: number;
  height: number;
}

export type MotionStyleTheme =
  | 'clean-ui'
  | 'swiss-motion'
  | 'paper-cut'
  | 'blueprint';

export interface VectorContourPath {
  fill: string;
  d: string;
  areaRatio: number;
}

export interface AnalyzedLayerCodeSpec {
  id: string;
  name: string;
  category: LayerCategory;
  shape: ShapeGeometry;
  bbox: PixelBox;
  zIndex: number;
  primaryColor: string;
  secondaryColor: string;
  strokeColor: string;
  borderRadiusPx: number;
  renderKind: 'rect' | 'pill' | 'circle' | 'svg-vector';
  svgViewBox?: string;
  vectorPaths: VectorContourPath[];
  preset: MotionPreset;
  startFrame: number;
  damping: number;
  stiffness: number;
}

export interface CodeSceneSpec {
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  backgroundColor: string;
  theme: MotionStyleTheme;
  elements: AnalyzedLayerCodeSpec[];
}
