import { expect, it } from 'vitest';
import {
  TICKS_PER_SECOND,
  type AssetUnderstanding,
  type RecognitionSegment,
} from '@linetest/contracts';
import { withCleanSegments } from '../analysis/clean-transcript.js';

function clean(segments: RecognitionSegment[], durationTicks?: number) {
  const source = structuredClone(segments);
  const input: AssetUnderstanding = {
    kind: 'video',
    analyzerRevision: 2,
    sha256: 'a'.repeat(64),
    shots: [],
    keyframes: [],
    analyzedAt: '2026-01-01T00:00:00Z',
    audio: {
      hasAudio: true,
      silences: [],
      integratedLoudnessLufs: -20,
      loudnessRangeLu: 2,
      truePeakDbtp: -2,
    },
    transcript: { status: 'done', result: { protocol: 'linetest-asr/1', segments } },
    ...(durationTicks && { durationTicks }),
  };
  const result = withCleanSegments(input);
  expect(segments).toEqual(source);
  expect(result.transcript).toBe(input.transcript);
  return result.cleanSegments;
}

function line(text: string, startTick: number): RecognitionSegment {
  return { text, startTick, endTick: startTick + TICKS_PER_SECOND, words: [] };
}

it.each([
  ['今天我们…', '今天，我们一起来试试这个新功能。'],
  ['这次我想演示一下', '这次我想演示怎样用手机拍出好看的照片。'],
  ['今天就带你看看这个小工具', '今天先带你看看这个小工具'],
  ['Hello, World!', 'HELLO WORLD。'],
])('六秒边界保留重录的后一句，剔除「%s」', (first, next) => {
  const second = line(next, 7 * TICKS_PER_SECOND);
  expect(clean([line(first, 0), second])).toEqual([
    { text: next, startTick: second.startTick, endTick: second.endTick },
  ]);
});

it('跳过被过滤的语气词，连续重启三遍只推荐最后一遍，保留逐词原稿', () => {
  const first = line('嗯今天我们', 0);
  first.words = [
    { startTick: 0, endTick: 6000, text: '嗯' },
    { startTick: 6000, endTick: 60_000, text: '今天我们' },
  ];
  const last = line('今天我们一起来看这段视频', 240_000);
  expect(clean([first, line('啊', 70_000), line('今天我们一起', 150_000), last])).toEqual([
    { text: last.text, startTick: last.startTick, endTick: last.endTick },
  ]);
});

it.each([
  ['对的', '对的', 60_000],
  ['太棒了！', '太棒了，继续。', 100_000],
  ['我们今天要讲的第一件事', '我们今天要讲的', 90_000],
  ['这段话要再强调一遍', '这段话要再强调一遍', 420_001],
  ['春天春天春天春天春天', '春天春天秋天秋天秋天', 90_000],
])('保留短句、缩短的后句、长间隔或重合不足的「%s」', (first, next, at) => {
  expect(clean([line(first, 0), line(next, at)])?.map((segment) => segment.text)).toEqual([
    first,
    next,
  ]);
});

it('越过原片尾部的后句不能淘汰前一句', () => {
  const text = '先听一遍完整的原声';
  expect(clean([line(text, 0), line(text, 120_000)], 150_000)).toEqual([
    { text, startTick: 0, endTick: 60_000 },
  ]);
});
