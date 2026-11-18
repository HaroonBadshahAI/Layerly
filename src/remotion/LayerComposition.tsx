import React from 'react';
import {
  AbsoluteFill,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import type { CompositionConfig, ExtractedLayer } from '../types/layers';
import { getBlendModeCssValue } from '../utils/blendModes';
import { computeLayerFrameTransform } from '../utils/motionMath';

export interface LayerCompositionProps {
  layers: ExtractedLayer[];
  config: CompositionConfig;
  selectedLayerId: string | null;
}

export const LayerComposition: React.FC<LayerCompositionProps> = ({
  layers,
  config,
  selectedLayerId,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();

  const orderedLayers = [...layers]
    .filter((l) => l.visible && Boolean(l.previewDataUrl))
    .sort((a, b) => a.zIndex - b.zIndex);

  const bgStyle: React.CSSProperties =
    config.backgroundType === 'transparent'
      ? {
          backgroundColor: '#161B26',
          backgroundImage:
            'linear-gradient(45deg, #1E2534 25%, transparent 25%), linear-gradient(-45deg, #1E2534 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #1E2534 75%), linear-gradient(-45deg, transparent 75%, #1E2534 75%)',
          backgroundSize: '24px 24px',
          backgroundPosition: '0 0, 0 12px, 12px -12px, -12px 0',
        }
      : {
          backgroundColor:
            config.backgroundType === 'white'
              ? '#FFFFFF'
              : config.backgroundType === 'dark'
              ? '#0D1017'
              : config.customBgColor,
        };

  return (
    <AbsoluteFill style={bgStyle}>
      {orderedLayers.map((layer) => {
        const tf = computeLayerFrameTransform(
          layer.motion,
          frame,
          fps,
          durationInFrames
        );
        const isSelected = layer.id === selectedLayerId;

        return (
          <div
            key={layer.id}
            style={{
              position: 'absolute',
              left: layer.bbox.x,
              top: layer.bbox.y,
              width: layer.bbox.width,
              height: layer.bbox.height,
              zIndex: layer.zIndex,
              mixBlendMode: getBlendModeCssValue(layer.blendMode),
              opacity: tf.opacity,
              transform: `translate3d(${tf.translateX}px, ${tf.translateY}px, 0) scale(${tf.scaleX}, ${tf.scaleY}) rotate(${tf.rotateDeg}deg)`,
              transformOrigin: 'center center',
              filter: tf.blurPx > 0.1 ? `blur(${tf.blurPx.toFixed(1)}px)` : undefined,
              outline: isSelected ? '2px dashed rgba(249, 115, 22, 0.85)' : 'none',
              outlineOffset: 3,
            }}
          >
            <img
              src={layer.previewDataUrl}
              alt={layer.name}
              style={{
                width: '100%',
                height: '100%',
                display: 'block',
                objectFit: 'fill',
                pointerEvents: 'none',
              }}
            />
          </div>
        );
      })}
    </AbsoluteFill>
  );
};
