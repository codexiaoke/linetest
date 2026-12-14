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
import { clamp, hashStableSeed, mix, sampleSpring } from './math-sampling.js';

/** 确定性缓动曲线名称，均在闭区间 [0, 1] 上按纯函数采样。 */
export type MotionEaseName =
  | 'linear'
  | 'snappy'
  | 'smooth'
  | 'easeOutCubic'
  | 'easeInOutCubic'
  | 'easeOutQuart'
  | 'easeInOutQuart'
  | 'easeOutExpo'
  | 'easeInOutExpo'
  | 'easeOutBack'
  | 'easeOutElastic';

const easeQuartOut = easePolyOut.exponent(4);
const easeQuartInOut = easePolyInOut.exponent(4);

const EASE_TABLE: Readonly<Record<MotionEaseName, (t: number) => number>> = Object.freeze({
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

/** 确定性伪随机数生成器，用于替代 Math.random()，相同种子在任意帧与平台产出一致序列。 */
export interface DeterministicRng {
  /** 返回 [0, 1) 均匀分布浮点数。 */
  next(): number;
  /** 返回 [min, max) 区间浮点数。 */
  range(min: number, max: number): number;
  /** 返回 [min, max] 闭区间整数。 */
  int(min: number, max: number): number;
  /** 从非空数组中确定性地选取一项。 */
  pick<T>(items: readonly T[]): T;
  /** 基于 Box-Muller 变换的确定性标准正态分布采样（均值 0，方差 1）。 */
  gaussian(): number;
}

/** 创建基于 Mulberry32 的确定性伪随机数生成器，仅依赖显式种子。 */
export function createDeterministicRng(seedInput: string | number): DeterministicRng {
  let state =
    typeof seedInput === 'number'
      ? Math.imul((seedInput | 0) ^ 0x9e3779b9, 0x85ebca6b) >>> 0 || 1
      : hashStableSeed(seedInput);

  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  return Object.freeze({
    next,
    range(min: number, max: number) {
      return min + (max - min) * next();
    },
    int(min: number, max: number) {
      const lo = Math.ceil(min);
      const hi = Math.floor(max);
      if (hi <= lo) return lo;
      return lo + Math.floor(next() * (hi - lo + 1));
    },
    pick<T>(items: readonly T[]): T {
      if (items.length === 0) throw new RangeError('pick 至少需要一个候选元素');
      return items[Math.floor(next() * items.length)] as T;
    },
    gaussian() {
      const u1 = Math.max(1e-7, next());
      const u2 = next();
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    },
  });
}

function hash2D(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (((h ^ (h >>> 16)) >>> 0) / 4294967295) * 2 - 1;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** 二维确定性平滑值噪声，返回值域 [-1, 1]，适合地形网格、粒子扰动与镜头微动。 */
export function valueNoise2D(x: number, y: number, seed = 1): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fade(fx);
  const v = fade(fy);
  const a = hash2D(ix, iy, seed);
  const b = hash2D(ix + 1, iy, seed);
  const c = hash2D(ix, iy + 1, seed);
  const d = hash2D(ix + 1, iy + 1, seed);
  return mix(mix(a, b, u), mix(c, d, u), v);
}

/** 二维分形布朗运动噪声（FBM），返回值域近似 [-1, 1]。 */
export function fbm2D(x: number, y: number, octaves = 4, seed = 1): number {
  const count = Math.max(1, Math.min(8, Math.floor(octaves)));
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < count; i++) {
    sum += valueNoise2D(x * freq, y * freq, seed + i * 31) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return norm > 0 ? sum / norm : 0;
}

/** 解析 #rgb / #rrggbb / #rrggbbaa 十六进制颜色为 0..255 RGB 分量。 */
export function hexToRgb(hex: string): {
  readonly r: number;
  readonly g: number;
  readonly b: number;
} {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    const c0 = clean.charAt(0);
    const c1 = clean.charAt(1);
    const c2 = clean.charAt(2);
    const r = Number.parseInt(c0 + c0, 16);
    const g = Number.parseInt(c1 + c1, 16);
    const b = Number.parseInt(c2 + c2, 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return { r, g, b };
  }
  if (clean.length >= 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) return { r, g, b };
  }
  return { r: 255, g: 255, b: 255 };
}

/** 为十六进制颜色附加透明度并返回标准 rgba(...) 字符串。 */
export function withAlpha(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha)})`;
}

/** 在两个十六进制颜色之间线性插值，返回 #rrggbb。 */
export function mixHex(hexA: string, hexB: string, t: number): string {
  const p = clamp(t);
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const toByte = (v: number) =>
    Math.round(clamp(v, 0, 255))
      .toString(16)
      .padStart(2, '0');
  return `#${toByte(mix(a.r, b.r, p))}${toByte(mix(a.g, b.g, p))}${toByte(mix(a.b, b.b, p))}`;
}

/** 轻量级 3D 透视投影配置，供纯 SVG / Canvas 2D 画面绘制 3D 线框与点阵。 */
export interface Project3DOptions {
  readonly fov?: number;
  readonly distance?: number;
  readonly cx?: number;
  readonly cy?: number;
  readonly rotX?: number;
  readonly rotY?: number;
  readonly rotZ?: number;
}

/** 将三维点按欧拉角旋转后投影到二维屏幕坐标。 */
export function project3D(
  x: number,
  y: number,
  z: number,
  options: Project3DOptions = {},
): { readonly x: number; readonly y: number; readonly scale: number; readonly depth: number } {
  const { fov = 600, distance = 5, cx = 0, cy = 0, rotX = 0, rotY = 0, rotZ = 0 } = options;
  // 绕 Y -> X -> Z 依次旋转。
  const cyR = Math.cos(rotY);
  const syR = Math.sin(rotY);
  const x1 = x * cyR - z * syR;
  const z1 = x * syR + z * cyR;

  const cxR = Math.cos(rotX);
  const sxR = Math.sin(rotX);
  const y2 = y * cxR - z1 * sxR;
  const z2 = y * sxR + z1 * cxR;

  const czR = Math.cos(rotZ);
  const szR = Math.sin(rotZ);
  const x3 = x1 * czR - y2 * szR;
  const y3 = x1 * szR + y2 * czR;

  const depth = Math.max(0.05, distance + z2);
  const scale = fov / depth;
  return { x: cx + x3 * scale, y: cy - y3 * scale, scale, depth };
}

/** 标量关键帧节点：按绝对秒数 `at` 定义目标值及进入本段的缓动曲线。 */
export interface ScalarKeyframe {
  readonly at: number;
  readonly value: number;
  readonly ease?: MotionEaseName;
}

/** 2D 虚拟相机关键帧：以画幅归一化焦点 `(x, y)`、缩放倍率 `zoom` 与旋转角 `rotate`（弧度）驱动连续运镜。 */
export interface Camera2DKeyframe {
  readonly at: number;
  readonly x?: number;
  readonly y?: number;
  readonly zoom?: number;
  readonly rotate?: number;
  readonly ease?: MotionEaseName;
}

/** 当前帧采样的 2D 虚拟相机状态，附带直接应用到 Canvas 2D 上下文的变换方法。 */
export interface Camera2DState {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
  readonly rotate: number;
  /** 将当前虚拟相机视口应用到 Canvas 2D 上下文（调用方需自行配对 save / restore）。 */
  apply(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    width: number,
    height: number,
  ): void;
}

/** 光标路径关键帧：按秒数描述归一化屏幕坐标与点击触发点。 */
export interface PointerStep {
  readonly at: number;
  readonly x: number;
  readonly y: number;
  readonly click?: boolean;
  readonly ease?: MotionEaseName;
}

/** 当前帧采样的光标位置与点击反馈状态。 */
export interface PointerState {
  readonly x: number;
  readonly y: number;
  readonly visible: boolean;
  /** 点击瞬间按下深度 [0, 1]，用于光标微缩按压反馈。 */
  readonly pressing: number;
  /** 点击扩散波纹进度 [0, 1]，0 表示当前无波纹。 */
  readonly clickRipple: number;
}

/** 挤压拉伸（Squash & Stretch）物理采样结果，保持视觉体积近似守恒。 */
export interface SquashStretchState {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly offsetY: number;
}

function sampleEase(name: MotionEaseName | undefined, progress: number): number {
  const fn = name && Object.hasOwn(EASE_TABLE, name) ? EASE_TABLE[name] : easeCubicOut;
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
      return mix(a.value, b.value, sampleEase(b.ease ?? 'easeInOutCubic', u));
    }
  }
  return last.value;
}

/** 采样 2D 连续虚拟相机运镜状态，支持平滑平移、推拉缩放与轻微倾斜，避免多幕硬切翻页感。 */
export function sampleCamera2D(
  timeSec: number,
  frames: readonly Camera2DKeyframe[],
): Camera2DState {
  const makeState = (x: number, y: number, zoom: number, rotate: number): Camera2DState => ({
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
  });
  const firstRaw = frames[0];
  const lastRaw = frames[frames.length - 1];
  if (!firstRaw || !lastRaw) return makeState(0.5, 0.5, 1, 0);
  const norm = (k: Camera2DKeyframe) => ({
    at: k.at,
    x: k.x ?? 0.5,
    y: k.y ?? 0.5,
    zoom: Math.max(0.1, k.zoom ?? 1),
    rotate: k.rotate ?? 0,
    ease: k.ease ?? 'easeInOutCubic',
  });
  const first = norm(firstRaw);
  if (frames.length === 1 || timeSec <= first.at) {
    return makeState(first.x, first.y, first.zoom, first.rotate);
  }
  const last = norm(lastRaw);
  if (timeSec >= last.at) {
    return makeState(last.x, last.y, last.zoom, last.rotate);
  }
  for (let i = 0; i < frames.length - 1; i++) {
    const rawA = frames[i];
    const rawB = frames[i + 1];
    if (!rawA || !rawB) continue;
    const a = norm(rawA);
    const b = norm(rawB);
    if (timeSec >= a.at && timeSec <= b.at) {
      const span = b.at - a.at;
      const u = span <= 0 ? 1 : (timeSec - a.at) / span;
      const e = sampleEase(b.ease, u);
      return makeState(
        mix(a.x, b.x, e),
        mix(a.y, b.y, e),
        mix(a.zoom, b.zoom, e),
        mix(a.rotate, b.rotate, e),
      );
    }
  }
  return makeState(last.x, last.y, last.zoom, last.rotate);
}

/** 坐标镜头按秒升序排列。省略的轴沿用上一帧，ease 控制进入这一帧的曲线。 */
export type CameraKeyframe = Omit<Camera2DKeyframe, 'rotate'>;

/** 可直接交给 HTML 镜头的归一化焦点和倍率。 */
export type CameraPosition = Pick<Camera2DState, 'x' | 'y' | 'zoom'>;

/** 从头解析稀疏关键帧，不保留上次播放位置。首尾之外保持端点，弹性缓动也不能越界。 */
export function cameraSequence(
  timeSec: number,
  keyframes: readonly CameraKeyframe[],
): CameraPosition {
  let previous = { x: 0.5, y: 0.5, zoom: 1 };
  let previousAt: number | undefined;
  for (const key of keyframes) {
    const next = {
      x: clamp(key.x ?? previous.x),
      y: clamp(key.y ?? previous.y),
      zoom: Math.max(1, key.zoom ?? previous.zoom),
    };
    if (timeSec < key.at) {
      if (previousAt === undefined) return next;
      const t = sampleEase(
        key.ease ?? 'easeInOutCubic',
        (timeSec - previousAt) / (key.at - previousAt),
      );
      return {
        x: clamp(mix(previous.x, next.x, t)),
        y: clamp(mix(previous.y, next.y, t)),
        zoom: Math.max(1, mix(previous.zoom, next.zoom, t)),
      };
    }
    previous = next;
    previousAt = key.at;
  }
  return previous;
}

/** 弹入的弹簧刚度、阻尼和质量。 */
export interface SpringPopOptions {
  readonly stiffness?: number;
  readonly damping?: number;
  readonly mass?: number;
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

/** 非焦点元素的不透明度下限及单侧淡变秒数。 */
export interface SpotlightDimOptions {
  readonly dimOpacity?: number;
  readonly fadeSec?: number;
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

/** 旧画面按整体进度与元素总数错峰，保留三、四参数调用。 */
export function stagger(progress: number, index: number, count: number, span?: number): number;
/** 按秒错峰，第零项从 startSec 开始。即使用回弹曲线，返回值仍限制在 [0, 1]。 */
export function stagger(
  index: number,
  timeSec: number,
  startSec: number,
  stepSec: number,
  durationSec: number,
  ease?: MotionEaseName,
): number;
export function stagger(
  index: number,
  timeSec: number,
  startSec: number,
  stepSec = 0.45,
  durationSec?: number,
  ease: MotionEaseName = 'easeOutCubic',
): number {
  if (durationSec === undefined) return staggerProgress(index, timeSec, startSec, stepSec);
  const start = startSec + index * stepSec;
  if (durationSec <= 0) return Number(timeSec >= start);
  return clamp(sampleEase(ease, (timeSec - start) / durationSec));
}

function staggerProgress(progress: number, index: number, count: number, span: number) {
  if (count <= 1) return clamp(progress / Math.max(0.01, span));
  const safeSpan = clamp(span, 0.05, 1);
  const start = (index / (count - 1)) * (1 - safeSpan);
  return clamp((progress - start) / safeSpan);
}

/** 采样迪士尼式弹性挤压拉伸曲线，适合角色从地面弹起、贴纸落地回弹与按钮按压。 */
export function sampleSquashStretch(
  timeSec: number,
  startSec: number,
  options: {
    readonly durationSec?: number;
    readonly squashX?: number;
    readonly squashY?: number;
    readonly jumpHeight?: number;
  } = {},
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
  let x = first.x;
  let y = first.y;
  if (timeSec >= last.at) {
    x = last.x;
    y = last.y;
  } else {
    for (let i = 0; i < steps.length - 1; i++) {
      const a = steps[i];
      const b = steps[i + 1];
      if (a && b && timeSec >= a.at && timeSec <= b.at) {
        const span = b.at - a.at;
        const u = span <= 0 ? 1 : (timeSec - a.at) / span;
        const e = sampleEase(b.ease ?? 'easeInOutCubic', u);
        x = mix(a.x, b.x, e);
        y = mix(a.y, b.y, e);
        break;
      }
    }
  }
  // 检索最近一次已触发的点击点，生成 0.14s 按压回弹与 0.42s 涟漪波纹。
  let pressing = 0;
  let clickRipple = 0;
  for (const step of steps) {
    if (!step.click) continue;
    const dt = timeSec - step.at;
    if (dt >= 0 && dt <= 0.42) {
      if (dt <= 0.14) pressing = Math.max(pressing, Math.sin((dt / 0.14) * Math.PI));
      clickRipple = Math.max(clickRipple, dt / 0.42);
    }
  }
  return { x, y, visible: true, pressing, clickRipple };
}

/** 注入所有自定义画面运行时的冻结动效标准库，全部为无副作用纯函数。 */
export interface MotionToolkit {
  readonly clamp: (value: number, min?: number, max?: number) => number;
  readonly lerp: (a: number, b: number, t: number) => number;
  readonly smoothstep: (edge0: number, edge1: number, x: number) => number;
  readonly remap: (
    value: number,
    inMin: number,
    inMax: number,
    outMin: number,
    outMax: number,
    clamped?: boolean,
  ) => number;
  readonly segment: (progress: number, start: number, end: number) => number;
  /** 秒级节拍器：返回 `timeSec` 在 `[startSec, startSec + durationSec]` 的缓动进度 [0, 1]。 */
  readonly beat: (
    timeSec: number,
    startSec: number,
    durationSec: number,
    easeName?: MotionEaseName,
  ) => number;
  /** 秒级弹性出场器：在 `timeSec >= startSec` 后按阻尼弹簧展开，之前稳定为 0。 */
  readonly springAt: (
    timeSec: number,
    startSec: number,
    options?: { stiffness?: number; damping?: number; mass?: number },
  ) => number;
  readonly keyframes: (timeSec: number, frames: readonly ScalarKeyframe[]) => number;
  readonly camera2d: (timeSec: number, frames: readonly Camera2DKeyframe[]) => Camera2DState;
  readonly squashStretch: typeof sampleSquashStretch;
  readonly pointerPath: typeof samplePointerPath;
  readonly cameraSequence: typeof cameraSequence;
  readonly springPop: typeof springPop;
  readonly spotlightDim: typeof spotlightDim;
  readonly stagger: typeof stagger;
  readonly envelope: (progress: number, enterEnd?: number, exitStart?: number) => number;
  readonly ease: (name: MotionEaseName, progress: number) => number;
  readonly spring: (
    elapsedMs: number,
    options?: { stiffness?: number; damping?: number; mass?: number },
  ) => number;
  readonly createRng: (seed: string | number) => DeterministicRng;
  readonly noise2D: (x: number, y: number, seed?: number) => number;
  readonly fbm2D: (x: number, y: number, octaves?: number, seed?: number) => number;
  readonly hexToRgb: (hex: string) => {
    readonly r: number;
    readonly g: number;
    readonly b: number;
  };
  readonly withAlpha: (hex: string, alpha: number) => string;
  readonly mixHex: (hexA: string, hexB: string, t: number) => string;
  readonly project3D: typeof project3D;
}

/** 全局冻结的确定性动效工具集，安全暴露给 SVG / HTML / Canvas 2D / Three.js 自定义画面。 */
export const MOTION_TOOLKIT: MotionToolkit = Object.freeze({
  clamp,
  lerp: mix,
  smoothstep(edge0: number, edge1: number, x: number) {
    if (edge0 === edge1) return x < edge0 ? 0 : 1;
    const t = clamp((x - edge0) / (edge1 - edge0));
    return t * t * (3 - 2 * t);
  },
  remap(
    value: number,
    inMin: number,
    inMax: number,
    outMin: number,
    outMax: number,
    clamped = true,
  ) {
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
    return sampleEase(easeName, (timeSec - startSec) / durationSec);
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
    const fn = Object.hasOwn(EASE_TABLE, name) ? EASE_TABLE[name] : easeCubicOut;
    return fn(clamp(progress));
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
