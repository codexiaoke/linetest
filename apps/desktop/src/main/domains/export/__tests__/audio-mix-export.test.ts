import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { WorkDocument } from '@linetest/contracts';
import { executeWorkCommand } from '@linetest/core';
import { expect, it } from 'vitest';
import { scheduleClip } from '../../../../renderer/features/preview/audio-schedule.js';
import { synthesizeBgmPreset } from '../../speech/audio/bgm-synth.js';
import { audioArgs, audioInputs, verifyFfmpegLicenseBanner } from '../media-exporter.js';
import {
  audioFiles,
  expectWebCodecsPcm,
  filterGraph,
  mixPlan,
  mixWork,
  pcmWav,
  prepare,
  renderPcm,
  testAudioFfmpeg as ffmpeg,
} from './audio-mix-helpers.js';

it('导出只混合可听轨，非声音轨独奏不影响发声，静音和非独奏旁白不参与闪避', async () => {
  const mixed = await mixPlan();
  expect(mixed.map(({ asset }) => asset.id)).toEqual(['music', 'voice']);
  expect(mixed[1]).toMatchObject({ trackGainDb: 3 });
  for (const options of [{ voiceMuted: true }, { musicSolo: true }]) {
    const plan = await mixPlan(options);
    expect(plan.map(({ asset }) => asset.id)).toEqual(['music']);
    expect(plan[0]).not.toHaveProperty('duckWindows');
  }
  expect((await mixPlan({ voiceSolo: true })).map(({ asset }) => asset.id)).toEqual(['voice']);
  const silent = await mixPlan({ voiceMuted: true, voiceSolo: true });
  expect(silent).toEqual([]);
  expect(audioArgs(audioFiles(silent), undefined)).toEqual(['-map', '0:v:0', '-an']);
});

it('FFmpeg 按源区间循环后准确裁长，并使用轨道增益、线性淡变及自定义闪避', async () => {
  const plan = await mixPlan({ audioMix: { duckingEnabled: true, duckingGainDb: -18 } });
  expect(plan[0]).toMatchObject({
    startSeconds: 0.5,
    durationSeconds: 2,
    sourceStartSeconds: 0.25,
    sourceDurationSeconds: 0.5,
    loop: true,
    trackGainDb: -4,
    duckGainDb: -18,
    gains: [
      { startSeconds: 0, endSeconds: 2, gainDb: -6, fadeInSeconds: 0.5, fadeOutSeconds: 0.25 },
    ],
    duckWindows: [{ startSeconds: 1.5, endSeconds: 1.75 }],
  });
  const graph = filterGraph(audioArgs(audioFiles(plan), undefined));
  expect(graph).toContain('atrim=start_sample=12000:end_sample=36000,asetpts=N/SR/TB');
  expect(graph).toContain(
    'aloop=loop=-1:size=24000,atrim=start_sample=0:end_sample=96000,asetpts=N/SR/TB',
  );
  expect(graph).toContain('val(0)');
  expect(graph).toContain('val(1)');
  expect(graph?.match(/:c=stereo/g)).toHaveLength(2);
  expect(graph).toContain('volume=-4dB');
  expect(graph).toContain('volume=3dB');
  expect(graph).toContain('min(clip((t-0)/0.5,0,1),clip((2-t)/0.25,0,1))');
  expect(graph).toContain('1-' + (1 - 10 ** (-18 / 20)) + '*clip');
  expect(graph).toContain('adelay=24000S:all=1');
  for (const audioMix of [
    { duckingEnabled: false, duckingGainDb: -18 },
    { duckingEnabled: true, duckingGainDb: 0 },
  ]) {
    const plan = await mixPlan({ audioMix });
    expect(plan[0]).not.toHaveProperty('duckWindows');
    expect(filterGraph(audioArgs(audioFiles(plan), undefined))?.match(/:c=same/g)).toHaveLength(1);
  }
});

it.skipIf(!ffmpeg)('实际 FFmpeg 输出保留双声道，在多次循环中匹配各区间振幅与样本总数', async () => {
  if (!ffmpeg) return;
  verifyFfmpegLicenseBanner(execFileSync(ffmpeg, ['-version'], { encoding: 'utf8' }));
  const root = mkdtempSync(join(tmpdir(), 'lt-wave1c-audio-'));
  try {
    const { wav } = synthesizeBgmPreset('tech_pulse');
    writeFileSync(join(root, 'music.wav'), wav);
    const silent = Buffer.from(wav);
    silent.fill(0, 44);
    writeFileSync(join(root, 'voice.wav'), silent);
    const plan = await mixPlan({ audioMix: { duckingEnabled: true, duckingGainDb: -18 } });
    const args = audioArgs(audioFiles(plan, root), undefined);
    const pcm = renderPcm(ffmpeg, args);
    expect(pcm.length).toBe(2.5 * 48_000 * 8);
    const duck = 10 ** (-18 / 20);
    for (const [frame, fade, voiceFactor] of [
      [6000, 0, 1],
      [30001, 6001 / 24000, 1],
      [48031, 1, 1],
      [72031, 1, 1 - ((1 - duck) * 31) / 1920],
      [75531, 1, duck],
      [84031, 1, duck + ((1 - duck) * 31) / 7680],
      [90031, 1, duck + ((1 - duck) * 6031) / 7680],
      [114031, 5969 / 12000, 1],
    ] as const) {
      for (const channel of [0, 1]) {
        const sourceFrame = 12000 + (Math.max(0, frame - 24000) % 24000);
        const dry = wav.readInt16LE(44 + sourceFrame * 4 + channel * 2) / 32768;
        const expected = frame < 24000 ? 0 : dry * fade * voiceFactor * 10 ** (-10 / 20);
        expect(pcm.readFloatLE((frame * 2 + channel) * 4)).toBeCloseTo(expected, 6);
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.skipIf(!ffmpeg).each([undefined, 60_000, 'ffmpeg'] as const)(
  '实际 FFmpeg 将 0.5 单声道原幅复制到左右，按解码 EOF 闪避（%s）',
  async (registeredDuration) => {
    if (!ffmpeg) return;
    verifyFfmpegLicenseBanner(execFileSync(ffmpeg, ['-version'], { encoding: 'utf8' }));
    const root = mkdtempSync(join(tmpdir(), 'lt-audio-voice-'));
    try {
      const work = mixWork({ audioMix: { duckingEnabled: true, duckingGainDb: -12 } });
      const [music, voice] = work.assets;
      const [musicTrack, voiceTrack] = work.tracks.slice(1);
      const bgm = musicTrack?.clips[0];
      if (!music || !voice || !musicTrack || !voiceTrack || !bgm) throw Error('缺少混音夹具');
      const voiceFile = registeredDuration === 'ffmpeg' ? 'voice.bin' : 'voice.wav';
      voice.durationTicks = typeof registeredDuration === 'number' ? registeredDuration : undefined;
      voice.location = { kind: 'archived', path: 'assets/' + voiceFile };
      delete musicTrack.gainDb;
      delete voiceTrack.gainDb;
      bgm.effects = [];
      mkdirSync(join(root, 'assets'));
      writeFileSync(
        join(root, 'assets/music.wav'),
        pcmWav(2, 48_000, (_, ch) => (ch ? -8192 : 4096)),
      );
      writeFileSync(
        join(root, 'assets', voiceFile),
        pcmWav(1, 6_000, () => 16_384),
      );
      const signal = new AbortController().signal;
      const inputs = await audioInputs(work, await prepare(work), root, {
        signal,
        ffmpeg: { command: ffmpeg, env: process.env, source: 'configured' },
      });
      expect(inputs[0]?.clip.duckWindows).toEqual([{ startSeconds: 1.5, endSeconds: 1.625 }]);
      const pcm = renderPcm(ffmpeg, audioArgs(inputs, undefined));
      const floor = 10 ** (-12 / 20);
      for (const [frame, voiceLevel, duck] of [
        [65_000, 0, 1],
        [72_000, 0.5, 1],
        [76_800, 0.5, floor],
        [78_000, 0, floor],
        [81_840, 0, (floor + 1) / 2],
        [86_000, 0, 1],
      ] as const) {
        expect(pcm.readFloatLE(frame * 8)).toBeCloseTo(voiceLevel + 0.125 * duck, 6);
        expect(pcm.readFloatLE(frame * 8 + 4)).toBeCloseTo(voiceLevel - 0.25 * duck, 6);
      }
      if (registeredDuration === undefined) {
        await expectWebCodecsPcm(
          root,
          await audioInputs(work, await prepare(work), root, { signal }),
          -12,
          pcm,
        );
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  25_000,
);

it.skipIf(!ffmpeg)(
  '实际 FFmpeg 在早于登记时长的源尾循环，拆分和左裁仍与预览定位相同',
  async () => {
    if (!ffmpeg) return;
    verifyFfmpegLicenseBanner(execFileSync(ffmpeg, ['-version'], { encoding: 'utf8' }));
    const root = mkdtempSync(join(tmpdir(), 'lt-audio-loop-'));
    try {
      const work = mixWork({ voiceMuted: true });
      const track = work.tracks.find(({ id }) => id === 'audio');
      const bgm = track?.clips[0];
      if (!track || !bgm) throw Error('缺少配乐');
      delete track.gainDb;
      bgm.effects = [];
      mkdirSync(join(root, 'assets'));
      const sample = (frame: number, ch: number) => (ch ? -1 : 1) * (frame % 7919);
      writeFileSync(join(root, 'assets/music.wav'), pcmWav(2, 28_800, sample));
      const signal = new AbortController().signal;
      const input = async (doc: WorkDocument) =>
        audioInputs(doc, await prepare(doc), root, { signal });
      const unsplit = renderPcm(ffmpeg, audioArgs(await input(work), undefined));
      // 素材、播放头和片段在同一 48 kHz 网格上对齐，包括落在样本之间的切点。
      const atTick = 82_501;
      const split = executeWorkCommand(work, {
        type: 'split_clip',
        clipId: 'music',
        newClipId: 'right',
        atTick,
      });
      const trimmed = executeWorkCommand(work, {
        type: 'trim_clip',
        clipId: 'music',
        range: { startTick: atTick, endTick: 102_000 },
      });
      const splitInputs = await input(split);
      expect(renderPcm(ffmpeg, audioArgs(splitInputs, undefined))).toEqual(unsplit);
      const shortInputs = await input(trimmed);
      const [short] = shortInputs;
      if (!short) throw Error('缺少裁剪音频');
      expect(short.clip.durationSeconds).toBeLessThan(short.clip.sourceDurationSeconds);
      const args = audioArgs(shortInputs, undefined);
      expect(filterGraph(args)).toContain(
        'aloop=loop=-1:size=24000,atrim=start_sample=42001:end_sample=57600',
      );
      const actual = renderPcm(ffmpeg, args);
      const startFrame = 66_001;
      expect(actual.length).toBe(81_600 * 8);
      expect(actual.subarray(startFrame * 8)).toEqual(
        unsplit.subarray(startFrame * 8, actual.length),
      );
      const preview = scheduleClip(short.clip, short.clip.startSeconds, 0.6);
      expect(preview?.offset).toBe(20_401 / 48_000);
      expect(actual.readFloatLE(startFrame * 8)).toBe(sample(20_401, 0) / 32_768);
      expect(actual.readFloatLE((startFrame + 8_399) * 8)).toBe(sample(12_000, 0) / 32_768);
      await expectWebCodecsPcm(root, splitInputs, 0, unsplit);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  25_000,
);
