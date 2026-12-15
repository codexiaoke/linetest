import type { Box, Part, PreparedObject } from '../core/frame-types.js';
import { clamp } from '../motion/math-sampling.js';
import { latest, matches, revealProgress, stepPosition, type ActionSample } from './actions.js';
import { dot, fittedLabel, panel, pill, slot } from './parts.js';

type Kanban = Extract<PreparedObject, { kind: 'kanban_board' }>;
type KanbanColumn = Kanban['columns'][number];
type KanbanCard = KanbanColumn['cards'][number];
type Tone = KanbanColumn['tone'];

interface KanbanContext {
  readonly box: Box;
  readonly font: number;
  readonly phase: number;
  readonly samples: ActionSample[];
}

const TONE_HEX: Record<Exclude<Tone, 'accent'>, string> = {
  warm: '#d9534f',
  cool: '#2b78b8',
  muted: '#64748b',
};

function toneStyle(tone: Tone) {
  return tone === 'accent'
    ? { ink: 'accent' as const }
    : { ink: 'foreground' as const, fillHex: TONE_HEX[tone] };
}

interface StoryRowStyle {
  readonly font: number;
  readonly stacked: boolean;
  readonly shown: number;
  readonly highlighted: boolean;
}

function storyTagParts(row: KanbanColumn, tagBox: Box, style: StoryRowStyle): Part[] {
  const { font, stacked, shown, highlighted } = style;
  const tone = toneStyle(row.tone);
  const alpha = Math.max(0.25, shown);
  const splitTag = !stacked && Boolean(row.tag);
  const parts: Part[] = [
    panel(tagBox, tone.ink, (highlighted ? 0.96 : 0.84) * alpha, {
      rx: font * 0.3,
      ...(tone.fillHex ? { fillHex: tone.fillHex } : {}),
    }),
    {
      ...fittedLabel(
        stacked && row.tag ? `${row.title} · ${row.tag}` : row.title,
        slot(tagBox, [0.04, splitTag ? 0.08 : 0.14, 0.92, splitTag ? 0.48 : 0.72]),
        font * 0.96,
        { ink: 'background', weight: 750 },
      ),
      colorHex: '#ffffff',
      opacity: alpha,
    },
  ];
  if (splitTag && row.tag) {
    parts.push({
      ...fittedLabel(row.tag, slot(tagBox, [0.06, 0.56, 0.88, 0.36]), font * 0.72, {
        ink: 'background',
        weight: 600,
        chrome: true,
      }),
      colorHex: '#ffffff',
      opacity: 0.9 * alpha,
    });
  }
  return parts;
}

function storyContentParts(card: KanbanCard, contentBox: Box, style: StoryRowStyle): Part[] {
  const { font, shown, highlighted } = style;
  const bodyAlpha = Math.max(0.2, shown);
  const ink = highlighted ? 'accent' : 'foreground';
  // 纸卡内容条，高亮时带主题强调描边与浅色底晕。
  const parts: Part[] = [
    panel(contentBox, ink, highlighted ? 0.14 : 0.05, {
      rx: font * 0.28,
      stroke: ink,
      strokeOpacity: highlighted ? 0.88 : 0.2,
      strokeWidth: Math.max(1.5, font * (highlighted ? 0.075 : 0.045)),
    }),
    {
      ...fittedLabel(
        card.label,
        slot(contentBox, [0.03, card.body ? 0.1 : 0.14, 0.94, card.body ? 0.48 : 0.72]),
        font * 1.02,
        { ink, align: 'start', weight: highlighted ? 700 : 600 },
      ),
      opacity: bodyAlpha,
    },
  ];
  if (card.body) {
    parts.push({
      ...fittedLabel(card.body, slot(contentBox, [0.03, 0.58, 0.94, 0.34]), font * 0.8, {
        align: 'start',
      }),
      opacity: 0.76 * bodyAlpha,
    });
  }
  return parts;
}

function storyRowParts(row: KanbanColumn, rowRect: Box, style: StoryRowStyle): Part[] {
  const card = row.cards[0];
  if (!card) return [];
  // 竖屏窄画幅将标签条置于内容上方占满宽，横屏左右并排，保证手机端字号始终清晰。
  const tagBox = style.stacked
    ? slot(rowRect, [0, 0, 0.42, 0.3])
    : slot(rowRect, [0, 0.06, 0.24, 0.88]);
  const contentBox = style.stacked
    ? slot(rowRect, [0, 0.35, 1, 0.65])
    : slot(rowRect, [0.27, 0.04, 0.73, 0.92]);
  return [...storyTagParts(row, tagBox, style), ...storyContentParts(card, contentBox, style)];
}

function storyCardParts(
  object: Kanban,
  body: Box,
  ctx: KanbanContext,
  focus: ActionSample | undefined,
): Part[] {
  const rows = object.columns;
  const n = rows.length;
  const progress = revealProgress(ctx.samples, ctx.phase, 'fill', 'step');
  // 顶部细挂绳与纸卡外框，强化软木板纸艺卡片质感。
  const parts: Part[] = [
    panel(slot(body, [0, 0, 1, 1]), 'foreground', 0.055, {
      rx: ctx.font * 0.42,
      stroke: 'foreground',
      strokeOpacity: 0.22,
      strokeWidth: Math.max(1.5, ctx.font * 0.055),
    }),
  ];
  const inner = slot(body, [0.03, 0.04, 0.94, 0.92]);
  const stacked = inner.height > inner.width * 1.1;
  rows.forEach((row, i) => {
    const card = row.cards[0];
    if (!card) return;
    const band = slot(inner, [0, i / n, 1, 1 / n]);
    const rowRect = slot(band, [0, 0.06, 1, 0.88]);
    const shown = clamp(progress * n - i + 0.35);
    const highlighted =
      Boolean(card.highlight) ||
      (focus
        ? matches(focus, { id: row.id, index: i, row: i }) ||
          matches(focus, { id: card.id, index: i, row: i })
        : false);
    parts.push(...storyRowParts(row, rowRect, { font: ctx.font, stacked, shown, highlighted }));
  });
  return parts;
}

function columnCardParts(
  card: KanbanCard,
  cardSlot: Box,
  style: {
    readonly font: number;
    readonly tone: ReturnType<typeof toneStyle>;
    readonly shown: number;
    readonly highlighted: boolean;
  },
): Part[] {
  const { font, tone, shown, highlighted } = style;
  const pinR = Math.max(3, Math.min(font * 0.14, cardSlot.height * 0.07));
  const parts: Part[] = [
    panel(cardSlot, highlighted ? 'accent' : 'background', highlighted ? 0.16 : 0.86, {
      rx: font * 0.28,
      stroke: highlighted ? 'accent' : 'foreground',
      strokeOpacity: (highlighted ? 0.9 : 0.26) * Math.max(0.25, shown),
      strokeWidth: Math.max(1.4, font * (highlighted ? 0.075 : 0.045)),
    }),
    {
      ...dot(
        { x: cardSlot.x + cardSlot.width * 0.5, y: cardSlot.y + pinR * 1.5 },
        pinR,
        tone.ink,
        0.92 * Math.max(0.25, shown),
      ),
      ...(tone.fillHex ? { fillHex: tone.fillHex } : {}),
    },
    {
      ...fittedLabel(
        card.label,
        slot(cardSlot, [0.05, card.body ? 0.18 : 0.22, 0.9, card.body ? 0.38 : 0.62]),
        font * 0.96,
        { ink: highlighted ? 'accent' : 'foreground', weight: 700 },
      ),
      opacity: Math.max(0.2, shown),
    },
  ];
  if (card.body) {
    parts.push({
      ...fittedLabel(card.body, slot(cardSlot, [0.05, 0.56, 0.9, 0.38]), font * 0.88),
      opacity: 0.78 * Math.max(0.2, shown),
    });
  }
  return parts;
}

function columnBoardParts(
  object: Kanban,
  body: Box,
  ctx: KanbanContext,
  focus: ActionSample | undefined,
): Part[] {
  // columns 模式：横屏并排分栏，竖屏当栏数 > 2 时自动上下换行，避免窄列文字过小。
  const cols = object.columns;
  const tall = body.height > body.width * 1.15;
  const gridCols = tall && cols.length > 2 ? 1 : cols.length;
  const gridRows = Math.ceil(cols.length / gridCols);
  const totalCards = cols.reduce((sum, col) => sum + col.cards.length, 0);
  const step = latest(ctx.samples, 'step');
  const activeCount = step
    ? stepPosition(ctx.samples, Math.max(0, totalCards - 1), ctx.phase) + 1
    : revealProgress(ctx.samples, ctx.phase, 'fill', 'step') * totalCards;
  const parts: Part[] = [];
  let cardIndex = 0;
  cols.forEach((col, c) => {
    const colBox = slot(body, [
      ((c % gridCols) + 0.02) / gridCols,
      (Math.floor(c / gridCols) + 0.025) / gridRows,
      0.96 / gridCols,
      0.95 / gridRows,
    ]);
    const tone = toneStyle(col.tone);
    const stackedRows = tall && gridRows > 1;
    const headBox = slot(colBox, [0, 0, 1, stackedRows ? 0.28 : 0.18]);
    parts.push(
      panel(colBox, 'foreground', 0.045, {
        rx: ctx.font * 0.36,
        stroke: 'foreground',
        strokeOpacity: 0.18,
        strokeWidth: Math.max(1.2, ctx.font * 0.045),
      }),
      panel(headBox, tone.ink, 0.9, {
        rx: ctx.font * 0.28,
        ...(tone.fillHex ? { fillHex: tone.fillHex } : {}),
      }),
      {
        ...fittedLabel(
          col.tag ? `${col.title} · ${col.tag}` : col.title,
          slot(headBox, [0.04, 0.1, 0.92, 0.8]),
          ctx.font * 0.92,
          { ink: 'background', weight: 750 },
        ),
        colorHex: '#ffffff',
      },
    );
    const cardsArea = slot(colBox, [
      0.04,
      stackedRows ? 0.32 : 0.22,
      0.92,
      stackedRows ? 0.64 : 0.74,
    ]);
    const count = col.cards.length;
    const horizontalCards = tall && gridCols === 1 && count > 1;
    col.cards.forEach((card, k) => {
      const idx = cardIndex++;
      const cardSlot = horizontalCards
        ? slot(cardsArea, [(k + 0.03) / count, 0.04, 0.94 / count, 0.92])
        : slot(cardsArea, [0, (k + 0.05) / count, 1, 0.88 / count]);
      const shown = clamp(activeCount - idx);
      const highlighted =
        Boolean(card.highlight) ||
        (focus
          ? matches(focus, { id: card.id, index: idx, row: k, column: c }) ||
            matches(focus, { id: col.id, index: c, column: c })
          : false);
      parts.push(...columnCardParts(card, cardSlot, { font: ctx.font, tone, shown, highlighted }));
    });
  });
  return parts;
}

/** 通用纸艺故事卡与多栏优先级看板：story_card 适合结构化要素拆解，columns 适合 P0/P1/P2 等分栏归类。 */
export function kanbanParts(object: Kanban, ctx: KanbanContext): Part[] {
  const parts: Part[] = [];
  const header = slot(ctx.box, [0.04, 0.035, 0.92, 0.125]);
  const titleWidth = object.badge ? 0.74 : 1;
  parts.push(
    fittedLabel(object.title, slot(header, [0, 0, titleWidth, 1]), ctx.font * 1.28, {
      align: 'start',
      weight: 750,
    }),
  );
  if (object.badge) {
    parts.push(...pill(object.badge, slot(header, [0.76, 0.08, 0.24, 0.84]), ctx.font * 0.76));
  }
  const body = slot(ctx.box, [0.04, 0.185, 0.92, 0.77]);
  const focus = latest(ctx.samples, 'highlight');
  const bodyParts =
    object.layout === 'story_card'
      ? storyCardParts(object, body, ctx, focus)
      : columnBoardParts(object, body, ctx, focus);
  return [...parts, ...bodyParts];
}
