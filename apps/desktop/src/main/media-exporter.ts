import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  effectiveDuckGainDb,
  NARRATION_DUCKING,
  TICKS_PER_SECOND,
  type ExportPreset,
  type WorkDocument,
} from '@linetest/contracts';
import type { PreparedWorkScenes } from '@linetest/scene-runtime';
import { resolveCut } from '@linetest/core';
import { planCutExport, positionCutAudio, type CutExport } from './cut-export.js';
import type { AudioMixClip, OffscreenControls } from '../offscreen/protocol.js';
import {
  AUDIO_MIX_SAMPLE_RATE,
  audioIntervals,
  audioSamples,
  audioSourceSamples,
  audioTimelineSamples,
  gainAmplitude,
  resolveAudioMix,
} from '../renderer/features/preview/audio-schedule.js';
import { publishUnique } from './video-tools/publish-tools.js';
import { OVERLAY_ENCODER_ARGS, type OverlayExport } from './overlay-export.js';
import { safeExportTitle } from './export-path.js';
import {
  ExportTimingRecorder,
  isExportTimingEnvEnabled,
  type ExportTimingReport,
} from './export-timing.js';
import { findVerifiedFfmpeg, type VerifiedFfmpeg } from './ffmpeg-bin.js';
import { workPath } from './acp-policy.js';
import { AppConfigStore } from './config-store.js';
import {
  prepareOffscreenFrames,
  withRasterizer,
  type FrameRasterizer,
  type RasterizerFactory,
} from './offscreen-renderer.js';
import { wavFileDuration } from './wav.js';
import type { PreviewAudioResolver } from './work-editor.js';

export { verifyFfmpegLicenseBanner } from './ffmpeg-license.js';
export type { ExportTimingReport } from './export-timing.js';

const run = promisify(execFile);

/** 非帧推进阶段（混音、loudnorm、封装收尾等）的心跳间隔，避免无进展看门狗误杀正常长导出。 */
const EXPORT_HEARTBEAT_INTERVAL_MS = 5_000;

/**
 * 为不推进帧进度的导出阶段提供定时心跳保活，阶段结束或中止时立即清除定时器。
 * 注意：逐帧渲染循环不包裹此辅助函数，以便真正卡帧时仍能被看门狗捕获。
 */
async function withHeartbeat<T>(
  heartbeat: (() => void) | undefined,
  signal: AbortSignal,
  stage: () => Promise<T>,
  intervalMs = EXPORT_HEARTBEAT_INTERVAL_MS,
): Promise<T> {
  if (!heartbeat) return stage();
  heartbeat();
  const timer = setInterval(() => {
    if (!signal.aborted) heartbeat();
  }, intervalMs);
  timer.unref?.();
  try {
    return await stage();
  } finally {
    clearInterval(timer);
  }
}

type Ffmpeg = VerifiedFfmpeg;
type Scenes = Awaited<ReturnType<typeof prepareOffscreenFrames>>;
type AudioInput = { clip: AudioMixClip; path: string };

/** 两种编码器都沿用预览的取段、轨道及增益计划，文件路径只由宿主解析。 */
export function planAudioInputs(work: WorkDocument, prepared: PreparedWorkScenes) {
  return audioIntervals(prepared, work.assets, work.tracks, work.audioMix).map(
    ({ timing, asset }) => ({ ...timing, asset }),
  );
}

async function decodedVoiceDuration(path: string, ffmpeg: Ffmpeg, signal: AbortSignal) {
  if (extname(path).toLowerCase() === '.wav') {
    // 短于 RIFF 头、格式块和数据块最小长度的文件交由正式导出报告解码错误。
    if (statSync(path).size < 44) return;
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
    { env: ffmpeg.env, signal, killSignal: 'SIGKILL' },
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
  signal: AbortSignal,
  ffmpeg?: Ffmpeg,
  heartbeat?: () => void,
  resolvePreviewAudio?: PreviewAudioResolver,
  cut?: CutExport,
): Promise<AudioInput[]> {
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
    if (!statSync(path, { throwIfNoEntry: false })?.isFile())
      throw new Error('音频文件不可用：' + path);
    paths.set(asset.id, path);
    return { timing, path };
  });
  const gain = effectiveDuckGainDb(work.audioMix);
  // 拼接后，原片中从未相遇的旁白和音乐也可能在释放区间内相接。
  if (!ffmpeg || !gain || !entries.some(({ timing }) => (cut ? !timing.voice : timing.duckWindows)))
    return entries.map(({ timing, path }) => ({ clip: timing, path }));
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

function normalizationTarget(preset: ExportPreset) {
  return preset.normalizeLoudness === true ? (preset.targetLufs ?? -16) : undefined;
}

/** FFmpeg 与 Web Audio 共用扬声器语义：单声道原幅复制、立体声保留，四声道和 5.1 按矩阵折叠。 */
const stereoExpressions = [0, 1]
  .map(
    (ch) =>
      `if(eq(nb_in_channels,4),0.5*(val(${ch})+val(${ch + 2})),val(${ch})+if(eq(nb_in_channels,6),sqrt(0.5)*(val(2)+val(${ch + 4})),0))`,
  )
  .join('|');
export const STEREO_MIX_FILTER = "aeval='" + stereoExpressions + "':c=stereo";

/** 为 FFmpeg 生成限长循环及逐采样混音滤镜。第 0 路输入保留给视频。 */
export function audioArgs(inputs: AudioInput[], targetLufs: number | undefined) {
  if (!inputs.length) return ['-map', '0:v:0', '-an'];
  const filters = inputs.map(({ clip }, i) => {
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
      ...clip.gains.map((gain) => {
        const { startSeconds: start, endSeconds: end, fadeInSeconds, fadeOutSeconds } = gain;
        const origin = start < 0 ? `(${start})` : start;
        const attack = fadeInSeconds ? `clip((t-${origin})/${fadeInSeconds},0,1)` : '1';
        const release = fadeOutSeconds ? `clip((${end}-t)/${fadeOutSeconds},0,1)` : '1';
        // 每个效果窗内从零淡变，窗外保持单位增益；串联后重叠窗逐采样相乘。
        const active = `gte(t,${start})*lt(t,${end})`;
        return `aeval='val(ch)*if(${active},${gainAmplitude(gain.gainDb)}*min(${attack},${release}),1)':c=same`;
      }),
      ...(duckGainDb === 0 ? [] : (clip.duckWindows ?? [])).map((window) => {
        const origin = timeline.start / AUDIO_MIX_SAMPLE_RATE;
        const start = window.startSeconds - origin;
        const end = window.endSeconds - origin;
        const attack = Math.min(NARRATION_DUCKING.attackSeconds, end - start);
        const depth = 1 - gainAmplitude(duckGainDb);
        return `aeval='val(ch)*(1-${depth}*clip((t-(${start}))/${attack},0,1)*(1-clip((t-(${end}))/${NARRATION_DUCKING.releaseSeconds},0,1)))':c=same`;
      }),
      'adelay=' + timeline.start + 'S:all=1',
    ];
    return `[${i + 1}:a:0]${chain.join(',')}[a${i}]`;
  });
  const labels = inputs.map((_, i) => '[a' + i + ']').join('');
  const loudness =
    targetLufs === undefined ? '' : `,loudnorm=I=${targetLufs}:TP=-1.5:LRA=11,aresample=48000`;
  filters.push(`${labels}amix=inputs=${inputs.length}:normalize=0${loudness}[mix]`);
  return [
    ...inputs.flatMap(({ path }) => ['-i', path]),
    '-filter_complex',
    filters.join(';'),
    '-map',
    '0:v:0',
    '-map',
    '[mix]',
    '-c:a',
    'aac',
  ];
}

/**
 * 根据目标画幅推导 Windows Media Foundation H.264 编码参数。
 * 使用 `-b:v` 控制目标码率（兼容硬件与软件 MFT 实现，与 proxy-manager 的 h264_mf 风格一致）：
 * 4K 及以上 24 Mbps，1080p 及以上 10 Mbps，720p 及以下 6 Mbps。
 */
function windowsMediaFoundationArgs(preset: ExportPreset): string[] {
  const pixels = preset.widthPx * preset.heightPx;
  const bitrateMbps = pixels >= 3840 * 2160 ? 24 : pixels >= 1920 * 1080 ? 10 : 6;
  return ['-c:v', 'h264_mf', '-b:v', `${bitrateMbps}M`];
}

/**
 * 探测并选择当前平台的视频编码器参数：
 * - darwin：先试编码 1 帧 `h264_videotoolbox -q:v 65`，失败回退 `mpeg4 -q:v 3`；
 * - win32：先试编码 1 帧 `h264_mf`（按画幅设合理码率），失败回退 `mpeg4 -q:v 3`；
 * - 其他平台：直接回退 `mpeg4 -q:v 3`。
 */
export async function resolveVideoEncoderArgs(
  ffmpeg: Ffmpeg,
  preset: ExportPreset,
  signal: AbortSignal,
  platform: NodeJS.Platform = process.platform,
): Promise<string[]> {
  const hardware =
    platform === 'darwin'
      ? ['-c:v', 'h264_videotoolbox', '-q:v', '65']
      : platform === 'win32'
        ? windowsMediaFoundationArgs(preset)
        : undefined;
  if (hardware) {
    // 实际试编码一帧可同时发现未编入系统硬件编码器和当前硬件无法创建编码会话的情况。
    try {
      await run(
        ffmpeg.command,
        [
          '-v',
          'error',
          '-f',
          'lavfi',
          '-i',
          `color=s=${preset.widthPx}x${preset.heightPx}:r=${preset.fps.numerator}/${preset.fps.denominator}`,
          '-frames:v',
          '1',
          ...hardware,
          '-f',
          'null',
          '-',
        ],
        { env: ffmpeg.env, signal, timeout: 10_000, killSignal: 'SIGKILL' },
      );
      return hardware;
    } catch {
      signal.throwIfAborted();
    }
  }
  return ['-c:v', 'mpeg4', '-q:v', '3'];
}

async function videoEncoder(ffmpeg: Ffmpeg, preset: ExportPreset, signal: AbortSignal) {
  return resolveVideoEncoderArgs(ffmpeg, preset, signal);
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
  const windowDur = Math.max(0, windowEndSec - windowStartSec);
  if (windowDur <= 0) return [];
  const sliced: T[] = [];
  const release = NARRATION_DUCKING.releaseSeconds;
  for (const input of inputs) {
    const { clip } = input;
    const clipStart = clip.startSeconds;
    const clipEnd = clipStart + clip.durationSeconds;
    // WebCodecs 在离屏端解码后才知道真正的尾音。保留跨窗人声的原起点和两侧释放区间，
    // 由 scheduleClip 从零点截取可听部分，窗前已结束的人声只参与闪避。
    if (deferDucking && clip.voice) {
      if (clipEnd + release > windowStartSec && clipStart < windowEndSec + release)
        sliced.push({ ...input, clip: { ...clip, startSeconds: clipStart - windowStartSec } });
      continue;
    }
    const ovStart = Math.max(clipStart, windowStartSec);
    const ovEnd = Math.min(clipEnd, windowEndSec);
    if (audioSamples(ovEnd) <= audioSamples(ovStart)) continue;
    const trimHead = ovStart - clipStart;
    const durationSeconds = ovEnd - ovStart;
    const gains = clip.gains
      .map((g) => {
        if (g.endSeconds <= trimHead || g.startSeconds >= trimHead + durationSeconds) return;
        // 淡变途中截取时保留原包络起止点，按实际相位继续，不从零重新起音。
        if (g.fadeInSeconds || g.fadeOutSeconds)
          return {
            ...g,
            startSeconds: g.startSeconds - trimHead,
            endSeconds: g.endSeconds - trimHead,
          };
        const gStart = Math.max(0, g.startSeconds - trimHead);
        const gEnd = Math.min(durationSeconds, g.endSeconds - trimHead);
        return gEnd > gStart ? { ...g, startSeconds: gStart, endSeconds: gEnd } : undefined;
      })
      .filter((g): g is NonNullable<typeof g> => g !== undefined);
    // 只平移，不把起音压到零点，否则起播时会重新压低底乐，或完全丢失尾音释放。
    const duckWindows = clip.duckWindows
      ?.filter((w) => w.endSeconds + release > windowStartSec && w.startSeconds < windowEndSec)
      .map((w) => ({
        startSeconds: w.startSeconds - windowStartSec,
        endSeconds: w.endSeconds - windowStartSec,
      }));
    const nextClip: AudioMixClip = {
      ...clip,
      startSeconds: ovStart - windowStartSec,
      durationSeconds,
      ...(clip.loop
        ? { loopOffsetSeconds: (clip.loopOffsetSeconds ?? 0) + trimHead }
        : {
            sourceStartSeconds: clip.sourceStartSeconds + trimHead,
            sourceDurationSeconds: Math.max(0, clip.sourceDurationSeconds - trimHead),
          }),
      gains,
      ...(duckWindows ? { duckWindows } : {}),
    };
    sliced.push({ ...input, clip: nextClip });
  }
  return sliced;
}

async function writeFrames(
  scenes: Scenes,
  rasterizer: FrameRasterizer,
  signal: AbortSignal,
  write: (frame: number, png: Buffer, changed: boolean) => Promise<void>,
  progress: (fraction: number) => void,
  preferFastCanvasEncode = false,
  startFrame = 0,
  endFrame = scenes.totalFrames,
  timing?: ExportTimingRecorder,
) {
  const safeStart = Math.max(0, startFrame);
  const safeEnd = Math.max(safeStart + 1, endFrame);
  const total = safeEnd - safeStart;
  timing?.setTotalFrames(total);
  let previousHtml: string | undefined, png: Buffer | undefined;
  for (let offset = 0; offset < total; offset++) {
    const index = safeStart + offset;
    signal.throwIfAborted();
    const frame = timing
      ? await timing.measure('evalFrameMs', () =>
          scenes.evaluateAt(index, 'export', rasterizer.callPage),
        )
      : await scenes.evaluateAt(index, 'export', rasterizer.callPage);
    if (preferFastCanvasEncode && safeStart === 0 && (await frame.encodeSurface())) {
      // 通用位图复用只覆盖连续的通用静帧；从直通切回时重新提交 PNG。
      previousHtml = undefined;
      png = undefined;
      timing?.recordRenderedFrame();
    } else {
      const html = await frame.renderHtml();
      // Chromium 静止时可能没有新 paint；重复送入同一位图，不能据重绘次数推算时长。
      const changed = html !== previousHtml;
      if (changed || !png) {
        png = await rasterizer.capture(html);
        timing?.recordRenderedFrame();
      } else {
        timing?.recordReusedFrame();
      }
      signal.throwIfAborted();
      const currentPng = png;
      if (timing) {
        await timing.measure('pipeWriteMs', () => write(offset, currentPng, changed));
      } else {
        await write(offset, currentPng, changed);
      }
      previousHtml = html;
    }
    progress((offset + 1) / total);
  }
}

type ExportContext = {
  scenes: Scenes;
  preset: ExportPreset;
  overlay?: OverlayExport;
  audio: AudioInput[];
  duckGainDb: number;
  temp: string;
  signal: AbortSignal;
  progress: (fraction: number) => void;
  heartbeat?: (() => void) | undefined;
  rasterizer?: RasterizerFactory | undefined;
  startFrame: number;
  endFrame: number;
  timing?: ExportTimingRecorder | undefined;
};

/** FFmpeg 原始像素管道的异步写队列上限（帧数与字节数），实现截帧与写管流水线并行同时严控内存。 */
const MAX_PIPE_IN_FLIGHT_WRITES = 4;
const MAX_PIPE_PENDING_BYTES = 48 * 1024 * 1024;

/** FFmpeg 视频标准输入管道模式：`raw-bgra` 为原始像素零 PNG 极速路径，`png` 为兼容回退路径。 */
export type FfmpegVideoPipeFormat = 'raw-bgra' | 'png';

/** 构造 FFmpeg 视频标准输入参数，确保 `raw-bgra` 与 `png` 两种管道均使用精确有理数帧率。 */
export function buildFfmpegVideoInputArgs(
  preset: ExportPreset,
  format: FfmpegVideoPipeFormat,
): string[] {
  const fps = `${preset.fps.numerator}/${preset.fps.denominator}`;
  if (format === 'raw-bgra') {
    return [
      '-f',
      'rawvideo',
      '-pix_fmt',
      'bgra',
      '-s',
      `${preset.widthPx}x${preset.heightPx}`,
      '-r',
      fps,
      '-i',
      '-',
    ];
  }
  return ['-f', 'image2pipe', '-vcodec', 'png', '-r', fps, '-i', '-'];
}

/**
 * 有界异步管道写入器：在不超过 `maxInFlight` 帧与 `maxPendingBytes` 字节的前提下，
 * 允许渲染下一帧与写入当前帧到 FFmpeg stdin 流水线重叠；取消或写入失败时立即中止并不留未处理拒绝。
 */
function createBoundedPipeWriter(
  stdin: NodeJS.WritableStream,
  signal: AbortSignal,
  maxInFlight = MAX_PIPE_IN_FLIGHT_WRITES,
  maxPendingBytes = MAX_PIPE_PENDING_BYTES,
) {
  const queue: Promise<void>[] = [];
  let pendingBytes = 0;
  let firstError: Error | undefined;

  const waitWithAbort = (promise: Promise<void>): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      const onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });

  return {
    async write(chunk: Buffer): Promise<void> {
      if (firstError) throw firstError;
      signal.throwIfAborted();
      while (
        queue.length >= maxInFlight ||
        (queue.length > 0 && pendingBytes + chunk.byteLength > maxPendingBytes)
      ) {
        const oldest = queue[0];
        if (!oldest) break;
        await waitWithAbort(oldest);
        if (firstError) throw firstError;
      }
      signal.throwIfAborted();
      pendingBytes += chunk.byteLength;
      const task = new Promise<void>((resolve, reject) => {
        stdin.write(chunk, (error) => {
          pendingBytes = Math.max(0, pendingBytes - chunk.byteLength);
          const idx = queue.indexOf(task);
          if (idx >= 0) queue.splice(idx, 1);
          if (error) {
            firstError ??= error;
            reject(error);
          } else {
            resolve();
          }
        });
      });
      // 防止取消或后续帧失败时队内并发写触发 unhandledRejection。
      task.catch(() => {});
      queue.push(task);
    },
    async flush(): Promise<void> {
      while (queue.length > 0) {
        const oldest = queue[0];
        if (!oldest) break;
        await waitWithAbort(oldest);
        if (firstError) throw firstError;
      }
      if (firstError) throw firstError;
      signal.throwIfAborted();
    },
  };
}

/** 构造 FFmpeg 完整命令行参数（供生产编码与单元测试共用）。 */
export function buildFfmpegEncodeArgs(
  preset: ExportPreset,
  pipeFormat: FfmpegVideoPipeFormat,
  audio: AudioInput[],
  videoEncoderArgs: readonly string[],
  tempPath: string,
  pixelFormat = 'yuv420p',
): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-progress',
    'pipe:1',
    '-y',
    ...buildFfmpegVideoInputArgs(preset, pipeFormat),
    ...audioArgs(audio, normalizationTarget(preset)),
    ...videoEncoderArgs,
    '-pix_fmt',
    pixelFormat,
    '-movflags',
    '+faststart',
    tempPath,
  ];
}

function unwrapRawCapture(result: Buffer | { readonly bytes: Buffer; readonly reused: boolean }): {
  bytes: Buffer;
  reused: boolean;
} {
  return Buffer.isBuffer(result) ? { bytes: result, reused: false } : result;
}

function raceAbort<T>(signal: AbortSignal, task: Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    task.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

async function writeFramesRaw(
  scenes: Scenes,
  rasterizer: FrameRasterizer,
  captureRaw: NonNullable<FrameRasterizer['captureRaw']>,
  signal: AbortSignal,
  write: (frame: number, bytes: Buffer, changed: boolean) => Promise<void>,
  progress: (fraction: number) => void,
  startFrame = 0,
  endFrame = scenes.totalFrames,
  timing?: ExportTimingRecorder,
) {
  const safeStart = Math.max(0, startFrame);
  const safeEnd = Math.max(safeStart + 1, endFrame);
  const total = safeEnd - safeStart;
  timing?.setTotalFrames(total);
  let previousHtml: string | undefined;
  let cachedBytes: Buffer | undefined;
  for (let offset = 0; offset < total; offset++) {
    const index = safeStart + offset;
    signal.throwIfAborted();
    const frame = timing
      ? await timing.measure('evalFrameMs', () =>
          scenes.evaluateAt(index, 'export', rasterizer.callPage),
        )
      : await scenes.evaluateAt(index, 'export', rasterizer.callPage);
    const inlinePlan = await frame.renderInlinePlan();
    let changed: boolean;
    if (inlinePlan && inlinePlan.surfaces.length > 0) {
      // 含动态 Canvas 2D / Three.js 表面：在离屏页就地挂载绘制并直接抓取原始 BGRA；
      // 若外层 HTML 与全部表面逐像素未变，直接复用上一帧 BGRA 位图跳过 paint 与读回。
      const captured = unwrapRawCapture(await captureRaw(inlinePlan.html, inlinePlan.surfaces));
      cachedBytes = captured.bytes;
      previousHtml = undefined;
      changed = !captured.reused;
      if (captured.reused) timing?.recordReusedFrame();
      else timing?.recordRenderedFrame();
    } else {
      const html = inlinePlan ? inlinePlan.html : await frame.renderHtml();
      changed = html !== previousHtml;
      if (changed || !cachedBytes) {
        const captured = unwrapRawCapture(await captureRaw(html));
        cachedBytes = captured.bytes;
        if (captured.reused) timing?.recordReusedFrame();
        else timing?.recordRenderedFrame();
      } else {
        timing?.recordReusedFrame();
      }
      previousHtml = html;
    }
    signal.throwIfAborted();
    const currentBytes = cachedBytes;
    if (timing) {
      await timing.measure('pipeWriteMs', () => write(offset, currentBytes, changed));
    } else {
      await write(offset, currentBytes, changed);
    }
    progress((offset + 1) / total);
  }
}

async function spawnFfmpegAndEncode(
  ffmpeg: Ffmpeg,
  ctx: ExportContext,
  video: readonly string[],
  rasterizer: FrameRasterizer,
  pipeFormat: FfmpegVideoPipeFormat,
  registerCleanup?: (cleanup: () => Promise<void>) => void,
) {
  const { preset, signal, timing } = ctx;
  timing?.setPipeline(pipeFormat === 'raw-bgra' ? 'ffmpeg-raw-bgra' : 'ffmpeg-png');
  const child = spawn(
    ffmpeg.command,
    buildFfmpegEncodeArgs(
      preset,
      pipeFormat,
      ctx.audio,
      video,
      ctx.temp,
      ctx.overlay ? 'yuva444p10le' : undefined,
    ),
    { env: ffmpeg.env, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  // 消费 FFmpeg 进度输出并顺带触发心跳，避免 stdout 缓冲区写满阻塞子进程。
  child.stdout.on('data', () => {
    ctx.heartbeat?.();
  });
  let diagnostics = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    diagnostics = (diagnostics + chunk).slice(-8192);
    ctx.heartbeat?.();
  });
  const failure = new AbortController();
  const active = AbortSignal.any([signal, failure.signal]);
  child.on('error', (error) => failure.abort(error));
  child.stdin.on('error', (error) => failure.abort(error));
  const closed = new Promise<void>((resolve) =>
    child.once('close', (code) => {
      if (code !== 0) failure.abort(new Error('FFmpeg 编码失败：' + (diagnostics.trim() || code)));
      resolve();
    }),
  );
  // 取消、超时或光栅化失败先关闭输入并发送 SIGTERM；不响应的编码器在半秒后强制退出。
  let forceKill: NodeJS.Timeout | undefined;
  const stop = () => {
    if (child.exitCode !== null || child.signalCode !== null || forceKill) return;
    child.stdin.destroy();
    child.kill('SIGTERM');
    forceKill = setTimeout(() => child.kill('SIGKILL'), 500);
  };
  active.addEventListener('abort', stop, { once: true });
  registerCleanup?.(async () => {
    stop();
    await closed;
    clearTimeout(forceKill);
  });
  try {
    if (pipeFormat === 'raw-bgra' && rasterizer.captureRaw) {
      const writer = createBoundedPipeWriter(child.stdin, active);
      await raceAbort(
        active,
        writeFramesRaw(
          ctx.scenes,
          rasterizer,
          rasterizer.captureRaw,
          active,
          (_index, bytes) => writer.write(bytes),
          ctx.progress,
          ctx.startFrame,
          ctx.endFrame,
          timing,
        ),
      );
      if (timing) {
        await timing.measure('pipeWriteMs', () => writer.flush());
      } else {
        await writer.flush();
      }
    } else {
      await raceAbort(
        active,
        writeFrames(
          ctx.scenes,
          rasterizer,
          active,
          (_index, png) =>
            new Promise<void>((resolve, reject) => {
              child.stdin.write(png, (error) => (error ? reject(error) : resolve()));
            }),
          ctx.progress,
          false,
          ctx.startFrame,
          ctx.endFrame,
          timing,
        ),
      );
    }
    child.stdin.end();
    // 收尾阶段包含编码器排空、混音、loudnorm 响度归一化与 +faststart 重排，帧进度已停止增长，持续心跳保活。
    await withHeartbeat(ctx.heartbeat, active, () =>
      timing ? timing.measure('finalizeMs', () => closed) : closed,
    );
    active.throwIfAborted();
  } catch (error) {
    stop();
    await closed;
    signal.throwIfAborted();
    if (diagnostics.trim())
      throw new Error('FFmpeg 编码失败：' + diagnostics.trim(), { cause: error });
    throw error;
  } finally {
    clearTimeout(forceKill);
    active.removeEventListener('abort', stop);
  }
}

async function encodeWithFfmpeg(ffmpeg: Ffmpeg, ctx: ExportContext) {
  const { preset, signal, timing } = ctx;
  const video = ctx.overlay
    ? OVERLAY_ENCODER_ARGS
    : await withHeartbeat(ctx.heartbeat, signal, () =>
        timing
          ? timing.measure('prepareMs', () => videoEncoder(ffmpeg, preset, signal))
          : videoEncoder(ffmpeg, preset, signal),
      );
  signal.throwIfAborted();
  let usedRawFastPath = false;
  let pendingChildCleanup: (() => Promise<void>) | undefined;
  const registerCleanup = (cleanup: () => Promise<void>) => {
    pendingChildCleanup = cleanup;
  };
  const drainChild = async () => {
    const cleanup = pendingChildCleanup;
    pendingChildCleanup = undefined;
    if (cleanup) await cleanup();
  };
  try {
    await withRasterizer(
      preset,
      signal,
      async (rasterizer) => {
        // Chromium 位图是预乘 BGRA。透明导出走 NativeImage 的 PNG 编码解除预乘，直通颜色只换算一次。
        if (!ctx.overlay && typeof rasterizer.captureRaw === 'function') {
          usedRawFastPath = true;
          await spawnFfmpegAndEncode(ffmpeg, ctx, video, rasterizer, 'raw-bgra', registerCleanup);
        } else {
          await spawnFfmpegAndEncode(ffmpeg, ctx, video, rasterizer, 'png', registerCleanup);
        }
      },
      ctx.rasterizer,
      timing,
    );
    pendingChildCleanup = undefined;
  } catch (error) {
    // 无论取消、超时还是异常，必须先等 FFmpeg 子进程彻底退出再清理临时文件或回退。
    await drainChild();
    signal.throwIfAborted();
    if (!usedRawFastPath) throw error;
    // 新原始像素路径异常时自动回退旧 PNG 管道并记录原因，保障成片可靠产出。
    const reason = error instanceof Error ? error.message : String(error);
    timing?.setFallbackReason(reason);
    process.stderr.write(
      `[linetest-export] 原始 BGRA 极速导出路径失败，自动回退 PNG 管道：${reason}\n`,
    );
    ctx.heartbeat?.();
    rmSync(ctx.temp, { force: true });
    closeSync(openSync(ctx.temp, 'wx', 0o600));
    try {
      await withRasterizer(
        preset,
        signal,
        (rasterizer) =>
          spawnFfmpegAndEncode(ffmpeg, ctx, video, rasterizer, 'png', registerCleanup),
        ctx.rasterizer,
        timing,
      );
      pendingChildCleanup = undefined;
    } catch (fallbackError) {
      await drainChild();
      throw fallbackError;
    }
  }
}

/** 同一路径只上传一次。串行等待每个二进制块的回执，主进程只持有一个 2 MiB 读缓冲。 */
export async function uploadAudioClips(
  inputs: readonly AudioInput[],
  call: <K extends 'loadAudioSourceChunk' | 'addAudioClip'>(
    method: K,
    ...args: Parameters<OffscreenControls[K]>
  ) => Promise<void>,
  signal: AbortSignal,
) {
  const sources = new Map<string, number>();
  for (const { path, clip } of inputs) {
    signal.throwIfAborted();
    let sourceId = sources.get(path);
    if (sourceId === undefined) {
      sourceId = sources.size;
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
      sources.set(path, sourceId);
    }
    await call('addAudioClip', clip, sourceId);
  }
}

async function encodeWithWebCodecs(ctx: ExportContext) {
  const { preset, signal, timing } = ctx;
  timing?.setPipeline('webcodecs');
  try {
    await withRasterizer(
      preset,
      signal,
      async (rasterizer) => {
        const call = rasterizer.callPage;
        if (!call) throw new Error('离屏窗口没有编码接口');
        const targetLufs = normalizationTarget(preset);
        ctx.heartbeat?.();
        await call('encodeMp4WebCodecs', {
          widthPx: preset.widthPx,
          heightPx: preset.heightPx,
          fpsNumerator: preset.fps.numerator,
          fpsDenominator: preset.fps.denominator,
          totalFrames: Math.max(1, ctx.endFrame - ctx.startFrame),
          hasAudio: ctx.audio.length > 0,
          duckGainDb: ctx.duckGainDb,
          ...(targetLufs === undefined ? {} : { targetLufs }),
        });
        await writeFrames(
          ctx.scenes,
          rasterizer,
          signal,
          (index, png, changed) =>
            call(
              'addVideoFrame',
              index,
              ...(changed ? [new Uint8Array(png.buffer, png.byteOffset, png.byteLength)] : []),
            ),
          ctx.progress,
          preset.preferFastCanvasEncode !== false,
          ctx.startFrame,
          ctx.endFrame,
          timing,
        );
        // 音频加载、OfflineAudioContext 离线混音、响度归一化、MP4 封装收尾与分块读取不推进帧进度，定期心跳保活。
        const finalize = async () => {
          // 音频在全部视频帧送完后再装入 OfflineAudioContext，降低长视频导出期间的峰值内存占用。
          await uploadAudioClips(ctx.audio, call, signal);
          const size = await call('finishMp4');
          if (!Number.isSafeInteger(size) || size <= 0) throw new Error('离屏编码未产出 MP4');
          // 有界分块跨进程传输，避免大成片超过单条 IPC 消息上限。
          for (let offset = 0; offset < size; offset += 512 * 1024) {
            ctx.heartbeat?.();
            const length = Math.min(size - offset, 512 * 1024);
            const bytes = Buffer.from(await call('readMp4Chunk', offset, length), 'base64');
            signal.throwIfAborted();
            if (bytes.length !== length) throw new Error('MP4 数据传输不完整');
            appendFileSync(ctx.temp, bytes);
          }
        };
        await withHeartbeat(ctx.heartbeat, signal, () =>
          timing ? timing.measure('finalizeMs', finalize) : finalize(),
        );
      },
      ctx.rasterizer,
      timing,
    );
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(
      '未找到外部 FFmpeg，WebCodecs 导出失败：' +
        (error instanceof Error ? error.message : String(error)),
      { cause: error },
    );
  }
}

let lastTimestamp = 0;
function defaultOutputPath(directory: string, workTitle: string) {
  const title = safeExportTitle(workTitle);
  // 同一毫秒内可发起多个后台任务，默认文件名也要保留各次导出的结果。
  let path: string;
  do {
    lastTimestamp = Math.max(Date.now(), lastTimestamp + 1);
    path = workPath(directory, `exports/${title}-${lastTimestamp}.mp4`);
  } while (existsSync(path));
  return path;
}

/** 按有理数帧率重新解析时间轴。临时文件刷盘后，显式成片路径以 rename 替换，默认名与包装层独占发布。 */
export async function exportWorkToMp4(
  work: WorkDocument,
  preset: ExportPreset,
  outputPath: string | undefined,
  signal: AbortSignal,
  progress: (fraction: number) => void,
  workDirectory: string,
  options: {
    ffmpegPath?: string | null;
    exclusive?: boolean;
    overlay?: OverlayExport;
    rasterizer?: RasterizerFactory;
    cutId?: string;
    clipWindow?: { startFrame: number; endFrame: number; includeAudio?: boolean };
    resolvePreviewAudio?: PreviewAudioResolver;
    stagedSources?: ReadonlyMap<string, string>;
    heartbeat?: () => void;
    /** 可选开启阶段计时；开启或设置 `LINETEST_EXPORT_TIMING=1` 后，导出完成时经 `onTiming` 回传耗时分布。 */
    timingEnabled?: boolean;
    onTiming?: (report: ExportTimingReport) => void;
  } = {},
): Promise<string> {
  signal.throwIfAborted();
  const heartbeat = options.heartbeat;
  const timing =
    options.timingEnabled || options.onTiming || isExportTimingEnvEnabled()
      ? new ExportTimingRecorder()
      : undefined;
  const path = outputPath
    ? resolve(outputPath)
    : defaultOutputPath(workDirectory, work.metadata.title);
  const { overlay } = options;
  const viewport = overlay ? { ...preset, overlayClipIds: overlay.clipIds } : preset;
  const extension = overlay ? '.mov' : '.mp4';
  if (extname(path).toLowerCase() !== extension)
    throw new Error('成片路径必须以 ' + extension + ' 结尾');
  // 宿主显式传 null 表示已清空偏好，不再次读取磁盘；旧调用方仍可省略配置。
  const preferredFfmpeg =
    options.ffmpegPath === undefined ? new AppConfigStore().read().ffmpegPath : options.ffmpegPath;
  const prepareStage = async () => {
    const ffmpeg = await withHeartbeat(heartbeat, signal, () =>
      findVerifiedFfmpeg(preferredFfmpeg ?? undefined, signal),
    );
    if (overlay && !ffmpeg)
      throw new Error('透明包装层需要支持 prores_ks 的 LGPL FFmpeg，WebCodecs 不支持 ProRes 4444');
    if (overlay && options.cutId) throw new Error('精华版暂不支持只导出透明包装层');
    const cut = options.cutId
      ? planCutExport(resolveCut(work, options.cutId), preset.fps, options.clipWindow)
      : undefined;
    const original = await withHeartbeat(heartbeat, signal, () =>
      prepareOffscreenFrames(
        { ...work, fps: preset.fps },
        viewport,
        signal,
        workDirectory,
        true,
        ffmpeg,
        options.stagedSources,
        timing,
        overlay,
        cut,
      ),
    );
    // 原始帧号只进画面求值，写管、编码时间戳和进度仍用连续的输出帧号。
    const scenes: Scenes = cut
      ? {
          ...original,
          totalFrames: cut.totalFrames,
          evaluateAt: (frame, purpose, call) =>
            original.evaluateAt(cut.sourceFrame(frame), purpose, call),
        }
      : original;
    const startFrame = Math.max(0, options.clipWindow?.startFrame ?? 0);
    const requestedEnd = options.clipWindow?.endFrame ?? scenes.totalFrames;
    const endFrame = Math.max(
      startFrame + 1,
      cut ? Math.min(requestedEnd, cut.totalFrames) : requestedEnd,
    );
    const rawAudio =
      overlay || options.clipWindow?.includeAudio === false
        ? []
        : await withHeartbeat(heartbeat, signal, () =>
            audioInputs(
              work,
              scenes.prepared,
              workDirectory,
              signal,
              ffmpeg,
              heartbeat,
              options.clipWindow ? options.resolvePreviewAudio : undefined,
              cut,
            ),
          );
    const rate = preset.fps.denominator > 0 ? preset.fps.numerator / preset.fps.denominator : 30;
    const audio = options.clipWindow
      ? sliceAudioInputsForWindow(rawAudio, startFrame / rate, endFrame / rate, !ffmpeg)
      : rawAudio;
    return { ffmpeg, scenes, startFrame, endFrame, audio };
  };
  const { ffmpeg, scenes, startFrame, endFrame, audio } = timing
    ? await timing.measure('prepareMs', prepareStage)
    : await prepareStage();
  signal.throwIfAborted();
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), '.' + basename(path) + '.' + randomUUID() + '.tmp' + extension);
  closeSync(openSync(temp, 'wx', 0o600));
  try {
    const ctx: ExportContext = {
      scenes,
      // 画布直出会把原片帧号用作时间戳；精华版走同一离屏合成器的连续编码入口。
      preset: options.cutId ? { ...viewport, preferFastCanvasEncode: false } : viewport,
      ...(overlay && { overlay }),
      audio,
      duckGainDb: effectiveDuckGainDb(work.audioMix),
      temp,
      signal,
      progress,
      heartbeat,
      rasterizer: options.rasterizer,
      startFrame,
      endFrame,
      timing,
    };
    if (ffmpeg) await encodeWithFfmpeg(ffmpeg, ctx);
    else await encodeWithWebCodecs(ctx);
    signal.throwIfAborted();
    heartbeat?.();
    if (!statSync(temp).size) throw new Error('编码器未写入成片');
    const fd = openSync(temp, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const exclusive = overlay || options.exclusive || !outputPath;
    const written = exclusive ? publishUnique(path, (target) => linkSync(temp, target)) : path;
    if (!exclusive) renameSync(temp, path);
    if (timing) {
      const report = timing.snapshot();
      options.onTiming?.(report);
      if (isExportTimingEnvEnabled() && !options.onTiming) {
        process.stderr.write('[linetest-export-timing] ' + JSON.stringify(report) + '\n');
      }
    }
    return written;
  } finally {
    // 独占发布后移除临时名；取消和失败只清理本任务的文件，保留原有成片。
    rmSync(temp, { force: true });
  }
}
