import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import {
  TICKS_PER_SECOND,
  type Clip,
  type ClipPayload,
  type WorkDocument,
} from '@linetest/contracts';
import type { PreparedAudioEnvelope } from '@linetest/scene-runtime';
import { workPath } from '../../../infra/acp-policy.js';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';

const ENVELOPE_PCM_RATE = 16_000;
const ENVELOPE_RATE_HZ = 60;
const MAX_ENVELOPE_SECONDS = 600;
const AUDIO_REACTIVE_USAGE_RE = /\bctx\.audio\b|\baudio\.(?:energy|flex|available)\b/;

/** 供音频包络提取使用的单条时间轴声音切片描述。 */
export interface EnvelopeAudioClip {
  readonly path: string;
  readonly startSec: number;
  readonly durationSec: number;
  readonly sourceStartSec: number;
  readonly sourceDurationSec: number;
  readonly speed: number;
  readonly loop: boolean;
  readonly loopOffsetSec: number;
  readonly reverse: boolean;
}

/** 检查已编译的自定义画面源码是否确实消费了 `ctx.audio`，避免无需求作品付出解码开销。 */
export function needsAudioEnvelope(customScenes: Readonly<Record<string, string>>): boolean {
  return Object.values(customScenes).some((src) => AUDIO_REACTIVE_USAGE_RE.test(src));
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

/** 从单声道 16 kHz PCM 一次扫描提取 60 Hz 全频与低频（< 180 Hz 一阶低通）归一化包络。 */
export function buildAudioEnvelopeFromPcm(
  pcm: Float32Array,
  sampleRate = ENVELOPE_PCM_RATE,
  offsetSec = 0,
): PreparedAudioEnvelope {
  const hop = Math.max(1, Math.round(sampleRate / ENVELOPE_RATE_HZ));
  const offsetSteps = Math.max(0, Math.round(offsetSec * ENVELOPE_RATE_HZ));
  const stepCount = Math.floor(pcm.length / hop);
  const full = new Array<number>(offsetSteps + stepCount).fill(0);
  const bass = new Array<number>(offsetSteps + stepCount).fill(0);
  const alpha = 1 - Math.exp((-2 * Math.PI * 180) / sampleRate);
  let low = 0;
  let fullPeak = 1e-6;
  let bassPeak = 1e-6;
  const fullRaw = new Float64Array(stepCount);
  const bassRaw = new Float64Array(stepCount);
  for (let s = 0; s < stepCount; s++) {
    let sumFull = 0;
    let sumBass = 0;
    const base = s * hop;
    for (let i = 0; i < hop; i++) {
      const v = pcm[base + i] ?? 0;
      low += alpha * (v - low);
      sumFull += v * v;
      sumBass += low * low;
    }
    const rmsF = Math.sqrt(sumFull / hop);
    const rmsB = Math.sqrt(sumBass / hop);
    fullRaw[s] = rmsF;
    bassRaw[s] = rmsB;
    if (rmsF > fullPeak) fullPeak = rmsF;
    if (rmsB > bassPeak) bassPeak = rmsB;
  }
  // 轻度攻击/释放平滑，避免相邻帧抖动；全部值归一化到 [0, 1]。
  let prevF = 0;
  let prevB = 0;
  for (let s = 0; s < stepCount; s++) {
    const nf = (fullRaw[s] ?? 0) / fullPeak;
    const nb = (bassRaw[s] ?? 0) / bassPeak;
    prevF = nf > prevF ? prevF + (nf - prevF) * 0.65 : prevF + (nf - prevF) * 0.25;
    prevB = nb > prevB ? prevB + (nb - prevB) * 0.65 : prevB + (nb - prevB) * 0.25;
    full[offsetSteps + s] = round4(prevF);
    bass[offsetSteps + s] = round4(prevB);
  }
  return { sampleRateHz: ENVELOPE_RATE_HZ, full, bass };
}

function resolveAudioFilePath(
  asset: WorkDocument['assets'][number] | undefined,
  directory: string | undefined,
): string | undefined {
  if (!asset || asset.kind !== 'audio') return undefined;
  const path =
    asset.location.kind === 'archived'
      ? directory
        ? workPath(directory, asset.location.path)
        : undefined
      : asset.location.path;
  return path && statSync(path, { throwIfNoEntry: false })?.isFile() ? path : undefined;
}

function resolveClipAssetId(payload: ClipPayload, allowVideoAudio: boolean): string | undefined {
  if (payload.kind === 'narration') return payload.assetId;
  if (payload.kind !== 'media') return undefined;
  if (payload.stream === 'audio') return payload.assetId;
  if (allowVideoAudio && payload.sourceAudio?.mode === 'on') return payload.sourceAudio.assetId;
  return undefined;
}

function resolvePlayback(payload: ClipPayload) {
  if (payload.kind === 'media' && payload.playback?.mode === 'play') {
    return {
      speed: payload.playback.speed,
      loop: payload.playback.loop,
      reverse: payload.playback.reverse,
    };
  }
  return { speed: 1, loop: false, reverse: false };
}

function resolveSourceWindow(
  payload: ClipPayload,
  durationSec: number,
  speed: number,
  loop: boolean,
) {
  const origin = payload.kind === 'media' ? payload.implicitPlaybackOrigin : undefined;
  const sourceRange =
    origin || (payload.kind !== 'media' && payload.kind !== 'narration')
      ? undefined
      : payload.sourceRange;
  const sourceStartSec = origin
    ? (origin.offsetTicks / TICKS_PER_SECOND) * speed
    : (sourceRange?.startTick ?? 0) / TICKS_PER_SECOND;
  const rangeDuration = sourceRange
    ? Math.max(0, (sourceRange.endTick - sourceRange.startTick) / TICKS_PER_SECOND)
    : undefined;
  const rawDecode =
    loop && rangeDuration !== undefined
      ? rangeDuration
      : Math.min(durationSec * speed, rangeDuration ?? Infinity);
  const loopOffsetSec =
    payload.kind === 'media' && loop ? (payload.loopOffsetTicks ?? 0) / TICKS_PER_SECOND : 0;
  return {
    sourceStartSec,
    sourceDurationSec: Math.min(MAX_ENVELOPE_SECONDS, rawDecode),
    loopOffsetSec,
  };
}

function buildEnvelopeClip(
  clip: Clip,
  assets: ReadonlyMap<string, WorkDocument['assets'][number]>,
  directory: string | undefined,
  allowVideoAudio: boolean,
): EnvelopeAudioClip | undefined {
  const payload = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
  if (!payload) return undefined;
  const assetId = resolveClipAssetId(payload, allowVideoAudio);
  const path = assetId ? resolveAudioFilePath(assets.get(assetId), directory) : undefined;
  if (!path) return undefined;
  const startSec = Math.max(0, clip.range.startTick / TICKS_PER_SECOND);
  const endSec = Math.min(MAX_ENVELOPE_SECONDS, clip.range.endTick / TICKS_PER_SECOND);
  const durationSec = endSec - startSec;
  if (durationSec <= 0) return undefined;
  const { speed, loop, reverse } = resolvePlayback(payload);
  const { sourceStartSec, sourceDurationSec, loopOffsetSec } = resolveSourceWindow(
    payload,
    durationSec,
    speed,
    loop,
  );
  if (sourceDurationSec <= 0) return undefined;
  return {
    path,
    startSec,
    durationSec,
    sourceStartSec,
    sourceDurationSec,
    speed,
    loop,
    loopOffsetSec,
    reverse,
  };
}

/** 收集参与时间轴混音的声音切片，优先音频/人声轨，缺失时回退带原声的视频片段。 */
export function collectEnvelopeAudioClips(
  work: WorkDocument,
  directory: string | undefined,
): EnvelopeAudioClip[] {
  const assets = new Map(work.assets.map((a) => [a.id, a]));
  const collectFrom = (kinds: ReadonlySet<string>, allowVideoAudio: boolean) => {
    const out: EnvelopeAudioClip[] = [];
    for (const track of work.tracks) {
      if (track.muted || !kinds.has(track.kind)) continue;
      for (const clip of track.clips) {
        const entry = buildEnvelopeClip(clip, assets, directory, allowVideoAudio);
        if (entry) out.push(entry);
      }
    }
    return out;
  };
  const primary = collectFrom(new Set(['audio', 'voice']), false);
  return primary.length ? primary : collectFrom(new Set(['main', 'overlay']), true);
}

/** 按时间轴起点、倍速与循环相位将单条切片 PCM 累加进作品单声道缓冲。 */
export function mixClipIntoTimeline(
  timeline: Float32Array,
  clip: EnvelopeAudioClip,
  pcm: Float32Array,
  sampleRate = ENVELOPE_PCM_RATE,
): void {
  if (!pcm.length) return;
  const startSample = Math.max(0, Math.round(clip.startSec * sampleRate));
  const count = Math.min(timeline.length - startSample, Math.round(clip.durationSec * sampleRate));
  const loopOffset = Math.round(clip.loopOffsetSec * sampleRate);
  for (let i = 0; i < count; i++) {
    const rawIdx = Math.floor(i * clip.speed);
    const srcIdx = clip.loop ? (rawIdx + loopOffset) % pcm.length : rawIdx;
    if (srcIdx >= pcm.length) break;
    timeline[startSample + i] = (timeline[startSample + i] ?? 0) + (pcm[srcIdx] ?? 0);
  }
}

async function decodeClipPcm(
  clip: EnvelopeAudioClip,
  ffmpeg: VerifiedFfmpeg,
  signal: AbortSignal,
): Promise<Float32Array | undefined> {
  signal.throwIfAborted();
  const args = [
    '-nostdin',
    '-v',
    'error',
    ...(clip.sourceStartSec > 0 ? ['-ss', clip.sourceStartSec.toFixed(6)] : []),
    '-i',
    clip.path,
    '-t',
    clip.sourceDurationSec.toFixed(6),
    '-vn',
    '-ac',
    '1',
    '-ar',
    String(ENVELOPE_PCM_RATE),
    '-f',
    'f32le',
    '-',
  ];
  const child = spawn(ffmpeg.command, args, {
    env: ffmpeg.env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const chunks: Buffer[] = [];
  let total = 0;
  child.stdout.on('data', (chunk: Buffer) => {
    chunks.push(chunk);
    total += chunk.length;
  });
  const onAbort = () => child.kill('SIGKILL');
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    });
    signal.throwIfAborted();
    if (code !== 0 || total < 4) return undefined;
    const merged = Buffer.concat(chunks, total);
    const aligned = merged.length - (merged.length % 4);
    const pcm = new Float32Array(merged.buffer, merged.byteOffset, aligned / 4);
    if (clip.reverse) pcm.reverse();
    return pcm;
  } catch {
    signal.throwIfAborted();
    return undefined;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** 仅当作品存在消费 `ctx.audio` 的自定义画面且具备可读音轨与 FFmpeg 时，一次性解码固化包络。 */
export async function prepareWorkAudioEnvelope(
  work: WorkDocument,
  options: {
    readonly directory: string | undefined;
    readonly customScenes: Readonly<Record<string, string>>;
    readonly ffmpeg: VerifiedFfmpeg | undefined;
    readonly signal: AbortSignal;
  },
): Promise<PreparedAudioEnvelope | undefined> {
  const { directory, customScenes, ffmpeg, signal } = options;
  if (!ffmpeg || !needsAudioEnvelope(customScenes)) return undefined;
  const clips = collectEnvelopeAudioClips(work, directory);
  if (!clips.length) return undefined;
  const maxEndSec = clips.reduce((max, c) => Math.max(max, c.startSec + c.durationSec), 0);
  const totalSamples = Math.ceil(Math.min(MAX_ENVELOPE_SECONDS, maxEndSec) * ENVELOPE_PCM_RATE);
  if (totalSamples <= 0) return undefined;
  const timeline = new Float32Array(totalSamples);
  let decodedAny = false;
  for (const clip of clips) {
    const pcm = await decodeClipPcm(clip, ffmpeg, signal);
    if (!pcm?.length) continue;
    decodedAny = true;
    mixClipIntoTimeline(timeline, clip, pcm, ENVELOPE_PCM_RATE);
  }
  return decodedAny ? buildAudioEnvelopeFromPcm(timeline, ENVELOPE_PCM_RATE, 0) : undefined;
}
