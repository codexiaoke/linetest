import type { VideoToolInput, WorkDocument } from '@linetest/contracts';
import {
  AutoEditBranches,
  EditProposalSchema,
  NarrationText,
  SceneBranches,
  VideoToolSchemas,
  formatShortCardId,
  variableAffectedClips,
} from '@linetest/contracts';
import { buildSilentPacingCommands, planPortraitReflow } from '@linetest/core';
import { planCaptureIdleTrim } from '../../../domains/capture/index.js';
import {
  mergePortraitWarnings,
  samplePortraitLayoutWarnings,
} from '../../../domains/media/index.js';
import type { ToolContext } from '../tool-context.js';
import { proposeMediaPlacement } from './media-placement.js';

/** 竖屏重排提案：先在投影上抽帧审计，再生成修改卡。 */
export async function proposePortraitReflowTool(
  ctx: ToolContext,
  input: ReturnType<typeof AutoEditBranches.portrait_reflow.input.parse>,
) {
  const { editor, request, work, propose } = ctx;
  const { summary, clipIds, defaultFit, supersedesCardId } = input;
  if (supersedesCardId !== undefined) editor.resolveOpenCard(supersedesCardId, 'supersede');
  const clips = work.tracks.flatMap((track) => track.clips);
  const known = new Set(clips.map(({ id }) => id));
  const missing = clipIds?.filter((id) => !known.has(id));
  if (missing?.length) throw new Error('找不到竖屏重排片段：' + missing.join('、'));
  const { commands, warnings } = planPortraitReflow(work, {
    ...(clipIds && { clipIds }),
    ...(defaultFit && { defaultFit }),
  });
  if (!commands.length) {
    const locked = warnings
      .filter(({ reason }) => reason === 'manual_check')
      .map(({ clipId }) => clipId);
    const reason = locked.length
      ? '片段已定稿锁定：' + locked.join('、')
      : '所选片段已满足竖屏构图，无需调整';
    throw new Error(`${reason}（warningCount: ${warnings.length}）`);
  }
  const projected = editor.domain.apply(work, commands);
  const frameWarnings = await samplePortraitLayoutWarnings(projected, editor.repo.directory, {
    clipIds,
    analysis: ctx.services.analysis,
    signal: request,
  });
  request.throwIfAborted();
  const mergedWarnings = mergePortraitWarnings(warnings, frameWarnings);
  const compositionWarnings = mergedWarnings.filter((w) => w.compositionKind).map((w) => w.message);
  return AutoEditBranches.portrait_reflow.output.parse({
    ...propose(summary ?? '竖屏布局重排', commands, [], supersedesCardId),
    warningCount: mergedWarnings.length,
    ...(compositionWarnings.length && { compositionWarnings }),
  });
}

/** 按阅读语速调整静音台词时长的提案。 */
export function proposeSilentPacingTool(
  ctx: ToolContext,
  input: ReturnType<typeof AutoEditBranches.silent_pacing.input.parse>,
) {
  const { editor, work, propose } = ctx;
  const { summary, cpm, supersedesCardId } = input;
  if (supersedesCardId !== undefined) editor.resolveOpenCard(supersedesCardId, 'supersede');
  const commands = buildSilentPacingCommands(work, cpm);
  if (!commands.length) throw new Error('没有需要调整时长的静音台词');
  return AutoEditBranches.silent_pacing.output.parse({
    ...propose(summary ?? '调整静音台词阅读时长', commands, [], supersedesCardId),
    updatedClipCount: commands.length,
  });
}

/** 裁剪录屏等待区间的提案；读取旁车期间作品变化时拒绝。 */
export async function proposeTrimCaptureIdlesTool(
  ctx: ToolContext,
  input: ReturnType<typeof AutoEditBranches.trim_capture_idles.input.parse>,
) {
  const { editor, request, work, propose } = ctx;
  const { summary, clipId, supersedesCardId } = input;
  if (supersedesCardId !== undefined) editor.resolveOpenCard(supersedesCardId, 'supersede');
  const { commands, trimmedSpanCount } = await planCaptureIdleTrim(editor, clipId, request, work);
  if (editor.repo.work !== ctx.base.accepted) throw new Error('读取等待区间时作品已更新，请重试');
  request.throwIfAborted();
  if (!commands.length) throw new Error('当前录屏取段中没有可裁剪的等待区间');
  return AutoEditBranches.trim_capture_idles.output.parse({
    ...propose(summary ?? '裁剪录屏等待区间', commands, [], supersedesCardId),
    trimmedSpanCount,
  });
}

/** 待审卡直接撤回；已接受卡只生成撤销请求，必须由创作者批准。 */
export function withdrawChangeCardTool(
  ctx: ToolContext,
  input: VideoToolInput<'withdraw_change_card'>,
) {
  const { editor } = ctx;
  const { cardId, reason } = input;
  const withdrawn = editor.withdraw(cardId, reason);
  return VideoToolSchemas.withdraw_change_card.output.parse({
    cardId: withdrawn.cardId,
    shortId: formatShortCardId(withdrawn.cardId),
    status: withdrawn.status,
    ...(withdrawn.undoOfCardId && { undoOfCardId: withdrawn.undoOfCardId }),
    reason: withdrawn.withdrawnReason ?? reason,
  });
}

type TimelineEditCommand = VideoToolInput<'propose_timeline_edit'>['commands'][number];

function normalizeMediaTakesForCommand(
  work: WorkDocument,
  command: Extract<TimelineEditCommand, { type: 'add_clip' | 'add_take' }>,
  disabledZooms: Set<string>,
) {
  const takes = command.type === 'add_clip' ? command.clip.takes : [command.take];
  for (const { id, payload } of takes) {
    if (payload.kind !== 'media') continue;
    if (
      command.type === 'add_clip' &&
      id === command.clip.activeTakeId &&
      payload.autoZoom === false
    ) {
      disabledZooms.add(command.clip.id);
    }
    delete payload.autoZoom;
    if (!payload.sourceAudio) continue;
    if (!work.assets.some((a) => a.id === payload.assetId && a.kind === 'video')) {
      throw new Error('只有视频素材可以设置原声');
    }
    // 显式开启与缺省采用同一条宿主抽取路径，失败时不留下未绑定的开关。
    if (payload.sourceAudio.mode === 'on') delete payload.sourceAudio;
  }
}

function normalizeTimelineCommand(
  work: WorkDocument,
  command: TimelineEditCommand,
  disabledZooms: Set<string>,
) {
  if (command.type === 'add_clip' || command.type === 'add_take') {
    normalizeMediaTakesForCommand(work, command, disabledZooms);
    return;
  }
  if (command.type !== 'update_annotation') return;
  // update_annotation 整条替换，标记已处理时可能只回传批注的基本字段。
  const previous = work.annotations.find((note) => note.id === command.annotation.id);
  if (previous?.region) command.annotation.region ??= previous.region;
  if (previous?.durationTicks) command.annotation.durationTicks ??= previous.durationTicks;
}

/** 通用时间轴改动提案。 */
export async function proposeTimelineEditTool(
  ctx: ToolContext,
  input: VideoToolInput<'propose_timeline_edit'>,
) {
  const { supersedesCardId, summary, commands, tunableParams, stagingScenePaths } = input;
  const proposal = { summary, commands, tunableParams, stagingScenePaths };
  const disabledZooms = new Set<string>();
  for (const command of proposal.commands) {
    normalizeTimelineCommand(ctx.work, command, disabledZooms);
  }
  const result = await proposeMediaPlacement(ctx, EditProposalSchema.parse(proposal), {
    supersedesCardId,
    disabledZooms,
  });
  // 工具桥会压缩 card，改字风险也要放到顶层回执中。
  const context = result.card.commandContext ?? [];
  const variableClips = variableAffectedClips(result.card);
  const audioWarnings = context.flatMap((c) => c.audioWarning ?? []);
  const anchorWarnings = context.flatMap((c) => c.anchorWarning ?? []);
  return {
    ...result,
    ...(variableClips.length && { variableClips }),
    ...(audioWarnings.length && { audioWarnings }),
    ...(anchorWarnings.length && { anchorWarnings }),
  };
}

/** 以新候选挂载原语画面并切换采用。 */
export function proposePrimitiveSceneTool(
  ctx: ToolContext,
  p: ReturnType<typeof SceneBranches.primitive.input.parse>,
) {
  const { take } = ctx;
  return take(p, p.scene);
}

/** 以新候选挂载旁白文本并切换采用。 */
export function proposeNarrationTool(
  ctx: ToolContext,
  p: ReturnType<typeof NarrationText.input.parse>,
) {
  const { take } = ctx;
  return take(p, p.narration);
}
