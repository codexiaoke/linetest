import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { effectiveDuckGainDb, type ExportPreset, type WorkDocument } from '@linetest/contracts';
import { resolveCut } from '@linetest/core';
import { workPath } from '../../../infra/acp-policy.js';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { findVerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import { planCutExport } from '../cut-export.js';
import { publishUnique, videoExportName } from '../export-path.js';
import { ExportTimingRecorder, isExportTimingEnvEnabled } from '../export-timing.js';
import { prepareOffscreenFrames } from '../rasterizer/frame-loader.js';
import { audioInputs, sliceAudioInputsForWindow } from './audio-mix-args.js';
import { encodeWithFfmpeg } from './ffmpeg-encode.js';
import {
  withHeartbeat,
  type ExportContext,
  type ExportScenes,
  type ExportWorkToMp4Options,
} from './types.js';
import { encodeWithWebCodecs } from './webcodecs-export.js';

function resolveExportTarget(
  work: WorkDocument,
  workDirectory: string,
  preset: ExportPreset,
  options: ExportWorkToMp4Options,
) {
  const path = options.outputPath
    ? resolve(options.outputPath)
    : workPath(
        workDirectory,
        'exports/' + videoExportName(work.metadata.title, preset.aspectRatio),
      );
  const extension = options.overlay ? '.mov' : '.mp4';
  if (extname(path).toLowerCase() !== extension) {
    throw new Error('成片路径必须以 ' + extension + ' 结尾');
  }
  return { path, extension };
}

interface PrepareExportJobInput {
  readonly work: WorkDocument;
  readonly workDirectory: string;
  readonly viewport: ExportPreset & { overlayClipIds?: ReadonlySet<string> };
  readonly options: ExportWorkToMp4Options;
  readonly timing: ExportTimingRecorder | undefined;
}

async function resolveExportAudio(input: {
  work: WorkDocument;
  workDirectory: string;
  viewport: ExportPreset;
  scenes: ExportScenes;
  ffmpeg: Awaited<ReturnType<typeof findVerifiedFfmpeg>>;
  cut: ReturnType<typeof planCutExport> | undefined;
  startFrame: number;
  endFrame: number;
  options: ExportWorkToMp4Options;
}) {
  const { work, workDirectory, viewport, scenes, ffmpeg, cut, startFrame, endFrame, options } =
    input;
  if (options.overlay || options.clipWindow?.includeAudio === false) return [];
  const rawAudio = await withHeartbeat(options.heartbeat, options.signal, () =>
    audioInputs(work, scenes.prepared, workDirectory, {
      signal: options.signal,
      ffmpeg,
      heartbeat: options.heartbeat,
      resolvePreviewAudio: options.clipWindow ? options.resolvePreviewAudio : undefined,
      cut,
    }),
  );
  if (!options.clipWindow) return rawAudio;
  const rate =
    viewport.fps.denominator > 0 ? viewport.fps.numerator / viewport.fps.denominator : 30;
  return sliceAudioInputsForWindow(rawAudio, startFrame / rate, endFrame / rate, !ffmpeg);
}

async function prepareExportJob(input: PrepareExportJobInput) {
  const { work, workDirectory, viewport, options, timing } = input;
  const { signal, heartbeat, overlay } = options;
  // 宿主显式传 null 表示已清空偏好，不再次读取磁盘；旧调用方仍可省略配置。
  const preferredFfmpeg =
    options.ffmpegPath === undefined ? new AppConfigStore().read().ffmpegPath : options.ffmpegPath;
  const ffmpeg = await withHeartbeat(heartbeat, signal, () =>
    findVerifiedFfmpeg(preferredFfmpeg ?? undefined, signal),
  );
  if (overlay && !ffmpeg) {
    throw new Error('透明包装层需要支持 prores_ks 的 LGPL FFmpeg，WebCodecs 不支持 ProRes 4444');
  }
  if (overlay && options.cutId) throw new Error('精华版暂不支持只导出透明包装层');
  const cut = options.cutId
    ? planCutExport(resolveCut(work, options.cutId), viewport.fps, options.clipWindow)
    : undefined;
  const original = await withHeartbeat(heartbeat, signal, () =>
    prepareOffscreenFrames({ ...work, fps: viewport.fps }, viewport, signal, {
      directory: workDirectory,
      allowExternal: true,
      ffmpeg,
      stagedSources: options.stagedSources,
      timing,
      overlay,
      cut,
    }),
  );
  // 原始帧号只进画面求值，写管、编码时间戳和进度仍用连续的输出帧号。
  const scenes: ExportScenes = cut
    ? {
        ...original,
        totalFrames: cut.totalFrames,
        evaluateAt: (frame, purpose, call, sample) =>
          original.evaluateAt(cut.sourceFrame(frame), purpose, call, sample),
      }
    : original;
  const startFrame = Math.max(0, options.clipWindow?.startFrame ?? 0);
  const requestedEnd = options.clipWindow?.endFrame ?? scenes.totalFrames;
  const endFrame = Math.max(
    startFrame + 1,
    cut ? Math.min(requestedEnd, cut.totalFrames) : requestedEnd,
  );
  const audio = await resolveExportAudio({
    work,
    workDirectory,
    viewport,
    scenes,
    ffmpeg,
    cut,
    startFrame,
    endFrame,
    options,
  });
  return { ffmpeg, scenes, startFrame, endFrame, audio };
}

function finalizePublishedArtifact(
  temp: string,
  path: string,
  options: ExportWorkToMp4Options,
): string {
  if (!statSync(temp).size) throw new Error('编码器未写入成片');
  const fd = openSync(temp, 'r+');
  try {
    // 只在完整编码后按用户的 umask 放开成片读取权限。临时试看继续保持私有。
    if (!options.clipWindow) fchmodSync(fd, 0o644 & ~process.umask());
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  const exclusive = Boolean(options.overlay || options.exclusive || !options.outputPath);
  const written = exclusive ? publishUnique(path, (target) => linkSync(temp, target)) : path;
  if (!exclusive) renameSync(temp, path);
  return written;
}

function emitTimingReport(
  timing: ExportTimingRecorder | undefined,
  options: ExportWorkToMp4Options,
): void {
  if (!timing) return;
  const report = timing.snapshot();
  options.onTiming?.(report);
  if (isExportTimingEnvEnabled() && !options.onTiming) {
    process.stderr.write('[linetest-export-timing] ' + JSON.stringify(report) + '\n');
  }
}

/** 按有理数帧率重新解析时间轴。临时文件刷盘后，显式成片路径以 rename 替换，默认名与包装层独占发布。 */
export async function exportWorkToMp4(
  work: WorkDocument,
  workDirectory: string,
  preset: ExportPreset,
  options: ExportWorkToMp4Options,
): Promise<string> {
  const { signal, heartbeat, overlay } = options;
  signal.throwIfAborted();
  const timing =
    options.timingEnabled || options.onTiming || isExportTimingEnvEnabled()
      ? new ExportTimingRecorder()
      : undefined;
  const { path, extension } = resolveExportTarget(work, workDirectory, preset, options);
  const viewport = overlay ? { ...preset, overlayClipIds: overlay.clipIds } : preset;
  const prepareInput: PrepareExportJobInput = { work, workDirectory, viewport, options, timing };
  const prepared = timing
    ? await timing.measure('prepareMs', () => prepareExportJob(prepareInput))
    : await prepareExportJob(prepareInput);
  signal.throwIfAborted();

  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), '.' + basename(path) + '.' + randomUUID() + '.tmp' + extension);
  closeSync(openSync(temp, 'wx', 0o600));
  try {
    const ctx: ExportContext = {
      scenes: prepared.scenes,
      motionBlur: options.motionBlur ?? true,
      // 画布直出会把原片帧号用作时间戳；精华版走同一离屏合成器的连续编码入口。
      preset: options.cutId ? { ...viewport, preferFastCanvasEncode: false } : viewport,
      ...(overlay && { overlay }),
      audio: prepared.audio,
      duckGainDb: effectiveDuckGainDb(work.audioMix),
      temp,
      signal,
      progress: options.progress ?? (() => {}),
      heartbeat,
      rasterizer: options.rasterizer,
      startFrame: prepared.startFrame,
      endFrame: prepared.endFrame,
      timing,
    };
    if (prepared.ffmpeg) await encodeWithFfmpeg(prepared.ffmpeg, ctx);
    else await encodeWithWebCodecs(ctx);
    signal.throwIfAborted();
    heartbeat?.();
    const written = finalizePublishedArtifact(temp, path, options);
    emitTimingReport(timing, options);
    return written;
  } finally {
    // 独占发布后移除临时名；取消和失败只清理本任务的文件，保留原有成片。
    rmSync(temp, { force: true });
  }
}
