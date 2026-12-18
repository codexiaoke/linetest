import { createHash } from 'node:crypto';
import { fixtureLink } from '../../__tests__/fixture-link.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createModificationCard,
  executeWorkCommand,
  previewModificationCard,
} from '@linetest/core';
import type {
  AssetRecord,
  NarrationWord,
  ProposedCommand,
  WorkDocument,
} from '@linetest/contracts';
import { expect, it, vi } from 'vitest';
import { alignVoiceClipWithAsr, detectSilenceRanges } from '../recognition/asr-align.js';
import { narrationPcm } from '../../../infra/media/wav.js';
import {
  applyFixture,
  currentWork,
  tone,
  voiceClip,
  withMediaWork,
} from '../../../__tests__/fixtures/media-fixtures.js';

function recordedWav() {
  const wav = tone(24_000);
  const { samples, blockAlign, sampleRate } = narrationPcm(wav);
  const silence = (from: number, to: number) =>
    samples.fill(0, from * sampleRate * blockAlign, to * sampleRate * blockAlign);
  silence(0.2, 0.4);
  silence(0.7, 1.5);
  silence(2.1, 3);
  return wav;
}

function preview(work: WorkDocument, commands: ProposedCommand[]) {
  const card = createModificationCard(work, 'preview', {
    summary: '对齐或粗剪口播',
    commands,
    tunableParams: [],
    stagingScenePaths: [],
  });
  const { work: next } = previewModificationCard(work, card);
  const clip = next.tracks.find((track) => track.kind === 'voice')?.clips[0];
  const payload = clip?.takes.find((take) => take.id === clip.activeTakeId)?.payload;
  return { clip, payload };
}

async function registerVoice(
  host: Parameters<Parameters<typeof withMediaWork>[0]>[0],
  wav: Buffer,
  directory: string,
) {
  const asset: AssetRecord = {
    id: 'recording',
    kind: 'audio',
    durationTicks: 180_000,
    sha256: createHash('sha256').update(wav).digest('hex'),
    licenseStatus: 'owned',
    location: { kind: 'archived', path: 'assets/voice.wav' },
  };
  mkdirSync(join(directory, 'assets'), { recursive: true });
  writeFileSync(join(directory, asset.location.path), wav);
  applyFixture(host, { type: 'register_asset', asset });
  const clip = voiceClip('recorded', '旧文字', 30_000);
  clip.range.endTick = 210_000;
  const payload = clip.takes[0]?.payload;
  if (payload?.kind !== 'narration') throw new Error('缺少旁白测试候选');
  payload.assetId = asset.id;
  payload.secondaryText = 'Translation';
  payload.words = [{ id: 'keep-this-anchor', text: '你好', startTick: 50, endTick: 500 }];
  applyFixture(host, { type: 'add_clip', trackId: 'voice', clip });
}

const transcribed: NarrationWord[] = [
  { id: 'asr-0', text: '你好', startTick: 27_000, endTick: 36_000 },
  { id: 'asr-1', text: '世界', startTick: 96_000, endTick: 120_000 },
];

it('PCM RMS 检出达到默认阈值的中间和片尾停顿，忽略短静音及反相立体声', () => {
  const wav = recordedWav();
  const { samples } = narrationPcm(wav);
  for (let offset = 2; offset < samples.length; offset += 4)
    samples.writeInt16LE(-samples.readInt16LE(offset), offset);
  expect(detectSilenceRanges(wav)).toEqual([
    { startTick: 42_000, endTick: 90_000 },
    { startTick: 126_000, endTick: 180_000 },
  ]);
  expect(detectSilenceRanges(wav, { minSilenceSeconds: 0.85 })).toEqual([
    { startTick: 126_000, endTick: 180_000 },
  ]);
  expect(detectSilenceRanges(tone(), { thresholdDb: -10 })).toEqual([
    { startTick: 0, endTick: 60_000 },
  ]);
  expect(() => detectSilenceRanges(Buffer.alloc(4))).toThrow('RIFF/WAVE');
});

it('词级转写保留相同词锚点，粗剪卡采用真实去静音 WAV 并同步缩短与平移词刻度', async () => {
  await withMediaWork(async (host, directory) => {
    const wav = recordedWav();
    await registerVoice(host, wav, directory);
    const work = currentWork(host);
    const signal = new AbortController().signal;
    const aligner = vi.fn(async () => transcribed);
    const result = await alignVoiceClipWithAsr({
      work,
      directory,
      clipId: 'recorded',
      aligner,
      signal,
    });
    expect(aligner).toHaveBeenCalledWith(
      { kind: 'audio', filename: 'voice.wav', bytes: wav },
      signal,
    );
    expect(result.silences).toEqual(detectSilenceRanges(wav));
    expect(preview(work, result.commands).payload).toMatchObject({
      kind: 'narration',
      text: '你好世界',
      secondaryText: 'Translation',
      assetId: 'recording',
      words: [{ ...transcribed[0], id: 'keep-this-anchor' }, transcribed[1]],
    });
    const { roughCutMedia, roughCutCommands } = result;
    if (!roughCutMedia || !roughCutCommands) throw new Error('缺少粗剪提案');
    // 用与播放器一致的采样帧检查实际声音，后半段不得从原始 WAV 开头重新播放。
    const original = narrationPcm(wav);
    expect(roughCutMedia.asset).toMatchObject({ licenseStatus: 'owned', audioSource: 'generated' });
    const rough = narrationPcm(Buffer.from(roughCutMedia.media.bytes));
    expect(rough.durationTicks).toBe(78_000);
    expect(rough.samples).toEqual(
      Buffer.concat([
        original.samples.subarray(0, 5600 * 4),
        original.samples.subarray(12_000 * 4, 16_800 * 4),
      ]),
    );
    const registered = executeWorkCommand(work, {
      type: 'register_asset',
      asset: roughCutMedia.asset,
    });
    const { clip, payload } = preview(registered, roughCutCommands);
    expect(clip?.range).toEqual({ startTick: 30_000, endTick: 108_000 });
    expect(clip?.takes).toHaveLength(2);
    expect(payload).toMatchObject({
      assetId: roughCutMedia.asset.id,
      words: [
        { ...transcribed[0], id: 'keep-this-anchor' },
        { id: 'asr-1', text: '世界', startTick: 48_000, endTick: 72_000 },
      ],
    });
    expect(readFileSync(join(directory, 'assets/voice.wav'))).toEqual(wav);
    expect(currentWork(host)).toEqual(work);
  });
});

it('关闭静音检测时只返回对齐，片段锁定和归档越界时均不发送录音', async () => {
  await withMediaWork(async (host, directory, root) => {
    await registerVoice(host, recordedWav(), directory);
    const work = currentWork(host);
    const aligner = vi.fn(async () => transcribed);
    const result = await alignVoiceClipWithAsr({
      work,
      directory,
      clipId: 'recorded',
      aligner,
      detectSilences: false,
    });
    expect(result).toEqual({ commands: expect.any(Array), silences: [] });
    const locked = executeWorkCommand(work, { type: 'lock_clip', clipId: 'recorded' });
    await expect(
      alignVoiceClipWithAsr({ work: locked, directory, clipId: 'recorded', aligner }),
    ).rejects.toThrow('定稿锁');
    const asset = work.assets.find((item) => item.id === 'recording');
    if (!asset) throw new Error('缺少已登记的测试音频');
    const nonexistent = {
      ...work,
      assets: [{ ...asset, location: { kind: 'archived' as const, path: 'assets/missing.wav' } }],
    };
    await expect(
      alignVoiceClipWithAsr({ work: nonexistent, directory, clipId: 'recorded', aligner }),
    ).rejects.toThrow('素材文件不存在');
    const outside = join(root, 'outside.wav');
    writeFileSync(outside, recordedWav());
    fixtureLink(outside, join(directory, 'assets/outside.wav'));
    const unsafe = {
      ...work,
      assets: [{ ...asset, location: { kind: 'archived' as const, path: 'assets/outside.wav' } }],
    };
    await expect(
      alignVoiceClipWithAsr({ work: unsafe, directory, clipId: 'recorded', aligner }),
    ).rejects.toThrow();
    expect(aligner).toHaveBeenCalledTimes(1);
  });
});

it('局部旁白即使从零起播、取段恰好铺满片段也不发送整份录音', async () => {
  await withMediaWork(async (host, directory) => {
    await registerVoice(host, recordedWav(), directory);
    const work = currentWork(host);
    const clip = work.tracks.find((track) => track.kind === 'voice')?.clips[0];
    const payload = clip?.takes[0]?.payload;
    if (!clip || payload?.kind !== 'narration') throw Error('缺少录音');
    clip.range.endTick = clip.range.startTick + 60_000;
    const aligner = vi.fn(async () => transcribed);
    for (const startTick of [0, 60_000]) {
      payload.sourceRange = { startTick, endTick: startTick + 60_000 };
      await expect(
        alignVoiceClipWithAsr({ work, directory, clipId: clip.id, aligner }),
      ).rejects.toThrow('局部取段');
    }
    expect(aligner).not.toHaveBeenCalled();
    payload.sourceRange = { startTick: 0, endTick: 180_000 };
    await alignVoiceClipWithAsr({ work, directory, clipId: clip.id, aligner });
    expect(aligner).toHaveBeenCalledOnce();
  });
});
