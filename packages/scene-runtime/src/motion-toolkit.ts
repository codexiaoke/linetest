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
  readonly stagger: (progress: number, index: number, count: number, span?: number) => number;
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

/** 全局冻结的确定性动效工具集，安全暴露给 SVG / Canvas 2D / Three.js 自定义画面。 */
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
  stagger(progress: number, index: number, count: number, span = 0.45) {
    if (count <= 1) return clamp(progress / Math.max(0.01, span));
    const safeSpan = clamp(span, 0.05, 1);
    const start = (index / (count - 1)) * (1 - safeSpan);
    return clamp((progress - start) / safeSpan);
  },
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
