import { TICKS_PER_SECOND, type RationalFps } from '@linetest/contracts';

/** 奇数段的中点对称取整。间距达到一刻度时不再细分。 */
export function shutterOffsets(fps: RationalFps, count: number, divisor = 1): number[] {
  const ticks = (TICKS_PER_SECOND * fps.denominator) / (fps.numerator * 2 * count * divisor);
  const half = Math.floor(count / 2);
  return Array.from({ length: count }, (_, i) => i - half)
    .filter((i) => i !== 0)
    .map((i) => Math.sign(i) * Math.round(Math.abs(i) * ticks));
}

// 从变化最大的通道检查附近是否有对应颜色，预乘黑色也可由 alpha 检出。
function changedChannel(a: Buffer, b: Buffer, i: number) {
  let peak = 47,
    channel = -1;
  for (let k = i; k < i + 4; k++) {
    const diff = Math.abs(a.readUInt8(k) - b.readUInt8(k));
    if (diff > peak) {
      peak = diff;
      channel = k;
    }
  }
  return channel;
}

function beyondEdge(a: Buffer, b: Buffer, i: number, stride: number) {
  const target = b.readUInt8(i);
  const sign = target > a.readUInt8(i) ? 1 : -1;
  const x = i % stride;
  if (x >= 4 && sign * (target - a.readUInt8(i - 4)) < 48) return false;
  if (x + 4 < stride && sign * (target - a.readUInt8(i + 4)) < 48) return false;
  if (i >= stride && sign * (target - a.readUInt8(i - stride)) < 48) return false;
  return i + stride >= a.length || sign * (target - a.readUInt8(i + stride)) >= 48;
}

/** 整帧用面积门槛排除小循环。相邻子帧只容许少量抗锯齿误差，跨过整像素的边缘需细分。 */
export function hasMotion(
  previous: Buffer,
  current: Buffer,
  width: number,
  probe = false,
): boolean {
  if (previous === current) return false;
  const stride = width * 4;
  const step = Math.max(1, Math.floor(width / (probe ? 480 : 240)));
  // 中心帧阈值相当于约 3.5% 的画幅发生黑白翻转，弱对比变化按幅度折算。
  const limit = (current.length / (4 * step * step)) * (probe ? 0.1 : 9);
  const before = pixels(previous),
    after = pixels(current);
  let contrast = 0;
  for (let row = 0; row < current.length; row += stride * step) {
    for (let i = row; i < row + stride; i += 4 * step) {
      if (before[i / 4] === after[i / 4]) continue;
      const k = changedChannel(previous, current, i);
      if (k < 0 || !beyondEdge(previous, current, k, stride)) continue;
      contrast += Math.abs(previous.readUInt8(k) - current.readUInt8(k));
      if (contrast > limit) return true;
    }
  }
  return false;
}

/** 先试中心两侧最近的采样点。步幅过大先加密，再收窄快门。
 * 硬切或离散脚本跳变无法插值，宁可保留中心也不混入分离轮廓。 */
export async function exposeMotion(
  center: Buffer,
  base: Buffer,
  sample: (ticks: number) => Promise<Buffer>,
  options: { fps: RationalFps; width: number },
) {
  const { fps, width } = options;
  // 最多试十档。达到五段后每档将快门减半，试探点不进入最终平均。
  for (let level = 0; level < 10; level++) {
    const count = level === 0 ? 3 : 5 * 2 ** (level - 1);
    const size = Math.min(5, count);
    const offsets = shutterOffsets(fps, size, count / size);
    const samples = [base];
    let right = base,
      left = base;
    // 加速或非连续动画可能只在快门外沿跳变，逐对验证，超限时对称截短。
    for (const ticks of offsets.slice(Math.floor(size / 2))) {
      if (!ticks) break;
      const nextRight = await sample(ticks);
      if (hasMotion(right, nextRight, width, true)) break;
      const nextLeft = await sample(-ticks);
      if (hasMotion(left, nextLeft, width, true)) break;
      samples.push(nextLeft, nextRight);
      left = nextLeft;
      right = nextRight;
    }
    if (samples.length === 1) continue;
    return averageExposure(center, samples);
  }
  return center;
}

// Electron 位图是预乘 BGRA。先还原 sRGB，再按覆盖率累加线性光，避免透明边缘变黑。
const linear = Float32Array.from({ length: 65536 }, (_, i) => {
  const alpha = i >> 8;
  if (!alpha) return 0;
  const c = Math.min(1, (i & 255) / alpha);
  return alpha * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
});
const srgb = Float32Array.from({ length: 65536 }, (_, i) => {
  const c = i / 65535;
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
});

function pixels(buffer: Buffer) {
  return new Uint32Array(buffer.buffer, buffer.byteOffset, buffer.length / 4);
}

function encodeChannel(sum: number, scale: number, coverage: number) {
  return Math.round(coverage * (srgb[Math.min(65535, Math.round(sum * scale))] ?? 0));
}

/** 中心帧与去字幕、指针的中心底图逐像素比对，保留实际覆盖区域（含描边和阴影）。
 * 不改写输入：位图可能仍由截图缓存或异步编码队列持有。
 */
export function averageExposure(center: Buffer, samples: readonly Buffer[]): Buffer {
  const base = samples[0] ?? center;
  if (samples.every((s) => s === base)) return center;
  const output = Buffer.from(center);
  const visible = pixels(center);
  const clean = pixels(base);
  const frames = samples.map(pixels);
  // 大片静态背景按连续字节块比较，避免对每个像素逐样本解包。
  const block = 16384;
  for (let start = 0; start < base.length; start += block) {
    const end = Math.min(base.length, start + block);
    if (samples.every((s) => s === base || base.compare(s, start, end, start, end) === 0)) continue;
    blendBlock({ output, visible, clean, frames }, start / 4, end / 4);
  }
  return output;
}

function blendBlock(
  {
    output,
    visible,
    clean,
    frames,
  }: { output: Buffer; visible: Uint32Array; clean: Uint32Array; frames: Uint32Array[] },
  start: number,
  end: number,
) {
  for (let i = start; i < end; i++) {
    const first = clean[i];
    if (visible[i] !== first) continue;
    let j = 1;
    while (j < frames.length && frames[j]?.[i] === first) j++;
    if (j === frames.length) continue;
    let a = 0,
      b = 0,
      g = 0,
      r = 0;
    for (const frame of frames) {
      const pixel = frame[i] ?? 0;
      const alpha = pixel >>> 24;
      a += alpha;
      const key = alpha << 8;
      b += linear[key | (pixel & 255)] ?? 0;
      g += linear[key | ((pixel >>> 8) & 255)] ?? 0;
      r += linear[key | ((pixel >>> 16) & 255)] ?? 0;
    }
    const coverage = a / frames.length;
    const scale = a ? 65535 / a : 0;
    output[4 * i] = encodeChannel(b, scale, coverage);
    output[4 * i + 1] = encodeChannel(g, scale, coverage);
    output[4 * i + 2] = encodeChannel(r, scale, coverage);
    output[4 * i + 3] = Math.round(coverage);
  }
}
