import {
  TICKS_PER_SECOND,
  transitionWindow,
  type RationalFps,
  type TransitionSpec,
} from '@linetest/contracts';
import type {
  FrameElement,
  FrameLayer,
  FrameViewport,
  PreparedClip,
  TransitionOverlay,
} from '../core/frame-types.js';
import { mixBox, relativeBox } from '../core/geometry.js';
import { cameraBox, fromStageBox, stageBox } from '../core/placement.js';
import { frameTick, sourceFrameAt } from './media.js';
import { measureSpring, spring } from '../motion/spring.js';
import { mix, sampleEase } from '../motion/math-sampling.js';
import {
  applyCoarseCutTransition,
  applyMovingBandsTransition,
  applySplitSeamTransition,
  type TransitionFrame,
} from './craft-transitions.js';

export type { TransitionFrame };

const RAW_ENVELOPE_KINDS: ReadonlySet<TransitionSpec['kind']> = new Set([
  'whip_pan',
  'blur_dissolve',
  'light_leak',
  'film_flash',
  'zoom_through',
  'coarse_cut',
  'split_seam',
  'moving_bands',
]);

// 通用弹簧到指定时长会截断约 0.5% 的余程。整屏推移需按自然曲线的实际行程归一。
const gentle = { preset: 'gentle' } as const;
const settleSec = measureSpring(gentle);
const travelAtSettle = spring(settleSec, 0, gentle);

function sampleTransitionProgress(spec: Readonly<TransitionSpec>, elapsed: number): number {
  // 支持显式曲线（smooth/snappy/spring）；省略时胶片光效/模糊/穿屏用原包络，原有转场沿用平滑进度。
  if (spec.easing === 'snappy') return sampleEase('snappy', elapsed);
  if (spec.easing === 'smooth') return sampleEase('smooth', elapsed);
  if (spec.easing === 'spring') {
    // 时间映射在起点斜率为 1、终点为 0，保留起步速度并让末段连续减速。
    const time = elapsed + elapsed ** 2 * (1 - elapsed);
    return spring(time * settleSec, 0, gentle) / travelAtSettle;
  }
  return RAW_ENVELOPE_KINDS.has(spec.kind) ? elapsed : sampleEase('smooth', elapsed);
}

/** 只从绝对刻度计算进度，跳帧和顺播共用同一条缓动曲线。 */
export function transitionAt(
  spec: Readonly<TransitionSpec>,
  from: PreparedClip | undefined,
  to: PreparedClip | undefined,
  { tick, fps }: { tick: number; fps: RationalFps },
): TransitionFrame | undefined {
  if (!from || !to) return;
  const window = transitionWindow(spec, from.timing, to.timing, fps);
  if (!window || tick < window.startTick || tick >= window.endTick) return;
  const { startTick, endTick } = window;
  // 半开窗口按绝对帧边界定位弹簧终点，单帧窗口直接显示后镜。曝光与画面共用时间映射。
  const finish =
    spec.easing === 'spring' ? frameTick(sourceFrameAt(endTick - 1, fps), fps) : endTick;
  const at = (dt: number) => {
    const elapsed = finish <= startTick ? 1 : (tick + dt - startTick) / (finish - startTick);
    return sampleTransitionProgress(spec, Math.max(0, Math.min(1, elapsed)));
  };
  const progress = at(0);
  const half = (TICKS_PER_SECOND * fps.denominator) / (4 * fps.numerator);
  const exposureTravel = tick >= finish ? 0 : Math.abs(at(half) - at(-half));
  return { spec, from, to, progress, exposureTravel };
}

function matchElements(from: FrameElement[], to: FrameElement[]) {
  const available = new Set(to);
  const paired = new Map<FrameElement, FrameElement>();
  // 显式跨镜头身份优先，剩下的才按本地语义 ID 配对；每个目标只消费一次。
  for (const key of ['morphId', 'id'] as const) {
    for (const a of from) {
      if (paired.has(a) || a[key] === undefined) continue;
      const b = to.find((e) => available.has(e) && e[key] === a[key]);
      if (b) {
        available.delete(b);
        paired.set(a, b);
      }
    }
  }
  return paired;
}

// 将最终画布上的同一目标框反投影到各镜头，以免去镜的推近或旋转被叠算一次。
function placeMorph(
  element: FrameElement,
  layer: FrameLayer,
  box: FrameElement['box'],
  degrees: number,
): void {
  const original = element.box;
  element.box = fromStageBox(box, layer);
  element.morph = { stageBox: box, rotationDegrees: degrees - layer.rotationDegrees };
  // 依附元素的圈注与遮挡应跟随变形后的框；图层级特效仍留在原画面位置。
  for (const [i, e] of layer.effects.entries()) {
    if (e.targetElementId !== element.id || !('box' in e)) continue;
    const preceding = layer.effects.slice(0, i);
    const before = cameraBox(original, preceding);
    const after = cameraBox(element.box, preceding);
    e.box = relativeBox(after, {
      x: (e.box.x - before.x) / before.width,
      y: (e.box.y - before.y) / before.height,
      width: e.box.width / before.width,
      height: e.box.height / before.height,
    });
  }
}

function applyDissolveTransition(
  t: TransitionFrame,
  from: FrameLayer,
  to: FrameLayer,
  view: FrameViewport,
): TransitionOverlay | undefined {
  const clampedP = Math.max(0, Math.min(1, t.progress));
  from.opacity *= 1 - clampedP;
  to.opacity *= clampedP;
  if (t.spec.kind === 'light_leak') {
    return {
      kind: 'light_leak',
      color: '#ff9642',
      opacity: 0.88 * Math.sin(Math.PI * clampedP),
      progress: clampedP,
    };
  }
  if (t.spec.kind === 'blur_dissolve') {
    const radius = Math.min(view.widthPx, view.heightPx) * 0.018;
    from.transitionBlur = { x: radius * clampedP, y: radius * clampedP };
    to.transitionBlur = { x: radius * (1 - clampedP), y: radius * (1 - clampedP) };
    to.transitionScale *= mix(1.03, 1, clampedP);
  }
  return undefined;
}

// 弹簧本身已给出位移，避免再套四次缓动改变起步速度。其他曲线保留原来的加速掠过效果。
function cinematicTravel({ progress: p, spec }: TransitionFrame): number {
  if (spec.easing === 'spring') return p;
  return p < 0.5 ? 8 * p ** 4 : 1 - 8 * (1 - p) ** 4;
}

function applySlideLikeTransition(
  t: TransitionFrame,
  from: FrameLayer,
  to: FrameLayer,
  view: FrameViewport,
): void {
  const p = t.progress;
  const direction = t.spec.direction ?? 'left';
  const horizontal = direction === 'left' || direction === 'right';
  const offset = horizontal ? 'offsetX' : 'offsetY';
  const distance =
    (horizontal ? view.widthPx : view.heightPx) *
    (direction === 'left' || direction === 'up' ? -1 : 1);
  let travel = p;
  if (t.spec.kind === 'whip_pan') {
    // 模糊轴跟随运动方向，只在中段掠过时增强。
    travel = cinematicTravel(t);
    const peak = Math.sin(Math.PI * p) ** 2;
    const radius = Math.round(Math.min(view.widthPx, view.heightPx) * 0.028 * peak);
    for (const layer of [from, to]) {
      layer.transitionBlur = horizontal ? { x: radius, y: 0 } : { x: 0, y: radius };
      layer.transitionScale *= 1 + 0.03 * peak;
    }
  }
  if (t.spec.kind !== 'slide') from[offset] = travel * distance;
  to[offset] = (travel - 1) * distance;
}

function applyZoomThroughTransition(
  t: TransitionFrame,
  from: FrameLayer,
  to: FrameLayer,
  view: FrameViewport,
): void {
  const p = t.progress;
  // 两镜共用位移进度，中段伴随柔焦掩盖接缝。
  const travel = cinematicTravel(t);
  const peak = Math.sin(Math.PI * p) ** 2;
  const radius = Math.round(Math.min(view.widthPx, view.heightPx) * 0.014 * peak);
  const reverse = t.spec.direction === 'down' || t.spec.direction === 'right';
  from.transitionScale *= mix(1, reverse ? 0.84 : 1.24, travel);
  to.transitionScale *= mix(reverse ? 1.22 : 0.84, 1, travel);
  from.opacity *= 1 - travel;
  to.opacity *= travel;
  if (radius > 0) {
    from.transitionBlur = { x: radius, y: radius };
    to.transitionBlur = { x: radius, y: radius };
  }
}

function applyWipeTransition(t: TransitionFrame, to: FrameLayer, view: FrameViewport): void {
  const clampedP = Math.max(0, Math.min(1, t.progress));
  const direction = t.spec.direction ?? 'right';
  const horizontal = direction === 'left' || direction === 'right';
  to.wipe = clampedP;
  to.wipeRect = {
    x: direction === 'left' ? view.widthPx * (1 - clampedP) : 0,
    y: direction === 'up' ? view.heightPx * (1 - clampedP) : 0,
    width: horizontal ? view.widthPx * clampedP : view.widthPx,
    height: horizontal ? view.heightPx : view.heightPx * clampedP,
  };
}

function applyFlashOrDipTransition(
  t: TransitionFrame,
  from: FrameLayer,
  to: FrameLayer,
): TransitionOverlay {
  const p = t.progress;
  if (t.spec.kind === 'film_flash') {
    // 以实际转场时长的 35% 为快门切点，切换底图时高光最亮，之后逐渐回落。
    const peakAt = 0.35;
    const pulse = p < peakAt ? p / peakAt : (1 - p) / (1 - peakAt);
    const visible = p < peakAt ? from : to;
    const hidden = p < peakAt ? to : from;
    hidden.opacity = 0;
    visible.transitionScale *= mix(1, 1.04, pulse);
    return { kind: 'film_flash', color: '#fff7e8', opacity: 0.92 * pulse, progress: p };
  }
  // 半程处遮罩完全不透明，此时切换底下的镜头。
  if (p < 0.5) to.opacity = 0;
  else from.opacity = 0;
  return {
    color: t.spec.kind === 'dip_black' ? '#000000' : '#ffffff',
    opacity: 1 - Math.abs(2 * p - 1),
  };
}

function applySemanticMorph(p: number, from: FrameLayer, to: FrameLayer): void {
  for (const [a, b] of matchElements(from.elements, to.elements)) {
    const box = mixBox(stageBox(a.box, from), stageBox(b.box, to), p);
    const degrees = mix(from.rotationDegrees, to.rotationDegrees, p);
    placeMorph(a, from, box, degrees);
    placeMorph(b, to, box, degrees);
  }
  from.opacity *= 1 - p;
  to.opacity *= p;
}

type TransitionHandler = (
  t: TransitionFrame,
  from: FrameLayer,
  to: FrameLayer,
  view: FrameViewport,
) => TransitionOverlay | undefined;

const TRANSITION_HANDLERS: Readonly<
  Record<Exclude<TransitionSpec['kind'], 'cut'>, TransitionHandler>
> = {
  light_leak: applyDissolveTransition,
  blur_dissolve: applyDissolveTransition,
  fade: applyDissolveTransition,
  whip_pan: (t, from, to, view) => {
    applySlideLikeTransition(t, from, to, view);
    return undefined;
  },
  push: (t, from, to, view) => {
    applySlideLikeTransition(t, from, to, view);
    return undefined;
  },
  slide: (t, from, to, view) => {
    applySlideLikeTransition(t, from, to, view);
    return undefined;
  },
  wipe: (t, _from, to, view) => {
    applyWipeTransition(t, to, view);
    return undefined;
  },
  zoom_dissolve: (t, from, to) => {
    from.transitionScale *= mix(1, 1.08, t.progress);
    to.transitionScale *= mix(1.06, 1, t.progress);
    from.opacity *= 1 - t.progress;
    to.opacity *= t.progress;
    return undefined;
  },
  zoom_through: (t, from, to, view) => {
    applyZoomThroughTransition(t, from, to, view);
    return undefined;
  },
  film_flash: (t, from, to) => applyFlashOrDipTransition(t, from, to),
  dip_black: (t, from, to) => applyFlashOrDipTransition(t, from, to),
  dip_white: (t, from, to) => applyFlashOrDipTransition(t, from, to),
  semantic_morph: (t, from, to) => {
    applySemanticMorph(t.progress, from, to);
    return undefined;
  },
  coarse_cut: (t, from, to, view) => {
    applyCoarseCutTransition(t, from, to, view);
    return undefined;
  },
  split_seam: (t, from, to, view) => {
    applySplitSeamTransition(t, from, to, view);
    return undefined;
  },
  moving_bands: (t, from, to, view) => {
    applyMovingBandsTransition(t, from, to, view);
    return undefined;
  },
};

/** 顺接的两个端点只显示一镜，防止宽于画布的滑入层或半透明后镜露出另一镜。 */
export function applyTransition(
  t: TransitionFrame,
  from: FrameLayer,
  to: FrameLayer,
  view: FrameViewport,
): TransitionOverlay | undefined {
  for (const layer of [from, to]) {
    if (layer.transitionId) (layer.precedingTransitionIds ??= []).push(layer.transitionId);
    layer.transitionId = t.spec.id;
  }
  if (t.spec.kind === 'cut') return undefined;
  // 落定后直接保留后镜原始状态，避免残留裁剪、形变或光效，也覆盖两镜重叠的窗口。
  if (t.spec.easing === 'spring' && t.progress === 1) {
    from.opacity = 0;
    return undefined;
  }
  const overlay = TRANSITION_HANDLERS[t.spec.kind](t, from, to, view);
  if (t.from.timing.range.endTick === t.to.timing.range.startTick) {
    if (t.progress === 0) to.opacity = 0;
    if (t.progress === 1) from.opacity = 0;
  }
  return overlay;
}

/** 用同方差高斯近似均匀曝光，限制标准差，避免大幅推移时淹没字形。
 * 甩镜和穿屏已有自身柔焦包络，不再对它们叠一遍时间采样。 */
export function exposeTransition(
  t: TransitionFrame,
  from: FrameLayer,
  to: FrameLayer,
  view: FrameViewport,
) {
  if (t.spec.kind === 'whip_pan' || t.spec.kind === 'zoom_through') return true;
  if (t.spec.kind !== 'push' && t.spec.kind !== 'slide') return false;
  const horizontal = t.spec.direction !== 'up' && t.spec.direction !== 'down';
  const travel = t.exposureTravel * (horizontal ? view.widthPx : view.heightPx);
  if (travel < 1.5) return true;
  const sigma = Math.min(3, travel / Math.sqrt(12));
  to.transitionBlur = horizontal ? { x: sigma, y: 0 } : { x: 0, y: sigma };
  if (t.spec.kind === 'push') from.transitionBlur = to.transitionBlur;
  return true;
}
