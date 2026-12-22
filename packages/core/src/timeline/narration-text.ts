import type { NarrationPayload, NarrationWord } from '@linetest/contracts';

interface Span {
  start: number;
  end: number;
}

const closing = /^[。！？；，、：.,!?;:）)】》」』”’\]}>…%]+$/u;
const opening = /[（(【《「『“‘[{<]+$/u;
const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });

/** 两侧从同一个词序号分开，跨切点的词只给时长较长的一侧，平分时沿用原入点。 */
export function firstRightWord(words: readonly NarrationWord[], tick: number): number {
  const index = words.findIndex((w) => w.endTick - tick > tick - w.startTick);
  if (index < 0) return words.length;
  let next = index;
  // 有些合成器给句末标点单独分配时间，不让它变成下一句的开头。
  while (next > 0 && next < words.length && closing.test(words[next]?.text.trim() ?? '')) next++;
  return next;
}

// 裁切需要保留首尾空格、原始换行，不能像显示分页一样对正文做 trim。
function readMarkup(raw: string) {
  const highlights: Span[] = [];
  let removed = 0;
  const plain = raw.replace(/\*\*([^*\n]+)\*\*/g, (match, value: string, offset: number) => {
    if (!value.trim()) return match;
    const start = offset - removed;
    highlights.push({ start, end: start + value.length });
    removed += 4;
    return value;
  });
  return { plain, highlights };
}

function excerpt(text: ReturnType<typeof readMarkup>, range: Span) {
  const { plain, highlights } = text;
  let result = '';
  let cursor = range.start;
  for (const highlight of highlights) {
    const start = Math.max(highlight.start, range.start);
    const end = Math.min(highlight.end, range.end);
    if (start >= end) continue;
    const part = plain.slice(start, end);
    const inner = part.trim();
    result += plain.slice(cursor, start);
    result += inner ? part.replace(inner, () => '**' + inner + '**') : part;
    cursor = end;
  }
  return result + plain.slice(cursor, range.end);
}

function weight(plain: string): number {
  return [...plain.replace(/\s/g, '')].length;
}

/** 从头按顺序匹配，不能在重复词上用第一次出现的位置，也不能把词表拼接成丢失标点的正文。 */
function wordOffset(plain: string, words: readonly NarrationWord[], index: number): number {
  if (index <= 0) return 0;
  if (index >= words.length) return plain.length;
  let cursor = 0;
  for (const [i, word] of words.entries()) {
    const token = word.text.trim();
    if (!token) continue;
    const offset = plain.indexOf(token, cursor);
    if (offset < 0) continue;
    if (i >= index) return offset - (opening.exec(plain.slice(cursor, offset))?.[0].length ?? 0);
    cursor = offset + token.length;
  }
  return cursor + (/^[\p{P}\s]*/u.exec(plain.slice(cursor))?.[0].length ?? 0);
}

interface Boundary {
  offset: number;
  end: number;
  tier: number;
  fraction: number;
}

function breakTier(token: string, gap: string) {
  if (gap.includes('\n')) return 0;
  const punctuation = token.match(/[\p{P}]+$/u)?.[0] ?? '';
  if (/[。！？；.!?;]/u.test(punctuation)) return 1;
  if (/[，、：,:—–]/u.test(punctuation)) return 2;
  return gap ? 3 : 4;
}

function boundaries(plain: string): Boundary[] {
  const atoms: Span[] = [];
  let open: number | undefined;
  for (const part of segmenter.segment(plain)) {
    const { segment, index } = part;
    if (!segment.trim()) continue;
    const last = atoms.at(-1);
    if (last && closing.test(segment)) {
      last.end = index + segment.length;
    } else if (opening.test(segment)) {
      open ??= index;
    } else {
      atoms.push({ start: open ?? index, end: index + segment.length });
      open = undefined;
    }
  }
  const total = weight(plain);
  let count = 0;
  const cuts: Boundary[] = [];
  for (const [i, atom] of atoms.entries()) {
    const next = atoms[i + 1];
    if (!next) break;
    const token = plain.slice(atom.start, atom.end);
    count += weight(token);
    cuts.push({
      offset: next.start,
      end: atom.end,
      tier: breakTier(token, plain.slice(atom.end, next.start)),
      fraction: count / total,
    });
  }
  return cuts;
}

/** 无词表时反算字幕按非空白字数分配的时间，优先在附近标点和自然词界切开。 */
function untimedOffset(plain: string, tick: number, duration: number) {
  if (tick <= 0) return 0;
  if (tick >= duration) return plain.length;
  const ratio = tick / duration;
  let best = ratio < 0.5 ? 0 : plain.length;
  let distance = Math.min(ratio, 1 - ratio);
  for (const cut of boundaries(plain)) {
    const cost = Math.abs(ratio - cut.fraction);
    if (cost < distance || (cost === distance && cut.tier <= 2)) {
      best = cut.offset;
      distance = cost;
    }
  }
  return best;
}

/**
 * core 与 scene-runtime 只能依赖 contracts。这里只求一次裁切的副文分界，按
 * subtitles/secondary-split.ts 的两屏规则先对齐句、分句，再按字数比例和断点代价取最小值。
 */
function secondaryOffset(plain: string, ratio: number) {
  if (ratio <= 0) return 0;
  if (ratio >= 1) return plain.length;
  const cuts = boundaries(plain);
  for (const tier of [1, 2]) {
    const clauses = cuts.filter((c) => c.tier <= tier);
    if (clauses.length === 1) return clauses[0]?.offset ?? plain.length;
  }
  const penalties = [0, 2, 8, 20, 60];
  const length = plain.trim().length;
  const leading = plain.length - plain.trimStart().length;
  let best = plain.length;
  let score = Infinity;
  for (const cut of cuts) {
    const fraction = (cut.end - leading) / length;
    const cost = Math.abs(fraction - ratio) * 100 + (penalties[cut.tier] ?? 60);
    if (cost < score) {
      score = cost;
      best = cut.offset;
    }
  }
  return best;
}

function untimedRange(plain: string, window: Span & { oldDuration: number }) {
  return {
    start: untimedOffset(plain, window.start, window.oldDuration),
    end: untimedOffset(plain, window.end, window.oldDuration),
  };
}

function cropSecondary(
  raw: string,
  main: string,
  range: Span,
  window: Span & { oldDuration: number },
) {
  const text = readMarkup(raw);
  const total = weight(main);
  if (!total) return excerpt(text, untimedRange(text.plain, window));
  const before = weight(main.slice(0, range.start));
  const inside = weight(main.slice(range.start, range.end));
  if (!inside) return '';
  const start = secondaryOffset(text.plain, before / total);
  const end = start + secondaryOffset(text.plain.slice(start), inside / (total - before));
  return excerpt(text, { start, end });
}

/** 只修改当前候选的字幕字段，录音身份与音频取段由时间轴维护。 */
export function cropNarrationText(
  payload: NarrationPayload,
  window: Span & { oldDuration: number },
  words: Span,
): void {
  const timed = payload.words.length > 0;
  if (timed && words.start === 0 && words.end === payload.words.length) return;
  if (!timed && window.start <= 0 && window.end >= window.oldDuration) return;
  const main = readMarkup(payload.text);
  const { plain } = main;
  const range = timed
    ? {
        start: wordOffset(plain, payload.words, words.start),
        end: wordOffset(plain, payload.words, words.end),
      }
    : untimedRange(plain, window);
  if (payload.secondaryText) {
    const secondary = cropSecondary(payload.secondaryText, plain, range, window);
    if (secondary) payload.secondaryText = secondary;
    else delete payload.secondaryText;
  }
  payload.text = excerpt(main, range);
  if (payload.highlights) {
    const visible = plain.slice(range.start, range.end);
    payload.highlights = payload.highlights.filter((word) => visible.includes(word));
  }
}
