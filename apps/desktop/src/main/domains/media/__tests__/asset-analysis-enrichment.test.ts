import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AssetUnderstanding } from '@linetest/contracts';
import {
  testFfmpeg,
  makeAnalysisVideo,
} from '../../../__tests__/fixtures/asset-analysis-fixtures.js';
import { parseJpegDimensions } from '../engine/keyframe-extractor.js';
import { withCleanSegments } from '../analysis/clean-transcript.js';
import {
  initialAnalysisStatus,
  sampleShotTimestampsSec,
  type AssetAnalysisServiceOptions,
} from '../index.js';
import { createAnalysisTestHarness } from './asset-analysis-test-helpers.js';

const { rootDir, record, setup, cacheFile, sharedFixture, cleanup } = createAnalysisTestHarness();
const callPage = vi.hoisted(() => vi.fn());
vi.mock('electron', async () => {
  const { desktopPackageRoot } = await import('../../../infra/app-paths.js');
  return { app: { isPackaged: false, getAppPath: desktopPackageRoot } };
});
vi.mock('../../../infra/rasterizer-port.js', () => ({
  runWithRasterizer: async (
    _viewport: unknown,
    _signal: AbortSignal,
    run: (page: { callPage: typeof callPage }) => Promise<unknown>,
  ) => run({ callPage }),
}));

afterEach(async () => {
  callPage.mockReset();
  await cleanup();
});

const composition = {
  faceCount: 0,
  faces: [],
  subjects: [],
  text: [],
  emptyArea: { x: 0, y: 0, width: 1, height: 1 },
};
const visualNote = { summary: '蓝色海报', subjects: ['海报'], suggestedRole: 'evidence' as const };
function makeMedia(ext: string) {
  assert(testFfmpeg);
  const path = join(rootDir(), 'fixture.' + ext);
  execFileSync(testFfmpeg, [
    '-nostdin',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    ext === 'png' ? 'testsrc=s=1920x1080:r=10:d=1' : 'testsrc=s=800x450:r=10:d=1',
    ...(ext === 'mp4' ? ['-c:v', 'mpeg4'] : ['-frames:v', '1']),
    path,
  ]);
  return record(path, 'asset', ext === 'mp4' ? 'video' : 'image');
}

it.skipIf(!testFfmpeg)(
  '静态图排队并经离屏端口检测，自动和手写场记均可从作品与全局缓存恢复',
  async () => {
    const shared = sharedFixture();
    const asset = makeMedia('png');
    const root = rootDir();
    callPage.mockResolvedValueOnce(undefined).mockResolvedValueOnce(composition);
    const describe = vi
      .fn<NonNullable<AssetAnalysisServiceOptions['describeVisual']>>()
      .mockResolvedValue({ visualNote });
    const f = setup(root, testFfmpeg, shared.global, describe);
    expect(initialAnalysisStatus(asset).status).toBe('queued');
    f.service.reconcile([asset]);
    await f.service.settled();
    expect(f.service.status(asset.id)).toMatchObject({
      status: 'done',
      stage: 'composition',
      shotCount: 0,
      transcriptStatus: 'no_audio',
    });
    const imageSize = { widthPx: 1920, heightPx: 1080 };
    expect(f.service.understanding(asset.id)).toMatchObject({
      kind: 'image',
      imageSize,
      composition,
      visualNote,
      shots: [],
      keyframes: [],
      audio: { hasAudio: false },
    });
    expect(callPage).toHaveBeenNthCalledWith(
      1,
      'loadCompositionModels',
      expect.objectContaining({ face: expect.any(Uint8Array) }),
    );
    expect(callPage).toHaveBeenNthCalledWith(2, 'detectComposition', expect.any(Uint8Array));
    const input = describe.mock.calls[0]?.[0];
    assert(input?.imageJpeg);
    expect(parseJpegDimensions(input.imageJpeg)).toEqual({ widthPx: 960, heightPx: 540 });
    expect(callPage.mock.calls[1]?.[1]).toEqual(input.imageJpeg);
    expect(input.contactSheetJpeg).toBeUndefined();
    expect(f.transcribe).not.toHaveBeenCalled();
    expect(await f.service.readDetail(asset.id, false)).toMatchObject({
      imageSize,
      composition,
      visualNote,
    });
    const before = shared.work();
    before.service.reconcile([asset]);
    await before.service.settled();
    expect(before.service.understanding(asset.id)?.visualNote).toEqual(visualNote);
    const revised = { summary: '更新的场记' };
    const saved = await f.service.saveVisualNotes(asset.id, { visualNote: revised });
    expect(saved?.visualNote).toEqual(revised);
    f.abort.abort();
    for (const directory of [root, rootDir()]) {
      const next = setup(directory, testFfmpeg, shared.global, describe);
      next.service.reconcile([asset]);
      await next.service.settled();
      expect(next.service.understanding(asset.id)).toEqual(saved);
      expect(next.ffmpegPath).not.toHaveBeenCalled();
      expect(JSON.parse(readFileSync(cacheFile(next.directory, asset), 'utf8')).visualNote).toEqual(
        revised,
      );
    }
    expect(describe).toHaveBeenCalledOnce();
  },
);

it.skipIf(!testFfmpeg)(
  '模型缺失和描述失败仍保留 JPEG 原图尺寸，重试补齐构图，原件变化拒绝写入',
  async () => {
    const asset = makeMedia('jpg');
    callPage.mockRejectedValueOnce(new Error('模型不可用'));
    const f = setup(rootDir(), testFfmpeg, undefined, async () => {
      throw new Error('描述失败');
    });
    f.service.reconcile([asset]);
    await f.service.settled();
    expect(f.service.status(asset.id)).toMatchObject({ status: 'done', error: '无法分析画面构图' });
    expect(f.service.understanding(asset.id)?.imageSize).toEqual({ widthPx: 800, heightPx: 450 });
    callPage.mockResolvedValueOnce(undefined).mockResolvedValueOnce(composition);
    await f.service.retry(asset.id);
    await f.service.settled();
    expect(f.service.understanding(asset.id)?.composition).toEqual(composition);
    writeFileSync(asset.location.path, '更换的原件');
    await expect(f.service.saveVisualNotes(asset.id, { visualNote })).rejects.toThrow('指纹');
    expect(f.service.understanding(asset.id)?.visualNote).toBeUndefined();
  },
);

it.skipIf(!testFfmpeg)('单格高清拼图与镜头区间进入描述钩子，场记并发更新不互相覆盖', async () => {
  const shared = sharedFixture();
  const asset = makeMedia('mp4');
  const describe = vi
    .fn<NonNullable<AssetAnalysisServiceOptions['describeVisual']>>()
    .mockResolvedValue({ shotNotes: { 0: { summary: '测试图' } } });
  const f = setup(rootDir(), testFfmpeg, shared.global, describe);
  f.service.reconcile([asset, { ...asset, id: 'dup' }]);
  await f.service.settled();
  const input = describe.mock.calls[0]?.[0];
  assert(input?.contactSheetJpeg);
  expect(parseJpegDimensions(input.contactSheetJpeg)).toEqual({ widthPx: 480, heightPx: 300 });
  expect(input.understanding.shots[0]?.usableRanges).toEqual([{ startTick: 0, endTick: 60000 }]);
  expect(describe).toHaveBeenCalledOnce();
  expect(f.service.understanding(asset.id)?.shots[0]?.visualNote?.summary).toBe('测试图');
  const shotNote = { summary: '彩色条纹' };
  await Promise.all([
    f.service.saveVisualNotes(asset.id, { visualNote }),
    f.service.saveVisualNotes('dup', { shotNotes: { 0: shotNote } }),
  ]);
  await expect(f.service.saveVisualNotes('dup', { shotNotes: { 1: visualNote } })).rejects.toThrow(
    '序号',
  );
  await expect(
    f.service.saveVisualNotes('dup', { visualNote: { summary: ' ' } }),
  ).rejects.toThrow();
  await expect(
    f.service.saveVisualNotes('dup', { visualNote }, AbortSignal.abort()),
  ).rejects.toThrow();
  const expected = {
    visualNote,
    shots: [{ visualNote: shotNote, usableRanges: [{ startTick: 0, endTick: 60000 }] }],
  };
  expect(await f.service.readDetail(asset.id, false)).toMatchObject(expected);
  const next = shared.work();
  next.service.reconcile([asset]);
  await next.service.settled();
  expect(next.service.understanding(asset.id)).toMatchObject(expected);
});

it('长镜头按素材时间取首中尾，短镜头只取中点', () => {
  expect(sampleShotTimestampsSec({ startTick: 60000, endTick: 300000 })).toEqual([1.6, 3, 4.4]);
  expect(sampleShotTimestampsSec({ startTick: 60000, endTick: 180000 })).toEqual([2]);
});

it.skipIf(!testFfmpeg)(
  '补转写按词剔除填充词、重复短词与长气口，保留原始转写，跨作品复用',
  async () => {
    const shared = sharedFixture();
    const path = join(rootDir(), 'sample.mp4');
    makeAnalysisVideo(path);
    const asset = record(path, 'a', 'video');
    const f = shared.work();
    f.service.reconcile([asset]);
    await f.service.settled();
    const word = (text: string, startTick: number, endTick: number) => ({
      text,
      startTick,
      endTick,
    });
    const words = [
      word('呃', 0, 5000),
      word('我们', 5000, 10000),
      word('我们', 10000, 16000),
      word('开始', 16000, 24000),
      word('Hello', 60000, 68000),
      word('world', 68000, 75000),
      word('uh', 75000, 80000),
      word('嗯', 80000, 84000),
    ];
    f.transcribe.mockResolvedValueOnce({
      protocol: 'linetest-asr/1',
      segments: [
        { startTick: 0, endTick: 85000, text: '呃我们我们开始 Hello world uh 嗯', words },
        { startTick: 85000, endTick: 90000, text: 'Um!', words: [] },
      ],
    });
    Object.assign(f.config, { configured: true, driver: 'mcp' });
    f.service.configChanged();
    await f.service.settled();
    const expected = [word('我们开始', 10000, 33000), word('Hello world', 60000, 75000)];
    const next = shared.work();
    next.service.reconcile([asset]);
    await next.service.settled();
    for (const { service } of [f, next]) {
      const detail = await service.readDetail(asset.id, false);
      expect(detail.cleanSegments).toEqual(expected);
      const transcript = service.understanding(asset.id)?.transcript;
      assert(transcript?.status === 'done');
      expect(transcript.result.segments[0]?.words).toEqual(words);
    }
  },
);

it('仅句级时间戳按静音裁去首尾，句内不猜词位', () => {
  const result: AssetUnderstanding = {
    analyzerRevision: 2,
    kind: 'audio',
    sha256: 'a'.repeat(64),
    shots: [],
    keyframes: [],
    analyzedAt: '2026-01-01T00:00:00Z',
    audio: {
      hasAudio: true,
      silences: [
        { startTick: 0, endTick: 36000 },
        { startTick: 54000, endTick: 96000 },
        { startTick: 120000, endTick: 150000 },
      ],
      integratedLoudnessLufs: -20,
      loudnessRangeLu: 2,
      truePeakDbtp: -2,
    },
    transcript: {
      status: 'done',
      result: {
        protocol: 'linetest-asr/1',
        segments: [{ startTick: 0, endTick: 150000, text: '保留原文', words: [] }],
      },
    },
  };
  expect(withCleanSegments(result).cleanSegments).toEqual([
    { startTick: 27000, endTick: 129000, text: '保留原文' },
  ]);
});

it.skipIf(!testFfmpeg)(
  '重开作品后写整片场记，不将作品自带的镜头场记和干净句段带入共享缓存',
  async () => {
    const shared = sharedFixture();
    const root = rootDir();
    const path = join(root, 'source.mp4');
    makeAnalysisVideo(path);
    const asset = record(path, 'a', 'video');
    const first = setup(root, testFfmpeg, shared.global);
    first.service.reconcile([asset]);
    await first.service.settled();
    first.abort.abort();
    const file = cacheFile(first.directory, asset);
    const local: AssetUnderstanding = JSON.parse(readFileSync(file, 'utf8'));
    assert(local.shots[0]);
    local.shots[0].visualNote = { summary: '作品私有观察' };
    local.transcript = {
      status: 'done',
      result: {
        protocol: 'linetest-asr/1',
        segments: [{ startTick: 0, endTick: 20000, text: '作品私有台词', words: [] }],
      },
    };
    local.cleanSegments = [{ startTick: 0, endTick: 20000, text: '作品私有台词' }];
    writeFileSync(file, JSON.stringify(local));
    const next = setup(root, testFfmpeg, shared.global);
    next.service.reconcile([asset]);
    await next.service.settled();
    const saved = await next.service.saveVisualNotes(asset.id, { visualNote });
    expect(saved?.shots[0]?.visualNote).toEqual(local.shots[0].visualNote);
    const other = shared.work();
    other.service.reconcile([asset]);
    await other.service.settled();
    const restored = other.service.understanding(asset.id);
    expect(restored?.visualNote).toEqual(visualNote);
    expect(JSON.stringify(restored)).not.toContain('作品私有');
  },
);
