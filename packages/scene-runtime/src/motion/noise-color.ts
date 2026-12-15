import { clamp, hashStableSeed, mix } from './math-sampling.js';
import type { DeterministicRng, Project3DOptions } from './types.js';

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
