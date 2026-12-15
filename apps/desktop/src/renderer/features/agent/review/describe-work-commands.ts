import {
  WORK_VISUAL_THEME_PRESETS,
  clipVariableReferences,
  findBuiltinStyleKit,
  variableChangeSummary,
} from '@linetest/contracts';
import {
  describeSound,
  type CommandPresentation,
  type ReviewCommand,
} from './describe-command-helpers';
import type { DescribeEnv } from './describe-clip-commands';
import { displayName, reviewRange, reviewTime, trackName } from './review-labels';

export function describeVariableCommand(
  cmd: Extract<ReviewCommand, { type: 'set_variable' | 'remove_variable' }>,
  env: DescribeEnv,
): CommandPresentation {
  if (cmd.type === 'remove_variable') {
    const label =
      env.context?.variableLabel ??
      env.work?.variables?.find((v) => v.id === cmd.variableId)?.label;
    return {
      group: '作品数据',
      tone: 'remove',
      text: label ? '删除「' + label + '」' : '删除作品数据',
    };
  }
  const affected =
    env.context?.affectedClips ??
    env.work?.tracks
      .flatMap((t) => t.clips)
      .filter((c) =>
        Array.from(clipVariableReferences(c)).some((ref) => ref.id === cmd.variable.id),
      )
      .map((c) => ({ id: c.id, title: c.title, locked: c.locks.locked })) ??
    [];
  const titles = affected.map((c) => ({
    ...c,
    title: displayName(c.title, c.id) || env.target(c.id).name,
  }));
  return { group: '作品数据', text: variableChangeSummary(cmd.variable, titles) };
}

export function describeAnnotationCommand(
  cmd: Extract<ReviewCommand, { type: 'add_annotation' | 'update_annotation' }>,
  env: DescribeEnv,
): CommandPresentation {
  const a = cmd.annotation;
  const note = displayName(a.text, a.id);
  const label = note ? `批注“${note}”` : `${reviewTime(a.atTick)} 的批注`;
  if (cmd.type === 'add_annotation') {
    return {
      group: '批注',
      tone: 'add',
      text: `在 ${reviewTime(a.atTick)} 添加${note ? label : '批注'}`,
    };
  }
  const previous = env.work?.annotations.find((item) => item.id === a.id);
  const status = a.status === 'resolved' ? '已处理' : '待处理';
  return {
    group: '批注',
    text:
      previous?.status === a.status
        ? `更新 ${reviewTime(a.atTick)} 的${note ? label : '批注'}`
        : `把${label}标为${status}`,
  };
}

export function describeCutCommand(
  cmd: Extract<ReviewCommand, { type: 'set_cut' | 'remove_cut' }>,
  env: DescribeEnv,
): CommandPresentation {
  if (cmd.type === 'remove_cut') {
    return { group: '精华版', tone: 'remove', text: env.context?.cutSummary ?? '删除精华版' };
  }
  return {
    group: '精华版',
    text: env.context?.cutSummary ?? '保存精华版「' + cmd.cut.title + '」',
    detail: cmd.cut.segments.map(reviewRange).join('、'),
  };
}

export function describeTrackCommand(
  cmd: Extract<ReviewCommand, { type: 'add_track' | 'remove_track' }>,
  env: DescribeEnv,
): CommandPresentation {
  if (cmd.type === 'add_track') {
    return { group: '轨道', tone: 'add', text: `新增一条${trackName(cmd.track)}轨` };
  }
  const track =
    env.additions?.tracks.get(cmd.trackId) ?? env.work?.tracks.find((t) => t.id === cmd.trackId);
  const title = displayName(env.context?.trackTitle ?? track?.title, cmd.trackId);
  return { group: '轨道', tone: 'remove', text: title ? `删除空轨道「${title}」` : '删除空轨道' };
}

export function describeWorkMetaCommand(
  cmd: Extract<
    ReviewCommand,
    {
      type:
        | 'set_aspect_ratio'
        | 'set_visual_theme'
        | 'apply_style_kit'
        | 'set_track_audio'
        | 'set_audio_mix'
        | 'set_pronunciation_dict';
    }
  >,
  env: DescribeEnv,
): CommandPresentation {
  if (cmd.type === 'set_aspect_ratio') {
    return {
      group: '画幅',
      text: `改为 ${cmd.aspectRatio} ${cmd.aspectRatio === '9:16' ? '竖屏' : '横屏'}`,
    };
  }
  if (cmd.type === 'set_visual_theme') {
    const theme = WORK_VISUAL_THEME_PRESETS.find((p) => p.id === cmd.visualTheme.presetId);
    return { group: '成片风格', text: '把成片风格改为' + (theme?.label ?? '自定义配色') };
  }
  if (cmd.type === 'apply_style_kit') {
    const name =
      displayName(cmd.styleKitName, cmd.styleKitId) || findBuiltinStyleKit(cmd.styleKitId)?.name;
    const changes = [];
    if (cmd.preferredTransition)
      changes.push(cmd.skipLockedTransitions ? '更新未定稿转场' : '更新已有转场');
    if (cmd.audioMix) changes.push('调整人声闪避');
    return {
      group: '成片风格',
      text: name ? `把整片风格切换为「${name}」` : '切换整片风格',
      ...(changes.length ? { detail: changes.join('，') } : {}),
    };
  }
  return {
    group: '声音',
    text: describeSound(cmd, cmd.type === 'set_track_audio' ? env.destination(cmd.trackId) : ''),
  };
}
