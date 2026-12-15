import type { Box, EvaluatedFrame, Part, PreparedObject } from '../core/frame-types.js';
import { mix } from '../motion/math-sampling.js';
import type { ScenePackRegistry } from '../packs/scene-packs.js';
import { latest, matches, type ActionSample } from './actions.js';
import { centeredLabel, panel, textPart } from './parts.js';

/** `renderObjectContent` 与各基础积木原语共用的求值上下文。 */
export interface PrimitiveRenderContext {
  readonly box: Box;
  readonly font: number;
  readonly pad: number;
  readonly phase: number;
  readonly progress: number;
  readonly samples: ActionSample[];
  readonly unit: number;
  readonly surface: string;
  readonly pack: {
    readonly registry: ScenePackRegistry;
    readonly frame: number;
    readonly theme: EvaluatedFrame['theme'];
  };
}

export function cardFrame(ctx: PrimitiveRenderContext, glow: number): Part {
  return panel(ctx.box, 'background', 1, {
    rx: 14 * ctx.unit,
    fillHex: ctx.surface,
    stroke: glow ? 'accent' : 'foreground',
    strokeWidth: ctx.unit,
    strokeOpacity: 0.2 + 0.75 * glow,
  });
}

export function matrixParts(
  object: Extract<PreparedObject, { kind: 'matrix_grid' }>,
  ctx: PrimitiveRenderContext,
): Part[] {
  const { box, font, pad, samples, unit } = ctx;
  const cols = Math.max(1, ...object.cells.map((r) => r.length));
  const w = (box.width - 2 * pad) / cols;
  const h = (box.height - 2 * pad) / Math.max(1, object.cells.length);
  return object.cells.flatMap((row, r) =>
    row.flatMap((value, c) => {
      const cell = { x: pad + c * w, y: pad + r * h, width: w * 0.96, height: h * 0.95 };
      const hit = (kind: 'fill' | 'highlight') =>
        samples.findLast(
          (s) =>
            s.started &&
            s.action.kind === kind &&
            matches(s, { id: '', index: r * cols + c, row: r, column: c }),
        )?.progress ?? 0;
      const fontPx = Math.min(font, h * 0.55);
      const glow = hit('highlight');
      const rx = 8 * unit;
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

export function queueParts(
  object: Extract<PreparedObject, { kind: 'queue_track' }>,
  ctx: PrimitiveRenderContext,
): Part[] {
  const { box, font, pad, samples, unit } = ctx;
  const actions = samples.filter((s) => s.action.kind === 'enqueue');
  const total = Math.max(1, object.items.length);
  const w = (box.width - 2 * pad) / total;
  let occupied = 0;
  return object.items.flatMap((item, index) => {
    const assigned = actions.filter((s, i) => {
      const p = s.action.params;
      return p.itemId !== undefined || p.index !== undefined
        ? matches(s, { id: item.id, index })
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
        (s) => s.started && s.action.kind === 'highlight' && matches(s, { id: item.id, index }),
      )?.progress ?? 0;
    return [
      panel(cell, glow ? 'accent' : 'foreground', (0.07 + 0.2 * glow) * visible, {
        rx: 8 * unit,
        stroke: glow ? 'accent' : 'foreground',
        strokeWidth: unit,
        strokeOpacity: (0.24 + 0.72 * glow) * visible,
      }),
      centeredLabel(item.label, cell, font, { opacity: visible }),
    ];
  });
}

export function calloutParts(
  object: Extract<PreparedObject, { kind: 'callout_card' }>,
  ctx: PrimitiveRenderContext,
  highlight: number,
): Part[] {
  const { box, font, pad, samples, unit } = ctx;
  const compare = latest(samples, 'compare')?.progress ?? 0;
  const split = latest(samples, 'decompose')?.progress ?? 0;
  const inset = pad * 1.45;
  const x = inset + box.width * 0.45 * compare;
  return [
    cardFrame(ctx, highlight),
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
    textPart(object.title, { x: inset, y: inset }, font * 1.15, { fontWeight: 700 }),
    ...object.body
      .split('\n')
      .map((line, i) =>
        textPart(
          line,
          { x, y: inset + mix(1.95 * font, 0, compare) + i * font * 1.5 + split * font },
          font,
        ),
      ),
  ];
}

export function formulaParts(
  object: Extract<PreparedObject, { kind: 'math_formula' }>,
  ctx: PrimitiveRenderContext,
  highlight: number,
): Part[] {
  const { box, font, pad, unit, surface } = ctx;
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
      box: { x: (box.width - width) / 2, y: (box.height - height) / 2, width, height },
      opacity: 1,
    },
  ];
}
