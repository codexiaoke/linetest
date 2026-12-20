import { expect, it } from 'vitest';
import type {
  AssetUnderstanding,
  MediaPayload,
  RecognitionSegment,
  TickRange,
} from '@linetest/contracts';
import {
  analyzeTalkingHeadTranscript,
  executeWorkCommand,
  planTalkingHeadCut,
  resolveTimeline,
  talkingHeadReplacementBaseline,
  type TalkingHeadCutOptions,
} from '../src/index.js';
import { asset, clip, getClip, track, work } from './fixtures.js';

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
    sourceVideoId: asset.id,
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

function replacementWork(sourceRange?: TickRange, duration = 240000, startTick = 0) {
  const doc = work();
  doc.assets = [asset, { ...asset, kind: 'audio', id: 'voice-source', sha256: '2'.repeat(64) }];
  const original = clip('original', startTick, {
    kind: 'media',
    stream: 'visual',
    assetId: asset.id,
    ...(sourceRange && { sourceRange }),
  });
  const end = startTick + duration;
  original.range.endTick = end;
  const paired = clip('paired', startTick, { kind: 'media', stream: 'audio', assetId: asset.id });
  paired.range.endTick = end;
  const later = clip('later', end);
  doc.tracks = [
    track('main', 'main', original, later),
    track('voice', 'voice', paired),
    track(
      'overlay',
      'overlay',
      clip('packaging', startTick + 20000),
      clip('next-overlay', end + 3000),
    ),
  ];
  return doc;
}

function replace(doc: ReturnType<typeof work>, options?: TalkingHeadCutOptions) {
  return planTalkingHeadCut(doc, {
    ...params(),
    options: { replaceClipId: 'original', ...options },
  });
}

it('原位删除画面与配套原声，再跨轨前移；包装、转场与批注按原先的引用处理', () => {
  const doc = replacementWork();
  const across = clip('across', 200000);
  across.range.endTick = 245000;
  doc.tracks.push(track('cue', 'cue', across));
  const anchored = clip('follower');
  anchored.anchor = { targetClipId: 'later', cueId: 'first', offsetTicks: 15 };
  doc.tracks.push(track('follow', 'overlay', anchored));
  doc.transitions.push({
    id: 'cut',
    kind: 'cut',
    durationTicks: 0,
    fromClipId: 'original',
    toClipId: 'later',
  });
  const note = { text: '核对', status: 'open' } as const;
  doc.annotations.push(
    { id: 'inside', atTick: 4000, ...note },
    { id: 'old', atTick: 3000, clipId: 'original', ...note },
    { id: 'next', atTick: 240000, ...note },
    { id: 'follow', atTick: 240005, clipId: 'later', ...note },
  );
  const plan = replace(doc);
  expect(plan.summary).toMatchObject({
    replacedClipIds: ['original', 'paired'],
    shiftedClipCount: 2,
    shiftDeltaTicks: -141200,
    misalignedClipIds: ['packaging', 'across'],
    removedTransitionIds: ['cut'],
    annotationIdsToCheck: ['inside', 'old'],
  });
  expect(plan.commands.slice(0, 4)).toEqual([
    { type: 'remove_clip', clipId: 'original', closeGap: false },
    { type: 'remove_clip', clipId: 'paired', closeGap: false },
    { type: 'move_clip', clipId: 'later', trackId: 'main', startTick: 98800 },
    { type: 'move_clip', clipId: 'next-overlay', trackId: 'overlay', startTick: 101800 },
  ]);
  const next = plan.commands.reduce((w, c) => executeWorkCommand(w, c, { source: 'agent' }), doc);
  const ranges = Object.fromEntries(resolveTimeline(next).clips.map((c) => [c.clipId, c.range]));
  expect(ranges).not.toHaveProperty('original');
  expect(ranges).not.toHaveProperty('paired');
  expect(ranges).toMatchObject({
    [String(plan.summary.createdMainClipIds[0])]: { startTick: 0 },
    later: { startTick: 98800 },
    follower: { startTick: 98825 },
    packaging: { startTick: 20000 },
    across: across.range,
  });
  expect(next.transitions).toEqual([]);
  expect(next.annotations.map((n) => [n.id, n.atTick, n.clipId])).toEqual([
    ['inside', 4000, undefined],
    ['old', 3000, undefined],
    ['next', 98800, undefined],
    ['follow', 98805, 'later'],
  ]);
});

it('按源窗口截取保留段与完整词戳，字幕和时长统计只包括该窗口', () => {
  const doc = replacementWork({ startTick: 3000, endTick: 68000 }, 65000, 10000);
  const plan = replace(doc);
  expect(plan.summary).toMatchObject({
    originalDurationTicks: 65000,
    editedDurationTicks: 32200,
    savedDurationTicks: 32800,
    removedPauseCount: 1,
  });
  const voice = plan.commands.flatMap((c) =>
    c.type === 'add_clip' && c.trackId === 'voice' ? [c.clip] : [],
  );
  expect(voice.map((c) => c.takes[0]?.payload)).toMatchObject([
    {
      sourceRange: { startTick: 3000, endTick: 23600 },
      text: '乙',
      words: [{ text: '乙', startTick: 7000, endTick: 17000 }],
    },
    { sourceRange: { startTick: 56400, endTick: 68000 }, text: '', words: [] },
  ]);
  expect(voice[0]?.range.startTick).toBe(10000);
  expect(() => replace(doc, { selectedSegmentIndices: [3] })).toThrow('没有可保留');
});

it('解析原片锚点作为落点；向后平移由后到前，等长时不发移动命令', () => {
  const doc = replacementWork(undefined, 70000, 12000);
  const marker = clip('marker', 11990);
  doc.tracks.push(track('mark', 'cue', marker));
  const original = getClip(doc, 'original');
  original.anchor = { targetClipId: 'marker', cueId: 'first', offsetTicks: 0 };
  original.range = { startTick: 0, endTick: 70000 };
  const plan = replace(doc);
  expect(plan.commands.filter((c) => c.type === 'move_clip').map((c) => c.clipId)).toEqual([
    'next-overlay',
    'later',
  ]);
  expect(plan.commands.find((c) => c.type === 'add_clip')).toMatchObject({
    clip: { range: { startTick: 12000 } },
  });
  expect(plan.summary.shiftDeltaTicks).toBe(28800);
  const equal = replacementWork(undefined, 98800);
  getClip(equal, 'later').locks.locked = true;
  const same = replace(equal);
  expect(same.summary.shiftedClipCount).toBe(0);
  expect(same.commands.some((c) => c.type === 'move_clip')).toBe(false);
  expect(
    getClip(
      same.commands.reduce((w, c) => executeWorkCommand(w, c), equal),
      'later',
    ).range.startTick,
  ).toBe(98800);
});

it('原片、配套原声、后续片段或跟随锚点有定稿锁时拒绝整组', () => {
  for (const [id, hint] of [
    ['original', '原片已定稿'],
    ['paired', '配套原声已定稿'],
    ['later', '原片之后有定稿片段'],
  ] as const) {
    const doc = replacementWork();
    getClip(doc, id).locks.elementIds.push('locked-el');
    expect(() => replace(doc)).toThrow(hint);
  }
  const doc = replacementWork();
  const follower = clip('locked-follower');
  follower.locks.locked = true;
  follower.anchor = { targetClipId: 'later', cueId: 'first', offsetTicks: 0 };
  doc.tracks.push(track('f', 'overlay', follower));
  expect(() => replace(doc)).toThrow('原片之后有定稿片段');
});

it('拒绝不相符的轨道、采用候选、素材、播放方式和显式落点', () => {
  const doc = replacementWork();
  expect(() => replace(doc, { replaceClipId: 'paired' })).toThrow('主画面轨');
  expect(() => replace(doc, { replaceClipId: 'later' })).toThrow('候选');
  expect(() => replace(doc, { startTick: 0 })).toThrow('替换原片时不能再指定 startTick');
  const payload = getClip(doc, 'original').takes[0]?.payload;
  if (payload?.kind !== 'media') throw Error('缺少视频候选');
  const modes: MediaPayload['playback'][] = [
    { mode: 'freeze', sourceFrame: 0 },
    { mode: 'play', speed: 2, reverse: false, loop: false },
    { mode: 'play', speed: 1, reverse: true, loop: false },
  ];
  for (const playback of modes) {
    payload.playback = playback;
    expect(() => replace(doc)).toThrow('正常速度');
  }
  payload.assetId = 'other';
  expect(() => replace(doc)).toThrow('本次精剪的视频');
});

it('拒绝删除被片段、特效或备选动作挂靠的原片和原声，列出所有需要改挂的片段', () => {
  const doc = replacementWork();
  const anchor = { targetClipId: 'original', cueId: 'cue', offsetTicks: 0 };
  const layer = getClip(doc, 'packaging');
  layer.title = '字幕包装';
  layer.anchor = anchor;
  const later = getClip(doc, 'later');
  later.effects.push({
    id: 'zoom',
    kind: 'zoom',
    anchor: { ...anchor, targetClipId: 'paired' },
    range: { startTick: 0, endTick: 10 },
    region: { x: 0, y: 0, width: 1, height: 1 },
    scale: 1.08,
  });
  const action = getClip(doc, 'next-overlay');
  action.takes.push({
    id: 'backup',
    label: '备选',
    payload: {
      kind: 'primitive_scene',
      objects: [{ kind: 'math_formula', id: 'el', latex: 'x' }],
      actions: [
        {
          id: 'show',
          kind: 'highlight',
          targetId: 'el',
          timing: { anchor },
          durationTicks: 10,
          params: {},
        },
      ],
    },
  });
  expect(() => replace(doc)).toThrow(
    /later（later）.*字幕包装（packaging）.*next-overlay（next-overlay）.*先移除或改挂这些片段，再替换原片/u,
  );
});

it('固定包装和前移片段将形成新的同轨重叠时拒绝制卡', () => {
  const doc = replacementWork();
  getClip(doc, 'packaging').range = { startTick: 100000, endTick: 110000 };
  expect(() => replace(doc)).toThrow('同轨片段重叠');
});

it('后续镜头的词锚可落在原片以前，制卡后占了它的新位置需要重算', () => {
  const doc = replacementWork(undefined, 240000, 300000);
  const follow = clip('follow');
  follow.anchor = { targetClipId: 'later', cueId: 'first', offsetTicks: -340010 };
  const layer = track('follow-track', 'overlay', follow);
  doc.tracks.push(layer);
  const plan = replace(doc);
  const ids = plan.summary.replacedClipIds ?? [];
  const baseline = talkingHeadReplacementBaseline(doc, ids);
  const next = plan.commands.reduce((w, c) => executeWorkCommand(w, c), doc);
  expect(resolveTimeline(next).clips.find((c) => c.clipId === 'follow')?.range.startTick).toBe(
    58800,
  );
  layer.clips.push(clip('new', 58800));
  expect(talkingHeadReplacementBaseline(doc, ids)).not.toBe(baseline);
  expect(() => replace(doc)).toThrow('同轨片段重叠');
});

it('存续转场两端等量平移时保留，位移不等时点名转场及两端标题', () => {
  const doc = replacementWork();
  const overlay = doc.tracks.find((t) => t.id === 'overlay');
  if (!overlay) throw Error('缺少叠加轨');
  const other = clip('other', 243100);
  overlay.clips.push(other);
  const cut = {
    id: 'between',
    fromClipId: 'next-overlay',
    toClipId: 'other',
    kind: 'fade',
    durationTicks: 50,
  } as const;
  doc.transitions.push(cut);
  const plan = replace(doc);
  const after = plan.commands.reduce((w, c) => executeWorkCommand(w, c), doc);
  expect(after.transitions).toEqual([cut]);
  expect(getClip(after, 'other').range.startTick).toBe(
    getClip(after, 'next-overlay').range.endTick,
  );
  doc.transitions[0] = { ...cut, fromClipId: 'packaging' };
  getClip(doc, 'packaging').title = '片中题签';
  other.title = '下幕片名';
  expect(() => replace(doc)).toThrow(
    /between.*片中题签.*下幕片名.*先移除这个转场或调整两端片段，再替换原片/u,
  );
});
