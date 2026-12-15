import {
  ClipSchema,
  ColorGradePresetIdSchema,
  TICKS_PER_SECOND,
  type BgmPresetId,
  type ColorGradePresetId,
  type EffectSpec,
  type PrimitiveObject,
  type SceneTemplateId,
  type SfxPresetId,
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
  data_chart: '数据图表',
  quote_card: '引用卡片',
  compare_table: '对比表',
  metric_hud: '数据 HUD',
  pip_frame: '画中画框',
  mascot_badge: '贴纸角色',
  kanban_board: '故事看板',
  narration: '字幕',
} as const;

export type ElementClipKind = keyof typeof ELEMENT_CLIP_NAMES;

/** 资源卡按标注形状或调色预设区分，落入片段时生成正式特效。 */
export type EffectPresetKind =
  | Exclude<EffectSpec['kind'], 'color_grade'>
  | 'highlighter'
  | 'brace'
  | 'stamp'
  | `grade_${ColorGradePresetId}`;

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
  | {
      kind: 'cosmic_widget';
      widgetId: string;
      label: string;
      preferredTrackKind: TrackKind;
      durationTicks: number;
    }
  | {
      kind: 'scene_template';
      templateId: SceneTemplateId;
      preferredTrackKind: TrackKind;
      durationTicks: number;
    }
  | {
      kind: 'bgm_preset';
      presetId: BgmPresetId;
      preferredTrackKind: 'audio';
      durationTicks: number;
    }
  | {
      kind: 'sfx_preset';
      sfxId: SfxPresetId;
      preferredTrackKind: 'audio';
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

function defaultPrimitive(
  kind: Exclude<PrimitiveObject['kind'], 'pack_widget'>,
  id: string,
): PrimitiveObject {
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
    case 'data_chart':
      return {
        id,
        kind,
        chartType: 'bar',
        title: '吞吐性能对比',
        unit: 'tok/s',
        items: [
          { id: 'baseline', label: '基线方案', value: 120 },
          { id: 'optimized', label: '优化方案', value: 210, badge: '×1.75', highlight: true },
        ],
      };
    case 'quote_card':
      return {
        id,
        kind,
        source: '技术报告',
        author: '2026 · 精选摘录',
        quote: '确定性渲染与可编程舞台让同一套脚本在预览与导出间像素一致。',
        highlights: ['确定性渲染', '像素一致'],
        badge: 'PAPER',
      };
    case 'compare_table':
      return {
        id,
        kind,
        title: '方案核心指标对比',
        columns: ['指标', '方案 A', '方案 B'],
        rows: [
          { id: 'r1', cells: ['延迟', '42 ms', '18 ms'], highlight: true },
          { id: 'r2', cells: ['吞吐', '1.2x', '2.1x'] },
        ],
        highlightColumn: 2,
      };
    case 'metric_hud':
      return {
        id,
        kind,
        layout: 'counter',
        title: '推理加速倍率',
        metrics: [
          { id: 'm1', label: '端到端吞吐', fromValue: 0, value: 1200, unit: 'tok/s', accent: true },
        ],
      };
    case 'pip_frame':
      return {
        id,
        kind,
        style: 'rounded',
        title: '实战演示窗口',
        subtitle: '主讲人实时解说',
        speaker: '主讲人',
        badge: 'LIVE',
      };
    case 'mascot_badge':
      return {
        id,
        kind,
        mood: 'happy',
        style: 'monocle',
        name: '讲师贴纸',
        speech: '先拆清需求，再动手实现',
      };
    case 'kanban_board':
      return {
        id,
        kind,
        layout: 'story_card',
        title: '结构化故事卡',
        badge: 'STORY',
        columns: [
          {
            id: 'role',
            title: '作为',
            tag: '角色',
            tone: 'warm',
            cards: [{ id: 'c1', label: '高频使用工具的核心用户' }],
          },
          {
            id: 'goal',
            title: '我想要',
            tag: '功能',
            tone: 'cool',
            cards: [{ id: 'c2', label: '按优先级快速筛选关键事项', highlight: true }],
          },
          {
            id: 'value',
            title: '以便',
            tag: '价值',
            tone: 'accent',
            cards: [{ id: 'c3', label: '把有限精力投入到最高产出上' }],
          },
        ],
      };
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

/** 科幻原语以运行时内置组件 ID 寻址，默认参数由组件解释。 */
export function buildCosmicWidgetClip(
  widget: { id: string; label: string },
  startTick: number,
  durationTicks: number,
  id: string = crypto.randomUUID(),
): Extract<WorkCommand, { type: 'add_clip' }>['clip'] {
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

/** 构建单片段特效追加命令，供点击或拖拽到片段上复用。 */
export function buildAddEffectCommand(
  kind: EffectPresetKind,
  clip: ClipView,
  id: string,
): Extract<WorkCommand, { type: 'add_effect' }> {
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
      case 'grade_coastal_film':
      case 'grade_golden_hour':
      case 'grade_fuji_fresh':
      case 'grade_cinematic_teal':
      case 'grade_night_glow':
        return {
          ...base,
          kind: 'color_grade',
          preset: ColorGradePresetIdSchema.parse(kind.slice('grade_'.length)),
          intensity: 1,
        };
    }
  }
  return { type: 'add_effect', clipId: clip.id, effect: effect() };
}
