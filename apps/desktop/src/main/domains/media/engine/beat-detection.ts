import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import { ANALYSIS_INPUT_ARGS, createAbortError, validateFfmpegAndSource } from './ffmpeg-runner.js';
import { MediaAnalysisError } from './types.js';

const FRAMES_PER_SECOND = 100;
const PCM_SAMPLE_RATE = 11_025;
const MAX_PCM_BYTES = 32 * 1024 * 1024;
const run = promisify(execFile);

function onsetEnvelope(samples: Float32Array, sampleRate: number) {
  // 相邻两个 10 ms 分块组成 20 ms 窗。按绝对时间换算边界，避免 11,025 Hz 下累计舍入漂移。
  const length = Math.floor((samples.length * FRAMES_PER_SECOND) / sampleRate);
  const envelope = new Float64Array(length);
  let start = 0;
  let previousPower = 0;
  let previousEnergy = 0;
  const powerPrefix = new Float64Array(length + 1);
  let powerSum = 0;
  for (let frame = 0; frame < length; frame++) {
    const end = Math.round(((frame + 1) * sampleRate) / FRAMES_PER_SECOND);
    let sum = 0;
    for (let index = start; index < end; index++) sum += (samples[index] ?? 0) ** 2;
    const power = sum / (end - start);
    const energy = (power + previousPower) / 2;
    const onset = Math.max(0, energy - previousEnergy);
    envelope[frame] = onset;
    powerSum += power;
    powerPrefix[frame + 1] = powerSum;
    previousPower = power;
    previousEnergy = energy;
    start = end;
  }
  if (powerSum / length < 1e-8) return undefined;
  // 低音即使等幅，20 ms 窗内的载波也会制造假起音。比较两侧 100 ms 平均能量，
  // 只保留确有音量上升的瞬态；窗口跨过素材起点时按静音补齐。
  const flank = FRAMES_PER_SECOND / 10;
  let onsetSum = 0;
  for (let i = 0; i < length; i++) {
    const center = powerPrefix[i] ?? 0;
    const end = Math.min(i + flank, length);
    const before = (center - (powerPrefix[Math.max(0, i - flank)] ?? 0)) / flank;
    const after = ((powerPrefix[end] ?? 0) - center) / (end - i);
    if (after < before * 1.22) envelope[i] = 0;
    onsetSum += envelope[i] ?? 0;
  }
  if (onsetSum === 0) return undefined;
  const meanOnset = onsetSum / length;
  return envelope.map((strength) => strength - meanOnset);
}

/** 按重叠两段各自的能量归一化，避免慢拍仅因重叠点数少而失分。 */
function correlation(envelope: Float64Array, lag: number) {
  let cross = 0;
  let leftPower = 0;
  let rightPower = 0;
  for (let i = lag; i < envelope.length; i++) {
    const left = envelope[i - lag] ?? 0;
    const right = envelope[i] ?? 0;
    cross += left * right;
    leftPower += left * left;
    rightPower += right * right;
  }
  const norm = Math.sqrt(leftPower * rightPower);
  return norm > 0 ? cross / norm : 0;
}

function beatPeriod(envelope: Float64Array) {
  const framesPerMinute = FRAMES_PER_SECOND * 60;
  let bestLag = 0;
  let bestScore = 0;
  for (let lag = Math.floor(framesPerMinute / 180); lag <= framesPerMinute / 60; lag++) {
    // 半速、倍速接近同分时，优先采用常见主拍速度。
    const inMainRange = lag >= framesPerMinute / 150 && lag <= framesPerMinute / 80;
    const score = correlation(envelope, lag) * (inMainRange ? 1 : 0.92);
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }
  if (bestScore < 0.34) return undefined;
  // 在多个拍距上细化周期，减少非整数帧拍距在长音轨上的相位漂移。
  const count = Math.min(32, Math.floor(envelope.length / (2 * bestLag)));
  let peak = 0;
  let period = bestLag;
  for (let offset = -Math.ceil(count / 2); offset <= Math.ceil(count / 2); offset++) {
    const lag = count * bestLag + offset;
    const score = correlation(envelope, lag);
    if (score > peak) {
      peak = score;
      period = lag / count;
    }
  }
  return Math.max(framesPerMinute / 180, Math.min(framesPerMinute / 60, period));
}

function alignedBeats(envelope: Float64Array, period: number) {
  const bins = new Float64Array(Math.round(period));
  let power = 0;
  for (let i = 0; i < envelope.length; i++) {
    const bin = Math.round(((i % period) / period) * bins.length) % bins.length;
    const strength = envelope[i] ?? 0;
    bins[bin] = (bins[bin] ?? 0) + strength;
    power += strength * strength;
  }
  const phase = (bins.indexOf(Math.max(...bins)) * period) / bins.length;
  const radius = Math.round(period * 0.09);
  const threshold = Math.sqrt(power / envelope.length) * 0.55;
  const beats: number[] = [];
  // 只记录得到局部起音支持的拍点，片首、片尾和长静音里不外推拍点。
  for (let grid = phase - period; grid < envelope.length + radius; grid += period) {
    const first = Math.max(0, Math.round(grid) - radius);
    const last = Math.min(envelope.length - 1, Math.round(grid) + radius);
    let peak = threshold;
    let frame = -1;
    for (let i = first; i <= last; i++) {
      const strength = envelope[i] ?? 0;
      if (strength > peak) {
        frame = i;
        peak = strength;
      }
    }
    if (frame >= 0) beats.push(Math.round((frame * TICKS_PER_SECOND) / FRAMES_PER_SECOND));
  }
  return beats;
}

/** 从归一化单声道 PCM 检出稳定拍速及素材本地整数刻度；不足四秒、过弱或缺少周期证据时省略。 */
export function detectBeatsFromPcm(
  samples: Float32Array,
  sampleRate: number,
):
  | {
      bpm: number;
      beats: number[];
    }
  | undefined {
  if (
    !Number.isFinite(sampleRate) ||
    sampleRate < FRAMES_PER_SECOND ||
    samples.length < 4 * sampleRate
  )
    return undefined;
  const envelope = onsetEnvelope(samples, sampleRate);
  if (!envelope) return undefined;
  const period = beatPeriod(envelope);
  if (!period) return undefined;
  const beats = alignedBeats(envelope, period);
  if (beats.length < 4) return undefined;
  return { bpm: Math.round((600 * FRAMES_PER_SECOND) / period) / 10, beats };
}

function buildBeatFfmpegArgs(sourcePath: string, maxDurationSeconds: number): string[] {
  return [
    ...ANALYSIS_INPUT_ARGS,
    '-loglevel',
    'error',
    '-i',
    sourcePath,
    '-map',
    '0:a:0',
    '-vn',
    '-sn',
    '-dn',
    '-t',
    String(maxDurationSeconds),
    '-ac',
    '1',
    '-ar',
    String(PCM_SAMPLE_RATE),
    '-f',
    'f32le',
    'pipe:1',
  ];
}

function decodeFloat32Pcm(stdout: Buffer): Float32Array {
  if (stdout.length % 4 !== 0) throw new Error('PCM 输出不完整');
  const samples = new Float32Array(stdout.length / 4);
  for (let i = 0; i < samples.length; i++) samples[i] = stdout.readFloatLE(i * 4);
  return samples;
}

/** 解码首条音轨开头的单声道 PCM（默认 180 秒）；管道有字节上限，取消后等待进程退出再返回。 */
export async function detectAudioBeats(
  ffmpegPath: string,
  sourcePath: string,
  options: { signal?: AbortSignal; maxDurationSeconds?: number } = {},
) {
  const { signal, maxDurationSeconds = 180 } = options;
  if (signal?.aborted) throw createAbortError(signal);
  validateFfmpegAndSource(ffmpegPath, sourcePath);
  if (!Number.isFinite(maxDurationSeconds) || maxDurationSeconds <= 0) {
    throw new MediaAnalysisError('INVALID_INPUT', '节拍分析时长必须为正的有限秒数');
  }
  const decoding = run(ffmpegPath, buildBeatFfmpegArgs(sourcePath, maxDurationSeconds), {
    windowsHide: true,
    encoding: 'buffer',
    maxBuffer: Math.min(MAX_PCM_BYTES, 4 * Math.ceil(maxDurationSeconds * PCM_SAMPLE_RATE)),
    killSignal: 'SIGKILL',
  });
  const abort = () => decoding.child.kill('SIGKILL');
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const { stdout } = await decoding;
    if (signal?.aborted) throw createAbortError(signal);
    return detectBeatsFromPcm(decodeFloat32Pcm(stdout), PCM_SAMPLE_RATE);
  } catch (error) {
    if (signal?.aborted) throw createAbortError(signal);
    const detail = error instanceof Error ? error.message : String(error);
    throw new MediaAnalysisError('FFMPEG_FAILED', '节拍分析解码失败：' + detail);
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}
