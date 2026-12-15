import { z } from 'zod';
import {
  ASR_PROTOCOL_VERSION,
  RecognitionEngineSchema,
  RecognitionTranscriptSchema,
  TICKS_PER_SECOND,
  type NarrationWord,
  type PronunciationRule,
  type RecognitionSegment,
  type RecognitionTranscript,
  type RecognitionWord,
} from '@linetest/contracts';

const FORMAT_ERROR = '服务返回格式无法识别';
const PAUSE_TICKS = 0.8 * TICKS_PER_SECOND;
const MAX_SEGMENT_TICKS = 12 * TICKS_PER_SECOND;
const MAX_SEGMENT_HAN = 40;

interface AsrParseOptions {
  /** 转码后实测的 WAV 长度，缺省时才采用服务上报的音频长度。 */
  maxDurationTicks?: number;
  /** 仅脱敏语言和引擎名称/模型。句段和词是转写原文，可能恰好含有与凭据相同的数字。 */
  redact?: (text: string) => string;
}

const toolResultSchema = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.unknown().optional(),
  content: z.array(z.unknown()).optional(),
});
const textContentSchema = z.object({ type: z.literal('text'), text: z.string() });
const objectSchema = z.record(z.string(), z.unknown());
const timedEntrySchema = z.object({
  start: z.number(),
  end: z.number(),
  text: z.unknown().optional(),
  word: z.unknown().optional(),
  words: z.unknown().optional(),
});

function toTicks(seconds: unknown) {
  if (typeof seconds !== 'number') return undefined;
  const ticks = Math.round(seconds * TICKS_PER_SECOND);
  return Number.isSafeInteger(ticks) ? ticks : undefined;
}

type Range = { startTick: number; endTick: number };

/** 先按原起点排序，再将每项裁到上一个有效区间之后，完全被覆盖的项直接丢弃。 */
function cropRanges<T extends Range>(items: T[], start: number, end: number): T[] {
  let cursor = start;
  return items
    .sort((a, b) => a.startTick - b.startTick || a.endTick - b.endTick)
    .flatMap((item) => {
      const startTick = Math.max(cursor, item.startTick);
      const endTick = Math.min(end, item.endTick);
      if (endTick <= startTick) return [];
      cursor = endTick;
      return [{ ...item, startTick, endTick }];
    });
}

function readEntries(list: unknown, wordLevel: boolean) {
  if (!Array.isArray(list)) return [];
  return list.flatMap((raw: unknown) => {
    const parsed = timedEntrySchema.safeParse(raw);
    if (!parsed.success) return [];
    const { start, end, words, text, word } = parsed.data;
    const value = typeof text === 'string' ? text : wordLevel && word;
    const startTick = toTicks(start);
    const endTick = toTicks(end);
    if (
      typeof value !== 'string' ||
      !value.trim() ||
      startTick === undefined ||
      endTick === undefined ||
      startTick >= endTick
    )
      return [];
    return [{ text: value.trim(), startTick, endTick, ...(!wordLevel && { rawWords: words }) }];
  });
}

function measureSplitCandidate(group: readonly RecognitionWord[], start: number, end: number) {
  let han = 0;
  let longest = -1;
  let split = start;
  const middle = (start + end) / 2;
  for (let i = start; i < end; i++) {
    const word = group[i];
    if (!word) continue;
    han += word.text.match(/\p{Script=Han}/gu)?.length ?? 0;
    const prev = i > start ? group[i - 1] : undefined;
    if (!prev) continue;
    const pause = word.startTick - prev.endTick;
    if (pause > longest || (pause === longest && Math.abs(i - middle) < Math.abs(split - middle))) {
      longest = pause;
      split = i;
    }
  }
  return { han, split };
}

/** 长句按最长停顿拆开，等长时选最靠近中间的词界，仍相同则选前一个。单词不可再分。 */
function appendSegments(group: RecognitionWord[], segments: RecognitionSegment[]) {
  // 用索引栈代替递归，避免长录音没有任何标点时耗尽调用栈。
  const pending = [{ start: 0, end: group.length }];
  for (let span = pending.pop(); span; span = pending.pop()) {
    const { start, end } = span;
    const first = group[start];
    const last = group[end - 1];
    if (!first || !last) continue;
    const { han, split } = measureSplitCandidate(group, start, end);
    if (
      split > start &&
      (last.endTick - first.startTick > MAX_SEGMENT_TICKS || han > MAX_SEGMENT_HAN)
    ) {
      pending.push({ start: split, end }, { start, end: split });
      continue;
    }
    const words = group.slice(start, end);
    const text = words
      .map((w) => w.text)
      .join(' ')
      .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})| (?=[，。！？、；：,.!?;:])/gu, '');
    segments.push({ startTick: first.startTick, endTick: last.endTick, text, words });
  }
}

/** 优先按服务的句段归组，缺省时按句末标点及 0.8 秒以上停顿分句。仅保留原词和时间。 */
export function groupWordsIntoSegments(
  words: readonly (RecognitionWord & { segmentIndex?: number })[],
): RecognitionSegment[] {
  const segments: RecognitionSegment[] = [];
  let group: RecognitionWord[] = [];
  for (const [i, word] of words.entries()) {
    const previous = words[i - 1];
    if (
      previous &&
      (word.segmentIndex !== previous.segmentIndex ||
        (word.segmentIndex === undefined &&
          (word.startTick - previous.endTick >= PAUSE_TICKS ||
            /[。！？.!?;；]$/u.test(previous.text))))
    ) {
      appendSegments(group, segments);
      group = [];
    }
    const { text, startTick, endTick } = word;
    group.push({ text, startTick, endTick });
  }
  appendSegments(group, segments);
  return segments;
}

const srtTime = /^(\d+):([0-5]\d):([0-5]\d)[,.](\d{1,3})$/;
function srtSeconds(time: string | undefined) {
  const match = time && srtTime.exec(time);
  if (!match) return undefined;
  return (
    Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number('0.' + match[4])
  );
}

function srtCues(srt: unknown) {
  if (typeof srt !== 'string') return undefined;
  const cues = srt
    .trim()
    .split(/\r?\n[ \t]*\r?\n/)
    .flatMap((block) => {
      const lines = block.trim().split(/\r?\n/);
      const index = /^\d+$/.test(lines[0] ?? '') ? 1 : 0;
      const timing = /^(\S+)\s*-->\s*(\S+)(?:\s+.*)?$/.exec(lines[index]?.trim() ?? '');
      if (!timing) return [];
      return [
        {
          start: srtSeconds(timing[1]),
          end: srtSeconds(timing[2]),
          text: lines.slice(index + 1).join('\n'),
        },
      ];
    });
  return cues.length ? cues : undefined;
}

/** 只有协议原生的空 segments 可立即判为静音。其余空格式须等后续格式也查完。 */
function readSegments(payload: Record<string, unknown>, bound: number) {
  const formats = (['segments', 'words', 'sentences', 'subtitle_cues', 'srt'] as const).filter(
    (format) => payload[format] !== undefined,
  );
  let emptyFormats = 0;
  for (const format of formats) {
    const value = payload[format];
    const empty = Array.isArray(value) && value.length === 0;
    if (empty || (format === 'srt' && typeof value === 'string' && !value.trim())) {
      if (format === 'segments') return [];
      emptyFormats++;
      continue;
    }
    const entries = readEntries(format === 'srt' ? srtCues(value) : value, format === 'words');
    if (!entries.length) continue;
    const cropped = cropRanges(entries, 0, bound);
    if (!cropped.length) throw new Error(FORMAT_ERROR);
    if (format === 'words') return groupWordsIntoSegments(cropped);
    return cropped.map(({ text, startTick, endTick, rawWords }) => ({
      text,
      startTick,
      endTick,
      words:
        format === 'segments' ? cropRanges(readEntries(rawWords, true), startTick, endTick) : [],
    }));
  }
  return emptyFormats > 0 && emptyFormats === formats.length ? [] : undefined;
}

/** 按同一音频时长裁剪句段并写入结果，避免上报时长偏小导致有效语音被截断。 */
function readAsrPayload(
  payload: Record<string, unknown>,
  options: AsrParseOptions = {},
): RecognitionTranscript | undefined {
  if (payload.protocol !== undefined && payload.protocol !== ASR_PROTOCOL_VERSION)
    throw new Error(FORMAT_ERROR);
  const reported = toTicks(payload.duration_seconds);
  const bound =
    options.maxDurationTicks ?? (reported !== undefined && reported >= 0 ? reported : Infinity);
  const clean = options.redact ?? ((text: string) => text);
  const segments = readSegments(payload, bound);
  if (!segments) return undefined;
  const engine = RecognitionEngineSchema.safeParse(payload.engine);
  return RecognitionTranscriptSchema.parse({
    protocol: ASR_PROTOCOL_VERSION,
    ...(typeof payload.language === 'string' &&
      payload.language.trim() && { language: clean(payload.language.trim()) }),
    ...(engine.success && {
      engine: { name: clean(engine.data.name), model: clean(engine.data.model) },
    }),
    ...(Number.isFinite(bound) && { durationTicks: bound }),
    segments,
  });
}

/** 解码单个协议载荷；所有候选格式均不可识别时抛出中文错误。 */
export function parseAsrPayload(
  payload: Record<string, unknown>,
  options: AsrParseOptions = {},
): RecognitionTranscript {
  const transcript = readAsrPayload(payload, options);
  if (!transcript) throw new Error(FORMAT_ERROR);
  return transcript;
}

/** MCP 优先使用结构化结果，也接受第一项文本 JSON。服务报错时丢弃整个响应，正文可能含录音路径、语音内容或未知密钥。 */
export function parseAsrToolResult(
  raw: unknown,
  options: AsrParseOptions = {},
): RecognitionTranscript {
  const result = toolResultSchema.safeParse(raw);
  if (!result.success) throw new Error(FORMAT_ERROR);
  const { content, isError, structuredContent } = result.data;
  if (isError) throw new Error('语音识别服务返回错误');
  const text = content
    ?.map((item) => textContentSchema.safeParse(item))
    .find((item) => item.success)?.data.text;
  const structured = objectSchema.safeParse(structuredContent);
  if (structured.success) {
    const transcript = readAsrPayload(structured.data, options);
    if (transcript) return transcript;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text ?? '');
  } catch {
    throw new Error(FORMAT_ERROR);
  }
  const parsed = objectSchema.safeParse(payload);
  if (!parsed.success) throw new Error(FORMAT_ERROR);
  return parseAsrPayload(parsed.data, options);
}

/** 有词级时间就展开词，没有词级时间就用整句对齐；沿用插件词锚的顺序编号。 */
export function transcriptToNarrationWords(transcript: RecognitionTranscript): NarrationWord[] {
  return transcript.segments
    .flatMap((segment) =>
      segment.words.length
        ? segment.words
        : [{ text: segment.text, startTick: segment.startTick, endTick: segment.endTick }],
    )
    .map((word, index) => ({ ...word, id: 'asr-' + index }));
}

/** 只取当前作品词典的术语，按 Unicode 码点截断到 40 字，去重后最多 200 条。 */
export function extractAsrHotwords(rules?: readonly PronunciationRule[]): string[] {
  const words = new Set<string>();
  for (const { term } of rules ?? []) {
    const word = Array.from(term.trim()).slice(0, 40).join('').trim();
    if (word) words.add(word);
    if (words.size === 200) break;
  }
  return [...words];
}
