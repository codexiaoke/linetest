import { easeCubicInOut } from 'd3-ease';
import { clamp, mix, sampleSpring } from './math-sampling.js';
import {
  cameraSequence,
  sampleCamera2D,
  sampleKeyframes,
  sampleMotionEase,
  samplePointerPath,
  sampleSquashStretch,
  spotlightDim,
  springPop,
  stagger,
} from './camera-curves.js';
import {
  createDeterministicRng,
  fbm2D,
  hexToRgb,
  mixHex,
  project3D,
  valueNoise2D,
  withAlpha,
} from './noise-color.js';
import type { MotionEaseName, MotionToolkit, RemapArgs } from './types.js';

export type {
  Camera2DKeyframe,
  Camera2DState,
  CameraKeyframe,
  CameraPosition,
  DeterministicRng,
  MotionEaseName,
  MotionToolkit,
  PointerState,
  PointerStep,
  Project3DOptions,
  ScalarKeyframe,
  SpotlightDimOptions,
  SpringPopOptions,
  SquashStretchState,
} from './types.js';
export {
  createDeterministicRng,
  fbm2D,
  hexToRgb,
  mixHex,
  project3D,
  valueNoise2D,
  withAlpha,
} from './noise-color.js';
export {
  cameraSequence,
  sampleCamera2D,
  sampleKeyframes,
  samplePointerPath,
  sampleSquashStretch,
  spotlightDim,
  springPop,
  stagger,
} from './camera-curves.js';

/** 全局冻结的确定性动效工具集，安全暴露给 SVG / HTML / Canvas 2D / Three.js 自定义画面。 */
export const MOTION_TOOLKIT: MotionToolkit = Object.freeze({
  clamp,
  lerp: mix,
  smoothstep(edge0: number, edge1: number, x: number) {
    if (edge0 === edge1) return x < edge0 ? 0 : 1;
    const t = clamp((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
  },
  remap(...args: RemapArgs) {
    const [value, inMin, inMax, outMin, outMax, clamped = true] = args;
    if (inMax === inMin) return outMin;
    const raw = (value - inMin) / (inMax - inMin);
    const t = clamped ? clamp(raw) : raw;
    return mix(outMin, outMax, t);
  },
  segment(progress: number, start: number, end: number) {
    if (end <= start) return progress >= end ? 1 : 0;
    return clamp((progress - start) / (end - start));
  },
  beat(
    timeSec: number,
    startSec: number,
    durationSec: number,
    easeName: MotionEaseName = 'easeOutCubic',
  ) {
    if (durationSec <= 0) return timeSec >= startSec ? 1 : 0;
    return sampleMotionEase(easeName, (timeSec - startSec) / durationSec);
  },
  springAt(
    timeSec: number,
    startSec: number,
    options?: { stiffness?: number; damping?: number; mass?: number },
  ) {
    if (timeSec < startSec) return 0;
    return sampleSpring((timeSec - startSec) * 1000, options);
  },
  keyframes: sampleKeyframes,
  camera2d: sampleCamera2D,
  squashStretch: sampleSquashStretch,
  pointerPath: samplePointerPath,
  cameraSequence,
  springPop,
  spotlightDim,
  stagger,
  envelope(progress: number, enterEnd = 0.15, exitStart = 0.85) {
    const p = clamp(progress);
    const enter = enterEnd > 0 ? clamp(p / enterEnd) : 1;
    const exit = exitStart < 1 ? clamp((1 - p) / (1 - exitStart)) : 1;
    return easeCubicInOut(Math.min(enter, exit));
  },
  ease(name: MotionEaseName, progress: number) {
    return sampleMotionEase(name, progress);
  },
  spring(elapsedMs: number, options?: { stiffness?: number; damping?: number; mass?: number }) {
    return sampleSpring(elapsedMs, options);
  },
  createRng: createDeterministicRng,
  noise2D: valueNoise2D,
  fbm2D,
  hexToRgb,
  withAlpha,
  mixHex,
  project3D,
});
