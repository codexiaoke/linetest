import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ClipSchema, type WorkDocument } from '@linetest/contracts';
import { executeWorkCommand } from '@linetest/core';
import { expect, it } from 'vitest';
import { scheduleClip } from '../../../../renderer/features/preview/audio-schedule.js';
import {
  audioArgs,
  audioInputs,
  planAudioInputs,
  sliceAudioInputsForWindow,
  uploadAudioClips,
} from '../media-exporter.js';
import {
  expectWebCodecsPcm,
  mixWork,
  pcmWav,
  prepare,
  renderPcm,
  testAudioFfmpeg as ffmpeg,
} from './audio-mix-helpers.js';

it.skipIf(!ffmpeg)(
  '共享原声的两段旁白按源样本混音，闪避分别止于取段末尾和解码末尾',
  async () => {
    if (!ffmpeg) return;
    const root = mkdtempSync(join(tmpdir(), 'lt-voice-slices-'));
    try {
      const work = mixWork({ audioMix: { duckingEnabled: true, duckingGainDb: -12 } });
      const [, musicTrack, voiceTrack] = work.tracks;
      const voice = work.assets[1];
      const music = musicTrack?.clips[0];
      if (!musicTrack || !voiceTrack || !voice || !music) throw Error('缺少混音夹具');
      voice.durationTicks = 120_000;
      delete musicTrack.gainDb;
      delete voiceTrack.gainDb;
      music.effects = [];
      voiceTrack.clips = [7_500, 90_000].map((sourceStart, i) => {
        const startTick = 30_000 + i * 60_000;
        return ClipSchema.parse({
          id: 'slice-' + i,
          title: '原声切片',
          activeTakeId: 'a',
          range: { startTick, endTick: startTick + 30_000 },
          takes: [
            {
              id: 'a',
              label: '口播',
              payload: {
                kind: 'narration',
                assetId: voice.id,
                words: [],
                text: '口播',
                sourceRange: {
                  startTick: sourceStart,
                  endTick: sourceStart + (i ? 30_000 : 15_000),
                },
              },
            },
          ],
        });
      });
      mkdirSync(join(root, 'assets'));
      // 左声道只放旁白，右声道只放底乐，分别核对取段内容及闪避振幅。
      const sample = (frame: number) => {
        const hz = frame < 18_000 ? 440 : frame >= 72_000 ? 880 : 0;
        return Math.round(4096 * Math.sin((2 * Math.PI * hz * frame) / 48_000));
      };
      writeFileSync(
        join(root, 'assets/music.wav'),
        pcmWav(2, 48_000, (_, ch) => (ch ? 8192 : 0)),
      );
      writeFileSync(
        join(root, 'assets/voice.wav'),
        pcmWav(2, 84_000, (frame, ch) => (ch ? 0 : sample(frame))),
      );
      const prepared = await prepare(work);
      const plan = planAudioInputs(work, prepared);
      expect(plan.slice(1)).toMatchObject([
        { sourceStartSeconds: 0.125, sourceDurationSeconds: 0.25, voice: true },
        { sourceStartSeconds: 1.5, sourceDurationSeconds: 0.5, voice: true },
      ]);
      expect(plan.slice(1).map((clip) => scheduleClip(clip, 0, 1.75))).toMatchObject([
        { start: 0.5, offset: 0.125, duration: 0.25 },
        { start: 1.5, offset: 1.5, duration: 0.25 },
      ]);
      const signal = new AbortController().signal;
      const inputs = await audioInputs(work, prepared, root, {
        signal,
        ffmpeg: { command: ffmpeg, source: 'configured', env: process.env },
      });
      expect(inputs[0]?.clip.duckWindows).toEqual([
        { startSeconds: 0.5, endSeconds: 0.75 },
        { startSeconds: 1.5, endSeconds: 1.75 },
      ]);
      const pcm = renderPcm(ffmpeg, audioArgs(inputs, undefined));
      expect(pcm.length).toBe(120_000 * 8);
      for (let frame = 0; frame < 120_000; frame++) {
        const value =
          frame >= 24_000 && frame < 36_000
            ? sample(frame - 18_000)
            : frame >= 72_000 && frame < 84_000
              ? sample(frame)
              : 0;
        const actual = pcm.readFloatLE(frame * 8);
        if (actual !== value / 32_768) expect(actual, '旁白样本 ' + frame).toBe(value / 32_768);
      }
      const floor = 10 ** (-12 / 20);
      for (const [frame, gain] of [
        [28_000, floor],
        [39_840, (floor + 1) / 2],
        [48_000, 1],
        [76_000, floor],
        [87_840, (floor + 1) / 2],
        [96_000, 1],
      ] as const) {
        expect(pcm.readFloatLE(frame * 8 + 4)).toBeCloseTo(0.25 * gain, 6);
      }
      await expectWebCodecsPcm(root, await audioInputs(work, prepared, root, { signal }), -12, pcm);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  25_000,
);

it.skipIf(!ffmpeg)(
  '原声尾部可拉回，非整样本切点前后 PCM 连续且共享录音仅上传解码一次',
  async () => {
    if (!ffmpeg) return;
    const ffmpegBin = ffmpeg;
    const root = mkdtempSync(join(tmpdir(), 'lt-voice-sample-cut-'));
    try {
      const work = mixWork({ voiceSolo: true });
      const track = work.tracks.find((t) => t.kind === 'voice');
      const voice = track?.clips[0];
      const payload = voice?.takes[0]?.payload;
      const asset = work.assets.find((a) => a.id === 'voice');
      if (!track || !voice || payload?.kind !== 'narration' || !asset) throw Error('缺少旁白夹具');
      delete track.gainDb;
      const endTick = 150_000;
      voice.range = { startTick: 0, endTick };
      const sample = (i: number) => (i % 8_191) + 1;
      const wav = pcmWav(1, 1_100_000, sample);
      asset.durationTicks = 1_375_000;
      mkdirSync(join(root, 'assets'));
      writeFileSync(join(root, asset.location.path), wav);
      const signal = new AbortController().signal;
      const input = async (doc: WorkDocument) =>
        audioInputs(doc, await prepare(doc), root, { signal });
      const render = async (doc: WorkDocument) =>
        renderPcm(ffmpegBin, audioArgs(await input(doc), undefined));
      for (const origin of [0, 1]) {
        if (origin) payload.sourceRange = { startTick: origin, endTick: origin + endTick };
        const whole = await render(work);
        expect(whole.length).toBe(120_000 * 8);
        const trim = (doc: WorkDocument, end: number) =>
          executeWorkCommand(doc, {
            type: 'trim_clip',
            clipId: voice.id,
            range: { startTick: 0, endTick: end },
          });
        expect((await render(trim(trim(work, 30_002), endTick))).equals(whole)).toBe(true);
        const split = executeWorkCommand(work, {
          type: 'split_clip',
          clipId: voice.id,
          atTick: 30_002,
          newClipId: 'right',
        });
        const inputs = await input(split);
        const plans = inputs.map(({ clip }) => scheduleClip(clip, 0));
        expect(Math.ceil((plans[0]?.duration ?? 0) * 48_000)).toBe(24_002);
        const right = plans[1];
        if (!right) throw Error('缺少切点后的旁白计划');
        expect(right.start).toBe(24_002 / 48_000);
        expect(right.offset).toBe((origin + 24_002) / 48_000);
        const pcm = renderPcm(ffmpeg, audioArgs(inputs, undefined));
        expect(pcm.equals(whole)).toBe(true);
        expect(pcm.readFloatLE(24_002 * 8)).toBe(sample(origin + 24_002) / 32_768);
        // 窗口从切点前两刻度开始，左段最后两个样本仍属于这次区间导出。
        for (const start of [0.5, (7 * 1001) / 30_000]) {
          const window = sliceAudioInputsForWindow(inputs, start, 1);
          const expected = whole.subarray(Math.round(start * 48_000) * 8, 48_000 * 8);
          expect(renderPcm(ffmpeg, audioArgs(window, undefined)).equals(expected)).toBe(true);
        }
        if (origin) {
          const chunks: Uint8Array[] = [];
          const ids: number[] = [];
          await uploadAudioClips(
            inputs,
            async (method, ...args) => {
              if (method === 'loadAudioSourceChunk' && args[2] instanceof Uint8Array) {
                chunks.push(args[2].slice());
              }
              if (method === 'addAudioClip' && typeof args[1] === 'number') ids.push(args[1]);
            },
            signal,
          );
          expect(chunks.map((c) => c.byteLength)).toEqual([
            2 * 1024 * 1024,
            wav.length - 2 * 1024 * 1024,
          ]);
          expect(Buffer.concat(chunks).equals(wav)).toBe(true);
          expect(ids).toEqual([0, 0]);
          await expectWebCodecsPcm(root, inputs, 0, pcm);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  25_000,
);
