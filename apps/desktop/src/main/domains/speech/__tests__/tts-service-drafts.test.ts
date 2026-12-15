import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { PronunciationRule, SpeechProfile, WorkCommand } from '@linetest/contracts';
import { coreDomain } from '../../../infra/ports.js';
import { SessionLog } from '../../work/storage/session-log.js';
import {
  batchSynthesizeNarrationDraft,
  generateNarration,
  proposeNarration,
  withNarrationDrafts,
  type TtsSynthesizer,
} from '../tts/tts-service.js';
import { saveRecordedVoiceClip } from '../../work/cards/work-inserts.js';
import { WorkEditor } from '../../work/editor/work-editor.js';
import { WorkRepository } from '../../work/storage/work-repository.js';
import { tone, voiceClip } from '../../../__tests__/fixtures/media-fixtures.js';

async function withNarrationEditor(
  run: (editor: WorkEditor) => Promise<void>,
  pronunciationDict: PronunciationRule[] = [],
) {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'linetest-narration-')));
  const initial = coreDomain.create('配音测试', '16:9');
  const repo = WorkRepository.create(directory, { ...initial, pronunciationDict });
  try {
    await run(
      new WorkEditor(
        repo,
        new SessionLog(repo.index, () => {}),
        withNarrationDrafts(coreDomain, repo.directory),
        () => {},
      ),
    );
  } finally {
    repo.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

function generatedClip(editor: WorkEditor) {
  const clip = editor.repo.work.tracks.find((track) => track.id === 'voice')?.clips[0];
  if (!clip) throw Error('测试作品缺少旁白');
  return clip;
}

it('显示字幕保留原文，朗读使用作品词典，原生时间映射回原词且复用缓存和锚点', async () => {
  const text = '  **GPU** 加速。\n';
  const synth = vi.fn(async () => ({
    wav: tone(),
    words: [
      { id: 'service-1', text: '图形', startTick: 1200, endTick: 6000 },
      { id: 'service-2', text: '处理器', startTick: 6100, endTick: 12000 },
      { id: 'service-3', text: '加速', startTick: 18000, endTick: 34000 },
    ],
  }));
  await withNarrationEditor(
    async (editor) => {
      const clip = voiceClip('v', text);
      const payload = clip.takes[0]?.payload;
      if (payload?.kind !== 'narration') throw Error('测试作品缺少旁白');
      payload.words = [
        { id: 'gpu-id', text: '**GPU**', startTick: 1, endTick: 9000 },
        { id: 'speed-id', text: '加速', startTick: 9000, endTick: 15000 },
      ];
      editor.command({ type: 'add_clip', trackId: 'voice', clip });
      await generateNarration(editor, 'v', { voice: 'Test' }, synth);
      expect(synth).toHaveBeenCalledWith('图形处理器 加速。', 'Test');
      const generated = generatedClip(editor).takes[0]?.payload;
      expect(generated).toMatchObject({
        text,
        words: [
          { id: 'gpu-id', text: 'GPU', startTick: 1200, endTick: 12000 },
          { id: 'speed-id', text: '加速', startTick: 18000, endTick: 34000 },
          { text: '。', startTick: 34000, endTick: 60000 },
        ],
      });
      const undoCount = editor.undoCount;
      await generateNarration(editor, 'v', { voice: 'Test' }, synth);
      expect(synth).toHaveBeenCalledOnce();
      expect(generatedClip(editor).takes[0]?.payload).toEqual(generated);
      expect(editor.undoCount).toBe(undoCount);
    },
    [{ id: 'gpu', term: 'GPU', reading: '图形处理器' }],
  );
});

it('换配置 ID、驱动、音色、倍速或读音会隔离逐句配音缓存', async () => {
  const synth = vi.fn<TtsSynthesizer>(async () => tone());
  await withNarrationEditor(async (editor) => {
    editor.command({ type: 'add_clip', trackId: 'voice', clip: voiceClip('v', '**GPU**。') });
    const profile: SpeechProfile = {
      id: 'test-profile',
      name: '测试配置',
      driver: 'openai_compat',
      enabled: true,
      apiKey: 'offline-key',
      voice: 'A',
    };
    await generateNarration(editor, 'v', { profile }, synth);
    await generateNarration(editor, 'v', { profile }, synth);
    expect(synth).toHaveBeenCalledOnce();
    await generateNarration(editor, 'v', { profile: { ...profile, id: 'other-profile' } }, synth);
    await generateNarration(editor, 'v', { profile: { ...profile, driver: 'fish_audio' } }, synth);
    await generateNarration(editor, 'v', { profile, voice: 'B' }, synth);
    await generateNarration(editor, 'v', { profile, speed: 1.2 }, synth);
    await generateNarration(
      editor,
      'v',
      { profile, pronunciationDict: [{ id: 'gpu', term: 'GPU', reading: '显卡' }] },
      synth,
    );
    expect(synth.mock.calls).toEqual([
      ['GPU。', 'A'],
      ['GPU。', 'A'],
      ['GPU。', 'A'],
      ['GPU。', 'B'],
      ['GPU。', 'A'],
      ['显卡。', 'A'],
    ]);
  });
});

it('保留上一版时排时与新候选一起生效，旧候选词表和归档保持可读', async () => {
  await withNarrationEditor(async (editor) => {
    editor.command({ type: 'add_clip', trackId: 'voice', clip: voiceClip('v', '保留旧配音。') });
    await generateNarration(editor, 'v', { voice: 'original' }, async () => tone());
    const before = generatedClip(editor);
    const retimeCommands = vi.fn((clipId: string, durationTicks: number): WorkCommand[] => [
      {
        type: 'trim_clip',
        clipId,
        range: {
          startTick: before.range.startTick,
          endTick: before.range.startTick + durationTicks,
        },
      },
    ]);
    await generateNarration(
      editor,
      'v',
      { voice: 'new', keepPreviousTake: true, retimeCommands },
      async () => tone(4000),
    );
    const after = generatedClip(editor);
    expect(retimeCommands).toHaveBeenCalledWith('v', 30_000);
    expect(after.range.endTick - after.range.startTick).toBe(30_000);
    expect(after.takes).toHaveLength(2);
    expect(after.takes[0]).toEqual(before.takes[0]);
    expect(after.activeTakeId).toBe(after.takes[1]?.id);
    expect(after.activeTakeId).not.toBe(before.activeTakeId);
    expect(editor.repo.work.assets).toHaveLength(2);
  });
});

it('配音提案朗读清理后的文本，审批前保留原候选，接受后采用新的字幕与音频', async () => {
  const synth = vi.fn<TtsSynthesizer>(async () => tone());
  await withNarrationEditor(async (editor) => {
    const original = voiceClip('v', '原旁白。');
    editor.command({ type: 'add_clip', trackId: 'voice', clip: original });
    const displayText = ' **GPU** 加速。 ';
    const result = await proposeNarration(
      editor,
      'v',
      {
        text: displayText,
        pronunciationDict: [{ id: 'gpu', term: 'GPU', reading: '显卡' }],
      },
      synth,
    );
    expect(synth).toHaveBeenCalledWith('显卡 加速。', undefined);
    expect(result.card.status).toBe('pending');
    expect(generatedClip(editor)).toEqual(original);
    editor.review(result.card.cardId, 'accept');
    const accepted = generatedClip(editor);
    expect(accepted.takes[0]).toEqual(original.takes[0]);
    expect(accepted.takes.find((take) => take.id === accepted.activeTakeId)?.payload).toMatchObject(
      {
        text: displayText,
        assetId: result.audioAssetId,
      },
    );
  });
});

it('旁白入口将配置交给网关，缓存命中后无需再次请求', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(new Uint8Array(tone())));
  vi.stubGlobal('fetch', fetch);
  try {
    await withNarrationEditor(async (editor) => {
      editor.command({ type: 'add_clip', trackId: 'voice', clip: voiceClip('v', '**网关**。') });
      const profile: SpeechProfile = {
        id: 'gateway',
        name: '测试网关',
        driver: 'openai_compat',
        enabled: true,
        apiKey: 'offline-key',
        baseUrl: 'https://speech.example/v1',
        voice: 'test',
      };
      await generateNarration(editor, 'v', { profile, speed: 1.3 });
      await generateNarration(editor, 'v', { profile, speed: 1.3 });
      expect(fetch).toHaveBeenCalledOnce();
      const [url, req] = fetch.mock.calls[0] ?? [];
      expect(String(url)).toBe('https://speech.example/v1/audio/speech');
      expect(JSON.parse(String(req?.body))).toMatchObject({
        input: '网关。',
        voice: 'test',
        speed: 1.3,
      });
      expect(generatedClip(editor).takes[0]?.payload).toMatchObject({
        text: '**网关**。',
        assetId: editor.repo.work.assets[0]?.id,
      });
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(['直接配音', '配音提案', '批量配音', '绑定录音'])(
  '%s 换用完整新录音，清除旧原声取段',
  async (entry) => {
    await withNarrationEditor(async (editor) => {
      const clip = voiceClip('v', '口播');
      clip.range.endTick = clip.range.startTick + 60_000;
      const payload = clip.takes[0]?.payload;
      if (payload?.kind !== 'narration') throw Error('缺少旁白');
      payload.assetId = 'old';
      payload.sourceRange = { startTick: 120_000, endTick: 180_000 };
      editor.command([
        {
          type: 'register_asset',
          asset: {
            id: 'old',
            kind: 'audio',
            durationTicks: 240_000,
            sha256: 'a'.repeat(64),
            location: { kind: 'archived', path: 'assets/old.wav' },
            licenseStatus: 'owned',
          },
        },
        { type: 'add_clip', trackId: 'voice', clip },
      ]);
      const synth = async () => tone();
      if (entry === '直接配音') await generateNarration(editor, clip.id, {}, synth);
      else if (entry === '绑定录音')
        saveRecordedVoiceClip(editor, {
          type: 'save_recorded_voice',
          clipId: clip.id,
          startTick: 0,
          wavBase64: tone().toString('base64'),
        });
      else {
        const { card } =
          entry === '配音提案'
            ? await proposeNarration(editor, clip.id, {}, synth)
            : await batchSynthesizeNarrationDraft(editor, { clipIds: [clip.id] }, synth);
        expect(generatedClip(editor)).toEqual(clip);
        editor.review(card.cardId, 'accept');
      }
      const current = generatedClip(editor);
      const next = current.takes.find((take) => take.id === current.activeTakeId)?.payload;
      if (next?.kind !== 'narration') throw Error('缺少新配音');
      expect(next.assetId).toBeTruthy();
      expect(next.assetId).not.toBe('old');
      expect(next.sourceRange).toBeUndefined();
    });
  },
);
