import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TICKS_PER_SECOND, type WorkDocument } from '@linetest/contracts';
import { createAudioReactive } from '@linetest/scene-runtime';
import { findVerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import { coreDomain } from '../../../infra/ports.js';
import {
  collectEnvelopeAudioClips,
  mixClipIntoTimeline,
  prepareWorkAudioEnvelope,
} from '../rasterizer/audio-envelope-prep.js';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

/** 生成指定秒数单声道 16 位 PCM WAV，按段控制振幅与频率以便检验裁切偏移。 */
function buildSegmentedWav(
  segments: ReadonlyArray<{ durationSec: number; freqHz: number; amplitude: number }>,
  sampleRate = 16_000,
): Buffer {
  const totalSamples = segments.reduce(
    (sum, seg) => sum + Math.round(seg.durationSec * sampleRate),
    0,
  );
  const dataBytes = totalSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  let cursor = 0;
  for (const seg of segments) {
    const count = Math.round(seg.durationSec * sampleRate);
    for (let i = 0; i < count; i++) {
      const sample =
        seg.amplitude === 0
          ? 0
          : Math.round(
              Math.sin((2 * Math.PI * seg.freqHz * i) / sampleRate) * seg.amplitude * 32767,
            );
      buf.writeInt16LE(sample, 44 + (cursor + i) * 2);
    }
    cursor += count;
  }
  return buf;
}

describe('prepareWorkAudioEnvelope 音频包络裁切与多段混音', () => {
  it('按 sourceRange 裁切副歌段提取音频包络，不误用前奏静音', async () => {
    const signal = new AbortController().signal;
    const ffmpeg = await findVerifiedFfmpeg(undefined, signal);
    if (!ffmpeg) throw new Error('测试环境缺少可用 FFmpeg');

    const root = mkdtempSync(join(tmpdir(), 'lt-audio-env-'));
    tempDirs.push(root);
    mkdirSync(join(root, 'assets'), { recursive: true });
    // 0-1s 静音、1-2s 有声（前奏）；2-3s 强低频、3-4s 静音（副歌骤静反转）。
    // 两段能量分布完全相反，即使按各自峰值归一化也能严格区分有没有正确裁切偏移。
    const wav = buildSegmentedWav([
      { durationSec: 1, freqHz: 100, amplitude: 0 },
      { durationSec: 1, freqHz: 100, amplitude: 0.9 },
      { durationSec: 1, freqHz: 100, amplitude: 0.9 },
      { durationSec: 1, freqHz: 100, amplitude: 0 },
    ]);
    const relPath = 'assets/song.wav';
    writeFileSync(join(root, relPath), wav);
    const sha256 = createHash('sha256').update(wav).digest('hex');

    const base = coreDomain.create('音乐 MV 副歌包络测试', '16:9');
    const audioTrack = base.tracks.find((t) => t.kind === 'audio');
    if (!audioTrack) throw new Error('缺少音频轨');
    const work: WorkDocument = {
      ...base,
      assets: [
        {
          id: 'song-1',
          kind: 'audio',
          sha256,
          location: { kind: 'archived', path: relPath },
          durationTicks: 4 * TICKS_PER_SECOND,
          licenseStatus: 'owned',
        },
      ],
      tracks: base.tracks.map((track) =>
        track.id === audioTrack.id
          ? {
              ...track,
              clips: [
                {
                  id: 'chorus-clip',
                  title: '副歌片段',
                  range: { startTick: 0, endTick: 2 * TICKS_PER_SECOND },
                  activeTakeId: 't1',
                  takes: [
                    {
                      id: 't1',
                      label: '副歌',
                      payload: {
                        kind: 'media',
                        stream: 'audio',
                        assetId: 'song-1',
                        // 只取原曲 2s-4s 的高能副歌段
                        sourceRange: {
                          startTick: 2 * TICKS_PER_SECOND,
                          endTick: 4 * TICKS_PER_SECOND,
                        },
                      },
                    },
                  ],
                  cues: [],
                  aspectOverrides: {},
                  effects: [],
                  locks: { locked: false, elementIds: [] },
                  provenance: [],
                },
              ],
            }
          : track,
      ),
    };

    const clips = collectEnvelopeAudioClips(work, root);
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({
      startSec: 0,
      durationSec: 2,
      sourceStartSec: 2,
      sourceDurationSec: 2,
    });

    const envelope = await prepareWorkAudioEnvelope(work, {
      directory: root,
      customScenes: {
        'scenes/s1.js': 'export function renderFrame(ctx){ return ctx.audio.energy("bass"); }',
      },
      ffmpeg,
      signal,
    });
    expect(envelope).toBeDefined();
    const reactive = createAudioReactive(envelope, 0, 0.5);
    expect(reactive.available).toBe(true);
    // 裁切 2s-4s 副歌段：0.5s 对应 2.5s 强低频，1.5s 对应 3.5s 骤静，与前奏（0-2s）截然相反
    expect(reactive.energy('bass', 0.5)).toBeGreaterThan(0.7);
    expect(reactive.energy('full', 1.5)).toBeLessThan(0.05);
  });

  it('多段音频按时间轴起点与循环相位准确叠加到统一缓冲', () => {
    const timeline = new Float32Array(16_000 * 3);
    const clipA = {
      path: 'a.wav',
      startSec: 0,
      durationSec: 1,
      sourceStartSec: 0,
      sourceDurationSec: 1,
      speed: 1,
      loop: false,
      loopOffsetSec: 0,
      reverse: false,
    };
    const clipB = {
      path: 'b.wav',
      startSec: 2,
      durationSec: 1,
      sourceStartSec: 0,
      sourceDurationSec: 0.5,
      speed: 1,
      loop: true,
      loopOffsetSec: 0.25,
      reverse: false,
    };
    const pcmA = new Float32Array(16_000).fill(0.4);
    const pcmB = new Float32Array(8_000);
    pcmB.fill(0.2, 0, 4_000);
    pcmB.fill(0.8, 4_000, 8_000);

    mixClipIntoTimeline(timeline, clipA, pcmA, 16_000);
    mixClipIntoTimeline(timeline, clipB, pcmB, 16_000);

    expect(timeline[8_000]).toBeCloseTo(0.4, 5);
    expect(timeline[24_000]).toBe(0);
    // 2.0s 处受 loopOffsetSec=0.25 影响应读到 pcmB 后半段（0.8），2.3s 处回绕到前半段（0.2）
    expect(timeline[32_000]).toBeCloseTo(0.8, 5);
    expect(timeline[32_000 + 4_800]).toBeCloseTo(0.2, 5);
  });
});
