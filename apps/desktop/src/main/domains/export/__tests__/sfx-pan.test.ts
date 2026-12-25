import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { testFfmpeg } from '../../../__tests__/fixtures/asset-analysis-fixtures.js';
import { mixFilterArgs } from '../video/audio-mix-args.js';
import type { AudioInput } from '../video/types.js';
import { pcmWav, testAudioFfmpeg } from './audio-mix-helpers.js';
import { createTempTracker } from './export-test-helpers.js';

const ffmpeg = testAudioFfmpeg ?? testFfmpeg;
const tracker = createTempTracker('lt-sfx-pan-');
afterEach(() => tracker.cleanup());

function channelRms(pcm: Float32Array, startFrame: number, endFrame: number) {
  let l = 0;
  let r = 0;
  const count = Math.max(1, endFrame - startFrame);
  for (let i = startFrame; i < endFrame; i++) {
    const lv = pcm[i * 2] ?? 0;
    const rv = pcm[i * 2 + 1] ?? 0;
    l += lv * lv;
    r += rv * rv;
  }
  return { left: Math.sqrt(l / count), right: Math.sqrt(r / count) };
}

describe('P2 音效立体声声像平移（FFmpeg aeval 混音）', () => {
  it('mixFilterArgs 为静态与扫频 pan 注入立体声 aeval 表达式，零偏移时省略', () => {
    const baseClip = {
      startSeconds: 0,
      durationSeconds: 1,
      sourceStartSeconds: 0,
      sourceDurationSeconds: 1,
      voice: false,
    };
    const staticInput: AudioInput = {
      path: '/tmp/a.wav',
      clip: {
        ...baseClip,
        gains: [
          {
            startSeconds: 0,
            endSeconds: 1,
            gainDb: 0,
            fadeInSeconds: 0,
            fadeOutSeconds: 0,
            pan: -0.8,
          },
        ],
      },
    };
    const rampInput: AudioInput = {
      path: '/tmp/b.wav',
      clip: {
        ...baseClip,
        gains: [
          {
            startSeconds: 0,
            endSeconds: 1,
            gainDb: 0,
            fadeInSeconds: 0,
            fadeOutSeconds: 0,
            pan: [-0.9, 0.9],
          },
        ],
      },
    };
    const centeredInput: AudioInput = {
      path: '/tmp/c.wav',
      clip: {
        ...baseClip,
        gains: [
          {
            startSeconds: 0,
            endSeconds: 1,
            gainDb: 0,
            fadeInSeconds: 0,
            fadeOutSeconds: 0,
            pan: 0,
          },
        ],
      },
    };
    expect(mixFilterArgs([staticInput], 0, []).join(' ')).toContain('cos((-0.8+1)*PI/2)');
    expect(mixFilterArgs([rampInput], 0, []).join(' ')).toContain('clip(-0.9+(1.8)*');
    expect(mixFilterArgs([centeredInput], 0, []).join(' ')).not.toContain('*PI/2');
  });

  it.skipIf(!ffmpeg)(
    '真实 FFmpeg 执行 [-1, 1] 声像扫频时，前段能量集中在左声道、尾段集中在右声道',
    () => {
      if (!ffmpeg) return;
      const dir = tracker.temporary();
      const wavPath = join(dir, 'center.wav');
      const sampleRate = 48_000;
      writeFileSync(
        wavPath,
        pcmWav(1, sampleRate, (i) => Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 12_000),
      );
      const input: AudioInput = {
        path: wavPath,
        clip: {
          startSeconds: 0,
          durationSeconds: 1,
          sourceStartSeconds: 0,
          sourceDurationSeconds: 1,
          voice: false,
          gains: [
            {
              startSeconds: 0,
              endSeconds: 1,
              gainDb: 0,
              fadeInSeconds: 0,
              fadeOutSeconds: 0,
              pan: [-1, 1],
            },
          ],
        },
      };
      const raw = execFileSync(ffmpeg, [
        '-v',
        'error',
        ...mixFilterArgs([input], 0, []),
        '-map',
        '[mix]',
        '-ac',
        '2',
        '-ar',
        String(sampleRate),
        '-f',
        'f32le',
        'pipe:1',
      ]);
      const samples = new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
      const head = channelRms(samples, 1000, 6000);
      const tail = channelRms(samples, sampleRate - 6000, sampleRate - 1000);
      expect(head.left).toBeGreaterThan(head.right * 4);
      expect(tail.right).toBeGreaterThan(tail.left * 4);
    },
  );
});
