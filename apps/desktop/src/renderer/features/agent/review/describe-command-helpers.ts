import {
  COLOR_GRADE_PRESETS,
  originalAudioId,
  resolveTemplateProps,
  type EffectSpec,
  type TransitionSpec,
  type WorkVariable,
} from '@linetest/contracts';
import { TRANSITIONS, type ClipView, type TrackView } from '../../../shared/model';
import type { Card } from './card-responses';
import { displayName } from './review-labels';

export type ReviewCommand = Card['commands'][number];
export type CommandContextEntry = NonNullable<Card['commandContext']>[number];

export interface CardAdditions {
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

export function excerpt(text: string): string {
  const chars = Array.from(text);
  return chars.length > 12 ? chars.slice(0, 12).join('') + '…' : text;
}

export function effectName(effect: EffectSpec): string {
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

export function transitionName(t: TransitionSpec): string {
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

export function volume(db: number): string {
  return `${String(db).replace('-', '−')} dB`;
}

export function describeSound(
  cmd: Extract<
    ReviewCommand,
    { type: 'set_track_audio' | 'set_audio_mix' | 'set_pronunciation_dict' }
  >,
  track: string,
): string {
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

const OVERLAY_FORMATTERS: Record<string, (props: Record<string, unknown>) => string | undefined> = {
  overlay_news_bug: (p) =>
    typeof p.title === 'string' ? '加新闻角标「' + p.title + '」' : undefined,
  overlay_news_ticker: (p) =>
    Array.isArray(p.items) ? '加滚动快讯（' + p.items.length + ' 条）' : undefined,
  overlay_quote_card: (p) =>
    typeof p.author === 'string' ? '加引语卡「' + p.author + '」' : undefined,
  overlay_part_callout: (p) =>
    typeof p.title === 'string' ? '标注部件「' + p.title + '」' : undefined,
  overlay_spec_card: (p) =>
    typeof p.title === 'string' ? '加参数卡「' + p.title + '」' : undefined,
  overlay_price_tag: (p) => {
    if (typeof p.price !== 'number') return undefined;
    const currency = typeof p.currency === 'string' ? p.currency : '¥';
    const amount = Number.isInteger(p.price) ? p.price : p.price.toFixed(2);
    return '加价格标签 ' + currency + amount;
  },
};

export function describeOverlay(
  payload: ClipView['takes'][number]['payload'] | undefined,
  variables?: readonly WorkVariable[],
): string | undefined {
  if (payload?.kind !== 'custom_scene' || !payload.templateId) return undefined;
  const formatter = OVERLAY_FORMATTERS[payload.templateId];
  if (!formatter) return undefined;
  let props = payload.props;
  try {
    props = resolveTemplateProps(payload.templateId, props, variables);
  } catch {
    // 历史卡引用的变量可能已删除，只显示片段名，避免把未知货币误写为人民币。
    return undefined;
  }
  return formatter(props);
}

export interface NewVersionInput {
  readonly cmd: Extract<ReviewCommand, { type: 'add_take' }>;
  readonly name: string;
  readonly time: string;
  readonly adopted: boolean;
  readonly variables?: readonly WorkVariable[] | undefined;
}

export function describeNewVersion({
  cmd,
  name,
  time,
  adopted,
  variables,
}: NewVersionInput): CommandPresentation {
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

/** 检查命令本身和它携带的片段、转场等对象，不遍历画面脚本参数或逐词时间表。 */
export function mentionsId(text: string, cmd: ReviewCommand): boolean {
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
