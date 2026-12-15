import { ClipSchema, type MediaPayload, type WorkDocument } from '@linetest/contracts';
import { executeWorkCommand } from '@linetest/core';
import { prepareWorkScenes } from '@linetest/scene-runtime';
import { expect, it } from 'vitest';
import {
  audioIntervals,
  scheduleClip,
} from '../../../../renderer/features/preview/audio-schedule.js';
import { coreDomain } from '../../../infra/ports.js';

function mix(overrides: Partial<MediaPayload> = {}) {
  const work = coreDomain.create('原声混音', '16:9');
  work.assets = ['video', 'voice', 'bgm'].map((id, i) => ({
    id,
    kind: i ? 'audio' : 'video',
    location: { kind: 'archived', path: 'assets/' + id + (i ? '.wav' : '.mp4') },
    licenseStatus: 'owned',
    sha256: String(i).repeat(64),
    durationTicks: 360000,
  }));
  const clip = (id: string, payload: unknown) =>
    ClipSchema.parse({
      id,
      title: id,
      activeTakeId: 'a',
      range: { startTick: 0, endTick: 240000 },
      takes: [{ id: 'a', label: id, payload }],
    });
  const video = clip('movie', {
    kind: 'media',
    assetId: 'video',
    sourceAudio: { mode: 'on', assetId: 'voice' },
    ...overrides,
  });
  const main = work.tracks.find((t) => t.kind === 'main');
  const audio = work.tracks.find((t) => t.kind === 'audio');
  if (!main || !audio) throw Error('缺少轨道');
  main.clips.push(video);
  audio.clips.push(clip('music', { kind: 'media', stream: 'audio', assetId: 'bgm' }));
  return { work, main, audio, video };
}
async function intervals(work: WorkDocument) {
  const prepared = await prepareWorkScenes(work, coreDomain.resolve(work));
  return audioIntervals(prepared, work.assets, work.tracks);
}

it.each([false, true])(
  '用实际命令左裁、拆分、跨轨移动，按画面入点调度原声，显式取段 %s',
  async (explicit) => {
    const { work } = mix(explicit ? { sourceRange: { startTick: 60000, endTick: 300000 } } : {});
    let next = executeWorkCommand(work, {
      type: 'trim_clip',
      clipId: 'movie',
      range: { startTick: 60000, endTick: 210000 },
    });
    next = executeWorkCommand(next, {
      type: 'split_clip',
      clipId: 'movie',
      newClipId: 'right',
      atTick: 120000,
    });
    next = executeWorkCommand(next, {
      type: 'move_clip',
      clipId: 'right',
      startTick: 0,
      trackId: 'overlay',
    });
    const voices = (await intervals(next)).filter(({ timing }) => timing.voice);
    expect(
      voices.map(({ asset, timing }) => [
        asset.id,
        timing.startSeconds,
        timing.durationSeconds,
        timing.sourceStartSeconds,
      ]),
    ).toEqual([
      ['voice', 1, 1, explicit ? 2 : 1],
      ['voice', 0, 1.5, explicit ? 3 : 2],
    ]);
    const right = voices[1];
    if (!right) throw Error('缺少后段原声');
    expect(scheduleClip(right.timing, 0.25)?.offset).toBe(explicit ? 3.25 : 2.25);
  },
);

it('主轨增益、淡变和独奏按人声处理，静音后不再闪避，锁保护跨轨独奏', async () => {
  const { work, main, video, audio } = mix();
  main.gainDb = -3;
  video.effects.push({
    id: 'fade',
    kind: 'gain',
    gainDb: -4,
    fadeInTicks: 6000,
    fadeOutTicks: 12000,
    range: { startTick: 0, endTick: 240000 },
  });
  expect(await intervals(work)).toMatchObject([
    {
      timing: {
        voice: true,
        trackGainDb: -3,
        gains: [{ gainDb: -4, fadeInSeconds: 0.1, fadeOutSeconds: 0.2 }],
      },
    },
    { timing: { duckWindows: [{ startSeconds: 0, endSeconds: 4 }] } },
  ]);
  main.muted = true;
  const muted = await intervals(work);
  expect(muted).toHaveLength(1);
  expect(muted[0]?.timing).not.toHaveProperty('duckWindows');
  main.solo = true;
  expect(await intervals(work)).toEqual([]);
  main.muted = false;
  expect((await intervals(work)).map((i) => i.asset.id)).toEqual(['voice']);
  main.solo = false;
  video.locks.locked = true;
  for (const change of [
    { trackId: audio.id, solo: true },
    { trackId: 'main', muted: true },
    { trackId: 'main', gainDb: 2 },
  ])
    expect(() => executeWorkCommand(work, { type: 'set_track_audio', ...change })).toThrow(
      '定稿锁',
    );
});

const play = { mode: 'play', speed: 1, reverse: false, loop: false } as const;
it.each<Partial<MediaPayload>>([
  { sourceAudio: undefined },
  { sourceAudio: { mode: 'off' } },
  { playback: { ...play, speed: 1.2 } },
  { playback: { ...play, reverse: true } },
  { playback: { mode: 'freeze', sourceFrame: 30 } },
  { playback: { ...play, loop: true } },
])('不播放的原声不触发独奏或闪避 %j', async (overrides) => {
  const { work, main } = mix(overrides);
  main.solo = true;
  const mixed = await intervals(work);
  expect(mixed.map((i) => i.asset.id)).toEqual(['bgm']);
  expect(mixed[0]?.timing).not.toHaveProperty('duckWindows');
});
