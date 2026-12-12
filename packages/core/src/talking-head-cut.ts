import {
  ClipSchema,
  normalizeTranscriptText,
  type AssetRecord,
  type AssetUnderstanding,
  type ClipPayload,
  type EffectSpec,
  type RecognitionSegment,
  type RecognitionWord,
  type TickRange,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import { resolveClipRanges } from './timeline-resolver.js';
import { planReplacementPlacement, replacementSource } from './talking-head-replacement.js';
export { talkingHeadReplacementBaseline } from './talking-head-replacement.js';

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

type Removal = TickRange & { reason: 'unselected' | 'pause' | 'filler' | 'repeat' };
/** T3 用源时间区间标记删词和停顿；保留词同样使用源时间，仅入轨时平移。 */
export interface TalkingHeadSegment {
  segmentIndex: number;
  sourceRange: TickRange;
  text: string;
  words: RecognitionWord[];
  punchIn: boolean;
}

const particles = new Set(['嗯', '啊', '呃', '哦', '唉']);
const hesitation = ['就是说', '然后呢', '那个'];
const breath = 7_200;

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
    const previous = words[i - 1];
    const next = words[i + 1];
    const before = !previous || word.startTick - previous.endTick >= breath;
    const after = !next || next.startTick - word.endTick >= breath;
    if (
      particles.has(tokens[i] ?? '') &&
      (before || after || sentenceStarts.has(word) || /[，。！？、,.!?]/u.test(word.text))
    ) {
      cuts.push({ startTick: word.startTick, endTick: word.endTick, reason: 'filler' });
      continue;
    }
    let length = 0;
    for (let n = 1; n <= 3 && i + n <= words.length; n++) {
      const last = words[i + n - 1];
      const following = words[i + n];
      const phrase = tokens.slice(i, i + n).join('');
      if (n > 1 && last && last.startTick - (words[i + n - 2]?.endTick ?? 0) >= breath) break;
      if (
        last &&
        hesitation.includes(phrase) &&
        (phrase !== '那个' ||
          before ||
          sentenceStarts.has(word) ||
          /[，。！？、,.!?]$/u.test(previous?.text ?? '')) &&
        (!following ||
          following.startTick - last.endTick >= breath ||
          /[，。！？、,.!?]$/u.test(last.text))
      ) {
        length = n;
        break;
      }
    }
    let reason: 'repeat' | 'filler' = 'filler';
    if (!length) {
      reason = 'repeat';
      for (let n = Math.min(6, Math.floor((words.length - i) / 2)); n > 0; n--) {
        const last = words[i + n - 1];
        const again = words[i + n];
        if (
          last &&
          again &&
          again.startTick - last.endTick <= 27_000 &&
          // 相连的单字也可能是“妈妈”“看看”等完整实词，只有明确停顿才按重复处理。
          (n > 1 ||
            !/^\p{Script=Han}$/u.test(tokens[i] ?? '') ||
            again.startTick - last.endTick >= breath) &&
          tokens.slice(i, i + n).every((token, j) => token && token === tokens[i + n + j])
        ) {
          length = n;
          break;
        }
      }
    }
    const last = words[i + length - 1];
    if (length && last) {
      cuts.push({ startTick: word.startTick, endTick: last.endTick, reason });
      i += length - 1;
    }
  }
  return cuts;
}

/** 连续且有词表的选句共享一次匹配，避免识别器恰在重复短语或“那个原理”中间分句。
 * 选句跳号和无词表句是边界，不能借用另一段录音的词或时间。 */
function selectedSpeechRemovals(
  segments: readonly RecognitionSegment[],
  selected: readonly number[],
  window?: TickRange,
) {
  const bySentence = new Map<number, Removal[]>();
  let removedFillerCount = 0,
    removedRepeatCount = 0;
  for (let start = 0; start < selected.length;) {
    let end = start;
    const group: { index: number; sentence: RecognitionSegment }[] = [];
    const words: RecognitionWord[] = [];
    const firstWords = new Set<RecognitionWord>();
    while (end < selected.length) {
      const index = selected[end],
        sentence = index === undefined ? undefined : segments[index];
      const first = sentence?.words[0];
      if (
        index === undefined ||
        !sentence ||
        !first ||
        (end > start && index !== Number(selected[end - 1]) + 1)
      )
        break;
      group.push({ index, sentence });
      firstWords.add(first);
      for (const word of sentence.words) words.push(word);
      end++;
    }
    const cuts = speechRemovals(words, firstWords);
    for (const cut of cuts) {
      if (window && (cut.endTick <= window.startTick || cut.startTick >= window.endTick)) continue;
      if (cut.reason === 'filler') removedFillerCount++;
      else removedRepeatCount++;
    }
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
    start = Math.max(start + 1, end);
  }
  return { bySentence, removedFillerCount, removedRepeatCount };
}

/** 当识别正文与词表只相差标点和空白，按原文偏移切字幕，保留英文空格、中文句读。 */
function subtitleOffsets(sentence: RecognitionSegment) {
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
function clippedText(
  sentence: RecognitionSegment,
  offsets: number[] | undefined,
  first: number,
  end: number,
) {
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

/** 纯预览分析，不分配作品 ID，不依赖磁盘。句级转写整句保留；空选择可用于面板预览。
 * 替换裁过的原片时，保留段与源窗口取交集，词戳和统计也限定在同一窗口。 */
function analyzeTranscript(
  understanding: AssetUnderstanding,
  options: TalkingHeadCutOptions = {},
  window?: TickRange,
) {
  if (understanding.transcript.status !== 'done')
    throw new Error('素材尚未完成转写，请先等待分析完成或配置语音识别');
  const { segments } = understanding.transcript.result;
  const selected = [...new Set(options.selectedSegmentIndices ?? segments.map((_, i) => i))];
  if (selected.some((i) => !Number.isInteger(i) || i < 0 || i >= segments.length))
    throw new Error('所选转写句序号超出范围');
  const max = options.maxPauseTicks ?? 27_000;
  const keep = options.keepPauseTicks ?? Math.min(7_200, max);
  if (!Number.isSafeInteger(max) || !Number.isSafeInteger(keep) || keep < 0 || max < keep)
    throw new Error('气口保留和裁剪阈值须为非负整数刻度，保留时长不能大于阈值');
  const mediaDurationTicks =
    understanding.durationTicks ??
    understanding.shots.at(-1)?.endTick ??
    understanding.transcript.result.durationTicks ??
    segments.at(-1)?.endTick ??
    0;
  const sourceEnd = window?.endTick ?? mediaDurationTicks;
  const sourceStart = window?.startTick ?? 0;
  const originalDurationTicks = sourceEnd - sourceStart;
  const selectedSet = new Set(selected);
  const sentences = segments.map((s, i) => ({
    segmentIndex: i,
    sourceRange: { startTick: s.startTick, endTick: s.endTick },
    text: s.text,
    selected: selectedSet.has(i),
    kept: false,
    removedRanges: selectedSet.has(i)
      ? ([] as Removal[])
      : [{ startTick: s.startTick, endTick: s.endTick, reason: 'unselected' } satisfies Removal],
  }));
  const keptSegments: TalkingHeadSegment[] = [];
  const silences = understanding.audio.hasAudio ? understanding.audio.silences : [];
  let removedPauseCount = 0;
  const { bySentence, removedFillerCount, removedRepeatCount } = selectedSpeechRemovals(
    segments,
    options.removeFillers === false ? [] : selected,
    window,
  );
  let editedDurationTicks = 0;
  // 每个时间戳间隙只生成一个裁剪窗口，左右各留半口气。句间窗口随后分给相邻两句。
  function pause(start: number, end: number): Removal | undefined {
    if (options.trimLongPauses === false || end - start <= max) return;
    const cut = {
      startTick: start + Math.floor(keep / 2),
      endTick: end - Math.ceil(keep / 2),
      reason: 'pause' as const,
    };
    if (cut.endTick > sourceStart && cut.startTick < sourceEnd) removedPauseCount++;
    return cut;
  }
  const speechStart = (s: RecognitionSegment) => s.words[0]?.startTick ?? s.startTick;
  const speechEnd = (s: RecognitionSegment) => s.words.at(-1)?.endTick ?? s.endTick;
  const midpoint = (a: number, b: number) => a + Math.floor((b - a) / 2);
  let previousGap: Removal | undefined;
  for (const [position, index] of selected.entries()) {
    const s = segments[index];
    const mark = sentences[index];
    if (!s || !mark) continue;
    if (s.endTick > mediaDurationTicks) throw new Error('所选口播语段超出素材时长');
    const previous = selected[position - 1] === index - 1 ? segments[index - 1] : undefined;
    const next = selected[position + 1] === index + 1 ? segments[index + 1] : undefined;
    const start = previous ? midpoint(speechEnd(previous), speechStart(s)) : s.startTick;
    const end = next ? midpoint(speechEnd(s), speechStart(next)) : s.endTick;
    const cuts = (bySentence.get(index) ?? []).map((c) => ({
      ...c,
      startTick: Math.max(start, c.startTick),
      endTick: Math.min(end, c.endTick),
    }));
    for (let j = 1; j < s.words.length; j++) {
      const left = s.words[j - 1],
        right = s.words[j];
      if (left && right) {
        const cut = pause(left.endTick, right.startTick);
        if (cut) cuts.push(cut);
      }
    }
    // 句首尾的 ASR 留白只有在音频分析也判为静音时才裁；句级转写内部绝不猜词位。
    const firstWord = s.words[0],
      lastWord = s.words.at(-1);
    if (firstWord && lastWord && options.trimLongPauses !== false) {
      for (const [a, b] of [
        [s.startTick, firstWord.startTick],
        [lastWord.endTick, s.endTick],
      ] as const) {
        if (b - a <= max || (a === s.startTick && previous) || (b === s.endTick && next)) continue;
        for (const silence of silences) {
          if (silence.startTick >= b) break;
          const cut = pause(Math.max(a, silence.startTick), Math.min(b, silence.endTick));
          if (cut) cuts.push(cut);
        }
      }
    }
    if (previousGap && previousGap.endTick > start) cuts.push({ ...previousGap, startTick: start });
    previousGap = next ? pause(speechEnd(s), speechStart(next)) : undefined;
    if (previousGap && previousGap.startTick < end) cuts.push({ ...previousGap, endTick: end });
    cuts.sort((a, b) => a.startTick - b.startTick);
    mark.removedRanges = cuts;
    const offsets = subtitleOffsets(s);
    let from = start,
      wordIndex = 0;
    const append = (to: number) => {
      if (to <= from) return;
      while (wordIndex < s.words.length && (s.words[wordIndex]?.startTick ?? Infinity) < from)
        wordIndex++;
      let first = wordIndex;
      while (wordIndex < s.words.length && (s.words[wordIndex]?.endTick ?? Infinity) <= to)
        wordIndex++;
      if (s.words.length && first === wordIndex) return;
      const left = Math.max(from, sourceStart);
      const right = Math.min(to, sourceEnd);
      if (left >= right) return;
      let last = wordIndex;
      while (first < last && (s.words[first]?.startTick ?? left) < left) first++;
      while (last > first && (s.words[last - 1]?.endTick ?? right) > right) last--;
      const prior = keptSegments.at(-1);
      const shot =
        prior &&
        understanding.shots.find(
          (shot) =>
            shot.startTick < prior.sourceRange.endTick && prior.sourceRange.endTick <= shot.endTick,
        );
      const punchIn =
        options.jumpCutPunchIn !== false &&
        !!prior &&
        !prior.punchIn &&
        left > prior.sourceRange.endTick &&
        !!shot &&
        left < shot.endTick;
      keptSegments.push({
        segmentIndex: index,
        sourceRange: { startTick: left, endTick: right },
        text: s.words.length && first === last ? '' : clippedText(s, offsets, first, last),
        words: s.words.slice(first, last),
        punchIn,
      });
      mark.kept = true;
      editedDurationTicks += right - left;
    };
    for (const cut of cuts) {
      append(cut.startTick);
      from = Math.max(from, cut.endTick);
    }
    append(end);
  }
  // 全片省去的区间取实际保留窗口的补集，也涵盖选句外的片头、片尾及无词的残余空白。
  const removedRanges: TickRange[] = [];
  let cursor = sourceStart;
  for (const { sourceRange } of keptSegments.toSorted(
    (a, b) => a.sourceRange.startTick - b.sourceRange.startTick,
  )) {
    if (sourceRange.startTick > cursor)
      removedRanges.push({ startTick: cursor, endTick: sourceRange.startTick });
    cursor = sourceRange.endTick;
  }
  if (cursor < sourceEnd) removedRanges.push({ startTick: cursor, endTick: sourceEnd });
  const selectedInWindow = window
    ? selected.filter((i) => {
        const sentence = segments[i];
        return sentence && sentence.startTick < sourceEnd && sentence.endTick > sourceStart;
      })
    : selected;
  return {
    sentences,
    keptSegments,
    removedRanges,
    summary: {
      keptSegmentCount: keptSegments.length,
      removedPauseCount,
      removedFillerCount,
      removedRepeatCount,
      punchInCount: keptSegments.filter((s) => s.punchIn).length,
      originalDurationTicks,
      editedDurationTicks,
      savedDurationTicks: originalDurationTicks - editedDurationTicks,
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

/** 调用方传入 ID 分配器；同样的输入与 ID 序列生成完全相同的时间轴。 */
export type TalkingHeadCutParams = {
  videoAsset: AssetRecord;
  understanding: AssetUnderstanding;
  options?: TalkingHeadCutOptions;
  idFactory: () => string;
} & (
  | { registerVoiceAsset: true; voiceAsset: AssetRecord }
  | {
      registerVoiceAsset?: false;
      voiceAsset: Pick<AssetRecord, 'id' | 'durationTicks'> & Partial<Pick<AssetRecord, 'kind'>>;
    }
);

/** 先验证音画共同空位，再组装等长的主画与旁白；新声轨和可选登记均在同一批命令中。 */
export function planTalkingHeadCut(work: WorkDocument, params: TalkingHeadCutParams) {
  const { videoAsset, voiceAsset, understanding, options = {}, idFactory } = params;
  if (
    videoAsset.kind !== 'video' ||
    (voiceAsset.kind !== undefined && voiceAsset.kind !== 'audio') ||
    understanding.kind !== 'video' ||
    understanding.sha256 !== videoAsset.sha256
  )
    throw new Error('口播精剪需要同一视频的转写和对应原声音频');
  if (options.replaceClipId !== undefined && options.startTick !== undefined)
    throw new Error('替换原片时不能再指定 startTick');
  const scale = options.punchInScale ?? 1.08;
  if (!Number.isFinite(scale) || scale < 1.03 || scale > 1.2)
    throw new Error('跳剪推近比例须在 1.03 至 1.20 之间');
  const track = (kind: 'main' | 'voice', id?: string) =>
    work.tracks.find((t) => t.kind === kind && (id === undefined || t.id === id));
  const main = track('main', options.mainTrackId),
    voice = track('voice', options.voiceTrackId);
  if (!main || (options.voiceTrackId !== undefined && !voice))
    throw new Error('未找到指定的主画面轨或人声轨');
  const resolved = resolveClipRanges(work);
  const source =
    options.replaceClipId === undefined
      ? undefined
      : replacementSource(main, options.replaceClipId, videoAsset.id, resolved);
  const { keptSegments, summary: stats } = analyzeTranscript(
    understanding,
    options,
    source?.payload.sourceRange,
  );
  if (!keptSegments.length) throw new Error('没有可保留的口播语段，请调整选句或去词选项');
  const replacement =
    source && planReplacementPlacement(work, source, resolved, stats.editedDurationTicks);
  const ranges = replacement?.ranges ?? resolved.ranges;
  const occupied = [...main.clips, ...(voice?.clips ?? [])].flatMap((clip) => {
    const range = ranges.get(clip.id);
    return range ? [{ clip, range }] : [];
  });
  let startTick =
    source?.range.startTick ??
    options.startTick ??
    occupied.reduce((end, c) => Math.max(end, c.range.endTick), 0);
  const endTick = startTick + stats.editedDurationTicks;
  if (!Number.isSafeInteger(startTick) || startTick < 0 || !Number.isSafeInteger(endTick))
    throw new Error('口播落点超出时间轴范围');
  for (const { clip, range } of occupied) {
    if (range.startTick < endTick && startTick < range.endTick)
      throw new Error(
        clip.locks.locked || clip.locks.elementIds.length
          ? '口播落点与定稿锁定片段冲突：' + clip.title
          : '主画面轨或人声轨的目标区间已占用',
      );
  }
  const commands: WorkCommand[] = replacement?.commands ?? [];
  const voiceTrackId = voice?.id ?? idFactory();
  if (params.registerVoiceAsset)
    commands.push({ type: 'register_asset', asset: params.voiceAsset });
  if (!voice)
    commands.push({ type: 'add_track', track: { id: voiceTrackId, title: '人声', kind: 'voice' } });
  if (options.subtitleStyle !== undefined)
    commands.push({
      type: 'set_visual_theme',
      visualTheme: { ...work.visualTheme, subtitleStyle: options.subtitleStyle },
    });
  const createdMainClipIds: string[] = [],
    createdVoiceClipIds: string[] = [];
  for (const { sourceRange, text, words, punchIn } of keptSegments) {
    if (
      sourceRange.endTick >
      Math.min(videoAsset.durationTicks ?? Infinity, voiceAsset.durationTicks ?? Infinity)
    )
      throw new Error('所选口播语段超出视频或原声音频时长');
    const duration = sourceRange.endTick - sourceRange.startTick;
    const range = { startTick, endTick: startTick + duration };
    const add = (trackId: string, payload: ClipPayload, effects: EffectSpec[] = []) => {
      const id = idFactory(),
        takeId = idFactory();
      commands.push({
        type: 'add_clip',
        trackId,
        clip: ClipSchema.parse({
          id,
          title: text,
          range,
          effects,
          activeTakeId: takeId,
          takes: [{ id: takeId, label: '原声精剪', payload }],
        }),
      });
      return id;
    };
    createdMainClipIds.push(
      add(
        main.id,
        { kind: 'media', stream: 'visual', assetId: videoAsset.id, sourceRange },
        punchIn
          ? [
              {
                kind: 'zoom',
                id: idFactory(),
                range: { startTick: 0, endTick: duration },
                region: { x: 0.25, y: 0.12, width: 0.5, height: 0.5 },
                scale,
                enterFraction: 0,
                exitFraction: 0,
              },
            ]
          : [],
      ),
    );
    createdVoiceClipIds.push(
      add(voiceTrackId, {
        kind: 'narration',
        text,
        assetId: voiceAsset.id,
        sourceRange,
        words: words.map((w) => ({
          id: idFactory(),
          text: w.text,
          startTick: w.startTick - sourceRange.startTick,
          endTick: w.endTick - sourceRange.startTick,
        })),
      }),
    );
    startTick = range.endTick;
  }
  return {
    commands,
    summary: { ...stats, createdMainClipIds, createdVoiceClipIds, ...replacement?.summary },
  };
}
