import { spawn } from 'node:child_process';
import { statSync } from 'node:fs';
import { TICKS_PER_SECOND, type WorkDocument } from '@linetest/contracts';
import type { PreparedAudioEnvelope } from '@linetest/scene-runtime';
import { workPath } from '../../../infra/acp-policy.js';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';

const ENVELOPE_PCM_RATE = 16_000;
const ENVELOPE_RATE_HZ = 60;
const MAX_ENVELOPE_SECONDS = 300;
const AUDIO_REACTIVE_USAGE_RE = /\bctx\.audio\b|\baudio\.(?:energy|flex|available)\b/;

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

function locatePrimaryAudioClip(work: WorkDocument, directory: string | undefined) {
  const assets = new Map(work.assets.map((a) => [a.id, a]));
  const tracks = work.tracks.filter((t) => !t.muted && (t.kind === 'audio' || t.kind === 'voice'));
  for (const track of tracks) {
    for (const clip of track.clips) {
      const payload = clip.takes.find((t) => t.id === clip.activeTakeId)?.payload;
      const assetId =
        payload?.kind === 'media' || payload?.kind === 'narration' ? payload.assetId : undefined;
      const path = assetId ? resolveAudioFilePath(assets.get(assetId), directory) : undefined;
      if (path) return { path, startSec: clip.range.startTick / TICKS_PER_SECOND };
    }
  }
  return undefined;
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
  const target = locatePrimaryAudioClip(work, directory);
  if (!target) return undefined;
  signal.throwIfAborted();
  const child = spawn(
    ffmpeg.command,
    [
      '-nostdin',
      '-v',
      'error',
      '-t',
      String(MAX_ENVELOPE_SECONDS),
      '-i',
      target.path,
      '-vn',
      '-ac',
      '1',
      '-ar',
      String(ENVELOPE_PCM_RATE),
      '-f',
      'f32le',
      '-',
    ],
    { env: ffmpeg.env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
  );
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
    return buildAudioEnvelopeFromPcm(pcm, ENVELOPE_PCM_RATE, target.startSec);
  } catch {
    signal.throwIfAborted();
    return undefined;
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
