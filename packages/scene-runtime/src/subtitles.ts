import type {
  EvaluatedFrame,
  FrameElement,
  FrameViewport,
  PreparedClip,
  Box,
  Ink,
} from './frame-types.js';
import { relativeBox, safeArea, textEm } from './geometry.js';
import { textPart, panel } from './primitives/parts.js';

type Run = { text: string; ink: Ink; highlight?: true };
type TextRange = { start: number; end: number };

/** 先去掉成对标记，再按可见文本位置合并内联和词表高亮，重叠部分仅渲染一次。 */
function subtitleHighlights(input: string, keywords: readonly string[]) {
  let text = '';
  let cursor = 0;
  const ranges: TextRange[] = [];
  for (const match of input.matchAll(/\*\*([^*\n]+)\*\*/g)) {
    const [markup, value] = match;
    if (!value?.trim()) continue;
    text += input.slice(cursor, match.index);
    ranges.push({ start: text.length, end: text.length + value.length });
    text += value;
    cursor = match.index + markup.length;
  }
  text += input.slice(cursor);
  for (const word of new Set(keywords)) {
    if (!word.trim()) continue;
    for (let start = text.indexOf(word); start !== -1; start = text.indexOf(word, start + 1)) {
      ranges.push({ start, end: start + word.length });
    }
  }
  const merged: TextRange[] = [];
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && range.start < last.end) last.end = Math.max(last.end, range.end);
    else merged.push(range);
  }
  return { text, ranges: merged };
}

function applyHighlights(text: string, runs: Run[], ranges: TextRange[]): Run[] {
  if (!ranges.length) return runs;
  const result: Run[] = [];
  let runIndex = 0;
  let runStart = 0;
  let cursor = 0;
  function advance(end: number, copy: boolean) {
    while (cursor < end) {
      const run = runs[runIndex];
      if (!run) break;
      const runEnd = runStart + run.text.length;
      const stop = Math.min(end, runEnd);
      if (copy) result.push({ text: text.slice(cursor, stop), ink: run.ink });
      cursor = stop;
      if (stop === runEnd) {
        runIndex++;
        runStart = stop;
      }
    }
  }
  for (const { start, end } of ranges) {
    advance(start, true);
    result.push({ text: text.slice(start, end), ink: 'accent', highlight: true });
    advance(end, false);
  }
  advance(text.length, true);
  return result;
}

export function evaluateSubtitle(
  clip: PreparedClip,
  tick: number,
  layer: Box,
  view: FrameViewport,
  bottomOffset: number,
  theme: EvaluatedFrame['theme'],
): FrameElement[] {
  const relative = tick - clip.timing.range.startTick;
  let runs: Run[] = [];
  let secondary: Run[] = [];
  let id = clip.id;
  const payload = clip.payload;
  const pill = theme.subtitleStyle === 'pill';
  const cinema = theme.subtitleStyle === 'cinema';
  if (payload.kind === 'narration') {
    const main = subtitleHighlights(payload.text, payload.highlights ?? []);
    if (pill || cinema || !payload.words.length) {
      if (main.text) runs.push({ text: main.text, ink: 'foreground' });
    } else {
      let offset = 0;
      for (const word of payload.words) {
        const i = main.text.indexOf(word.text, offset);
        if (i < 0) continue;
        if (i > offset) runs.push({ text: main.text.slice(offset, i), ink: 'foreground' });
        runs.push({
          text: word.text,
          ink: relative >= word.startTick && relative < word.endTick ? 'accent' : 'foreground',
        });
        offset = i + word.text.length;
      }
      if (offset < main.text.length)
        runs.push({ text: main.text.slice(offset), ink: 'foreground' });
    }
    runs = applyHighlights(main.text, runs, main.ranges);
    if (payload.secondaryText?.trim()) {
      const line = subtitleHighlights(payload.secondaryText, payload.highlights ?? []);
      secondary = applyHighlights(line.text, [{ text: line.text, ink: 'foreground' }], line.ranges);
    }
  } else {
    const cue = clip.cues
      .filter((c) => c.atTick <= relative)
      .sort((a, b) => b.atTick - a.atTick)[0];
    if (!cue) return [];
    id = cue.id;
    runs.push({ text: cue.label, ink: 'foreground' });
  }
  if (!runs.length && !secondary.length) return [];
  const safe = safeArea(view);
  const band = relativeBox(layer, {
    x: safe.x / view.widthPx,
    y: safe.y / view.heightPx,
    width: safe.width / view.widthPx,
    height: safe.height / view.heightPx,
  });
  const mainEm = runs.reduce((w, r) => w + textEm(r.text), 0);
  const secondaryRatio = runs.length ? (pill ? 0.8 : 0.72) : 1;
  const secondaryEm = secondary.reduce((w, r) => w + textEm(r.text), 0) * secondaryRatio;
  const totalEm = Math.max(mainEm, secondaryEm);
  const baseFont = Math.min(
    Math.min(view.widthPx, view.heightPx) * (pill ? 0.04 : 0.045),
    band.height * 0.14,
  );
  const font = Math.min(
    baseFont,
    (band.width * 0.92) / Math.max(1, totalEm * 1.06 + (pill ? 1.4 : 1)),
  );
  const mainHeight = font * (pill ? 1.56 : 1.6);
  const stacked = runs.length > 0 && secondary.length > 0;
  const height = mainHeight + (stacked ? font * (secondaryRatio * 1.25 + 0.04) : 0);
  const padX = font * (pill ? 0.72 : 0.5);
  const width = cinema ? band.width : Math.min(band.width, totalEm * 1.04 * font + padX * 2);
  const box = {
    x: band.x + (band.width - width) / 2,
    y: band.y + band.height - height - bottomOffset,
    width,
    height,
  };
  function lineParts(line: Run[], em: number, secondaryLine: boolean) {
    const size = secondaryLine ? font * secondaryRatio : font;
    const y =
      secondaryLine && stacked
        ? mainHeight + (height - mainHeight - size * 1.25) / 2
        : (mainHeight - size * 1.25) / 2;
    let x = (width - em * font) / 2;
    return line.map((run) => {
      const part = textPart(run.text, x, y, size, run.ink, 1, {
        ...((pill || cinema) && { fontWeight: 600 }),
        ...(run.highlight
          ? { colorHex: theme.subtitleHighlightColor ?? theme.accent }
          : secondaryLine && (pill || cinema)
            ? { colorHex: '#d4dbe3' }
            : pill || cinema
              ? { colorHex: '#f8fafc' }
              : {}),
      });
      x += part.box.width;
      return {
        ...part,
        ...(secondaryLine && { subtitleLine: 'secondary' as const }),
        ...(run.highlight && { subtitleHighlight: true as const }),
      };
    });
  }
  const bg = cinema
    ? []
    : [
        pill
          ? panel({ x: 0, y: 0, width, height }, 'background', 0.84, {
              rx: height * 0.28,
              fillHex: '#18181b',
              stroke: 'foreground',
              strokeOpacity: 0.14,
              strokeWidth: Math.max(1, font * 0.04),
            })
          : panel({ x: 0, y: 0, width, height }, 'background', 0.9),
      ];
  return [
    {
      id,
      kind: 'subtitle',
      ...(cinema && { subtitleStyle: 'cinema' }),
      box,
      width,
      height,
      opacity: 1,
      actions: [],
      parts: [...bg, ...lineParts(runs, mainEm, false), ...lineParts(secondary, secondaryEm, true)],
    },
  ];
}
