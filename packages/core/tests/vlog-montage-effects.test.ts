import { expect, it } from 'vitest';
import { analyzeVlogMontage, planVlogMontage, type VlogMontageInput } from '../src/index.js';
import { asset, clip, track } from './fixtures.js';
import { ambience, applyCommands, music, S, scene } from './vlog-montage-fixtures.js';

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
        endTick: length < 1 ? S + 30000 : 4 * S,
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
    track('audio', 'audio', { ...locked, id: '声音' }),
    track('spare', 'audio'),
  ];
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

it('六套包装各守其槽位、避开转场，微音效跟随实际入场并至少相隔两秒', () => {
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
  const edited = applyCommands(doc, plan.commands);
  expect(new Set(plan.overlays.map((o) => o.templateId)).size).toBe(5);
  expect(
    plan.overlays.some((o) => o.templateId === 'overlay_vlog_title' && o.props.chapter === '02'),
  ).toBe(true);
  expect(plan.summary.overlayCount).toBe(plan.overlays.length);
  for (const slot of ['captions', 'frame', 'letterbox']) {
    let end = 0;
    for (const o of plan.overlays.filter((o) => o.trackSlot === slot)) {
      expect(o.range.startTick).toBeGreaterThanOrEqual(end);
      end = o.range.endTick;
      if (slot === 'letterbox') continue;
      const found = edited.tracks[0]?.clips.find(
        (c) => c.range.startTick <= o.range.startTick && c.range.endTick >= end,
      );
      expect(found).toBeDefined();
      if (!found) throw Error('缺少包装所属镜头');
      const incoming = edited.transitions.find((t) => t.toClipId === found.id);
      const outgoing = edited.transitions.find((t) => t.fromClipId === found.id);
      expect(o.range.startTick).toBeGreaterThanOrEqual(
        found.range.startTick + Math.max(12000, incoming?.durationTicks ?? 0),
      );
      expect(end).toBe(found.range.endTick - Math.max(0, 18000 - (outgoing?.durationTicks ?? 0)));
    }
  }
  const firstCut = plan.summary.clips[1]?.timelineRange.startTick ?? 0;
  const note = plan.overlays.find((o) => o.title === '潮线');
  expect(plan.overlays.find((o) => o.title === '靠岸')?.range.startTick).toBe(firstCut + 21000);
  expect(plan.sfx[0]).toMatchObject({
    sfxId: 'whoosh',
    gainDb: -4,
    atTick: firstCut + 21000 - 10800,
  });
  expect(plan.sfx).toContainEqual(
    expect.objectContaining({ sfxId: 'pop', gainDb: -8, atTick: note?.range.startTick }),
  );
  const lastCut = plan.summary.clips.at(-1)?.timelineRange.startTick ?? 0;
  expect(plan.sfx.at(-1)).toMatchObject({
    sfxId: 'whoosh',
    gainDb: -5,
    atTick: lastCut + 18000 - 10800,
  });
  for (const [i, sfx] of plan.sfx.entries())
    expect(sfx.atTick - (plan.sfx[i - 1]?.atTick ?? -Infinity)).toBeGreaterThanOrEqual(120000);
  expect(
    planVlogMontage(doc, { ...input, options: { ...input.options, includeTransitionSfx: false } })
      .sfx,
  ).toEqual([]);
  const tiny = scene([0.5], {}, [{ polaroidNote: { title: '略过' }, cameraRec: {} }]);
  expect(planVlogMontage(tiny.doc, tiny.input)).toMatchObject({ overlays: [], sfx: [] });
});

it('短镜头留够 0.6 秒才上装饰，少一个刻度也不提前到转场内', () => {
  const plan = (sourceTicks: number) => {
    const { doc, input } = scene([10, sourceTicks / S], {}, [
      {},
      { speed: 0.5, transitionKind: 'film_flash', cameraRec: {} },
    ]);
    return planVlogMontage(doc, input);
  };
  const exact = plan(27000);
  const cut = exact.summary.clips[1]?.timelineRange.startTick ?? 0;
  expect(exact.overlays).toMatchObject([
    {
      templateId: 'overlay_camera_rec',
      range: { startTick: cut + 18000, endTick: cut + 54000 },
    },
  ]);
  expect(plan(26999).overlays).toEqual([]);
  expect(plan(26999).sfx[0]?.atTick).toBe(cut + 17999 - 10800);
});
