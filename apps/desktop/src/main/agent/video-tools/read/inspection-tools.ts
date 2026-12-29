import { statSync } from 'node:fs';
import { secToTicks, tickRangeToFrameBounds, tickToFrameFloor } from '@linetest/core';
import type { FrameInspectionIssue } from '../../../infra/ports.js';
import type {
  VideoToolInput,
  ExportPreset,
  WorkDocument,
  ResolvedTimeline,
  MotionInspection,
} from '@linetest/contracts';
import {
  frameToSeconds,
  MAX_PREVIEW_CLIP_SECONDS,
  allocateAgentPreviewMp4,
  analyzeReviewDiagnostics,
  pickDistributed,
  planPreviewClipWindow,
  planStoryboardSamples,
  writeAgentPreviewImage,
  type StoryboardSample,
} from '../../session/agent-preview.js';
import {
  auditWorkSceneTemplates,
  formatOutdatedTemplatesNotice,
} from '../../../domains/templates/index.js';
import { awaitToolJob, type ToolContext } from '../tool-context.js';
import { scanHtmlLayouts } from './html-layout-scan.js';

const MAX_SAMPLE_COUNT = 16;

/** 秒级预览在队列内按目标投影解析帧率，避免使用正式作品的旧时长截断待审片段。 */
export async function previewCanvas(ctx: ToolContext, input: VideoToolInput<'preview_canvas'>) {
  if (input.batch) return inspectFramesTool(ctx, input);
  if (input.motionCheck) return inspectMotionTool(ctx, input);
  if (input.video) return renderPreviewClipTool(ctx, input);
  // 桥接端会重复校验，保留原请求数量到宿主，在实际采样前才限制预算。
  // 只有去重后仍超额才截取并提示，提示里的帧数以实际返回为准。
  const requested = input.atSec?.length ?? input.sampleCount;
  const uniqueAt = input.atSec && [...new Set(input.atSec)].sort((a, b) => a - b);
  if (requested <= MAX_SAMPLE_COUNT)
    return input.atSec ? inspectFramesTool(ctx, input) : inspectStoryboardTool(ctx, input);
  if (uniqueAt && uniqueAt.length <= MAX_SAMPLE_COUNT)
    return inspectFramesTool(ctx, { ...input, atSec: uniqueAt });
  const result = uniqueAt
    ? await inspectFramesTool(ctx, { ...input, atSec: pickDistributed(uniqueAt, MAX_SAMPLE_COUNT) })
    : await inspectStoryboardTool(ctx, { ...input, sampleCount: MAX_SAMPLE_COUNT });
  const times = result.frames.map((frame) => frame.timeSec).join('、');
  return {
    ...result,
    sampleNotice: `本次请求 ${requested} 帧，超过单次上限 16 帧，已均匀取其中 ${result.frames.length} 帧：${times}。需要更多请分次查看。`,
  };
}

/** 在任务队列中抽取指定帧（可投影待审卡），并附带落后模板提醒。 */
export async function inspectFramesTool(ctx: ToolContext, args: VideoToolInput<'preview_canvas'>) {
  const { editor, queue, inspector } = ctx;

  const job = queue.enqueue({ kind: 'inspect_frames', title: '抽取指定帧' }, async (signal) => {
    const { preview, targetWork } = resolveTargetPreview(ctx, args);
    const timeline = editor.domain.resolve(targetWork);
    const lastFrame = timeline.clips.reduce((n, c) => Math.max(n, c.endFrame - 1), 0);
    const at = (sec: number) =>
      Math.min(lastFrame, tickToFrameFloor(secToTicks(sec), targetWork.fps));
    const frameIndices = args.atSec?.map(at) ?? [];
    // 短窗可能只剩一帧。按实际帧数分组；只在组内去重，跨选区的同帧必须保留。
    const sheets = args.batch?.map((group) => {
      const indices =
        'atSec' in group
          ? [...new Set(group.atSec.map(at))]
          : planStoryboardSamples(targetWork, timeline, { ...args, ...group }).samples.map(
              (s) => s.frameIndex,
            );
      frameIndices.push(...indices);
      return { frameCount: indices.length, region: group.region };
    });
    const inspected = await inspector.inspect(
      targetWork,
      {
        frameIndices,
        sheets,
        region: args.region,
        ...(args.compareWith && { compareWith: args.compareWith }),
        cardId: args.cardId,
        planId: args.planId,
        aspectRatio: args.aspectRatio ?? targetWork.aspectRatio,
      },
      signal,
      editor.repo.directory,
      preview?.stagedSources,
      ctx.services.analysis,
    );
    const templateAudit = auditWorkSceneTemplates(
      targetWork,
      editor.repo.directory,
      preview?.stagedSources ? { stagedSources: preview.stagedSources } : {},
    );
    const templateNotice =
      templateAudit.outdated.length > 0
        ? formatOutdatedTemplatesNotice(templateAudit.outdated)
        : undefined;
    return {
      ...inspected,
      mode: sheets ? 'batch' : 'frames',
      aspectRatio: args.aspectRatio ?? targetWork.aspectRatio,
      cardId: args.cardId,
      planId: args.planId,
      frames: inspected.frames.map((frame) => ({
        ...frame,
        timeSec: frameToSeconds(frame.frameIndex, targetWork.fps),
      })),
      ...(templateNotice ? { templateNotice } : {}),
    };
  });
  // 断线时撤出排队任务，运行中的任务沿同一个队列取消入口释放资源。
  return awaitToolJob(ctx, job);
}

function formatStoryboardFrame(
  sample: StoryboardSample,
  issuesByFrame: ReadonlyMap<number, FrameInspectionIssue[]>,
) {
  return {
    frameIndex: sample.frameIndex,
    timeSec: sample.timeSec,
    ...(sample.clipId ? { clipId: sample.clipId } : {}),
    ...(sample.clipTitle ? { clipTitle: sample.clipTitle } : {}),
    ...(sample.sampleRole ? { sampleRole: sample.sampleRole } : {}),
    issues: issuesByFrame.get(sample.frameIndex) ?? [],
  };
}

function resolveTargetPreview(
  ctx: ToolContext,
  args: { planId?: string | undefined; cardId?: string | undefined },
) {
  const preview = args.planId || args.cardId ? ctx.editor.previewProjection(args) : undefined;
  return { preview, targetWork: preview?.work ?? ctx.work };
}

function motionWindow(
  work: WorkDocument,
  timeline: ResolvedTimeline,
  args: VideoToolInput<'preview_canvas'>,
) {
  const bounds = args.rangeSec
    ? tickRangeToFrameBounds(
        { startTick: secToTicks(args.rangeSec[0]), endTick: secToTicks(args.rangeSec[1]) },
        work.fps,
      )
    : timeline.clips.find((c) => c.clipId === args.clipId);
  if (!bounds) throw new Error('找不到要体检的片段：' + args.clipId);
  // 以作品有理帧率计算整帧上限，不能沿用 MP4 小样的整数帧率。
  const limit = tickToFrameFloor(secToTicks(MAX_PREVIEW_CLIP_SECONDS), work.fps);
  const total = timeline.clips.reduce((n, c) => Math.max(n, c.endFrame), 0);
  const startFrame = bounds.startFrame;
  const endFrame = Math.min(total, bounds.endFrame, startFrame + limit);
  if (endFrame <= startFrame) throw new Error('体检范围内没有可播放的帧');
  const truncated = endFrame < bounds.endFrame;
  if (args.rangeSec) return { startFrame, endFrame, truncated };
  // 先限制片段本身，再补接口帧。截断处仍在片段内部，没有离开接口。
  return {
    startFrame: Math.max(0, startFrame - 1),
    endFrame: truncated ? endFrame : Math.min(total, endFrame + 1),
    truncated,
  };
}

function inspectMotionTool(ctx: ToolContext, args: VideoToolInput<'preview_canvas'>) {
  const job = ctx.queue.enqueue({ kind: 'inspect_frames', title: '逐帧体检' }, async (signal) => {
    if (!ctx.inspector.inspectMotion) throw new Error('离屏体检尚未接通');
    const started = performance.now();
    const { preview, targetWork } = resolveTargetPreview(ctx, args);
    const { fps } = targetWork;
    const timeline = ctx.editor.domain.resolve(targetWork);
    const { startFrame, endFrame, truncated } = motionWindow(targetWork, timeline, args);
    const input = {
      startFrame,
      endFrame,
      clipId: args.clipId,
      aspectRatio: args.aspectRatio ?? targetWork.aspectRatio,
      directory: ctx.editor.repo.directory,
      stagedSources: preview?.stagedSources,
    };
    const events = await ctx.inspector.inspectMotion(targetWork, input, signal);
    signal.throwIfAborted();
    const layout = await scanHtmlLayouts(targetWork, timeline, input, {
      inspector: ctx.inspector,
      signal,
    });
    signal.throwIfAborted();
    const motion: MotionInspection = {
      rangeSec: [frameToSeconds(startFrame, fps), frameToSeconds(endFrame, fps)],
      fps: fps.numerator / fps.denominator,
      checkedFrames: endFrame - startFrame,
      elapsedMs: Math.round(performance.now() - started),
      ...events,
      ...layout,
      ...(truncated && { truncated }),
    };
    return { motion };
  });
  return awaitToolJob(ctx, job);
}

async function runStoryboardInspection(
  ctx: ToolContext,
  args: VideoToolInput<'preview_canvas'>,
  signal: AbortSignal,
) {
  const { editor, inspector } = ctx;
  const { preview, targetWork } = resolveTargetPreview(ctx, args);
  const aspectRatio = args.aspectRatio ?? targetWork.aspectRatio;
  const resolved = editor.domain.resolve(targetWork);
  const { mode, samples } = planStoryboardSamples(targetWork, resolved, args);
  const inspected = await inspector.inspect(
    targetWork,
    {
      region: args.region,
      frameIndices: samples.map((s) => s.frameIndex),
      aspectRatio,
      cardId: args.cardId,
      planId: args.planId,
    },
    signal,
    editor.repo.directory,
    preview?.stagedSources,
    ctx.services.analysis,
  );
  signal.throwIfAborted();
  const sheetImage = inspected.contactSheet ?? inspected.frames[0]?.image;
  const previewPath = sheetImage
    ? writeAgentPreviewImage(editor.repo.directory, mode, sheetImage)
    : undefined;
  const issuesByFrame = new Map(inspected.frames.map((frame) => [frame.frameIndex, frame.issues]));
  const review =
    args.strategy !== 'uniform'
      ? analyzeReviewDiagnostics(targetWork, resolved, samples, inspected.frames)
      : undefined;
  return {
    mode,
    cardId: args.cardId,
    planId: args.planId,
    aspectRatio,
    ...(previewPath ? { previewPath } : {}),
    frames: samples.map((sample) => formatStoryboardFrame(sample, issuesByFrame)),
    ...(!args.saveOnly && sheetImage
      ? { contactSheet: sheetImage, motionTrace: inspected.motionTrace }
      : {}),
    ...(review ? { review } : {}),
  };
}

/** 在任务队列中生成动态分镜胶片并写入作品预览目录。 */
export async function inspectStoryboardTool(
  ctx: ToolContext,
  args: VideoToolInput<'preview_canvas'>,
) {
  const job = ctx.queue.enqueue({ kind: 'inspect_frames', title: '抽检动态分镜胶片' }, (signal) =>
    runStoryboardInspection(ctx, args, signal),
  );
  // 断线时撤出排队任务，运行中的任务沿同一个队列取消入口释放资源。
  return awaitToolJob(ctx, job);
}

/** 在任务队列中渲染临时动态预览 MP4。 */
export async function renderPreviewClipTool(
  ctx: ToolContext,
  args: VideoToolInput<'preview_canvas'>,
) {
  const { editor, queue, services, work } = ctx;

  if (!services.exportWork) throw new Error('预览视频编码器尚未接通');
  const runExport = services.exportWork;
  const job = queue.enqueue(
    { kind: 'inspect_frames', title: '渲染临时动态预览片' },
    async (signal, progress) => {
      const preview = args.planId || args.cardId ? editor.previewProjection(args) : undefined;
      const targetWork = preview?.work ?? work;
      const resolved = editor.domain.resolve(targetWork);
      const plan = planPreviewClipWindow(targetWork, resolved, args);
      const { relativePath, fullPath } = allocateAgentPreviewMp4(
        editor.repo.directory,
        args.clipId ? 'clip' : 'preview',
      );
      const preset: ExportPreset = {
        aspectRatio: plan.aspectRatio,
        widthPx: plan.widthPx,
        heightPx: plan.heightPx,
        fps: { numerator: plan.fps, denominator: 1 },
        format: 'mp4',
        preferFastCanvasEncode: true,
      };
      const written = await runExport(targetWork, editor.repo.directory, preset, {
        outputPath: fullPath,
        signal,
        progress,
        ...(args.cutId && { cutId: args.cutId }),
        clipWindow: {
          startFrame: plan.startFrame,
          endFrame: plan.endFrame,
          includeAudio: args.includeAudio,
        },
        ...(preview && args.includeAudio && { resolvePreviewAudio: preview.resolvePreviewAudio }),
        ...(preview?.stagedSources ? { stagedSources: preview.stagedSources } : {}),
      });
      const sizeBytes = statSync(written).size;
      return {
        previewPath: relativePath,
        mimeType: 'video/mp4',
        aspectRatio: plan.aspectRatio,
        startSec: plan.startSec,
        endSec: plan.endSec,
        durationSec: plan.durationSec,
        widthPx: plan.widthPx,
        heightPx: plan.heightPx,
        fps: plan.fps,
        hasAudio: args.includeAudio,
        sizeBytes,
      };
    },
  );
  // 断线时撤出排队任务，运行中的任务沿同一个队列取消入口释放资源。
  return awaitToolJob(ctx, job);
}
