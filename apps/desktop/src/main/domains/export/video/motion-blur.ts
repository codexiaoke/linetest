import { TICKS_PER_SECOND, type RationalFps } from '@linetest/contracts';

/** 180° 快门等分为九段，取各段中点。相对中心独立舍入，分数帧率也不累积误差。 */
export function shutterOffsets(fps: RationalFps): number[] {
  const ticks = (TICKS_PER_SECOND * fps.denominator) / fps.numerator;
  return [-4, -3, -2, -1, 1, 2, 3, 4].map(
    (i) => Math.sign(i) * Math.round((Math.abs(i) * ticks) / 18),
  );
}

/** 约 160×90 的中心帧采样网格。比较预乘颜色和覆盖率，透明背景上的黑色也能触发。 */
export function hasMotion(previous: Buffer, current: Buffer, width: number): boolean {
  if (previous === current) return false;
  const step = Math.max(1, Math.floor(width / 160));
  const stride = width * 4;
  let delta = 0;
  let count = 0;
  for (let row = 0; row < current.length; row += stride * step) {
    for (let i = row; i < row + stride; i += 4 * step) {
      delta += Math.max(
        Math.abs(previous.readUInt8(i) - current.readUInt8(i)),
        Math.abs(previous.readUInt8(i + 1) - current.readUInt8(i + 1)),
        Math.abs(previous.readUInt8(i + 2) - current.readUInt8(i + 2)),
        Math.abs(previous.readUInt8(i + 3) - current.readUInt8(i + 3)),
      );
      count++;
    }
  }
  return delta > count * 0.25;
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
