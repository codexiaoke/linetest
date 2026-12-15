import type { AssetUnderstanding } from '@linetest/contracts';
import { expect, it, vi } from 'vitest';
import { analyzeVlogMontage, planVlogMontage } from '../src/index.js';
import {
  applyCommands,
  bgm,
  idFactory,
  S,
  scene,
  travel,
  video,
  withQuality,
} from './vlog-montage-fixtures.js';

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
