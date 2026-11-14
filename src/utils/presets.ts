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
    useLocalCropBg?: boolean;
    seedPointNorm?: { x: number; y: number };
  }>;
}

export const DEFAULT_FLIGHT_ASSET_URL =
  '/assets/aistudio/6B0AD91A-2AF8-44B2-AFE4-882F207FD026_9b61b325.png';

export const SAMPLE_SCENES: SampleScenePreset[] = [
  {
    id: 'flight-boarding-card',
    name: 'Flight Confirmation Graphic',
    subtitle: 'Airplane · Layered Cards · Route · CTA Button',
    url: DEFAULT_FLIGHT_ASSET_URL,
    width: 1280,
    height: 853,
    defaultLayers: [
      {
        name: 'Accent Orange Back Card',
        category: 'shape',
        shape: 'rectangle',
        box: { ymin: 518, xmin: 98, ymax: 942, xmax: 726 },
        zIndex: 1,
        preset: 'slide-left',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        seedPointNorm: { x: 118, y: 630 },
      },
      {
        name: 'Silver Mid Card',
        category: 'shape',
        shape: 'rectangle',
        box: { ymin: 400, xmin: 92, ymax: 868, xmax: 685 },
        zIndex: 2,
        preset: 'slide-up',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        seedPointNorm: { x: 175, y: 445 },
      },
      {
        name: 'Commercial Airplane',
        category: 'object',
        shape: 'organic',
        box: { ymin: 50, xmin: 55, ymax: 448, xmax: 938 },
        zIndex: 3,
        preset: 'fly-diagonal',
        punchInteriorHoles: false,
        preserveEnclosedChildren: false,
      },
      {
        name: 'Main Boarding Card',
        category: 'ui-element',
        shape: 'rectangle',
        box: { ymin: 432, xmin: 122, ymax: 882, xmax: 884 },
        zIndex: 4,
        preset: 'scale-fade',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        seedPointNorm: { x: 500, y: 475 },
      },
      {
        name: 'SFO — DEN Route Track',
        category: 'ui-element',
        shape: 'icon',
        box: { ymin: 502, xmin: 215, ymax: 696, xmax: 830 },
        zIndex: 5,
        preset: 'slide-up',
        punchInteriorHoles: true,
        preserveEnclosedChildren: false,
        useLocalCropBg: true,
      },
      {
        name: 'Departure Time & Seat Pill',
        category: 'ui-element',
        shape: 'pill',
        box: { ymin: 696, xmin: 162, ymax: 828, xmax: 496 },
        zIndex: 6,
        preset: 'pop-spring',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        seedPointNorm: { x: 185, y: 760 },
      },
      {
        name: 'Confirmed CTA Button',
        category: 'ui-element',
        shape: 'pill',
        box: { ymin: 692, xmin: 510, ymax: 828, xmax: 850 },
        zIndex: 7,
        preset: 'pop-spring',
        punchInteriorHoles: false,
        preserveEnclosedChildren: true,
        seedPointNorm: { x: 650, y: 760 },
      },
    ],
  },
];

/**
 * Generates a crisp synthetic multi-element UI & Geometric Shapes sample image data URL on canvas
 * so users can also test scanning circles, squares, cards, and UI icons in one click.
 */
export function createShapesAndUiSampleUrl(): string {
  const canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 800;
  const ctx = canvas.getContext('2d');
  if (!ctx) return DEFAULT_FLIGHT_ASSET_URL;

  // Clean white backdrop
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, 1200, 800);

  // Circle badge (top left)
  ctx.fillStyle = '#F97316';
  ctx.beginPath();
  ctx.arc(210, 200, 92, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.beginPath();
  ctx.arc(210, 200, 38, 0, Math.PI * 2);
  ctx.fill();

  // Rounded square card (top center)
  ctx.fillStyle = '#0F172A';
  roundRect(ctx, 390, 100, 320, 210, 24);
  ctx.fill();
  ctx.fillStyle = '#38BDF8';
  roundRect(ctx, 425, 140, 90, 22, 11);
  ctx.fill();
  ctx.fillStyle = '#E2E8F0';
  roundRect(ctx, 425, 185, 220, 18, 9);
  ctx.fill();
  ctx.fillStyle = '#94A3B8';
  roundRect(ctx, 425, 220, 160, 14, 7);
  ctx.fill();

  // Geometric square (top right)
  ctx.fillStyle = '#10B981';
  roundRect(ctx, 810, 108, 190, 190, 18);
  ctx.fill();

  // Bottom UI Action Bar card
  ctx.fillStyle = '#1E293B';
  roundRect(ctx, 130, 420, 920, 250, 32);
  ctx.fill();

  // Inner Primary CTA Button
  ctx.fillStyle = '#F97316';
  roundRect(ctx, 690, 505, 300, 84, 42);
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = 'bold 28px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('LAUNCH ASSET', 840, 548);

  // Inner Secondary Icon Circle
  ctx.fillStyle = '#334155';
  ctx.beginPath();
  ctx.arc(230, 545, 52, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#38BDF8';
  ctx.beginPath();
  ctx.moveTo(216, 522);
  ctx.lineTo(256, 545);
  ctx.lineTo(216, 568);
  ctx.closePath();
  ctx.fill();

  // Inner Text Bars
  ctx.fillStyle = '#F8FAFC';
  roundRect(ctx, 320, 515, 280, 22, 11);
  ctx.fill();
  ctx.fillStyle = '#94A3B8';
  roundRect(ctx, 320, 558, 190, 16, 8);
  ctx.fill();

  return canvas.toDataURL('image/png');
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
