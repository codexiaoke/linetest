import { createHash } from 'node:crypto';
import { BGM_PRESET_CATALOG, TICKS_PER_SECOND } from '@linetest/contracts';
import { expect, it } from 'vitest';
import { bgmPresetBeatTicks, synthesizeBgmPreset } from '../bgm-synth.js';

const frames = 16 * 48_000;
const hashes = new Set<string>();
// 这四款已发布的 WAV 也用作作品素材的内容标识，连同文件头逐字节回归。
const legacyHashes: Readonly<Record<string, string>> = {
  cosmic_pad: 'a5ea681353e24bd8e1dae75660bf86b3695fcc5d31d54245fc0bfb47a73fe07b',
  tech_pulse: 'feb5319c72f4dcf86bcce978563192c673818cd23bc9a4348ebfee7f1c206067',
  minimal_focus: '98c4b36e71d95688791a738614d3151fa4a27b8c12be9526eb617f6f15bc03ca',
  documentary_bass: '51bb43ca2e9e25abd135cde809963047c490746fab4ac87127c94b713268c25d',
};

it.each(BGM_PRESET_CATALOG)('$id 固定合成立体声 WAV，音量适合铺底且循环接缝连续', ({ id }) => {
  const { wav, durationTicks, sha256, filename } = synthesizeBgmPreset(id);
  const second = synthesizeBgmPreset(id);
  expect(second.wav.equals(wav)).toBe(true);
  expect(second.sha256).toBe(sha256);
  expect(sha256).toBe(createHash('sha256').update(wav).digest('hex'));
  if (id in legacyHashes) expect(sha256).toBe(legacyHashes[id]);
  expect(hashes.has(sha256)).toBe(false);
  hashes.add(sha256);
  expect(filename).toBe('bgm-' + id + '.wav');
  expect(durationTicks).toBe(16 * TICKS_PER_SECOND);
  expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
  expect(wav.readUInt32LE(4)).toBe(wav.length - 8);
  expect(wav.toString('ascii', 8, 16)).toBe('WAVEfmt ');
  expect(wav.readUInt32LE(16)).toBe(16);
  expect(wav.readUInt16LE(20)).toBe(1);
  expect(wav.readUInt16LE(22)).toBe(2);
  expect(wav.readUInt32LE(24)).toBe(48_000);
  expect(wav.readUInt32LE(28)).toBe(48_000 * 4);
  expect(wav.readUInt16LE(32)).toBe(4);
  expect(wav.readUInt16LE(34)).toBe(16);
  expect(wav.toString('ascii', 36, 40)).toBe('data');
  expect(wav.readUInt32LE(40)).toBe(frames * 4);
  expect(wav.length).toBe(44 + frames * 4);

  const sample = (frame: number, channel: number) => wav.readInt16LE(44 + frame * 4 + channel * 2);
  let peak = 0;
  let sumSquares = 0;
  let stereo = false;
  for (let i = 0; i < frames; i++) {
    const left = sample(i, 0);
    const right = sample(i, 1);
    peak = Math.max(peak, Math.abs(left), Math.abs(right));
    sumSquares += left * left + right * right;
    stereo ||= left !== right;
  }
  expect(stereo).toBe(true);
  const dbfs = 20 * Math.log10(peak / 32768);
  expect(dbfs).toBeGreaterThanOrEqual(-22);
  expect(dbfs).toBeLessThanOrEqual(-18);
  if (id === 'coastal_breeze' || id === 'sunset_lofi') {
    const rms = Math.sqrt(sumSquares / (frames * 2)) / 32768;
    expect(20 * Math.log10(rms)).toBeGreaterThanOrEqual(-27);
  }
  for (const channel of [0, 1]) {
    const wrap = sample(0, channel) - sample(frames - 1, channel);
    const before = sample(frames - 1, channel) - sample(frames - 2, channel);
    const after = sample(1, channel) - sample(0, channel);
    expect(Math.abs(wrap) / 32768).toBeLessThan(0.006);
    expect(Math.abs(wrap - before)).toBeLessThan(12);
    expect(Math.abs(wrap - after)).toBeLessThan(12);
  }
});

it('内置乐曲按整数刻度跨循环给出精确拍点，环境声无固定拍速', () => {
  for (const [id, bpm, step] of [
    ['coastal_breeze', 120, 30_000],
    ['sunset_lofi', 90, 40_000],
  ] as const) {
    for (const duration of [0, 1, 16 * TICKS_PER_SECOND, 16 * TICKS_PER_SECOND + 1]) {
      expect(bgmPresetBeatTicks(id, duration)).toEqual({
        bpm,
        beatsPerBar: 4,
        beats: Array.from({ length: Math.ceil(duration / step) }, (_, i) => i * step),
      });
    }
  }
  expect(bgmPresetBeatTicks('ocean_ambience', 16 * TICKS_PER_SECOND)).toBeUndefined();
});
