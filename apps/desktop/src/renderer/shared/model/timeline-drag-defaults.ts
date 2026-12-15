import type { PrimitiveObject } from '@linetest/contracts';

type BuiltinPrimitiveKind = Exclude<PrimitiveObject['kind'], 'pack_widget'>;

function buildKanbanBoard(id: string): PrimitiveObject {
  return {
    id,
    kind: 'kanban_board',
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

function buildDataChart(id: string): PrimitiveObject {
  return {
    id,
    kind: 'data_chart',
    chartType: 'bar',
    title: '吞吐性能对比',
    unit: 'tok/s',
    items: [
      { id: 'baseline', label: '基线方案', value: 120 },
      { id: 'optimized', label: '优化方案', value: 210, badge: '×1.75', highlight: true },
    ],
  };
}

function buildQuoteCard(id: string): PrimitiveObject {
  return {
    id,
    kind: 'quote_card',
    source: '技术报告',
    author: '2026 · 精选摘录',
    quote: '确定性渲染与可编程舞台让同一套脚本在预览与导出间像素一致。',
    highlights: ['确定性渲染', '像素一致'],
    badge: 'PAPER',
  };
}

function buildCompareTable(id: string): PrimitiveObject {
  return {
    id,
    kind: 'compare_table',
    title: '方案核心指标对比',
    columns: ['指标', '方案 A', '方案 B'],
    rows: [
      { id: 'r1', cells: ['延迟', '42 ms', '18 ms'], highlight: true },
      { id: 'r2', cells: ['吞吐', '1.2x', '2.1x'] },
    ],
    highlightColumn: 2,
  };
}

function buildMetricHud(id: string): PrimitiveObject {
  return {
    id,
    kind: 'metric_hud',
    layout: 'counter',
    title: '推理加速倍率',
    metrics: [
      { id: 'm1', label: '端到端吞吐', fromValue: 0, value: 1200, unit: 'tok/s', accent: true },
    ],
  };
}

const DEFAULT_PRIMITIVE_BUILDERS: Record<BuiltinPrimitiveKind, (id: string) => PrimitiveObject> = {
  code_stepper: (id) => ({
    id,
    kind: 'code_stepper',
    language: 'javascript',
    steps: ['const queue = [];', 'queue.push(task);'],
  }),
  terminal_box: (id) => ({ id, kind: 'terminal_box', lines: ['$ pnpm start', 'Ready.'] }),
  diagram_graph: (id) => ({
    id,
    kind: 'diagram_graph',
    nodes: [
      { id: 'input', label: '输入' },
      { id: 'output', label: '输出' },
    ],
    edges: [{ id: 'flow', from: 'input', to: 'output' }],
  }),
  matrix_grid: (id) => ({
    id,
    kind: 'matrix_grid',
    cells: [
      [1, 0],
      [0, 1],
    ],
  }),
  queue_track: (id) => ({
    id,
    kind: 'queue_track',
    items: [
      { id: 'first', label: '任务 A' },
      { id: 'second', label: '任务 B' },
    ],
  }),
  callout_card: (id) => ({ id, kind: 'callout_card', title: '关键步骤', body: '在这里写下要点' }),
  math_formula: (id) => ({ id, kind: 'math_formula', latex: 'a^2 + b^2 = c^2' }),
  data_chart: buildDataChart,
  quote_card: buildQuoteCard,
  compare_table: buildCompareTable,
  metric_hud: buildMetricHud,
  pip_frame: (id) => ({
    id,
    kind: 'pip_frame',
    style: 'rounded',
    title: '实战演示窗口',
    subtitle: '主讲人实时解说',
    speaker: '主讲人',
    badge: 'LIVE',
  }),
  mascot_badge: (id) => ({
    id,
    kind: 'mascot_badge',
    mood: 'happy',
    style: 'monocle',
    name: '讲师贴纸',
    speech: '先拆清需求，再动手实现',
  }),
  kanban_board: buildKanbanBoard,
};

/** 构造资源库默认原语对象，确保拖拽或点击落轨后可直接渲染。 */
export function defaultPrimitive(kind: BuiltinPrimitiveKind, id: string): PrimitiveObject {
  return DEFAULT_PRIMITIVE_BUILDERS[kind](id);
}
