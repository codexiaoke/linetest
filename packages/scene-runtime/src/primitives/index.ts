import type {
  Box,
  EvaluatedFrame,
  FrameElement,
  FrameViewport,
  Part,
  PreparedObject,
  TimedAction,
} from '../frame-types.js';
import { relativeBox, safeArea } from '../geometry.js';
import { mix } from '../math-sampling.js';
import type { ScenePackRegistry } from '../scene-packs.js';
import {
  latest,
  matches,
  numeric,
  sampleActions,
  stepPosition,
  type ActionSample,
} from './actions.js';
import { chartParts } from './charts.js';
import { quoteParts, tableParts } from './editorial.js';
import { kanbanParts } from './kanban.js';
import { mascotParts } from './mascot.js';
import { metricParts } from './metrics.js';
import { pipParts } from './pip.js';
import { graphParts } from './graph.js';
import { windowParts } from './windows.js';
import { centeredLabel, panel, textPart } from './parts.js';

/** 按作品画幅的安全区域排列对象，竖版单列，横版根据对象数分列；有字幕轨时为底部字幕预留稳定净空。 */
function objectBox(
  layer: Box,
  viewport: FrameViewport,
  count: number,
  index: number,
  subtitleReserveRatio: number,
): Box {
  const safe = safeArea(viewport);
  const base = relativeBox(layer, {
    x: safe.x / viewport.widthPx,
    y: safe.y / viewport.heightPx,
    width: safe.width / viewport.widthPx,
    height: safe.height / viewport.heightPx,
  });
  const subtitleReserve =
    layer.y + layer.height >= safe.y + safe.height - 1
      ? viewport.heightPx * subtitleReserveRatio
      : 0;
  const inner =
    subtitleReserve > 0
      ? { ...base, height: Math.max(base.height * 0.5, base.height - subtitleReserve) }
      : base;
  const columns = viewport.aspectRatio === '9:16' ? 1 : Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / columns);
  const gap = Math.min(inner.width / columns, inner.height / rows) * 0.06;
  const w = (inner.width - gap * (columns - 1)) / columns,
    h = (inner.height - gap * (rows - 1)) / rows;
  return {
    x: inner.x + (index % columns) * (w + gap),
    y: inner.y + Math.floor(index / columns) * (h + gap),
    width: w,
    height: h,
  };
}

function matrixParts(
  object: Extract<PreparedObject, { kind: 'matrix_grid' }>,
  box: Box,
  font: number,
  pad: number,
  samples: ActionSample[],
  unit: number,
): Part[] {
  const cols = Math.max(1, ...object.cells.map((r) => r.length));
  const w = (box.width - 2 * pad) / cols,
    h = (box.height - 2 * pad) / Math.max(1, object.cells.length);
  return object.cells.flatMap((row, r) =>
    row.flatMap((value, c) => {
      const cell = { x: pad + c * w, y: pad + r * h, width: w * 0.96, height: h * 0.95 };
      const hit = (kind: 'fill' | 'highlight') =>
        samples.findLast(
          (s) => s.started && s.action.kind === kind && matches(s, '', r * cols + c, r, c),
        )?.progress ?? 0;
      const fontPx = Math.min(font, h * 0.55);
      const glow = hit('highlight'),
        rx = 8 * unit;
      return [
        panel(cell, glow ? 'accent' : 'foreground', 0.06 + 0.16 * glow, {
          rx,
          stroke: glow ? 'accent' : 'foreground',
          strokeOpacity: 0.22 + 0.72 * glow,
          strokeWidth: unit,
        }),
        panel({ ...cell, width: cell.width * hit('fill') }, 'accent', 0.28, { rx }),
        centeredLabel(String(value), cell, fontPx),
      ];
    }),
  );
}

function queueParts(
  object: Extract<PreparedObject, { kind: 'queue_track' }>,
  box: Box,
  font: number,
  pad: number,
  samples: ActionSample[],
  unit: number,
): Part[] {
  const actions = samples.filter((s) => s.action.kind === 'enqueue');
  const total = Math.max(1, object.items.length),
    w = (box.width - 2 * pad) / total;
  let occupied = 0;
  return object.items.flatMap((item, index) => {
    const assigned = actions.filter((s, i) => {
      const p = s.action.params;
      return p.itemId !== undefined || p.index !== undefined
        ? matches(s, item.id, index)
        : i === index;
    });
    const last = assigned.findLast((s) => s.started);
    const removing = (s: ActionSample) =>
      s.action.params.operation === 'remove' || s.action.params.direction === 'out';
    const first = assigned[0];
    let visible = first && !removing(first) ? 0 : 1;
    if (last) visible = removing(last) ? 1 - last.progress : last.progress;
    const x = pad + w * occupied;
    occupied += visible;
    if (visible === 0) return [];
    const cell = {
      x: x + (1 - visible) * w * 0.45,
      y: box.height * 0.35,
      width: w * 0.92,
      height: box.height * 0.3,
    };
    const glow =
      samples.findLast(
        (s) => s.started && s.action.kind === 'highlight' && matches(s, item.id, index),
      )?.progress ?? 0;
    return [
      panel(cell, glow ? 'accent' : 'foreground', (0.07 + 0.2 * glow) * visible, {
        rx: 8 * unit,
        stroke: glow ? 'accent' : 'foreground',
        strokeWidth: unit,
        strokeOpacity: (0.24 + 0.72 * glow) * visible,
      }),
      centeredLabel(item.label, cell, font, 'foreground', visible),
    ];
  });
}

function content(
  object: PreparedObject,
  box: Box,
  font: number,
  pad: number,
  phase: number,
  progress: number,
  samples: ActionSample[],
  unit: number,
  surface: string,
  pack: { registry: ScenePackRegistry; frame: number; theme: EvaluatedFrame['theme'] },
): Part[] {
  const highlight = latest(samples, 'highlight')?.progress ?? 0;
  const card = (glow = highlight) =>
    panel(box, 'background', 1, {
      rx: 14 * unit,
      fillHex: surface,
      stroke: glow ? 'accent' : 'foreground',
      strokeWidth: unit,
      strokeOpacity: 0.2 + 0.75 * glow,
    });
  switch (object.kind) {
    case 'code_stepper':
    case 'terminal_box': {
      const steps = object.kind === 'code_stepper' ? object.keyedSteps.length : object.lines.length;
      return windowParts(
        object,
        box,
        font,
        unit,
        stepPosition(samples, Math.max(0, steps - 1), phase),
        surface,
        highlight,
      );
    }
    case 'diagram_graph':
      return graphParts(object.graph, box, font, unit, samples, surface);
    case 'matrix_grid':
      return matrixParts(object, box, font, pad, samples, unit);
    case 'queue_track':
      return queueParts(object, box, font, pad, samples, unit);
    case 'callout_card': {
      const compare = latest(samples, 'compare')?.progress ?? 0;
      const split = latest(samples, 'decompose')?.progress ?? 0;
      const inset = pad * 1.45;
      const x = inset + box.width * 0.45 * compare;
      return [
        card(),
        panel(
          {
            x: pad * 0.45,
            y: inset,
            width: 4 * unit,
            height: Math.min(box.height - 2 * inset, font * 1.55),
          },
          'accent',
          1,
          { rx: 2 * unit },
        ),
        textPart(object.title, inset, inset, font * 1.15, 'foreground', 1, { fontWeight: 700 }),
        ...object.body
          .split('\n')
          .map((line, i) =>
            textPart(
              line,
              x,
              inset + mix(1.95 * font, 0, compare) + i * font * 1.5 + split * font,
              font,
            ),
          ),
      ];
    }
    case 'math_formula': {
      // 默认公式字号放大至基础字号的 2.2 倍，同时按卡片可用净空自适应上限，避免小字难辨或溢出截断。
      const maxFitW = (box.width - pad * 2) / Math.max(0.6, object.formula.widthEm);
      const maxFitH = (box.height - pad * 2) / Math.max(1.2, object.formula.heightEm);
      const formulaFont = Math.min(font * 2.2, maxFitW, maxFitH);
      const width = object.formula.widthEm * formulaFont;
      const height = object.formula.heightEm * formulaFont;
      const band = { x: box.width * 0.12, y: unit, width: box.width * 0.76, height: 3 * unit };
      return [
        panel(box, 'background', 1, {
          rx: 14 * unit,
          fillHex: surface,
          stroke: highlight ? 'accent' : 'foreground',
          strokeWidth: 1.5 * unit,
          strokeOpacity: 0.34 + 0.61 * highlight,
        }),
        panel({ ...band, height: 6 * unit }, 'accent', 0.12, { rx: 3 * unit }),
        panel(band, 'accent', 0.56, { rx: 1.5 * unit }),
        {
          kind: 'formula',
          html: object.formula.html,
          fontPx: formulaFont,
          box: {
            x: (box.width - width) / 2,
            y: (box.height - height) / 2,
            width,
            height,
          },
          opacity: 1,
        },
      ];
    }
    case 'data_chart':
      return [card(0), ...chartParts(object, box, font, progress, samples)];
    case 'quote_card':
      return [card(0), ...quoteParts(object, box, font, progress, samples)];
    case 'compare_table':
      return [card(0), ...tableParts(object, box, font, samples)];
    case 'metric_hud':
      return [card(0), ...metricParts(object, box, font, progress, samples)];
    case 'pip_frame':
      return pipParts(object, box, font, phase);
    case 'mascot_badge':
      return mascotParts(object, box, font, phase, samples);
    case 'kanban_board':
      return [card(0), ...kanbanParts(object, box, font, progress, samples)];
    case 'pack_widget': {
      const render = pack.registry.resolve(object.packId, object.widgetId);
      const markup = render(object, {
        width: box.width,
        height: box.height,
        frame: pack.frame,
        progress,
        theme: pack.theme,
      });
      return [{ kind: 'svg', markup, opacity: 1 }];
    }
  }
}

export function evaluatePrimitives(
  objects: readonly PreparedObject[],
  actions: readonly TimedAction[],
  tick: number,
  phase: number,
  progress: number,
  layer: Box,
  viewport: FrameViewport,
  theme: EvaluatedFrame['theme'],
  subtitleReserveRatio: number,
  pack: { registry: ScenePackRegistry; frame: number },
): FrameElement[] {
  // 边框与装饰以 1080 短边画幅为基准，720p 预览与 4K 导出保持相同相对尺度。
  const unit = Math.min(viewport.widthPx, viewport.heightPx) / 1080;
  const surface =
    '#' +
    [1, 3, 5]
      .map((offset) => {
        const channel = (hex: string) => parseInt(hex.slice(offset, offset + 2), 16);
        return Math.round(mix(channel(theme.background), channel(theme.foreground), 0.055))
          .toString(16)
          .padStart(2, '0');
      })
      .join('');
  return objects.map((object, index) => {
    const box = objectBox(layer, viewport, objects.length, index, subtitleReserveRatio);
    const samples = sampleActions(
      actions.filter((a) => a.action.targetId === object.id),
      tick,
    );
    const font = Math.min(
      Math.min(viewport.widthPx, viewport.heightPx) * 0.038,
      box.height * 0.16,
      box.width * 0.12,
    );
    const pad = font * 0.55;
    const local = { x: 0, y: 0, width: box.width, height: box.height };
    const parts = content(object, local, font, pad, phase, progress, samples, unit, surface, {
      ...pack,
      theme,
    });
    const count = latest(samples, 'count');
    if (count && object.kind !== 'metric_hud' && object.kind !== 'data_chart')
      parts.push(
        textPart(
          String(
            Math.round(mix(numeric(count, 'from', 0), numeric(count, 'to', 100), count.progress)),
          ),
          pad,
          box.height - pad - font * 1.25,
          font,
          'accent',
        ),
      );
    return {
      id: object.id,
      kind: object.kind,
      ...(object.morphId ? { morphId: object.morphId } : {}),
      box,
      width: box.width,
      height: box.height,
      opacity: 1,
      parts,
      actions: samples
        .filter((s) => s.started)
        .map((s) => ({ id: s.action.id, kind: s.action.kind, progress: s.progress })),
    };
  });
}
