import { formatShortCardId, VideoToolSchemas } from '@linetest/contracts';
import { buildSilentPacingCommands, planPortraitReflow } from '@linetest/core';
import { planCaptureIdleTrim } from '../capture-edit.js';
import { mergePortraitWarnings, samplePortraitLayoutWarnings } from '../portrait-layout-audit.js';
import type { ToolContext } from './tool-context.js';

/** 竖屏重排提案：先在投影上抽帧审计，再生成修改卡。 */
export async function proposePortraitReflowTool(ctx: ToolContext, input: unknown) {
  const { editor, request, work, propose } = ctx;
  const { summary, clipIds, defaultFit, supersedesCardId } =
    VideoToolSchemas.propose_portrait_reflow.input.parse(input);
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
  const frameWarnings = await samplePortraitLayoutWarnings(
    projected,
    editor.repo.directory,
    clipIds,
  );
  request.throwIfAborted();
  const mergedWarnings = mergePortraitWarnings(warnings, frameWarnings);
  return VideoToolSchemas.propose_portrait_reflow.output.parse({
    ...propose(summary ?? '竖屏布局重排', commands, [], supersedesCardId),
    warningCount: mergedWarnings.length,
  });
}

/** 按阅读语速调整静音台词时长的提案。 */
export function proposeSilentPacingTool(ctx: ToolContext, input: unknown) {
  const { editor, work, propose } = ctx;
  const { summary, cpm, supersedesCardId } =
    VideoToolSchemas.propose_silent_pacing.input.parse(input);
  if (supersedesCardId !== undefined) editor.resolveOpenCard(supersedesCardId, 'supersede');
  const commands = buildSilentPacingCommands(work, cpm);
  if (!commands.length) throw new Error('没有需要调整时长的静音台词');
  return VideoToolSchemas.propose_silent_pacing.output.parse({
    ...propose(summary ?? '调整静音台词阅读时长', commands, [], supersedesCardId),
    updatedClipCount: commands.length,
  });
}

/** 裁剪录屏等待区间的提案；读取旁车期间作品变化时拒绝。 */
export async function proposeTrimCaptureIdlesTool(ctx: ToolContext, input: unknown) {
  const { editor, request, work, propose } = ctx;
  const { summary, clipId, supersedesCardId } =
    VideoToolSchemas.propose_trim_capture_idles.input.parse(input);
  if (supersedesCardId !== undefined) editor.resolveOpenCard(supersedesCardId, 'supersede');
  const { commands, trimmedSpanCount } = await planCaptureIdleTrim(editor, clipId, request);
  if (editor.repo.work !== work) throw new Error('读取等待区间时作品已更新，请重试');
  request.throwIfAborted();
  if (!commands.length) throw new Error('当前录屏取段中没有可裁剪的等待区间');
  return VideoToolSchemas.propose_trim_capture_idles.output.parse({
    ...propose(summary ?? '裁剪录屏等待区间', commands, [], supersedesCardId),
    trimmedSpanCount,
  });
}

/** 主动撤回待审卡；撤回只令卡失效，绝不使改动生效。 */
export function withdrawChangeCardTool(ctx: ToolContext, input: unknown) {
  const { editor } = ctx;
  const { cardId, reason } = VideoToolSchemas.withdraw_change_card.input.parse(input);
  const withdrawn = editor.withdraw(cardId, reason);
  return VideoToolSchemas.withdraw_change_card.output.parse({
    cardId: withdrawn.cardId,
    shortId: formatShortCardId(withdrawn.cardId),
    status: 'withdrawn',
    reason: withdrawn.withdrawnReason ?? reason,
  });
}

/** 通用时间轴改动提案。 */
export function proposeTimelineEditTool(ctx: ToolContext, input: unknown) {
  const { proposeEdit } = ctx;
  const { supersedesCardId, ...proposal } =
    VideoToolSchemas.propose_timeline_edit.input.parse(input);
  return proposeEdit(proposal, supersedesCardId);
}

/** 单个特效或转场提案。 */
export function proposeEffectTool(ctx: ToolContext, input: unknown) {
  const { propose } = ctx;
  const { summary, edit, supersedesCardId } = VideoToolSchemas.propose_effect.input.parse(input);
  return propose(
    summary,
    [
      edit.kind === 'effect'
        ? { type: 'add_effect', clipId: edit.clipId, effect: edit.effect }
        : { type: 'add_transition', transition: edit.transition },
    ],
    [],
    supersedesCardId,
  );
}

/** 以新候选挂载原语画面并切换采用。 */
export function proposePrimitiveSceneTool(ctx: ToolContext, input: unknown) {
  const { take } = ctx;
  const p = VideoToolSchemas.propose_primitive_scene.input.parse(input);
  return take(p, p.scene);
}

/** 以新候选挂载旁白文本并切换采用。 */
export function proposeNarrationTool(ctx: ToolContext, input: unknown) {
  const { take } = ctx;
  const p = VideoToolSchemas.propose_narration.input.parse(input);
  return take(p, p.narration);
}
