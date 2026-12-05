import type {
  AnalyzedLayerCodeSpec,
  CodeSceneSpec,
  CompositionConfig,
  ExtractedLayer,
  MotionStyleTheme,
  PixelBox,
  VectorContourPath,
} from '../types/layers';
import {
  applyTransparentCleanup,
  colorDistanceSq,
  estimateBackgroundColor,
  type RgbaBuffer,
} from './segmentation';

export type CodeOutputFormat = 'remotion-tsx' | 'react-tailwind' | 'css-keyframes';

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

interface ColorCluster {
  r: number;
  g: number;
  b: number;
  count: number;
  hex: string;
}

export function extractLayerPalette(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxColors = 4
): ColorCluster[] {
  const buckets = new Map<string, { count: number; r: number; g: number; b: number }>();
  const total = width * height;
  const step = Math.max(1, Math.floor(Math.sqrt(total / 2500)));

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const idx = (y * width + x) * 4;
      if (rgba[idx + 3] < 80) continue;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      const key = `${r >> 4},${g >> 4},${b >> 4}`;
      const prev = buckets.get(key);
      if (prev) {
        prev.count += 1;
        prev.r += r;
        prev.g += g;
        prev.b += b;
      } else {
        buckets.set(key, { count: 1, r, g, b });
      }
    }
  }

  const rawClusters = [...buckets.values()]
    .map((entry) => {
      const r = Math.round(entry.r / entry.count);
      const g = Math.round(entry.g / entry.count);
      const b = Math.round(entry.b / entry.count);
      return { r, g, b, count: entry.count, hex: rgbToHex(r, g, b) };
    })
    .sort((a, b) => b.count - a.count);

  const merged: ColorCluster[] = [];
  for (const c of rawClusters) {
    const match = merged.find(
      (m) => colorDistanceSq(m.r, m.g, m.b, c.r, c.g, c.b) < 32 * 32 * 3
    );
    if (match) {
      const totalC = match.count + c.count;
      match.r = Math.round((match.r * match.count + c.r * c.count) / totalC);
      match.g = Math.round((match.g * match.count + c.g * c.count) / totalC);
      match.b = Math.round((match.b * match.count + c.b * c.count) / totalC);
      match.count = totalC;
      match.hex = rgbToHex(match.r, match.g, match.b);
    } else {
      merged.push({ ...c });
    }
    if (merged.length >= maxColors * 2) break;
  }

  return merged.sort((a, b) => b.count - a.count).slice(0, maxColors);
}

interface Point2D {
  x: number;
  y: number;
}

function perpDistance(pt: Point2D, lineStart: Point2D, lineEnd: Point2D): number {
  const dx = lineEnd.x - lineStart.x;
  const dy = lineEnd.y - lineStart.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    return Math.hypot(pt.x - lineStart.x, pt.y - lineStart.y);
  }
  const t = Math.max(0, Math.min(1, ((pt.x - lineStart.x) * dx + (pt.y - lineStart.y) * dy) / lenSq));
  const projX = lineStart.x + t * dx;
  const projY = lineStart.y + t * dy;
  return Math.hypot(pt.x - projX, pt.y - projY);
}

function simplifyRdp(points: Point2D[], epsilon: number): Point2D[] {
  if (points.length <= 3) return points;
  let maxDist = 0;
  let index = 0;
  const end = points.length - 1;
  for (let i = 1; i < end; i++) {
    const d = perpDistance(points[i], points[0], points[end]);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }
  if (maxDist > epsilon) {
    const left = simplifyRdp(points.slice(0, index + 1), epsilon);
    const right = simplifyRdp(points.slice(index), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [points[0], points[end]];
}

/**
 * Traces closed vector contours from a binary mask using directed grid boundary half-edges,
 * simplifies vertices via Ramer-Douglas-Peucker, and emits clean SVG path commands.
 */
function traceBinaryMaskToSvgPath(
  mask: Uint8Array,
  w: number,
  h: number,
  outW: number,
  outH: number,
  smoothCurves: boolean
): string {
  const outEdges = new Map<string, Array<{ toX: number; toY: number }>>();
  const addEdge = (x0: number, y0: number, x1: number, y1: number) => {
    const key = `${x0},${y0}`;
    const list = outEdges.get(key);
    if (list) list.push({ toX: x1, toY: y1 });
    else outEdges.set(key, [{ toX: x1, toY: y1 }]);
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x] !== 1) continue;
      // Top edge
      if (y === 0 || mask[(y - 1) * w + x] === 0) addEdge(x, y, x + 1, y);
      // Right edge
      if (x === w - 1 || mask[y * w + (x + 1)] === 0) addEdge(x + 1, y, x + 1, y + 1);
      // Bottom edge
      if (y === h - 1 || mask[(y + 1) * w + x] === 0) addEdge(x + 1, y + 1, x, y + 1);
      // Left edge
      if (x === 0 || mask[y * w + (x - 1)] === 0) addEdge(x, y + 1, x, y);
    }
  }

  const sx = outW / w;
  const sy = outH / h;
  const pathParts: string[] = [];

  for (const [startKey, list] of outEdges.entries()) {
    while (list.length > 0) {
      const [sx0, sy0] = startKey.split(',').map(Number);
      const firstNext = list.pop()!;
      const ring: Point2D[] = [{ x: sx0, y: sy0 }];
      let cx = firstNext.toX;
      let cy = firstNext.toY;
      let guard = 0;

      let dx = firstNext.toX - sx0;
      let dy = firstNext.toY - sy0;

      while ((cx !== sx0 || cy !== sy0) && guard < w * h * 4) {
        guard++;
        ring.push({ x: cx, y: cy });
        const nextList = outEdges.get(`${cx},${cy}`);
        if (!nextList || nextList.length === 0) break;

        let pickIdx = 0;
        if (nextList.length > 1) {
          // Prefer right-hand turn in screen coords (-dy, dx), then straight (dx, dy), then left (dy, -dx)
          const rIdx = nextList.findIndex((e) => e.toX - cx === -dy && e.toY - cy === dx);
          const sIdx = nextList.findIndex((e) => e.toX - cx === dx && e.toY - cy === dy);
          pickIdx = rIdx >= 0 ? rIdx : sIdx >= 0 ? sIdx : 0;
        }
        const [nxt] = nextList.splice(pickIdx, 1);
        dx = nxt.toX - cx;
        dy = nxt.toY - cy;
        cx = nxt.toX;
        cy = nxt.toY;
      }

      if (ring.length < 6) continue;
      // Simplify closed loop by splitting at furthest point
      const half = Math.floor(ring.length / 2);
      const firstHalf = simplifyRdp([...ring.slice(0, half + 1)], 0.85);
      const secondHalf = simplifyRdp([...ring.slice(half), ring[0]], 0.85);
      const simplified = [...firstHalf.slice(0, -1), ...secondHalf.slice(0, -1)];
      if (simplified.length < 3) continue;

      const scaled = simplified.map((p) => ({
        x: Math.round(p.x * sx * 10) / 10,
        y: Math.round(p.y * sy * 10) / 10,
      }));

      if (smoothCurves && scaled.length >= 4) {
        const mid0X = ((scaled[scaled.length - 1].x + scaled[0].x) / 2).toFixed(1);
        const mid0Y = ((scaled[scaled.length - 1].y + scaled[0].y) / 2).toFixed(1);
        let d = `M ${mid0X} ${mid0Y}`;
        for (let i = 0; i < scaled.length; i++) {
          const cur = scaled[i];
          const nxt = scaled[(i + 1) % scaled.length];
          const mx = ((cur.x + nxt.x) / 2).toFixed(1);
          const my = ((cur.y + nxt.y) / 2).toFixed(1);
          d += ` Q ${cur.x.toFixed(1)} ${cur.y.toFixed(1)} ${mx} ${my}`;
        }
        d += ' Z';
        pathParts.push(d);
      } else {
        const cmds = scaled.map((p, idx) =>
          `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`
        );
        pathParts.push(`${cmds.join(' ')} Z`);
      }
    }
  }

  return pathParts.join(' ');
}

export function traceLayerVectorPaths(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  outW: number,
  outH: number,
  smoothCurves: boolean,
  maxColors = 4,
  skipBaseLayer = false
): VectorContourPath[] {
  const palette = extractLayerPalette(rgba, width, height, maxColors);
  if (palette.length === 0) return [];

  const MAX_TRACE_DIM = 84;
  const scale = Math.min(1, MAX_TRACE_DIM / Math.max(width, height));
  const tw = Math.max(8, Math.round(width * scale));
  const th = Math.max(8, Math.round(height * scale));
  const totalTrace = tw * th;

  const clusterIdx = new Int8Array(totalTrace).fill(-1);
  const clusterCounts = new Int32Array(palette.length);
  let opaqueTraceCount = 0;

  for (let y = 0; y < th; y++) {
    const sy = Math.min(height - 1, Math.floor((y / th) * height));
    for (let x = 0; x < tw; x++) {
      const sx = Math.min(width - 1, Math.floor((x / tw) * width));
      const idx = (sy * width + sx) * 4;
      if (rgba[idx + 3] < 80) continue;
      opaqueTraceCount++;

      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      let bestK = 0;
      let bestDist = Infinity;
      for (let k = 0; k < palette.length; k++) {
        const d = colorDistanceSq(r, g, b, palette[k].r, palette[k].g, palette[k].b);
        if (d < bestDist) {
          bestDist = d;
          bestK = k;
        }
      }
      clusterIdx[y * tw + x] = bestK;
      clusterCounts[bestK]++;
    }
  }

  if (opaqueTraceCount === 0) return [];

  const paths: VectorContourPath[] = [];
  for (let k = skipBaseLayer ? 1 : 0; k < palette.length; k++) {
    const areaRatio = clusterCounts[k] / opaqueTraceCount;
    if (areaRatio < 0.015) continue;
    const mask = new Uint8Array(totalTrace);
    // For the primary base color (k === 0), fill the entire opaque silhouette so there are no hairline gaps between adjacent colors
    for (let i = 0; i < totalTrace; i++) {
      if (k === 0 ? clusterIdx[i] >= 0 : clusterIdx[i] === k) {
        mask[i] = 1;
      }
    }
    const d = traceBinaryMaskToSvgPath(mask, tw, th, outW, outH, smoothCurves);
    if (d) {
      paths.push({
        fill: palette[k].hex,
        d,
        areaRatio,
      });
    }
  }

  return paths;
}

function estimateCornerRadius(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  shape: ExtractedLayer['shape']
): number {
  if (shape === 'circle') return Math.round(Math.min(width, height) / 2);
  if (shape === 'pill') return Math.round(Math.min(width, height) / 2);

  // Measure horizontal inset at row y = Math.min(height - 1, 2)
  const midY = Math.floor(height / 2);
  let leftEdgeAtMid = 0;
  for (let x = 0; x < width; x++) {
    if (rgba[(midY * width + x) * 4 + 3] >= 120) {
      leftEdgeAtMid = x;
      break;
    }
  }
  let topOpaqueY = 0;
  const midX = Math.floor(width / 2);
  for (let y = 0; y < height; y++) {
    if (rgba[(y * width + midX) * 4 + 3] >= 120) {
      topOpaqueY = y;
      break;
    }
  }
  let leftEdgeAtTop = leftEdgeAtMid;
  for (let x = 0; x < width; x++) {
    if (rgba[(topOpaqueY * width + x) * 4 + 3] >= 120) {
      leftEdgeAtTop = x;
      break;
    }
  }
  const inset = Math.max(0, leftEdgeAtTop - leftEdgeAtMid);
  if (shape === 'rectangle' || shape === 'square') {
    return inset <= 2 ? 0 : Math.min(Math.round(Math.min(width, height) / 2), inset * 2);
  }
  if (inset <= 3) return shape === 'rounded-rectangle' || shape === 'rounded-square' ? 14 : 8;
  return Math.min(Math.round(Math.min(width, height) / 2), inset * 2);
}

function extractCropRgba(
  source: RgbaBuffer,
  bbox: PixelBox
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const x0 = Math.max(0, Math.min(source.width - 1, Math.round(bbox.x)));
  const y0 = Math.max(0, Math.min(source.height - 1, Math.round(bbox.y)));
  const w = Math.max(1, Math.min(source.width - x0, Math.round(bbox.width)));
  const h = Math.max(1, Math.min(source.height - y0, Math.round(bbox.height)));
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const srcStart = ((y0 + y) * source.width + x0) * 4;
    rgba.set(source.data.subarray(srcStart, srcStart + w * 4), y * w * 4);
  }
  return { rgba, width: w, height: h };
}

/**
 * Converts an uploaded image buffer + extracted layers into an inspectable, themeable CodeSceneSpec.
 */
export function analyzeLayersToCodeSpec(
  source: RgbaBuffer,
  layers: ExtractedLayer[],
  config: CompositionConfig,
  theme: MotionStyleTheme = 'clean-ui'
): CodeSceneSpec {
  const bgRgb = estimateBackgroundColor(source.data, source.width, source.height);
  const bgHex =
    config.backgroundType === 'dark'
      ? '#0D1017'
      : config.backgroundType === 'custom'
      ? config.customBgColor
      : theme === 'blueprint'
      ? '#071426'
      : rgbToHex(bgRgb[0], bgRgb[1], bgRgb[2]);

  const activeLayers = [...layers]
    .filter((l) => l.visible)
    .sort((a, b) => a.zIndex - b.zIndex);

  const elements: AnalyzedLayerCodeSpec[] = activeLayers.map((layer) => {
    const { rgba, width, height } = extractCropRgba(source, layer.bbox);
    const cleaned = applyTransparentCleanup(rgba, width, height, {
      ...layer.cleanup,
      bgColor: layer.cleanup.bgColor ?? bgRgb,
    });
    const palette = extractLayerPalette(cleaned, width, height, 4);
    const primaryColor = palette[0]?.hex ?? '#F97316';
    const secondaryColor = palette[1]?.hex ?? primaryColor;
    const strokeColor = palette[palette.length - 1]?.hex ?? '#111827';

    const isGeometric =
      layer.shape === 'rectangle' ||
      layer.shape === 'rounded-rectangle' ||
      layer.shape === 'square' ||
      layer.shape === 'rounded-square' ||
      layer.shape === 'circle' ||
      layer.shape === 'pill';

    // Keep UI cards, pills, squares, and circles as crisp geometric JSX primitives,
    // and overlay interior vector details (e.g. text/icons inside banners & app tiles) cleanly on top.
    const totalPaletteSamples = Math.max(
      1,
      palette.reduce((s, p) => s + p.count, 0)
    );
    const hasInteriorDetails =
      palette.length >= 2 && palette[1].count / totalPaletteSamples >= 0.035;

    const shouldVectorTrace = !isGeometric || hasInteriorDetails || theme === 'blueprint';
    const skipBaseLayer = isGeometric && theme !== 'blueprint';
    const vectorPaths = shouldVectorTrace
      ? traceLayerVectorPaths(
          cleaned,
          width,
          height,
          Math.round(layer.bbox.width),
          Math.round(layer.bbox.height),
          layer.shape === 'organic' || layer.shape === 'circle',
          4,
          skipBaseLayer
        )
      : [];

    const renderKind: AnalyzedLayerCodeSpec['renderKind'] =
      !isGeometric || theme === 'blueprint'
        ? 'svg-vector'
        : layer.shape === 'circle'
        ? 'circle'
        : layer.shape === 'pill'
        ? 'pill'
        : 'rect';

    return {
      id: layer.id,
      name: layer.name,
      category: layer.category,
      shape: layer.shape,
      bbox: layer.bbox,
      zIndex: layer.zIndex,
      primaryColor,
      secondaryColor,
      strokeColor,
      borderRadiusPx: estimateCornerRadius(cleaned, width, height, layer.shape),
      renderKind,
      svgViewBox: `0 0 ${Math.round(layer.bbox.width)} ${Math.round(layer.bbox.height)}`,
      vectorPaths,
      preset: layer.motion.preset,
      startFrame: layer.motion.startFrame,
      damping: layer.motion.damping,
      stiffness: layer.motion.stiffness,
    };
  });

  return {
    width: config.width,
    height: config.height,
    fps: config.fps,
    durationInFrames: config.durationInFrames,
    backgroundColor: bgHex,
    theme,
    elements,
  };
}

/**
 * Generates clean, self-contained React + Remotion or React + Tailwind JSX code
 * directly from the analyzed visual geometry, colors, and SVG vector contours.
 */
export function generateRealCodeFromSpec(
  spec: CodeSceneSpec,
  format: CodeOutputFormat = 'remotion-tsx'
): string {
  const themeStyles =
    spec.theme === 'swiss-motion'
      ? { filter: 'contrast(1.06)', shadow: 'none', strokeWidth: 2 }
      : spec.theme === 'paper-cut'
      ? { filter: 'none', shadow: '0 14px 32px rgba(0,0,0,0.26)', strokeWidth: 0 }
      : spec.theme === 'blueprint'
      ? { filter: 'none', shadow: 'none', strokeWidth: 2 }
      : { filter: 'none', shadow: '0 8px 24px rgba(0,0,0,0.12)', strokeWidth: 0 };

  if (format === 'react-tailwind') {
    const jsxElements = spec.elements
      .map((el) => {
        const leftPct = ((el.bbox.x / Math.max(1, spec.width)) * 100).toFixed(2);
        const topPct = ((el.bbox.y / Math.max(1, spec.height)) * 100).toFixed(2);
        const widthPct = ((el.bbox.width / Math.max(1, spec.width)) * 100).toFixed(2);
        const heightPct = ((el.bbox.height / Math.max(1, spec.height)) * 100).toFixed(2);

        if (el.renderKind === 'svg-vector' && el.vectorPaths.length > 0) {
          const pathsJsx = el.vectorPaths
            .map((vp) => {
              const fill = spec.theme === 'blueprint' ? 'transparent' : vp.fill;
              const stroke = spec.theme === 'blueprint' ? '#38BDF8' : 'none';
              return `          <path d={${JSON.stringify(vp.d)}} fill=${JSON.stringify(fill)} stroke=${JSON.stringify(stroke)} strokeWidth={${themeStyles.strokeWidth}} />`;
            })
            .join('\n');

          return `      {/* ${el.name} (${el.category} · ${el.shape}) */}
      <svg
        viewBox=${JSON.stringify(el.svgViewBox ?? `0 0 ${Math.round(el.bbox.width)} ${Math.round(el.bbox.height)}`)}
        className="absolute transition-transform duration-500 hover:scale-[1.02]"
        style={{
          left: '${leftPct}%',
          top: '${topPct}%',
          width: '${widthPct}%',
          height: '${heightPct}%',
          zIndex: ${el.zIndex},
          boxShadow: ${JSON.stringify(themeStyles.shadow)},
        }}
      >
${pathsJsx}
      </svg>`;
        }

        const innerDetailPaths =
          el.vectorPaths.length > 0
            ? `\n        <svg viewBox=${JSON.stringify(el.svgViewBox ?? `0 0 ${Math.round(el.bbox.width)} ${Math.round(el.bbox.height)}`)} className="w-full h-full">\n${el.vectorPaths
                .map(
                  (vp) =>
                    `          <path d={${JSON.stringify(vp.d)}} fill=${JSON.stringify(vp.fill)} />`
                )
                .join('\n')}\n        </svg>\n      `
            : '';

        return `      {/* ${el.name} (${el.category} · ${el.shape}) */}
      <div
        className="absolute overflow-hidden"
        style={{
          left: '${leftPct}%',
          top: '${topPct}%',
          width: '${widthPct}%',
          height: '${heightPct}%',
          zIndex: ${el.zIndex},
          backgroundColor: ${JSON.stringify(spec.theme === 'blueprint' ? 'transparent' : el.primaryColor)},
          border: ${JSON.stringify(spec.theme === 'blueprint' ? '2px solid #38BDF8' : 'none')},
          borderRadius: ${el.renderKind === 'circle' || el.renderKind === 'pill' ? `'9999px'` : `${el.borderRadiusPx}`},
          boxShadow: ${JSON.stringify(themeStyles.shadow)},
        }}
      >${innerDetailPaths}</div>`;
      })
      .join('\n\n');

    return `import React from 'react';

export const ConvertedGraphicView: React.FC = () => {
  return (
    <div
      className="relative w-full overflow-hidden rounded-xl"
      style={{
        aspectRatio: '${spec.width} / ${spec.height}',
        backgroundColor: ${JSON.stringify(spec.backgroundColor)},
      }}
    >
${jsxElements}
    </div>
  );
};
`;
  }

  if (format === 'css-keyframes') {
    const htmlLayers = spec.elements
      .map((el, idx) => {
        const leftPct = ((el.bbox.x / Math.max(1, spec.width)) * 100).toFixed(2);
        const topPct = ((el.bbox.y / Math.max(1, spec.height)) * 100).toFixed(2);
        const widthPct = ((el.bbox.width / Math.max(1, spec.width)) * 100).toFixed(2);
        const heightPct = ((el.bbox.height / Math.max(1, spec.height)) * 100).toFixed(2);
        const delaySec = (el.startFrame / Math.max(1, spec.fps)).toFixed(2);
        const animName =
          el.preset === 'slide-up'
            ? 'lm-slide-up'
            : el.preset === 'slide-left'
            ? 'lm-slide-left'
            : el.preset === 'fly-diagonal'
            ? 'lm-fly-diag'
            : 'lm-pop-in';
        const svgContent =
          el.vectorPaths.length > 0
            ? `<svg viewBox="${el.svgViewBox ?? `0 0 ${Math.round(el.bbox.width)} ${Math.round(el.bbox.height)}`}" width="100%" height="100%">\n${el.vectorPaths
                .map(
                  (vp) =>
                    `      <path d="${vp.d}" fill="${
                      spec.theme === 'blueprint' ? 'transparent' : vp.fill
                    }" stroke="${
                      spec.theme === 'blueprint' ? '#38BDF8' : 'none'
                    }" stroke-width="${themeStyles.strokeWidth}" />`
                )
                .join('\n')}\n    </svg>`
            : '';

        const radius =
          el.renderKind === 'circle' || el.renderKind === 'pill'
            ? '9999px'
            : `${el.borderRadiusPx}px`;

        const bg =
          el.renderKind === 'svg-vector' && el.vectorPaths.length > 0
            ? 'transparent'
            : spec.theme === 'blueprint'
            ? 'transparent'
            : el.primaryColor;

        const border =
          spec.theme === 'blueprint' && el.renderKind !== 'svg-vector'
            ? '2px solid #38BDF8'
            : 'none';

        return `  <!-- ${idx + 1}. ${el.name} -->
  <div class="lm-layer" style="left:${leftPct}%;top:${topPct}%;width:${widthPct}%;height:${heightPct}%;z-index:${el.zIndex};background:${bg};border:${border};border-radius:${radius};box-shadow:${el.vectorPaths.length === 0 ? themeStyles.shadow : 'none'};animation:${animName} 0.55s cubic-bezier(0.22,1,0.36,1) ${delaySec}s both;">
    ${svgContent}
  </div>`;
      })
      .join('\n');

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<style>
  .lm-scene {
    position: relative;
    width: 100%;
    max-width: ${spec.width}px;
    aspect-ratio: ${spec.width} / ${spec.height};
    background: ${spec.backgroundColor};
    overflow: hidden;
    border-radius: 12px;
  }
  .lm-layer {
    position: absolute;
    overflow: hidden;
    will-change: transform, opacity;
  }
  @keyframes lm-pop-in {
    from { opacity: 0; transform: scale(0.78); }
    to { opacity: 1; transform: scale(1); }
  }
  @keyframes lm-slide-up {
    from { opacity: 0; transform: translate3d(0, 48px, 0); }
    to { opacity: 1; transform: translate3d(0, 0, 0); }
  }
  @keyframes lm-slide-left {
    from { opacity: 0; transform: translate3d(56px, 0, 0); }
    to { opacity: 1; transform: translate3d(0, 0, 0); }
  }
  @keyframes lm-fly-diag {
    from { opacity: 0; transform: translate3d(-120px, 48px, 0); }
    to { opacity: 1; transform: translate3d(0, 0, 0); }
  }
</style>
</head>
<body>
<div class="lm-scene">
${htmlLayers}
</div>
</body>
</html>
`;
  }

  // Remotion Motion TSX Output
  const serializedElements = spec.elements
    .map((el) => {
      return `  {
    id: ${JSON.stringify(el.id)},
    name: ${JSON.stringify(el.name)},
    x: ${Math.round(el.bbox.x)},
    y: ${Math.round(el.bbox.y)},
    width: ${Math.round(el.bbox.width)},
    height: ${Math.round(el.bbox.height)},
    zIndex: ${el.zIndex},
    renderKind: ${JSON.stringify(el.renderKind)},
    primaryColor: ${JSON.stringify(el.primaryColor)},
    borderRadiusPx: ${el.borderRadiusPx},
    svgViewBox: ${JSON.stringify(el.svgViewBox ?? `0 0 ${Math.round(el.bbox.width)} ${Math.round(el.bbox.height)}`)},
    vectorPaths: ${JSON.stringify(el.vectorPaths.map((p) => ({ fill: p.fill, d: p.d })))},
    preset: ${JSON.stringify(el.preset)},
    startFrame: ${el.startFrame},
    damping: ${el.damping},
    stiffness: ${el.stiffness},
  }`;
    })
    .join(',\n');

  return `import React from 'react';
import {
  AbsoluteFill,
  Composition,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';

interface VectorPathSpec {
  fill: string;
  d: string;
}

interface SceneElementSpec {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  renderKind: 'rect' | 'pill' | 'circle' | 'svg-vector';
  primaryColor: string;
  borderRadiusPx: number;
  svgViewBox: string;
  vectorPaths: VectorPathSpec[];
  preset: string;
  startFrame: number;
  damping: number;
  stiffness: number;
}

const SCENE_ELEMENTS: SceneElementSpec[] = [
${serializedElements}
];

export const ConvertedImageScene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  return (
    <AbsoluteFill style={{ backgroundColor: ${JSON.stringify(spec.backgroundColor)} }}>
      {SCENE_ELEMENTS.map((el) => {
        const localFrame = Math.max(0, frame - el.startFrame);
        const progress = spring({
          frame: localFrame,
          fps,
          config: { damping: el.damping, stiffness: el.stiffness },
        });
        const opacity = frame < el.startFrame ? 0 : interpolate(localFrame, [0, 8], [0, 1], { extrapolateRight: 'clamp' });
        const translateY = el.preset === 'slide-up' ? interpolate(progress, [0, 1], [56, 0]) : 0;
        const translateX = el.preset === 'fly-diagonal' ? interpolate(progress, [0, 1], [-140, 0]) : el.preset === 'slide-left' ? interpolate(progress, [0, 1], [64, 0]) : 0;
        const scale = el.preset === 'pop-spring' || el.preset === 'scale-fade' ? interpolate(progress, [0, 1], [0.78, 1]) : 1;

        return (
          <div
            key={el.id}
            style={{
              position: 'absolute',
              left: el.x,
              top: el.y,
              width: el.width,
              height: el.height,
              zIndex: el.zIndex,
              opacity,
              transform: \`translate3d(\${translateX}px, \${translateY}px, 0) scale(\${scale})\`,
              filter: ${JSON.stringify(themeStyles.filter)},
              boxShadow: el.vectorPaths.length === 0 ? ${JSON.stringify(themeStyles.shadow)} : undefined,
            }}
          >
            {el.renderKind === 'svg-vector' && el.vectorPaths.length > 0 ? (
              <svg viewBox={el.svgViewBox} width="100%" height="100%">
                {el.vectorPaths.map((vp, idx) => (
                  <path
                    key={idx}
                    d={vp.d}
                    fill={${JSON.stringify(spec.theme)} === 'blueprint' ? 'transparent' : vp.fill}
                    stroke={${JSON.stringify(spec.theme)} === 'blueprint' ? '#38BDF8' : 'none'}
                    strokeWidth={${themeStyles.strokeWidth}}
                  />
                ))}
              </svg>
            ) : (
              <div
                style={{
                  position: 'relative',
                  width: '100%',
                  height: '100%',
                  overflow: 'hidden',
                  backgroundColor: ${JSON.stringify(spec.theme)} === 'blueprint' ? 'transparent' : el.primaryColor,
                  border: ${JSON.stringify(spec.theme)} === 'blueprint' ? '2px solid #38BDF8' : 'none',
                  borderRadius: el.renderKind === 'circle' || el.renderKind === 'pill' ? 9999 : el.borderRadiusPx,
                }}
              >
                {el.vectorPaths.length > 0 && (
                  <svg viewBox={el.svgViewBox} width="100%" height="100%">
                    {el.vectorPaths.map((vp, idx) => (
                      <path key={idx} d={vp.d} fill={vp.fill} />
                    ))}
                  </svg>
                )}
              </div>
            )}
          </div>
        );
      })}
    </AbsoluteFill>
  );
};

export const RemotionRoot: React.FC = () => (
  <Composition
    id="ConvertedImageMotion"
    component={ConvertedImageScene}
    durationInFrames={${spec.durationInFrames}}
    fps={${spec.fps}}
    width={${spec.width}}
    height={${spec.height}}
  />
);
`;
}
