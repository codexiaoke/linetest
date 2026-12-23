import { AUTO_PLACEMENT_NOTE, formatShortCardId } from '@linetest/contracts';
import type { Card } from './card-responses';
import {
  describeAddClip,
  describeBasicClipCommand,
  describeEditTake,
  describeEffectCommand,
  describePlaybackCommand,
  describeTakeVersion,
  describeTransitionCommand,
  type DescribeEnv,
} from './describe-clip-commands';
import {
  describeNewVersion,
  mentionsId,
  type CardAdditions,
  type CommandContextEntry,
  type CommandPresentation,
  type ReviewCommand,
} from './describe-command-helpers';
import { containerRows } from './describe-container-rows';
import {
  describeAnnotationCommand,
  describeCutCommand,
  describeTrackCommand,
  describeVariableCommand,
  describeWorkMetaCommand,
} from './describe-work-commands';
import { clipTarget, displayName, trackName, type ReviewView } from './review-labels';

export type { CommandPresentation } from './describe-command-helpers';

function buildEnv(
  view: ReviewView,
  additions: CardAdditions | undefined,
  context: CommandContextEntry | undefined,
): DescribeEnv {
  const work = view?.status !== 'empty' ? view?.work : undefined;
  return {
    view,
    work,
    variables: additions?.variables ?? work?.variables,
    additions,
    context,
    target: (id: string) => clipTarget(id, view, additions?.clips.get(id)),
    destination: (trackId: string) =>
      trackName(additions?.tracks.get(trackId) ?? work?.tracks.find((t) => t.id === trackId)),
  };
}

type CommandHandlerMap = {
  [K in ReviewCommand['type']]: (
    cmd: Extract<ReviewCommand, { type: K }>,
    env: DescribeEnv,
  ) => CommandPresentation;
};

const COMMAND_HANDLERS: CommandHandlerMap = {
  set_variable: describeVariableCommand,
  remove_variable: describeVariableCommand,
  add_clip: describeAddClip,
  remove_clip: describeBasicClipCommand,
  move_clip: describeBasicClipCommand,
  trim_clip: describeBasicClipCommand,
  split_clip: describeBasicClipCommand,
  set_anchor: describeBasicClipCommand,
  set_transform: describeBasicClipCommand,
  update_primitive: describeBasicClipCommand,
  add_take: describeTakeVersion,
  switch_take: describeTakeVersion,
  remove_take: describeTakeVersion,
  edit_take: (cmd, env) => {
    const target = env.target(cmd.clipId);
    return describeEditTake(cmd, target.clip, target.time, env.context);
  },
  add_effect: describeEffectCommand,
  update_effect: describeEffectCommand,
  remove_effect: describeEffectCommand,
  add_transition: describeTransitionCommand,
  update_transition: describeTransitionCommand,
  remove_transition: describeTransitionCommand,
  add_annotation: describeAnnotationCommand,
  update_annotation: describeAnnotationCommand,
  set_cut: describeCutCommand,
  remove_cut: describeCutCommand,
  add_track: describeTrackCommand,
  remove_track: describeTrackCommand,
  set_work_title: (cmd) => ({ group: '标题', text: `标题改为「${cmd.title}」` }),
  set_aspect_ratio: describeWorkMetaCommand,
  set_visual_theme: describeWorkMetaCommand,
  apply_style_kit: describeWorkMetaCommand,
  set_track_audio: describeWorkMetaCommand,
  set_audio_mix: describeWorkMetaCommand,
  set_pronunciation_dict: describeWorkMetaCommand,
  set_media_playback: describePlaybackCommand,
};

function dispatchCommand<K extends ReviewCommand['type']>(
  cmd: Extract<ReviewCommand, { type: K }>,
  env: DescribeEnv,
): CommandPresentation {
  return COMMAND_HANDLERS[cmd.type](cmd, env);
}

/** 将提案中的一条编辑命令译为可直接阅读的动作。卡内新建对象尚未进入作品快照。 */
export function describeCommand(
  cmd: ReviewCommand,
  view?: ReviewView,
  additions?: CardAdditions,
  context?: CommandContextEntry,
): CommandPresentation {
  return dispatchCommand(cmd, buildEnv(view, additions, context));
}

type PendingVersion = { index: number; command: Extract<ReviewCommand, { type: 'add_take' }> };

function tryMergeVersionSwitch(
  cmd: ReviewCommand,
  versions: Map<string, PendingVersion>,
  rows: CommandPresentation[],
  env: { view: ReviewView; added: CardAdditions },
): boolean {
  if (cmd.type !== 'switch_take' && cmd.type !== 'remove_take') return false;
  const pending = versions.get(cmd.clipId);
  versions.delete(cmd.clipId);
  if (cmd.type !== 'switch_take' || pending?.command.take.id !== cmd.takeId) return false;
  const { name, time } = clipTarget(cmd.clipId, env.view, env.added.clips.get(cmd.clipId));
  rows[pending.index] = describeNewVersion({
    cmd: pending.command,
    name,
    time,
    adopted: true,
    variables: env.added.variables,
  });
  return true;
}

/** 同卡新增的轨道和片段可供后续命令指代，不回写作品。不同片段的版本操作可以交错出现。 */
export function describeCommands(
  commands: readonly ReviewCommand[],
  view?: ReviewView,
  context?: Card['commandContext'],
): CommandPresentation[] {
  const rows: CommandPresentation[] = [];
  const containers = containerRows(commands, view);
  // 同一张卡也可能先设值再加入引用，后写入的值与最终画面一致。
  const variables = [
    ...(view && view.status !== 'empty' ? (view.work.variables ?? []) : []),
    ...commands.flatMap((cmd) => (cmd.type === 'set_variable' ? [cmd.variable] : [])),
  ];
  const added: CardAdditions = { clips: new Map(), tracks: new Map(), variables };
  const versions = new Map<string, PendingVersion>();
  for (const [index, cmd] of commands.entries()) {
    if (cmd.type === 'add_track') added.tracks.set(cmd.track.id, cmd.track);
    if (cmd.type === 'add_clip') added.clips.set(cmd.clip.id, cmd.clip);
    if (cmd.type === 'add_take') versions.set(cmd.clipId, { index: rows.length, command: cmd });
    if (tryMergeVersionSwitch(cmd, versions, rows, { view, added })) continue;
    const container = containers.get(cmd);
    if (container === null) continue;
    const entryContext = context?.find((c) => c.commandIndex === index);
    rows.push(container ?? describeCommand(cmd, view, added, entryContext));
  }
  return rows;
}

function isSingleVariableCard(card: Card): boolean {
  const first = card.commands[0];
  return (
    card.commands.length === 1 &&
    (first?.type === 'set_variable' || first?.type === 'remove_variable')
  );
}

/** 旧卡的摘要可能直接含命令或路径，保留原文供技术详情回查。 */
export function cardSummary(card: Card, view?: ReviewView): string {
  const summary = displayName(card.summary).replace(/模板至运行时 v\d+/g, '画面模板');
  if (card.undoOfCardId) {
    const target = '撤销 ' + formatShortCardId(card.undoOfCardId);
    return card.status === 'undone' ? target + ' 已恢复' : summary || target;
  }
  const first = card.commands[0];
  if (first && isSingleVariableCard(card)) {
    return describeCommand(first, view, undefined, card.commandContext?.[0]).text;
  }
  if (summary && !card.commands.some((cmd) => mentionsId(summary, cmd))) return summary;
  const note = card.summary.endsWith(AUTO_PLACEMENT_NOTE) ? AUTO_PLACEMENT_NOTE : '';
  if (card.stagingScenePaths.length === 1) return '新建一个画面' + note;
  const rows = describeCommands(card.commands, view, card.commandContext);
  const label =
    rows.length > 1 ? `调整作品中的 ${rows.length} 处内容` : (rows[0]?.text ?? '修改作品');
  return label + note;
}
