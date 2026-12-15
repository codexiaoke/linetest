import type { Box, Part, Point, PreparedObject } from '../core/frame-types.js';
import { clamp } from '../motion/math-sampling.js';
import { latest, matches, revealProgress, type ActionSample } from './actions.js';
import { dot, fittedLabel, panel, pill, slot } from './parts.js';

type Chart = Extract<PreparedObject, { kind: 'data_chart' }>;
type ChartItem = Chart['items'][number] & { normalized: number; emphasis: number };

interface ChartContext {
  readonly box: Box;
  readonly font: number;
  readonly phase: number;
  readonly samples: ActionSample[];
}

interface SeriesRenderArgs {
  readonly items: ChartItem[];
  readonly body: Box;
  readonly font: number;
  readonly progress: number;
  readonly unit?: string;
}

function stroke(
  d: string,
  style: { width: number; progress: number; opacity: number; dashed?: boolean },
): Part {
  return {
    kind: 'path',
    d,
    strokePx: style.width,
    ink: 'accent',
    opacity: style.opacity,
    progress: style.progress,
    strokeLinecap: 'round',
    dashed: style.dashed ?? false,
  };
}

/** 折线用水平切线连接相邻节点，控制点不越出两个观测值的范围。 */
function curve(points: readonly Point[], smooth: boolean): string {
  return points
    .map(({ x, y }, i) => {
      const prev = points[i - 1];
      if (!prev) return `M ${x} ${y}`;
      const mid = (prev.x + x) / 2;
      return smooth ? `C ${mid} ${prev.y} ${mid} ${y} ${x} ${y}` : `L ${x} ${y}`;
    })
    .join(' ');
}

export function chartParts(chart: Chart, ctx: ChartContext): Part[] {
  const { box, font, phase, samples } = ctx;
  const body = slot(box, [0.04, 0.18, 0.92, 0.76]);
  const parts: Part[] = [
    fittedLabel(chart.title, slot(box, [0.04, 0.03, 0.7, 0.12]), font * 1.35, {
      align: 'start',
      weight: 700,
    }),
  ];
  if (chart.unit) parts.push(...pill(chart.unit, slot(box, [0.78, 0.03, 0.18, 0.12]), font * 0.72));
  const progress = revealProgress(samples, phase, 'fill', 'count');
  const focus = latest(samples, 'highlight');
  // 缩放到单位区间附近，避免极值相减或求和溢出。
  const scale = chart.items.reduce((m, item) => Math.max(m, Math.abs(item.value)), 0) || 1;
  const items = chart.items.map((item, i) => ({
    ...item,
    normalized: item.value / scale,
    emphasis: item.highlight
      ? 1
      : focus && matches(focus, { id: item.id, index: i })
        ? focus.progress
        : 0,
  }));
  const series: SeriesRenderArgs = {
    items,
    body,
    font,
    progress,
    ...(chart.unit ? { unit: chart.unit } : {}),
  };
  switch (chart.chartType) {
    case 'bar':
      return [...parts, ...bars(series)];
    case 'waffle':
      return [...parts, ...waffle(series)];
    default:
      return [...parts, ...plotPoints(series, chart.chartType === 'line')];
  }
}

function bars({ items, body, font, progress, unit }: SeriesRenderArgs): Part[] {
  const parts: Part[] = [];
  const n = items.length;
  const min = items.reduce((v, item) => Math.min(v, item.normalized), 0);
  const max = items.reduce((v, item) => Math.max(v, item.normalized), 0);
  const span = max - min || 1;
  const badges = items.some((item) => item.badge);
  items.forEach((item, i) => {
    const row = slot(body, [0, i / n, 1, 1 / n]);
    const bar = slot(row, [0.27, 0.43, badges ? 0.37 : 0.48, 0.14]);
    const zero = -min / span;
    const value = (item.normalized / span) * progress;
    const ink = item.emphasis ? 'accent' : 'foreground';
    const valueText = unit
      ? unit === '%'
        ? `${item.value}%`
        : `${item.value} ${unit}`
      : String(item.value);
    parts.push(
      fittedLabel(item.label, slot(row, [0, 0, 0.26, 1]), font, { ink, align: 'start' }),
      panel(bar, 'foreground', 0.08, { rx: font * 0.2 }),
      panel(
        slot(bar, [zero + Math.min(0, value), 0, Math.abs(value), 1]),
        ink,
        0.55 + 0.4 * item.emphasis,
        { rx: font * 0.2 },
      ),
      fittedLabel(valueText, slot(row, [badges ? 0.65 : 0.76, 0, badges ? 0.21 : 0.24, 1]), font, {
        ink,
        weight: 650,
      }),
    );
    if (item.badge) parts.push(...pill(item.badge, slot(row, [0.87, 0, 0.13, 1]), font * 0.78));
  });
  return parts;
}

function waffle({ items, body, font, progress, unit }: SeriesRenderArgs): Part[] {
  const parts: Part[] = [];
  const n = items.length;
  const tall = body.height > body.width;
  const grid = slot(body, [0, 0, tall ? 1 : 0.54, tall ? 0.62 : 1]);
  const size = Math.min(grid.width, grid.height) / 10;
  const legend = tall ? slot(body, [0, 0.66, 1, 0.34]) : slot(body, [0.58, 0, 0.42, 1]);
  const sum = items.reduce((s, item) => s + Math.max(0, item.normalized), 0);
  let used = 0;
  let total = 0;
  items.forEach((item, i) => {
    total += Math.max(0, item.normalized);
    const end = sum ? Math.round((total / sum) * 100) : 0;
    const ink = item.emphasis ? 'accent' : 'foreground';
    const shade = 0.35 + (0.55 * (i + 1)) / n;
    const row = slot(legend, [0, i / n, 1, 1 / n]);
    parts.push(
      dot(
        { x: row.x + row.width * 0.03, y: row.y + row.height / 2 },
        Math.min(font * 0.17, row.height * 0.2),
        ink,
        shade,
      ),
      fittedLabel(item.label, slot(row, [0.08, 0, 0.54, 1]), font, { ink, align: 'start' }),
      ...pill(String(item.value) + (unit ?? ''), slot(row, [0.64, 0, 0.36, 1]), font * 0.84),
    );
    // 零总量保留一百个空格。四舍五入累计比例保证舍入余数不会丢格。
    for (let j = used; j < (sum ? end : i === n - 1 ? 100 : 0); j++) {
      const cell = {
        x: grid.x + (grid.width - 10 * size) / 2 + ((j % 10) + 0.06) * size,
        y: grid.y + (grid.height - 10 * size) / 2 + (Math.floor(j / 10) + 0.06) * size,
        width: 0.88 * size,
        height: 0.88 * size,
      };
      const fill = sum ? clamp(progress * 100 - j) : 0;
      parts.push(panel(cell, 'foreground', 0.08, { rx: size * 0.22 }));
      if (fill > 0) parts.push(panel(cell, ink, shade * fill, { rx: size * 0.22 }));
    }
    used = end;
  });
  return parts;
}

function buildValueRange(values: number[]) {
  const scale = values.reduce((m, v) => Math.max(m, Math.abs(v)), 0) || 1;
  const min = values.reduce((a, b) => Math.min(a, b));
  const max = values.reduce((a, b) => Math.max(a, b));
  const low = min / scale;
  const high = max / scale;
  return {
    position: (v: number) => (high === low ? 0.5 : (v / scale - low) / (high - low)),
    min,
    max,
  };
}

function plotGridAndAxes(
  body: Box,
  plot: Box,
  font: number,
  axes: {
    readonly line: boolean;
    readonly values: ReturnType<typeof buildValueRange>;
    readonly vertical: ReturnType<typeof buildValueRange>;
  },
): Part[] {
  const parts: Part[] = [];
  for (let i = 0; i <= 4; i++) {
    parts.push(panel(slot(plot, [0, i / 4, 1, 0.002]), 'foreground', 0.12));
    parts.push(panel(slot(plot, [i / 4, 0, 0.001, 1]), 'foreground', 0.08));
  }
  // 等值数据位于轴的中央，避免在不同高度标出相同刻度。
  for (const value of new Set([axes.vertical.min, axes.vertical.max])) {
    const y = 1 - axes.vertical.position(value);
    parts.push(
      fittedLabel(
        String(value),
        slot(body, [0, 0.16 + y * 0.65 - 0.04, 0.105, 0.08]),
        font * 0.78,
        {
          align: 'end',
          chrome: true,
        },
      ),
    );
  }
  if (!axes.line) {
    for (const value of new Set([axes.values.min, axes.values.max])) {
      const x = axes.values.position(value);
      parts.push(
        fittedLabel(String(value), slot(body, [0.04 + x * 0.76, 0.945, 0.16, 0.055]), font * 0.78, {
          chrome: true,
        }),
      );
    }
  }
  return parts;
}

function plotPoints({ items, body, font, progress }: SeriesRenderArgs, line: boolean): Part[] {
  const n = items.length;
  const plot = slot(body, [0.12, 0.16, 0.76, 0.65]);
  const values = buildValueRange(items.map((v) => v.value));
  const vertical = line ? values : buildValueRange(items.map((v, i) => v.secondaryValue ?? i));
  const parts = plotGridAndAxes(body, plot, font, { line, values, vertical });
  const points = items.map((item, i) => {
    const x = line ? (n === 1 ? 0.5 : i / (n - 1)) : values.position(item.value);
    const y = vertical.position(line ? item.value : (item.secondaryValue ?? i));
    return { item, x: plot.x + x * plot.width, y: plot.y + (1 - y) * plot.height };
  });
  const d = curve(line ? points : [...points].sort((a, b) => a.x - b.x), line);
  if (line) parts.push(stroke(d, { width: font * 0.34, progress, opacity: 0.12 }));
  parts.push(stroke(d, { width: font * 0.1, progress, opacity: 0.92, dashed: !line }));
  points.forEach((p, i) => {
    const { item } = p;
    const hot = item.emphasis;
    const shown = clamp(progress * n - (line ? i : 0));
    const r = Math.min(font * 0.18, (plot.width / n) * 0.24);
    if (hot) parts.push(dot(p, r * 2.25, 'accent', hot * 0.24 * shown));
    parts.push(dot(p, r, hot ? 'accent' : 'foreground', shown));
    const width = Math.min(body.width * 0.24, body.width / n);
    const labelHeight = body.height * 0.12;
    // 散点图中位于上半区域的峰值点把标签放在点上方，避免被向下的连线穿过。
    const scatterAbove = !line && p.y < plot.y + plot.height * 0.38;
    const label = {
      x: clamp(p.x - width / 2, body.x, body.x + body.width - width),
      y: line
        ? body.y + 0.83 * body.height
        : scatterAbove
          ? Math.max(body.y, p.y - r * 1.8 - labelHeight)
          : p.y + r * 1.8,
      width,
      height: labelHeight,
    };
    parts.push(fittedLabel(item.label, label, font, { ink: hot ? 'accent' : 'foreground' }));
    if (line && (hot || item.badge)) {
      parts.push(
        ...pill(
          item.badge ?? String(item.value),
          { ...label, y: p.y - r * 2 - label.height },
          font * 0.76,
        ),
      );
    }
  });
  return parts;
}
