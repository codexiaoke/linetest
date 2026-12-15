import type { Box, Part, PreparedObject } from '../core/frame-types.js';
import { textEm } from '../core/geometry.js';
import { clamp } from '../motion/math-sampling.js';
import { latest, revealProgress, type ActionSample } from './actions.js';
import { fittedLabel, panel, pill, slot, textPart } from './parts.js';

/** 保留原文 UTF-16 偏移以定位跨行的关键词；英文优先在词边界换行，长词可拆开。 */
function wrapQuote(quote: string, maxEm: number) {
  const lines: { text: string; start: number }[] = [];
  let line = '';
  let start = 0;
  let width = 0;
  const flush = () => {
    lines.push({ text: line, start });
    start += line.length;
    line = '';
    width = 0;
  };
  for (const token of quote.match(/[a-zA-Z0-9'’-]+|./gsu) ?? []) {
    if (token === '\n') {
      flush();
      start++;
      continue;
    }
    if (line && token.length > 1 && width + textEm(token) > maxEm) flush();
    for (const glyph of token) {
      const em = textEm(glyph);
      if (line && width + em > maxEm) flush();
      line += glyph;
      width += em;
    }
  }
  flush();
  return lines;
}

function collectQuoteRanges(quote: string, highlights: readonly string[]) {
  const ranges: { start: number; end: number }[] = [];
  for (const word of highlights) {
    if (!word) continue;
    for (let pos = quote.indexOf(word); pos >= 0; pos = quote.indexOf(word, pos + word.length)) {
      ranges.push({ start: pos, end: pos + word.length });
    }
  }
  return ranges;
}

function fitQuoteLines(quote: string, body: Box, font: number) {
  let size = Math.min(font * 1.55, body.width / 1.1);
  let lines = wrapQuote(quote, body.width / size);
  while (lines.length * size * 1.55 > body.height) {
    size *= Math.min(0.95, Math.sqrt(body.height / (lines.length * size * 1.55)));
    lines = wrapQuote(quote, body.width / size);
  }
  return { size, lines };
}

interface QuoteContext {
  readonly box: Box;
  readonly font: number;
  readonly phase: number;
  readonly samples: ActionSample[];
}

export function quoteParts(
  object: Extract<PreparedObject, { kind: 'quote_card' }>,
  ctx: QuoteContext,
): Part[] {
  const { box, font, phase, samples } = ctx;
  const parts: Part[] = [];
  const header = slot(box, [0.06, 0.05, 0.88, 0.13]);
  const badgeWidth = object.badge ? 0.19 : 0;
  const sourceStart = object.badge ? 0.21 : 0;
  const sourceEnd = object.author ? 0.58 : 1;
  if (object.badge)
    parts.push(...pill(object.badge, slot(header, [0, 0, badgeWidth, 1]), font * 0.76));
  parts.push(
    fittedLabel(object.source, slot(header, [sourceStart, 0, sourceEnd - sourceStart, 1]), font, {
      align: 'start',
      weight: 700,
    }),
  );
  if (object.author) {
    parts.push(fittedLabel(object.author, slot(header, [0.6, 0, 0.4, 1]), font, { align: 'end' }));
  }
  parts.push(
    panel(slot(box, [0.06, 0.2, 0.88, 0.002]), 'foreground', 0.16),
    panel(slot(box, [0.06, 0.28, 0.006, 0.58]), 'accent', 0.9, { rx: font * 0.1 }),
  );
  const body = slot(box, [0.1, 0.25, 0.82, 0.64]);
  const { size, lines } = fitQuoteLines(object.quote, body, font);
  const ranges = collectQuoteRanges(object.quote, object.highlights);
  const progress = revealProgress(samples, phase, 'highlight');
  const top = body.y + (body.height - lines.length * size * 1.55) / 2;
  lines.forEach(({ text, start }, i) => {
    const y = top + i * size * 1.55;
    for (const range of ranges) {
      const left = Math.max(start, range.start);
      const right = Math.min(start + text.length, range.end);
      if (right <= left) continue;
      // 整词共用一道扫光，换行后的片段在上一行扫完后才着色。
      const full = object.quote.slice(range.start, range.end);
      const before = textEm(object.quote.slice(range.start, left));
      const width =
        clamp(progress * textEm(full) - before, 0, textEm(object.quote.slice(left, right))) * size;
      parts.push(
        panel(
          {
            x: body.x + textEm(text.slice(0, left - start)) * size,
            y: y + size * 0.22,
            width,
            height: size * 0.86,
          },
          'accent',
          0.28,
          { rx: size * 0.12 },
        ),
      );
    }
    parts.push(textPart(text, { x: body.x, y }, size, { fontWeight: 600 }));
  });
  return parts;
}

export function tableParts(
  object: Extract<PreparedObject, { kind: 'compare_table' }>,
  box: Box,
  font: number,
  samples: ActionSample[],
): Part[] {
  const parts: Part[] = [];
  if (object.title) {
    parts.push(
      fittedLabel(object.title, slot(box, [0.04, 0.035, 0.92, 0.13]), font * 1.35, {
        align: 'start',
        weight: 700,
      }),
    );
  }
  const table = slot(box, [0.04, object.title ? 0.21 : 0.06, 0.92, object.title ? 0.73 : 0.88]);
  const count = object.rows.length + 1;
  const cols = object.columns.length;
  const head = slot(table, [0, 0, 1, 1 / count]);
  parts.push(panel(head, 'foreground', 0.09, { rx: font * 0.18 }));
  // 行列各自保持最近一次指定的目标，先选行、再收窄到列时保留交点。
  const highlights = samples.filter((s) => s.started && s.action.kind === 'highlight');
  const rowFocus = highlights.findLast(
    (s) => typeof s.action.params.row === 'number' || typeof s.action.params.itemId === 'string',
  );
  const colFocus = highlights.findLast((s) => typeof s.action.params.column === 'number');
  const compare = latest(samples, 'compare');
  const columnGlow = (c: number) => {
    const selected = colFocus
      ? Number(colFocus.action.params.column === c) * colFocus.progress
      : Number(object.highlightColumn === c);
    if (!compare) return selected;
    const target = compare.action.params.column;
    const sweep =
      typeof target === 'number'
        ? Number(target === c) * compare.progress
        : c > 0
          ? clamp(compare.progress * (cols - 1) - (c - 1))
          : 0;
    return Math.max(selected, sweep);
  };
  object.columns.forEach((value, c) => {
    const cell = slot(head, [c / cols, 0, 1 / cols, 1]);
    const glow = columnGlow(c);
    if (glow) parts.push(panel(cell, 'accent', 0.18 * glow));
    parts.push(fittedLabel(value, cell, font, { weight: 700, chrome: true }));
  });
  object.rows.forEach((row, i) => {
    const band = slot(table, [0, (i + 1) / count, 1, 1 / count]);
    const params = rowFocus?.action.params;
    const rowGlow = rowFocus
      ? Number(params?.row === i || params?.itemId === row.id) * rowFocus.progress
      : Number(!!row.highlight);
    parts.push(panel(band, 'foreground', i % 2 ? 0.065 : 0.032));
    if (rowGlow) parts.push(panel(band, 'accent', 0.14 * rowGlow));
    object.columns.forEach((_, c) => {
      const glow = columnGlow(c);
      const cell = slot(band, [c / cols, 0, 1 / cols, 1]);
      if (glow) {
        parts.push(
          panel(slot(cell, [0.006, 0.012, 0.988, 0.976]), 'accent', 0.15 * glow, {
            rx: font * 0.14,
            stroke: 'accent',
            strokeWidth: font * 0.065,
            strokeOpacity: rowGlow * glow,
          }),
        );
      }
      parts.push(
        fittedLabel(String(row.cells[c] ?? ''), cell, font * 1.12, {
          ink: rowGlow && glow ? 'accent' : 'foreground',
          weight: rowGlow || glow ? 700 : 500,
        }),
      );
    });
  });
  return parts;
}
