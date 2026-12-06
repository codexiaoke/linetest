import { expect, it } from 'vitest';
import { ClipSchema, type AssetRecord } from '@linetest/contracts';
import { prepareWorkScenes } from '@linetest/scene-runtime';
import { fixture } from '../../../shared/testing';
import { audioIntervals, scheduleClip } from '../audio-schedule';

async function intervals() {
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
        },
      },
    ],
    effects: [-3, -6].map((gainDb, i) => ({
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
    { id: 'bgm', kind: 'audio', title: '音乐', clips: [bgm] },
    { id: 'voice', kind: 'voice', title: '旁白', clips: [voice, silent] },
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
  );
}

it('源区间同时受素材时长与片段长度裁切，跳帧按绝对时间定位；纯文字不调度', async () => {
  const clips = await intervals();
  expect(clips).toHaveLength(2);
  const [music, voice] = clips;
  if (!music || !voice) throw Error('缺少轨道');
  expect(scheduleClip(music, 1.25)).toMatchObject({ start: 1.25, offset: 1.75, duration: 1.25 });
  expect(scheduleClip(music, 2.5)).toBeUndefined();
  expect(scheduleClip(voice, 0)).toMatchObject({
    start: 1,
    offset: 0,
    duration: 0.5,
    duck: [{ value: 1, time: 1, ramp: false }],
  });
});
it('重叠增益相加，人声起音与释放使用线性振幅，中途起播从包络当前位置开始', async () => {
  const [music] = await intervals();
  if (!music) throw Error('缺少音乐');
  const floor = 10 ** (-10 / 20);
  const plan = scheduleClip(music, 0);
  expect(plan?.duck).toEqual([
    { time: 0, value: 1, ramp: false },
    { time: 1, value: 1, ramp: false },
    { time: 1.04, value: floor, ramp: true },
    { time: 1.5, value: floor, ramp: false },
    { time: 1.66, value: 1, ramp: true },
  ]);
  expect(plan?.gains.map((p) => [p.time, p.value])).toEqual([
    [0, 1],
    [1, 10 ** (-3 / 20)],
    [1.1, 10 ** (-9 / 20)],
    [2, 1],
  ]);
  for (const t of [1.02, 1.58])
    expect(scheduleClip(music, t)?.duck[0]?.value).toBeCloseTo((1 + floor) / 2);
  expect(scheduleClip(music, 1.25)?.gains[0]?.value).toBeCloseTo(10 ** (-9 / 20));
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
  );
  expect(scheduled).toEqual([]);
});
