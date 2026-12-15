import { describe, expect, it } from 'vitest';
import {
  extractAsrHotwords,
  groupWordsIntoSegments,
  parseAsrPayload,
  parseAsrToolResult,
  transcriptToNarrationWords,
} from '../recognition/asr-protocol.js';

describe('ASR 协议宽容解析（linetest-asr/1）', () => {
  it('解析第 1 优先级 segments（structuredContent 与 content[0].text JSON 两种承载）', () => {
    const payload = {
      protocol: 'linetest-asr/1',
      language: 'zh',
      duration_seconds: 6.5,
      engine: { name: 'sherpa-onnx', model: 'paraformer-zh' },
      segments: [
        {
          start: 0.2,
          end: 1.5,
          text: '大家好',
          words: [
            { text: '大', start: 0.2, end: 0.5 },
            { text: '家', start: 0.5, end: 0.9 },
            { text: '好', start: 0.9, end: 1.5 },
          ],
        },
        {
          start: 2.0,
          end: 3.5,
          text: '无词级句段',
        },
      ],
    };

    const fromStructured = parseAsrToolResult({ structuredContent: payload });
    const fromText = parseAsrToolResult({
      content: [{ type: 'text', text: JSON.stringify(payload) }],
    });

    expect(fromStructured).toEqual(fromText);
    expect(fromStructured).toEqual({
      protocol: 'linetest-asr/1',
      language: 'zh',
      durationTicks: 390_000,
      engine: { name: 'sherpa-onnx', model: 'paraformer-zh' },
      segments: [
        {
          startTick: 12_000,
          endTick: 90_000,
          text: '大家好',
          words: [
            { text: '大', startTick: 12_000, endTick: 30_000 },
            { text: '家', startTick: 30_000, endTick: 54_000 },
            { text: '好', startTick: 54_000, endTick: 90_000 },
          ],
        },
        {
          startTick: 120_000,
          endTick: 210_000,
          text: '无词级句段',
          words: [],
        },
      ],
    });
  });

  it('结构化载荷没有可用格式时读取第一段文本 JSON', () => {
    const parsed = parseAsrToolResult({
      structuredContent: { result: 'ok' },
      content: [
        { type: 'image' },
        { type: 'text', text: JSON.stringify({ segments: [{ start: 0, end: 1, text: '口播' }] }) },
      ],
    });
    expect(parsed.segments).toEqual([{ text: '口播', startTick: 0, endTick: 60_000, words: [] }]);
  });

  it('解析第 2 优先级顶层 words，按标点与停顿自动切句', () => {
    const result = parseAsrToolResult({
      structuredContent: {
        words: [
          { text: '你', start: 0.0, end: 0.2 },
          { text: '好。', start: 0.2, end: 0.5 },
          { text: 'hello', start: 0.6, end: 0.9 },
          { text: 'world', start: 0.95, end: 1.2 },
          // 停顿超过 0.8s 自动分句
          { text: '再见', start: 2.2, end: 2.6 },
        ],
      },
    });
    expect(result.segments).toEqual([
      {
        startTick: 0,
        endTick: 30_000,
        text: '你好。',
        words: [
          { text: '你', startTick: 0, endTick: 12_000 },
          { text: '好。', startTick: 12_000, endTick: 30_000 },
        ],
      },
      {
        startTick: 36_000,
        endTick: 72_000,
        text: 'hello world',
        words: [
          { text: 'hello', startTick: 36_000, endTick: 54_000 },
          { text: 'world', startTick: 57_000, endTick: 72_000 },
        ],
      },
      {
        startTick: 132_000,
        endTick: 156_000,
        text: '再见',
        words: [{ text: '再见', startTick: 132_000, endTick: 156_000 }],
      },
    ]);
  });

  it('只有连续 80 秒无标点的词时，长句按最长停顿切开并保留全部词与时间', () => {
    const words = Array.from({ length: 160 }, (_, i) => ({
      text: '字',
      start: i / 2,
      end: (i + 1) / 2 - (i === 12 ? 0.32 : 0),
    }));
    const { segments } = parseAsrToolResult({ structuredContent: { words } });
    expect(segments[0]?.words).toHaveLength(13);
    expect(segments.every((s) => s.endTick - s.startTick <= 12 * 60_000)).toBe(true);
    expect(segments.flatMap((s) => s.words)).toEqual(
      words.map(({ text, start, end }) => ({
        text,
        startTick: Math.round(start * 60_000),
        endTick: Math.round(end * 60_000),
      })),
    );
    expect(parseAsrPayload({ words }).segments).toEqual(segments);
  });

  it('快速口播按汉字数而非词数切分，同样长的停顿取居中位置，不拆单个词', () => {
    const words = Array.from({ length: 32 }, (_, i) => ({
      text: '大家好',
      startTick: i * 6000,
      endTick: (i + 1) * 6000,
    }));
    const segments = groupWordsIntoSegments(words);
    expect(segments.map((s) => s.text.length)).toEqual([24, 24, 24, 24]);
    expect(segments.flatMap((s) => s.words)).toEqual(words);
  });

  it('解析第 3 优先级 sentences 与 subtitle_cues（句级，words 为空）', () => {
    const fromSentences = parseAsrPayload({
      sentences: [
        { text: '第一句', start: 0.5, end: 1.5 },
        { text: '第二句', start: 2.0, end: 3.0 },
      ],
    });
    expect(fromSentences.segments).toEqual([
      { startTick: 30_000, endTick: 90_000, text: '第一句', words: [] },
      { startTick: 120_000, endTick: 180_000, text: '第二句', words: [] },
    ]);

    const fromCues = parseAsrPayload({
      subtitle_cues: [{ text: '字幕条目', start: 1.0, end: 2.5 }],
    });
    expect(fromCues.segments).toEqual([
      { startTick: 60_000, endTick: 150_000, text: '字幕条目', words: [] },
    ]);
  });

  it('解析第 4 优先级 srt 字符串为句级结果', () => {
    const srt = [
      '1',
      '00:00:00,500 --> 00:00:02,000',
      '第一行',
      '',
      '2',
      '00:00:02.50 --> 00:01:03.125',
      '第二行上',
      '第二行下',
    ].join('\n');
    const result = parseAsrToolResult({
      content: [{ type: 'text', text: JSON.stringify({ srt }) }],
    });
    expect(result.segments).toEqual([
      { startTick: 30_000, endTick: 120_000, text: '第一行', words: [] },
      { startTick: 150_000, endTick: 3_787_500, text: '第二行上\n第二行下', words: [] },
    ]);
  });

  it('严格按 segments → words → sentences/subtitle_cues → srt 优先级命中即停止', () => {
    const pickSegments = parseAsrPayload({
      segments: [{ start: 0, end: 1, text: '来自 segments' }],
      words: [{ text: '来自 words', start: 0, end: 1 }],
      sentences: [{ start: 0, end: 1, text: '来自 sentences' }],
      srt: '1\n00:00:00,000 --> 00:00:01,000\n来自 srt',
    });
    expect(pickSegments.segments[0]?.text).toBe('来自 segments');

    const pickWords = parseAsrPayload({
      words: [{ text: '来自words', start: 0, end: 1 }],
      sentences: [{ start: 0, end: 1, text: '来自 sentences' }],
      srt: '1\n00:00:00,000 --> 00:00:01,000\n来自 srt',
    });
    expect(pickWords.segments[0]?.text).toBe('来自words');

    const pickSentences = parseAsrPayload({
      sentences: [{ start: 0, end: 1, text: '来自 sentences' }],
      srt: '1\n00:00:00,000 --> 00:00:01,000\n来自 srt',
    });
    expect(pickSentences.segments[0]?.text).toBe('来自 sentences');
  });

  it('空 segments 返回空结果，不报错也不伪造转写', () => {
    const result = parseAsrToolResult({
      structuredContent: {
        protocol: 'linetest-asr/1',
        duration_seconds: 5,
        segments: [],
      },
    });
    expect(result).toEqual({
      protocol: 'linetest-asr/1',
      durationTicks: 300_000,
      segments: [],
    });
  });

  it('空词表和空字幕列表继续回退，直到找到句子或 SRT', () => {
    const cue = { start: 0, end: 1, text: '你好' };
    const expected = [{ startTick: 0, endTick: 60_000, text: '你好', words: [] }];
    expect(parseAsrPayload({ words: [], sentences: [cue] }).segments).toEqual(expected);
    expect(parseAsrPayload({ sentences: [], subtitle_cues: [cue] }).segments).toEqual(expected);
    expect(
      parseAsrPayload({ sentences: [], srt: '1\n00:00:00,000 --> 00:00:01,000\n你好' }).segments,
    ).toEqual(expected);
  });

  it('已有的候选格式全部为空才返回空结果，缺少格式或格式损坏时报错', () => {
    expect(
      parseAsrPayload({ words: [], sentences: [], subtitle_cues: [], srt: [] }).segments,
    ).toEqual([]);
    expect(
      parseAsrPayload({ words: [], sentences: [], subtitle_cues: [], srt: '' }).segments,
    ).toEqual([]);
    expect(parseAsrPayload({ sentences: [] }).segments).toEqual([]);
    expect(() => parseAsrPayload({})).toThrow('服务返回格式无法识别');
    expect(() => parseAsrPayload({ words: [], srt: '损坏的字幕' })).toThrow('服务返回格式无法识别');
  });

  it('修正乱序、重叠、负起点、超总时长和非法条目（含句段内词级修正）', () => {
    const result = parseAsrPayload({
      duration_seconds: 5.0,
      segments: [
        // 乱序靠后，且结尾超过总时长 5.0s
        {
          start: 3.0,
          end: 6.0,
          text: '后段',
          words: [
            // 词乱序、越界、重叠与反向
            { text: '二', start: 4.0, end: 5.8 },
            { text: '一', start: 2.5, end: 4.2 },
            { text: '越界丢弃', start: 5.5, end: 6.0 },
            { text: '反向丢弃', start: 4.5, end: 4.0 },
          ],
        },
        // 负起点裁剪到 0
        { start: -0.5, end: 2.0, text: '首段' },
        // 与首段重叠（1.5..3.5），起点推到 2.0
        { start: 1.5, end: 3.5, text: '重叠段' },
        // 完全被首段覆盖（0.2..1.8），丢弃
        { start: 0.2, end: 1.8, text: '被覆盖段' },
        // 反向与空文本，丢弃
        { start: 2.0, end: 1.0, text: '反向段' },
        { start: 2.0, end: 2.5, text: '   ' },
      ],
    });

    expect(result.segments).toEqual([
      { startTick: 0, endTick: 120_000, text: '首段', words: [] },
      { startTick: 120_000, endTick: 210_000, text: '重叠段', words: [] },
      {
        startTick: 210_000,
        endTick: 300_000,
        text: '后段',
        words: [
          { text: '一', startTick: 210_000, endTick: 252_000 },
          { text: '二', startTick: 252_000, endTick: 300_000 },
        ],
      },
    ]);
  });

  it('按实际 WAV 时长裁剪服务夸大的时长、句段及词', () => {
    const result = parseAsrPayload(
      {
        duration_seconds: 60,
        segments: [{ start: 0, end: 30, text: '好', words: [{ start: 0, end: 20, text: '好' }] }],
      },
      { maxDurationTicks: 60_000 },
    );
    expect(result.durationTicks).toBe(60_000);
    expect(result.segments[0]?.endTick).toBe(60_000);
    expect(result.segments[0]?.words[0]?.endTick).toBe(60_000);
  });

  it.each([0, 0.5])('上报时长 %s 秒偏短时按实测 WAV 时长保留句段', (reported) => {
    const transcript = parseAsrPayload(
      { duration_seconds: reported, segments: [{ start: 1, end: 3, text: '尾句' }] },
      { maxDurationTicks: 120_000 },
    );
    expect(transcript.durationTicks).toBe(120_000);
    expect(transcript.segments).toEqual([
      { startTick: 60_000, endTick: 120_000, text: '尾句', words: [] },
    ]);
  });

  it('候选列表时间全部越界时报格式错误', () => {
    const milliseconds = [{ start: 500, end: 1000, text: '错用毫秒' }];
    for (const payload of [
      { segments: milliseconds },
      { words: milliseconds },
      { sentences: milliseconds },
      { subtitle_cues: milliseconds },
      { srt: '1\n00:08:20,000 --> 00:16:40,000\n越界' },
    ]) {
      expect(() => parseAsrPayload(payload, { maxDurationTicks: 120_000 })).toThrow(
        '服务返回格式无法识别',
      );
    }
  });

  it('前一格式损坏时尝试下一格式，明确的静音结果优先', () => {
    const word = { start: 0, end: 1, text: '好' };
    expect(parseAsrPayload({ segments: [{}], words: [word] }).segments[0]?.text).toBe('好');
    expect(parseAsrPayload({ sentences: [{}], subtitle_cues: [word] }).segments[0]?.text).toBe(
      '好',
    );
    expect(parseAsrPayload({ segments: [], words: [word] }).segments).toEqual([]);
    expect(() => parseAsrPayload({ protocol: 'linetest-asr/2', segments: [] })).toThrow(
      '服务返回格式无法识别',
    );
  });

  it('isError: true 时丢弃服务错误正文和未登记的凭据', () => {
    expect(() =>
      parseAsrToolResult(
        {
          isError: true,
          content: [{ type: 'text', text: '模型文件不存在，令牌=sk-top-secret，请先运行下载命令' }],
        },
        { redact: (text) => text.replaceAll('sk-top-secret', '[已隐藏]') },
      ),
    ).toThrow('语音识别服务返回错误');
  });

  it('多行错误也只返回固定分类', () => {
    const message = '  服务未就绪\n    请先下载模型  ';
    expect(() =>
      parseAsrToolResult({ isError: true, content: [{ type: 'text', text: message }] }),
    ).toThrow(new Error('语音识别服务返回错误'));
  });

  it('无法识别格式时抛出“服务返回格式无法识别”', () => {
    for (const invalid of [
      null,
      'plain text',
      {},
      { content: [{ type: 'text', text: '不是 JSON' }] },
      { structuredContent: { unknown_field: [] } },
      { structuredContent: { srt: '这根本不是 SRT 格式文本' } },
      { structuredContent: { segments: [{ bad: 1 }] } },
    ]) {
      expect(() => parseAsrToolResult(invalid)).toThrow('服务返回格式无法识别');
    }
  });

  it('extractAsrHotwords 去重、按字符截断到 40 字且最多 200 条', () => {
    const longTerm = '🚀'.repeat(45);
    const rules = [
      { id: '1', term: ' Linetest ', reading: '线拍' },
      { id: '2', term: 'Linetest', reading: '重复' },
      { id: '3', term: longTerm, reading: '长词' },
      ...Array.from({ length: 220 }, (_, i) => ({
        id: `term-${i}`,
        term: `术语${i}`,
        reading: `读音${i}`,
      })),
    ];
    const hotwords = extractAsrHotwords(rules);
    expect(hotwords).toHaveLength(200);
    expect(hotwords[0]).toBe('Linetest');
    expect(Array.from(hotwords[1] ?? '')).toHaveLength(40);
    expect(hotwords[2]).toBe('术语0');
  });

  it('transcriptToNarrationWords 有词级用词级、只有句级降级句级，并兼容 groupWordsIntoSegments', () => {
    const grouped = groupWordsIntoSegments([
      { text: '第一', startTick: 0, endTick: 10_000 },
      { text: '句。', startTick: 10_000, endTick: 20_000 },
    ]);
    const words = transcriptToNarrationWords({
      protocol: 'linetest-asr/1',
      segments: [...grouped, { startTick: 60_000, endTick: 120_000, text: '仅句级', words: [] }],
    });
    expect(words).toEqual([
      { id: 'asr-0', text: '第一', startTick: 0, endTick: 10_000 },
      { id: 'asr-1', text: '句。', startTick: 10_000, endTick: 20_000 },
      { id: 'asr-2', text: '仅句级', startTick: 60_000, endTick: 120_000 },
    ]);
  });
});
