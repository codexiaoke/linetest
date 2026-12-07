import {
  buildAddEffectCommand,
  buildElementClip,
  ELEMENT_CLIP_NAMES,
  type EffectPresetKind,
  type ClipView,
  type ElementClipKind,
  type TrackView,
} from '../../shared/model';
import type { WorkCommand } from '@linetest/contracts';

export const CLIP_NAMES = ELEMENT_CLIP_NAMES;
export const VISUAL_EFFECT_NAMES = {
  zoom: '镜头放大',
  focus: '聚光',
  cursor: '光标强调',
  annotation: '手绘圈注',
  highlighter: '荧光笔高亮',
  brace: '花括号标注',
  stamp: '印章标注',
  privacy: '隐私模糊',
} as const;
export const EFFECT_NAMES = {
  ...VISUAL_EFFECT_NAMES,
  gain: '增益',
} as const;
export type ClipKind = ElementClipKind;

/** 引用、画中画、贴纸角色、说明与公式优先叠在主画面上，字幕只进入人声轨；同类轨道取作品中的第一条。 */
export function insertionTrack(kind: ClipKind, tracks: readonly TrackView[]) {
  if (kind === 'narration') return tracks.find((track) => track.kind === 'voice');
  if (['quote_card', 'pip_frame', 'mascot_badge', 'callout_card', 'math_formula'].includes(kind)) {
    const overlay = tracks.find((track) => track.kind === 'overlay');
    if (overlay) return overlay;
  }
  return tracks.find((track) => track.kind === 'main');
}

/** 为元素库原语或字幕创建四秒片段命令，调用方指定轨道与落点。 */
export function addClip(
  kind: ClipKind,
  trackId: string,
  startTick: number,
  id: string,
): Extract<WorkCommand, { type: 'add_clip' }> {
  return {
    type: 'add_clip',
    trackId,
    clip: buildElementClip(kind, startTick, id),
  };
}

export function addEffect(kind: EffectPresetKind, clip: ClipView, id: string): WorkCommand {
  return buildAddEffectCommand(kind, clip, id);
}
