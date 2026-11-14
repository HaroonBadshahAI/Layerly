import { interpolate, spring } from 'remotion';
import type { MotionConfig } from '../types/layers';

export interface LayerFrameTransform {
  opacity: number;
  translateX: number;
  translateY: number;
  scaleX: number;
  scaleY: number;
  rotateDeg: number;
  blurPx: number;
}

/**
 * Pure Remotion frame-math shared identically between the live Remotion <Player>,
 * the exported MP4 frame renderer, and unit tests.
 */
export function computeLayerFrameTransform(
  motion: MotionConfig,
  frame: number,
  fps: number,
  totalFrames: number
): LayerFrameTransform {
  const localFrame = Math.max(0, frame - motion.startFrame);
  const prog = spring({
    frame: localFrame,
    fps,
    config: {
      damping: motion.damping || 14,
      stiffness: motion.stiffness || 135,
    },
  });

  const dist = motion.distancePx ?? 64;
  const initRot = motion.rotationDeg ?? -18;

  let opacity =
    motion.preset === 'none'
      ? 1
      : frame < motion.startFrame
      ? 0
      : interpolate(localFrame, [0, 7], [0, 1], { extrapolateRight: 'clamp' });
  let translateX = 0;
  let translateY = 0;
  let scaleX = 1;
  let scaleY = 1;
  let rotateDeg = 0;
  let blurPx = 0;

  switch (motion.preset) {
    case 'pop-spring': {
      const s = interpolate(prog, [0, 1], [0.62, 1]);
      scaleX = s;
      scaleY = s;
      break;
    }
    case 'slide-up': {
      translateY = interpolate(prog, [0, 1], [dist, 0]);
      break;
    }
    case 'slide-down': {
      translateY = interpolate(prog, [0, 1], [-dist, 0]);
      break;
    }
    case 'slide-left': {
      translateX = interpolate(prog, [0, 1], [dist, 0]);
      break;
    }
    case 'slide-right': {
      translateX = interpolate(prog, [0, 1], [-dist, 0]);
      break;
    }
    case 'fly-diagonal': {
      translateX = interpolate(prog, [0, 1], [-Math.max(120, dist * 2.2), 0]);
      translateY = interpolate(prog, [0, 1], [dist, 0]);
      const s = interpolate(prog, [0, 1], [0.84, 1]);
      scaleX = s;
      scaleY = s;
      break;
    }
    case 'scale-fade': {
      const s = interpolate(prog, [0, 1], [0.86, 1]);
      scaleX = s;
      scaleY = s;
      opacity = frame < motion.startFrame ? 0 : interpolate(prog, [0, 1], [0, 1]);
      break;
    }
    case 'rotate-in': {
      const s = interpolate(prog, [0, 1], [0.75, 1]);
      scaleX = s;
      scaleY = s;
      rotateDeg = interpolate(prog, [0, 1], [initRot, 0]);
      break;
    }
    case 'flip-x': {
      scaleY = interpolate(prog, [0, 1], [0.05, 1]);
      break;
    }
    case 'blur-reveal': {
      const s = interpolate(prog, [0, 1], [0.94, 1]);
      scaleX = s;
      scaleY = s;
      blurPx = interpolate(prog, [0, 1], [10, 0]);
      break;
    }
    case 'float-idle': {
      translateY = Math.sin((frame + motion.startFrame) * 0.08) * 8;
      break;
    }
    case 'none':
    default:
      break;
  }

  // Continuous loop / idle effect layered cleanly on top of entrance
  const loopEffect = motion.loopEffect ?? 'none';
  const intensity = motion.loopIntensity ?? 1;
  if (frame >= motion.startFrame && loopEffect !== 'none') {
    const t = (frame - motion.startFrame) / Math.max(1, fps);
    if (loopEffect === 'float') {
      translateY += Math.sin(t * 2.6) * 7 * intensity;
    } else if (loopEffect === 'pulse') {
      const p = 1 + Math.sin(t * 3.4) * 0.045 * intensity;
      scaleX *= p;
      scaleY *= p;
    } else if (loopEffect === 'sway') {
      rotateDeg += Math.sin(t * 2.2) * 3.5 * intensity;
    } else if (loopEffect === 'spin-slow') {
      rotateDeg += t * 36 * intensity;
    }
  }

  // Exit animation in the final 16 frames of the composition
  const exitEffect = motion.exitEffect ?? 'none';
  const exitStart = Math.max(motion.startFrame + 15, totalFrames - 18);
  if (exitEffect !== 'none' && frame >= exitStart) {
    const exitProg = interpolate(frame, [exitStart, totalFrames - 1], [0, 1], {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    if (exitEffect === 'fade-out') {
      opacity *= 1 - exitProg;
    } else if (exitEffect === 'slide-down') {
      translateY += exitProg * 54;
      opacity *= 1 - exitProg;
    } else if (exitEffect === 'scale-out') {
      const es = 1 - exitProg * 0.3;
      scaleX *= es;
      scaleY *= es;
      opacity *= 1 - exitProg;
    }
  }

  return {
    opacity: Math.max(0, Math.min(1, opacity)),
    translateX,
    translateY,
    scaleX,
    scaleY,
    rotateDeg,
    blurPx: Math.max(0, blurPx),
  };
}
