import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { extname } from 'node:path';
import { promisify } from 'node:util';
import {
  effectiveDuckGainDb,
  NARRATION_DUCKING,
  TICKS_PER_SECOND,
  type WorkDocument,
} from '@linetest/contracts';
import type { PreparedWorkScenes } from '@linetest/scene-runtime';
import { workPath } from '../../../infra/acp-policy.js';
import { STEREO_MIX_FILTER } from '../../../infra/media/ffmpeg-audio.js';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import { wavFileDuration } from '../../../infra/media/wav.js';
import { positionCutAudio } from '../cut-export.js';
import {
  AUDIO_MIX_SAMPLE_RATE,
  audioIntervals,
  audioSamples,
  audioSourceSamples,
  audioTimelineSamples,
  gainAmplitude,
  resolveAudioMix,
  type AudioMixClip,
  type OffscreenControls,
} from '../export-bridge.js';
import type { AudioInput, AudioInputsOptions, MixAdjustment } from './types.js';

export { STEREO_MIX_FILTER };

const run = promisify(execFile);

/** 两种编码器都沿用预览的取段、轨道及增益计划，文件路径只由宿主解析。 */
export function planAudioInputs(work: WorkDocument, prepared: PreparedWorkScenes) {
  return audioIntervals(prepared, work.assets, work.tracks, work.audioMix).map(
    ({ timing, asset }) => ({ ...timing, asset }),
  );
}

async function decodedVoiceDuration(
  path: string,
  ffmpeg: VerifiedFfmpeg,
  signal: AbortSignal,
): Promise<number | undefined> {
  if (extname(path).toLowerCase() === '.wav') {
    // 短于 RIFF 头、格式块和数据块最小长度的文件交由正式导出报告解码错误。
    if (statSync(path).size < 44) return undefined;
    try {
      return wavFileDuration(path) / TICKS_PER_SECOND;
    } catch {
      // 压缩 WAV 也可导入，交由本次导出的解码器确定末尾。
    }
  }
  const { stdout } = await run(
    ffmpeg.command,
    [
      '-v',
      'error',
      '-nostdin',
      '-progress',
      'pipe:1',
      '-stats_period',
      '3600',
      '-i',
      path,
      '-map',
      '0:a:0',
      '-af',
      `aresample=${AUDIO_MIX_SAMPLE_RATE},asetpts=N/SR/TB`,
      '-c:a',
      'pcm_f32le',
      '-f',
      'null',
      '-',
    ],
    { env: ffmpeg.env, signal, killSignal: 'SIGKILL', windowsHide: true },
  );
  // 无输出样本时 FFmpeg 的结束进度报告 N/A。读解码后的样本时钟，避开容器估算时长。
  const end = [...stdout.matchAll(/^out_time_us=(\d+|N\/A)$/gm)].at(-1)?.[1];
  if (end === undefined) throw new Error('无法确定人声音频的解码时长：' + path);
  return end === 'N/A' ? 0 : Number(end) / 1_000_000;
}

/** 解析宿主文件路径。FFmpeg 导出以实际人声长度重建闪避，离屏端在自己解码后完成同一步骤。 */
export async function audioInputs(
  work: WorkDocument,
  prepared: PreparedWorkScenes,
  directory: string,
  options: AudioInputsOptions,
): Promise<AudioInput[]> {
  const { signal, ffmpeg, heartbeat, resolvePreviewAudio, cut } = options;
  // 精剪的多段旁白共用同一份原声，每次混音只完整验一次指纹。
  const paths = new Map<string, string>();
  const inputs = audioIntervals(prepared, work.assets, work.tracks, work.audioMix).map(
    ({ asset, timing }) => ({ asset, clip: timing }),
  );
  // 先投影到交付版，避免读取被剪掉的文件。只在最终坐标系按解码 EOF 重建一次闪避。
  const selected = cut
    ? cut.audio.flatMap((window) => {
        const part = sliceAudioInputsForWindow(inputs, window.startSeconds, window.endSeconds);
        for (const { clip } of part) positionCutAudio(clip, window);
        return part;
      })
    : inputs;
  const entries = selected.map(({ asset, clip: timing }) => {
    const cached = paths.get(asset.id);
    if (cached) return { timing, path: cached };
    const path =
      asset.location.kind === 'archived'
        ? workPath(directory, resolvePreviewAudio?.(asset.id) ?? asset.location.path)
        : asset.location.path;
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) {
      throw new Error('音频文件不可用：' + path);
    }
    paths.set(asset.id, path);
    return { timing, path };
  });
  const gain = effectiveDuckGainDb(work.audioMix);
  // 拼接后，原片中从未相遇的旁白和音乐也可能在释放区间内相接。
  if (
    !ffmpeg ||
    !gain ||
    !entries.some(({ timing }) => (cut ? !timing.voice : timing.duckWindows))
  ) {
    return entries.map(({ timing, path }) => ({ clip: timing, path }));
  }
  const durations = new Map<string, number | undefined>();
  for (const { path, timing } of entries) {
    signal.throwIfAborted();
    if (timing.voice && !durations.has(path)) {
      heartbeat?.();
      durations.set(path, await decodedVoiceDuration(path, ffmpeg, signal));
    }
  }
  const decoded = entries.map((entry) => {
    const decodedDuration = durations.get(entry.path);
    return decodedDuration === undefined ? entry : { ...entry, decodedDuration };
  });
  return resolveAudioMix(decoded, gain).map(({ timing, path }) => ({ clip: timing, path }));
}

function buildPanFilter(gain: AudioMixClip['gains'][number]): string[] {
  if (gain.pan === undefined) return [];
  const [from, to] = typeof gain.pan === 'number' ? [gain.pan, gain.pan] : gain.pan;
  if (from === 0 && to === 0) return [];
  const start = gain.startSeconds;
  const dur = Math.max(1e-6, gain.endSeconds - start);
  const origin = start < 0 ? `(${start})` : `${start}`;
  const pExpr =
    from === to ? `${from}` : `clip(${from}+(${to - from})*clip((t-${origin})/${dur},0,1),-1,1)`;
  // 与 W3C Web Audio StereoPannerNode 立体声恒功率规则一致：p=0 保持单位增益，-1 全左、+1 全右。
  const left = `val(0)*if(gt(${pExpr},0),cos(${pExpr}*PI/2),1)+val(1)*if(lt(${pExpr},0),cos((${pExpr}+1)*PI/2),0)`;
  const right = `val(1)*if(lt(${pExpr},0),sin((${pExpr}+1)*PI/2),1)+val(0)*if(gt(${pExpr},0),sin(${pExpr}*PI/2),0)`;
  return [`aeval='${left}|${right}':c=stereo`];
}

function buildGainFilter(gain: AudioMixClip['gains'][number]): string {
  const { startSeconds: start, endSeconds: end, fadeInSeconds, fadeOutSeconds } = gain;
  const origin = start < 0 ? `(${start})` : start;
  const attack = fadeInSeconds ? `clip((t-${origin})/${fadeInSeconds},0,1)` : '1';
  const release = fadeOutSeconds ? `clip((${end}-t)/${fadeOutSeconds},0,1)` : '1';
  // 每个效果窗内从零淡变，窗外保持单位增益；串联后重叠窗逐采样相乘。
  const active = `gte(t,${start})*lt(t,${end})`;
  return `aeval='val(ch)*if(${active},${gainAmplitude(gain.gainDb)}*min(${attack},${release}),1)':c=same`;
}

function buildDuckFilter(
  window: { startSeconds: number; endSeconds: number },
  originSec: number,
  duckGainDb: number,
): string {
  const start = window.startSeconds - originSec;
  const end = window.endSeconds - originSec;
  const attack = Math.min(NARRATION_DUCKING.attackSeconds, end - start);
  const depth = 1 - gainAmplitude(duckGainDb);
  return `aeval='val(ch)*(1-${depth}*clip((t-(${start}))/${attack},0,1)*(1-clip((t-(${end}))/${NARRATION_DUCKING.releaseSeconds},0,1)))':c=same`;
}

function buildClipFilterChain(clip: AudioMixClip, index: number, firstInput: number): string {
  const source = audioSourceSamples(clip);
  const timeline = audioTimelineSamples(clip);
  const duration = timeline.end - timeline.start;
  const phase = timeline.phase;
  // aloop 会把登记上限收紧到实际 EOF。先循环再跳过累计相位，效果等同按实际周期取模。
  const take = clip.loop
    ? Math.min(source.length, phase + duration, 2_147_483_647)
    : Math.min(source.length, duration);
  const trackGainDb = clip.trackGainDb ?? 0;
  const duckGainDb = clip.duckGainDb ?? 0;
  const originSec = timeline.start / AUDIO_MIX_SAMPLE_RATE;
  const chain = [
    'aresample=' + AUDIO_MIX_SAMPLE_RATE,
    'atrim=start_sample=' + source.start + ':end_sample=' + (source.start + take),
    'asetpts=N/SR/TB',
    STEREO_MIX_FILTER,
    // aeval 输出双精度，循环缓冲和后续混音只需 Web Audio 的 32 位浮点样本。
    'aformat=channel_layouts=stereo:sample_fmts=fltp',
    ...(clip.loop && take > 0
      ? [
          'aloop=loop=-1:size=' + take,
          'atrim=start_sample=' + phase + ':end_sample=' + (phase + duration),
          'asetpts=N/SR/TB',
        ]
      : []),
    ...(trackGainDb === 0 ? [] : ['volume=' + trackGainDb + 'dB']),
    ...clip.gains.flatMap((g) => [buildGainFilter(g), ...buildPanFilter(g)]),
    ...(duckGainDb === 0 ? [] : (clip.duckWindows ?? [])).map((w) =>
      buildDuckFilter(w, originSec, duckGainDb),
    ),
    'adelay=' + timeline.start + 'S:all=1',
  ];
  return `[${index + firstInput}:a:0]${chain.join(',')}[a${index}]`;
}

/** 首遍测量只读音频，编码时第 0 路留给视频。两遍共用取段、循环、闪避和最终样本窗口。 */
export function mixFilterArgs(inputs: AudioInput[], firstInput: 0 | 1, tail: string[]): string[] {
  const filters = inputs.map(({ clip }, i) => buildClipFilterChain(clip, i, firstInput));
  const labels = inputs.map((_, i) => '[a' + i + ']').join('');
  const chain = [labels + 'amix=inputs=' + inputs.length + ':normalize=0', ...tail];
  filters.push(chain.join(',') + '[mix]');
  return [...inputs.flatMap(({ path }) => ['-i', path]), '-filter_complex', filters.join(';')];
}

/** 单独混音保留自然长度，成片按最终样本数补静音或截尾，重建连续的零起点时钟。 */
export function fitMix(samples: number | undefined): string[] {
  return samples === undefined
    ? []
    : ['apad=whole_len=' + samples, 'atrim=end_sample=' + samples, 'asetpts=N/SR/TB'];
}

/** 限幅时四倍采样覆盖采样间峰值，关闭自动补偿增益并消除前瞻延迟。 */
export function audioArgs(
  inputs: AudioInput[],
  adjustment: MixAdjustment | undefined,
  outputSamples?: number,
): string[] {
  if (!inputs.length) return ['-map', '0:v:0', '-an'];
  const tail = fitMix(outputSamples);
  if (adjustment?.gainDb) tail.push('volume=' + adjustment.gainDb + 'dB');
  if (adjustment?.limitPeak) {
    // 给重采样与 AAC 编码后的峰值回弹留半分贝余量。
    tail.push(
      'aresample=192000',
      'alimiter=limit=' + 10 ** (-2 / 20) + ':level=false:latency=true',
      'aresample=48000',
      ...fitMix(outputSamples),
    );
  }
  return [...mixFilterArgs(inputs, 1, tail), '-map', '0:v:0', '-map', '[mix]', '-c:a', 'aac'];
}

function sliceGainEnvelopes(
  gains: AudioMixClip['gains'],
  trimHead: number,
  durationSeconds: number,
): AudioMixClip['gains'] {
  return gains
    .map((g) => {
      if (g.endSeconds <= trimHead || g.startSeconds >= trimHead + durationSeconds) return;
      // 淡变途中截取时保留原包络起止点，按实际相位继续，不从零重新起音。
      if (g.fadeInSeconds || g.fadeOutSeconds) {
        return {
          ...g,
          startSeconds: g.startSeconds - trimHead,
          endSeconds: g.endSeconds - trimHead,
        };
      }
      const gStart = Math.max(0, g.startSeconds - trimHead);
      const gEnd = Math.min(durationSeconds, g.endSeconds - trimHead);
      return gEnd > gStart ? { ...g, startSeconds: gStart, endSeconds: gEnd } : undefined;
    })
    .filter((g): g is NonNullable<typeof g> => g !== undefined);
}

function sliceSingleAudioClip(
  clip: AudioMixClip,
  windowStartSec: number,
  windowEndSec: number,
  deferDucking: boolean,
): AudioMixClip | undefined {
  const release = NARRATION_DUCKING.releaseSeconds;
  const clipStart = clip.startSeconds;
  const clipEnd = clipStart + clip.durationSeconds;
  // WebCodecs 在离屏端解码后才知道真正的尾音。保留跨窗人声的原起点和两侧释放区间，
  // 由 scheduleClip 从零点截取可听部分，窗前已结束的人声只参与闪避。
  if (deferDucking && clip.voice) {
    return clipEnd + release > windowStartSec && clipStart < windowEndSec + release
      ? { ...clip, startSeconds: clipStart - windowStartSec }
      : undefined;
  }
  const ovStart = Math.max(clipStart, windowStartSec);
  const ovEnd = Math.min(clipEnd, windowEndSec);
  if (audioSamples(ovEnd) <= audioSamples(ovStart)) return undefined;
  const trimHead = ovStart - clipStart;
  const durationSeconds = ovEnd - ovStart;
  // 只平移，不把起音压到零点，否则起播时会重新压低底乐，或完全丢失尾音释放。
  const duckWindows = clip.duckWindows
    ?.filter((w) => w.endSeconds + release > windowStartSec && w.startSeconds < windowEndSec)
    .map((w) => ({
      startSeconds: w.startSeconds - windowStartSec,
      endSeconds: w.endSeconds - windowStartSec,
    }));
  return {
    ...clip,
    startSeconds: ovStart - windowStartSec,
    durationSeconds,
    ...(clip.loop
      ? { loopOffsetSeconds: (clip.loopOffsetSeconds ?? 0) + trimHead }
      : {
          sourceStartSeconds: clip.sourceStartSeconds + trimHead,
          sourceDurationSeconds: Math.max(0, clip.sourceDurationSeconds - trimHead),
        }),
    gains: sliceGainEnvelopes(clip.gains, trimHead, durationSeconds),
    ...(duckWindows ? { duckWindows } : {}),
  };
}

/** 按预设区间裁剪并平移混音计划，使局部临时预览片保留精确人声与闪避对齐。 */
export function sliceAudioInputsForWindow<T extends { clip: AudioMixClip }>(
  inputs: readonly T[],
  startSeconds: number,
  endSeconds: number,
  deferDucking = false,
): T[] {
  // 导出窗口也落在全片的绝对采样网格上，平移到局部零点后仍能逐样本复用原混音。
  const windowStartSec = audioSamples(startSeconds) / AUDIO_MIX_SAMPLE_RATE;
  const windowEndSec = audioSamples(endSeconds) / AUDIO_MIX_SAMPLE_RATE;
  if (windowEndSec <= windowStartSec) return [];
  const sliced: T[] = [];
  for (const input of inputs) {
    const nextClip = sliceSingleAudioClip(input.clip, windowStartSec, windowEndSec, deferDucking);
    if (nextClip) sliced.push({ ...input, clip: nextClip });
  }
  return sliced;
}

type UploadAudioCaller = <K extends 'loadAudioSourceChunk' | 'addAudioClip'>(
  method: K,
  ...args: Parameters<OffscreenControls[K]>
) => Promise<void>;

async function uploadSingleAudioSource(
  path: string,
  sourceId: number,
  call: UploadAudioCaller,
  signal: AbortSignal,
): Promise<void> {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    if (!size) throw new Error('音频源文件为空');
    const chunk = new Uint8Array(Math.min(size, 2 * 1024 * 1024));
    for (let offset = 0; offset < size;) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(chunk, 0, Math.min(chunk.length, size - offset));
      if (!bytesRead) throw new Error('音频源文件读取不完整');
      const bytes = bytesRead === chunk.length ? chunk : chunk.slice(0, bytesRead);
      await call('loadAudioSourceChunk', sourceId, size, bytes);
      offset += bytesRead;
    }
  } finally {
    await file.close();
  }
}

/** 同一路径只上传一次。串行等待每个二进制块的回执，主进程只持有一个 2 MiB 读缓冲。 */
export async function uploadAudioClips(
  inputs: readonly AudioInput[],
  call: UploadAudioCaller,
  signal: AbortSignal,
): Promise<void> {
  const sources = new Map<string, number>();
  for (const { path, clip } of inputs) {
    signal.throwIfAborted();
    let sourceId = sources.get(path);
    if (sourceId === undefined) {
      sourceId = sources.size;
      await uploadSingleAudioSource(path, sourceId, call, signal);
      sources.set(path, sourceId);
    }
    await call('addAudioClip', clip, sourceId);
  }
}
