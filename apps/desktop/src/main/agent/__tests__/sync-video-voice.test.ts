import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RecognitionTranscript, WorkDocument } from '@linetest/contracts';
import { cueOffset, resolveTimeline } from '@linetest/core';
import { prepareWorkScenes } from '@linetest/scene-runtime';
import { expect, it, onTestFinished, vi } from 'vitest';
import { makeAnalysisVideo, testFfmpeg } from '../../__tests__/fixtures/asset-analysis-fixtures.js';
import { planAudioInputs } from '../../domains/export/media-exporter.js';
import { AssetAnalysisService } from '../../domains/media/index.js';
import { SpeechRecognitionService } from '../../domains/speech/index.js';
import * as extract from '../../domains/speech/recognition/voice-extract.js';
import { sha256 } from '../../infra/media/scene-files.js';
import { narrationPcm } from '../../infra/media/wav.js';
import {
  importScreenshot,
  localRecognition,
  openAudioPreview,
  openWork,
  type DirectorWorkFixture,
} from './director-tools-harness.js';

async function videoInput(
  f: DirectorWorkFixture,
  transcript?: RecognitionTranscript,
  audio = true,
) {
  const filePath = join(f.root, 'talk.mp4');
  makeAnalysisVideo(filePath, audio);
  if (transcript) {
    const transcribe = vi
      .spyOn(SpeechRecognitionService.prototype, 'transcribe')
      .mockResolvedValue(transcript);
    onTestFinished(() => {
      transcribe.mockRestore();
    });
    await f.host.dispatch({ type: 'save_speech_recognition', config: localRecognition });
  }
  await f.host.dispatch({ type: 'import_asset', filePath });
  const video = f.work().assets.find((a) => a.kind === 'video');
  assert(video);
  if (transcript)
    await vi.waitFor(
      () => expect(f.host.getSnapshot().assetAnalysis[video.id]?.transcriptStatus).toBe('done'),
      { timeout: 10000 },
    );
  return { op: 'place_media', assetId: video.id, syncVoice: true };
}

function voiceClips(work: WorkDocument) {
  return work.tracks.filter((t) => t.kind === 'voice').flatMap((t) => t.clips);
}

const words = [
  { text: '前', startTick: 0, endTick: 6000 },
  { text: '你好', startTick: 6000, endTick: 24000 },
  { text: '世界', startTick: 90000, endTick: 114000 },
  { text: '后', startTick: 114000, endTick: 120000 },
];

it.skipIf(!testFfmpeg)(
  '同卡试看和接受美化口播，画面静音，词戳、字幕、增益和闪避共用旁白时钟',
  async () => {
    const f = await openAudioPreview();
    const input = await videoInput(f, {
      protocol: 'linetest-asr/1',
      segments: [{ text: '前你好世界后', startTick: 0, endTick: 120000, words }],
    });
    const before = f.manifest();
    const result = await f.edit({
      ops: [
        {
          ...input,
          keepAudio: true,
          enhanceVoice: true,
          inSec: 0.2,
          outSec: 1.8,
          atSec: 0.1,
          audioGainDb: -3,
        },
      ],
    });
    const { card } = result;
    expect(card.status).toBe('pending');
    expect(result.originalAudioWarnings).toBeUndefined();
    expect(result.createdClipIds).toHaveLength(2);
    expect(f.manifest()).toBe(before);
    await f.review(card.cardId, 'preview');
    const view = f.host.getSnapshot().view;
    assert(view.status === 'preview');
    const preview = view.work.tracks.find((t) => t.kind === 'voice')?.clips[0]?.takes[0]?.payload;
    assert(preview?.kind === 'narration' && preview.assetId);
    expect(preview.sourceVideoId).toBe(input.assetId);
    expect(preview.assetId).toMatch(/^voice-extract-draft-/);
    const bytes = Buffer.from((await f.host.readAsset(preview.assetId)).bytes);
    expect(narrationPcm(bytes)).toMatchObject({ sampleRate: 48000, bits: 16 });
    const resolve = await f.preview(card.cardId);
    assert(resolve);
    const relative = resolve(preview.assetId);
    assert(relative);
    const draftPath = join(f.directory, relative);
    expect(existsSync(draftPath)).toBe(true);
    expect(f.manifest()).toBe(before);
    await f.review(card.cardId, 'accept');
    expect(existsSync(draftPath)).toBe(false);
    const work = f.work();
    const range = { startTick: 6000, endTick: 102000 };
    const sourceRange = { startTick: 12000, endTick: 108000 };
    const main = work.tracks.find((t) => t.kind === 'main')?.clips[0];
    expect(main).toMatchObject({
      range,
      effects: [],
      takes: [{ payload: { sourceRange, sourceAudio: { mode: 'off' } } }],
    });
    const [voice] = voiceClips(work);
    const payload = voice?.takes[0]?.payload;
    assert(voice && payload?.kind === 'narration');
    expect(voiceClips(work)).toHaveLength(1);
    expect(voice).toMatchObject({
      range,
      effects: [
        {
          kind: 'gain',
          range: { startTick: 0, endTick: 96000 },
          gainDb: -3,
          fadeInTicks: 1200,
          fadeOutTicks: 1200,
        },
      ],
    });
    const asset = work.assets.find((a) => a.id === payload.assetId);
    assert(asset?.kind === 'audio');
    expect(asset.id).toMatch(/^voice-ext-enhanced-/);
    expect(asset.sha256).toBe(sha256(bytes));
    expect(readFileSync(join(f.directory, asset.location.path))).toEqual(bytes);
    expect(payload).toMatchObject({
      text: '你好世界',
      sourceVideoId: input.assetId,
      sourceRange,
      words: [
        { text: '你好', startTick: 0, endTick: 12000 },
        { text: '世界', startTick: 78000, endTick: 96000 },
      ],
    });
    expect(payload.words).toEqual(preview.words);
    expect(new Set(payload.words.map((w) => w.id)).size).toBe(2);
    for (const word of payload.words) expect(cueOffset(voice, word.id)).toBe(word.startTick);
    const detail = await f.call('inspect_work', { clipId: voice.id, includeWords: true });
    expect(detail.clips?.[0]).toMatchObject({
      wordCount: 2,
      clip: { takes: [{ payload: { words: payload.words } }] },
    });
    for (const format of ['srt', 'vtt']) {
      const subtitle = await f.call('export_work', { kind: 'subtitles', format });
      assert('cueCount' in subtitle);
      expect(subtitle.cueCount).toBe(1);
      const text = readFileSync(join(f.directory, subtitle.outputPath), 'utf8');
      expect(text).toContain('你好世界');
      expect(text).toMatch(/00:00:00[,.]100 --> 00:00:01[,.]700/);
    }
    const bgm = await f.edit({ ops: [{ op: 'set_audio', bgm: 'minimal_focus', ducking: true }] });
    await f.review(bgm.card.cardId, 'accept');
    const mixed = f.work();
    const plan = planAudioInputs(mixed, await prepareWorkScenes(mixed, resolveTimeline(mixed)));
    expect(plan.filter((c) => c.voice)).toMatchObject([
      {
        asset: { id: asset.id },
        startSeconds: 0.1,
        sourceStartSeconds: 0.2,
        sourceDurationSeconds: 1.6,
        gains: [{ gainDb: -3, fadeInSeconds: 0.02, fadeOutSeconds: 0.02 }],
      },
    ]);
    expect(plan.find((c) => !c.voice)?.duckWindows).toEqual([
      { startSeconds: 0.1, endSeconds: 1.7 },
    ]);
    await f.command({ type: 'lock_clip', clipId: voice.id });
    const locked = f.manifest();
    const blocked = await f.edit({ ops: [{ op: 'remove_clip', clipId: voice.id }, input] });
    expect(blocked.card.status).toBe('blocked_by_lock');
    await expect(f.review(blocked.card.cardId, 'accept')).rejects.toThrow(/定稿|锁/);
    expect(f.manifest()).toBe(locked);
  },
);

it.skipIf(!testFfmpeg)('同一视频的原声与美化版在同卡、跨待审卡和归档后均按版本复用', async () => {
  const f = await openWork();
  const input = await videoInput(f);
  const spy = vi.spyOn(extract, 'extractVideoVoice');
  onTestFinished(() => {
    spy.mockRestore();
  });
  const original = { ...input, syncVoice: false, keepAudio: true, durationSec: 0.5 };
  const enhanced = { ...original, enhanceVoice: true };
  const pending = await f.edit({
    ops: [{ ...input, atSec: 2, durationSec: 0.5, enhanceVoice: true }],
  });
  const mixed = await f.edit({ ops: [original, enhanced, { ...enhanced, syncVoice: true }] });
  expect(spy.mock.calls.map(([options]) => options.enhance)).toEqual([true, false]);
  await f.review(mixed.card.cardId, 'accept');
  await f.review(pending.card.cardId, 'accept');
  const work = f.work();
  const audio = work.assets.filter((a) => a.kind === 'audio');
  expect(audio).toHaveLength(2);
  const raw = audio.find((a) => !a.id.startsWith('voice-ext-enhanced-'));
  const processed = audio.find((a) => a.id.startsWith('voice-ext-enhanced-'));
  assert(raw && processed);
  expect(raw.sha256).not.toBe(processed.sha256);
  expect(work.tracks.find((t) => t.kind === 'main')?.clips).toMatchObject([
    { takes: [{ payload: { sourceAudio: { mode: 'on', assetId: raw.id } } }] },
    { takes: [{ payload: { sourceAudio: { mode: 'on', assetId: processed.id } } }] },
    { takes: [{ payload: { sourceAudio: { mode: 'off' } } }] },
    { takes: [{ payload: { sourceAudio: { mode: 'off' } } }] },
  ]);
  expect(voiceClips(work)).toHaveLength(2);
  for (const clip of voiceClips(work)) {
    expect(clip.takes[0]?.payload).toMatchObject({
      kind: 'narration',
      assetId: processed.id,
      words: [],
      text: '',
    });
  }
  const again = await f.edit({ ops: [enhanced, original] });
  expect(spy).toHaveBeenCalledTimes(2);
  await f.review(again.card.cardId, 'accept');
  const clips = f.work().tracks.find((t) => t.kind === 'main')?.clips;
  expect(clips?.slice(-2)).toMatchObject([
    { takes: [{ payload: { sourceAudio: { mode: 'on', assetId: processed.id } } }] },
    { takes: [{ payload: { sourceAudio: { mode: 'on', assetId: raw.id } } }] },
  ]);
});

it.skipIf(!testFfmpeg)('仅句级转写取交叠句，不猜词位，短片不淡化，交叠旁白自动分轨', async () => {
  const f = await openWork();
  const input = await videoInput(f, {
    protocol: 'linetest-asr/1',
    segments: [
      { text: '之前', startTick: 0, endTick: 30000, words: [] },
      { text: '听清楚了吗？', startTick: 30000, endTick: 60000, words: [] },
      { text: '之后', startTick: 60000, endTick: 120000, words: [] },
    ],
  });
  const { card } = await f.edit({
    ops: [
      { ...input, inSec: 0.5, outSec: 1 },
      { ...input, inSec: 0.6, durationSec: 0.06, track: 'overlay', atSec: 0.2 },
    ],
  });
  await f.review(card.cardId, 'accept');
  const work = f.work();
  expect(work.tracks.filter((t) => t.kind === 'voice')).toHaveLength(2);
  const [long, short] = voiceClips(work);
  expect(long?.effects).toMatchObject([
    { kind: 'gain', gainDb: 0, fadeInTicks: 1200, fadeOutTicks: 1200 },
  ]);
  expect(short).toMatchObject({ effects: [], range: { startTick: 12000, endTick: 15600 } });
  for (const clip of voiceClips(work)) {
    expect(clip.takes[0]?.payload).toMatchObject({
      kind: 'narration',
      text: '听清楚了吗？',
      words: [],
    });
  }
  expect(work.tracks.find((t) => t.kind === 'overlay')?.clips[0]?.takes[0]?.payload).toMatchObject({
    sourceAudio: { mode: 'off' },
  });
});

it.skipIf(!testFfmpeg)('无音轨视频只放静音画面，拒绝非视频和变速请求', async () => {
  const f = await openWork();
  const image = await importScreenshot(f);
  const input = await videoInput(f, undefined, false);
  await expect(f.edit({ ops: [{ ...input, assetId: image.id }] })).rejects.toThrow(/原速视频/);
  await expect(f.edit({ ops: [{ ...input, speed: 1.2 }] })).rejects.toThrow(/原速视频/);
  const { card, originalAudioWarnings, createdClipIds } = await f.edit({
    ops: [{ ...input, enhanceVoice: true }],
  });
  expect(originalAudioWarnings).toEqual([{ assetId: input.assetId, message: '该视频没有音轨' }]);
  expect(createdClipIds).toHaveLength(1);
  await f.review(card.cardId, 'accept');
  const work = f.work();
  expect(voiceClips(work)).toEqual([]);
  expect(work.assets.some((a) => a.kind === 'audio')).toBe(false);
  expect(work.tracks.find((t) => t.kind === 'main')?.clips[0]?.takes[0]?.payload).toMatchObject({
    assetId: input.assetId,
    sourceAudio: { mode: 'off' },
  });
});

it.skipIf(!testFfmpeg)('忽略旧指纹的转写，接受时再次检查两张待审卡竞争的旁白区间', async () => {
  const f = await openWork();
  const input = await videoInput(f);
  const stale = vi.spyOn(AssetAnalysisService.prototype, 'understanding').mockReturnValue({
    kind: 'video',
    sha256: '0'.repeat(64),
    analyzerRevision: 2,
    shots: [],
    keyframes: [],
    analyzedAt: '2026-01-01T00:00:00Z',
    audio: {
      hasAudio: true,
      silences: [],
      integratedLoudnessLufs: -20,
      loudnessRangeLu: 2,
      truePeakDbtp: -2,
    },
    transcript: {
      status: 'done',
      result: {
        protocol: 'linetest-asr/1',
        segments: [{ text: '前你好世界后', startTick: 0, endTick: 120000, words }],
      },
    },
  });
  onTestFinished(() => {
    stale.mockRestore();
  });
  const first = await f.edit({ ops: [input] });
  const other = await f.edit({ ops: [input] });
  await f.review(first.card.cardId, 'accept');
  const work = f.work();
  expect(voiceClips(work)[0]?.takes[0]?.payload).toMatchObject({ text: '', words: [] });
  await expect(f.review(other.card.cardId, 'accept')).rejects.toThrow(/音频轨道已被占用/);
  expect(f.work()).toEqual(work);
  await f.review(other.card.cardId, 'reject');
});
