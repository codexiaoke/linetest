import { expect, it, vi } from 'vitest';
import {
  VlogMontageOptionsSchema,
  WorkDocumentSchema,
  type AssetRecord,
  type AssetUnderstanding,
  type VlogMontageClipInput,
  type WorkCommand,
  type WorkDocument,
} from '@linetest/contracts';
import {
  analyzeVlogMontage,
  executeWorkCommand,
  planVlogMontage,
  type VlogMontageInput,
} from '../src/index.js';
import { asset, clip, track, work } from './fixtures.js';

const S = 60_000;
const idFactory = () => {
  let n = 0;
  return () => 'montage-' + String(++n);
};
function video(i: number, seconds: number): AssetRecord {
  return {
    ...asset,
    id: 'video-' + String(i),
    sha256: i.toString(16).padStart(64, '0'),
    durationTicks: Math.round(seconds * S),
    location: { kind: 'external', path: 'C:\\旅行\\海边' + String(i) + '.mp4' },
  };
}
const music: AssetRecord = {
  ...asset,
  kind: 'audio',
  id: 'music',
  location: { kind: 'archived', path: 'assets/音乐.wav' },
  durationTicks: 16 * S,
};
const ocean: AssetRecord = {
  ...music,
  id: 'ocean',
  location: { kind: 'archived', path: 'assets/浪.wav' },
  sha256: '2'.repeat(64),
};
const bgm = { asset: music, label: '海风', bpm: 120, durationTicks: 16 * S, registerAsset: true };
const ambience = { asset: ocean, label: '潮汐', registerAsset: true };
function scene(
  seconds: number[],
  options: Record<string, unknown> = {},
  specs: Partial<VlogMontageClipInput>[] = [],
) {
  const videos = seconds.map((d, i) => video(i, d));
  const doc = work(track('main', 'main'), track('audio', 'audio'));
  doc.assets = videos;
  const clips = videos.map((asset, i) => ({ asset, spec: { assetId: asset.id, ...specs[i] } }));
  const input = {
    clips,
    bgm,
    ambience,
    idFactory: idFactory(),
    options: VlogMontageOptionsSchema.parse({ clips: clips.map((c) => c.spec), ...options }),
  };
  return { doc, input };
}
function applyCommands(doc: WorkDocument, commands: WorkCommand[]) {
  return WorkDocumentSchema.parse(
    commands.reduce((draft, cmd) => executeWorkCommand(draft, cmd), doc),
  );
}
const travel = [6, 10, 14, 18, 22, 26, 30, 34, 38, 42, 46, 50];
it.each([
  ['coastal_vlog', 120, 62],
  ['relaxed', 90, 82],
] as const)('%s 的十二镜按叙事角色踩整数拍点并可整组入轨', (pace, bpm, beatCount) => {
  const { doc, input } = scene(travel, { pace });
  input.bgm = { ...bgm, bpm };
  const first = planVlogMontage(doc, input);
  expect(first.summary).toMatchObject({
    clipCount: 12,
    beatSynced: true,
    bpm,
    totalDurationTicks: beatCount * Math.round((60 * S) / bpm),
  });
  expect(first.summary.clips.map((c) => c.role)).toEqual([
    'establish',
    'action',
    'detail',
    'establish',
    'detail',
    'detail',
    'action',
    'establish',
    'detail',
    'action',
    'climax',
    'closing',
  ]);
  expect(new Set(first.summary.clips.slice(1).map((c) => c.transitionKind))).toEqual(
    new Set([null, 'whip_pan', 'blur_dissolve', 'light_leak', 'film_flash']),
  );
  for (const c of first.summary.clips) {
    expect(c.timelineRange.endTick % Math.round((60 * S) / bpm)).toBe(0);
    expect(c.sourceRange.endTick).toBeLessThanOrEqual((travel[c.index] ?? 0) * S);
  }
  const noIds = vi.fn(() => {
    throw new Error('预览分配了 ID');
  });
  expect(analyzeVlogMontage(doc, { ...input, idFactory: noIds })).toEqual(first.summary);
  expect(noIds).not.toHaveBeenCalled();
  expect(planVlogMontage(doc, { ...input, idFactory: idFactory() })).toEqual(first);
  expect(applyCommands(doc, first.commands).tracks[0]?.clips).toHaveLength(12);
  expect(doc.tracks[0]?.clips).toEqual([]);
  expect(first.summary.clips[0]?.title).toBe('海边0.mp4');
  expect(JSON.stringify(first.summary)).not.toContain('旅行');
});

it('带偏移和速度波动的实测拍点优先，末拍之后按中位拍距或显式 BPM 外推', () => {
  const { doc, input } = scene([10, 10, 10], { bgmAssetId: 'music', startTick: 12345 });
  const beats = [
    2000, 32000, 65000, 95000, 125000, 155000, 185000, 215000, 249000, 281000, 311000, 341000,
    371000, 401000, 435000,
  ];
  for (const [bpm, tail] of [
    [undefined, 30000],
    [90, 40000],
  ] as const) {
    const result = analyzeVlogMontage(doc, {
      ...input,
      bgm: { label: '实测', durationTicks: 16 * S, beats, ...(bpm && { bpm }) },
    });
    expect(result.clips.map((c) => c.timelineRange.endTick - result.startTick)).toEqual([
      185000,
      311000,
      435000 + 4 * tail,
    ]);
    expect(result.bpm).toBe(bpm ?? 120);
    expect(result.beatSynced).toBe(true);
  }
  const rough = analyzeVlogMontage(doc, {
    ...input,
    bgm: { label: '未知', beats: [1, 2, 2, 3], durationTicks: S },
  });
  expect(rough).toMatchObject({ bpm: null, beatSynced: false });
});
it('纯海浪按节奏档安排切点，目标时长按偶数拍分配', () => {
  const { doc, input } = scene(travel, {
    pace: 'highlight_fast',
    bgmPresetId: null,
    targetDurationTicks: 15 * S,
  });
  const plan = planVlogMontage(doc, input);
  const beat = Math.round((60 * S) / 128);
  expect(plan.summary).toMatchObject({
    bpm: null,
    beatSynced: false,
    bgmLabel: null,
    ambienceEnabled: true,
  });
  expect(Math.abs(plan.summary.totalDurationTicks - 15 * S)).toBeLessThanOrEqual(beat);
  for (const c of plan.summary.clips) expect(c.timelineRange.endTick % (2 * beat)).toBe(0);
  const edited = applyCommands(doc, plan.commands);
  expect(edited.tracks.filter((t) => t.kind === 'audio')).toHaveLength(1);
  expect(edited.assets.some((a) => a.id === 'music')).toBe(false);
});

it('选最长镜头的稳定段，显式源区间保留原入点，短素材后重新踩回音乐网格', () => {
  const { doc, input } = scene([20, 10, 1.9, 0.1, 10], {}, [
    {},
    { sourceRange: { startTick: S, endTick: S * 8 }, speed: 2 },
    { speed: 1.5 },
  ]);
  const understanding: AssetUnderstanding = {
    kind: 'video',
    sha256: video(0, 20).sha256,
    analyzerRevision: 1,
    analyzedAt: '2026-01-01T00:00:00Z',
    durationTicks: 20 * S,
    shots: [
      { index: 0, startTick: 0, endTick: 5 * S, score: 0 },
      { index: 1, startTick: 5 * S, endTick: 17 * S, score: 25 },
      { index: 2, startTick: 17 * S, endTick: 20 * S, score: 10 },
    ],
    keyframes: [],
    audio: { hasAudio: false },
    transcript: { status: 'no_audio' },
  };
  const clips = input.clips.map((c, i) => (i === 0 ? { ...c, understanding } : c));
  const plan = planVlogMontage(doc, { ...input, clips });
  const [first, second, third, tiny, closing] = plan.summary.clips;
  expect(first?.sourceRange).toEqual({ startTick: 7.4 * S, endTick: 10.4 * S });
  expect(second?.sourceRange).toEqual({ startTick: S, endTick: S * 8 });
  expect(third?.timelineRange).toEqual({ startTick: 5 * S, endTick: 6 * S });
  expect(third && third.sourceRange.endTick - third.sourceRange.startTick).toBe(1.5 * S);
  expect(tiny?.sourceRange).toEqual({ startTick: 0, endTick: 6000 });
  expect(closing?.timelineRange.endTick).toBe(10 * S);
  const edited = applyCommands(doc, plan.commands);
  expect(edited.tracks[0]?.clips[1]?.takes[0]?.payload).toMatchObject({
    playback: { mode: 'play', speed: 2, reverse: false, loop: false },
  });
});

function withQuality(
  item: VlogMontageInput['clips'][number],
  ranges: [number, 'good' | 'warn' | 'bad' | 'unusable'][],
) {
  let endTick = 0;
  const shots = ranges.map(([seconds, state], index) => {
    const startTick = endTick;
    endTick += seconds * S;
    return {
      index,
      startTick,
      endTick,
      score: 0,
      quality: {
        grade: state === 'unusable' ? 'bad' : state,
        issues: state === 'good' ? [] : state === 'unusable' ? ['blurry', 'unusable'] : ['blurry'],
        meanLuma: 125,
        laplacianVariance: 10,
        shadowClipRatio: 0,
        highlightClipRatio: 0,
        shakePx: 0,
        sampleCount: 10,
      },
    } satisfies AssetUnderstanding['shots'][number];
  });
  const understanding: AssetUnderstanding = {
    kind: 'video',
    sha256: item.asset.sha256,
    analyzerRevision: 1,
    qualityRevision: 1,
    analyzedAt: '2026-01-01T00:00:00Z',
    durationTicks: endTick,
    shots,
    keyframes: [],
    audio: { hasAudio: false },
    transcript: { status: 'no_audio' },
  };
  return { ...item, understanding };
}

it('质量降权与时长共同选镜，剔除废片后重新排角色、包装与节拍，结果确定', () => {
  const { doc, input } = scene([9, 42, 8, 13], {}, [{}, { locationStamp: { location: '海边' } }]);
  const choices: Parameters<typeof withQuality>[1][] = [
    [[9, 'unusable']],
    [
      [21, 'unusable'],
      [12, 'bad'],
      [5, 'warn'],
      [4, 'good'],
    ],
    [
      [4, 'bad'],
      [4, 'warn'],
    ],
    [
      [9, 'warn'],
      [4, 'good'],
    ],
  ];
  const clips = input.clips.map((item, i) => withQuality(item, choices[i] ?? []));
  const plan = planVlogMontage(doc, { ...input, clips });
  expect(plan.summary.clips).toMatchObject([
    { index: 0, assetId: 'video-1', role: 'establish', locationLabel: '海边' },
    { index: 1, assetId: 'video-2', role: 'action' },
    { index: 2, assetId: 'video-3', role: 'closing' },
  ]);
  expect(plan.summary.clips[0]?.sourceRange.startTick).toBeGreaterThanOrEqual(38 * S);
  expect(plan.summary.clips[1]?.sourceRange.startTick).toBeGreaterThanOrEqual(4 * S);
  expect(plan.summary.clips[2]?.sourceRange.endTick).toBeLessThanOrEqual(10 * S);
  expect(analyzeVlogMontage(doc, { ...input, clips })).toEqual(plan.summary);
  expect(planVlogMontage(doc, { ...input, clips, idFactory: idFactory() })).toEqual(plan);
  expect(applyCommands(doc, plan.commands).tracks[0]?.clips).toHaveLength(3);
});

it('没有足长单镜时回退到连续可用窗口，指定区间跨废片只提醒，bad 仍可用', () => {
  const { doc, input } = scene([8, 8, 8], {}, [
    {},
    { sourceRange: { startTick: 3 * S, endTick: 7 * S } },
    {},
  ]);
  const clips = input.clips.map((item, i) => {
    if (i === 2) return withQuality(item, [[8, 'bad']]);
    if (i === 1)
      return withQuality(item, [
        [6, 'unusable'],
        [2, 'good'],
      ]);
    return withQuality(item, [
      [1, 'good'],
      [1, 'good'],
      [6, 'unusable'],
    ]);
  });
  const preview = analyzeVlogMontage(doc, { ...input, clips });
  expect(preview.qualityWarnings).toEqual([
    {
      assetId: 'video-1',
      sourceRange: { startTick: 3 * S, endTick: 6 * S },
      issues: ['blurry', 'unusable'],
    },
  ]);
  expect(preview.clips.map((c) => c.sourceRange)).toMatchObject([
    { startTick: 0, endTick: 2 * S },
    { startTick: 3 * S, endTick: 7 * S },
    { startTick: 1.6 * S, endTick: 5.6 * S },
  ]);
});

it('显式保留烟花最后四秒，提醒仅含重叠的尾段，制卡后源范围与排时均完整', () => {
  const sourceRange = { startTick: 943200, endTick: 1183200 };
  const { doc, input } = scene([19.72], { targetDurationTicks: 4 * S }, [{ sourceRange }]);
  const clips = input.clips.map((item) =>
    withQuality(item, [
      [15.72, 'unusable'],
      [3.16, 'good'],
      [0.84, 'unusable'],
    ]),
  );
  const plan = planVlogMontage(doc, { ...input, clips });
  expect(plan.summary.qualityWarnings).toEqual([
    {
      assetId: 'video-0',
      sourceRange: { startTick: 1132800, endTick: 1183200 },
      issues: ['blurry', 'unusable'],
    },
  ]);
  expect(plan.summary.clips[0]?.sourceRange).toEqual(sourceRange);
  expect(applyCommands(doc, plan.commands).tracks[0]?.clips[0]).toMatchObject({
    range: { startTick: 0, endTick: 4 * S },
    takes: [{ payload: { sourceRange } }],
  });
});

it('指定区间全在废片内仍可保留，仅触碰边界不提醒', () => {
  const sourceRange = { startTick: S, endTick: 4 * S };
  const { doc, input } = scene([8, 8], {}, [{ sourceRange }, { sourceRange }]);
  const clips = input.clips.map((item, i) =>
    withQuality(
      item,
      i
        ? [
            [1, 'unusable'],
            [3, 'good'],
            [4, 'unusable'],
          ]
        : [[8, 'unusable']],
    ),
  );
  const preview = analyzeVlogMontage(doc, { ...input, clips });
  expect(preview.clips.map((c) => c.sourceRange)).toEqual([sourceRange, sourceRange]);
  expect(preview.qualityWarnings).toEqual([
    { assetId: 'video-0', sourceRange, issues: ['blurry', 'unusable'] },
  ]);
});

it('自动选段全为废片时预览与制卡均报错', () => {
  const { doc, input } = scene([8]);
  const clips = input.clips.map((item) => withQuality(item, [[8, 'unusable']]));
  expect(() => analyzeVlogMontage(doc, { ...input, clips })).toThrow('疑似废片');
  expect(() => planVlogMontage(doc, { ...input, clips })).toThrow('没有可用镜头');
});

it('全片调色、逐镜覆盖与显式慢推优先，特效覆盖各自片段', () => {
  const { doc, input } = scene([10, 10, 10, 10, 10], { colorIntensity: 0.62 }, [
    {},
    { colorGrade: 'golden_hour', gentleZoom: true },
    { colorGrade: 'night_glow', speed: 0.5 },
    { colorGrade: null },
    { gentleZoom: false },
  ]);
  const plan = planVlogMontage(doc, input);
  expect(plan.summary.clips.map((c) => c.gentleZoom)).toEqual([true, true, false, false, false]);
  const edited = applyCommands(doc, plan.commands);
  expect(
    edited.tracks[0]?.clips.map(
      (c) => c.effects.find((e) => e.kind === 'color_grade')?.preset ?? null,
    ),
  ).toEqual(['coastal_film', 'golden_hour', 'night_glow', null, 'coastal_film']);
  expect(edited.tracks[0]?.clips[0]?.effects).toEqual([
    expect.objectContaining({
      kind: 'color_grade',
      intensity: 0.62,
      range: { startTick: 0, endTick: 3 * S },
    }),
    expect.objectContaining({
      kind: 'zoom',
      scale: 1.06,
      region: { x: 0.03, y: 0.03, width: 0.94, height: 0.94 },
      enterFraction: 0.5,
      exitFraction: 0,
      easing: 'smooth',
    }),
  ]);
  const disabled = analyzeVlogMontage(doc, {
    ...input,
    options: { ...input.options, colorGrade: null, gentleMotion: false },
  });
  expect(disabled.clips.map((c) => c.colorGrade)).toEqual([
    null,
    'golden_hour',
    'night_glow',
    null,
    null,
  ]);
  expect(disabled.clips.map((c) => c.gentleZoom)).toEqual([false, true, false, false, false]);
});
it.each([
  ['clean', [null, null, 'light_leak', 'film_flash'], [27000, 18000]],
  ['smooth', [null, 'whip_pan', 'light_leak', 'film_flash'], [21000, 30000, 18000]],
  ['cinema', [null, 'blur_dissolve', 'light_leak', 'dip_black'], [27000, 33000, 30000]],
] as const)('%s 按入镜角色连接，过短镜头缩短或省略转场', (transitionStyle, kinds, durations) => {
  const { doc, input } = scene([8, 8, 8, 8], { transitionStyle });
  const plan = planVlogMontage(doc, input);
  expect(plan.summary.clips.map((c) => c.transitionKind)).toEqual(kinds);
  expect(applyCommands(doc, plan.commands).transitions.map((t) => t.durationTicks)).toEqual(
    durations,
  );
  const short = scene([0.2, 10, 0.1], { transitionStyle: 'cinema' });
  expect(
    applyCommands(short.doc, planVlogMontage(short.doc, short.input).commands).transitions.map(
      (t) => t.durationTicks,
    ),
  ).toEqual([4000]);
});
it('底乐与海浪各占一轨，循环音频铺满全段，淡入淡出不超过片段边界', () => {
  const { doc, input } = scene([15, 15], { startTick: S });
  const plan = planVlogMontage(doc, input);
  const edited = applyCommands(doc, plan.commands);
  const audio = edited.tracks.filter((t) => t.kind === 'audio');
  expect(audio.map((t) => t.title)).toEqual(['audio', '环境音']);
  for (const [i, t] of audio.entries()) {
    expect(t.clips[0]).toMatchObject({
      range: { startTick: S, endTick: 8 * S },
      effects: [
        {
          kind: 'gain',
          gainDb: i ? -2 : 8,
          fadeInTicks: i ? 72000 : 48000,
          fadeOutTicks: i ? 120000 : 108000,
        },
      ],
      takes: [
        {
          payload: {
            stream: 'audio',
            assetId: i ? 'ocean' : 'music',
            sourceRange: { startTick: 0, endTick: 16 * S },
            playback: { mode: 'play', speed: 1, reverse: false, loop: true },
          },
        },
      ],
    });
  }
  const short = scene([1.001]);
  for (const t of applyCommands(
    short.doc,
    planVlogMontage(short.doc, short.input).commands,
  ).tracks.filter((t) => t.kind === 'audio'))
    expect(t.clips[0]?.effects[0]).toMatchObject({ fadeInTicks: 15000, fadeOutTicks: 20000 });
});

it('同槽片名与邮戳无重叠，超短首镜跳过被遮满的邮戳，黑边独占全段', () => {
  const options = { startTick: S, openingTitle: { title: '沿海' }, letterbox: { caption: '夏天' } };
  const stamps = [{ locationStamp: { location: '栈桥' } }, { locationStamp: { location: '港口' } }];
  for (const length of [0.7, 10]) {
    const { doc, input } = scene([length, 10], options, stamps);
    const plan = planVlogMontage(doc, input);
    expect(plan.summary.overlayCount).toBe(plan.overlays.length);
    const captions = plan.overlays.filter((o) => o.trackSlot === 'captions');
    expect(captions[0]).toMatchObject({
      templateId: 'overlay_vlog_title',
      range: {
        startTick: length < 1 ? S : S + 24000,
        endTick: length < 1 ? S + 20000 : 4 * S - 18000,
      },
      props: { title: '沿海' },
    });
    expect(captions.at(-1)).toMatchObject({
      templateId: 'overlay_location_stamp',
      props: { location: '港口' },
    });
    for (const [i, c] of captions.entries())
      expect(c.range.startTick).toBeGreaterThanOrEqual(captions[i - 1]?.range.endTick ?? 0);
    expect(plan.overlays.at(-1)).toMatchObject({
      templateId: 'overlay_letterbox_caption',
      trackSlot: 'letterbox',
      range: { startTick: S, endTick: plan.summary.endTick },
    });
  }
  const longer = scene([20], { ...options, targetDurationTicks: 8 * S }, stamps);
  expect(planVlogMontage(longer.doc, longer.input).overlays.map((o) => o.templateId)).toEqual([
    'overlay_vlog_title',
    'overlay_letterbox_caption',
  ]);
});

it('默认追加到主轨末尾，显式落点优先提示定稿冲突，自动音轨避开占用和预留轨', () => {
  const { doc, input } = scene([10]);
  const busy = clip('占位', S);
  const locked = clip('定稿', 2 * S);
  locked.locks.elementIds = ['字幕'];
  doc.tracks = [
    track('main', 'main', busy, locked),
    track('audio', 'audio', busyCopy('声音')),
    track('spare', 'audio'),
  ];
  function busyCopy(id: string) {
    return { ...locked, id };
  }
  expect(analyzeVlogMontage(doc, input).startTick).toBe(2 * S + 100);
  const at = (extra: Partial<typeof input.options>) => ({
    ...input,
    options: { ...input.options, startTick: 0, ...extra },
  });
  expect(() => planVlogMontage(doc, at({}))).toThrow('定稿');
  doc.tracks[0] = track('main', 'main', busy);
  expect(() => analyzeVlogMontage(doc, at({}))).toThrow('区间已有片段');
  doc.tracks[0] = track('main', 'main');
  expect(() => planVlogMontage(doc, at({ audioTrackId: 'audio' }))).toThrow('定稿');
  expect(() => planVlogMontage(doc, at({ ambienceTrackId: 'audio' }))).toThrow('定稿');
  const edited = applyCommands(
    doc,
    planVlogMontage(doc, at({ ambienceTrackId: 'spare' })).commands,
  );
  expect(edited.tracks.find((t) => t.title === '背景音乐')?.clips).toHaveLength(1);
  expect(edited.tracks.find((t) => t.id === 'spare')?.clips[0]?.title).toBe('潮汐');
});
it('拒绝未登记视频、未知时长和越界源窗口；预览音乐可省素材，实际铺音必须可引用', () => {
  const { doc, input } = scene([10]);
  expect(() => analyzeVlogMontage({ ...doc, assets: [] }, input)).toThrow('已登记');
  const noDuration = { ...asset, id: 'video-0' };
  expect(() =>
    analyzeVlogMontage(
      { ...doc, assets: [noDuration] },
      { ...input, clips: [{ asset: noDuration, spec: { assetId: noDuration.id } }] },
    ),
  ).toThrow('时长');
  const invalid = scene([10], {}, [{ sourceRange: { startTick: 0, endTick: 11 * S } }]);
  expect(() => analyzeVlogMontage(invalid.doc, invalid.input)).toThrow('源区间');
  const previewMusic = { label: '外部歌曲', bpm: 100, durationTicks: 16 * S };
  expect(analyzeVlogMontage(doc, { ...input, bgm: previewMusic }).bpm).toBe(100);
  expect(() => planVlogMontage(doc, { ...input, bgm: previewMusic })).toThrow('音频素材');
  expect(() =>
    planVlogMontage(doc, { ...input, ambience: { ...ambience, registerAsset: false } }),
  ).toThrow('尚未登记');
  const reused: VlogMontageInput['ambience'] = { asset: music, registerAsset: true };
  const plan = planVlogMontage(doc, { ...input, ambience: reused });
  expect(applyCommands(doc, plan.commands).assets.map((a) => a.id)).toEqual(['video-0', 'music']);
  expect(() =>
    planVlogMontage(doc, {
      ...input,
      ambience: { asset: { ...music, id: '重复指纹' }, registerAsset: true },
    }),
  ).toThrow('其他素材标识');
});

it('显式源窗不足整槽时就近降拍，半秒以内的慢放源完整保留', () => {
  const { doc, input } = scene([20, 0.49, 20], {}, [
    { sourceRange: { startTick: 2 * S, endTick: 3.8 * S } },
    { speed: 0.5 },
  ]);
  const { clips } = analyzeVlogMontage(doc, input);
  expect(clips[0]).toMatchObject({
    sourceRange: { startTick: 2 * S, endTick: 3.8 * S },
    timelineRange: { startTick: 0, endTick: S },
  });
  expect(clips[1]).toMatchObject({
    sourceRange: { startTick: 0, endTick: 29400 },
    timelineRange: { startTick: S, endTick: S + 58800 },
  });
  expect(clips[2]?.timelineRange.endTick).toBe(5.5 * S);
});

it('逐镜转场覆盖风格，连续甩镜左右交替，快速档的全细节序列可均分目标拍数', () => {
  const { doc, input } = scene(Array(9).fill(10), {}, [
    {},
    { role: 'action' },
    { role: 'action' },
    { role: 'establish' },
    { role: 'detail' },
    { role: 'detail' },
    { role: 'climax', transitionKind: 'cut' },
    { role: 'climax' },
    { role: 'closing' },
  ]);
  const plan = planVlogMontage(doc, input);
  expect(plan.summary.clips.map((c) => c.transitionKind)).toEqual([
    null,
    'whip_pan',
    null,
    'whip_pan',
    'blur_dissolve',
    null,
    null,
    'light_leak',
    'film_flash',
  ]);
  expect(
    applyCommands(doc, plan.commands)
      .transitions.filter((t) => t.kind === 'whip_pan')
      .map((t) => t.direction),
  ).toEqual(['left', 'right']);
  const fast = scene([10, 10], { pace: 'highlight_fast', targetDurationTicks: 6 * S }, [
    { role: 'detail' },
    { role: 'detail', transitionKind: 'dip_white' },
  ]);
  const even = planVlogMontage(fast.doc, fast.input);
  expect(even.summary.totalDurationTicks).toBe(6 * S);
  expect(applyCommands(fast.doc, even.commands).transitions[0]).toMatchObject({
    kind: 'dip_white',
    durationTicks: 30000,
  });
});

it('六套包装各守其槽位、避开切点，微音效跟随实际入场并至少相隔两秒', () => {
  const { doc, input } = scene(
    Array(6).fill(10),
    { startTick: S, openingTitle: { title: '出海' }, letterbox: {} },
    [
      { locationStamp: { location: '省略' }, chapterCard: { chapter: '01', title: '省略' } },
      { role: 'action', cameraRec: {}, polaroidNote: { title: '靠岸' } },
      { transitionKind: 'cut', polaroidNote: { title: '潮线' } },
      { transitionKind: 'whip_pan', locationStamp: { location: '小岛' } },
      { chapterCard: { chapter: '02', title: '海风' } },
      {},
    ],
  );
  const plan = planVlogMontage(doc, input);
  const work = applyCommands(doc, plan.commands);
  expect(new Set(plan.overlays.map((o) => o.templateId)).size).toBe(6);
  expect(plan.summary.overlayCount).toBe(plan.overlays.length);
  for (const slot of ['captions', 'frame', 'letterbox']) {
    let end = 0;
    for (const o of plan.overlays.filter((o) => o.trackSlot === slot)) {
      expect(o.range.startTick).toBeGreaterThanOrEqual(end);
      end = o.range.endTick;
      if (slot === 'letterbox') continue;
      const clip = work.tracks[0]?.clips.find(
        (c) => c.range.startTick <= o.range.startTick && c.range.endTick >= end,
      );
      expect(clip).toBeDefined();
      if (!clip) throw Error('缺少包装所属镜头');
      const incoming = work.transitions.find((t) => t.toClipId === clip.id);
      const outgoing = work.transitions.find((t) => t.fromClipId === clip.id);
      expect(o.range.startTick).toBeGreaterThanOrEqual(
        clip.range.startTick + Math.max(12000, Math.ceil((incoming?.durationTicks ?? 0) / 2)),
      );
      expect(end).toBeLessThanOrEqual(
        clip.range.endTick - Math.max(18000, outgoing?.durationTicks ?? 0),
      );
    }
  }
  const firstCut = plan.summary.clips[1]?.timelineRange.startTick ?? 0;
  const note = plan.overlays.find((o) => o.title === '潮线');
  expect(plan.sfx[0]).toMatchObject({ sfxId: 'whoosh', gainDb: -4, atTick: firstCut - 10800 });
  expect(plan.sfx).toContainEqual(
    expect.objectContaining({ sfxId: 'pop', gainDb: -8, atTick: note?.range.startTick }),
  );
  expect(plan.sfx.at(-1)).toMatchObject({ sfxId: 'whoosh', gainDb: -5 });
  for (const [i, sfx] of plan.sfx.entries())
    expect(sfx.atTick - (plan.sfx[i - 1]?.atTick ?? -Infinity)).toBeGreaterThanOrEqual(120000);
  expect(
    planVlogMontage(doc, { ...input, options: { ...input.options, includeTransitionSfx: false } })
      .sfx,
  ).toEqual([]);
  const tiny = scene([0.5], {}, [{ polaroidNote: { title: '略过' }, cameraRec: {} }]);
  expect(planVlogMontage(tiny.doc, tiny.input)).toMatchObject({ overlays: [], sfx: [] });
});
