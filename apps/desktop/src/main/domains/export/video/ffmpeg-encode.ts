import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process';
import { closeSync, openSync, rmSync } from 'node:fs';
import type { Readable, Writable } from 'node:stream';
import { promisify } from 'node:util';
import type { ExportPreset } from '@linetest/contracts';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import { audioSamples } from '../export-bridge.js';
import { OVERLAY_ENCODER_ARGS } from '../overlay-export.js';
import { withRasterizer } from '../rasterizer/electron-rasterizer.js';
import type { FrameRasterizer } from '../rasterizer/types.js';
import { audioArgs } from './audio-mix-args.js';
import { measureMix } from './mix-loudness.js';
import { createBoundedPipeWriter, raceAbort, writeFrames, writeFramesRaw } from './frame-writer.js';
import {
  normalizationTarget,
  withHeartbeat,
  type BuildFfmpegEncodeArgsInput,
  type ExportContext,
  type FfmpegVideoPipeFormat,
} from './types.js';

const run = promisify(execFile);

/** 按像素总数兼容横竖屏。高帧率给运动细节多留码率，不改变作品时间基。 */
function hardwareArgs(preset: ExportPreset, platform: NodeJS.Platform): string[] | undefined {
  const pixels = preset.widthPx * preset.heightPx;
  const uhd = pixels >= 3840 * 2160;
  const hd = pixels >= 1920 * 1080;
  const rate =
    (uhd ? 8 : hd ? 3 : 2) * (preset.fps.numerator > 30 * preset.fps.denominator ? 1.5 : 1);
  if (platform === 'darwin') {
    // 质量模式保留简单画面的低码率，另限复杂场景的峰值，避免固定码率反而增大静帧文件。
    const quality = preset.compact
      ? ['-q:v', '50', '-maxrate', `${rate}M`, '-bufsize', `${rate * 2}M`]
      : ['-q:v', '65'];
    return ['-c:v', 'h264_videotoolbox', ...quality];
  }
  if (platform === 'win32') {
    const target = preset.compact ? rate : uhd ? 24 : hd ? 10 : 6;
    return ['-c:v', 'h264_mf', '-b:v', `${target}M`];
  }
  return undefined;
}

/**
 * 用本次导出的完整硬件参数试编码，回退到 MPEG-4 时也保留体积偏好。
 */
export async function resolveVideoEncoderArgs(
  ffmpeg: VerifiedFfmpeg,
  preset: ExportPreset,
  signal: AbortSignal,
  platform: NodeJS.Platform = process.platform,
): Promise<string[]> {
  const hardware = hardwareArgs(preset, platform);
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
        { env: ffmpeg.env, signal, timeout: 10_000, killSignal: 'SIGKILL', windowsHide: true },
      );
      return hardware;
    } catch {
      signal.throwIfAborted();
    }
  }
  return ['-c:v', 'mpeg4', '-q:v', preset.compact ? '6' : '3'];
}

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

function outputLength(preset: ExportPreset, totalFrames: number) {
  const { numerator, denominator } = preset.fps;
  return audioSamples((totalFrames * denominator) / numerator);
}

/** 构造 FFmpeg 完整命令行参数（供生产编码与单元测试共用）。 */
export function buildFfmpegEncodeArgs(input: BuildFfmpegEncodeArgsInput): string[] {
  const { preset, pipeFormat, audio, videoEncoderArgs, tempPath, pixelFormat = 'yuv420p' } = input;
  if (audio.length && normalizationTarget(preset) !== undefined && !input.adjustment)
    throw new Error('响度统一需要先测量整片混音');
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-progress',
    'pipe:1',
    '-y',
    ...buildFfmpegVideoInputArgs(preset, pipeFormat),
    ...audioArgs(audio, input.adjustment, outputLength(preset, input.totalFrames)),
    ...videoEncoderArgs,
    '-pix_fmt',
    pixelFormat,
    '-movflags',
    '+faststart',
    tempPath,
  ];
}

interface ManagedFfmpegChild {
  readonly child: ChildProcessByStdio<Writable, Readable, Readable>;
  readonly active: AbortSignal;
  readonly closed: Promise<void>;
  readonly diagnostics: () => string;
  readonly stop: () => void;
  readonly dispose: () => void;
}

function launchFfmpegChild(
  ffmpeg: VerifiedFfmpeg,
  args: string[],
  signal: AbortSignal,
  heartbeat: (() => void) | undefined,
): ManagedFfmpegChild {
  const child = spawn(ffmpeg.command, args, {
    windowsHide: true,
    env: ffmpeg.env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  // 消费 FFmpeg 进度输出并顺带触发心跳，避免 stdout 缓冲区写满阻塞子进程。
  child.stdout.on('data', () => heartbeat?.());
  let stderrTail = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderrTail = (stderrTail + chunk).slice(-8192);
    heartbeat?.();
  });
  const failure = new AbortController();
  const active = AbortSignal.any([signal, failure.signal]);
  child.on('error', (error) => failure.abort(error));
  child.stdin.on('error', (error) => failure.abort(error));
  const closed = new Promise<void>((resolve) =>
    child.once('close', (code) => {
      if (code !== 0) failure.abort(new Error('FFmpeg 编码失败：' + (stderrTail.trim() || code)));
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
  return {
    child,
    active,
    closed,
    diagnostics: () => stderrTail.trim(),
    stop,
    dispose() {
      clearTimeout(forceKill);
      active.removeEventListener('abort', stop);
    },
  };
}

async function pipeFramesToChild(
  ctx: ExportContext,
  rasterizer: FrameRasterizer,
  pipeFormat: FfmpegVideoPipeFormat,
  proc: ManagedFfmpegChild,
): Promise<void> {
  const { stdin } = proc.child;
  if (pipeFormat === 'raw-bgra' && rasterizer.captureRaw) {
    const writer = createBoundedPipeWriter(stdin, proc.active);
    await raceAbort(
      proc.active,
      writeFramesRaw({
        scenes: ctx.scenes,
        motionBlur: ctx.motionBlur,
        rasterizer,
        captureRaw: rasterizer.captureRaw,
        signal: proc.active,
        write: (_index, bytes) => writer.write(bytes),
        progress: ctx.progress,
        startFrame: ctx.startFrame,
        endFrame: ctx.endFrame,
        timing: ctx.timing,
      }),
    );
    if (ctx.timing) await ctx.timing.measure('pipeWriteMs', () => writer.flush());
    else await writer.flush();
    return;
  }
  await raceAbort(
    proc.active,
    writeFrames({
      scenes: ctx.scenes,
      motionBlur: ctx.motionBlur,
      rasterizer,
      signal: proc.active,
      write: (_index, png) =>
        new Promise<void>((resolve, reject) => {
          stdin.write(png, (error) => (error ? reject(error) : resolve()));
        }),
      progress: ctx.progress,
      preferFastCanvasEncode: false,
      useRawCapture: Boolean(ctx.overlay),
      startFrame: ctx.startFrame,
      endFrame: ctx.endFrame,
      timing: ctx.timing,
    }),
  );
}

interface EncodePlan {
  readonly ffmpeg: VerifiedFfmpeg;
  readonly ctx: ExportContext;
  readonly video: readonly string[];
  readonly adjustment: BuildFfmpegEncodeArgsInput['adjustment'];
  readonly registerCleanup: (cleanup: () => Promise<void>) => void;
}

interface SpawnEncodeInput extends EncodePlan {
  readonly rasterizer: FrameRasterizer;
  readonly pipeFormat: FfmpegVideoPipeFormat;
}

async function spawnFfmpegAndEncode(input: SpawnEncodeInput): Promise<void> {
  const { ffmpeg, ctx, video, rasterizer, pipeFormat, registerCleanup } = input;
  ctx.timing?.setPipeline(pipeFormat === 'raw-bgra' ? 'ffmpeg-raw-bgra' : 'ffmpeg-png');
  const args = buildFfmpegEncodeArgs({
    preset: ctx.preset,
    pipeFormat,
    totalFrames: ctx.endFrame - ctx.startFrame,
    audio: ctx.audio,
    adjustment: input.adjustment,
    videoEncoderArgs: video,
    tempPath: ctx.temp,
    pixelFormat: ctx.overlay ? 'yuva444p10le' : undefined,
  });
  const proc = launchFfmpegChild(ffmpeg, args, ctx.signal, ctx.heartbeat);
  registerCleanup(async () => {
    proc.stop();
    await proc.closed;
    proc.dispose();
  });
  try {
    await pipeFramesToChild(ctx, rasterizer, pipeFormat, proc);
    proc.child.stdin.end();
    // 收尾阶段包含编码器排空、混音、限幅与 +faststart 重排，持续心跳保活。
    await withHeartbeat(ctx.heartbeat, proc.active, () =>
      ctx.timing ? ctx.timing.measure('finalizeMs', () => proc.closed) : proc.closed,
    );
    proc.active.throwIfAborted();
  } catch (error) {
    proc.stop();
    await proc.closed;
    ctx.signal.throwIfAborted();
    const detail = proc.diagnostics();
    if (detail) throw new Error('FFmpeg 编码失败：' + detail, { cause: error });
    throw error;
  } finally {
    proc.dispose();
  }
}

/** 经随包/配置 LGPL FFmpeg 编码成片；原始 BGRA 管道失败时自动回退 PNG 管道。 */
export async function encodeWithFfmpeg(ffmpeg: VerifiedFfmpeg, ctx: ExportContext): Promise<void> {
  const { preset, signal, timing, heartbeat } = ctx;
  const measure = () =>
    measureMix(ffmpeg, ctx.audio, {
      targetLufs: normalizationTarget(preset),
      outputSamples: outputLength(preset, ctx.endFrame - ctx.startFrame),
      signal,
      heartbeat,
    });
  const adjustment = await (timing ? timing.measure('prepareMs', measure) : measure());
  signal.throwIfAborted();
  const video = ctx.overlay
    ? OVERLAY_ENCODER_ARGS
    : await withHeartbeat(ctx.heartbeat, signal, () =>
        timing
          ? timing.measure('prepareMs', () => resolveVideoEncoderArgs(ffmpeg, preset, signal))
          : resolveVideoEncoderArgs(ffmpeg, preset, signal),
      );
  signal.throwIfAborted();

  let usedRawFastPath = false;
  let pendingChildCleanup: (() => Promise<void>) | undefined;
  const registerCleanup = (cleanup: () => Promise<void>) => {
    pendingChildCleanup = cleanup;
  };
  const plan = { ffmpeg, ctx, video, adjustment, registerCleanup };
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
        const useRaw = !ctx.overlay && typeof rasterizer.captureRaw === 'function';
        usedRawFastPath = useRaw;
        await spawnFfmpegAndEncode({
          ...plan,
          rasterizer,
          pipeFormat: useRaw ? 'raw-bgra' : 'png',
        });
      },
      { factory: ctx.rasterizer, timing },
    );
    pendingChildCleanup = undefined;
  } catch (error) {
    // 无论取消、超时还是异常，必须先等 FFmpeg 子进程彻底退出再清理临时文件或回退。
    await drainChild();
    signal.throwIfAborted();
    if (!usedRawFastPath) throw error;
    await fallbackToPngPipe(plan, error, drainChild);
    pendingChildCleanup = undefined;
  }
}

async function fallbackToPngPipe(
  plan: EncodePlan,
  error: unknown,
  drainChild: () => Promise<void>,
): Promise<void> {
  const { ctx } = plan;
  const reason = error instanceof Error ? error.message : String(error);
  ctx.timing?.setFallbackReason(reason);
  process.stderr.write(
    `[linetest-export] 原始 BGRA 极速导出路径失败，自动回退 PNG 管道：${reason}\n`,
  );
  ctx.heartbeat?.();
  rmSync(ctx.temp, { force: true });
  closeSync(openSync(ctx.temp, 'wx', 0o600));
  try {
    await withRasterizer(
      ctx.preset,
      ctx.signal,
      (rasterizer) => spawnFfmpegAndEncode({ ...plan, rasterizer, pipeFormat: 'png' }),
      { factory: ctx.rasterizer, timing: ctx.timing },
    );
  } catch (fallbackError) {
    await drainChild();
    throw fallbackError;
  }
}
