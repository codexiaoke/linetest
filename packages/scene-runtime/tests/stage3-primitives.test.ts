import { expect, it } from 'vitest';
import type { PrimitiveObject, SemanticAction } from '@linetest/contracts';
import {
  evalFrame,
  inspectFrameLayout,
  prepareWorkScenes,
  renderFrameToHtml,
} from '../src/index.js';
import type { FrameViewport, Part } from '../src/core/frame-types.js';
import { action, clip, wide, tall, timelineFor, workFor, track } from './fixtures.js';

// 与元素库拖入单个原语时的内容一致，附加变体沿用同一份数据。
const chart = {
  id: 'chart',
  kind: 'data_chart',
  chartType: 'bar',
  title: '吞吐性能对比',
  unit: 'tok/s',
  items: [
    { id: 'baseline', label: '基线方案', value: 120 },
    { id: 'optimized', label: '优化方案', value: 210, badge: '×1.75', highlight: true },
  ],
} satisfies PrimitiveObject;
const quote = {
  id: 'quote',
  kind: 'quote_card',
  source: '技术报告',
  author: '2026 · 精选摘录',
  quote: '确定性渲染与可编程舞台让同一套脚本在预览与导出间像素一致。',
  highlights: ['确定性渲染', '像素一致'],
  badge: 'PAPER',
} satisfies PrimitiveObject;
const table = {
  id: 'table',
  kind: 'compare_table',
  title: '方案核心指标对比',
  columns: ['指标', '方案 A', '方案 B'],
  rows: [
    { id: 'r1', cells: ['延迟', '42 ms', '18 ms'], highlight: true },
    { id: 'r2', cells: ['吞吐', '1.2x', '2.1x'] },
  ],
  highlightColumn: 2,
} satisfies PrimitiveObject;
const metric = {
  id: 'metric',
  kind: 'metric_hud',
  layout: 'counter',
  title: '推理加速倍率',
  metrics: [
    { id: 'm1', label: '端到端吞吐', fromValue: 0, value: 1200, unit: 'tok/s', accent: true },
  ],
} satisfies PrimitiveObject;
const pip = {
  id: 'pip',
  kind: 'pip_frame',
  style: 'rounded',
  title: '实战演示窗口',
  subtitle: '主讲人实时解说',
  speaker: '主讲人',
  badge: 'LIVE',
} satisfies PrimitiveObject;
const chartTypes = ['bar', 'line', 'scatter', 'waffle'] as const;
const styles = ['circle', 'rounded', 'browser_window', 'device_card'] as const;
const layouts = ['counter', 'kpi_row', 'timeline'] as const;

async function scene(object: PrimitiveObject, actions: SemanticAction[] = [], light = false) {
  const work = workFor(
    track('main', clip('example', { kind: 'primitive_scene', objects: [object], actions })),
  );
  if (light)
    work.visualTheme = {
      ...work.visualTheme,
      background: '#f2f4fa',
      foreground: '#17202a',
      accent: '#07599e',
    };
  const prepared = await prepareWorkScenes(work, timelineFor(work));
  const frame = (f: number, view: FrameViewport = wide) => evalFrame(prepared, f, view);
  return {
    frame,
    parts: (f: number, view: FrameViewport = wide) =>
      frame(f, view).layers[0]?.elements[0]?.parts ?? [],
  };
}
const rects = (p: Part[]) => p.filter((v) => v.kind === 'rect');
const texts = (p: Part[]) => p.filter((v) => v.kind === 'text');

it.each(chartTypes)('%s 图按 fill 展开并单独点亮目标项，乱序抽帧稳定', async (chartType) => {
  const { parts } = await scene({ ...chart, chartType }, [
    action('chart', 'fill', {}, 12000),
    action('chart', 'highlight', { itemId: 'baseline' }, 48000),
  ]);
  const first = parts(0),
    middle = parts(12),
    filled = parts(18),
    last = parts(119);
  expect(parts(4)).toEqual(first);
  if (chartType === 'line' || chartType === 'scatter') {
    const path = middle.find((p) => p.kind === 'path');
    expect(path).toMatchObject({ progress: 0.5 });
    expect(path?.d).toContain(chartType === 'line' ? 'C' : 'L');
    expect(path?.dashed).toBe(chartType === 'scatter');
  } else if (chartType === 'bar') {
    const barWidth = (p: Part[]) => rects(p).find((v) => v.opacity === 0.55)?.box.width ?? NaN;
    expect(barWidth(first)).toBe(0);
    expect(barWidth(middle)).toBeCloseTo(barWidth(filled) / 2);
    expect(texts(filled).map((v) => v.text)).toContain('×1.75');
  } else {
    const cells = (p: Part[]) =>
      rects(p).filter((v) => v.rx && v.box.width === v.box.height && v.rx < v.box.width * 0.4);
    expect(cells(first)).toHaveLength(100);
    expect(cells(middle)).toHaveLength(150);
    expect(cells(filled)).toHaveLength(200);
    expect(cells(filled).filter((v) => v.ink === 'accent')).toHaveLength(64);
  }
  for (const [p, ink] of [
    [filled, 'foreground'],
    [last, 'accent'],
  ] as const)
    expect(texts(p).find((v) => v.text === '基线方案')?.ink).toBe(ink);
  for (const [f, p] of [
    [12, middle],
    [119, last],
    [0, first],
  ] as const)
    expect(parts(f)).toEqual(p);
});

it('引用保留元信息与换行文本，跨行关键词随动作连续扫亮', async () => {
  const phrase = '一致性abcdefghijklmnop';
  const q = { ...quote, quote: '文'.repeat(10) + phrase + '。' + phrase, highlights: [phrase] };
  const { parts } = await scene(q, [action('quote', 'highlight', {}, 12000)]);
  const at = (f: number) => parts(f, tall);
  const end = at(119),
    mid = at(12);
  const marks = (p: Part[]) => rects(p).filter((v) => v.opacity === 0.28);
  const width = (p: Part[]) => marks(p).reduce((sum, v) => sum + v.box.width, 0);
  expect(marks(end).length).toBeGreaterThan(2);
  expect(width(at(5))).toBe(0);
  expect(width(mid)).toBeCloseTo(width(end) / 2);
  expect(
    texts(end)
      .map((v) => v.text)
      .join(''),
  ).toBe(q.badge + q.source + q.author + q.quote);
  expect(at(12)).toEqual(mid);
});

it('表格按行号或行 ID 切换焦点，列对比动画突出交叉单元格', async () => {
  const { parts } = await scene(table, [
    action('table', 'highlight', { itemId: 'r2', column: 1 }, 24000),
    { ...action('table', 'highlight', { row: 0, column: 0 }, 72000), id: 'next' },
    action('table', 'compare', { column: 2 }, 96000),
  ]);
  const focused = (f: number) =>
    texts(parts(f))
      .filter((v) => v.ink === 'accent')
      .map((v) => v.text);
  expect(focused(0)).toEqual(['18 ms']);
  expect(focused(24)).toEqual(['1.2x']);
  expect(focused(48)).toEqual(['延迟']);
  expect(focused(60)).toEqual(['延迟', '18 ms']);
  expect(rects(parts(54))).toContainEqual(
    expect.objectContaining({ stroke: 'accent', strokeOpacity: 0.5 }),
  );
});

it('计数读取指标起止值并格式化，KPI 竖版换行，里程碑逐步连线', async () => {
  const metrics = Array.from({ length: 4 }, (_, i) => ({
    ...metric.metrics[0],
    id: 'm' + i,
    label: '阶段' + i,
    fromValue: 200,
    value: 1200 + i,
  }));
  const counter = await scene({ ...metric, metrics }, [action('metric', 'count', {}, 12000)]);
  for (const [f, value] of [
    [5, '200'],
    [12, '700'],
    [18, '1,200'],
  ] as const) {
    expect(texts(counter.parts(f)).map((v) => v.text)).toContain(value);
    expect(texts(counter.parts(f))).toHaveLength(3);
  }
  const kpi = await scene({ ...metric, metrics, layout: 'kpi_row' });
  for (const [view, rows] of [
    [wide, 1],
    [tall, 2],
  ] as const)
    expect(
      new Set(
        texts(kpi.parts(60, view))
          .filter((v) => v.text.startsWith('阶段'))
          .map((v) => v.box.y),
      ).size,
    ).toBe(rows);
  const timeline = await scene({ ...metric, metrics, layout: 'timeline' }, [
    action('metric', 'step', { to: 2 }),
  ]);
  const length = (f: number) =>
    rects(timeline.parts(f)).find((v) => v.opacity === 0.96)?.box.width ?? NaN;
  expect(length(0)).toBe(0);
  expect(length(6)).toBeCloseTo(length(12) / 2);
  expect(texts(timeline.parts(12)).filter((v) => v.ink === 'accent')).toHaveLength(3);
});

it.each(styles)('%s 外框绘制对应的状态、身份与内容', async (style) => {
  const { parts } = await scene({ ...pip, style });
  const p = parts(0);
  expect(texts(p).map((v) => v.text)).toEqual(
    {
      circle: [pip.title, pip.badge, pip.speaker, pip.subtitle],
      rounded: [pip.badge, pip.title, pip.speaker, pip.subtitle],
      browser_window: [pip.title, pip.subtitle],
      device_card: [pip.badge, pip.title, pip.subtitle],
    }[style],
  );
  expect(rects(p).some((v) => v.gradientTo === 'accent')).toBe(true);
  if (style === 'browser_window') expect(rects(p).filter((v) => v.fillHex)).toHaveLength(3);
  if (style === 'circle') {
    expect(parts(15)).not.toEqual(p);
    expect(parts(0)).toEqual(p);
  }
});

it.each([false, true])(
  '默认内容各变体在横竖画幅均通过质检并输出成片 SVG（浅色 %s）',
  async (light) => {
    const objects = [
      quote,
      table,
      ...chartTypes.map((chartType) => ({ ...chart, chartType })),
      ...layouts.map((layout) => ({ ...metric, layout })),
      ...styles.map((style) => ({ ...pip, style })),
    ];
    for (const object of objects) {
      const { frame } = await scene(object, [], light);
      for (const view of [wide, tall]) {
        const f = frame(119, view);
        expect(inspectFrameLayout(f), JSON.stringify(object)).toEqual([]);
        const svg = renderFrameToHtml(f);
        expect(svg).toMatch(/^<svg .*<\/svg>$/s);
        expect(svg).toContain(f.theme.foreground);
        expect(svg).toContain(f.theme.accent);
        expect(svg).toContain(`data-element-id="${object.id}"`);
        expect(svg).not.toMatch(/NaN|Infinity|undefined|var\(--/);
      }
    }
  },
);

it('独立的行与列动作在上一行收窄焦点', async () => {
  const { parts } = await scene(table, [
    action('table', 'highlight', { row: 1 }),
    { ...action('table', 'highlight', { column: 1 }, 48000), id: 'column' },
  ]);
  const selected = (f: number) =>
    texts(parts(f))
      .filter((p) => p.ink === 'accent')
      .map((p) => p.text);
  expect(selected(18)).toEqual(['2.1x']);
  expect(selected(36)).toEqual(['1.2x']);
});

it('散点用第二数值确定高度，count 驱动趋势线，坐标轴标出数值范围', async () => {
  const items = [
    { id: 'a', label: '甲', value: 4, secondaryValue: -2 },
    { id: 'b', label: '乙', value: 4, secondaryValue: 8 },
    { id: 'c', label: '丙', value: 0 },
  ];
  const { parts } = await scene({ ...chart, items, chartType: 'scatter' }, [
    action('chart', 'count', {}, 12000),
  ]);
  const p = parts(12);
  const labels = texts(p);
  const label = (name: string) => labels.find((v) => v.text === name)?.box;
  expect(p.find((v) => v.kind === 'path')).toMatchObject({ progress: 0.5 });
  expect(label('甲')?.x).toEqual(label('乙')?.x);
  expect(label('甲')?.y).toBeGreaterThan(label('丙')?.y ?? NaN);
  expect(label('乙')?.y).toBeLessThan(label('丙')?.y ?? NaN);
  expect(labels.map((v) => v.text)).toEqual(expect.arrayContaining(['-2', '8', '0', '4']));
});

it('无动作的数字在最后一个可见帧到达精确终值，字符串指标按原文显示', async () => {
  const withValue = (value: number | string) =>
    scene({ ...metric, metrics: [{ id: 'm', label: '里程碑', value }] });
  const numeric = await withValue(1_000_000_000);
  expect(texts(numeric.parts(0)).map((p) => p.text)).toContain('0');
  expect(texts(numeric.parts(119)).map((p) => p.text)).toContain('1,000,000,000');
  const literal = await withValue('已达成');
  expect(texts(literal.parts(0)).map((p) => p.text)).toContain('已达成');
});
