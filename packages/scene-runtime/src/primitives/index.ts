import type {
  Box,
  FrameElement,
  FrameViewport,
  Part,
  PreparedObject,
  TimedAction,
} from '../frame-types.js';
import { relativeBox, safeArea } from '../geometry.js';
import { clamp, mix } from '../math-sampling.js';
import {
  latest,
  matches,
  numeric,
  sampleActions,
  stepPosition,
  type ActionSample,
} from './actions.js';
import { codeParts, graphParts } from './code-graph.js';
import { panel, textPart } from './parts.js';

/** 按作品画幅的安全区域排列对象，竖版单列，横版根据对象数分列。几何值同时供 SVG 和质检消费。 */
function objectBox(layer: Box, viewport: FrameViewport, count: number, index: number): Box {
  const safe = safeArea(viewport);
  const inner = relativeBox(layer, {
    x: safe.x / viewport.widthPx,
    y: safe.y / viewport.heightPx,
    width: safe.width / viewport.widthPx,
    height: safe.height / viewport.heightPx,
  });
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
      return [
        panel(cell, 'foreground', 0.09 + 0.18 * hit('highlight')),
        panel({ ...cell, width: cell.width * hit('fill') }, 'accent', 0.65),
        textPart(
          String(value),
          cell.x + fontPx * 0.2,
          cell.y + (cell.height - 1.25 * fontPx) / 2,
          fontPx,
          hit('highlight') ? 'accent' : 'foreground',
          1,
          cell,
        ),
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
    return [
      panel(cell, 'accent', 0.28 * visible),
      textPart(
        item.label,
        cell.x + font * 0.25,
        cell.y + (cell.height - font * 1.25) / 2,
        font,
        'foreground',
        visible,
        cell,
      ),
    ];
  });
}

function content(
  object: PreparedObject,
  box: Box,
  font: number,
  pad: number,
  phase: number,
  samples: ActionSample[],
): Part[] {
  switch (object.kind) {
    case 'code_stepper':
      return codeParts(
        object.keyedSteps,
        stepPosition(samples, object.keyedSteps.length - 1, phase),
        font,
        pad,
      );
    case 'diagram_graph':
      return graphParts(object.graph, box, font, samples);
    case 'terminal_box': {
      const count = 1 + stepPosition(samples, Math.max(0, object.lines.length - 1), phase);
      return object.lines.flatMap((line, i) =>
        i < count
          ? [textPart(line, pad, pad + i * font * 1.35, font, 'foreground', clamp(count - i))]
          : [],
      );
    }
    case 'matrix_grid':
      return matrixParts(object, box, font, pad, samples);
    case 'queue_track':
      return queueParts(object, box, font, pad, samples);
    case 'callout_card': {
      const compare = latest(samples, 'compare')?.progress ?? 0;
      const split = latest(samples, 'decompose')?.progress ?? 0;
      const x = pad + box.width * 0.45 * compare;
      return [
        textPart(object.title, pad, pad, font * 1.2, 'accent'),
        ...object.body
          .split('\n')
          .map((line, i) =>
            textPart(
              line,
              x,
              pad + mix(2 * font, 0, compare) + i * font * 1.3 + split * font,
              font,
            ),
          ),
      ];
    }
    case 'math_formula':
      return [
        {
          kind: 'formula',
          html: object.formula.html,
          fontPx: font,
          box: {
            x: pad,
            y: pad,
            width: object.formula.widthEm * font,
            height: object.formula.heightEm * font,
          },
          opacity: 1,
        },
      ];
  }
}

export function evaluatePrimitives(
  objects: readonly PreparedObject[],
  actions: readonly TimedAction[],
  tick: number,
  phase: number,
  layer: Box,
  viewport: FrameViewport,
): FrameElement[] {
  return objects.map((object, index) => {
    const box = objectBox(layer, viewport, objects.length, index);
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
    const highlight = latest(samples, 'highlight')?.progress ?? 0;
    const local = { x: 0, y: 0, width: box.width, height: box.height };
    const parts: Part[] = [panel(local, 'foreground', 0.07)];
    if (highlight && object.kind !== 'matrix_grid' && object.kind !== 'diagram_graph')
      parts.push(panel(local, 'accent', highlight * 0.24));
    parts.push(...content(object, local, font, pad, phase, samples));
    const count = latest(samples, 'count');
    if (count)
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
