import {
  CLICK_ZOOM_ID_PREFIX,
  TICKS_PER_SECOND,
  originalAudioId,
  type WorkVariable,
} from '@linetest/contracts';
import type { ClipView, WorkView } from '../../../shared/model';
import {
  describeNewVersion,
  describeOverlay,
  effectName,
  excerpt,
  transitionName,
  type CardAdditions,
  type CommandContextEntry,
  type CommandPresentation,
  type ReviewCommand,
} from './describe-command-helpers';
import { clipTarget, displayName, reviewRange, reviewTime, type ReviewView } from './review-labels';

export interface DescribeEnv {
  readonly view?: ReviewView | undefined;
  readonly work: WorkView['work'] | undefined;
  readonly variables: readonly WorkVariable[] | undefined;
  readonly additions?: CardAdditions | undefined;
  readonly context?: CommandContextEntry | undefined;
  readonly target: (id: string) => ReturnType<typeof clipTarget>;
  readonly destination: (trackId: string) => string;
}

export function describeAddClip(
  cmd: Extract<ReviewCommand, { type: 'add_clip' }>,
  env: DescribeEnv,
): CommandPresentation {
  const title = displayName(cmd.clip.title, cmd.clip.id);
  const zooms = cmd.clip.effects.filter(
    (effect) => effect.kind === 'zoom' && effect.id.startsWith(CLICK_ZOOM_ID_PREFIX),
  ).length;
  const payload = cmd.clip.takes.find((take) => take.id === cmd.clip.activeTakeId)?.payload;
  const action =
    describeOverlay(payload, env.variables) ?? '加入' + (title ? '「' + title + '」' : '新片段');
  return {
    group: '新增片段',
    tone: 'add',
    text:
      `在${env.destination(cmd.trackId)} ${reviewTime(cmd.clip.range.startTick)} ${action}` +
      (originalAudioId(payload) ? '（含原声）' : '') +
      (zooms ? `（含点击推近 ${zooms} 处）` : ''),
  };
}

export function describeBasicClipCommand(
  cmd: Extract<
    ReviewCommand,
    {
      type:
        | 'remove_clip'
        | 'move_clip'
        | 'trim_clip'
        | 'split_clip'
        | 'set_anchor'
        | 'set_transform'
        | 'update_primitive';
    }
  >,
  env: DescribeEnv,
): CommandPresentation {
  const current = env.target(cmd.clipId);
  switch (cmd.type) {
    case 'remove_clip':
      return {
        group: '删除片段',
        tone: 'remove',
        detail: current.time,
        text: `删除${current.name}`,
      };
    case 'move_clip':
      return {
        group: '移动',
        text: `把${current.name}移到${env.destination(cmd.trackId)} ${reviewTime(cmd.startTick)}`,
      };
    case 'trim_clip':
      return {
        group: '裁切',
        tone: 'accent',
        text: `把${current.name}调整为 ${reviewRange(cmd.range)}`,
      };
    case 'split_clip':
      return {
        group: '拆分',
        tone: 'accent',
        text: `在 ${reviewTime(cmd.atTick)} 把${current.name}切成两段`,
      };
    case 'set_anchor':
      return {
        group: '对齐',
        detail: current.time,
        text: cmd.anchor
          ? `让${current.name}跟随${env.target(cmd.anchor.targetClipId).name}移动`
          : `取消${current.name}的跟随`,
      };
    case 'set_transform':
      return {
        group: '构图',
        detail: current.time,
        text: `调整${current.name}在 ${cmd.aspectRatio} 画面中的位置和大小`,
      };
    case 'update_primitive':
      return { group: '画面元素', detail: current.time, text: `修改${current.name}中的画面元素` };
  }
}

function primaryTextChange(
  oldText: string | undefined,
  nextText: string,
  hasSecondary: boolean,
): string | undefined {
  if (!oldText) return `把正文改成「${excerpt(nextText)}」`;
  if (oldText.trim() !== nextText || !hasSecondary) {
    return `把「${excerpt(oldText)}」改成「${excerpt(nextText)}」`;
  }
  return undefined;
}

function secondaryTextChange(
  oldSecondary: string | undefined,
  nextSecondary: string | undefined,
): string | undefined {
  if (nextSecondary === undefined) return undefined;
  const previous = oldSecondary ? `「${excerpt(oldSecondary)}」` : '';
  return nextSecondary
    ? `把副文${previous}改成「${excerpt(nextSecondary)}」`
    : `清除副文${previous}`;
}

export function describeEditTake(
  cmd: Extract<ReviewCommand, { type: 'edit_take' }>,
  clip: ClipView | undefined,
  time: string,
  context?: CommandContextEntry,
): CommandPresentation {
  const payload = clip?.takes.find((t) => t.id === cmd.takeId)?.payload;
  const old = payload?.kind === 'narration' ? payload : undefined;
  const oldText = context?.baseText ?? old?.text;
  const oldSecondary = context ? context.secondaryText : old?.secondaryText;
  const changes = [
    primaryTextChange(oldText, cmd.text, cmd.secondaryText !== undefined),
    secondaryTextChange(oldSecondary, cmd.secondaryText),
  ].filter(Boolean);
  return { group: '改字', tone: 'accent', text: changes.join('，'), detail: time };
}

export function describeTakeVersion(
  cmd: Extract<ReviewCommand, { type: 'add_take' | 'switch_take' | 'remove_take' }>,
  env: DescribeEnv,
): CommandPresentation {
  const current = env.target(cmd.clipId);
  if (cmd.type === 'add_take') {
    return describeNewVersion({
      cmd,
      name: current.name,
      time: current.time,
      adopted: false,
      variables: env.variables,
    });
  }
  const take = current.clip?.takes.find((t) => t.id === cmd.takeId);
  const label = displayName(take?.label, cmd.takeId);
  const version = label ? `「${label}」` : '指定版本';
  if (cmd.type === 'switch_take') {
    return {
      group: '切换版本',
      tone: 'accent',
      detail: current.time,
      text: `把${current.name}换成${version}${originalAudioId(take?.payload) ? '（含原声）' : ''}`,
    };
  }
  return {
    group: '删除版本',
    tone: 'remove',
    detail: current.time,
    text: `删除${current.name}的${version}`,
  };
}

export function describeEffectCommand(
  cmd: Extract<ReviewCommand, { type: 'add_effect' | 'update_effect' | 'remove_effect' }>,
  env: DescribeEnv,
): CommandPresentation {
  const current = env.target(cmd.clipId);
  if (cmd.type === 'remove_effect') {
    const effect = current.clip?.effects.find((e) => e.id === cmd.effectId);
    return {
      group: '特效',
      tone: 'remove',
      detail: current.time,
      text: `去掉${current.name}的${effect ? effectName(effect) : '特效'}`,
    };
  }
  const adding = cmd.type === 'add_effect';
  return {
    group: '特效',
    tone: adding ? 'add' : 'accent',
    detail: current.time,
    text: adding
      ? `给${current.name}加上${effectName(cmd.effect)}`
      : `调整${current.name}的${effectName(cmd.effect)}`,
  };
}

export function describeTransitionCommand(
  cmd: Extract<
    ReviewCommand,
    { type: 'add_transition' | 'update_transition' | 'remove_transition' }
  >,
  env: DescribeEnv,
): CommandPresentation {
  const t =
    cmd.type === 'remove_transition'
      ? env.work?.transitions.find((item) => item.id === cmd.transitionId)
      : cmd.transition;
  if (!t) return { group: '转场', tone: 'remove', text: '去掉转场' };
  const from = env.target(t.fromClipId);
  const to = env.target(t.toClipId);
  const between = from.clip && to.clip ? `${from.name}和${to.name}之间` : '两个片段之间';
  const label = transitionName(t);
  if (cmd.type === 'remove_transition') {
    return { group: '转场', tone: 'remove', text: `去掉${between}的${label}` };
  }
  const adding = cmd.type === 'add_transition';
  return {
    group: '转场',
    tone: adding ? 'add' : 'accent',
    text: adding ? `在${between}加${label}` : `调整${between}的${label}`,
    detail: `持续 ${Number((t.durationTicks / TICKS_PER_SECOND).toFixed(3))} 秒`,
  };
}

export function describePlaybackCommand(
  cmd: Extract<ReviewCommand, { type: 'set_media_playback' }>,
  env: DescribeEnv,
): CommandPresentation {
  const current = env.target(cmd.clipId);
  const p = cmd.playback;
  if (!p) return { group: '播放', detail: current.time, text: `恢复${current.name}的默认播放方式` };
  if (p.mode === 'freeze') {
    return {
      group: '播放',
      detail: current.time,
      text: `把${current.name}定格在原片第 ${p.sourceFrame + 1} 帧`,
    };
  }
  const parts = [`${p.speed} 倍速`, p.reverse && '倒放', p.loop && '循环'].filter(Boolean);
  return { group: '播放', detail: current.time, text: `把${current.name}改为 ${parts.join('、')}` };
}
