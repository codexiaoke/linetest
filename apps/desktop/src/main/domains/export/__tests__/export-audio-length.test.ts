import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { testFfmpeg } from '../../../__tests__/fixtures/asset-analysis-fixtures.js';
import { measureMix } from '../video/mix-loudness.js';
import { verifyExportArtifact } from '../export-verify.js';
import { buildFfmpegEncodeArgs, verifyFfmpegLicenseBanner } from '../media-exporter.js';
import { pcmWav, testAudioFfmpeg } from './audio-mix-helpers.js';
import { createTempTracker, preset } from './export-test-helpers.js';

const ffmpeg = testAudioFfmpeg ?? testFfmpeg;
const tracker = createTempTracker('lt-export-length-');
afterEach(() => tracker.cleanup());

it.skipIf(!ffmpeg).each([
  { video: 3, seconds: 2, normalizeLoudness: true },
  // 非整段混音同时核对时间戳与 PCM 长度，不能只验样本数。
  { video: 4, seconds: 3.575, normalizeLoudness: true },
  { video: 3, seconds: 4, normalizeLoudness: false },
])(
  '$video 秒画面的 $seconds 秒混音按画面补静音或截尾',
  async ({ video, seconds, normalizeLoudness }) => {
    if (!ffmpeg) return;
    verifyFfmpegLicenseBanner(execFileSync(ffmpeg, ['-version'], { encoding: 'utf8' }));
    const root = tracker.temporary();
    const path = join(root, 'tone.wav');
    const tempPath = join(root, 'out.mp4');
    writeFileSync(
      path,
      pcmWav(1, seconds * 48_000, (i) => Math.sin(i / 16) * 4000),
    );
    const totalFrames = video * 30;
    const clip = {
      startSeconds: 0,
      durationSeconds: seconds,
      sourceStartSeconds: 0,
      sourceDurationSeconds: seconds,
      voice: false,
      gains: [],
    };
    const audio = [{ path, clip }];
    const adjustment = await measureMix(
      { command: ffmpeg, env: process.env, source: 'env' },
      audio,
      {
        targetLufs: normalizeLoudness ? -16 : undefined,
        outputSamples: video * 48000,
        signal: new AbortController().signal,
      },
    );
    const args = buildFfmpegEncodeArgs({
      preset: {
        ...preset,
        widthPx: 64,
        heightPx: 36,
        fps: { numerator: 30, denominator: 1 },
        normalizeLoudness,
      },
      totalFrames,
      pipeFormat: 'raw-bgra',
      audio,
      adjustment,
      videoEncoderArgs: ['-c:v', 'mpeg4'],
      tempPath,
    });
    execFileSync(ffmpeg, args, { input: Buffer.alloc(totalFrames * 64 * 36 * 4, 127) });
    const pcm = execFileSync(ffmpeg, [
      '-v',
      'error',
      '-i',
      tempPath,
      '-map',
      '0:a:0',
      '-ac',
      '1',
      '-f',
      's16le',
      '-',
    ]);
    // AAC-LC 每帧 1024 个样本，尾帧解码可能带填充，允许一帧（48 kHz 下约 21.33 ms）。
    expect(Math.abs(pcm.length / 2 - video * 48_000)).toBeLessThanOrEqual(1024);
    expect(pcm.subarray(48_000 * 2, 48_000 * 3).some(Boolean)).toBe(true);
    expect(pcm.subarray((video - 0.2) * 48_000 * 2).some(Boolean)).toBe(seconds > video);
    const result = await verifyExportArtifact(tempPath, { ffmpegPath: ffmpeg, expectAudio: true });
    expect(result).toMatchObject({ ok: true, durationSec: video, warnings: [] });
    expect(result?.durationDriftMs).toBeLessThanOrEqual(1024 / 48);
  },
);

it.skipIf(!ffmpeg)('校验在 3 秒画面、1.8 秒音轨的 MP4 中检出 1.2 秒差值', async () => {
  if (!ffmpeg) return;
  verifyFfmpegLicenseBanner(execFileSync(ffmpeg, ['-version'], { encoding: 'utf8' }));
  const path = join(tracker.temporary(), 'short.mp4');
  execFileSync(ffmpeg, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=gray:s=64x36:r=30:d=3',
    '-f',
    'lavfi',
    '-i',
    'sine=sample_rate=48000:duration=1.8',
    '-c:v',
    'mpeg4',
    '-c:a',
    'aac',
    path,
  ]);
  expect(await verifyExportArtifact(path, { ffmpegPath: ffmpeg, expectAudio: true })).toMatchObject(
    {
      ok: false,
      durationSec: 3,
      audioDurationSec: 1.8,
      durationDriftMs: 1200,
      warnings: [
        '导出的音轨长 1.8 秒，画面长 3 秒，相差 1.2 秒，结尾有一段没有声音轨。重新导出一次；仍不一致就如实告诉用户，并说明是结尾哪一段没有声音。',
      ],
    },
  );
});
