import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import { expect, it } from 'vitest';
import { synthesizeBgmPreset } from '../../../speech/audio/bgm-synth.js';
import { analyzeAudio, detectAudioBeats, detectBeatsFromPcm } from '../index.js';

const sampleRate = 11_025;

function clickTrack(bpm: number, seconds: number) {
  const samples = new Float32Array(sampleRate * seconds);
  const beats: number[] = [];
  for (let beat = 0; ; beat++) {
    const time = 0.17 + (beat * 60) / bpm;
    if (time >= seconds - 0.04) break;
    beats.push(Math.round(time * TICKS_PER_SECOND));
    const start = Math.round(time * sampleRate);
    for (let i = 0; i < sampleRate * 0.035; i++) {
      samples[start + i] = (1 - i / (sampleRate * 0.035)) * Math.sin(i * 0.1);
    }
  }
  return { samples, beats };
}

it.each([90, 120, 137])('识别 %i BPM 与从非零起点开始的拍点', (bpm) => {
  const { samples, beats } = clickTrack(bpm, 48);
  const grid = detectBeatsFromPcm(samples, sampleRate);
  expect(grid).toBeDefined();
  expect(Math.abs((grid?.bpm ?? 0) - bpm)).toBeLessThanOrEqual(2);
  expect(grid?.beats.length).toBe(beats.length);
  for (const [i, tick] of (grid?.beats ?? []).entries()) {
    expect(Math.abs(tick - (beats[i] ?? -Infinity))).toBeLessThan(0.025 * TICKS_PER_SECOND);
  }
});

it('短音轨、极弱音轨、全静音、持续单音与无节奏噪声不产生拍点', () => {
  const { samples } = clickTrack(120, 10);
  expect(detectBeatsFromPcm(samples.subarray(0, 3 * sampleRate), sampleRate)).toBeUndefined();
  expect(
    detectBeatsFromPcm(
      samples.map((x) => x * 0.00001),
      sampleRate,
    ),
  ).toBeUndefined();
  expect(detectBeatsFromPcm(new Float32Array(samples.length), sampleRate)).toBeUndefined();
  for (const frequency of [23, 30, 37, 65, 117, 440]) {
    const tone = samples.map((_, i) =>
      i < sampleRate ? 0 : Math.sin((i * frequency * 2 * Math.PI) / sampleRate),
    );
    expect(detectBeatsFromPcm(tone, sampleRate)).toBeUndefined();
  }
  let seed = 1;
  const noise = samples.map(() => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 0x80000000 - 1;
  });
  expect(detectBeatsFromPcm(noise, sampleRate)).toBeUndefined();
});

const testFfmpeg = process.env.LINETEST_TEST_AUDIO_FFMPEG;
it.skipIf(!testFfmpeg).each([
  ['coastal_breeze', 120],
  ['sunset_lofi', 90],
  ['ocean_ambience', undefined],
] as const)('随包 FFmpeg 通过音频统计入口检测 %s', async (id, bpm) => {
  const directory = await mkdtemp(join(tmpdir(), 'linetest-beats-'));
  try {
    const path = join(directory, 'audio.wav');
    await writeFile(path, synthesizeBgmPreset(id).wav);
    const result = await analyzeAudio(testFfmpeg ?? '', path, { detectBeats: true });
    if (!result.hasAudio) throw new Error('合成底乐缺少音轨');
    if (bpm === undefined) {
      expect(result.bpm).toBeUndefined();
      expect(result.beats).toBeUndefined();
    } else {
      expect(Math.abs((result.bpm ?? 0) - bpm)).toBeLessThanOrEqual(1.5);
      expect(result.beats).toHaveLength((16 * bpm) / 60);
      for (const [i, tick] of (result.beats ?? []).entries()) {
        expect(Math.abs(tick - (i * 60 * TICKS_PER_SECOND) / bpm)).toBeLessThan(
          0.06 * TICKS_PER_SECOND,
        );
      }
    }
    if (id === 'coastal_breeze') {
      expect(await analyzeAudio(testFfmpeg ?? '', path)).not.toHaveProperty('beats');
      expect(
        await detectAudioBeats(testFfmpeg ?? '', path, { maxDurationSeconds: 2 }),
      ).toBeUndefined();
      const controller = new AbortController();
      const pending = detectAudioBeats(testFfmpeg ?? '', path, { signal: controller.signal });
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
