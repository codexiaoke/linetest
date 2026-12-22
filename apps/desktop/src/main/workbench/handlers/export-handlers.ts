import { scheduledExport } from '../work-resources.js';
import { lstatSync } from 'node:fs';
import { exportSubtitles } from '../../domains/export/index.js';
import { EXPORT_STALL_TIMEOUT_MS } from '../../infra/job-queue.js';
import type { HostRequest, OpenWork, WorkbenchHostContext } from '../types.js';

type ExportSubtitlesReq = Extract<HostRequest, { type: 'export_subtitles' }>;
type StartExportReq = Extract<HostRequest, { type: 'start_export' }>;
type RevealExportedReq = Extract<HostRequest, { type: 'reveal_exported_file' }>;

function handleStartExport(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  req: StartExportReq,
): void {
  const run = scheduledExport(ctx, current);
  if (!run) throw new Error('导出编码器尚未接通');
  const { editor, queue } = current;
  const repo = editor.repo;
  const snapshot = repo.saveSnapshot('导出 ' + repo.work.metadata.title);
  current.snapshots.unshift(snapshot);
  const work = repo.work;
  const defaults = ctx.preferences.defaultExportPreset;
  const preset = req.preset
    ? {
        ...req.preset,
        normalizeLoudness: req.preset.normalizeLoudness ?? defaults.normalizeLoudness,
        ...(req.preset.targetLufs === undefined && defaults.targetLufs !== undefined
          ? { targetLufs: defaults.targetLufs }
          : {}),
      }
    : defaults;
  const ffmpegPath = ctx.preferences.ffmpegPath ?? null;
  queue.enqueue(
    {
      title: `导出 ${work.metadata.title} (${preset.aspectRatio} · ${preset.widthPx}×${preset.heightPx})`,
      kind: 'export',
      snapshotId: snapshot.id,
    },
    (signal, progress, heartbeat) =>
      run(work, repo.directory, preset, {
        ...(req.outputPath !== undefined && { outputPath: req.outputPath }),
        signal,
        progress,
        ffmpegPath,
        heartbeat,
      }),
    (path) => path,
    { timeout: { kind: 'stall', ms: EXPORT_STALL_TIMEOUT_MS } },
  );
}

async function handleRevealExported(
  ctx: WorkbenchHostContext,
  current: OpenWork,
  req: RevealExportedReq,
): Promise<void> {
  const job = current.editor.repo.index.jobs().find((item) => item.id === req.jobId);
  if (!job || job.kind !== 'export' || job.state.status !== 'completed' || !job.state.outputPath) {
    throw new Error('未找到对应的已导出成片文件');
  }
  const filePath = job.state.outputPath;
  if (!lstatSync(filePath, { throwIfNoEntry: false })?.isFile()) {
    throw new Error('导出的视频文件已移动或删除');
  }
  await ctx.options.revealFileInExplorer?.(filePath);
}

export const exportWorkHandlers = {
  export_subtitles: async (
    ctx: WorkbenchHostContext,
    current: OpenWork,
    req: ExportSubtitlesReq,
  ) => {
    const repo = current.editor.repo;
    const file = exportSubtitles(repo.work, repo.directory, req.format, {
      ...(req.outputPath !== undefined && { outputPath: req.outputPath }),
      ...(req.bilingual !== undefined && { bilingual: req.bilingual }),
    });
    // 字幕没有导出进度，写好后直接在文件夹中显示，用户不用猜存到了哪里。
    if (req.outputPath === undefined) await ctx.options.revealFileInExplorer?.(file);
  },
  start_export: handleStartExport,
  reveal_exported_file: handleRevealExported,
};
