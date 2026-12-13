import { basename } from 'node:path';
import { ExportBranches, type ExportPreset } from '@linetest/contracts';
import { resolveCut } from '@linetest/core';
import { runExportPreflight } from '../export-preflight.js';
import { EXPORT_STALL_TIMEOUT_MS } from '../job-queue.js';
import { collectSubtitleCues, exportSubtitles } from '../subtitle-exporter.js';
import { awaitToolJob, confinedExportPath, type ToolContext } from './tool-context.js';

/** 导出前只读预检。 */
export async function preflightExportTool(
  ctx: ToolContext,
  input: ReturnType<typeof ExportBranches.preflight.input.parse>,
) {
  const { editor, request, work } = ctx;
  const { aspectRatios } = input;
  return ExportBranches.preflight.output.parse(
    await runExportPreflight(
      work,
      editor.repo.directory,
      aspectRatios ?? [work.aspectRatio],
      request,
      ctx.services.analysis,
    ),
  );
}

/** 导出字幕，输出路径限定在作品 `exports/` 内。 */
export function exportSubtitlesTool(
  ctx: ToolContext,
  input: ReturnType<typeof ExportBranches.subtitles.input.parse>,
) {
  const { editor, work } = ctx;
  const { format, outputPath, bilingual, cutId } = input;
  const cut = cutId ? resolveCut(work, cutId) : undefined;
  const target = confinedExportPath(
    editor.repo.directory,
    outputPath,
    work.metadata.title,
    format,
    cut?.title,
  );
  const written = exportSubtitles(work, editor.repo.directory, format, target, { bilingual, cut });
  const cueCount = collectSubtitleCues(work, { bilingual, cut }).length;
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
  const cut = cutId ? resolveCut(work, cutId) : undefined;
  const title = cut ? work.metadata.title + '-' + cut.title : work.metadata.title;
  let preset: ExportPreset = requestedPreset ??
    services.defaultExportPreset?.() ?? {
      aspectRatio: work.aspectRatio,
      widthPx: work.aspectRatio === '9:16' ? 1080 : 1920,
      heightPx: work.aspectRatio === '9:16' ? 1920 : 1080,
      fps: work.fps,
      format: 'mp4',
    };
  if (!requestedPreset && cut?.aspectRatio && cut.aspectRatio !== preset.aspectRatio)
    preset = {
      ...preset,
      aspectRatio: cut.aspectRatio,
      widthPx: preset.heightPx,
      heightPx: preset.widthPx,
    };
  const preflight = await runExportPreflight(
    work,
    editor.repo.directory,
    [preset.aspectRatio],
    request,
    services.analysis,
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
  const target = confinedExportPath(
    editor.repo.directory,
    outputPath,
    work.metadata.title,
    'mp4',
    cut?.title,
  );
  services.saveExportSnapshot?.('导出 ' + title);
  const runExport = services.exportWork;
  const job = queue.enqueue(
    { kind: 'export', title: `导出成片 ${title}` },
    (signal, progress, heartbeat) =>
      runExport(work, preset, target, signal, progress, editor.repo.directory, {
        heartbeat,
        ...(cutId && { cutId }),
      }),
    (path) => path,
    { timeout: { kind: 'stall', ms: EXPORT_STALL_TIMEOUT_MS } },
  );
  const written = await awaitToolJob(ctx, job);
  return ExportBranches.video.output.parse({
    outputPath: 'exports/' + basename(written),
    preflight,
  });
}
