import { basename } from 'node:path';
import {
  ExportBranches,
  type ExportPreset,
  type WorkCut,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveCut } from '@linetest/core';
import {
  collectSubtitleCues,
  exportAspectRatio,
  overlayPreset,
  planOverlayExport,
  runExportPreflight,
  safeExportTitle,
  verifyExportArtifact,
  videoExportName,
  writeSubtitleCues,
  type OverlayExport,
} from '../../../domains/export/index.js';
import { EXPORT_STALL_TIMEOUT_MS } from '../../../infra/job-queue.js';
import { awaitToolJob, confinedExportPath, type ToolContext } from '../tool-context.js';

/** 导出前只读预检。 */
export async function preflightExportTool(
  ctx: ToolContext,
  input: ReturnType<typeof ExportBranches.preflight.input.parse>,
) {
  const { editor, request, work } = ctx;
  const { aspectRatios, cutId } = input;
  const cut = cutId ? resolveCut(work, cutId) : undefined;
  return ExportBranches.preflight.output.parse(
    await runExportPreflight(work, editor.repo.directory, {
      aspectRatios: aspectRatios ?? [exportAspectRatio(work, cut)],
      signal: request,
      analysis: ctx.services.analysis,
      cut,
    }),
  );
}

/** 导出字幕，输出路径限定在作品 `exports/` 内。 */
export function exportSubtitlesTool(
  ctx: ToolContext,
  input: ReturnType<typeof ExportBranches.subtitles.input.parse>,
) {
  const { editor, work } = ctx;
  const { format, outputPath, bilingual, cutId, aspectRatio } = input;
  const cut = cutId ? resolveCut(work, cutId) : undefined;
  const target = confinedExportPath(editor.repo.directory, {
    requested: outputPath,
    fallbackBase: work.metadata.title,
    ext: format,
    cutTitle: cut?.title,
  });
  const cues = collectSubtitleCues(work, { bilingual, cut, aspectRatio });
  const { file: written, cueCount } = writeSubtitleCues(cues, format, target, !outputPath);
  return ExportBranches.subtitles.output.parse({
    outputPath: 'exports/' + basename(written),
    format,
    cueCount,
  });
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

function resolveVideoPresetAndOverlay(
  ctx: ToolContext,
  input: ReturnType<typeof ExportBranches.video.input.parse>,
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
  const preset = input.layer ? overlayPreset(ctx.work, base, Boolean(input.preset)) : base;
  const overlay = input.layer
    ? planOverlayExport(ctx.work, preset, input.includeSubtitles)
    : undefined;
  return { preset, overlay };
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
    ...(preset.normalizeLoudness ? { targetLufs: preset.targetLufs ?? -16 } : {}),
    signal,
  }).catch(() => undefined);
}

/** 预检通过后入队导出成片，输出路径限定在作品 `exports/` 内。 */
export async function exportVideoTool(
  ctx: ToolContext,
  input: ReturnType<typeof ExportBranches.video.input.parse>,
) {
  const { editor, queue, request, services, work } = ctx;
  const { outputPath, cutId } = input;
  if (!input.layer && input.includeSubtitles !== undefined)
    throw new Error('includeSubtitles 仅适用于包装层导出');
  if (input.layer && cutId) throw new Error('精华版暂不支持只导出透明包装层');
  const cut = cutId ? resolveCut(work, cutId) : undefined;
  const title = cut ? work.metadata.title + '-' + cut.title : work.metadata.title;
  const { preset, overlay } = resolveVideoPresetAndOverlay(ctx, input, cut);
  const preflight = await runExportPreflight(
    cut ? { ...work, fps: preset.fps } : work,
    editor.repo.directory,
    {
      aspectRatios: [preset.aspectRatio],
      signal: request,
      analysis: overlay ? undefined : services.analysis,
      overlay,
      cut,
    },
  );
  request.throwIfAborted();
  assertPreflightPassed(preflight);
  if (!services.exportWork) throw new Error('导出编码器尚未接通');
  const target = resolveVideoOutputTarget(editor.repo.directory, work.metadata.title, preset, {
    outputPath,
    overlay,
    cut,
  });
  services.saveExportSnapshot?.('导出 ' + title);
  const runExport = services.exportWork;
  const job = queue.enqueue(
    { kind: 'export', title: `导出${overlay ? '包装层' : '成片'} ${title}` },
    (signal, progress, heartbeat) =>
      runExport(work, editor.repo.directory, preset, {
        outputPath: target,
        signal,
        progress,
        heartbeat,
        exclusive: !outputPath,
        ...(overlay && { overlay }),
        ...(cutId && { cutId }),
      }),
    (path) => path,
    { timeout: { kind: 'stall', ms: EXPORT_STALL_TIMEOUT_MS } },
  );
  const written = await awaitToolJob(ctx, job);
  const verification = await verifyExportedFile(written, preset, overlay, request);
  return ExportBranches.video.output.parse({
    outputPath: 'exports/' + basename(written),
    preflight,
    ...(verification ? { verification } : {}),
    ...(overlay && { overlay: buildOverlayReceipt(overlay) }),
  });
}
