import {
  normalizeTranscriptText,
  type RecognitionSegment,
  type RecognitionWord,
  type TickRange,
} from '@linetest/contracts';

/** 按选择顺序拼接句段；所有时间和区间均为整数刻度。 */
export interface TalkingHeadCutOptions {
  selectedSegmentIndices?: readonly number[] | undefined;
  trimLongPauses?: boolean | undefined;
  maxPauseTicks?: number | undefined;
  keepPauseTicks?: number | undefined;
  removeFillers?: boolean | undefined;
  jumpCutPunchIn?: boolean | undefined;
  punchInScale?: number | undefined;
  subtitleStyle?: 'cinema' | 'bar' | 'pill' | undefined;
  startTick?: number | undefined;
  /** 在所选主画轨上原位替换指定视频片段，并按剪后时长平移后续内容。 */
  replaceClipId?: string | undefined;
  mainTrackId?: string | undefined;
  voiceTrackId?: string | undefined;
}

export type Removal = TickRange & { reason: 'unselected' | 'pause' | 'filler' | 'repeat' };

/** 用源时间区间标记删词和停顿；保留词同样使用源时间，仅入轨时平移。 */
export interface TalkingHeadSegment {
  segmentIndex: number;
  sourceRange: TickRange;
  text: string;
  words: RecognitionWord[];
  punchIn: boolean;
}

const PARTICLES = new Set(['嗯', '啊', '呃', '哦', '唉']);
const HESITATIONS = ['就是说', '然后呢', '那个'];
const BREATH_TICKS = 7_200;
const PUNCTUATION_END = /[，。！？、,.!?]$/u;

function isIsolatedParticle(
  words: readonly RecognitionWord[],
  tokens: readonly string[],
  index: number,
  sentenceStarts: ReadonlySet<RecognitionWord>,
): boolean {
  const word = words[index];
  if (!word || !PARTICLES.has(tokens[index] ?? '')) return false;
  const previous = words[index - 1];
  const next = words[index + 1];
  const before = !previous || word.startTick - previous.endTick >= BREATH_TICKS;
  const after = !next || next.startTick - word.endTick >= BREATH_TICKS;
  return before || after || sentenceStarts.has(word) || /[，。！？、,.!?]/u.test(word.text);
}

function hasHesitationBoundary(
  phrase: string,
  bounds: {
    word: RecognitionWord;
    previous: RecognitionWord | undefined;
    last: RecognitionWord;
    following: RecognitionWord | undefined;
    beforePause: boolean;
    sentenceStarts: ReadonlySet<RecognitionWord>;
  },
): boolean {
  const allowedStart =
    phrase !== '那个' ||
    bounds.beforePause ||
    bounds.sentenceStarts.has(bounds.word) ||
    PUNCTUATION_END.test(bounds.previous?.text ?? '');
  const allowedEnd =
    !bounds.following ||
    bounds.following.startTick - bounds.last.endTick >= BREATH_TICKS ||
    PUNCTUATION_END.test(bounds.last.text);
  return allowedStart && allowedEnd;
}

function matchHesitationPhraseLength(
  words: readonly RecognitionWord[],
  tokens: readonly string[],
  index: number,
  sentenceStarts: ReadonlySet<RecognitionWord>,
): number {
  const word = words[index];
  if (!word) return 0;
  const previous = words[index - 1];
  const beforePause = !previous || word.startTick - previous.endTick >= BREATH_TICKS;
  for (let n = 1; n <= 3 && index + n <= words.length; n++) {
    const last = words[index + n - 1];
    if (!last) break;
    if (n > 1 && last.startTick - (words[index + n - 2]?.endTick ?? 0) >= BREATH_TICKS) break;
    const phrase = tokens.slice(index, index + n).join('');
    if (!HESITATIONS.includes(phrase)) continue;
    const matched = hasHesitationBoundary(phrase, {
      word,
      previous,
      last,
      following: words[index + n],
      beforePause,
      sentenceStarts,
    });
    if (matched) return n;
  }
  return 0;
}

function matchRepeatPhraseLength(
  words: readonly RecognitionWord[],
  tokens: readonly string[],
  index: number,
): number {
  const maxSpan = Math.min(6, Math.floor((words.length - index) / 2));
  for (let n = maxSpan; n > 0; n--) {
    const last = words[index + n - 1];
    const again = words[index + n];
    if (!last || !again) continue;
    const gap = again.startTick - last.endTick;
    if (gap > 27_000) continue;
    // 相连的单字也可能是“妈妈”“看看”等完整实词，只有明确停顿才按重复处理。
    if (n === 1 && /^\p{Script=Han}$/u.test(tokens[index] ?? '') && gap < BREATH_TICKS) continue;
    const identical = tokens
      .slice(index, index + n)
      .every((token, j) => Boolean(token) && token === tokens[index + n + j]);
    if (identical) return n;
  }
  return 0;
}

/** 只删完整时间戳单位。多字垫词允许按字切分，但后面须有停顿或标点，
 * 避免删掉“那个原理”的限定词。重复短语按最多六个相邻词匹配，保留第二遍。 */
function speechRemovals(
  words: readonly RecognitionWord[],
  sentenceStarts: ReadonlySet<RecognitionWord>,
): Removal[] {
  const cuts: Removal[] = [];
  const tokens = words.map((word) => normalizeTranscriptText(word.text));
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (!word) continue;
    if (isIsolatedParticle(words, tokens, i, sentenceStarts)) {
      cuts.push({ startTick: word.startTick, endTick: word.endTick, reason: 'filler' });
      continue;
    }
    const fillerLen = matchHesitationPhraseLength(words, tokens, i, sentenceStarts);
    const repeatLen = fillerLen ? 0 : matchRepeatPhraseLength(words, tokens, i);
    const length = fillerLen || repeatLen;
    const last = words[i + length - 1];
    if (length && last) {
      cuts.push({
        startTick: word.startTick,
        endTick: last.endTick,
        reason: fillerLen ? 'filler' : 'repeat',
      });
      i += length - 1;
    }
  }
  return cuts;
}

function collectContiguousWordGroup(
  segments: readonly RecognitionSegment[],
  selected: readonly number[],
  start: number,
) {
  const group: { index: number; sentence: RecognitionSegment }[] = [];
  const words: RecognitionWord[] = [];
  const firstWords = new Set<RecognitionWord>();
  let end = start;
  while (end < selected.length) {
    const index = selected[end];
    const sentence = index === undefined ? undefined : segments[index];
    const first = sentence?.words[0];
    if (
      index === undefined ||
      !sentence ||
      !first ||
      (end > start && index !== Number(selected[end - 1]) + 1)
    ) {
      break;
    }
    group.push({ index, sentence });
    firstWords.add(first);
    for (const word of sentence.words) words.push(word);
    end++;
  }
  return { group, words, firstWords, end };
}

function distributeGroupCuts(
  group: readonly { index: number; sentence: RecognitionSegment }[],
  cuts: readonly Removal[],
  bySentence: Map<number, Removal[]>,
): void {
  let cursor = 0;
  for (const { index, sentence } of group) {
    const local: Removal[] = [];
    while (cursor < cuts.length) {
      const cut = cuts[cursor];
      if (!cut || cut.startTick >= sentence.endTick) break;
      local.push({
        ...cut,
        startTick: Math.max(cut.startTick, sentence.startTick),
        endTick: Math.min(cut.endTick, sentence.endTick),
      });
      if (cut.endTick > sentence.endTick) break;
      cursor++;
    }
    bySentence.set(index, local);
  }
}

/** 连续且有词表的选句共享一次匹配，避免识别器恰在重复短语或“那个原理”中间分句。
 * 选句跳号和无词表句是边界，不能借用另一段录音的词或时间。 */
export function selectedSpeechRemovals(
  segments: readonly RecognitionSegment[],
  selected: readonly number[],
  window?: TickRange,
) {
  const bySentence = new Map<number, Removal[]>();
  let removedFillerCount = 0;
  let removedRepeatCount = 0;
  for (let start = 0; start < selected.length;) {
    const { group, words, firstWords, end } = collectContiguousWordGroup(segments, selected, start);
    const cuts = speechRemovals(words, firstWords);
    for (const cut of cuts) {
      if (window && (cut.endTick <= window.startTick || cut.startTick >= window.endTick)) continue;
      if (cut.reason === 'filler') removedFillerCount++;
      else removedRepeatCount++;
    }
    distributeGroupCuts(group, cuts, bySentence);
    start = Math.max(start + 1, end);
  }
  return { bySentence, removedFillerCount, removedRepeatCount };
}

/** 当识别正文与词表只相差标点和空白，按原文偏移切字幕，保留英文空格、中文句读。 */
export function subtitleOffsets(sentence: RecognitionSegment): number[] | undefined {
  const offsets: number[] = [];
  let cursor = 0;
  for (const word of sentence.words) {
    const start = sentence.text.indexOf(word.text, cursor);
    if (start < 0 || normalizeTranscriptText(sentence.text.slice(cursor, start))) return;
    offsets.push(start);
    cursor = start + word.text.length;
  }
  if (!normalizeTranscriptText(sentence.text.slice(cursor))) return offsets;
}

export function clippedText(
  sentence: RecognitionSegment,
  offsets: number[] | undefined,
  first: number,
  end: number,
): string {
  if (first === 0 && end === sentence.words.length) return sentence.text;
  if (offsets) return sentence.text.slice(first === 0 ? 0 : offsets[first], offsets[end]).trim();
  // 完整句保留识别原文；局部切分后只拼入实际保留的词，拉丁词之间补回空格。
  const words = sentence.words.slice(first, end);
  return words
    .map((word, i) => {
      const space =
        /[\p{Script=Latin}\d]$/u.test(words[i - 1]?.text ?? '') &&
        /^[\p{Script=Latin}\d]/u.test(word.text);
      return (space ? ' ' : '') + word.text;
    })
    .join('');
}

export interface PauseFactory {
  max: number;
  make: (start: number, end: number) => Removal | undefined;
}

function collectSentenceEdgeSilences(
  sentence: RecognitionSegment,
  neighbors: { hasPrev: boolean; hasNext: boolean },
  silences: readonly TickRange[],
  pause: PauseFactory,
): Removal[] {
  const firstWord = sentence.words[0];
  const lastWord = sentence.words.at(-1);
  if (!firstWord || !lastWord) return [];
  const edges: [number, number][] = [];
  if (!neighbors.hasPrev) edges.push([sentence.startTick, firstWord.startTick]);
  if (!neighbors.hasNext) edges.push([lastWord.endTick, sentence.endTick]);
  const extra: Removal[] = [];
  for (const [a, b] of edges) {
    if (b - a <= pause.max) continue;
    for (const silence of silences) {
      if (silence.startTick >= b) break;
      const cut = pause.make(Math.max(a, silence.startTick), Math.min(b, silence.endTick));
      if (cut) extra.push(cut);
    }
  }
  return extra;
}

export function collectSentenceCuts(
  sentence: RecognitionSegment,
  ctx: {
    start: number;
    end: number;
    baseCuts: readonly Removal[];
    previousGap: Removal | undefined;
    nextGap: Removal | undefined;
    hasPrev: boolean;
    hasNext: boolean;
    trimLongPauses: boolean;
    silences: readonly TickRange[];
    pause: PauseFactory;
  },
): Removal[] {
  const cuts = ctx.baseCuts.map((c) => ({
    ...c,
    startTick: Math.max(ctx.start, c.startTick),
    endTick: Math.min(ctx.end, c.endTick),
  }));
  for (let j = 1; j < sentence.words.length; j++) {
    const left = sentence.words[j - 1];
    const right = sentence.words[j];
    const cut = left && right ? ctx.pause.make(left.endTick, right.startTick) : undefined;
    if (cut) cuts.push(cut);
  }
  // 句首尾的 ASR 留白只有在音频分析也判为静音时才裁；句级转写内部绝不猜词位。
  if (ctx.trimLongPauses) {
    cuts.push(
      ...collectSentenceEdgeSilences(
        sentence,
        { hasPrev: ctx.hasPrev, hasNext: ctx.hasNext },
        ctx.silences,
        ctx.pause,
      ),
    );
  }
  if (ctx.previousGap && ctx.previousGap.endTick > ctx.start) {
    cuts.push({ ...ctx.previousGap, startTick: ctx.start });
  }
  if (ctx.nextGap && ctx.nextGap.startTick < ctx.end) {
    cuts.push({ ...ctx.nextGap, endTick: ctx.end });
  }
  cuts.sort((a, b) => a.startTick - b.startTick);
  return cuts;
}
