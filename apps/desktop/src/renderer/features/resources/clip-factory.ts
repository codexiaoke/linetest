import {
  buildAddEffectCommand,
  buildElementClip,
  ELEMENT_CLIP_NAMES,
  type EffectPresetKind,
  type ClipView,
  type ElementClipKind,
  type TrackView,
} from '../../shared/model';
import {
  ClipSchema,
  COLOR_GRADE_PRESETS,
  type ColorGradePresetId,
  type WorkCommand,
} from '@linetest/contracts';

export const CLIP_NAMES = ELEMENT_CLIP_NAMES;
export const VISUAL_EFFECT_NAMES = {
  ...(Object.fromEntries(
    COLOR_GRADE_PRESETS.map(({ id, label }) => [`grade_${id}`, label]),
  ) as Record<`grade_${ColorGradePresetId}`, string>),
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

export function addEffect(kind: EffectPresetKind, clip: ClipView, id: string) {
  return buildAddEffectCommand(kind, clip, id);
}

/** 科幻原语以运行时内置组件 ID 寻址，默认参数由组件解释。 */
export function buildCosmicWidgetClip(
  widget: { id: string; label: string },
  startTick: number,
  durationTicks: number,
) {
  const id = crypto.randomUUID();
  const takeId = id + '-a';
  return ClipSchema.parse({
    id,
    title: widget.label,
    range: { startTick, endTick: startTick + durationTicks },
    activeTakeId: takeId,
    takes: [
      {
        id: takeId,
        label: '候选 A',
        payload: {
          kind: 'primitive_scene',
          actions: [],
          objects: [
            {
              kind: 'pack_widget',
              id: id + '-object',
              label: widget.label,
              packId: 'cosmic_scifi',
              widgetId: widget.id,
              params: {},
            },
          ],
        },
      },
    ],
  });
}
