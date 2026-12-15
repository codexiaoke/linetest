import type {
  Box,
  EvaluatedFrame,
  FrameElement,
  FrameViewport,
  Part,
  PreparedObject,
  TimedAction,
} from '../core/frame-types.js';
import { relativeBox, safeArea } from '../core/geometry.js';
import { mix } from '../motion/math-sampling.js';
import type { ScenePackRegistry } from '../packs/scene-packs.js';
import { latest, numeric, sampleActions, stepPosition } from './actions.js';
import {
  calloutParts,
  cardFrame,
  formulaParts,
  matrixParts,
  queueParts,
  type PrimitiveRenderContext,
} from './blocks.js';
import { chartParts } from './charts.js';
import { quoteParts, tableParts } from './editorial.js';
import { graphParts } from './graph.js';
import { kanbanParts } from './kanban.js';
import { mascotParts } from './mascot.js';
import { metricParts } from './metrics.js';
import { textPart } from './parts.js';
import { pipParts } from './pip.js';
import { windowParts } from './windows.js';

interface ObjectBoxInput {
  readonly layer: Box;
  readonly viewport: FrameViewport;
  readonly count: number;
  readonly index: number;
  readonly subtitleReserveRatio: number;
}

/** 按作品画幅的安全区域排列对象，竖版单列，横版根据对象数分列；有字幕轨时为底部字幕预留稳定净空。 */
function objectBox(input: ObjectBoxInput): Box {
  const { layer, viewport, count, index, subtitleReserveRatio } = input;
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
  const w = (inner.width - gap * (columns - 1)) / columns;
  const h = (inner.height - gap * (rows - 1)) / rows;
  return {
    x: inner.x + (index % columns) * (w + gap),
    y: inner.y + Math.floor(index / columns) * (h + gap),
    width: w,
    height: h,
  };
}

function renderCardContent(
  object: Extract<
    PreparedObject,
    {
      kind:
        | 'data_chart'
        | 'quote_card'
        | 'compare_table'
        | 'metric_hud'
        | 'pip_frame'
        | 'mascot_badge'
        | 'kanban_board'
        | 'pack_widget';
    }
  >,
  ctx: PrimitiveRenderContext,
): Part[] {
  switch (object.kind) {
    case 'data_chart':
      return [cardFrame(ctx, 0), ...chartParts(object, { ...ctx, phase: ctx.progress })];
    case 'quote_card':
      return [cardFrame(ctx, 0), ...quoteParts(object, { ...ctx, phase: ctx.progress })];
    case 'compare_table':
      return [cardFrame(ctx, 0), ...tableParts(object, ctx.box, ctx.font, ctx.samples)];
    case 'metric_hud':
      return [cardFrame(ctx, 0), ...metricParts(object, { ...ctx, phase: ctx.progress })];
    case 'pip_frame':
      return pipParts(object, ctx.box, ctx.font, ctx.phase);
    case 'mascot_badge':
      return mascotParts(object, ctx);
    case 'kanban_board':
      return [cardFrame(ctx, 0), ...kanbanParts(object, { ...ctx, phase: ctx.progress })];
    case 'pack_widget': {
      const render = ctx.pack.registry.resolve(object.packId, object.widgetId);
      const markup = render(object, {
        width: ctx.box.width,
        height: ctx.box.height,
        frame: ctx.pack.frame,
        progress: ctx.progress,
        theme: ctx.pack.theme,
      });
      return [{ kind: 'svg', markup, opacity: 1 }];
    }
  }
}

function renderObjectContent(object: PreparedObject, ctx: PrimitiveRenderContext): Part[] {
  const highlight = latest(ctx.samples, 'highlight')?.progress ?? 0;
  switch (object.kind) {
    case 'code_stepper':
    case 'terminal_box': {
      const steps = object.kind === 'code_stepper' ? object.keyedSteps.length : object.lines.length;
      return windowParts(object, {
        box: ctx.box,
        font: ctx.font,
        unit: ctx.unit,
        position: stepPosition(ctx.samples, Math.max(0, steps - 1), ctx.phase),
        surface: ctx.surface,
        highlight,
      });
    }
    case 'diagram_graph':
      return graphParts(object.graph, ctx);
    case 'matrix_grid':
      return matrixParts(object, ctx);
    case 'queue_track':
      return queueParts(object, ctx);
    case 'callout_card':
      return calloutParts(object, ctx, highlight);
    case 'math_formula':
      return formulaParts(object, ctx, highlight);
    default:
      return renderCardContent(object, ctx);
  }
}

/** `evaluatePrimitives` 的求值入参。 */
export interface EvaluatePrimitivesInput {
  readonly objects: readonly PreparedObject[];
  readonly actions: readonly TimedAction[];
  readonly tick: number;
  readonly phase: number;
  readonly progress: number;
  readonly layer: Box;
  readonly viewport: FrameViewport;
  readonly theme: EvaluatedFrame['theme'];
  readonly subtitleReserveRatio: number;
  readonly pack: { readonly registry: ScenePackRegistry; readonly frame: number };
}

export function evaluatePrimitives(input: EvaluatePrimitivesInput): FrameElement[] {
  const {
    objects,
    actions,
    tick,
    phase,
    progress,
    layer,
    viewport,
    theme,
    subtitleReserveRatio,
    pack,
  } = input;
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
    const box = objectBox({ layer, viewport, count: objects.length, index, subtitleReserveRatio });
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
    const parts = renderObjectContent(object, {
      box: local,
      font,
      pad,
      phase,
      progress,
      samples,
      unit,
      surface,
      pack: { ...pack, theme },
    });
    const count = latest(samples, 'count');
    if (count && object.kind !== 'metric_hud' && object.kind !== 'data_chart') {
      parts.push(
        textPart(
          String(
            Math.round(mix(numeric(count, 'from', 0), numeric(count, 'to', 100), count.progress)),
          ),
          { x: pad, y: box.height - pad - font * 1.25 },
          font,
          { ink: 'accent' },
        ),
      );
    }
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
