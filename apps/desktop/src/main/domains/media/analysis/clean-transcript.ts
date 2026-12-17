import {
  normalizeTranscriptText,
  type AssetUnderstanding,
  type CleanTranscriptSegment,
  type RecognitionSegment,
  type RecognitionWord,
  type SilenceRange,
} from '@linetest/contracts';

const MAX_PAUSE = 27_000;
const BREATH = 9_000;
const FILLER = /^(?:[呃啊嗯额哦唉]+|u+m+|u+h+|e+r+m*|h+m+)$/u;

function isDiscarded(word: RecognitionWord, next?: RecognitionWord) {
  const text = normalizeTranscriptText(word.text);
  if (FILLER.test(text)) return true;
  // 口误保留第二遍。跨长停顿的重复可能是刻意强调。
  return Boolean(
    next &&
    next.startTick - word.endTick <= MAX_PAUSE &&
    text.length > 0 &&
    text.length <= 6 &&
    text === normalizeTranscriptText(next.text),
  );
}

/** 只有整句时间戳时只裁已检测出的两端静音，不猜测句内文字位置。 */
function trimSilence(segment: CleanTranscriptSegment, silences: readonly SilenceRange[]) {
  let { startTick, endTick } = segment;
  for (const silence of silences) {
    const left = Math.max(startTick, silence.startTick);
    const right = Math.min(endTick, silence.endTick);
    if (right - left <= MAX_PAUSE) continue;
    if (left === startTick && right === endTick) return;
    if (left === startTick) startTick = right - BREATH;
    if (right === endTick) endTick = left + BREATH;
  }
  return { startTick, endTick, text: segment.text };
}

function joinWords(words: RecognitionWord[]) {
  return words
    .map((w, i) => {
      const space = /[a-z0-9]$/iu.test(words[i - 1]?.text ?? '') && /^[a-z0-9]/iu.test(w.text);
      return (space ? ' ' : '') + w.text;
    })
    .join('');
}

function splitSentence(segment: RecognitionSegment, next: RecognitionWord | undefined) {
  const { words, text } = segment;
  const kept: CleanTranscriptSegment[] = [];
  let group: RecognitionWord[] = [];
  function flush(boundary: number) {
    const first = group[0],
      last = group.at(-1);
    if (!first || !last) return;
    // 从不跨过被删词，长气口只留约 0.15 秒尾音。
    const endTick = boundary - last.endTick > MAX_PAUSE ? last.endTick + BREATH : boundary;
    const startTick =
      first === words[0] && first.startTick - segment.startTick <= MAX_PAUSE
        ? segment.startTick
        : first.startTick;
    kept.push({
      startTick,
      endTick,
      text: group.length === words.length ? text : joinWords(group),
    });
    group = [];
  }
  for (const [i, word] of words.entries()) {
    const discard = isDiscarded(word, words[i + 1] ?? next);
    if (discard || word.startTick - (group.at(-1)?.endTick ?? word.startTick) > MAX_PAUSE) {
      flush(word.startTick);
    }
    if (!discard) group.push(word);
  }
  flush(segment.endTick);
  return kept;
}

function wholeSentence(segment: RecognitionSegment, next?: RecognitionWord) {
  return isDiscarded(segment, next) ? [] : [segment];
}

/** 只派生推荐区间。源转写和词戳供后续精剪，不能因自动清理而丢失。 */
export function withCleanSegments(result: AssetUnderstanding): AssetUnderstanding {
  if (result.transcript.status !== 'done') return result;
  const { segments } = result.transcript.result;
  const silences = result.audio.hasAudio ? result.audio.silences : [];
  const cleanSegments: CleanTranscriptSegment[] = [];
  let cursor = 0;
  for (const [i, segment] of segments.entries()) {
    const following = segments[i + 1];
    const next = following?.words[0] ?? following;
    const pieces = segment.words.length
      ? splitSentence(segment, next)
      : wholeSentence(segment, next);
    for (const piece of pieces) {
      while ((silences[cursor]?.endTick ?? Infinity) <= piece.startTick) cursor++;
      let end = cursor;
      while ((silences[end]?.startTick ?? Infinity) < piece.endTick) end++;
      const trimmed = trimSilence(piece, silences.slice(cursor, end));
      if (trimmed) cleanSegments.push(trimmed);
    }
  }
  // 视频画面可能早于音轨结束。不能让越界的推荐句段阻止原始转写发布。
  return {
    ...result,
    cleanSegments: cleanSegments.filter((s) => s.endTick <= (result.durationTicks ?? Infinity)),
  };
}
