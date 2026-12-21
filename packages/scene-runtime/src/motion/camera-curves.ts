import {
  easeBackOut,
  easeCubicInOut,
  easeCubicOut,
  easeElasticOut,
  easeExpInOut,
  easeExpOut,
  easeLinear,
  easePolyInOut,
  easePolyOut,
} from 'd3-ease';
import { clamp, mix, sampleSpring } from './math-sampling.js';
import type {
  Camera2DKeyframe,
  Camera2DState,
  CameraKeyframe,
  CameraPosition,
  CameraTilt,
  MotionEaseName,
  PointerState,
  PointerStep,
  ScalarKeyframe,
  SpotlightDimOptions,
  SpringPopOptions,
  SquashStretchOptions,
  SquashStretchState,
  StaggerTimeArgs,
} from './types.js';

const easeQuartOut = easePolyOut.exponent(4);
const easeQuartInOut = easePolyInOut.exponent(4);

/** 冻结的缓动曲线查找表，供所有动效采样器共用。 */
export const MOTION_EASE_TABLE: Readonly<Record<MotionEaseName, (t: number) => number>> =
  Object.freeze({
    linear: easeLinear,
    snappy: easeCubicOut,
    smooth: easeCubicInOut,
    easeOutCubic: easeCubicOut,
    easeInOutCubic: easeCubicInOut,
    easeOutQuart: easeQuartOut,
    easeInOutQuart: easeQuartInOut,
    easeOutExpo: easeExpOut,
    easeInOutExpo: easeExpInOut,
    easeOutBack: easeBackOut.overshoot(1.5),
    easeOutElastic: easeElasticOut.amplitude(1).period(0.35),
  });

/** 按缓动名在闭区间 [0, 1] 上采样缓动值。 */
export function sampleMotionEase(name: MotionEaseName | undefined, progress: number): number {
  const fn =
    name && Object.hasOwn(MOTION_EASE_TABLE, name) ? MOTION_EASE_TABLE[name] : easeCubicOut;
  return fn(clamp(progress));
}

/** 多段标量关键帧确定性插值器，按秒数在相邻关键帧间平滑过渡。 */
export function sampleKeyframes(timeSec: number, frames: readonly ScalarKeyframe[]): number {
  const first = frames[0];
  const last = frames[frames.length - 1];
  if (!first || !last) return 0;
  if (frames.length === 1 || timeSec <= first.at) return first.value;
  if (timeSec >= last.at) return last.value;
  for (let i = 0; i < frames.length - 1; i++) {
    const a = frames[i];
    const b = frames[i + 1];
    if (a && b && timeSec >= a.at && timeSec <= b.at) {
      const span = b.at - a.at;
      const u = span <= 0 ? 1 : (timeSec - a.at) / span;
      return mix(a.value, b.value, sampleMotionEase(b.ease ?? 'easeInOutCubic', u));
    }
  }
  return last.value;
}

function makeCamera2DState(x: number, y: number, zoom: number, rotate: number): Camera2DState {
  return {
    x,
    y,
    zoom,
    rotate,
    apply(ctx, width, height) {
      ctx.translate(width * 0.5, height * 0.5);
      if (rotate !== 0) ctx.rotate(rotate);
      ctx.scale(zoom, zoom);
      ctx.translate(-width * x, -height * y);
    },
  };
}

function normalizeCamera2DKeyframe(k: Camera2DKeyframe) {
  return {
    at: k.at,
    x: k.x ?? 0.5,
    y: k.y ?? 0.5,
    zoom: Math.max(0.1, k.zoom ?? 1),
    rotate: k.rotate ?? 0,
    ease: k.ease ?? ('easeInOutCubic' as MotionEaseName),
  };
}

/** 采样 2D 连续虚拟相机运镜状态，支持平滑平移、推拉缩放与轻微倾斜，避免多幕硬切翻页感。 */
export function sampleCamera2D(
  timeSec: number,
  frames: readonly Camera2DKeyframe[],
): Camera2DState {
  const firstRaw = frames[0];
  const lastRaw = frames[frames.length - 1];
  if (!firstRaw || !lastRaw) return makeCamera2DState(0.5, 0.5, 1, 0);
  const first = normalizeCamera2DKeyframe(firstRaw);
  if (frames.length === 1 || timeSec <= first.at) {
    return makeCamera2DState(first.x, first.y, first.zoom, first.rotate);
  }
  const last = normalizeCamera2DKeyframe(lastRaw);
  if (timeSec >= last.at) {
    return makeCamera2DState(last.x, last.y, last.zoom, last.rotate);
  }
  for (let i = 0; i < frames.length - 1; i++) {
    const rawA = frames[i];
    const rawB = frames[i + 1];
    if (!rawA || !rawB) continue;
    const a = normalizeCamera2DKeyframe(rawA);
    const b = normalizeCamera2DKeyframe(rawB);
    if (timeSec >= a.at && timeSec <= b.at) {
      const span = b.at - a.at;
      const u = span <= 0 ? 1 : (timeSec - a.at) / span;
      const e = sampleMotionEase(b.ease, u);
      return makeCamera2DState(
        mix(a.x, b.x, e),
        mix(a.y, b.y, e),
        mix(a.zoom, b.zoom, e),
        mix(a.rotate, b.rotate, e),
      );
    }
  }
  return makeCamera2DState(last.x, last.y, last.zoom, last.rotate);
}

/** 直接镜头和关键帧共用角度边界。零角度省略 tilt，保留旧场景的返回结构和序列化结果。 */
export function cameraTilt({ pitch, yaw, roll }: CameraTilt = {}) {
  const angle = (value = 0) => (Number.isFinite(value) ? clamp(value, -30, 30) : 0);
  const tilt = { pitch: angle(pitch), yaw: angle(yaw), roll: angle(roll) };
  return tilt.pitch || tilt.yaw || tilt.roll ? { tilt } : {};
}

function keyframeTilt(key: CameraKeyframe, previous?: CameraTilt) {
  return cameraTilt({
    pitch: key.pitch ?? previous?.pitch ?? 0,
    yaw: key.yaw ?? previous?.yaw ?? 0,
    roll: key.roll ?? previous?.roll ?? 0,
  });
}

function mixTilt(a: CameraTilt | undefined, b: CameraTilt | undefined, t: number) {
  const axis = (name: keyof CameraTilt) => mix(a?.[name] ?? 0, b?.[name] ?? 0, t);
  return cameraTilt({ pitch: axis('pitch'), yaw: axis('yaw'), roll: axis('roll') });
}

/** 从头解析稀疏关键帧，不保留上次播放位置。首尾之外保持端点，弹性缓动也不能越界。 */
export function cameraSequence(
  timeSec: number,
  keyframes: readonly CameraKeyframe[],
): CameraPosition {
  let previous: CameraPosition = { x: 0.5, y: 0.5, zoom: 1 };
  let previousAt: number | undefined;
  for (const key of keyframes) {
    const next = {
      x: clamp(key.x ?? previous.x),
      y: clamp(key.y ?? previous.y),
      zoom: Math.max(1, key.zoom ?? previous.zoom),
      ...keyframeTilt(key, previous.tilt),
    };
    if (timeSec < key.at) {
      if (previousAt === undefined) return next;
      const t = sampleMotionEase(
        key.ease ?? 'easeInOutCubic',
        (timeSec - previousAt) / (key.at - previousAt),
      );
      return {
        x: clamp(mix(previous.x, next.x, t)),
        y: clamp(mix(previous.y, next.y, t)),
        zoom: Math.max(1, mix(previous.zoom, next.zoom, t)),
        ...mixTilt(previous.tilt, next.tilt, t),
      };
    }
    previous = next;
    previousAt = key.at;
  }
  return previous;
}

/** 起点前为零，之后直接采样经过的毫秒数，保留超过 1 的回弹。 */
export function springPop(
  timeSec: number,
  startSec: number,
  { stiffness = 360, damping = 22, mass = 1 }: SpringPopOptions = {},
): number {
  if (timeSec <= startSec) return 0;
  return sampleSpring((timeSec - startSec) * 1000, { stiffness, damping, mass });
}

/** 区间外保持原亮度，区间内对称淡变。短区间压缩两侧淡变，保证中点能完全压暗。 */
export function spotlightDim(
  timeSec: number,
  startSec: number,
  endSec: number,
  { dimOpacity = 0.22, fadeSec = 0.25 }: SpotlightDimOptions = {},
): number {
  if (endSec <= startSec || timeSec < startSec || timeSec > endSec) return 1;
  const fade = Math.min(fadeSec, (endSec - startSec) / 2);
  const distance = Math.min(timeSec - startSec, endSec - timeSec);
  const dim = clamp(dimOpacity);
  if (distance >= fade) return dim;
  return mix(1, dim, easeCubicInOut(distance / fade));
}

function staggerProgress(progress: number, index: number, count: number, span: number): number {
  if (count <= 1) return clamp(progress / Math.max(0.01, span));
  const safeSpan = clamp(span, 0.05, 1);
  const start = (index / (count - 1)) * (1 - safeSpan);
  return clamp((progress - start) / safeSpan);
}

/** 旧画面按整体进度与元素总数错峰，保留三、四参数调用。 */
export function stagger(progress: number, index: number, count: number, span?: number): number;
/** 按秒错峰，第零项从 startSec 开始。即使用回弹曲线，返回值仍限制在 [0, 1]。 */
export function stagger(...args: StaggerTimeArgs): number;
export function stagger(
  ...args: [
    index: number,
    timeSec: number,
    startSec: number,
    stepSec?: number,
    durationSec?: number,
    ease?: MotionEaseName,
  ]
): number {
  const [index, timeSec, startSec, stepSec = 0.45, durationSec, ease = 'easeOutCubic'] = args;
  if (durationSec === undefined) return staggerProgress(index, timeSec, startSec, stepSec);
  const start = startSec + index * stepSec;
  if (durationSec <= 0) return Number(timeSec >= start);
  return clamp(sampleMotionEase(ease, (timeSec - start) / durationSec));
}

/** 采样迪士尼式弹性挤压拉伸曲线，适合角色从地面弹起、贴纸落地回弹与按钮按压。 */
export function sampleSquashStretch(
  timeSec: number,
  startSec: number,
  options: SquashStretchOptions = {},
): SquashStretchState {
  const { durationSec = 0.65, squashX = 1.42, squashY = 0.42, jumpHeight = 0.12 } = options;
  const dt = timeSec - startSec;
  if (dt <= 0) return { scaleX: squashX, scaleY: squashY, offsetY: 0 };
  const u = clamp(dt / Math.max(0.05, durationSec));
  // 前 22% 蓄力扁平 -> 中段纵伸腾空 -> 后段阻尼回弹收敛至 (1, 1)。
  if (u < 0.22) {
    const p = u / 0.22;
    return {
      scaleX: mix(squashX, squashX * 1.08, Math.sin(p * Math.PI)),
      scaleY: mix(squashY, squashY * 0.88, Math.sin(p * Math.PI)),
      offsetY: 0,
    };
  }
  const rest = (u - 0.22) / 0.78;
  const decay = Math.exp(-rest * 5.2);
  const osc = Math.sin(rest * Math.PI * 2.6);
  const scaleY = 1 + decay * osc * 0.34;
  const scaleX = 1 / Math.max(0.55, scaleY);
  const arc = rest < 0.55 ? Math.sin((rest / 0.55) * Math.PI) : 0;
  return { scaleX, scaleY, offsetY: -arc * jumpHeight };
}

function samplePointerPosition(
  timeSec: number,
  steps: readonly PointerStep[],
  first: PointerStep,
  last: PointerStep,
): { readonly x: number; readonly y: number } {
  if (timeSec >= last.at) return { x: last.x, y: last.y };
  for (let i = 0; i < steps.length - 1; i++) {
    const a = steps[i];
    const b = steps[i + 1];
    if (!a || !b || timeSec < a.at || timeSec > b.at) continue;
    const span = b.at - a.at;
    const u = span <= 0 ? 1 : (timeSec - a.at) / span;
    const e = sampleMotionEase(b.ease ?? 'easeInOutCubic', u);
    return { x: mix(a.x, b.x, e), y: mix(a.y, b.y, e) };
  }
  return { x: first.x, y: first.y };
}

function samplePointerFeedback(
  timeSec: number,
  steps: readonly PointerStep[],
): { readonly pressing: number; readonly clickRipple: number } {
  // 检索最近一次已触发的点击点，生成 0.14s 按压回弹与 0.42s 涟漪波纹。
  let pressing = 0;
  let clickRipple = 0;
  for (const step of steps) {
    if (!step.click) continue;
    const dt = timeSec - step.at;
    if (dt < 0 || dt > 0.42) continue;
    if (dt <= 0.14) pressing = Math.max(pressing, Math.sin((dt / 0.14) * Math.PI));
    clickRipple = Math.max(clickRipple, dt / 0.42);
  }
  return { pressing, clickRipple };
}

/** 采样确定性鼠标光标轨迹与点击波纹状态，用于软件界面演示中的真实交互演出。 */
export function samplePointerPath(timeSec: number, steps: readonly PointerStep[]): PointerState {
  const first = steps[0];
  const last = steps[steps.length - 1];
  if (!first || !last) {
    return { x: 0.5, y: 0.5, visible: false, pressing: 0, clickRipple: 0 };
  }
  if (timeSec < first.at) {
    return { x: first.x, y: first.y, visible: false, pressing: 0, clickRipple: 0 };
  }
  const { x, y } = samplePointerPosition(timeSec, steps, first, last);
  const { pressing, clickRipple } = samplePointerFeedback(timeSec, steps);
  return { x, y, visible: true, pressing, clickRipple };
}
