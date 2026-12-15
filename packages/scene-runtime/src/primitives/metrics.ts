import type { Box, Part, PreparedObject } from '../core/frame-types.js';
import { latest, revealProgress, stepPosition, type ActionSample } from './actions.js';
import { dot, fittedLabel, panel, slot } from './parts.js';

type MetricHud = Extract<PreparedObject, { kind: 'metric_hud' }>;

interface MetricContext {
  readonly box: Box;
  readonly font: number;
  readonly phase: number;
  readonly samples: ActionSample[];
}

const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 12 });

function counterParts(object: MetricHud, ctx: MetricContext): Part[] {
  const metric = object.metrics[0];
  if (!metric) return [];
  const p = revealProgress(ctx.samples, ctx.phase, 'count');
  let value = metric.value;
  if (typeof value === 'number') {
    const from = metric.fromValue ?? 0;
    const format = Number.isInteger(from) && Number.isInteger(value) ? integer : decimal;
    value = format.format(from * (1 - p) + value * p);
  }
  return [
    fittedLabel(value, slot(ctx.box, [0.06, 0.27, 0.88, 0.35]), ctx.font * 4.2, {
      ink: 'accent',
      weight: 750,
    }),
    fittedLabel(
      [metric.label, metric.unit].filter(Boolean).join(' · '),
      slot(ctx.box, [0.06, 0.63, 0.88, 0.12]),
      ctx.font,
    ),
    panel(slot(ctx.box, [0.16, 0.84, 0.68, 0.01]), 'foreground', 0.12, { rx: ctx.font * 0.2 }),
    panel(slot(ctx.box, [0.16, 0.84, 0.68 * p, 0.01]), 'accent', 0.95, { rx: ctx.font * 0.2 }),
  ];
}

function kpiRowParts(metrics: MetricHud['metrics'], body: Box, font: number): Part[] {
  const parts: Part[] = [];
  const cols = Math.min(metrics.length, body.width > body.height ? 4 : 2);
  const rows = Math.ceil(metrics.length / cols);
  metrics.forEach((metric, i) => {
    const cell = slot(body, [
      ((i % cols) + 0.025) / cols,
      (Math.floor(i / cols) + 0.025) / rows,
      0.95 / cols,
      0.95 / rows,
    ]);
    const ink = metric.accent ? 'accent' : 'foreground';
    parts.push(
      panel(cell, ink, 0.055, {
        rx: font * 0.48,
        stroke: ink,
        strokeOpacity: metric.accent ? 0.75 : 0.2,
        strokeWidth: font * 0.05,
      }),
      panel(slot(cell, [0.08, 0.12, 0.22, 0.012]), ink, 0.8),
      fittedLabel(metric.label, slot(cell, [0.05, 0.21, 0.9, 0.22]), font, { align: 'start' }),
      fittedLabel(String(metric.value), slot(cell, [0.05, 0.44, 0.9, 0.3]), font * 2.1, {
        ink,
        align: 'start',
        weight: 700,
      }),
    );
    if (metric.unit) {
      parts.push(
        fittedLabel(metric.unit, slot(cell, [0.05, 0.78, 0.9, 0.14]), font, { align: 'start' }),
      );
    }
  });
  return parts;
}

function timelineMetricParts(object: MetricHud, body: Box, ctx: MetricContext): Part[] {
  const { metrics } = object;
  const { font, phase, samples } = ctx;
  const n = metrics.length;
  const step = latest(samples, 'step');
  const count = latest(samples, 'count');
  const p =
    step && (!count || samples.indexOf(step) > samples.indexOf(count))
      ? stepPosition(samples, n - 1, phase) / Math.max(1, n - 1)
      : revealProgress(samples, phase, 'count', 'step');
  const axis = slot(body, [0.5 / n, 0.5, 1 - 1 / n, 0.008]);
  const parts: Part[] = [
    panel(axis, 'foreground', 0.17),
    panel(slot(axis, [0, 0, p, 1]), 'accent', 0.96),
  ];
  metrics.forEach((metric, i) => {
    const ink = i <= p * (n - 1) ? 'accent' : 'foreground';
    const cell = slot(body, [i / n, 0, 1 / n, 1]);
    const center = { x: cell.x + cell.width * 0.5, y: axis.y + axis.height * 0.5 };
    const radius = Math.min(font * 0.22, cell.width * 0.12);
    parts.push(
      dot(center, radius * 2, ink, 0.16),
      dot(center, radius, ink, 1),
      fittedLabel(
        String(metric.value) + (metric.unit ?? ''),
        slot(cell, [0.06, 0.22, 0.88, 0.2]),
        font * 1.25,
        { ink, weight: 700 },
      ),
      fittedLabel(metric.label, slot(cell, [0.06, 0.58, 0.88, 0.2]), font * 0.88),
    );
  });
  return parts;
}

export function metricParts(object: MetricHud, ctx: MetricContext): Part[] {
  const header = fittedLabel(
    object.title,
    slot(ctx.box, [0.05, 0.05, 0.9, 0.14]),
    ctx.font * 1.35,
    {
      weight: 700,
      align: object.layout === 'counter' ? 'middle' : 'start',
    },
  );
  if (object.layout === 'counter') return [header, ...counterParts(object, ctx)];
  const body = slot(ctx.box, [0.05, 0.24, 0.9, 0.65]);
  if (object.layout === 'kpi_row') return [header, ...kpiRowParts(object.metrics, body, ctx.font)];
  return [header, ...timelineMetricParts(object, body, ctx)];
}
