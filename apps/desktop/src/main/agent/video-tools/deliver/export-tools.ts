import { basename } from 'node:path';
import {
  type VideoToolInput,
  type ExportPreset,
  type WorkCut,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveCut, ticksToSec, timelineDuration } from '@linetest/core';
import {
  collectSubtitleCues,
  exportAspectRatio,
  overlayPreset,
  planOverlayExport,
  runExportPreflight,
  safeExportTitle,
  verifyExportArtifact,
  videoExportName,
  visibleNarrationClipIds,
  writeSubtitleCues,
  type OverlayExport,
} from '../../../domains/export/index.js';
import { EXPORT_STALL_TIMEOUT_MS } from '../../../infra/job-queue.js';
import { trackExport } from './export-status.js';
import { confinedExportPath, type ToolContext } from '../tool-context.js';

/** 导出前只读预检。 */
export async function preflightExportTool(ctx: ToolContext, input: VideoToolInput<'export_work'>) {
  const { editor, request, work } = ctx;
  const { aspectRatios, cutId } = input;
  const cut = cutId ? resolveCut(work, cutId) : undefined;
  const preset = resolveVideoPreset(ctx, input, cut);
  assertSubtitleOption(work, input, cut, preset);
  const target = cut && !input.layer ? { ...work, fps: preset.fps } : work;
  return await runExportPreflight(target, editor.repo.directory, {
    aspectRatios: aspectRatios ?? [input.layer ? exportAspectRatio(work, cut) : preset.aspectRatio],
    signal: request,
    analysis: ctx.services.analysis,
    cut,
  });
}

/** 导出字幕，输出路径限定在作品 `exports/` 内。 */
export function exportSubtitlesTool(ctx: ToolContext, input: VideoToolInput<'export_work'>) {
  const { editor, work } = ctx;
  const { format = 'srt', outputPath, bilingual, cutId, aspectRatio } = input;
  const cut = cutId ? resolveCut(work, cutId) : undefined;
  const target = confinedExportPath(editor.repo.directory, {
    requested: outputPath,
    fallbackBase: work.metadata.title,
    ext: format,
    cutTitle: cut?.title,
  });
  const cues = collectSubtitleCues(work, { bilingual: bilingual ?? false, cut, aspectRatio });
  const { file: written, cueCount } = writeSubtitleCues(cues, format, target, !outputPath);
  return {
    outputPath: 'exports/' + basename(written),
    format,
    cueCount,
  };
}

function resolveBaseExportPreset(
  work: WorkDocument,
  requested: ExportPreset | undefined,
  defaults: ExportPreset | undefined,
): ExportPreset {
  if (!requested) {
    return (
      defaults ?? {
        aspectRatio: work.aspectRatio,
        widthPx: work.aspectRatio === '9:16' ? 1080 : 1920,
        heightPx: work.aspectRatio === '9:16' ? 1920 : 1080,
        fps: work.fps,
        format: 'mp4',
        normalizeLoudness: true,
      }
    );
  }
  return {
    ...requested,
    normalizeLoudness: requested.normalizeLoudness ?? defaults?.normalizeLoudness ?? true,
    ...(requested.targetLufs === undefined && defaults?.targetLufs !== undefined
      ? { targetLufs: defaults.targetLufs }
      : {}),
  };
}

const RESOLUTION_LONG_EDGE: Readonly<Record<'720p' | '1080p' | '4k', readonly [number, number]>> = {
  '720p': [1280, 720],
  '1080p': [1920, 1080],
  '4k': [3840, 2160],
};

function resolveVideoPreset(
  ctx: ToolContext,
  input: VideoToolInput<'export_work'>,
  cut: WorkCut | undefined,
) {
  let base = resolveBaseExportPreset(ctx.work, input.preset, ctx.services.defaultExportPreset?.());
  const aspectRatio = exportAspectRatio(
    ctx.work,
    cut,
    input.aspectRatio ?? input.preset?.aspectRatio,
    base.aspectRatio,
  );
  if (input.resolution) {
    const [longPx, shortPx] = RESOLUTION_LONG_EDGE[input.resolution];
    base = {
      ...base,
      aspectRatio,
      widthPx: aspectRatio === '9:16' ? shortPx : longPx,
      heightPx: aspectRatio === '9:16' ? longPx : shortPx,
    };
  } else if (aspectRatio !== base.aspectRatio) {
    base = { ...base, aspectRatio, widthPx: base.heightPx, heightPx: base.widthPx };
  }
  if (input.fps !== undefined) {
    base = { ...base, fps: { numerator: input.fps, denominator: 1 } };
  }
  if (input.normalizeLoudness !== undefined) {
    base = { ...base, normalizeLoudness: input.normalizeLoudness };
  }
  if (input.compact !== undefined) base = { ...base, compact: input.compact };
  return input.layer ? overlayPreset(ctx.work, base, Boolean(input.preset)) : base;
}

// update_clip 只改当前画幅；跨画幅时在同一张卡内切换并还原，保留原录音和候选。
function assertSubtitleOption(
  work: WorkDocument,
  input: VideoToolInput<'export_work'>,
  cut: WorkCut | undefined,
  preset: ExportPreset,
) {
  if (input.layer || input.includeSubtitles !== false) return;
  const ratios = (input.kind === 'preflight' && input.aspectRatios) || [preset.aspectRatio];
  const ops: NonNullable<VideoToolInput<'edit_timeline'>['ops']> = [];
  for (const aspectRatio of new Set(ratios)) {
    const ids = visibleNarrationClipIds(work, { ...preset, aspectRatio }, cut);
    if (!ids.length) continue;
    if (aspectRatio !== work.aspectRatio) ops.push({ op: 'set_style', aspectRatio });
    for (const clipId of ids) ops.push({ op: 'update_clip', clipId, transform: { opacity: 0 } });
    if (aspectRatio !== work.aspectRatio)
      ops.push({ op: 'set_style', aspectRatio: work.aspectRatio });
  }
  if (ops.length)
    throw new Error(
      `这条作品有旁白字幕，标准 MP4 会按时间轴原样导出字幕。不想要字幕，请先调用 edit_timeline(${JSON.stringify({ ops })}) 隐藏旁白字幕并保留声音，再导出；只导出透明包装层（layer: "overlay"）时可以直接设 includeSubtitles: false。`,
    );
}

function resolveVideoOutputTarget(
  directory: string,
  workTitle: string,
  preset: ExportPreset,
  options: {
    outputPath?: string | undefined;
    overlay?: OverlayExport | undefined;
    cut?: WorkCut | undefined;
  },
): string {
  const { outputPath, overlay, cut } = options;
  if (overlay) {
    return confinedExportPath(directory, {
      requested: outputPath ?? safeExportTitle(workTitle) + '-包装层.mov',
      fallbackBase: workTitle,
      ext: 'mov',
    });
  }
  return confinedExportPath(directory, {
    requested: outputPath ?? videoExportName(workTitle, preset.aspectRatio, cut?.title),
    fallbackBase: workTitle,
    ext: 'mp4',
  });
}

function buildOverlayReceipt(overlay: OverlayExport) {
  return {
    format: 'ProRes 4444 MOV' as const,
    encoder: 'FFmpeg prores_ks' as const,
    alpha: 'straight' as const,
    includeSubtitles: overlay.includeSubtitles,
    estimatedBytes: overlay.estimatedBytes,
    warnings: overlay.sources.tracks.flatMap((track) =>
      track.clips
        .filter((clip) => overlay.opaqueClipIds.has(clip.id))
        .map((clip) => `叠加片段「${clip.title || clip.id}」包含不透明底板，已保留。`),
    ),
  };
}

function assertPreflightPassed(preflight: Awaited<ReturnType<typeof runExportPreflight>>) {
  if (preflight.ok) return;
  const reasons = preflight.issues
    .filter((i) => i.severity === 'error')
    .map((i) => i.message)
    .join('；');
  throw new Error('导出预检未通过，请先修复阻断项：' + (reasons || '存在未知错误'));
}

async function verifyExportedFile(
  written: string,
  preset: ExportPreset,
  overlay: OverlayExport | undefined,
  signal: AbortSignal,
) {
  const expectedFps =
    preset.fps.denominator > 0 ? preset.fps.numerator / preset.fps.denominator : 30;
  return verifyExportArtifact(written, {
    expectedWidthPx: preset.widthPx,
    expectedHeightPx: preset.heightPx,
    expectedFps,
    expectAudio: !overlay,
    checkTailDecay: !overlay,
    ...(preset.normalizeLoudness ? { targetLufs: preset.targetLufs ?? -16 } : {}),
    signal,
  }).catch(() => undefined);
}

/** 预检、编码和验片共用一次队列任务，输出路径限定在作品 `exports/` 内。 */
export function exportVideoTool(ctx: ToolContext, input: VideoToolInput<'export_work'>) {
  const { editor, queue, services, work } = ctx;
  const { outputPath, cutId } = input;
  if (input.layer && cutId) throw new Error('精华版暂不支持只导出透明包装层');
  const cut = cutId ? resolveCut(work, cutId) : undefined;
  const title = cut ? work.metadata.title + '-' + cut.title : work.metadata.title;
  const preset = resolveVideoPreset(ctx, input, cut);
  assertSubtitleOption(work, input, cut, preset);
  const overlay = input.layer ? planOverlayExport(work, preset, input.includeSubtitles) : undefined;
  if (!services.exportWork) throw new Error('导出编码器尚未接通');
  const target = resolveVideoOutputTarget(editor.repo.directory, work.metadata.title, preset, {
    outputPath,
    overlay,
    cut,
  });
  services.saveExportSnapshot?.('导出 ' + title);
  const runExport = services.exportWork;
  const durationSec = ticksToSec(
    cut
      ? cut.segments.reduce((sum, segment) => sum + segment.endTick - segment.startTick, 0)
      : timelineDuration(editor.domain.resolve(work)),
  );
  const started = { time: 0 };
  const job = queue.enqueue(
    { kind: 'export', title: `导出${overlay ? '包装层' : '成片'} ${title}` },
    async (signal, progress, heartbeat) => {
      started.time = performance.now();
      const preflight = await runExportPreflight(
        cut ? { ...work, fps: preset.fps } : work,
        editor.repo.directory,
        {
          aspectRatios: [preset.aspectRatio],
          signal,
          analysis: overlay ? undefined : services.analysis,
          overlay,
          cut,
        },
      );
      signal.throwIfAborted();
      assertPreflightPassed(preflight);
      heartbeat();
      const written = await runExport(work, editor.repo.directory, preset, {
        outputPath: target,
        signal,
        progress,
        heartbeat,
        exclusive: !outputPath,
        motionBlur: input.motionBlur,
        ...(overlay && { overlay }),
        ...(cutId && { cutId }),
      });
      signal.throwIfAborted();
      heartbeat();
      const verification = await verifyExportedFile(written, preset, overlay, signal);
      return {
        written,
        receipt: {
          outputPath: 'exports/' + basename(written),
          preflight,
          ...(verification ? { verification } : {}),
          ...(overlay && { overlay: buildOverlayReceipt(overlay) }),
        },
      };
    },
    ({ written }) => written,
    { timeout: { kind: 'stall', ms: EXPORT_STALL_TIMEOUT_MS } },
  );
  return trackExport(ctx, job, durationSec, started);
}
