import {
  TICKS_PER_SECOND,
  type PrimitiveObject,
  type EffectSpec,
  type WorkCommand,
} from '@linetest/contracts';
import type { ClipView, TrackView } from '../../shared/model';
export const CLIP_NAMES = {
  code_stepper: '代码步进',
  terminal_box: '终端',
  diagram_graph: '关系图',
  callout_card: '说明卡',
  math_formula: '公式',
  queue_track: '队列',
  matrix_grid: '矩阵',
  narration: '字幕',
} as const;
export const VISUAL_EFFECT_NAMES = {
  zoom: '镜头放大',
  focus: '聚光',
  cursor: '光标强调',
  annotation: '手绘圈注',
  privacy: '隐私模糊',
} as const;
export const EFFECT_NAMES = {
  ...VISUAL_EFFECT_NAMES,
  gain: '增益',
} as const;
export type ClipKind = keyof typeof CLIP_NAMES;
/** 说明与公式优先叠在主画面上，旁白只进入人声轨；同类轨道取作品中的第一条。 */
export function insertionTrack(kind: ClipKind, tracks: readonly TrackView[]) {
  if (kind === 'narration') return tracks.find((track) => track.kind === 'voice');
  if (kind === 'callout_card' || kind === 'math_formula') {
    const overlay = tracks.find((track) => track.kind === 'overlay');
    if (overlay) return overlay;
  }
  return tracks.find((track) => track.kind === 'main');
}
function primitive(kind: PrimitiveObject['kind'], id: string): PrimitiveObject {
  switch (kind) {
    case 'code_stepper':
      return {
        id,
        kind,
        language: 'javascript',
        steps: ['const queue = [];', 'queue.push(task);'],
      };
    case 'terminal_box':
      return { id, kind, lines: ['$ pnpm start', 'Ready.'] };
    case 'diagram_graph':
      return {
        id,
        kind,
        nodes: [
          { id: 'input', label: '输入' },
          { id: 'output', label: '输出' },
        ],
        edges: [{ id: 'flow', from: 'input', to: 'output' }],
      };
    case 'matrix_grid':
      return {
        id,
        kind,
        cells: [
          [1, 0],
          [0, 1],
        ],
      };
    case 'queue_track':
      return {
        id,
        kind,
        items: [
          { id: 'first', label: '任务 A' },
          { id: 'second', label: '任务 B' },
        ],
      };
    case 'callout_card':
      return { id, kind, title: '关键步骤', body: '在这里写下要点' };
    case 'math_formula':
      return { id, kind, latex: 'a^2 + b^2 = c^2' };
  }
}
/** 为库中的一种原语或旁白创建四秒片段，调用方指定轨道与落点。 */
export function addClip(
  kind: ClipKind,
  trackId: string,
  startTick: number,
  id: string,
): Extract<WorkCommand, { type: 'add_clip' }> {
  const takeId = id + '-a';
  return {
    type: 'add_clip',
    trackId,
    clip: {
      id,
      title: CLIP_NAMES[kind],
      range: { startTick, endTick: startTick + 4 * TICKS_PER_SECOND },
      activeTakeId: takeId,
      takes: [
        {
          id: takeId,
          label: '候选 A',
          payload:
            kind === 'narration'
              ? { kind, text: '在这里开始讲解。', words: [] }
              : {
                  kind: 'primitive_scene',
                  objects: [primitive(kind, id + '-object')],
                  actions: [],
                },
        },
      ],
      aspectOverrides: {},
      effects: [],
      locks: { locked: false, elementIds: [] },
      provenance: [],
      cues: [],
    },
  };
}
export function addEffect(kind: EffectSpec['kind'], clip: ClipView, id: string): WorkCommand {
  const base = { id, range: { startTick: 0, endTick: clip.range.endTick - clip.range.startTick } };
  const region = { x: 0.2, y: 0.2, width: 0.6, height: 0.6 };
  function effect(): EffectSpec {
    switch (kind) {
      case 'zoom':
        return { ...base, kind, region, scale: 1.3 };
      case 'focus':
        return { ...base, kind, region, dim: 0.5 };
      case 'annotation':
        return { ...base, kind, region, shape: 'circle' };
      case 'privacy':
        return { ...base, kind, region, mode: 'blur' };
      case 'cursor':
        return { ...base, kind, smoothing: 0.5, showClicks: true };
      case 'gain':
        return { ...base, kind, gainDb: -3 };
    }
  }
  return { type: 'add_effect', clipId: clip.id, effect: effect() };
}
