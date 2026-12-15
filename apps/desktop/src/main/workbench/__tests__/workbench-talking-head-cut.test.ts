import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AutoEditBranches } from '@linetest/contracts';

import type { WorkbenchHostController } from '../workbench-controller.js';
import { SpeechRecognitionService } from '../../domains/speech/recognition/speech-recognition.js';
import * as voice from '../../domains/speech/recognition/voice-extract.js';
import { runExportPreflight } from '../../domains/export/export-preflight.js';
import {
  analysisGate,
  makeAnalysisVideo,
  testFfmpeg,
} from '../../__tests__/fixtures/asset-analysis-fixtures.js';
import {
  acceptCardRequest,
  reviewVersion,
  applyFixture,
  callDirector,
  withMediaWork,
  currentWork,
} from '../../__tests__/fixtures/media-fixtures.js';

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
  '导演精剪返回统计，接受后一次归档与声画对齐，定稿冲突整批拒绝',
  async () => {
    await withMediaWork(async (host, directory, root) => {
      const assetId = await importInterview(host, root);
      const before = currentWork(host);
      const input = { kind: 'talking_head_cut', summary: '精剪', assetId, subtitleStyle: 'cinema' };
      const preview = AutoEditBranches.talking_head_cut.output.parse(
        await callDirector(host, 'propose_auto_edit', input),
      );
      expect(preview).toMatchObject({
        keptSegmentCount: 2,
        removedFillerCount: 1,
        removedPauseCount: 1,
        wordLevelAvailable: true,
      });
      expect(JSON.stringify(preview)).not.toContain(root);
      await expect(
        callDirector(host, 'propose_auto_edit', { ...input, assetId: 'missing' }),
      ).rejects.toThrow('登记的视频');
      expect(currentWork(host)).toEqual(before);
      await host.dispatch(acceptCardRequest(host, preview.card.cardId));
      const after = currentWork(host);
      const extracted = after.assets.find((a) => a.kind === 'audio');
      expect(extracted?.licenseStatus).toBe('owned');
      expect(extracted?.location.path).toMatch(/^assets\/voice-extract-[a-f0-9]+\.wav$/);
      if (!extracted) throw Error('缺少抽取原声');
      expect(readFileSync(join(directory, extracted.location.path)).subarray(0, 4).toString()).toBe(
        'RIFF',
      );
      // 旧版抽取的原声沿用了原片的授权状态，预检只提示原片，也不改动登记数据。
      const legacyAudio = { ...extracted, licenseStatus: 'unconfirmed' as const };
      const legacy = {
        ...after,
        assets: after.assets.map((a) => (a.id === extracted.id ? legacyAudio : a)),
      };
      const check = await runExportPreflight(legacy, directory);
      expect(check.issues.filter((i) => i.category === 'unconfirmed_license')).toEqual([
        expect.objectContaining({ fileNames: ['interview.mp4'] }),
      ]);
      expect(legacyAudio.licenseStatus).toBe('unconfirmed');
      const main = after.tracks.find((t) => t.kind === 'main')?.clips;
      const narration = after.tracks.find((t) => t.kind === 'voice')?.clips;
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
        callDirector(host, 'propose_auto_edit', { ...input, startTick: 0 }),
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
      vi.spyOn(voice, 'extractVideoVoice').mockImplementation(async (options) => {
        const result = await original(options);
        started.resolve();
        await gate.promise;
        return result;
      });
      const pending = expect(
        callDirector(host, 'propose_auto_edit', {
          kind: 'talking_head_cut',
          summary: '精剪',
          assetId,
        }),
      ).rejects.toThrow(action === '取消' ? '取消' : '作品已变化');
      await started.promise;
      try {
        if (action === '取消') {
          const job = host.getSnapshot().jobs.find((j) => j.title === '抽取口播原声');
          if (!job) throw Error('缺少粗剪任务');
          await host.dispatch({ type: 'cancel_job', jobId: job.id });
        } else applyFixture(host, { type: 'set_aspect_ratio', aspectRatio: '9:16' });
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
  '同方案先放置带原声的原片再原位精剪，原声归档不改变审阅基线',
  async () => {
    await withMediaWork(async (host, _, root) => {
      const assetId = await importInterview(host, root);
      const plan = '口播';
      const first = await callDirector(host, 'propose_timeline_edit', {
        plan,
        summary: '原片入轨',
        commands: [
          {
            type: 'add_clip',
            trackId: 'main',
            clip: {
              id: 'interview',
              title: '采访',
              range: { startTick: 0, endTick: 120000 },
              activeTakeId: 'take',
              takes: [{ id: 'take', label: '采访', payload: { kind: 'media', assetId } }],
            },
          },
        ],
      });
      if (!('card' in first) || !first.card?.plan) throw Error('缺少入轨卡');
      const { card } = AutoEditBranches.talking_head_cut.output.parse(
        await callDirector(host, 'propose_auto_edit', {
          plan,
          kind: 'talking_head_cut',
          summary: '去掉停顿',
          assetId,
          replaceClipId: 'interview',
        }),
      );
      expect(card.plan?.dependsOn).toContain(first.card.cardId);
      await host.dispatch({
        type: 'review_plan',
        reviewVersion: reviewVersion(host, card.cardId),
        action: 'accept',
        planId: first.card.plan.id,
        cardIds: [first.card.cardId, card.cardId],
      });
      expect(currentWork(host).tracks.find((t) => t.kind === 'main')?.clips).toHaveLength(2);
      expect(currentWork(host).assets.filter((a) => a.kind === 'audio')).toHaveLength(1);
    });
  },
  25000,
);
