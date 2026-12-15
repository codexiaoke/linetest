import type {
  AssetUnderstanding,
  RecognitionSegment,
  RecognitionWord,
  TickRange,
} from '@linetest/contracts';
import {
  clippedText,
  collectSentenceCuts,
  selectedSpeechRemovals,
  subtitleOffsets,
  type PauseFactory,
  type Removal,
  type TalkingHeadCutOptions,
  type TalkingHeadSegment,
} from './talking-head-speech.js';

export type { TalkingHeadCutOptions, TalkingHeadSegment } from './talking-head-speech.js';

interface SentenceMark {
  segmentIndex: number;
  sourceRange: TickRange;
  text: string;
  selected: boolean;
  kept: boolean;
  removedRanges: Removal[];
}

interface SentenceSliceState {
  understanding: AssetUnderstanding;
  sourceWindow: TickRange;
  allowPunchIn: boolean;
  keptSegments: TalkingHeadSegment[];
  editedDurationTicks: number;
}

function shouldPunchInSegment(
  understanding: AssetUnderstanding,
  keptSegments: readonly TalkingHeadSegment[],
  left: number,
  allowPunchIn: boolean,
): boolean {
  if (!allowPunchIn) return false;
  const prior = keptSegments.at(-1);
  if (!prior || prior.punchIn || left <= prior.sourceRange.endTick) return false;
  const shot = understanding.shots.find(
    (s) => s.startTick < prior.sourceRange.endTick && prior.sourceRange.endTick <= s.endTick,
  );
  return Boolean(shot && left < shot.endTick);
}

function clampWordIndicesToRange(
  words: readonly RecognitionWord[],
  initial: { first: number; last: number },
  bounds: { left: number; right: number },
): { first: number; last: number } {
  let { first, last } = initial;
  while (first < last && (words[first]?.startTick ?? bounds.left) < bounds.left) first++;
  while (last > first && (words[last - 1]?.endTick ?? bounds.right) > bounds.right) last--;
  return { first, last };
}

function consumeWordsInSlice(
  words: readonly RecognitionWord[],
  startCursor: number,
  slice: { from: number; to: number },
): { first: number; nextCursor: number } {
  let cursor = startCursor;
  while (cursor < words.length && (words[cursor]?.startTick ?? Infinity) < slice.from) cursor++;
  const first = cursor;
  while (cursor < words.length && (words[cursor]?.endTick ?? Infinity) <= slice.to) cursor++;
  return { first, nextCursor: cursor };
}

function appendSentenceKeptSlices(
  sentence: RecognitionSegment,
  bounds: { index: number; start: number; end: number; cuts: readonly Removal[] },
  state: SentenceSliceState,
): boolean {
  const offsets = subtitleOffsets(sentence);
  let from = bounds.start;
  let wordIndex = 0;
  let keptAny = false;

  const append = (to: number) => {
    if (to <= from) return;
    const consumed = consumeWordsInSlice(sentence.words, wordIndex, { from, to });
    wordIndex = consumed.nextCursor;
    if (sentence.words.length && consumed.first === wordIndex) return;
    const left = Math.max(from, state.sourceWindow.startTick);
    const right = Math.min(to, state.sourceWindow.endTick);
    if (left >= right) return;
    const { first, last } = clampWordIndicesToRange(
      sentence.words,
      { first: consumed.first, last: wordIndex },
      { left, right },
    );
    state.keptSegments.push({
      segmentIndex: bounds.index,
      sourceRange: { startTick: left, endTick: right },
      text:
        sentence.words.length && first === last ? '' : clippedText(sentence, offsets, first, last),
      words: sentence.words.slice(first, last),
      punchIn: shouldPunchInSegment(
        state.understanding,
        state.keptSegments,
        left,
        state.allowPunchIn,
      ),
    });
    keptAny = true;
    state.editedDurationTicks += right - left;
  };

  for (const cut of bounds.cuts) {
    append(cut.startTick);
    from = Math.max(from, cut.endTick);
  }
  append(bounds.end);
  return keptAny;
}

function complementRemovedRanges(
  keptSegments: readonly TalkingHeadSegment[],
  sourceWindow: TickRange,
): TickRange[] {
  // 全片省去的区间取实际保留窗口的补集，也涵盖选句外的片头、片尾及无词的残余空白。
  const removedRanges: TickRange[] = [];
  let cursor = sourceWindow.startTick;
  for (const { sourceRange } of keptSegments.toSorted(
    (a, b) => a.sourceRange.startTick - b.sourceRange.startTick,
  )) {
    if (sourceRange.startTick > cursor) {
      removedRanges.push({ startTick: cursor, endTick: sourceRange.startTick });
    }
    cursor = sourceRange.endTick;
  }
  if (cursor < sourceWindow.endTick) {
    removedRanges.push({ startTick: cursor, endTick: sourceWindow.endTick });
  }
  return removedRanges;
}

function resolveMediaDurationTicks(
  understanding: AssetUnderstanding,
  segments: readonly RecognitionSegment[],
): number {
  const resultDuration =
    understanding.transcript.status === 'done'
      ? understanding.transcript.result.durationTicks
      : undefined;
  return (
    understanding.durationTicks ??
    understanding.shots.at(-1)?.endTick ??
    resultDuration ??
    segments.at(-1)?.endTick ??
    0
  );
}

function validateTranscriptOptions(
  understanding: AssetUnderstanding,
  options: TalkingHeadCutOptions,
) {
  if (understanding.transcript.status !== 'done') {
    throw new Error('素材尚未完成转写，请先等待分析完成或配置语音识别');
  }
  const { segments } = understanding.transcript.result;
  const selected = [...new Set(options.selectedSegmentIndices ?? segments.map((_, i) => i))];
  if (selected.some((i) => !Number.isInteger(i) || i < 0 || i >= segments.length)) {
    throw new Error('所选转写句序号超出范围');
  }
  const max = options.maxPauseTicks ?? 27_000;
  const keep = options.keepPauseTicks ?? Math.min(7_200, max);
  if (!Number.isSafeInteger(max) || !Number.isSafeInteger(keep) || keep < 0 || max < keep) {
    throw new Error('气口保留和裁剪阈值须为非负整数刻度，保留时长不能大于阈值');
  }
  return {
    segments,
    selected,
    max,
    keep,
    mediaDurationTicks: resolveMediaDurationTicks(understanding, segments),
  };
}

function processSelectedSentences(
  segments: readonly RecognitionSegment[],
  selected: readonly number[],
  sentences: readonly SentenceMark[],
  ctx: {
    mediaDurationTicks: number;
    bySentence: ReadonlyMap<number, Removal[]>;
    trimLongPauses: boolean;
    silences: readonly TickRange[];
    pause: PauseFactory;
    sliceState: SentenceSliceState;
  },
): void {
  const speechStart = (s: RecognitionSegment) => s.words[0]?.startTick ?? s.startTick;
  const speechEnd = (s: RecognitionSegment) => s.words.at(-1)?.endTick ?? s.endTick;
  const midpoint = (a: number, b: number) => a + Math.floor((b - a) / 2);
  let previousGap: Removal | undefined;

  for (const [position, index] of selected.entries()) {
    const s = segments[index];
    const mark = sentences[index];
    if (!s || !mark) continue;
    if (s.endTick > ctx.mediaDurationTicks) throw new Error('所选口播语段超出素材时长');
    const previous = selected[position - 1] === index - 1 ? segments[index - 1] : undefined;
    const next = selected[position + 1] === index + 1 ? segments[index + 1] : undefined;
    const start = previous ? midpoint(speechEnd(previous), speechStart(s)) : s.startTick;
    const end = next ? midpoint(speechEnd(s), speechStart(next)) : s.endTick;
    const nextGap = next ? ctx.pause.make(speechEnd(s), speechStart(next)) : undefined;
    const cuts = collectSentenceCuts(s, {
      start,
      end,
      baseCuts: ctx.bySentence.get(index) ?? [],
      previousGap,
      nextGap,
      hasPrev: Boolean(previous),
      hasNext: Boolean(next),
      trimLongPauses: ctx.trimLongPauses,
      silences: ctx.silences,
      pause: ctx.pause,
    });
    previousGap = nextGap;
    mark.removedRanges = cuts;
    if (appendSentenceKeptSlices(s, { index, start, end, cuts }, ctx.sliceState)) mark.kept = true;
  }
}

function createInitialSentenceMarks(
  segments: readonly RecognitionSegment[],
  selectedSet: ReadonlySet<number>,
): SentenceMark[] {
  return segments.map((s, i) => ({
    segmentIndex: i,
    sourceRange: { startTick: s.startTick, endTick: s.endTick },
    text: s.text,
    selected: selectedSet.has(i),
    kept: false,
    removedRanges: selectedSet.has(i)
      ? []
      : [{ startTick: s.startTick, endTick: s.endTick, reason: 'unselected' }],
  }));
}

function createPauseTracker(
  options: TalkingHeadCutOptions,
  limits: { max: number; keep: number; sourceWindow: TickRange },
) {
  let removedPauseCount = 0;
  // 每个时间戳间隙只生成一个裁剪窗口，左右各留半口气。句间窗口随后分给相邻两句。
  const pause: PauseFactory = {
    max: limits.max,
    make: (start, end) => {
      if (options.trimLongPauses === false || end - start <= limits.max) return;
      const cut = {
        startTick: start + Math.floor(limits.keep / 2),
        endTick: end - Math.ceil(limits.keep / 2),
        reason: 'pause' as const,
      };
      if (
        cut.endTick > limits.sourceWindow.startTick &&
        cut.startTick < limits.sourceWindow.endTick
      ) {
        removedPauseCount++;
      }
      return cut;
    },
  };
  return { pause, count: () => removedPauseCount };
}

/** 纯预览分析，不分配作品 ID，不依赖磁盘。句级转写整句保留；空选择可用于面板预览。
 * 替换裁过的原片时，保留段与源窗口取交集，词戳和统计也限定在同一窗口。 */
export function analyzeTranscript(
  understanding: AssetUnderstanding,
  options: TalkingHeadCutOptions = {},
  window?: TickRange,
) {
  const { segments, selected, max, keep, mediaDurationTicks } = validateTranscriptOptions(
    understanding,
    options,
  );
  const sourceWindow: TickRange = {
    startTick: window?.startTick ?? 0,
    endTick: window?.endTick ?? mediaDurationTicks,
  };
  const originalDurationTicks = sourceWindow.endTick - sourceWindow.startTick;
  const sentences = createInitialSentenceMarks(segments, new Set(selected));
  const silences = understanding.audio.hasAudio ? understanding.audio.silences : [];
  const { bySentence, removedFillerCount, removedRepeatCount } = selectedSpeechRemovals(
    segments,
    options.removeFillers === false ? [] : selected,
    window,
  );
  const pauseTracker = createPauseTracker(options, { max, keep, sourceWindow });
  const sliceState: SentenceSliceState = {
    understanding,
    sourceWindow,
    allowPunchIn: options.jumpCutPunchIn !== false,
    keptSegments: [],
    editedDurationTicks: 0,
  };
  processSelectedSentences(segments, selected, sentences, {
    mediaDurationTicks,
    bySentence,
    trimLongPauses: options.trimLongPauses !== false,
    silences,
    pause: pauseTracker.pause,
    sliceState,
  });
  const selectedInWindow = window
    ? selected.filter((i) => {
        const sentence = segments[i];
        return (
          sentence &&
          sentence.startTick < sourceWindow.endTick &&
          sentence.endTick > sourceWindow.startTick
        );
      })
    : selected;
  return {
    sentences,
    keptSegments: sliceState.keptSegments,
    removedRanges: complementRemovedRanges(sliceState.keptSegments, sourceWindow),
    summary: {
      keptSegmentCount: sliceState.keptSegments.length,
      removedPauseCount: pauseTracker.count(),
      removedFillerCount,
      removedRepeatCount,
      punchInCount: sliceState.keptSegments.filter((s) => s.punchIn).length,
      originalDurationTicks,
      editedDurationTicks: sliceState.editedDurationTicks,
      savedDurationTicks: originalDurationTicks - sliceState.editedDurationTicks,
      wordLevelAvailable:
        selectedInWindow.length > 0 && selectedInWindow.every((i) => !!segments[i]?.words.length),
    },
  };
}

/** 供文字剪辑面板实时预览选句、删词区间与剪后时长；词时间仍相对素材起点。 */
export function analyzeTalkingHeadTranscript(
  understanding: AssetUnderstanding,
  options: TalkingHeadCutOptions = {},
) {
  const { summary, ...details } = analyzeTranscript(understanding, options);
  return { ...details, ...summary };
}
