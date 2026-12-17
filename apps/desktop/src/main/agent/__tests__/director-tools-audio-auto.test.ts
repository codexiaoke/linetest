import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { SpeechRecognitionService } from '../../domains/speech/recognition/speech-recognition.js';
import { synthesizeBgmPreset } from '../../domains/speech/audio/bgm-synth.js';
import { synthesizeSfxPreset } from '../../domains/speech/audio/sfx-synth.js';
import { makeAnalysisVideo, testFfmpeg } from '../../__tests__/fixtures/asset-analysis-fixtures.js';
import { tone } from '../../__tests__/fixtures/media-fixtures.js';
import {
  add,
  clip,
  localRecognition,
  narration,
  openAudioPreview,
  openWork,
  primitive,
  recognitionReply,
} from './director-tools-harness.js';

it('片尾微音效截断到原片长', async () => {
  const f = await openWork();
  await f.command([
    add('main', clip('full', primitive, 0, 60_000)),
    add(
      'overlay',
      clip('locked', primitive, 0, 30_000, { locks: { locked: true, elementIds: [] } }),
    ),
  ]);
  const { card } = await f.edit({
    summary: '片尾轻响',
    ops: [{ op: 'set_audio', sfx: [{ sfxId: 'pop', atSec: 59900 / 60000, gainDb: -6 }] }],
  });
  await f.review(card.cardId, 'accept');
  expect(f.work().tracks.find(({ kind }) => kind === 'audio')?.clips[0]).toMatchObject({
    range: { startTick: 59_900, endTick: 60_000 },
    effects: [{ range: { startTick: 0, endTick: 100 } }],
  });
  expect((await f.outline()).totalDurationTicks).toBe(60_000);
});

it('音频包装可待审试听和拒绝，接受时归档并复用既有授权，保持音效落点', async () => {
  const f = await openWork();
  const music = synthesizeBgmPreset('tech_pulse');
  writeFileSync(join(f.directory, 'assets/prior.wav'), music.wav);
  await f.command([
    add('main', clip('short', primitive, 0, 60_000)),
    {
      type: 'register_asset',
      asset: {
        id: 'prior',
        kind: 'audio',
        sha256: music.sha256,
        licenseStatus: 'restricted',
        durationTicks: music.durationTicks,
        location: { kind: 'archived', path: 'assets/prior.wav' },
      },
    },
  ]);
  const before = f.manifest();
  const undoCount = f.host.getSnapshot().undoCount;
  const audio = {
    summary: '短片声音包装',
    bgm: { presetId: 'tech_pulse', gainDb: -8 },
    sfx: [{ sfxId: 'pop', atSec: 0.2, trackId: 'audio', gainDb: -3 }],
    ducking: { enabled: true, gainDb: -14 },
  };
  const rejected = await f.edit({ ops: [{ op: 'set_audio', ...audio }] });
  expect(readdirSync(join(f.directory, 'assets/generated'))).toHaveLength(1);
  await f.review(rejected.card.cardId, 'reject');
  expect(readdirSync(join(f.directory, 'assets/generated'))).toEqual([]);
  const { card } = await f.edit({ ops: [{ op: 'set_audio', ...audio }] });
  expect(f.manifest()).toBe(before);
  await f.review(card.cardId, 'preview');
  const view = f.host.getSnapshot().view;
  if (view.status !== 'preview') throw Error('缺少音频包装试看');
  const preview = view.work.assets.find(({ id }) => id !== 'prior');
  if (!preview) throw Error('缺少暂存音效');
  const pop = synthesizeSfxPreset('pop');
  expect(Buffer.from((await f.host.readAsset(preview.id)).bytes)).toEqual(pop.wav);
  await f.review(card.cardId, 'accept');
  const saved = f.work();
  expect(saved.assets.find(({ id }) => id === 'prior')).toEqual(
    view.work.assets.find(({ id }) => id === 'prior'),
  );
  expect(saved.assets.find(({ id }) => id === 'prior')?.licenseStatus).toBe('restricted');
  expect(saved.assets.find(({ sha256 }) => sha256 === pop.sha256)?.location).toMatchObject({
    path: expect.stringMatching(/^assets\/generated\/audio-package-[a-f0-9]{64}\.wav$/u),
  });
  expect(readdirSync(join(f.directory, 'assets/generated'))).toHaveLength(1);
  const tracks = saved.tracks.filter(({ kind }) => kind === 'audio');
  expect(tracks).toHaveLength(2);
  expect(tracks[0]?.clips[0]).toMatchObject({
    range: { startTick: 0, endTick: 60_000 },
    takes: [{ payload: { assetId: 'prior', playback: { loop: true } } }],
    effects: [{ kind: 'gain', gainDb: -8 }],
  });
  expect(tracks[1]?.clips[0]).toMatchObject({
    range: { startTick: 12_000, endTick: 12_000 + pop.durationTicks },
    effects: [{ kind: 'gain', gainDb: -3 }],
  });
  expect(saved.audioMix).toEqual({ duckingEnabled: true, duckingGainDb: -14 });
  expect(f.host.getSnapshot().undoCount).toBe(undoCount + 1);
  await f.host.dispatch({ type: 'undo' });
  expect(f.manifest()).toBe(before);
  await f.host.dispatch({ type: 'redo' });
  expect(Buffer.from((await f.host.readAsset(preview.id)).bytes)).toEqual(pop.wav);
});

it('两张待审音效卡争用同一轨道时拒绝冲突的接受', async () => {
  const f = await openWork();
  const input = { summary: '插入提示音', sfx: [{ sfxId: 'pop', atSec: 0 }] };
  const first = await f.edit({ ops: [{ op: 'set_audio', ...input }] });
  const next = await f.edit({ ops: [{ op: 'set_audio', ...input }] });
  await f.review(first.card.cardId, 'accept');
  const before = f.manifest();
  await expect(f.review(next.card.cardId, 'accept')).rejects.toThrow('音频轨道已被占用');
  expect(f.manifest()).toBe(before);
  await f.review(next.card.cardId, 'reject');
  expect(readdirSync(join(f.directory, 'assets/generated'))).toHaveLength(1);
});

it('自动模式下导演编辑沿宿主接受流程逐张落盘，并可逐步撤销', async () => {
  const f = await openWork('auto');
  const location = 'assets/captures/demo.mp4';
  writeFileSync(
    join(f.directory, 'assets/captures/demo.events.json'),
    JSON.stringify({
      schemaVersion: 1,
      fps: 30,
      durationTicks: 240_000,
      clicks: [],
      idleSpans: [{ startTick: 60_000, endTick: 120_000 }],
    }),
  );
  await f.command([
    {
      type: 'register_asset',
      asset: {
        id: 'recording',
        kind: 'video',
        sha256: '0'.repeat(64),
        licenseStatus: 'owned',
        durationTicks: 240_000,
        location: { kind: 'archived', path: location },
      },
    },
    add('main', clip('record', { kind: 'media', assetId: 'recording' }, 0, 240_000)),
    narration('read', '这是一句没有音频的长字幕。', 0, 60_000),
  ]);
  const initialUndo = f.host.getSnapshot().undoCount;
  const checkpoints = [f.manifest()];
  const checkAccepted = (card: { status: string }) => {
    expect(card.status).toBe('accepted');
    expect(f.manifest()).not.toBe(checkpoints.at(-1));
    checkpoints.push(f.manifest());
    expect(f.host.getSnapshot().undoCount).toBe(initialUndo + checkpoints.length - 1);
  };
  checkAccepted(
    (await f.edit({ ops: [{ op: 'update_clip', clipId: 'read', durationSec: 2 }] })).card,
  );
  checkAccepted(
    (
      await f.edit({
        ops: [
          { op: 'set_style', aspectRatio: '9:16' },
          { op: 'update_clip', clipId: 'record', fit: 'blur_background' },
        ],
      })
    ).card,
  );
  checkAccepted((await f.edit({ ops: [{ op: 'split_clip', clipId: 'record', atSec: 1 }] })).card);
  const template = await f.call('write_scene', { templateId: 'canvas_blueprint_orbit', atSec: 4 });
  expect(existsSync(join(f.directory, template.stagingPath))).toBe(false);
  checkAccepted(template.card);
  checkAccepted(
    (await f.call('speak_narration', { synthesize: true, syncVisualTrack: false })).card,
  );
  checkAccepted(
    (await f.edit({ ops: [{ op: 'set_audio', sfx: [{ sfxId: 'pop', atSec: 0 }] }] })).card,
  );
  for (const original of checkpoints.slice(0, -1).reverse()) {
    await f.host.dispatch({ type: 'undo' });
    expect(f.manifest()).toBe(original);
  }
});

it.skipIf(!testFfmpeg)(
  '带声小样只解析指定精剪卡的原声，拒绝跨卡、失效及指纹不符的草稿',
  async () => {
    const f = await openAudioPreview();
    const source = join(f.root, 'interview.mp4');
    makeAnalysisVideo(source);
    const transcribe = vi
      .spyOn(SpeechRecognitionService.prototype, 'transcribe')
      .mockResolvedValue(recognitionReply);
    try {
      await f.host.dispatch({ type: 'save_speech_recognition', config: localRecognition });
      await f.host.dispatch({ type: 'import_asset', filePath: source });
      const video = f.work().assets[0];
      assert(video);
      await vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[video.id]?.transcriptStatus).toBe('done'),
        { timeout: 10000 },
      );
      const before = f.manifest();
      const propose = async () => {
        const { card } = await f.edit({
          ops: [{ op: 'place_media', assetId: video.id, keepAudio: true }],
        });
        const command = card.commands.find((c) => c.type === 'add_clip');
        assert(command?.type === 'add_clip');
        const payload = command.clip.takes[0]?.payload;
        assert(payload?.kind === 'media' && payload.sourceAudio?.mode === 'on');
        return { cardId: card.cardId, id: payload.sourceAudio.assetId };
      };
      const a = await propose();
      const b = await propose();
      await f.review(b.cardId, 'preview');
      const resolveDraft = await f.preview(a.cardId.slice(0, 8));
      assert(resolveDraft);
      const relative = '.linetest/pending-audio/' + a.id + '.wav';
      expect(resolveDraft(a.id)).toBe(relative);
      expect(() => resolveDraft(b.id)).toThrow('不属于');
      expect(f.host.getSnapshot().view).toMatchObject({ status: 'preview', cardId: b.cardId });
      writeFileSync(join(f.directory, relative), '损坏');
      await expect(f.preview(a.cardId)).rejects.toThrow('指纹');
      expect(await f.preview(a.cardId, false)).toBeUndefined();
      await f.call('preview_canvas', {
        cardId: a.cardId,
        atSec: [0],
        aspectRatio: '16:9',
      });
      await f.review(a.cardId, 'reject');
      expect(() => resolveDraft(a.id)).toThrow('待审');
      expect(f.manifest()).toBe(before);
      expect(
        readdirSync(join(f.directory, 'assets')).some((name) => name.startsWith('voice-extract-')),
      ).toBe(false);
    } finally {
      transcribe.mockRestore();
    }
  },
);

it.skipIf(!testFfmpeg)('配音、底乐、音效三种待审卡各自生成有声小样，不提前归档', async () => {
  const f = await openAudioPreview();
  f.synthesizer.mockResolvedValue(tone());
  await f.command(narration('line', '你好', 0, 60000));
  const before = f.manifest();
  const { card } = await f.call('speak_narration', { clipIds: ['line'], synthesize: true });
  await f.preview(card.cardId);
  for (const input of [
    { bgm: { presetId: 'tech_pulse' } },
    { sfx: [{ sfxId: 'pop', atSec: 0 }] },
  ]) {
    const { card: pkgCard } = await f.edit({ ops: [{ op: 'set_audio', ...input }] });
    await f.preview(pkgCard.cardId);
  }
  expect(f.manifest()).toBe(before);
});
