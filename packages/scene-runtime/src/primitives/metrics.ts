import type { Box, Part, PreparedObject } from '../frame-types.js';
import { latest, revealProgress, stepPosition, type ActionSample } from './actions.js';
import { dot, fittedLabel, panel, slot } from './parts.js';

const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat('en-US', { maximumFractionDigits: 12 });

export function metricParts(
  object: Extract<PreparedObject, { kind: 'metric_hud' }>,
  box: Box,
  font: number,
  phase: number,
  samples: ActionSample[],
): Part[] {
  const { metrics } = object;
  const parts: Part[] = [
    fittedLabel(object.title, slot(box, 0.05, 0.05, 0.9, 0.14), font * 1.35, 'foreground', {
      weight: 700,
      align: object.layout === 'counter' ? 'middle' : 'start',
    }),
  ];
  if (object.layout === 'counter') {
    const metric = metrics[0];
    if (!metric) return parts;
    const p = revealProgress(samples, phase, 'count');
    let value = metric.value;
    if (typeof value === 'number') {
      const from = metric.fromValue ?? 0;
      const format = Number.isInteger(from) && Number.isInteger(value) ? integer : decimal;
      value = format.format(from * (1 - p) + value * p);
    }
    parts.push(
      fittedLabel(value, slot(box, 0.06, 0.27, 0.88, 0.35), font * 4.2, 'accent', { weight: 750 }),
      fittedLabel(
        [metric.label, metric.unit].filter(Boolean).join(' · '),
        slot(box, 0.06, 0.63, 0.88, 0.12),
        font,
      ),
      panel(slot(box, 0.16, 0.84, 0.68, 0.01), 'foreground', 0.12, { rx: font * 0.2 }),
      panel(slot(box, 0.16, 0.84, 0.68 * p, 0.01), 'accent', 0.95, { rx: font * 0.2 }),
    );
    return parts;
  }
  const body = slot(box, 0.05, 0.24, 0.9, 0.65);
  if (object.layout === 'kpi_row') {
    const cols = Math.min(metrics.length, body.width > body.height ? 4 : 2),
      rows = Math.ceil(metrics.length / cols);
    metrics.forEach((metric, i) => {
      const cell = slot(
        body,
        ((i % cols) + 0.025) / cols,
        (Math.floor(i / cols) + 0.025) / rows,
        0.95 / cols,
        0.95 / rows,
      );
      const ink = metric.accent ? 'accent' : 'foreground';
      parts.push(
        panel(cell, ink, 0.055, {
          rx: font * 0.48,
          stroke: ink,
          strokeOpacity: metric.accent ? 0.75 : 0.2,
          strokeWidth: font * 0.05,
        }),
        panel(slot(cell, 0.08, 0.12, 0.22, 0.012), ink, 0.8),
        fittedLabel(metric.label, slot(cell, 0.05, 0.21, 0.9, 0.22), font, 'foreground', {
          align: 'start',
        }),
        fittedLabel(String(metric.value), slot(cell, 0.05, 0.44, 0.9, 0.3), font * 2.1, ink, {
          align: 'start',
          weight: 700,
        }),
      );
      if (metric.unit)
        parts.push(
          fittedLabel(metric.unit, slot(cell, 0.05, 0.78, 0.9, 0.14), font, 'foreground', {
            align: 'start',
          }),
        );
    });
    return parts;
  }
  const n = metrics.length;
  const step = latest(samples, 'step'),
    count = latest(samples, 'count');
  const p =
    step && (!count || samples.indexOf(step) > samples.indexOf(count))
      ? stepPosition(samples, n - 1, phase) / Math.max(1, n - 1)
      : revealProgress(samples, phase, 'count', 'step');
  const axis = slot(body, 0.5 / n, 0.5, 1 - 1 / n, 0.008);
  parts.push(panel(axis, 'foreground', 0.17), panel(slot(axis, 0, 0, p, 1), 'accent', 0.96));
  metrics.forEach((metric, i) => {
    const ink = i <= p * (n - 1) ? 'accent' : 'foreground';
    const cell = slot(body, i / n, 0, 1 / n, 1);
    const x = cell.x + cell.width * 0.5,
      y = axis.y + axis.height * 0.5;
    const radius = Math.min(font * 0.22, cell.width * 0.12);
    parts.push(
      dot(x, y, radius * 2, ink, 0.16),
      dot(x, y, radius, ink, 1),
      fittedLabel(
        String(metric.value) + (metric.unit ?? ''),
        slot(cell, 0.06, 0.22, 0.88, 0.2),
        font * 1.25,
        ink,
        { weight: 700 },
      ),
      fittedLabel(metric.label, slot(cell, 0.06, 0.58, 0.88, 0.2), font * 0.88),
    );
  });
  return parts;
}
