const LOUDNESS_OFFSET = -0.691;
const ABSOLUTE_GATE_POWER = 10 ** ((-70 - LOUDNESS_OFFSET) / 10);
const PEAK_CEILING = 10 ** (-1.5 / 20);

/** 用分块 RMS 近似全片积分响度。采用绝对与相对静音门限，省略 K 加权及真峰值测量；完整 EBU R128 由 FFmpeg loudnorm 执行。 */
export function normalizeMixedAudio(
  buffer: {
    readonly numberOfChannels: number;
    readonly length: number;
    readonly sampleRate: number;
    getChannelData(channel: number): Float32Array;
  },
  targetLufs: number,
): void {
  const samples = Array.from({ length: buffer.numberOfChannels }, (_, channel) =>
    buffer.getChannelData(channel),
  );
  const blockFrames = Math.max(1, Math.round(buffer.sampleRate * 0.4));
  const audibleBlocks: { power: number; frames: number }[] = [];
  let peak = 0;
  let totalEnergy = 0;
  let totalFrames = 0;
  for (let start = 0; start < buffer.length; start += blockFrames) {
    const end = Math.min(start + blockFrames, buffer.length);
    let energy = 0;
    for (const channel of samples) {
      for (const sample of channel.subarray(start, end)) {
        energy += sample * sample;
        peak = Math.max(peak, Math.abs(sample));
      }
    }
    const frames = end - start;
    const power = energy / frames;
    if (power < ABSOLUTE_GATE_POWER) continue;
    audibleBlocks.push({ power, frames });
    totalEnergy += energy;
    totalFrames += frames;
  }
  if (!totalFrames) return;
  const relativeGate = totalEnergy / totalFrames / 10;
  let gatedEnergy = 0;
  let gatedFrames = 0;
  for (const { power, frames } of audibleBlocks) {
    if (power < relativeGate) continue;
    gatedEnergy += power * frames;
    gatedFrames += frames;
  }
  const measuredLufs = LOUDNESS_OFFSET + 10 * Math.log10(gatedEnergy / gatedFrames);
  // 统一限制全片增益，保留各通道和瞬态的相对电平，同时保证采样峰值不超过 -1.5 dBFS。
  const gain = Math.min(10 ** ((targetLufs - measuredLufs) / 20), PEAK_CEILING / peak);
  for (const channel of samples) {
    for (let i = 0; i < channel.length; i++) channel[i] = (channel[i] ?? 0) * gain;
  }
}
