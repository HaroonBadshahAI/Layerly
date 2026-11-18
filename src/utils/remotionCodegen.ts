import type { CompositionConfig, ExtractedLayer } from '../types/layers';

export function sanitizeLayerFilename(name: string, index: number): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${String(index + 1).padStart(2, '0')}-${slug || 'layer'}.png`;
}

export function generateRemotionCode(
  layers: ExtractedLayer[],
  config: CompositionConfig
): string {
  const activeLayers = [...layers]
    .filter((l) => l.visible)
    .sort((a, b) => a.zIndex - b.zIndex);

  const stageBg =
    config.backgroundType === 'transparent'
      ? 'transparent'
      : config.backgroundType === 'white'
      ? '#FFFFFF'
      : config.backgroundType === 'dark'
      ? '#0D1017'
      : config.customBgColor;

  const layerItems = activeLayers
    .map((layer, i) => {
      const filename = sanitizeLayerFilename(layer.name, i);
      return `  {
    id: ${JSON.stringify(layer.id)},
    name: ${JSON.stringify(layer.name)},
    src: staticFile(${JSON.stringify(`layers/${filename}`)}),
    x: ${Math.round(layer.bbox.x)},
    y: ${Math.round(layer.bbox.y)},
    width: ${Math.round(layer.bbox.width)},
    height: ${Math.round(layer.bbox.height)},
    zIndex: ${layer.zIndex},
    blendMode: ${JSON.stringify(layer.blendMode ?? 'normal')},
    preset: ${JSON.stringify(layer.motion.preset)},
    startFrame: ${layer.motion.startFrame},
    durationFrames: ${layer.motion.durationFrames},
    damping: ${layer.motion.damping},
    stiffness: ${layer.motion.stiffness},
    distancePx: ${layer.motion.distancePx ?? 64},
    rotationDeg: ${layer.motion.rotationDeg ?? -18},
    loopEffect: ${JSON.stringify(layer.motion.loopEffect ?? 'none')},
    loopIntensity: ${layer.motion.loopIntensity ?? 1},
    exitEffect: ${JSON.stringify(layer.motion.exitEffect ?? 'none')},
  }`;
    })
    .join(',\n');

  return `import React from 'react';
import {
  AbsoluteFill,
  Composition,
  Img,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';

interface LayerAsset {
  id: string;
  name: string;
  src: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  blendMode: string;
  preset: string;
  startFrame: number;
  durationFrames: number;
  damping: number;
  stiffness: number;
  distancePx: number;
  rotationDeg: number;
  loopEffect: 'none' | 'float' | 'pulse' | 'sway' | 'spin-slow';
  loopIntensity: number;
  exitEffect: 'none' | 'fade-out' | 'slide-down' | 'scale-out';
}

const LAYERS: LayerAsset[] = [
${layerItems}
];

export const LayerMotionScene: React.FC = () => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  return (
    <AbsoluteFill style={{ backgroundColor: ${JSON.stringify(stageBg)} }}>
      {LAYERS.map((layer) => {
        const localFrame = Math.max(0, frame - layer.startFrame);
        const progress = spring({
          frame: localFrame,
          fps,
          config: { damping: layer.damping, stiffness: layer.stiffness },
        });

        let opacity = layer.preset === 'none' ? 1 : frame < layer.startFrame ? 0 : interpolate(localFrame, [0, 7], [0, 1], { extrapolateRight: 'clamp' });
        let translateX = 0;
        let translateY = 0;
        let scaleX = 1;
        let scaleY = 1;
        let rotateDeg = 0;
        let blurPx = 0;

        if (layer.preset === 'pop-spring') {
          scaleX = scaleY = interpolate(progress, [0, 1], [0.62, 1]);
        } else if (layer.preset === 'slide-up') {
          translateY = interpolate(progress, [0, 1], [layer.distancePx, 0]);
        } else if (layer.preset === 'slide-down') {
          translateY = interpolate(progress, [0, 1], [-layer.distancePx, 0]);
        } else if (layer.preset === 'slide-left') {
          translateX = interpolate(progress, [0, 1], [layer.distancePx, 0]);
        } else if (layer.preset === 'slide-right') {
          translateX = interpolate(progress, [0, 1], [-layer.distancePx, 0]);
        } else if (layer.preset === 'fly-diagonal') {
          translateX = interpolate(progress, [0, 1], [-Math.max(120, layer.distancePx * 2.2), 0]);
          translateY = interpolate(progress, [0, 1], [layer.distancePx, 0]);
          scaleX = scaleY = interpolate(progress, [0, 1], [0.84, 1]);
        } else if (layer.preset === 'scale-fade') {
          scaleX = scaleY = interpolate(progress, [0, 1], [0.86, 1]);
          opacity = frame < layer.startFrame ? 0 : interpolate(progress, [0, 1], [0, 1]);
        } else if (layer.preset === 'rotate-in') {
          scaleX = scaleY = interpolate(progress, [0, 1], [0.75, 1]);
          rotateDeg = interpolate(progress, [0, 1], [layer.rotationDeg, 0]);
        } else if (layer.preset === 'flip-x') {
          scaleY = interpolate(progress, [0, 1], [0.05, 1]);
        } else if (layer.preset === 'blur-reveal') {
          scaleX = scaleY = interpolate(progress, [0, 1], [0.94, 1]);
          blurPx = interpolate(progress, [0, 1], [10, 0]);
        } else if (layer.preset === 'float-idle') {
          translateY = Math.sin((frame + layer.startFrame) * 0.08) * 8;
        }

        if (frame >= layer.startFrame && layer.loopEffect !== 'none') {
          const t = (frame - layer.startFrame) / Math.max(1, fps);
          if (layer.loopEffect === 'float') {
            translateY += Math.sin(t * 2.6) * 7 * layer.loopIntensity;
          } else if (layer.loopEffect === 'pulse') {
            const p = 1 + Math.sin(t * 3.4) * 0.045 * layer.loopIntensity;
            scaleX *= p;
            scaleY *= p;
          } else if (layer.loopEffect === 'sway') {
            rotateDeg += Math.sin(t * 2.2) * 3.5 * layer.loopIntensity;
          } else if (layer.loopEffect === 'spin-slow') {
            rotateDeg += t * 36 * layer.loopIntensity;
          }
        }

        const exitStart = Math.max(layer.startFrame + 15, durationInFrames - 18);
        if (layer.exitEffect !== 'none' && frame >= exitStart) {
          const exitProg = interpolate(frame, [exitStart, durationInFrames - 1], [0, 1], {
            extrapolateLeft: 'clamp',
            extrapolateRight: 'clamp',
          });
          if (layer.exitEffect === 'fade-out') {
            opacity *= 1 - exitProg;
          } else if (layer.exitEffect === 'slide-down') {
            translateY += exitProg * 54;
            opacity *= 1 - exitProg;
          } else if (layer.exitEffect === 'scale-out') {
            const es = 1 - exitProg * 0.3;
            scaleX *= es;
            scaleY *= es;
            opacity *= 1 - exitProg;
          }
        }

        return (
          <Img
            key={layer.id}
            src={layer.src}
            style={{
              position: 'absolute',
              left: layer.x,
              top: layer.y,
              width: layer.width,
              height: layer.height,
              zIndex: layer.zIndex,
              mixBlendMode: layer.blendMode === 'normal' ? undefined : (layer.blendMode as React.CSSProperties['mixBlendMode']),
              opacity,
              transform: \`translate3d(\${translateX}px, \${translateY}px, 0) scale(\${scaleX}, \${scaleY}) rotate(\${rotateDeg}deg)\`,
              transformOrigin: 'center center',
              filter: blurPx > 0.1 ? \`blur(\${blurPx.toFixed(1)}px)\` : undefined,
            }}
          />
        );
      })}
    </AbsoluteFill>
  );
};

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="LayerMotionGraphic"
      component={LayerMotionScene}
      durationInFrames={${config.durationInFrames}}
      fps={${config.fps}}
      width={${config.width}}
      height={${config.height}}
    />
  );
};
`;
}
