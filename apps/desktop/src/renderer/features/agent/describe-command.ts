import {
  AUTO_PLACEMENT_NOTE,
  CLICK_ZOOM_ID_PREFIX,
  clipVariableReferences,
  variableChangeSummary,
  resolveTemplateProps,
  type WorkVariable,
  COLOR_GRADE_PRESETS,
  formatShortCardId,
  originalAudioId,
  isContainerTemplateId,
  TICKS_PER_SECOND,
  WORK_VISUAL_THEME_PRESETS,
  type EffectSpec,
  type TransitionSpec,
} from '@linetest/contracts';
import { containerLayout } from '@linetest/scene-runtime';
import { TRANSITIONS, type ClipView, type TrackView } from '../../shared/model';
import type { Card } from './card-responses';
import {
  clipTarget,
  displayName,
  reviewRange,
  reviewTime,
  trackName,
  type ReviewView,
} from './review-labels';

type Command = Card['commands'][number];
type Context = NonNullable<Card['commandContext']>[number];

function excerpt(text: string) {
  const chars = Array.from(text);
  return chars.length > 12 ? chars.slice(0, 12).join('') + '…' : text;
}

interface CardAdditions {
  variables?: readonly WorkVariable[];
  clips: Map<string, ClipView>;
  tracks: Map<string, Pick<TrackView, 'kind' | 'title'>>;
}

/** 一个独立动作，或同一片段新增并采用版本的合并说明。 */
export interface CommandPresentation {
  group: string;
  text: string;
  tone?: 'add' | 'remove' | 'accent';
  detail?: string;
}

function effectName(effect: EffectSpec) {
  if (effect.kind === 'color_grade') {
    const preset = COLOR_GRADE_PRESETS.find((p) => p.id === effect.preset);
    return preset ? `调色（${preset.label}）` : '调色';
  }
  if (effect.kind === 'annotation') {
    return {
      circle: '圈注',
      underline: '下划线',
      leader: '指示线',
      highlighter: '荧光笔',
      brace: '花括号',
      stamp: '印章',
    }[effect.shape];
  }
  return {
    zoom: '局部缩放',
    focus: '聚光高亮',
    privacy: '隐私打码',
    cursor: '光标平滑',
    gain: '音量增益',
  }[effect.kind];
}

function transitionName(t: TransitionSpec) {
  const direction =
    t.direction && ['push', 'slide', 'wipe', 'whip_pan'].includes(t.kind)
      ? { left: '向左', right: '向右', up: '向上', down: '向下' }[t.direction]
      : '';
  const labels = {
    ...TRANSITIONS,
    fade: '交叉叠化',
    push: '推移',
    slide: '滑入',
    whip_pan: '甩镜',
  };
  return direction + labels[t.kind] + '转场';
}

function volume(db: number) {
  return `${String(db).replace('-', '−')} dB`;
}

function describeSound(
  cmd: Extract<Command, { type: 'set_track_audio' | 'set_audio_mix' | 'set_pronunciation_dict' }>,
  track: string,
) {
  if (cmd.type === 'set_audio_mix') {
    const mix = cmd.audioMix;
    return mix.duckingEnabled
      ? `有人说话时自动调低底乐（${volume(mix.duckingGainDb)}）`
      : '有人说话时保持底乐音量';
  }
  if (cmd.type === 'set_pronunciation_dict') {
    return cmd.rules.length ? `更新读音词典，共 ${cmd.rules.length} 条读音` : '清空读音词典';
  }
  const changes: string[] = [];
  if (cmd.muted !== undefined) changes.push(cmd.muted ? '静音' : '取消静音');
  if (cmd.solo !== undefined) changes.push(cmd.solo ? '单独播放' : '取消单独播放');
  if (cmd.gainDb !== undefined) changes.push('音量 ' + volume(cmd.gainDb));
  return (track.endsWith('轨道') ? track : track + '轨') + changes.join('，');
}

function describeOverlay(
  payload: ClipView['takes'][number]['payload'] | undefined,
  variables?: readonly WorkVariable[],
) {
  if (payload?.kind !== 'custom_scene') return;
  let p = payload.props;
  try {
    p = resolveTemplateProps(payload.templateId, p, variables);
  } catch {
    // 历史卡引用的变量可能已删除，只显示片段名，避免把未知货币误写为人民币。
    return;
  }
  switch (payload.templateId) {
    case 'overlay_news_bug':
      if (typeof p.title === 'string') return '加新闻角标「' + p.title + '」';
      break;
    case 'overlay_news_ticker':
      if (Array.isArray(p.items)) return '加滚动快讯（' + p.items.length + ' 条）';
      break;
    case 'overlay_quote_card':
      if (typeof p.author === 'string') return '加引语卡「' + p.author + '」';
      break;
    case 'overlay_part_callout':
      if (typeof p.title === 'string') return '标注部件「' + p.title + '」';
      break;
    case 'overlay_spec_card':
      if (typeof p.title === 'string') return '加参数卡「' + p.title + '」';
      break;
    case 'overlay_price_tag':
      if (typeof p.price === 'number') {
        const currency = typeof p.currency === 'string' ? p.currency : '¥';
        return (
          '加价格标签 ' + currency + (Number.isInteger(p.price) ? p.price : p.price.toFixed(2))
        );
      }
  }
}

/** 将提案中的一条编辑命令译为可直接阅读的动作。卡内新建对象尚未进入作品快照。 */
export function describeCommand(
  cmd: Command,
  view?: ReviewView,
  additions?: CardAdditions,
  context?: Context,
): CommandPresentation {
  const work = view?.status !== 'empty' ? view?.work : undefined;
  const variables = additions?.variables ?? work?.variables;
  const target = (id: string) => clipTarget(id, view, additions?.clips.get(id));
  const current = 'clipId' in cmd ? target(cmd.clipId) : undefined;
  const { name = '', time = '', clip } = current ?? {};
  const destination = (trackId: string) =>
    trackName(additions?.tracks.get(trackId) ?? work?.tracks.find((t) => t.id === trackId));
  switch (cmd.type) {
    case 'set_variable': {
      const affected =
        context?.affectedClips ??
        work?.tracks
          .flatMap((t) => t.clips)
          .filter((c) =>
            Array.from(clipVariableReferences(c)).some((ref) => ref.id === cmd.variable.id),
          )
          .map((c) => ({ id: c.id, title: c.title, locked: c.locks.locked })) ??
        [];
      const titles = affected.map((c) => ({
        ...c,
        title: displayName(c.title, c.id) || target(c.id).name,
      }));
      return { group: '作品数据', text: variableChangeSummary(cmd.variable, titles) };
    }
    case 'remove_variable': {
      const label =
        context?.variableLabel ?? work?.variables?.find((v) => v.id === cmd.variableId)?.label;
      return {
        group: '作品数据',
        tone: 'remove',
        text: label ? '删除「' + label + '」' : '删除作品数据',
      };
    }
    case 'add_clip': {
      const title = displayName(cmd.clip.title, cmd.clip.id);
      const zooms = cmd.clip.effects.filter(
        (effect) => effect.kind === 'zoom' && effect.id.startsWith(CLICK_ZOOM_ID_PREFIX),
      ).length;
      const payload = cmd.clip.takes.find((take) => take.id === cmd.clip.activeTakeId)?.payload;
      const action =
        describeOverlay(payload, variables) ?? '加入' + (title ? '「' + title + '」' : '新片段');
      return {
        group: '新增片段',
        tone: 'add',
        text:
          `在${destination(cmd.trackId)} ${reviewTime(cmd.clip.range.startTick)} ${action}` +
          (originalAudioId(payload) ? '（含原声）' : '') +
          (zooms ? `（含点击推近 ${zooms} 处）` : ''),
      };
    }
    case 'remove_clip':
      return { group: '删除片段', tone: 'remove', detail: time, text: `删除${name}` };
    case 'move_clip':
      return {
        group: '移动',
        text: `把${name}移到${destination(cmd.trackId)} ${reviewTime(cmd.startTick)}`,
      };
    case 'trim_clip':
      return { group: '裁切', tone: 'accent', text: `把${name}调整为 ${reviewRange(cmd.range)}` };
    case 'split_clip':
      return {
        group: '拆分',
        tone: 'accent',
        text: `在 ${reviewTime(cmd.atTick)} 把${name}切成两段`,
      };
    case 'set_cut':
      return {
        group: '精华版',
        text: context?.cutSummary ?? '保存精华版「' + cmd.cut.title + '」',
        detail: cmd.cut.segments.map(reviewRange).join('、'),
      };
    case 'remove_cut':
      return {
        group: '精华版',
        tone: 'remove',
        text: context?.cutSummary ?? '删除精华版',
      };
    case 'set_aspect_ratio':
      return {
        group: '画幅',
        text: `改为 ${cmd.aspectRatio} ${cmd.aspectRatio === '9:16' ? '竖屏' : '横屏'}`,
      };
    case 'set_visual_theme': {
      const theme = WORK_VISUAL_THEME_PRESETS.find((p) => p.id === cmd.visualTheme.presetId);
      return { group: '成片风格', text: '把成片风格改为' + (theme?.label ?? '自定义配色') };
    }
    case 'add_take':
      return describeNewVersion(cmd, name, time, false, variables);
    case 'edit_take': {
      const payload = clip?.takes.find((t) => t.id === cmd.takeId)?.payload;
      const old = payload?.kind === 'narration' ? payload : undefined;
      const text = context?.baseText ?? old?.text;
      const secondaryText = context ? context.secondaryText : old?.secondaryText;
      const changes = [];
      if (text && (text.trim() !== cmd.text || cmd.secondaryText === undefined))
        changes.push(`把「${excerpt(text)}」改成「${excerpt(cmd.text)}」`);
      else if (!text) changes.push(`把正文改成「${excerpt(cmd.text)}」`);
      if (cmd.secondaryText !== undefined) {
        const previous = secondaryText ? `「${excerpt(secondaryText)}」` : '';
        changes.push(
          cmd.secondaryText
            ? `把副文${previous}改成「${excerpt(cmd.secondaryText)}」`
            : `清除副文${previous}`,
        );
      }
      return { group: '改字', tone: 'accent', text: changes.join('，'), detail: time };
    }
    case 'switch_take':
    case 'remove_take': {
      const take = clip?.takes.find((t) => t.id === cmd.takeId);
      const label = displayName(take?.label, cmd.takeId);
      const version = label ? `「${label}」` : '指定版本';
      return cmd.type === 'switch_take'
        ? {
            group: '切换版本',
            tone: 'accent',
            detail: time,
            text: `把${name}换成${version}${originalAudioId(take?.payload) ? '（含原声）' : ''}`,
          }
        : { group: '删除版本', tone: 'remove', detail: time, text: `删除${name}的${version}` };
    }
    case 'set_anchor':
      return {
        group: '对齐',
        detail: time,
        text: cmd.anchor
          ? `让${name}跟随${target(cmd.anchor.targetClipId).name}移动`
          : `取消${name}的跟随`,
      };
    case 'set_transform':
      return {
        group: '构图',
        detail: time,
        text: `调整${name}在 ${cmd.aspectRatio} 画面中的位置和大小`,
      };
    case 'add_effect':
    case 'update_effect':
      return cmd.type === 'add_effect'
        ? {
            group: '特效',
            tone: 'add',
            detail: time,
            text: `给${name}加上${effectName(cmd.effect)}`,
          }
        : {
            group: '特效',
            tone: 'accent',
            detail: time,
            text: `调整${name}的${effectName(cmd.effect)}`,
          };
    case 'remove_effect': {
      const effect = clip?.effects.find((e) => e.id === cmd.effectId);
      return {
        group: '特效',
        tone: 'remove',
        detail: time,
        text: `去掉${name}的${effect ? effectName(effect) : '特效'}`,
      };
    }
    case 'add_transition':
    case 'update_transition':
    case 'remove_transition': {
      const t =
        cmd.type === 'remove_transition'
          ? work?.transitions.find((item) => item.id === cmd.transitionId)
          : cmd.transition;
      if (!t) return { group: '转场', tone: 'remove', text: '去掉转场' };
      const from = target(t.fromClipId);
      const to = target(t.toClipId);
      const between = from.clip && to.clip ? `${from.name}和${to.name}之间` : '两个片段之间';
      const label = transitionName(t);
      if (cmd.type === 'remove_transition')
        return { group: '转场', tone: 'remove', text: `去掉${between}的${label}` };
      const adding = cmd.type === 'add_transition';
      return {
        group: '转场',
        tone: adding ? 'add' : 'accent',
        text: adding ? `在${between}加${label}` : `调整${between}的${label}`,
        detail: `持续 ${Number((t.durationTicks / TICKS_PER_SECOND).toFixed(3))} 秒`,
      };
    }
    case 'update_primitive':
      return { group: '画面元素', detail: time, text: `修改${name}中的画面元素` };
    case 'add_annotation':
    case 'update_annotation': {
      const a = cmd.annotation;
      const note = displayName(a.text, a.id);
      const label = note ? `批注“${note}”` : `${reviewTime(a.atTick)} 的批注`;
      if (cmd.type === 'add_annotation')
        return {
          group: '批注',
          tone: 'add',
          text: `在 ${reviewTime(a.atTick)} 添加${note ? label : '批注'}`,
        };
      const previous = work?.annotations.find((item) => item.id === a.id);
      const status = a.status === 'resolved' ? '已处理' : '待处理';
      return {
        group: '批注',
        text:
          previous?.status === a.status
            ? `更新 ${reviewTime(a.atTick)} 的${note ? label : '批注'}`
            : `把${label}标为${status}`,
      };
    }
    case 'add_track':
      return { group: '轨道', tone: 'add', text: `新增一条${trackName(cmd.track)}轨` };
    case 'remove_track': {
      const track =
        additions?.tracks.get(cmd.trackId) ?? work?.tracks.find((t) => t.id === cmd.trackId);
      const title = displayName(context?.trackTitle ?? track?.title, cmd.trackId);
      return {
        group: '轨道',
        tone: 'remove',
        text: title ? `删除空轨道「${title}」` : '删除空轨道',
      };
    }
    case 'set_track_audio':
    case 'set_audio_mix':
    case 'set_pronunciation_dict':
      return {
        group: '声音',
        text: describeSound(cmd, cmd.type === 'set_track_audio' ? destination(cmd.trackId) : ''),
      };
    case 'set_media_playback': {
      const p = cmd.playback;
      if (!p) return { group: '播放', detail: time, text: `恢复${name}的默认播放方式` };
      if (p.mode === 'freeze')
        return {
          group: '播放',
          detail: time,
          text: `把${name}定格在原片第 ${p.sourceFrame + 1} 帧`,
        };
      const parts = [`${p.speed} 倍速`, p.reverse && '倒放', p.loop && '循环'].filter(Boolean);
      return { group: '播放', detail: time, text: `把${name}改为 ${parts.join('、')}` };
    }
  }
}

function describeNewVersion(
  cmd: Extract<Command, { type: 'add_take' }>,
  name: string,
  time: string,
  adopted: boolean,
  variables?: readonly WorkVariable[],
): CommandPresentation {
  return {
    group: adopted ? '换新版本' : '新增版本',
    tone: adopted ? 'accent' : 'add',
    text:
      (adopted ? `给${name}做了一个新版本并换上` : `给${name}做一个新版本`) +
      (originalAudioId(cmd.take.payload) ? '（含原声）' : ''),
    detail: [
      time,
      describeOverlay(cmd.take.payload, variables) ?? displayName(cmd.take.label, cmd.take.id),
    ]
      .filter(Boolean)
      .join(' · '),
  };
}

/** 仅合并与同卡容器洞口完全匹配的两条横竖屏定位命令，保留其他构图调整。 */
function containerRows(commands: readonly Command[], view: ReviewView) {
  const rows = new Map<Command, CommandPresentation | null>();
  for (const cmd of commands) {
    if (cmd.type !== 'add_clip' && cmd.type !== 'add_take') continue;
    const payload =
      cmd.type === 'add_clip'
        ? cmd.clip.takes.find((t) => t.id === cmd.clip.activeTakeId)?.payload
        : cmd.take.payload;
    if (
      payload?.kind !== 'custom_scene' ||
      !payload.templateId ||
      !isContainerTemplateId(payload.templateId)
    )
      continue;
    const id = payload.templateId;
    const layout = containerLayout(id, payload.props);
    const aspect = view && view.status !== 'empty' ? view.work.aspectRatio : '16:9';
    const [a, b] = layout[aspect];
    for (const [i, first] of commands.entries()) {
      const second = commands[i + 1];
      if (
        first.type !== 'set_transform' ||
        first.aspectRatio !== '16:9' ||
        second?.type !== 'set_transform' ||
        second.aspectRatio !== '9:16' ||
        first.clipId !== second.clipId
      )
        continue;
      const slot = layout['16:9'].findIndex((_, index) =>
        [first, second].every(({ aspectRatio, transform: t }) => {
          const box = layout[aspectRatio][index];
          return (
            box &&
            t.fit === 'cover' &&
            t.x === box.x &&
            t.y === box.y &&
            t.width === box.width &&
            t.height === box.height
          );
        }),
      );
      if (slot < 0) continue;
      const label = {
        overlay_phone_mockup: '手机样机',
        overlay_laptop_mockup: '笔记本样机',
        overlay_split_screen: a?.y !== b?.y ? '上下分屏' : '左右分屏',
        overlay_picture_in_picture: slot === 0 ? '画中画主画面' : '画中画小窗',
      }[id];
      const { name, time } = clipTarget(first.clipId, view);
      rows.set(first, { group: '构图', detail: time, text: `把${name}放进${label}` });
      rows.set(second, null);
    }
  }
  return rows;
}

/** 同卡新增的轨道和片段可供后续命令指代，不回写作品。不同片段的版本操作可以交错出现。 */
export function describeCommands(
  commands: readonly Command[],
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
  const versions = new Map<
    string,
    { index: number; command: Extract<Command, { type: 'add_take' }> }
  >();
  for (const [index, cmd] of commands.entries()) {
    if (cmd.type === 'add_track') added.tracks.set(cmd.track.id, cmd.track);
    if (cmd.type === 'add_clip') added.clips.set(cmd.clip.id, cmd.clip);
    if (cmd.type === 'add_take') versions.set(cmd.clipId, { index: rows.length, command: cmd });
    if (cmd.type === 'switch_take' || cmd.type === 'remove_take') {
      const pending = versions.get(cmd.clipId);
      versions.delete(cmd.clipId);
      if (cmd.type === 'switch_take' && pending?.command.take.id === cmd.takeId) {
        const { name, time } = clipTarget(cmd.clipId, view, added.clips.get(cmd.clipId));
        rows[pending.index] = describeNewVersion(pending.command, name, time, true, variables);
        continue;
      }
    }
    const container = containers.get(cmd);
    if (container !== null)
      rows.push(
        container ??
          describeCommand(
            cmd,
            view,
            added,
            context?.find((c) => c.commandIndex === index),
          ),
      );
  }
  return rows;
}

/** 检查命令本身和它携带的片段、转场等对象，不遍历画面脚本参数或逐词时间表。 */
function mentionsId(text: string, cmd: Command) {
  const hasId = (object: object) =>
    Object.entries(object).some(
      ([key, value]) =>
        (key === 'id' || key.endsWith('Id')) && typeof value === 'string' && text.includes(value),
    );
  return (
    hasId(cmd) ||
    Object.values(cmd).some(
      (value) => value && typeof value === 'object' && !Array.isArray(value) && hasId(value),
    )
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
  if (
    card.commands.length === 1 &&
    (first?.type === 'set_variable' || first?.type === 'remove_variable')
  )
    return describeCommand(first, view, undefined, card.commandContext?.[0]).text;
  if (summary && !card.commands.some((cmd) => mentionsId(summary, cmd))) return summary;
  const note = card.summary.endsWith(AUTO_PLACEMENT_NOTE) ? AUTO_PLACEMENT_NOTE : '';
  if (card.stagingScenePaths.length === 1) return '新建一个画面' + note;
  const rows = describeCommands(card.commands, view, card.commandContext);
  return (
    (rows.length > 1 ? `调整作品中的 ${rows.length} 处内容` : (rows[0]?.text ?? '修改作品')) + note
  );
}
