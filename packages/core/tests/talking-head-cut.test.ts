import { expect, it } from 'vitest';
import type { AssetUnderstanding, RecognitionSegment } from '@linetest/contracts';
import { analyzeTalkingHeadTranscript, planTalkingHeadCut } from '../src/index.js';
import { asset, clip, track, work } from './fixtures.js';

function word(text: string, startTick: number, endTick: number) {
  return { text, startTick, endTick };
}
function sentence(...words: ReturnType<typeof word>[]): RecognitionSegment {
  return {
    text: words.map((w) => w.text).join(''),
    startTick: words[0]?.startTick ?? 0,
    endTick: words.at(-1)?.endTick ?? 0,
    words,
  };
}
function analysis(segments: RecognitionSegment[], shotEnds = [240_000]): AssetUnderstanding {
  return {
    analyzerRevision: 1,
    kind: 'video',
    sha256: asset.sha256,
    analyzedAt: '2026-01-01T00:00:00Z',
    shots: shotEnds.map((endTick, index) => ({
      index,
      startTick: shotEnds[index - 1] ?? 0,
      endTick,
      score: 0,
    })),
    keyframes: [],
    audio: {
      hasAudio: true,
      silences: [],
      integratedLoudnessLufs: -18,
      loudnessRangeLu: 1,
      truePeakDbtp: -2,
    },
    transcript: { status: 'done', result: { protocol: 'linetest-asr/1', segments } },
  };
}
const spoken = analysis(
  [
    sentence(word('甲', 0, 4000), word('乙', 10000, 20000), word('丙', 60000, 70000)),
    sentence(word('丁', 110000, 120000)),
    sentence(word('戊', 170000, 190000)),
    sentence(word('己', 230000, 240000)),
  ],
  [192000, 240000],
);
function params() {
  let id = 0;
  return {
    videoAsset: asset,
    voiceAsset: { id: 'voice-source', durationTicks: 240000 },
    understanding: spoken,
    idFactory: () => String(++id),
  };
}

it('短停顿原样保留，长停顿左右各留 3600 刻度，推近在同镜头跳剪交替出现', () => {
  const result = analyzeTalkingHeadTranscript(spoken);
  expect(result.keptSegments.map((s) => s.sourceRange)).toEqual([
    { startTick: 0, endTick: 23600 },
    { startTick: 56400, endTick: 73600 },
    { startTick: 106400, endTick: 123600 },
    { startTick: 166400, endTick: 193600 },
    { startTick: 226400, endTick: 240000 },
  ]);
  // 第四个切口的左边界已经进入第二个镜头；跨镜头以实际切点两侧的画面为准。
  expect(result.keptSegments.map((s) => s.punchIn)).toEqual([false, true, false, true, false]);
  expect(result).toMatchObject({
    removedPauseCount: 4,
    originalDurationTicks: 240000,
    savedDurationTicks: 141200,
  });
  const across = analyzeTalkingHeadTranscript(
    analysis([sentence(word('甲', 0, 10000), word('乙', 80000, 90000))], [60000, 90000]),
  );
  expect(across.punchInCount).toBe(0);
  const uncut = analyzeTalkingHeadTranscript(spoken, { trimLongPauses: false });
  expect(uncut).toMatchObject({
    editedDurationTicks: 240000,
    punchInCount: 0,
    removedPauseCount: 0,
  });
});

it('完整词匹配独立语气词与犹豫词，保留紧接实词的“那个”，剔除相邻重复短语', () => {
  const list = [
    word('嗯', 0, 5000),
    word('那', 6500, 9000),
    word('个', 9000, 11000),
    word('原理', 11000, 17000),
    word('就是说，', 18000, 22000),
    word('这个', 24000, 27000),
    word('这个', 27500, 30000),
    word('我们', 32000, 35000),
    word('可以', 35000, 37000),
    word('我们', 38000, 41000),
    word('可以', 41000, 44000),
  ];
  const a = analysis([sentence(...list)]);
  const result = analyzeTalkingHeadTranscript(a);
  expect(result.keptSegments.flatMap((s) => s.words.map((w) => w.text)).join('')).toBe(
    '那个原理这个我们可以',
  );
  expect(result.sentences[0]?.removedRanges.map((r) => r.reason)).toEqual([
    'filler',
    'filler',
    'repeat',
    'repeat',
  ]);
  expect(result).toMatchObject({
    removedFillerCount: 2,
    removedRepeatCount: 2,
    wordLevelAvailable: true,
  });
  expect(analyzeTalkingHeadTranscript(a, { removeFillers: false }).keptSegments).toHaveLength(1);
});

it('紧连的叠字实词和句尾指代保留原文', () => {
  const words = [
    word('妈', 0, 1000),
    word('妈', 1000, 2000),
    word('选', 2000, 3000),
    word('那个。', 3000, 6000),
  ];
  const result = analyzeTalkingHeadTranscript(analysis([sentence(...words)]));
  expect(result.keptSegments.map((s) => s.text)).toEqual(['妈妈选那个。']);
  expect(result.removedRepeatCount + result.removedFillerCount).toBe(0);
});

it('跨 ASR 分句仍保护“那个原理”，跨句重复词只剪一遍', () => {
  const r = analyzeTalkingHeadTranscript(
    analysis([
      sentence(word('那个', 0, 2000)),
      sentence(word('原理', 2000, 5000), word('我们', 5000, 7000), word('可以', 7000, 9000)),
      sentence(word('我们', 9100, 11000), word('可以', 11000, 13000)),
    ]),
  );
  expect(r.keptSegments.flatMap((s) => s.words).map((w) => w.text)).toEqual([
    '那个',
    '原理',
    '我们',
    '可以',
  ]);
  expect(r.removedRepeatCount).toBe(1);
});
it('选句按输入保序去重，混有句级转写时整句保留，空选择可预览', () => {
  const a = analysis([
    sentence(word('甲', 0, 4000)),
    { startTick: 8000, endTick: 30000, text: '嗯，只有句级。', words: [] },
    sentence(word('丙', 50000, 55000)),
  ]);
  const r = analyzeTalkingHeadTranscript(a, { selectedSegmentIndices: [2, 1, 2] });
  expect(r.keptSegments.map((s) => [s.segmentIndex, s.text])).toEqual([
    [2, '丙'],
    [1, '嗯，只有句级。'],
  ]);
  expect(r.sentences[0]).toMatchObject({
    kept: false,
    selected: false,
    removedRanges: [{ reason: 'unselected', startTick: 0, endTick: 4000 }],
  });
  expect(r.wordLevelAvailable).toBe(false);
  expect(analyzeTalkingHeadTranscript(a, { selectedSegmentIndices: [] }).keptSegments).toEqual([]);
  expect(() => analyzeTalkingHeadTranscript(a, { selectedSegmentIndices: [3] })).toThrow('序号');
});

it('切分字幕保留识别原文中的标点，删除区间之和与省下时长一致', () => {
  const a = analysis([
    { ...sentence(word('前', 0, 10000), word('后', 80000, 90000)), text: '前。 后！' },
  ]);
  const r = analyzeTalkingHeadTranscript(a);
  expect(r.keptSegments.map((s) => s.text)).toEqual(['前。', '后！']);
  expect(r.removedRanges.reduce((n, r) => n + r.endTick - r.startTick, 0)).toBe(
    r.savedDurationTicks,
  );
});
it('交界按实际词位置裁，句内首尾只裁声学确认的静音', () => {
  const a = analysis([
    { ...sentence(word('甲', 50000, 60000)), startTick: 0, endTick: 63000 },
    { ...sentence(word('乙', 100000, 110000)), startTick: 63000 },
  ]);
  if (a.audio.hasAudio) a.audio.silences = [{ startTick: 1000, endTick: 45000 }];
  const r = analyzeTalkingHeadTranscript(a);
  expect(r.removedPauseCount).toBe(2);
  expect(r.keptSegments.map((s) => s.sourceRange)).toEqual([
    { startTick: 41400, endTick: 63600 },
    { startTick: 96400, endTick: 110000 },
  ]);
});

it('共同尾部入轨，主画与旁白逐段同步、生成稳定局部词 ID，推近铺满跳剪段', () => {
  const doc = work(
    track('main', 'main', clip('existing', 1000)),
    track('voice', 'voice', clip('voice-before', 5000)),
  );
  const result = planTalkingHeadCut(doc, params());
  expect(planTalkingHeadCut(doc, params())).toEqual(result);
  const clips = result.commands.flatMap((c) => (c.type === 'add_clip' ? [c] : []));
  const main = clips.filter((c) => c.trackId === 'main'),
    voice = clips.filter((c) => c.trackId === 'voice');
  expect(main[0]?.clip.range.startTick).toBe(5100);
  expect(main.map((c) => c.clip.range)).toEqual(voice.map((c) => c.clip.range));
  const ranges = (rows: typeof main) =>
    rows.map((c) => {
      const p = c.clip.takes[0]?.payload;
      return p && 'sourceRange' in p ? p.sourceRange : undefined;
    });
  expect(ranges(main)).toEqual(ranges(voice));
  expect(voice[1]?.clip.takes[0]?.payload).toMatchObject({
    kind: 'narration',
    assetId: 'voice-source',
    words: [{ text: '丙', startTick: 3600, endTick: 13600, id: expect.stringMatching(/^\d+$/u) }],
  });
  expect(main[1]?.clip.effects).toMatchObject([
    {
      kind: 'zoom',
      scale: 1.08,
      region: { x: 0.25, y: 0.12, width: 0.5, height: 0.5 },
      enterFraction: 0,
      exitFraction: 0,
      range: { startTick: 0, endTick: 17200 },
    },
  ]);
  expect(result.summary.createdMainClipIds).toEqual(main.map((c) => c.clip.id));
  expect(result.summary.createdVoiceClipIds).toEqual(voice.map((c) => c.clip.id));
});

it('显式起点保护定稿与已有片段，缺人声轨时与原声登记同批新增', () => {
  const locked = clip('已定稿', 900);
  locked.locks.locked = true;
  const doc = work(track('main', 'main', locked));
  expect(() => planTalkingHeadCut(doc, { ...params(), options: { startTick: 0 } })).toThrow('定稿');
  locked.locks.locked = false;
  expect(() =>
    planTalkingHeadCut(work(track('main', 'main', locked)), {
      ...params(),
      options: { startTick: 0 },
    }),
  ).toThrow('占用');
  const result = planTalkingHeadCut(doc, {
    ...params(),
    registerVoiceAsset: true,
    voiceAsset: { ...asset, kind: 'audio', id: 'voice-source', sha256: '2'.repeat(64) },
    options: { subtitleStyle: 'cinema' },
  });
  expect(result.commands.slice(0, 3).map((c) => c.type)).toEqual([
    'register_asset',
    'add_track',
    'set_visual_theme',
  ]);
});
