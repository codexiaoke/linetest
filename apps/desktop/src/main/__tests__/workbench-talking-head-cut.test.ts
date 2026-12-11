import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { EditProposalSchema } from '@linetest/contracts';
import { WorkEditor } from '../work-editor.js';
import type { WorkbenchHostController } from '../workbench-controller.js';
import { SpeechRecognitionService } from '../speech-recognition.js';
import * as voice from '../voice-extract.js';
import { analysisGate, makeAnalysisVideo, testFfmpeg } from './asset-analysis-fixtures.js';
import { withMediaWork, currentWork } from './media-fixtures.js';

afterEach(() => vi.restoreAllMocks());

async function importInterview(host: WorkbenchHostController, root: string) {
  if (!testFfmpeg) throw Error('缺少随包 FFmpeg');
  vi.spyOn(SpeechRecognitionService.prototype, 'transcribe').mockResolvedValue({
    protocol: 'linetest-asr/1',
    engine: { name: '合成转写', model: '测试' },
    segments: [
      {
        text: '嗯好',
        startTick: 0,
        endTick: 36000,
        words: [
          { text: '嗯', startTick: 0, endTick: 6000 },
          { text: '好', startTick: 6000, endTick: 36000 },
        ],
      },
      {
        text: '结束',
        startTick: 78000,
        endTick: 108000,
        words: [{ text: '结束', startTick: 78000, endTick: 108000 }],
      },
    ],
  });
  await host.dispatch({ type: 'set_ffmpeg_path', path: testFfmpeg });
  await host.dispatch({
    type: 'save_speech_recognition',
    config: {
      driver: 'mcp',
      command: process.execPath,
      args: '',
      toolName: 'transcribe_audio',
      language: 'zh',
    },
  });
  const path = join(root, 'interview.mp4');
  makeAnalysisVideo(path);
  await host.dispatch({ type: 'import_asset', filePath: path });
  const asset = currentWork(host).assets[0];
  if (!asset) throw Error('缺少视频');
  await vi.waitFor(
    () => expect(host.getSnapshot().assetAnalysis?.[asset.id]?.transcriptStatus).toBe('done'),
    { timeout: 15000 },
  );
  return asset.id;
}

it.skipIf(!testFfmpeg)(
  '预览仅返回逐句标记与统计，生成一次归档与声画对齐，定稿冲突整批拒绝',
  async () => {
    await withMediaWork(async (host, directory, root) => {
      const assetId = await importInterview(host, root);
      const preview = await host.previewTalkingHeadCut(assetId);
      expect(preview).toMatchObject({
        keptSegmentCount: 2,
        removedFillerCount: 1,
        removedPauseCount: 1,
        wordLevelAvailable: true,
      });
      expect(preview.sentences[0]?.removedRanges.map((r) => r.reason)).toEqual(['filler', 'pause']);
      expect(JSON.stringify(preview)).not.toContain(root);
      expect(preview).not.toHaveProperty('keptSegments');
      expect(
        await host.previewTalkingHeadCut(assetId, { selectedSegmentIndices: [] }),
      ).toMatchObject({ keptSegmentCount: 0, editedDurationTicks: 0 });
      await expect(host.previewTalkingHeadCut('missing')).rejects.toThrow('登记的视频');
      const before = currentWork(host);
      await host.dispatch({ type: 'apply_talking_head_cut', assetId, subtitleStyle: 'cinema' });
      const after = currentWork(host);
      const extracted = after.assets.find((a) => a.kind === 'audio');
      expect(extracted?.location.path).toMatch(/^assets\/voice-extract-[a-f0-9]+\.wav$/);
      if (!extracted) throw Error('缺少抽取原声');
      expect(readFileSync(join(directory, extracted.location.path)).subarray(0, 4).toString()).toBe(
        'RIFF',
      );
      const main = after.tracks.find((t) => t.kind === 'main')?.clips,
        narration = after.tracks.find((t) => t.kind === 'voice')?.clips;
      expect(main).toHaveLength(2);
      expect(narration?.map((c) => c.range)).toEqual(main?.map((c) => c.range));
      expect(main?.at(-1)?.range.endTick).toBe(preview.editedDurationTicks);
      for (const [i, c] of (main ?? []).entries()) {
        const payload = c.takes[0]?.payload;
        if (payload?.kind !== 'media') throw Error('缺少主画媒体');
        expect(narration?.[i]?.takes[0]?.payload).toMatchObject({
          kind: 'narration',
          assetId: extracted.id,
          sourceRange: payload.sourceRange,
        });
      }
      expect(after.visualTheme.subtitleStyle).toBe('cinema');
      await host.dispatch({ type: 'undo' });
      expect(currentWork(host)).toEqual(before);
      await host.dispatch({ type: 'redo' });
      expect(currentWork(host)).toEqual(after);
      const first = main?.[0];
      if (!first) throw Error('缺少主画');
      await host.dispatch({ type: 'command', command: { type: 'lock_clip', clipId: first.id } });
      const locked = currentWork(host);
      await expect(
        host.dispatch({ type: 'apply_talking_head_cut', assetId, startTick: 0 }),
      ).rejects.toThrow('定稿');
      expect(currentWork(host)).toEqual(locked);
    });
  },
  25000,
);

it.skipIf(!testFfmpeg).each(['并发修改', '取消'] as const)(
  '抽取期间%s，迟到结果不会写入原声或时间轴',
  async (action) => {
    await withMediaWork(async (host, directory, root) => {
      const assetId = await importInterview(host, root),
        gate = analysisGate(),
        started = analysisGate();
      const original = voice.extractVideoVoice;
      vi.spyOn(voice, 'extractVideoVoice').mockImplementation(async (...args) => {
        const result = await original(...args);
        started.resolve();
        await gate.promise;
        return result;
      });
      const pending = expect(
        host.dispatch({ type: 'apply_talking_head_cut', assetId }),
      ).rejects.toThrow(action === '取消' ? '取消' : '作品已修改');
      await started.promise;
      try {
        if (action === '取消') {
          const job = host.getSnapshot().jobs.find((j) => j.title === '生成口播粗剪');
          if (!job) throw Error('缺少粗剪任务');
          await host.dispatch({ type: 'cancel_job', jobId: job.id });
        } else
          await host.dispatch({
            type: 'command',
            command: { type: 'set_aspect_ratio', aspectRatio: '9:16' },
          });
      } finally {
        gate.resolve();
      }
      await pending;
      expect(currentWork(host).assets).toHaveLength(1);
      expect(
        readdirSync(join(directory, 'assets')).filter((p) => p.startsWith('voice-extract-')),
      ).toEqual([]);
    });
  },
  25000,
);

it.skipIf(!testFfmpeg)(
  '抽取中进入修改卡试看时不提交，试看内直接请求在入队前拒绝',
  async () => {
    let editor: WorkEditor | undefined;
    await withMediaWork(
      async (host, directory, root) => {
        const assetId = await importInterview(host, root);
        if (!editor) throw Error('缺少作品编辑器');
        const before = currentWork(host);
        const card = editor.propose(
          EditProposalSchema.parse({
            summary: '切换画幅',
            commands: [{ type: 'set_aspect_ratio', aspectRatio: '9:16' }],
          }),
          { requireReview: true },
        );
        const extract = voice.extractVideoVoice;
        const spy = vi.spyOn(voice, 'extractVideoVoice').mockImplementation(async (...args) => {
          const extracted = await extract(...args);
          await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'preview' });
          return extracted;
        });
        const cut = { type: 'apply_talking_head_cut', assetId };
        await expect(host.dispatch(cut)).rejects.toThrow('退出试看');
        await expect(host.dispatch(cut)).rejects.toThrow('退出试看');
        expect(spy).toHaveBeenCalledTimes(1);
        expect(host.getSnapshot().view.status).toBe('preview');
        await host.dispatch({ type: 'review_card', cardId: card.cardId, action: 'end_preview' });
        expect(currentWork(host)).toEqual(before);
        expect(
          readdirSync(join(directory, 'assets')).some((p) => p.startsWith('voice-extract-')),
        ).toBe(false);
      },
      { createWorkEditor: (...args) => (editor = new WorkEditor(...args)) },
    );
  },
  25000,
);
