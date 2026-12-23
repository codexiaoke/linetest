import { randomUUID } from 'node:crypto';
import {
  WorkVisualThemeSchema,
  EditProposalSchema,
  TimelineEditInputSchema,
  formatShortCardId,
  variableAffectedClips,
  findBuiltinStyleKit,
  type VideoToolInput,
  type WorkDocument,
} from '@linetest/contracts';
import { planBulkStylePolish, secToTicks } from '@linetest/core';
import type { ToolContext } from '../tool-context.js';
import { EditDraft, type TimelineOp } from './edit-draft.js';
import { placeMedia, updateClip } from './media-ops.js';
import { setAudio } from './audio-package.js';
import { proposeMediaPlacement } from './media-placement.js';

type Input = VideoToolInput<'edit_timeline'>;
type TimelineEditCommand = NonNullable<Input['commands']>[number];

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

function setWorkTitle(
  ctx: ToolContext,
  draft: EditDraft,
  { title, titleByUser }: Extract<TimelineOp, { op: 'set_style' }>,
) {
  if (title === undefined) return;
  if (ctx.services.isCourseEpisode) throw new Error('课节标题由系列课程统一管理，这里不能改。');
  const current = draft.work.metadata;
  const source = current.titleSource ?? 'user';
  if (source === 'user' && !titleByUser)
    throw new Error(
      '作品标题是用户自己起的，保留不改。用户明确要求改名时，带上 titleByUser: true 重试。',
    );
  const titleSource = titleByUser ? 'user' : 'director';
  if (title === current.title && titleSource === source) return;
  draft.add({ type: 'set_work_title', title, titleSource });
}

function setStyle(
  ctx: ToolContext,
  draft: EditDraft,
  op: Extract<TimelineOp, { op: 'set_style' }>,
) {
  const { styleKitId, visualTheme, aspectRatio, pronunciationDict, variables } = op;
  setWorkTitle(ctx, draft, op);
  if (aspectRatio) draft.add({ type: 'set_aspect_ratio', aspectRatio });
  if (styleKitId) {
    const kit =
      ctx.services.templates?.resolveStyleKit(styleKitId) ?? findBuiltinStyleKit(styleKitId);
    if (!kit) throw new Error('找不到指定风格包：' + styleKitId);
    const { duckingEnabled, duckingGainDb } = kit.audioPackage;
    draft.add({
      type: 'apply_style_kit',
      styleKitId,
      styleKitName: kit.name,
      visualTheme: kit.visualTheme,
      audioMix: { duckingEnabled, duckingGainDb },
    });
  }
  if (visualTheme)
    draft.add({
      type: 'set_visual_theme',
      visualTheme: WorkVisualThemeSchema.parse({ ...draft.work.visualTheme, ...visualTheme }),
    });
  const { colorGrade, gradeIntensity, defaultTransition, transitionDurationSec } = op;
  draft.add(
    ...planBulkStylePolish(draft.work, {
      idFactory: randomUUID,
      ...(colorGrade && { colorGrade }),
      ...(gradeIntensity !== undefined && { gradeIntensity }),
      ...(defaultTransition && { defaultTransition }),
      ...(transitionDurationSec && { transitionDurationSec }),
    }),
  );
  if (pronunciationDict) draft.add({ type: 'set_pronunciation_dict', rules: pronunciationDict });
  for (const variable of variables ?? []) draft.add({ type: 'set_variable', variable });
}

function plan(ctx: ToolContext, draft: EditDraft, op: TimelineOp) {
  switch (op.op) {
    case 'place_media':
      return placeMedia(ctx, draft, op);
    case 'update_clip':
      return updateClip(ctx, draft, op);
    case 'set_audio':
      return setAudio(draft, op);
    case 'set_style':
      return setStyle(ctx, draft, op);
    case 'split_clip':
      return draft.add({
        type: 'split_clip',
        clipId: op.clipId,
        atTick: secToTicks(op.atSec),
        newClipId: randomUUID(),
      });
    case 'remove_clip':
      return draft.add({ type: 'remove_clip', clipId: op.clipId, closeGap: op.ripple });
  }
}

function emptyEditReason(draft: EditDraft, ops: TimelineOp[] = []) {
  for (const op of ops) {
    if (op.op === 'update_clip') {
      if (Object.keys(op).every((key) => key === 'op' || key === 'clipId'))
        return 'update_clip 没有给出要修改的字段';
      if (draft.target(op.clipId).clip.locks.locked) return '目标片段已定稿锁定：' + op.clipId;
      return 'update_clip 未产生变化，请检查片段当前值：' + op.clipId;
    }
    if (op.op === 'set_style' && (op.colorGrade || op.defaultTransition)) {
      const clips = draft.work.tracks
        .filter((t) => t.kind === 'main' || (op.colorGrade && t.kind === 'overlay'))
        .flatMap((t) => t.clips);
      if (!clips.length) return '找不到可应用风格的画面片段';
      if (clips.every((c) => c.locks.locked)) return '目标画面片段均已定稿锁定';
    }
    if (op.op === 'set_audio' && op.bgm === null) return '作品里没有可清空的底乐';
  }
  if (ops.some((op) => op.op === 'set_style' && op.title !== undefined))
    return '标题与当前相同，无需修改。';
  return '没有可应用的时间轴修改，请检查所选目标和定稿锁';
}

/** 待审卡直接撤回，已接受卡须经撤销卡确认。其他改动始终按顺序组成单卡。 */
export async function editTimelineTool(ctx: ToolContext, input: Input) {
  const { withdrawCardId, reason, summary = '时间轴修改', supersedesCardId } = input;
  if (withdrawCardId && reason) {
    const card = ctx.editor.withdraw(withdrawCardId, reason);
    return {
      cardId: card.cardId,
      shortId: formatShortCardId(card.cardId),
      status: card.status,
      ...(card.undoOfCardId && { undoOfCardId: card.undoOfCardId }),
      reason: card.withdrawnReason ?? reason,
    };
  }
  const draft = new EditDraft(ctx.work);
  let commands;
  if (input.commands) {
    commands = TimelineEditInputSchema.parse({ summary, commands: input.commands }).commands;
    for (const command of commands)
      normalizeTimelineCommand(ctx.work, command, draft.disabledZooms);
  } else {
    for (const op of input.ops ?? []) plan(ctx, draft, op);
    commands = draft.commands;
  }
  if (!commands.length) throw new Error(emptyEditReason(draft, input.ops));
  const proposal = EditProposalSchema.parse({ summary, commands });
  const result = await proposeMediaPlacement(ctx, proposal, draft, supersedesCardId);
  return editReceipt(input, result, proposal.commands);
}

function editReceipt(
  input: Input,
  result: Awaited<ReturnType<typeof proposeMediaPlacement>>,
  commands: ReturnType<typeof EditProposalSchema.parse>['commands'],
) {
  const createdClipIds = commands.flatMap((c) =>
    c.type === 'add_clip' ? [c.clip.id] : c.type === 'split_clip' ? [c.newClipId] : [],
  );
  // 工具桥会压缩 card，改字风险也要放到顶层回执中。
  const context = result.card.commandContext ?? [];
  const variableClips = variableAffectedClips(result.card);
  const audioWarnings = context.flatMap((c) => c.audioWarning ?? []);
  if (input.ops?.some((op) => 'privacyBlur' in op && op.privacyBlur?.radius !== undefined))
    audioWarnings.push('隐私模糊当前采用标准强度，未应用指定的 radius。');
  const anchorWarnings = context.flatMap((c) => c.anchorWarning ?? []);
  return {
    ...result,
    ...(createdClipIds.length && { createdClipIds }),
    ...(variableClips.length && { variableClips }),
    ...(audioWarnings.length && { audioWarnings }),
    ...(anchorWarnings.length && { anchorWarnings }),
  };
}
