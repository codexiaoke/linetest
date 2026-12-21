import { easeCubicInOut, easeCubicOut, easeLinear } from 'd3-ease';
import flubber from 'flubber';
import { spring } from 'popmotion';

/** FNV-1a 按 UTF-16 码元生成无符号 32 位种子，避开手绘库的零种子分支。 */
export function hashStableSeed(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) hash = Math.imul(hash ^ input.charCodeAt(i), 16777619);
  // 手绘库的第二笔会把种子加一，两个种子都须避开 32 位回绕后的零值。
  const seed = hash >>> 0;
  return seed === 0xffffffff ? 0xfffffffe : seed || 1;
}
export const clamp = (t: number, min = 0, max = 1) => Math.min(max, Math.max(min, t));
export const mix = (a: number, b: number, p: number) => a + (b - a) * p;
/** 在闭区间 [0,1] 上采样指定缓动。 */
export function sampleEase(preset: 'snappy' | 'smooth' | 'linear', progress: number): number {
  return { snappy: easeCubicOut, smooth: easeCubicInOut, linear: easeLinear }[preset](
    clamp(progress),
  );
}
/** 每次从初始条件直接求绝对毫秒处的弹簧值，跳帧不会读取上次采样。 */
export function sampleSpring(
  elapsedMs: number,
  options: Parameters<typeof spring>[0] = {},
): number {
  return spring({ from: 0, to: 1, ...options }).next(Math.max(0, elapsedMs)).value;
}
/** 创建闭合 SVG 轮廓插值器，最长线段默认沿用 flubber 的 10 个坐标单位。 */
export function interpolateClosedPath(
  from: string,
  to: string,
  maxSegmentLength = 10,
): (progress: number) => string {
  const interpolate = flubber.interpolate(from, to, { maxSegmentLength });
  return (p) => interpolate(clamp(p));
}
