import {
  TICKS_PER_SECOND,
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

function cleanSentence(segment: RecognitionSegment, following?: RecognitionSegment) {
  // 短感叹可独立成句，不能把整句当成下一句开头的重复词。句内去重照常执行。
  const standalone =
    segment.words.length <= 1 && Array.from(normalizeTranscriptText(segment.text)).length < 4;
  const next = standalone ? undefined : (following?.words[0] ?? following);
  if (segment.words.length) return splitSentence(segment, next);
  return isDiscarded(segment, next) ? [] : [segment];
}

/** Dice 按相邻字符对的出现次数配对，避免反复出现的同一词把相似度抬高。 */
function bigramDice(left: string[], right: string[]) {
  const counts = new Map<string, number>();
  for (let i = 1; i < left.length; i++) {
    const pair = left.slice(i - 1, i + 1).join('');
    counts.set(pair, (counts.get(pair) ?? 0) + 1);
  }
  let matches = 0;
  for (let i = 1; i < right.length; i++) {
    const pair = right.slice(i - 1, i + 1).join('');
    const remaining = counts.get(pair);
    if (!remaining) continue;
    counts.set(pair, remaining - 1);
    matches++;
  }
  return (2 * matches) / (left.length + right.length - 2);
}

function isRetake(prev: CleanTranscriptSegment, next?: CleanTranscriptSegment) {
  if (!next || next.startTick - prev.endTick > 6 * TICKS_PER_SECOND) return false;
  const left = Array.from(normalizeTranscriptText(prev.text));
  if (left.length < 4) return false;
  const right = Array.from(normalizeTranscriptText(next.text));
  if (right.length >= left.length + 2) {
    let prefix = 0;
    while (prefix < left.length && left[prefix] === right[prefix]) prefix++;
    if (prefix >= 4 && prefix >= left.length * 0.75) return true;
  }
  return left.length >= 5 && right.length >= left.length * 0.9 && bigramDice(left, right) >= 0.72;
}

/** 只派生推荐区间。源转写和词戳供后续精剪，不能因自动清理而丢失。 */
export function withCleanSegments(result: AssetUnderstanding): AssetUnderstanding {
  if (result.transcript.status !== 'done') return result;
  const { segments } = result.transcript.result;
  const silences = result.audio.hasAudio ? result.audio.silences : [];
  const cleanSegments: CleanTranscriptSegment[] = [];
  let cursor = 0;
  for (const [i, segment] of segments.entries()) {
    const pieces = cleanSentence(segment, segments[i + 1]);
    for (const piece of pieces) {
      while ((silences[cursor]?.endTick ?? Infinity) <= piece.startTick) cursor++;
      let end = cursor;
      while ((silences[end]?.startTick ?? Infinity) < piece.endTick) end++;
      const trimmed = trimSilence(piece, silences.slice(cursor, end));
      if (trimmed) cleanSegments.push(trimmed);
    }
  }
  // 视频画面可能早于音轨结束。不能让越界的推荐句段阻止原始转写发布。
  const valid = cleanSegments.filter((s) => s.endTick <= (result.durationTicks ?? Infinity));
  // 在同一份有效句段上比较相邻两句，连续重录时前几遍依次淘汰。
  return { ...result, cleanSegments: valid.filter((s, i) => !isRetake(s, valid[i + 1])) };
}
