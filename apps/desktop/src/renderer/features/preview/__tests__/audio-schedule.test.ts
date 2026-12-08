import { expect, it } from 'vitest';
import {
  ClipSchema,
  type AssetRecord,
  type EffectSpec,
  type Track,
  type WorkAudioMixConfig,
} from '@linetest/contracts';
import { prepareWorkScenes } from '@linetest/scene-runtime';
import { fixture } from '../../../shared/testing';
import { audioIntervals, scheduleClip } from '../audio-schedule';

async function intervals(
  options: {
    music?: Pick<Track, 'muted' | 'solo' | 'gainDb'>;
    voice?: Pick<Track, 'muted' | 'solo' | 'gainDb'>;
    audioMix?: WorkAudioMixConfig;
    effects?: EffectSpec[];
    playback?: unknown;
  } = {},
) {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const asset: AssetRecord = {
    id: 'tone',
    sha256: 'a'.repeat(64),
    kind: 'audio',
    location: { kind: 'archived', path: 'assets/tone.wav' },
    licenseStatus: 'owned',
    durationTicks: 180000,
  };
  const bgm = ClipSchema.parse({
    id: 'music',
    title: '配乐',
    range: { startTick: 0, endTick: 240000 },
    activeTakeId: 'a',
    takes: [
      {
        id: 'a',
        label: '配乐',
        payload: {
          kind: 'media',
          stream: 'audio',
          assetId: asset.id,
          sourceRange: { startTick: 30000, endTick: 210000 },
          playback: options.playback,
        },
      },
    ],
    effects:
      options.effects ??
      [-3, -6].map((gainDb, i) => ({
        id: 'g' + i,
        kind: 'gain',
        gainDb,
        range: { startTick: 60000 + i * 6000, endTick: 120000 },
      })),
  });
  const voice = ClipSchema.parse({
    ...bgm,
    id: 'voice',
    range: { startTick: 60000, endTick: 90000 },
    effects: [],
    takes: [
      {
        id: 'a',
        label: '旁白',
        payload: { kind: 'narration', text: '旁白', words: [], assetId: 'tone' },
      },
    ],
  });
  const silent = ClipSchema.parse({
    ...voice,
    id: 'text',
    takes: [{ id: 'a', label: '文字', payload: { kind: 'narration', text: '文字', words: [] } }],
  });
  const tracks = [
    { id: 'bgm', kind: 'audio', title: '音乐', clips: [bgm], ...options.music },
    { id: 'voice', kind: 'voice', title: '旁白', clips: [voice, silent], ...options.voice },
    { id: 'main', kind: 'main', title: '画面', clips: [], solo: true },
  ] as const;
  const timeline = {
    clips: tracks.flatMap((t) =>
      t.clips.map((c) => ({
        clipId: c.id,
        trackId: t.id,
        range: c.range,
        startFrame: 0,
        endFrame: 96,
      })),
    ),
    unresolved: [],
  };
  return audioIntervals(
    await prepareWorkScenes({ ...view.work, assets: [asset], tracks }, timeline),
    [asset],
    tracks,
    options.audioMix,
  );
}

it('源区间同时受素材时长与片段长度裁切，跳帧按绝对时间定位；纯文字不调度', async () => {
  const clips = await intervals();
  expect(clips).toHaveLength(2);
  const [music, voice] = clips;
  if (!music || !voice) throw Error('缺少轨道');
  expect(scheduleClip(music.timing, 1.25)).toMatchObject({
    start: 1.25,
    offset: 1.75,
    duration: 1.25,
  });
  expect(scheduleClip(music.timing, 2.5)).toBeUndefined();
  expect(scheduleClip(voice.timing, 0)).toMatchObject({
    start: 1,
    offset: 0,
    duration: 0.5,
    duck: [],
  });
});
it('重叠增益相加，人声起音与释放使用线性振幅，中途起播从包络当前位置开始', async () => {
  const [music] = await intervals();
  if (!music) throw Error('缺少音乐');
  const floor = 10 ** (-10 / 20);
  const plan = scheduleClip(music.timing, 0);
  expect(plan?.duck).toEqual([
    { time: 0, value: 1, ramp: false },
    { time: 1, value: 1, ramp: false },
    { time: 1.04, value: floor, ramp: true },
    { time: 1.5, value: floor, ramp: false },
    { time: 1.66, value: 1, ramp: true },
  ]);
  expect(plan?.gains.map((points) => points.map((p) => [p.time, p.value]))).toEqual([
    [
      [0, 1],
      [1, 10 ** (-3 / 20)],
      [2, 1],
    ],
    [
      [0, 1],
      [1.1, 10 ** (-6 / 20)],
      [2, 1],
    ],
  ]);
  for (const t of [1.02, 1.58])
    expect(scheduleClip(music.timing, t)?.duck[0]?.value).toBeCloseTo((1 + floor) / 2);
  expect(
    scheduleClip(music.timing, 1.25)?.gains.reduce(
      (value, points) => value * (points[0]?.value ?? 1),
      1,
    ),
  ).toBeCloseTo(10 ** (-9 / 20));
});

it('旁白或音频轨上若误放非音频素材（如无声录屏），跳过音频调度避免解码报错', async () => {
  const { view } = fixture('base');
  if (view.status === 'empty') throw Error('缺少作品');
  const videoAsset: AssetRecord = {
    id: 'silent-capture',
    sha256: 'b'.repeat(64),
    kind: 'video',
    location: { kind: 'archived', path: 'assets/captures/silent.mp4' },
    licenseStatus: 'owned',
    durationTicks: 180000,
  };
  const clip = ClipSchema.parse({
    id: 'misplaced-video',
    title: 'tmp',
    range: { startTick: 0, endTick: 120000 },
    activeTakeId: 'a',
    takes: [
      {
        id: 'a',
        label: '录屏',
        payload: { kind: 'media', stream: 'visual', assetId: videoAsset.id },
      },
    ],
  });
  const tracks = [{ id: 'voice', kind: 'voice', title: '旁白', clips: [clip] }] as const;
  const timeline = {
    clips: [{ clipId: clip.id, trackId: 'voice', range: clip.range, startFrame: 0, endFrame: 48 }],
    unresolved: [],
  };
  const scheduled = audioIntervals(
    await prepareWorkScenes({ ...view.work, assets: [videoAsset], tracks }, timeline),
    [videoAsset],
    tracks,
  );
  expect(scheduled).toEqual([]);
});

it('只按声音轨独奏，静音的独奏轨仍屏蔽其他轨，静音旁白也不再触发闪避', async () => {
  const muted = await intervals({ voice: { muted: true }, music: { gainDb: -5 } });
  expect(muted).toHaveLength(1);
  expect(muted[0]?.timing).toMatchObject({ trackGainDb: -5, startSeconds: 0 });
  expect(muted[0]?.timing).not.toHaveProperty('duckWindows');
  const musicOnly = await intervals({ music: { solo: true } });
  expect(musicOnly).toHaveLength(1);
  expect(musicOnly[0]?.timing).not.toHaveProperty('duckWindows');
  const voiceOnly = await intervals({ voice: { solo: true, gainDb: 3 } });
  expect(voiceOnly).toHaveLength(1);
  expect(voiceOnly[0]?.timing).toMatchObject({ trackGainDb: 3, startSeconds: 1 });
  expect(await intervals({ voice: { solo: true, muted: true } })).toEqual([]);
});

it('闪避按作品设置计算低点，关闭与 0 dB 均省去增益包络', async () => {
  const [music] = await intervals({ audioMix: { duckingEnabled: true, duckingGainDb: -18 } });
  if (!music) throw Error('缺少音乐');
  expect(scheduleClip(music.timing, 1.1)?.duck[0]?.value).toBeCloseTo(10 ** (-18 / 20));
  for (const audioMix of [
    { duckingEnabled: false, duckingGainDb: -18 },
    { duckingEnabled: true, duckingGainDb: 0 },
  ]) {
    const [music] = await intervals({ audioMix });
    if (!music) throw Error('缺少音乐');
    expect(scheduleClip(music.timing, 1.1)?.duck).toEqual([]);
  }
});

it('淡变过长时按比例分配，淡入或淡出中途起播时使用插值', async () => {
  const [music] = await intervals({
    effects: [
      {
        id: 'fade',
        kind: 'gain',
        gainDb: -6,
        range: { startTick: 0, endTick: 120_000 },
        fadeInTicks: 120_000,
        fadeOutTicks: 360_000,
      },
    ],
  });
  if (!music) throw Error('缺少音乐');
  const peak = 10 ** (-6 / 20);
  expect(music.timing.gains).toEqual([
    { startSeconds: 0, endSeconds: 2, gainDb: -6, fadeInSeconds: 0.5, fadeOutSeconds: 1.5 },
  ]);
  expect(scheduleClip(music.timing, 0)?.gains[0]).toEqual([
    { time: 0, value: 0, ramp: false },
    { time: 0.5, value: peak, ramp: true },
    { time: 2, value: 0, ramp: true },
    { time: 2, value: 1, ramp: false },
  ]);
  for (const time of [0.25, 1.25]) {
    const points = scheduleClip(music.timing, time)?.gains[0];
    expect(points?.[0]).toMatchObject({ time, ramp: false });
    expect(points?.[0]?.value).toBeCloseTo(peak * 0.5);
    expect(points?.[1]?.ramp).toBe(true);
  }
  expect(scheduleClip(music.timing, 2)?.gains).toEqual([]);
});

it('循环取段保持完整片段边界，起播按源区间取模并受实际解码源尾限制', async () => {
  const [music] = await intervals({
    playback: { mode: 'play', speed: 1, reverse: false, loop: true },
  });
  if (!music) throw Error('缺少音乐');
  expect(music.endSeconds).toBe(4);
  expect(scheduleClip(music.timing, 0)).toMatchObject({
    start: 0,
    offset: 0.5,
    duration: 4,
    loop: { start: 0.5, end: 3 },
  });
  expect(scheduleClip(music.timing, 2.5)).toMatchObject({ start: 2.5, offset: 0.5, duration: 1.5 });
  expect(scheduleClip(music.timing, 3.25)).toMatchObject({
    start: 3.25,
    offset: 1.25,
    duration: 0.75,
  });
  expect(scheduleClip(music.timing, 3.25, 2.5)).toMatchObject({
    start: 3.25,
    offset: 1.75,
    duration: 0.75,
    loop: { start: 0.5, end: 2.5 },
  });
  expect(scheduleClip(music.timing, 4)).toBeUndefined();
});

it.each([
  { mode: 'freeze', sourceFrame: 0 },
  { mode: 'play', speed: 2, reverse: false, loop: true },
  { mode: 'play', speed: 1, reverse: true, loop: true },
])('继续拒绝非正向原速的音频取段 %o', async (playback) => {
  await expect(intervals({ playback })).rejects.toThrow('正向原速');
});
