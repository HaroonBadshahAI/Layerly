import type { ExtractedLayer, NormalizedBox } from '../types/layers';

export interface SampleScenePreset {
  id: string;
  name: string;
  subtitle: string;
  url: string;
  width: number;
  height: number;
  defaultLayers: Array<{
    name: string;
    category: ExtractedLayer['category'];
    shape: ExtractedLayer['shape'];
    box: NormalizedBox;
    zIndex: number;
    preset: ExtractedLayer['motion']['preset'];
    punchInteriorHoles: boolean;
    preserveEnclosedChildren: boolean;
    preserveMultiColorObject?: boolean;
    tolerance?: number;
    useLocalCropBg?: boolean;
    seedPointNorm?: { x: number; y: number };
  }>;
}

export const DEFAULT_STITCH_ASSET_URL =
  '/assets/aistudio/288FF844-B718-4FD9-9B50-78BD528BAD1E_7e1872bd.png';

export const SAMPLE_SCENES: SampleScenePreset[] = [
  {
    id: 'google-stitch-thumbnail',
    name: 'Google Stitch — Build UI with AI',
    subtitle: 'Creator Portrait · Wordmark · UI Badges · Laptop · Icons',
    url: DEFAULT_STITCH_ASSET_URL,
    width: 1672,
    height: 941,
    defaultLayers: [
      {
        name: 'Top-Left Orange Accent',
        category: 'shape',
        shape: 'circle',
        box: { ymin: 0, xmin: 0, ymax: 192, xmax: 112 },
        zIndex: 1,
        preset: 'scale-fade',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        tolerance: 20,
      },
      {
        name: 'Bottom-Right Orange Wave',
        category: 'shape',
        shape: 'organic',
        box: { ymin: 548, xmin: 852, ymax: 1000, xmax: 1000 },
        zIndex: 2,
        preset: 'slide-left',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        tolerance: 22,
        seedPointNorm: { x: 960, y: 780 },
      },
      {
        name: 'Creator Portrait & Armchair',
        category: 'object',
        shape: 'organic',
        box: { ymin: 106, xmin: 0, ymax: 1000, xmax: 575 },
        zIndex: 3,
        preset: 'slide-up',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        preserveMultiColorObject: true,
        tolerance: 4,
        seedPointNorm: { x: 240, y: 650 },
      },
      {
        name: 'Google Wordmark',
        category: 'ui-element',
        shape: 'icon',
        box: { ymin: 36, xmin: 468, ymax: 202, xmax: 754 },
        zIndex: 4,
        preset: 'scale-fade',
        punchInteriorHoles: true,
        preserveEnclosedChildren: false,
        preserveMultiColorObject: true,
        tolerance: 22,
      },
      {
        name: 'Stitch Yellow Banner',
        category: 'ui-element',
        shape: 'pill',
        box: { ymin: 192, xmin: 404, ymax: 424, xmax: 814 },
        zIndex: 5,
        preset: 'slide-left',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        tolerance: 28,
        seedPointNorm: { x: 455, y: 310 },
      },
      {
        name: 'FREE Red Badge',
        category: 'ui-element',
        shape: 'pill',
        box: { ymin: 188, xmin: 778, ymax: 320, xmax: 928 },
        zIndex: 6,
        preset: 'pop-spring',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        tolerance: 28,
        seedPointNorm: { x: 852, y: 254 },
      },
      {
        name: 'Spark Rays Accent',
        category: 'ui-element',
        shape: 'icon',
        box: { ymin: 102, xmin: 896, ymax: 206, xmax: 960 },
        zIndex: 7,
        preset: 'pop-spring',
        punchInteriorHoles: false,
        preserveEnclosedChildren: false,
        preserveMultiColorObject: true,
        tolerance: 22,
      },
      {
        name: 'Build UI Headline',
        category: 'ui-element',
        shape: 'icon',
        box: { ymin: 446, xmin: 442, ymax: 544, xmax: 678 },
        zIndex: 8,
        preset: 'slide-up',
        punchInteriorHoles: true,
        preserveEnclosedChildren: false,
        preserveMultiColorObject: true,
        tolerance: 24,
      },
      {
        name: 'with AI Orange Pill',
        category: 'ui-element',
        shape: 'pill',
        box: { ymin: 416, xmin: 682, ymax: 540, xmax: 930 },
        zIndex: 9,
        preset: 'pop-spring',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        tolerance: 28,
        seedPointNorm: { x: 712, y: 478 },
      },
      {
        name: 'Orange Underline Swoosh',
        category: 'shape',
        shape: 'icon',
        box: { ymin: 530, xmin: 514, ymax: 586, xmax: 682 },
        zIndex: 10,
        preset: 'slide-left',
        punchInteriorHoles: false,
        preserveEnclosedChildren: false,
        tolerance: 24,
      },
      {
        name: 'Laptop & Desk Setup',
        category: 'object',
        shape: 'organic',
        box: { ymin: 558, xmin: 496, ymax: 1000, xmax: 956 },
        zIndex: 11,
        preset: 'slide-up',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        preserveMultiColorObject: true,
        tolerance: 12,
        seedPointNorm: { x: 740, y: 780 },
      },
      {
        name: 'Google G App Tile',
        category: 'ui-element',
        shape: 'square',
        box: { ymin: 760, xmin: 530, ymax: 944, xmax: 632 },
        zIndex: 12,
        preset: 'pop-spring',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        tolerance: 20,
        seedPointNorm: { x: 580, y: 850 },
      },
      {
        name: 'Flask Lab App Tile',
        category: 'ui-element',
        shape: 'square',
        box: { ymin: 658, xmin: 874, ymax: 836, xmax: 974 },
        zIndex: 13,
        preset: 'pop-spring',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        tolerance: 20,
        seedPointNorm: { x: 924, y: 745 },
      },
    ],
  },
];
