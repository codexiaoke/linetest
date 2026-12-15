import { basename } from 'node:path';
import { ExportBranches, type ExportPreset } from '@linetest/contracts';
import { resolveCut } from '@linetest/core';
import { exportAspectRatio } from '../cut-export.js';
import { runExportPreflight } from '../export-preflight.js';
import { verifyExportArtifact } from '../export-verify.js';
import { overlayPreset, planOverlayExport } from '../overlay-export.js';
import { safeExportTitle, videoExportName } from '../export-path.js';
import { EXPORT_STALL_TIMEOUT_MS } from '../job-queue.js';
import { collectSubtitleCues, writeSubtitleCues } from '../subtitle-exporter.js';
import { awaitToolJob, confinedExportPath, type ToolContext } from './tool-context.js';

/** 导出前只读预检。 */
export async function preflightExportTool(
  ctx: ToolContext,
  input: ReturnType<typeof ExportBranches.preflight.input.parse>,
) {
  const { editor, request, work } = ctx;
  const { aspectRatios, cutId } = input;
  const cut = cutId ? resolveCut(work, cutId) : undefined;
  return ExportBranches.preflight.output.parse(
    await runExportPreflight(
      work,
      editor.repo.directory,
      aspectRatios ?? [exportAspectRatio(work, cut)],
      request,
      ctx.services.analysis,
      undefined,
      cut,
    ),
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
  const target = confinedExportPath(
    editor.repo.directory,
    outputPath,
    work.metadata.title,
    format,
    cut?.title,
  );
  const cues = collectSubtitleCues(work, { bilingual, cut, aspectRatio });
  const { file: written, cueCount } = writeSubtitleCues(cues, format, target, !outputPath);
  return ExportBranches.subtitles.output.parse({
    outputPath: 'exports/' + basename(written),
    format,
    cueCount,
  });
}

/** 预检通过后入队导出成片，输出路径限定在作品 `exports/` 内。 */
export async function exportVideoTool(
  ctx: ToolContext,
  input: ReturnType<typeof ExportBranches.video.input.parse>,
) {
  const { editor, queue, request, services, work } = ctx;
  const { preset: requestedPreset, outputPath, cutId } = input;
  if (!input.layer && input.includeSubtitles !== undefined)
    throw new Error('includeSubtitles 仅适用于包装层导出');
  if (input.layer && cutId) throw new Error('精华版暂不支持只导出透明包装层');
  const cut = cutId ? resolveCut(work, cutId) : undefined;
  const title = cut ? work.metadata.title + '-' + cut.title : work.metadata.title;
  const defaults = services.defaultExportPreset?.();
  let base: ExportPreset = requestedPreset
    ? {
        ...requestedPreset,
        normalizeLoudness: requestedPreset.normalizeLoudness ?? defaults?.normalizeLoudness ?? true,
        ...(requestedPreset.targetLufs === undefined && defaults?.targetLufs !== undefined
          ? { targetLufs: defaults.targetLufs }
          : {}),
      }
    : (defaults ?? {
        aspectRatio: work.aspectRatio,
        widthPx: work.aspectRatio === '9:16' ? 1080 : 1920,
        heightPx: work.aspectRatio === '9:16' ? 1920 : 1080,
        fps: work.fps,
        format: 'mp4',
        normalizeLoudness: true,
      });
  const aspectRatio = exportAspectRatio(work, cut, requestedPreset?.aspectRatio, base.aspectRatio);
  if (aspectRatio !== base.aspectRatio)
    base = {
      ...base,
      aspectRatio,
      widthPx: base.heightPx,
      heightPx: base.widthPx,
    };
  const preset = input.layer ? overlayPreset(work, base, !!requestedPreset) : base;
  const overlay = input.layer ? planOverlayExport(work, preset, input.includeSubtitles) : undefined;
  const preflight = await runExportPreflight(
    cut ? { ...work, fps: preset.fps } : work,
    editor.repo.directory,
    [preset.aspectRatio],
    request,
    overlay ? undefined : services.analysis,
    overlay,
    cut,
  );
  request.throwIfAborted();
  if (!preflight.ok) {
    const reasons = preflight.issues
      .filter((i) => i.severity === 'error')
      .map((i) => i.message)
      .join('；');
    throw new Error('导出预检未通过，请先修复阻断项：' + (reasons || '存在未知错误'));
  }
  if (!services.exportWork) throw new Error('导出编码器尚未接通');
  const target = overlay
    ? confinedExportPath(
        editor.repo.directory,
        outputPath ?? safeExportTitle(work.metadata.title) + '-包装层.mov',
        work.metadata.title,
        'mov',
      )
    : confinedExportPath(
        editor.repo.directory,
        outputPath ?? videoExportName(work.metadata.title, preset.aspectRatio, cut?.title),
        work.metadata.title,
        'mp4',
      );
  services.saveExportSnapshot?.('导出 ' + title);
  const runExport = services.exportWork;
  const job = queue.enqueue(
    { kind: 'export', title: `导出${overlay ? '包装层' : '成片'} ${title}` },
    (signal, progress, heartbeat) =>
      runExport(work, preset, target, signal, progress, editor.repo.directory, {
        heartbeat,
        exclusive: !outputPath,
        ...(overlay && { overlay }),
        ...(cutId && { cutId }),
      }),
    (path) => path,
    { timeout: { kind: 'stall', ms: EXPORT_STALL_TIMEOUT_MS } },
  );
  const written = await awaitToolJob(ctx, job);
  const expectedFps =
    preset.fps.denominator > 0 ? preset.fps.numerator / preset.fps.denominator : 30;
  const verification = await verifyExportArtifact(written, {
    expectedWidthPx: preset.widthPx,
    expectedHeightPx: preset.heightPx,
    expectedFps,
    expectAudio: !overlay,
    ...(preset.normalizeLoudness ? { targetLufs: preset.targetLufs ?? -16 } : {}),
    signal: request,
  }).catch(() => undefined);
  return ExportBranches.video.output.parse({
    outputPath: 'exports/' + basename(written),
    preflight,
    ...(verification ? { verification } : {}),
    ...(overlay && {
      overlay: {
        format: 'ProRes 4444 MOV',
        encoder: 'FFmpeg prores_ks',
        alpha: 'straight',
        includeSubtitles: overlay.includeSubtitles,
        estimatedBytes: overlay.estimatedBytes,
        warnings: overlay.sources.tracks.flatMap((track) =>
          track.clips
            .filter((clip) => overlay.opaqueClipIds.has(clip.id))
            .map((clip) => `叠加片段「${clip.title || clip.id}」包含不透明底板，已保留。`),
        ),
      },
    }),
  });
}
