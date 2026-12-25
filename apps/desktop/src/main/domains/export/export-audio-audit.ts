import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { findVerifiedFfprobe, type VerifiedFfmpeg } from '../../infra/media/ffmpeg-bin.js';

const runExec = promisify(execFile);

/** ffprobe 返回的单路流色彩与时长元数据。 */
export interface ProbedStreamMeta {
  readonly streamsCsv: string;
  /** 仅当主视频流为 H.264 时校验是否为有限范围 Rec.709。 */
  readonly colorTagsOk?: boolean | undefined;
  readonly colorDetail?: string | undefined;
}

const AUDIT_SAMPLE_RATE = 48_000;
const AUDIT_CHANNELS = 2;
/** 超过 12 分钟的长片裁剪末尾与采样上限，避免验片阶段占用过多内存。 */
const MAX_AUDIT_BYTES = 12 * 60 * AUDIT_SAMPLE_RATE * AUDIT_CHANNELS * 4;

/** 成片音频相位与片尾衰减体检结果。 */
export interface ExportAudioAuditResult {
  /** 立体声折叠为单声道时的最大功率跌落（dB，越大越容易在手机单扬声器丢声）。 */
  readonly monoFoldDropDb?: number | undefined;
  /** 最大单声道折叠跌落发生的作品秒数。 */
  readonly monoFoldDropAtSec?: number | undefined;
  /** 成片末尾 50 ms 的最大采样电平（dBFS）。 */
  readonly tailPeakDb?: number | undefined;
  /** 末尾 50 ms 峰值高且最后 10 ms 仍未衰减，存在硬切咔哒声风险。 */
  readonly tailAbrupt: boolean;
}

function powerToDb(power: number): number {
  return 10 * Math.log10(Math.max(power, 1e-16));
}

function ampToDb(amplitude: number): number {
  return 20 * Math.log10(Math.max(amplitude, 1e-8));
}

/** 扫描 100 ms 窗口，对比立体声平均功率与单声道折叠功率，忽略极弱底噪段落。 */
function measureMonoFoldDrop(
  samples: Float32Array,
  sampleRate: number,
): { dropDb: number; atSec: number } | undefined {
  const frames = Math.floor(samples.length / 2);
  const blockFrames = Math.max(1, Math.round(sampleRate / 10));
  const blockCount = Math.floor(frames / blockFrames);
  if (blockCount < 1) return undefined;
  const stereoPowers = new Float64Array(blockCount);
  const monoPowers = new Float64Array(blockCount);
  let maxStereo = 0;
  for (let b = 0; b < blockCount; b++) {
    let stereoSum = 0;
    let monoSum = 0;
    const base = b * blockFrames * 2;
    for (let i = 0; i < blockFrames; i++) {
      const left = samples[base + i * 2] ?? 0;
      const right = samples[base + i * 2 + 1] ?? 0;
      stereoSum += 0.5 * (left * left + right * right);
      const mid = 0.5 * (left + right);
      monoSum += mid * mid;
    }
    const stereo = stereoSum / blockFrames;
    stereoPowers[b] = stereo;
    monoPowers[b] = monoSum / blockFrames;
    if (stereo > maxStereo) maxStereo = stereo;
  }
  const floor = Math.max(1e-6, maxStereo * 0.001);
  let worstDb = 0;
  let worstIndex = 0;
  for (let b = 0; b < blockCount; b++) {
    const stereo = stereoPowers[b] ?? 0;
    if (stereo <= floor) continue;
    const drop = 10 * Math.log10((stereo + 1e-16) / ((monoPowers[b] ?? 0) + 1e-16));
    if (drop > worstDb) {
      worstDb = drop;
      worstIndex = b;
    }
  }
  return {
    dropDb: Math.round(worstDb * 100) / 100,
    atSec: Math.round((worstIndex / 10) * 10) / 10,
  };
}

/** 检测片尾最后 50 ms 峰值与最后 10 ms 有效值，识别未加淡出直接硬切导致的截断风险。 */
function measureTailDecay(
  samples: Float32Array,
  channels: number,
  sampleRate: number,
): { tailPeakDb: number; tailAbrupt: boolean } | undefined {
  const frames = Math.floor(samples.length / channels);
  if (frames < Math.round(sampleRate * 0.4)) return undefined;
  const tailFrames = Math.min(frames, Math.round(sampleRate * 0.05));
  const edgeFrames = Math.min(tailFrames, Math.round(sampleRate * 0.01));
  let peak = 0;
  const tailStart = (frames - tailFrames) * channels;
  for (let i = tailStart; i < frames * channels; i++) {
    const mag = Math.abs(samples[i] ?? 0);
    if (mag > peak) peak = mag;
  }
  let edgePower = 0;
  const edgeStart = (frames - edgeFrames) * channels;
  for (let i = edgeStart; i < frames * channels; i++) {
    const v = samples[i] ?? 0;
    edgePower += v * v;
  }
  const edgeRmsDb = powerToDb(edgePower / Math.max(1, edgeFrames * channels));
  const tailPeakDb = Math.round(ampToDb(peak) * 10) / 10;
  // 只有末尾 50 ms 峰值高且最后 10 ms 仍处于高电平，才判定为硬切截断，避免自然余音误报。
  return { tailPeakDb, tailAbrupt: tailPeakDb > -12 && edgeRmsDb > -20 };
}

/** 纯函数分析解码后的 32 位浮点 PCM，输出单声道折叠衰减与片尾衰减指标。 */
export function analyzePcmAudioQuality(
  samples: Float32Array,
  channels: number,
  sampleRate = AUDIT_SAMPLE_RATE,
): ExportAudioAuditResult {
  if (!samples.length || (channels !== 1 && channels !== 2)) return { tailAbrupt: false };
  const fold = channels === 2 ? measureMonoFoldDrop(samples, sampleRate) : undefined;
  const tail = measureTailDecay(samples, channels, sampleRate);
  return {
    ...(fold ? { monoFoldDropDb: fold.dropDb, monoFoldDropAtSec: fold.atSec } : {}),
    ...(tail ? { tailPeakDb: tail.tailPeakDb } : {}),
    tailAbrupt: tail?.tailAbrupt ?? false,
  };
}

/** 解码成片主音轨为立体声浮点 PCM 并执行相位与片尾衰减体检；缺失音轨或异常时静默跳过。 */
export async function auditExportedAudio(
  filePath: string,
  ffmpeg: VerifiedFfmpeg,
  signal?: AbortSignal,
): Promise<ExportAudioAuditResult | undefined> {
  signal?.throwIfAborted();
  const child = spawn(
    ffmpeg.command,
    [
      '-nostdin',
      '-v',
      'error',
      '-i',
      filePath,
      '-map',
      '0:a:0',
      '-vn',
      '-ac',
      String(AUDIT_CHANNELS),
      '-ar',
      String(AUDIT_SAMPLE_RATE),
      '-f',
      'f32le',
      '-',
    ],
    { env: ffmpeg.env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
  );
  const chunks: Buffer[] = [];
  let total = 0;
  let overflow = false;
  child.stdout.on('data', (chunk: Buffer) => {
    if (total + chunk.length > MAX_AUDIT_BYTES) {
      overflow = true;
      child.kill('SIGKILL');
      return;
    }
    chunks.push(chunk);
    total += chunk.length;
  });
  const onAbort = () => child.kill('SIGKILL');
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    signal?.throwIfAborted();
    if (overflow || code !== 0 || total < 8) return undefined;
    const merged = Buffer.concat(chunks, total);
    const aligned = merged.length - (merged.length % 8);
    if (aligned < 8) return undefined;
    const floats = new Float32Array(merged.buffer, merged.byteOffset, aligned / 4);
    return analyzePcmAudioQuality(floats, AUDIT_CHANNELS, AUDIT_SAMPLE_RATE);
  } catch {
    signal?.throwIfAborted();
    return undefined;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

interface RawFfprobeStream {
  readonly codec_type?: unknown;
  readonly codec_name?: unknown;
  readonly duration?: unknown;
  readonly color_range?: unknown;
  readonly color_space?: unknown;
  readonly color_transfer?: unknown;
  readonly color_primaries?: unknown;
}

function strField(value: unknown): string {
  return typeof value === 'string' && value.length > 0 ? value : 'unspecified';
}

function evaluateH264ColorTags(stream: RawFfprobeStream) {
  if (stream.codec_type !== 'video' || stream.codec_name !== 'h264') return undefined;
  const range = strField(stream.color_range);
  const space = strField(stream.color_space);
  const transfer = strField(stream.color_transfer);
  const primaries = strField(stream.color_primaries);
  const ok = range === 'tv' && space === 'bt709' && transfer === 'bt709' && primaries === 'bt709';
  return {
    colorTagsOk: ok,
    ...(ok
      ? {}
      : { colorDetail: `range=${range}, space=${space}, trc=${transfer}, primaries=${primaries}` }),
  };
}

function extractStreamsArray(raw: string): RawFfprobeStream[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === 'object' &&
      'streams' in parsed &&
      Array.isArray(parsed.streams)
    ) {
      return parsed.streams as RawFfprobeStream[];
    }
  } catch {
    // 非法 JSON 时按空探测处理。
  }
  return [];
}

/** 解析 ffprobe 流 JSON，同时提取流时长 CSV 与 H.264 有限范围 Rec.709 色彩标记校验。 */
export function parseProbedStreamsJson(raw: string): ProbedStreamMeta {
  const streams = extractStreamsArray(raw);
  const lines: string[] = [];
  let colorResult: ReturnType<typeof evaluateH264ColorTags>;
  for (const s of streams) {
    if (typeof s.codec_type === 'string') {
      lines.push(`${s.codec_type},${typeof s.duration === 'string' ? s.duration : 'N/A'}`);
    }
    colorResult ??= evaluateH264ColorTags(s);
  }
  return { streamsCsv: lines.join('\n'), ...colorResult };
}

/** 一次 ffprobe 调用同时获取视频/音频流时长与 H.264 色彩标记。 */
export async function probeStreamMetadata(
  filePath: string,
  ffmpeg: VerifiedFfmpeg,
  signal?: AbortSignal,
): Promise<ProbedStreamMeta> {
  try {
    const probe = await findVerifiedFfprobe(ffmpeg, signal);
    if (!probe) return { streamsCsv: '' };
    const { stdout } = await runExec(
      probe.command,
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,codec_name,duration,color_range,color_space,color_transfer,color_primaries',
        '-of',
        'json',
        filePath,
      ],
      { env: probe.env, signal, windowsHide: true, timeout: 10_000, killSignal: 'SIGKILL' },
    );
    return parseProbedStreamsJson(stdout);
  } catch {
    signal?.throwIfAborted();
    return { streamsCsv: '' };
  }
}
