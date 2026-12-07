import {
  TICKS_PER_SECOND,
  type EffectSpec,
  type PrimitiveObject,
  type TrackKind,
  type WorkCommand,
} from '@linetest/contracts';
import type { ClipView, TRANSITIONS } from './workbench-view';

export const TIMELINE_DRAG_MIME = 'application/x-linetest-drag';

export const ELEMENT_CLIP_NAMES = {
  code_stepper: '代码步进',
  terminal_box: '终端',
  diagram_graph: '关系图',
  callout_card: '说明卡',
  math_formula: '公式',
  queue_track: '队列',
  matrix_grid: '矩阵',
  narration: '字幕',
} as const;

export type ElementClipKind = keyof typeof ELEMENT_CLIP_NAMES;

/** 资源卡可以代表同一种标注特效的不同形状，落入片段时再生成正式特效。 */
export type EffectPresetKind = EffectSpec['kind'] | 'highlighter' | 'brace' | 'stamp';

/** 从左侧资源面板拖向时间轴的结构化载荷。 */
export type TimelineDragPayload =
  | {
      kind: 'asset';
      assetId: string;
      title: string;
      preferredTrackKind: TrackKind;
      durationTicks: number;
    }
  | {
      kind: 'primitive';
      clipKind: ElementClipKind;
      preferredTrackKind: TrackKind;
      durationTicks: number;
    }
  | { kind: 'effect'; effectKind: EffectPresetKind }
  | { kind: 'transition'; transitionKind: keyof typeof TRANSITIONS };

let activeDrag: TimelineDragPayload | undefined;

/** 写入原生 DataTransfer 并缓存当前拖动载荷，供 dragover 阶段预览落点。 */
export function writeTimelineDrag(
  dataTransfer: DataTransfer | null | undefined,
  payload: TimelineDragPayload,
): void {
  activeDrag = payload;
  if (!dataTransfer) return;
  dataTransfer.effectAllowed = 'copy';
  try {
    dataTransfer.setData(TIMELINE_DRAG_MIME, JSON.stringify(payload));
    dataTransfer.setData('text/plain', payload.kind);
  } catch {
    // 某些测试环境不提供完整 DataTransfer 实现，退回内存态。
  }
}

export function peekActiveTimelineDrag(): TimelineDragPayload | undefined {
  return activeDrag;
}

export function clearActiveTimelineDrag(): void {
  activeDrag = undefined;
}

/** 释放时优先解析 DataTransfer，缺省退回内存态。 */
export function readTimelineDrag(
  dataTransfer: DataTransfer | null | undefined,
): TimelineDragPayload | undefined {
  try {
    const raw = dataTransfer?.getData(TIMELINE_DRAG_MIME);
    if (raw) return JSON.parse(raw) as TimelineDragPayload;
  } catch {
    // 忽略损坏载荷，尝试回退内存态。
  }
  return activeDrag;
}

function defaultPrimitive(kind: PrimitiveObject['kind'], id: string): PrimitiveObject {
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

/** 为元素库原语或纯文字字幕构建四秒片段对象。 */
export function buildElementClip(
  kind: ElementClipKind,
  startTick: number,
  id: string,
): Extract<WorkCommand, { type: 'add_clip' }>['clip'] {
  const takeId = id + '-a';
  return {
    id,
    title: ELEMENT_CLIP_NAMES[kind],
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
                objects: [defaultPrimitive(kind, id + '-object')],
                actions: [],
              },
      },
    ],
    aspectOverrides: {},
    effects: [],
    locks: { locked: false, elementIds: [] },
    provenance: [],
    cues: [],
  };
}

/** 构建单片段特效追加命令，供点击或拖拽到片段上复用。 */
export function buildAddEffectCommand(
  kind: EffectPresetKind,
  clip: ClipView,
  id: string,
): WorkCommand {
  const base = { id, range: { startTick: 0, endTick: clip.range.endTick - clip.range.startTick } };
  const region = { x: 0.2, y: 0.2, width: 0.6, height: 0.6 };
  function effect(): EffectSpec {
    switch (kind) {
      case 'zoom':
        return { ...base, kind, region, scale: 1.3, enterFraction: 0.22, exitFraction: 0.22 };
      case 'focus':
        return { ...base, kind, region, dim: 0.5, enterFraction: 0.22, exitFraction: 0.22 };
      case 'annotation':
        return { ...base, kind, region, shape: 'circle' };
      case 'highlighter':
        return { ...base, kind: 'annotation', region, shape: kind, color: '#facc15' };
      case 'brace':
        return { ...base, kind: 'annotation', region, shape: kind, label: '核心区域' };
      case 'stamp':
        return {
          ...base,
          kind: 'annotation',
          region,
          shape: kind,
          label: '重点',
          color: '#dc2626',
        };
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
