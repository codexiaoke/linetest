import { actrig } from './actrig.js';
import { createAudioReactive, dampedOscillator } from './audio-reactive.js';
import { applyPose, exchangeSlot, fitPose, rowOffsets, textLineSlots } from './craft-primitives.js';
import { measureSpring, spring } from './spring.js';
import { easeCubicInOut } from 'd3-ease';
import { morphPath, pathLength, pathPoint, pathPoints } from './path-geometry.js';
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
  DampedOscillatorOptions,
  ExchangeSlotOptions,
  ExchangeSlotState,
  InterpolateOptions,
  Pose2D,
  PreparedAudioEnvelope,
  RowOffsetsOptions,
  SceneAudioReactive,
  SpringConfig,
  SpringOptions,
  SpringPreset,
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
  TextLineSlot,
  TextLineSlotInput,
} from './types.js';
export {
  applyPose,
  createAudioReactive,
  dampedOscillator,
  exchangeSlot,
  fitPose,
  rowOffsets,
  textLineSlots,
};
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

// 先校验全部节点，即使本帧只命中第一段，也要及时暴露后续的非法区间。
function interpolationSegment(
  value: number,
  input: readonly number[],
  output: readonly number[],
  ease: MotionEaseName | readonly MotionEaseName[],
) {
  if (
    input.length < 2 ||
    input.length !== output.length ||
    (typeof ease !== 'string' && ease.length !== input.length - 1)
  ) {
    throw new RangeError('插值需要至少两个等长的输入输出节点，每段对应一个缓动');
  }
  let segment = 0;
  let previous = -Infinity;
  for (const [index, point] of input.entries()) {
    if (!Number.isFinite(point) || point <= previous || !Number.isFinite(output[index])) {
      throw new RangeError('插值节点必须有限且输入严格递增');
    }
    previous = point;
    if (value >= point && index < input.length - 1) segment = index;
  }
  return segment;
}

const interpolate: MotionToolkit['interpolate'] = (value, input, output, options) => {
  const { ease = 'linear', clamp: bounded = true } = options ?? {};
  const segment = interpolationSegment(value, input, output, ease);
  const left = input[segment] ?? 0;
  const right = input[segment + 1] ?? 0;
  const a = output[segment] ?? 0;
  const b = output[segment + 1] ?? 0;
  const u = (value - left) / (right - left);
  if (u <= 0) return bounded ? a : mix(a, b, u);
  if (u >= 1) return bounded ? b : mix(a, b, u);
  return mix(a, b, sampleMotionEase(typeof ease === 'string' ? ease : ease[segment], u));
};

/** 全局冻结的确定性动效工具集，安全暴露给 SVG / HTML / Canvas 2D / Three.js 自定义画面。 */
export const MOTION_TOOLKIT: MotionToolkit = Object.freeze({
  actrig,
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
  spring,
  measureSpring,
  interpolate,
  morphPath,
  pathLength,
  pathPoint,
  pathPoints,
  createRng: createDeterministicRng,
  noise2D: valueNoise2D,
  fbm2D,
  hexToRgb,
  withAlpha,
  mixHex,
  project3D,
  rowOffsets,
  fitPose,
  applyPose,
  exchangeSlot,
  textLineSlots,
  dampedOscillator,
});
