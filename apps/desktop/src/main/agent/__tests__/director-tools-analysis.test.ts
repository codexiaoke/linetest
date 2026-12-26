import assert from 'node:assert/strict';
import { existsSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { buildCompactMcpToolResult } from '../../../acp-bridge/compact-tools.js';
import * as analysisImages from '../../domains/media/analysis/asset-analysis-images.js';
import * as analysisMedia from '../../domains/media/engine/index.js';
import { parseJpegDimensions } from '../../domains/media/engine/keyframe-extractor.js';
import { hashFileHandle } from '../../domains/media/ingest/asset-ingest.js';
import { SpeechRecognitionService } from '../../domains/speech/recognition/speech-recognition.js';
import {
  analysisGate,
  expectReaped,
  fakeAnalysisBinary,
  makeAnalysisVideo,
  testFfmpeg,
} from '../../__tests__/fixtures/asset-analysis-fixtures.js';
import { tone } from '../../__tests__/fixtures/media-fixtures.js';
import {
  localRecognition,
  mockComposition,
  openWork,
  recognitionReply,
  wave,
} from './director-tools-harness.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, mkdtemp: vi.fn(fs.mkdtemp) };
});

it.skipIf(!testFfmpeg)(
  '导演重试失败、不支持和关键帧损坏的分析，正常时不重排，全程不制卡',
  async () => {
    const f = await openWork();
    mockComposition();
    const path = join(f.root, 'retry.mp4');
    makeAnalysisVideo(path, false);
    const detect = vi
      .spyOn(analysisMedia, 'detectShots')
      .mockRejectedValueOnce(new Error('模拟失败'))
      .mockRejectedValueOnce(
        new analysisMedia.MediaAnalysisError('UNSUPPORTED_CODEC', '模拟不支持'),
      );
    try {
      await f.host.dispatch({ type: 'import_asset', filePath: path });
      const asset = f.work().assets[0];
      assert(asset);
      const manifest = f.manifest();
      const retry = () =>
        f.media({
          assetId: asset.id,
          retryAnalysis: true,
          includeContactSheet: false,
        });
      const waitFor = (status: string) =>
        vi.waitFor(
          () => expect(f.host.getSnapshot().assetAnalysis[asset.id]?.status).toBe(status),
          { timeout: 5000 },
        );
      await waitFor('failed');
      expect((await retry()).analysis.status).toBe('queued');
      await waitFor('unsupported');
      expect((await retry()).analysis.status).toBe('queued');
      await waitFor('done');
      expect(await retry()).toMatchObject({
        analysis: { status: 'done' },
        message: '分析正常，无需重试',
      });
      expect(detect).toHaveBeenCalledTimes(3);
      const frame = join(
        f.directory,
        '.linetest',
        'analysis',
        asset.sha256.slice(0, 16),
        'keyframes',
        'shot-0000.jpg',
      );
      writeFileSync(frame, 'damaged');
      expect((await retry()).analysis.status).toBe('queued');
      await waitFor('done');
      // 作品副本损坏时先用全局副本自愈；两处均不可用才重新切镜。
      expect(detect).toHaveBeenCalledTimes(3);
      expect((await f.media({ assetId: asset.id })).contactSheet?.mimeType).toBe('image/jpeg');
      await f.host.dispatch({ type: 'clear_analysis_cache' });
      writeFileSync(frame, 'damaged again');
      expect((await retry()).analysis.status).toBe('queued');
      await waitFor('done');
      expect(detect).toHaveBeenCalledTimes(4);
      expect((await f.media({ assetId: asset.id })).contactSheet?.mimeType).toBe('image/jpeg');
      expect(f.manifest()).toBe(manifest);
      expect((await f.outline()).pendingCardCount).toBe(0);
    } finally {
      detect.mockRestore();
    }
  },
);

it.skipIf(!testFfmpeg)('导演重试不代替逐素材云端同意，转写失败只允许本地补转写', async () => {
  const f = await openWork();
  const path = join(f.root, 'voice.wav');
  writeFileSync(path, tone());
  const asr = vi
    .spyOn(SpeechRecognitionService.prototype, 'transcribe')
    .mockRejectedValueOnce(new Error('模拟云端失败'))
    .mockResolvedValue(recognitionReply);
  try {
    await f.host.dispatch({
      type: 'configure_plugin',
      pluginId: 'openai_speech',
      enabled: true,
      settings: { baseUrl: 'https://asr.example.test', apiKey: 'synthetic-only' },
    });
    await f.host.dispatch({ type: 'import_asset', filePath: path });
    const asset = f.work().assets[0];
    assert(asset);
    const manifest = f.manifest();
    const retry = () => f.media({ assetId: asset.id, retryAnalysis: true });
    const waitFor = (status: string) =>
      vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[asset.id]?.transcriptStatus).toBe(status),
        { timeout: 5000 },
      );
    await waitFor('awaiting_consent');
    expect((await retry()).analysis.transcriptStatus).toBe('awaiting_consent');
    expect(asr).not.toHaveBeenCalled();
    await f.host.dispatch({ type: 'transcribe_asset', assetId: asset.id });
    await waitFor('failed');
    expect(await retry()).toMatchObject({
      analysis: { status: 'done', transcriptStatus: 'failed' },
      message: '重新转写需要用户确认发送到云端',
    });
    expect(asr).toHaveBeenCalledTimes(1);
    await f.host.dispatch({ type: 'save_speech_recognition', config: localRecognition });
    expect((await retry()).analysis.transcriptStatus).toBe('transcribing');
    await waitFor('done');
    expect(asr).toHaveBeenCalledTimes(2);
    expect(f.manifest()).toBe(manifest);
    expect((await f.outline()).pendingCardCount).toBe(0);
  } finally {
    asr.mockRestore();
  }
});

it.skipIf(!testFfmpeg)(
  '素材理解经真实工具桥读取：代理优先、原片 PTS、逐素材云端同意、拼图与台词检索',
  async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const proxy = vi.fn(async () => {
      await gate;
      return { status: 'unavailable' as const, reason: '本用例主动暂停代理生成' };
    });
    const f = await openWork('approval_required', { ensureVideoProxy: proxy });
    mockComposition();
    const path = join(f.root, 'external.mp4');
    makeAnalysisVideo(path);
    const calls = vi.spyOn(SpeechRecognitionService.prototype, 'transcribe').mockResolvedValue({
      protocol: 'linetest-asr/1',
      engine: { name: '测试识别', model: '/private/analysis-models/测试模型' },
      segments: [
        { startTick: 0, endTick: 24000, text: '前文', words: [] },
        {
          startTick: 24000,
          endTick: 60000,
          text: 'ＡＩ，剪 辑。',
          words: [{ startTick: 25000, endTick: 30000, text: 'ＡＩ' }],
        },
        { startTick: 60000, endTick: 90000, text: 'ai剪辑', words: [] },
      ],
    });
    try {
      await f.host.dispatch({ type: 'import_asset', filePath: path });
      const a = f.work().assets[0];
      assert(a);
      expect(a.location.kind).toBe('external');
      expect(f.work().tracks.every((t) => t.clips.length === 0)).toBe(true);
      const manifest = f.manifest();
      await vi.waitFor(() => expect(proxy).toHaveBeenCalled());
      const waiting = await f.media({ assetId: a.id });
      expect(waiting.analysis.status).toBe('queued');
      expect(waiting).not.toHaveProperty('shots');
      const frames = await f.media({
        assetId: a.id,
        framesAtSec: [1.25, 0.05, 1.999],
      });
      assert(frames.sourceFrames);
      expect(frames.sourceFrames.map((item) => item.ptsSec)).toEqual([1.2, 0, 1.9]);
      const images = buildCompactMcpToolResult(frames);
      expect(images.content.filter((c) => c.type === 'image')).toHaveLength(3);
      for (const { image } of frames.sourceFrames) {
        expect(image.mimeType).toBe('image/jpeg');
        const size = parseJpegDimensions(Buffer.from(image.data, 'base64'));
        expect(Math.max(size.widthPx, size.heightPx)).toBeLessThanOrEqual(960);
        expect(JSON.stringify(images.structuredContent)).not.toContain(image.data);
      }
      expect(f.host.getSnapshot().assetAnalysis[a.id]?.status).toBe('queued');
      await expect(f.media({ assetId: a.id, framesAtSec: [2] })).rejects.toThrow('超出');
      release();
      await vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[a.id]?.status).toBe('done'),
        { timeout: 5000 },
      );
      expect(calls).not.toHaveBeenCalled();
      await f.host.dispatch({
        type: 'configure_plugin',
        pluginId: 'openai_speech',
        enabled: true,
        settings: { baseUrl: 'https://asr.example.test', apiKey: 'synthetic-only' },
      });
      await vi.waitFor(() =>
        expect(f.host.getSnapshot().assetAnalysis[a.id]?.transcriptStatus).toBe('awaiting_consent'),
      );
      expect(calls).not.toHaveBeenCalled();
      await f.host.dispatch({ type: 'transcribe_asset', assetId: a.id });
      await vi.waitFor(() =>
        expect(f.host.getSnapshot().assetAnalysis[a.id]?.transcriptStatus).toBe('done'),
      );
      expect(calls).toHaveBeenCalledTimes(1);
      const inspected = await f.media({ assetId: a.id });
      const sheet = inspected.contactSheet;
      assert(sheet);
      const compact = buildCompactMcpToolResult(inspected);
      expect(compact.content.filter((c) => c.type === 'image')).toHaveLength(1);
      expect(JSON.stringify(compact.structuredContent)).not.toContain(sheet.data);
      expect(parseJpegDimensions(Buffer.from(sheet.data, 'base64'))).toEqual({
        widthPx: 960,
        heightPx: 300,
      });
      expect(inspected.transcript?.engine).toEqual({ name: '测试识别', model: '测试模型' });
      expect(inspected.shots).toHaveLength(2);
      const rect = { x: 0, y: 0, width: 0.5, height: 0.5 };
      expect(inspected.shots?.[0]?.composition).toEqual({
        faceCount: 1,
        subjects: [{ ...rect, category: 'person' }],
        text: [rect],
        emptyArea: { ...rect, y: 0.5, width: 1 },
      });
      expect(inspected.shots?.map((shot) => shot.quality)).toEqual([
        { grade: 'bad', issues: ['dark', 'unusable'] },
        { grade: 'bad', issues: ['overexposed', 'unusable'] },
      ]);
      expect(inspected.shots?.[1]).toMatchObject({ startTick: 60000, startSec: 1, endSec: 2 });
      expect(inspected.transcript?.segments?.[1]).not.toHaveProperty('words');
      const withWords = await f.media({
        assetId: a.id,
        includeContactSheet: false,
        includeWords: true,
      });
      expect(withWords.transcript?.segments?.[1]?.words).toHaveLength(1);
      expect(withWords).not.toHaveProperty('contactSheet');
      await verifyVisualNotes(f, a.id);
      expect(f.manifest()).toBe(manifest);

      // 再登记一份不同指纹的有声素材，覆盖率只把已完成识别的原片计入分子。
      const wavePath = join(f.root, 'unconfirmed.wav');
      writeFileSync(wavePath, wave());
      await f.host.dispatch({ type: 'import_asset', filePath: wavePath });
      const search = await f.search({ query: 'aI-剪辑', limit: 1 });
      expect(search).toMatchObject({
        coverage: '已转写 1 个素材 / 共 2 个视听素材',
        matches: [
          {
            assetId: a.id,
            segmentIndex: 1,
            inSec: 0.4,
            matchKind: 'transcript',
            before: '前文',
            after: 'ai剪辑',
          },
        ],
      });
      expect(
        (await f.search({ query: 'ＡＩ，剪辑', assetIds: [a.id] })).matches.map(
          (m) => m.segmentIndex,
        ),
      ).toEqual([1, 2]);
      const { inventory: listed } = await f.outline();
      assert(listed);
      expect(listed.assets[0]?.analysis).toMatchObject({ shotCount: 2, transcriptStatus: 'done' });
      const location = { path: basename(a.location.path), external: true };
      expect(inspected).toMatchObject({ ...location, localPath: a.location.path });
      expect(search.matches[0]).toMatchObject({
        externalFileName: location.path,
        localPath: a.location.path,
      });
      expect(listed.assets[0]?.location).toEqual({ kind: 'external', ...location });
      expect(listed.assets[0]?.localPath).toBe(a.location.path);
      const exposed = JSON.stringify([
        listed,
        frames,
        inspected,
        search,
        listed.assets[0]?.analysis,
        f.host.getSnapshot().assetAnalysis,
      ]);
      // 内部缓存目录与快照严禁泄露，但外接 ACP 回执中的已登记素材 localPath 合法存在。
      for (const p of ['.linetest/analysis', 'keyframes/shot-']) {
        expect(exposed).not.toContain(p);
      }
      expect(JSON.stringify(f.host.getSnapshot().assetAnalysis)).not.toContain(f.root);
      expect((await f.outline()).pendingCardCount).toBe(0);
    } finally {
      release();
      calls.mockRestore();
    }
  },
);

it
  .skipIf(!testFfmpeg || process.platform === 'win32')
  .each(['cancel_job', 'disconnect', 'close_work'] as const)(
  '原片抽帧遇到 %s 实际回收子进程',
  async (mode) => {
    const f = await openWork();
    const path = join(f.root, 'source.mp4');
    makeAnalysisVideo(path, false);
    await f.host.dispatch({ type: 'import_asset', filePath: path });
    const asset = f.work().assets[0];
    assert(asset);
    await vi.waitFor(
      () => expect(f.host.getSnapshot().assetAnalysis[asset.id]?.status).toBe('done'),
      { timeout: 5000 },
    );
    const fake = fakeAnalysisBinary(f.root, 'hold');
    await f.host.dispatch({ type: 'set_ffmpeg_path', path: fake.command });
    const response = f.media({ assetId: asset.id, framesAtSec: [0] }).catch(() => undefined);
    const pid = await fake.pid();
    if (mode === 'cancel_job') {
      const job = f.host
        .getSnapshot()
        .jobs.find((j) => j.title === '抽取素材原片画面' && j.state.status === 'running');
      assert(job);
      await f.host.dispatch({ type: 'cancel_job', jobId: job.id });
    } else if (mode === 'disconnect') f.disconnect();
    else await f.host.dispatch({ type: 'close_work' });
    await expectReaped(pid);
    await response;
  },
);

it.skipIf(!testFfmpeg)('分析、原片抽帧与缓存命中共享媒体核验，直接读取登记路径', async () => {
  const hash = vi.fn(hashFileHandle);
  const gate = analysisGate();
  const proxy = vi.fn(async () => ({ status: 'unavailable' as const, reason: '测试代理' }));
  const f = await openWork('approval_required', { ensureVideoProxy: proxy, hashFileHandle: hash });
  const path = join(f.root, 'original.mp4');
  makeAnalysisVideo(path, false);
  const detect = vi.spyOn(analysisMedia, 'detectShots');
  const extract = vi.spyOn(analysisImages, 'extractSourceFrames');
  vi.mocked(mkdtemp).mockClear();
  try {
    await f.host.dispatch({ type: 'import_asset', filePath: path });
    const asset = f.work().assets[0];
    assert(asset);
    const state = () => f.host.getSnapshot().assetAnalysis[asset.id]?.status;
    await vi.waitFor(() => expect(state()).toBe('done'), { timeout: 5000 });
    expect(detect).toHaveBeenCalledTimes(1);
    expect(detect.mock.calls[0]?.[1]).toBe(realpathSync.native(path));
    await f.media({ assetId: asset.id, framesAtSec: [0.3] });
    expect(extract.mock.calls[0]?.[1]).toBe(realpathSync.native(path));
    expect(hash).not.toHaveBeenCalled();
    await f.host.dispatch({ type: 'close_work' });
    proxy.mockImplementationOnce(async () => {
      await gate.promise;
      return { status: 'unavailable', reason: '测试代理' };
    });
    await f.host.dispatch({ type: 'open_work', directory: f.directory });
    await f.newConversation();
    expect(state()).toBe('queued');
    expect(hash).not.toHaveBeenCalled();
    await f.media({ assetId: asset.id, framesAtSec: [0.3] });
    expect(hash).toHaveBeenCalledTimes(1);
    gate.resolve();
    await vi.waitFor(() => expect(state()).toBe('done'), { timeout: 5000 });
    await f.media({ assetId: asset.id, framesAtSec: [0.3] });
    expect(hash).toHaveBeenCalledTimes(1);
    expect(detect).toHaveBeenCalledTimes(1);
    expect(
      vi
        .mocked(mkdtemp)
        .mock.calls.map(([prefix]) => String(prefix))
        .filter((prefix) => prefix.includes('linetest-analysis-source-')),
    ).toEqual([]);
  } finally {
    gate.resolve();
    detect.mockRestore();
    extract.mockRestore();
  }
});

it.skipIf(!testFfmpeg)('补转写和重排时仍可查镜头与台词，拼图损坏后自动或手动重建', async () => {
  const f = await openWork();
  const config = {
    driver: 'mcp' as const,
    command: 'fixture',
    args: '',
    language: 'zh' as const,
    toolName: 'transcribe_audio',
  };
  const reply = {
    protocol: 'linetest-asr/1' as const,
    segments: [{ text: '既有台词', startTick: 0, endTick: 12000, words: [] }],
  };
  const asr = vi.spyOn(SpeechRecognitionService.prototype, 'transcribe').mockResolvedValue(reply);
  const gate = analysisGate();
  try {
    await f.host.dispatch({ type: 'save_speech_recognition', config });
    const importVideo = async (name: string, seconds: number) => {
      const path = join(f.root, name);
      makeAnalysisVideo(path, true, seconds);
      await f.host.dispatch({ type: 'import_asset', filePath: path });
      const asset = f
        .work()
        .assets.find((item) => item.location.path === realpathSync.native(path));
      assert(asset);
      await vi.waitFor(
        () => expect(f.host.getSnapshot().assetAnalysis[asset.id]?.status).toBe('done'),
        { timeout: 5000 },
      );
      return asset;
    };
    const a = await importVideo('first.mp4', 2);
    await f.host.dispatch({ type: 'save_speech_recognition', config: { driver: 'openai_plugin' } });
    const b = await importVideo('second.mp4', 3);
    asr.mockImplementationOnce(async () => {
      await gate.promise;
      return reply;
    });
    await f.host.dispatch({ type: 'save_speech_recognition', config });
    const pending = await f.media({ assetId: b.id, includeContactSheet: false });
    expect(pending.analysis).toMatchObject({ status: 'done', transcriptStatus: 'transcribing' });
    expect(pending.shots).toHaveLength(2);
    const frame = join(
      f.directory,
      '.linetest',
      'analysis',
      a.sha256.slice(0, 16),
      'keyframes',
      'shot-0000.jpg',
    );
    rmSync(frame);
    const degraded = await f.media({ assetId: a.id });
    expect(degraded.analysis).toMatchObject({
      status: 'queued',
      error: '关键帧拼图不可用，已重新排队分析',
    });
    expect(degraded.contactSheet).toBeUndefined();
    expect(degraded.shots).toHaveLength(2);
    expect(degraded.transcript?.segments?.[0]?.text).toBe('既有台词');
    const compact = buildCompactMcpToolResult(degraded);
    expect(compact.content.map((block) => block.type)).toEqual(['text']);
    expect(JSON.stringify(compact.content)).toContain('关键帧拼图不可用，已重新排队分析');
    const queued = await f.media({ assetId: a.id, includeContactSheet: false });
    expect(queued.analysis.status).toBe('queued');
    expect(queued.shots).toHaveLength(2);
    expect((await f.search({ query: '既有台词' })).matches.map((m) => m.assetId)).toEqual([a.id]);
    gate.resolve();
    const recovered = () =>
      vi.waitFor(
        () => {
          expect(f.host.getSnapshot().assetAnalysis[a.id]?.status).toBe('done');
          expect(existsSync(frame)).toBe(true);
        },
        { timeout: 5000 },
      );
    await recovered();
    expect((await f.media({ assetId: a.id })).contactSheet?.mimeType).toBe('image/jpeg');
    writeFileSync(frame, 'bad fingerprint');
    await f.host.dispatch({ type: 'retry_asset_analysis', assetId: a.id });
    await recovered();
    expect((await f.media({ assetId: a.id })).contactSheet?.mimeType).toBe('image/jpeg');
  } finally {
    gate.resolve();
    asr.mockRestore();
  }
});

async function verifyVisualNotes(f: Awaited<ReturnType<typeof openWork>>, assetId: string) {
  const note = { summary: '海边长镜头', subjects: ['海鸥'], action: '掠过水面' };
  const shot = { summary: '海边特写', visibleText: '海滨公园' };
  const saved = await f.media({
    assetId: assetId,
    visualNote: note,
    shotNotes: { 1: shot },
    includeContactSheet: false,
  });
  expect(saved.visualNote).toEqual(note);
  expect(saved.durationSec).toBe(2);
  expect(saved.shots?.[1]).toMatchObject({
    visualNote: shot,
    usableRangesSec: expect.any(Array),
  });
  expect(saved.cleanSegments).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        text: expect.any(String),
        inSec: expect.any(Number),
        outSec: expect.any(Number),
      }),
    ]),
  );
  await expect(f.media({ assetId: assetId, shotNotes: { '-1': shot } })).rejects.toThrow();
  expect((await f.search({ query: '海边' })).matches).toMatchObject([
    { matchKind: 'visual_note' },
    { matchKind: 'visual_note', shotIndex: 1, inSec: 1, outSec: 2 },
  ]);
  for (const query of ['海鸥', '掠过', '海滨公园'])
    expect((await f.search({ query })).matches[0]?.matchKind).toBe('visual_note');
  expect((await f.outline()).inventory?.assets[0]).toMatchObject({
    visualNote: note,
    durationSec: 2,
  });
}
