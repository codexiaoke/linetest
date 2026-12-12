import { expect, it } from 'vitest';
import { z } from 'zod';
import {
  DesktopRequestSchema,
  VlogLetterboxSpecSchema,
  VlogLocationStampSpecSchema,
  VlogMontageClipInputSchema,
  VlogMontageOptionsSchema,
  VlogMontagePaceSchema,
  VlogMontagePreviewClipSchema,
  VlogMontagePreviewSchema,
  VlogMontageRoleSchema,
  VlogOpeningTitleSpecSchema,
  VlogTransitionStyleSchema,
} from '../src/index.js';

const clips = [{ assetId: '海边' }];
it('可通过导演工具桥现有的 JSON Schema 导出入口', () => {
  expect(z.toJSONSchema(VlogMontageOptionsSchema)).toMatchObject({
    type: 'object',
    additionalProperties: false,
  });
});
it('解析剪辑与混音默认值，外部音乐只与显式非空预设互斥', () => {
  expect(VlogMontageOptionsSchema.parse({ clips })).toMatchObject({
    clips: [{ assetId: '海边', speed: 1 }],
    pace: 'coastal_vlog',
    colorGrade: 'coastal_film',
    colorIntensity: 0.85,
    transitionStyle: 'smooth',
    gentleMotion: true,
    bgmPresetId: 'coastal_breeze',
    includeOceanAmbience: true,
    includeTransitionSfx: true,
    bgmGainDb: 8,
    ambienceGainDb: -2,
  });
  for (const choice of [
    { bgmAssetId: 'music' },
    { bgmAssetId: 'music', bgmPresetId: null },
    { bgmPresetId: null },
  ]) {
    expect(VlogMontageOptionsSchema.parse({ clips, ...choice })).toMatchObject(choice);
  }
  expect(
    VlogMontageOptionsSchema.safeParse({
      clips,
      bgmAssetId: 'music',
      bgmPresetId: 'coastal_breeze',
    }).success,
  ).toBe(false);
  expect(
    VlogMontageOptionsSchema.parse({ clips, colorGrade: null, includeOceanAmbience: false }),
  ).toMatchObject({ colorGrade: null, includeOceanAmbience: false });
});
it('限定节奏、叙事角色与转场风格', () => {
  expect(VlogMontagePaceSchema.options).toEqual(['relaxed', 'coastal_vlog', 'highlight_fast']);
  expect(VlogMontageRoleSchema.options).toEqual([
    'establish',
    'detail',
    'action',
    'climax',
    'closing',
  ]);
  expect(VlogTransitionStyleSchema.options).toEqual(['clean', 'smooth', 'cinema']);
  for (const schema of [VlogMontagePaceSchema, VlogMontageRoleSchema, VlogTransitionStyleSchema])
    expect(schema.safeParse('other').success).toBe(false);
});
it('限定包装文字、位置及宽银幕黑边上下界', () => {
  const stamp = {
    location: '海'.repeat(20),
    timeLabel: '晨'.repeat(16),
    caption: '浪'.repeat(24),
    placement: 'bottom_left',
  };
  const title = {
    title: '海'.repeat(18),
    subtitle: '风'.repeat(36),
    meta: '夜'.repeat(28),
    placement: 'center',
  };
  const bars = {
    caption: '海'.repeat(32),
    dateStamp: '晨'.repeat(18),
    barHeightRatio: 0.14,
    barOpacity: 1,
  };
  expect(VlogLocationStampSpecSchema.parse(stamp)).toEqual(stamp);
  expect(VlogOpeningTitleSpecSchema.parse(title)).toEqual(title);
  expect(VlogLetterboxSpecSchema.parse(bars)).toEqual(bars);
  for (const key of ['location', 'timeLabel', 'caption'] as const)
    expect(
      VlogLocationStampSpecSchema.safeParse({ ...stamp, [key]: stamp[key] + '典' }).success,
    ).toBe(false);
  for (const key of ['title', 'subtitle', 'meta'] as const)
    expect(
      VlogOpeningTitleSpecSchema.safeParse({ ...title, [key]: title[key] + '典' }).success,
    ).toBe(false);
  for (const bad of [
    { caption: '海'.repeat(33) },
    { dateStamp: '晨'.repeat(19) },
    { barHeightRatio: 0.059 },
    { barHeightRatio: 0.141 },
    { barOpacity: 0.54 },
    { barOpacity: 1.1 },
    { filmStock: '字'.repeat(25) },
    { bytes: [0] },
  ])
    expect(VlogLetterboxSpecSchema.safeParse(bad).success).toBe(false);
  expect(VlogLetterboxSpecSchema.parse({ barHeightRatio: 0.06, barOpacity: 0.55 })).toBeDefined();
  expect(VlogLocationStampSpecSchema.safeParse({ ...stamp, placement: 'center' }).success).toBe(
    false,
  );
  expect(
    VlogOpeningTitleSpecSchema.safeParse({ ...title, placement: 'bottom_right' }).success,
  ).toBe(false);
});
it('拒绝越界的镜头、速率、时长、增益和轨道标识', () => {
  expect(
    VlogMontageClipInputSchema.parse({ assetId: 'v', title: ' 海 ', speed: 0.5, colorGrade: null }),
  ).toMatchObject({ title: '海', colorGrade: null });
  for (const invalid of [
    { speed: 0.49 },
    { speed: 2.01 },
    { title: ' ' },
    { title: '海'.repeat(41) },
    { assetId: ' ' },
    { role: 'end' },
    { sourceRange: { startTick: 4, endTick: 4 } },
    { gentleZoom: 1 },
    { colorGrade: '蓝色' },
    { path: '视频' },
  ])
    expect(VlogMontageClipInputSchema.safeParse({ assetId: 'v', ...invalid }).success).toBe(false);
  for (const invalid of [
    { clips: [] },
    { clips: Array(41).fill(clips[0]) },
    { targetDurationTicks: 179999 },
    { targetDurationTicks: 10800001 },
    { startTick: -1 },
    { startTick: 0.5 },
    { bgmGainDb: -31 },
    { bgmGainDb: 15 },
    { ambienceGainDb: -37 },
    { ambienceGainDb: 7 },
    { colorIntensity: -0.1 },
    { colorIntensity: 1.01 },
    { audioTrackId: ' ' },
    { ambienceTrackId: '' },
    { mainTrackId: '' },
    { overlayTrackId: '' },
    { extra: 1 },
  ])
    expect(VlogMontageOptionsSchema.safeParse({ clips, ...invalid }).success).toBe(false);
  expect(
    VlogMontageOptionsSchema.safeParse({
      clips: Array(40).fill({ assetId: 'v', speed: 2 }),
      targetDurationTicks: 10800000,
      startTick: 0,
      bgmGainDb: 14,
      ambienceGainDb: 6,
      mainTrackId: 'main',
      audioTrackId: 'a',
      ambienceTrackId: 'b',
      overlayTrackId: 'overlay',
    }).success,
  ).toBe(true);
});
it('摘要与每镜只接受公开字段，拒绝素材路径、关键帧文件和字节数据', () => {
  const range = { startTick: 0, endTick: 60000 };
  const shot = {
    index: 0,
    assetId: 'v',
    title: '细浪',
    role: 'detail',
    sourceRange: range,
    timelineRange: range,
    speed: 1,
    colorGrade: null,
    gentleZoom: false,
    transitionKind: null,
  };
  const preview = {
    clipCount: 1,
    totalDurationTicks: 60000,
    ...range,
    bpm: null,
    beatSynced: false,
    colorGrade: null,
    transitionCount: 0,
    overlayCount: 0,
    bgmLabel: null,
    ambienceEnabled: false,
    clips: [shot],
  };
  expect(VlogMontagePreviewSchema.parse(preview)).toEqual(preview);
  for (const extra of [
    { path: '/private/video.mp4' },
    { location: { kind: 'external', path: '/mnt/private.mov' } },
    { bytes: [17] },
  ]) {
    expect(VlogMontagePreviewSchema.safeParse({ ...preview, ...extra }).success).toBe(false);
    expect(
      VlogMontagePreviewSchema.safeParse({ ...preview, clips: [{ ...shot, ...extra }] }).success,
    ).toBe(false);
  }
  expect(
    VlogMontagePreviewClipSchema.safeParse({ ...shot, title: '/private/原片.mov' }).success,
  ).toBe(false);
  expect(
    VlogMontagePreviewSchema.safeParse({ ...preview, bgmLabel: 'assets/音乐.wav' }).success,
  ).toBe(false);
  expect(VlogMontagePreviewClipSchema.safeParse({ ...shot, transitionKind: 'spin' }).success).toBe(
    false,
  );
  for (const invalid of [
    { clipCount: 0 },
    { totalDurationTicks: 0 },
    { startTick: -1 },
    { bpm: 0 },
    { transitionCount: -1 },
    { overlayCount: 0.3 },
  ])
    expect(VlogMontagePreviewSchema.safeParse({ ...preview, ...invalid }).success).toBe(false);
});

it('工作台直接粗剪保留默认值、严格字段和音乐互斥校验', () => {
  const request = { type: 'apply_vlog_montage', clips };
  expect(DesktopRequestSchema.parse(request)).toEqual({
    ...VlogMontageOptionsSchema.parse({ clips }),
    type: request.type,
  });
  expect(DesktopRequestSchema.parse({ ...request, bgmAssetId: 'song' })).not.toHaveProperty(
    'bgmPresetId',
  );
  for (const invalid of [
    { clips: [] },
    { bgmPresetId: 'sunset_lofi', bgmAssetId: 'song' },
    { path: '/private/file' },
  ]) {
    expect(DesktopRequestSchema.safeParse({ ...request, ...invalid }).success).toBe(false);
  }
});

it('导演与桌面端共用单镜包装、转场覆盖及可关闭的微音效', () => {
  const clip = {
    assetId: '海边',
    transitionKind: 'whip_pan',
    cameraRec: {},
    polaroidNote: { title: '渡口', tiltDegrees: -6 },
    chapterCard: { chapter: '02', title: '黄昏' },
  };
  const input = {
    clips: [clip],
    letterbox: { filmStock: 'KODAK 5207 · 24FPS' },
    includeTransitionSfx: false,
  };
  expect(DesktopRequestSchema.parse({ type: 'apply_vlog_montage', ...input })).toMatchObject(input);
  for (const invalid of [
    { transitionKind: 'invalid' },
    { cameraRec: { timecodeOffsetSec: -1 } },
    { cameraRec: { path: 'camera.mov' } },
    { polaroidNote: { title: '渡口', tiltDegrees: 7 } },
    { chapterCard: { chapter: '02' } },
    { polaroidNote: { title: '字'.repeat(17) } },
  ])
    expect(VlogMontageClipInputSchema.safeParse({ assetId: '海边', ...invalid }).success).toBe(
      false,
    );
});
