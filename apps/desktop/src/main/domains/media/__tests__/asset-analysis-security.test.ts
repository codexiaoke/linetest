import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  AssetUnderstandingDetailSchema,
  type AssetRecord,
  type AssetUnderstanding,
} from '@linetest/contracts';
import {
  analysisGate,
  makeAnalysisVideo,
  testFfmpeg,
} from '../../../__tests__/fixtures/asset-analysis-fixtures.js';
import { tone, withMediaWork } from '../../../__tests__/fixtures/media-fixtures.js';
import * as wav from '../../../infra/media/speech-recognition-wav.js';
import { ANALYZER_REVISION, AssetAnalysisCache } from '../analysis/asset-analysis-cache.js';
import * as images from '../analysis/asset-analysis-images.js';
import { analysisEligibility } from '../analysis/asset-analysis-service.js';
import { CompositionAssetError } from '../engine/composition-assets.js';
import * as media from '../engine/index.js';
import * as composition from '../engine/shot-composition.js';
import * as quality from '../engine/shot-quality.js';
import { createAnalysisTestHarness } from './asset-analysis-test-helpers.js';

const { rootDir, record, setup, cacheFile, cleanup } = createAnalysisTestHarness();

afterEach(cleanup);

it('按归档来源决定分析范围，采集、生成和外部同名素材照常分析', () => {
  const asset: AssetRecord = {
    id: 'a',
    kind: 'audio',
    sha256: 'a'.repeat(64),
    licenseStatus: 'unconfirmed',
    location: { kind: 'external', path: '/tmp/tts-user.wav' },
  };
  expect(analysisEligibility(asset)).toBe('full');
  for (const [path, expected] of [
    ['assets/tts-a.wav', 'skip'],
    ['assets/bgm-a.wav', 'skip'],
    ['assets/sfx-a.wav', 'skip'],
    ['assets/voice-rec-a.wav', 'audio_only'],
    ['assets/voice-extract-a.wav', 'skip'],
    ['assets/captures/tts-a.wav', 'full'],
    ['assets/generated/a.wav', 'full'],
  ]) {
    assert(path);
    expect(analysisEligibility({ ...asset, location: { kind: 'archived', path } })).toBe(expected);
  }
});

it.skipIf(!testFfmpeg)('宿主合成音频跳过，口播只做统计，同指纹外部录音仍可转写', async () => {
  const f = setup(rootDir());
  Object.assign(f.config, { configured: true, driver: 'mcp' });
  const name = 'assets/voice-rec-a.wav';
  const path = join(f.directory, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, tone());
  const imported = record(path, 'external', 'audio');
  const voice: AssetRecord = {
    ...imported,
    id: 'recording',
    location: { kind: 'archived', path: name },
  };
  const generated = ['tts', 'bgm', 'sfx'].map((id) => ({
    ...voice,
    id,
    location: { kind: 'archived' as const, path: 'assets/' + id + '-a.wav' },
  }));
  f.service.reconcile([...generated, voice]);
  await f.service.settled();
  for (const { id } of generated) expect(f.service.status(id)?.status).toBe('skipped');
  expect(f.service.understanding(voice.id)).toMatchObject({
    audio: { hasAudio: true },
    transcript: { status: 'not_applicable' },
  });
  expect(f.transcribe).not.toHaveBeenCalled();
  f.service.reconcile([...generated, voice, imported]);
  await f.service.settled();
  expect(f.transcribe).toHaveBeenCalledTimes(1);
  expect(f.service.status(imported.id)?.transcriptStatus).toBe('done');
  expect(f.service.status(voice.id)?.transcriptStatus).toBe('not_applicable');
  f.service.reconcile([imported]);
  f.service.reconcile([imported, voice]);
  await f.service.settled();
  expect(f.service.status(voice.id)?.transcriptStatus).toBe('not_applicable');
  expect(f.service.status(imported.id)?.transcriptStatus).toBe('done');
  expect(f.transcribe).toHaveBeenCalledTimes(1);
});

it('前缀碰撞的两份缓存独立发布、读取和更新', async () => {
  const root = rootDir();
  const cache = new AssetAnalysisCache(root);
  const signal = new AbortController().signal;
  const first: AssetUnderstanding = {
    sha256: 'a'.repeat(64),
    analyzerRevision: ANALYZER_REVISION,
    kind: 'audio',
    shots: [],
    keyframes: [],
    audio: {
      hasAudio: true,
      silences: [],
      integratedLoudnessLufs: -24,
      loudnessRangeLu: 1,
      truePeakDbtp: -8,
    },
    transcript: { status: 'not_configured' },
    analyzedAt: new Date().toISOString(),
  };
  const second: AssetUnderstanding = {
    ...first,
    sha256: first.sha256.slice(0, 16) + 'b'.repeat(48),
    transcript: { status: 'awaiting_consent' },
  };
  await cache.publish(await cache.stage(), first, undefined, signal);
  expect(await cache.load(second.sha256, 'audio', signal)).toBeUndefined();
  await cache.publish(await cache.stage(), second, undefined, signal);
  expect(readdirSync(join(root, '.linetest', 'analysis')).sort()).toEqual([
    first.sha256.slice(0, 16),
    second.sha256,
  ]);
  const updated: AssetUnderstanding = {
    ...second,
    transcript: { status: 'failed', error: '测试失败' },
  };
  await cache.update(updated, signal);
  for (const expected of [updated, first]) {
    expect(await cache.load(expected.sha256, 'audio', signal)).toEqual(expected);
  }
});

it.skipIf(!testFfmpeg)('直接读原片，分析中换片不发布缓存', async () => {
  const root = rootDir();
  const f = setup(root);
  const path = join(root, 'recording.wav');
  writeFileSync(path, tone());
  const asset = record(path, 'a', 'audio');
  Object.assign(f.config, { configured: true, driver: 'mcp' });

  f.transcribe.mockImplementationOnce(async () => {
    const replacement = join(root, 'other.wav');
    writeFileSync(replacement, tone(1500));
    renameSync(replacement, path);
    return { protocol: 'linetest-asr/1', segments: [] };
  });
  f.service.reconcile([asset]);
  await f.service.settled();
  expect(f.transcribe).toHaveBeenCalledWith(
    { kind: 'file', filePath: path },
    expect.objectContaining({ pronunciationDict: expect.anything() }),
    expect.anything(),
  );
  expect(f.service.status('a')).toMatchObject({
    status: 'failed',
    error: expect.stringContaining('文件已变化'),
  });
  expect(f.service.understanding('a')).toBeUndefined();
  expect(existsSync(cacheFile(f.directory, asset))).toBe(false);
});

it.skipIf(!testFfmpeg)('原片抽帧过程中路径被换掉时丢弃图片', async () => {
  const root = rootDir();
  const f = setup(root);
  const path = join(root, 'source.mp4');
  makeAnalysisVideo(path, false);
  f.service.reconcile([record(path, 'a', 'video')]);
  await f.service.settled();
  const extract = images.extractSourceFrames;
  vi.spyOn(images, 'extractSourceFrames').mockImplementationOnce(async (...args) => {
    expect(args[1]).toBe(path);
    const frames = await extract(...args);
    renameSync(path, join(root, 'previous.mp4'));
    writeFileSync(path, 'other file');
    return frames;
  });
  await expect(f.service.sourceFrames('a', [0], new AbortController().signal)).rejects.toThrow(
    '文件已变化',
  );
});

it.skipIf(!testFfmpeg)('云端转码后换片不发送 WAV，转写失败保留原镜头', async () => {
  const root = rootDir();
  const f = setup(root);
  const path = join(root, 'source.mp4');
  makeAnalysisVideo(path);
  f.config.configured = true;
  f.service.reconcile([record(path, 'a', 'video')]);
  await f.service.settled();
  const prepare = wav.prepareRecognitionWav;
  let wavPath = '';
  vi.spyOn(wav, 'prepareRecognitionWav').mockImplementationOnce(async (...args) => {
    expect(args[0]).toEqual({ kind: 'file', filePath: path });
    const converted = await prepare(...args);
    wavPath = args[1];
    renameSync(path, join(root, 'old.mp4'));
    writeFileSync(path, 'changed');
    return converted;
  });
  f.service.transcribe('a');
  await f.service.settled();
  expect(f.transcribe).not.toHaveBeenCalled();
  expect(wavPath).toBeTruthy();
  expect(existsSync(dirname(wavPath))).toBe(false);
  expect(f.service.status('a')).toMatchObject({
    status: 'done',
    shotCount: 2,
    transcriptStatus: 'failed',
  });
  expect(f.service.understanding('a')?.transcript).toMatchObject({
    error: expect.stringContaining('文件已变化'),
  });
});

it.skipIf(!testFfmpeg)('转写写盘失败仍保留已完成的画面和音频', async () => {
  const root = rootDir();
  const f = setup(root);
  const path = join(root, 'source.mp4');
  makeAnalysisVideo(path);
  f.service.reconcile([record(path, 'a', 'video')]);
  await f.service.settled();
  vi.spyOn(AssetAnalysisCache.prototype, 'update').mockRejectedValue(new Error('/private/disk'));
  Object.assign(f.config, { configured: true, driver: 'mcp' });
  f.service.configChanged();
  await f.service.settled();
  expect(f.service.status('a')).toMatchObject({
    status: 'done',
    shotCount: 2,
    transcriptStatus: 'failed',
  });
  expect(f.service.understanding('a')).toMatchObject({
    audio: { hasAudio: true },
    transcript: { status: 'failed', error: '无法保存转写结果' },
  });
});

it.skipIf(!testFfmpeg)('分析前按视频轨时长抽帧，两秒画面四秒音轨拒绝第三秒', async () => {
  const root = rootDir();
  const f = setup(root);
  const path = join(root, 'short-video.mp4');
  makeAnalysisVideo(path, true, 4);
  const gate = analysisGate();
  f.waitForProxies.mockImplementationOnce(() => gate.promise);
  f.service.reconcile([{ ...record(path, 'a', 'video'), durationTicks: 240000 }]);
  try {
    const signal = new AbortController().signal;
    const frames = await f.service.sourceFrames('a', [1.9], signal);
    expect(frames[0]?.ptsSec).toBe(1.9);
    await expect(f.service.sourceFrames('a', [3], signal)).rejects.toThrow(
      '抽帧时间超出素材画面时长',
    );
  } finally {
    gate.resolve();
  }
});

it.skipIf(!testFfmpeg)('视频轨缺少 duration 的容器在 EOF 准确报告越界', async () => {
  assert(testFfmpeg);
  const path = join(rootDir(), 'duration.mkv');
  makeAnalysisVideo(path, true, 4);
  await expect(
    images.extractSourceFrames(testFfmpeg, path, [3], { signal: new AbortController().signal }),
  ).rejects.toThrow('抽帧时间超出素材画面时长');
});

it.skipIf(!testFfmpeg)(
  '抽屉只投影镜头与台词，坏帧和缺帧不遮住其余结果，读取不会重新排队',
  async () => {
    const root = rootDir();
    const f = setup(root);
    const path = join(root, 'drawer.mp4');
    makeAnalysisVideo(path);
    const asset = record(path, 'drawer', 'video');
    Object.assign(f.config, { configured: true, driver: 'mcp' });
    const line = { text: '合成台词', startTick: 0, endTick: 60000 };
    f.transcribe.mockResolvedValueOnce({
      protocol: 'linetest-asr/1',
      engine: { name: path, model: join(root, 'model') },
      segments: [{ ...line, words: [{ ...line }] }],
    });
    await expect(f.service.readDetail('unknown', true)).rejects.toThrow('素材未登记');
    f.service.reconcile([asset]);
    await expect(f.service.readDetail(asset.id, true)).rejects.toThrow('尚未完成');
    await f.service.settled();
    const detail = await f.service.readDetail(asset.id, true);
    expect(AssetUnderstandingDetailSchema.safeParse(detail).success).toBe(true);
    expect(detail.transcript).toEqual({ status: 'done', segments: [line] });
    expect(detail.shots).toHaveLength(2);
    expect(detail.shots.map((shot) => shot.quality)).toEqual([
      { grade: 'bad', issues: ['dark', 'unusable'] },
      { grade: 'bad', issues: ['overexposed', 'unusable'] },
    ]);
    expect(detail.shots.every((shot) => shot.jpeg instanceof Uint8Array)).toBe(true);
    const text = await f.service.readDetail(asset.id, false);
    expect(text.shots.every((shot) => !('jpeg' in shot))).toBe(true);
    expect(JSON.stringify(text)).not.toMatch(/keyframes|drawer\.mp4|model|words|sha256|engine/);
    const dir = dirname(cacheFile(f.directory, asset));
    writeFileSync(join(dir, 'keyframes', 'shot-0000.jpg'), '坏图');
    const partial = await f.service.readDetail(asset.id, true);
    expect(partial.shots[0]?.jpeg).toBeNull();
    expect(partial.shots[1]?.jpeg).toBeInstanceOf(Uint8Array);
    rmSync(dir, { recursive: true });
    const missing = await f.service.readDetail(asset.id, true);
    expect(missing.shots.map((shot) => shot.jpeg)).toEqual([null, null]);
    expect(missing.transcript).toEqual(detail.transcript);
    expect(f.service.status(asset.id)?.status).toBe('done');
  },
);

it('宿主详情读取拒绝非法参数、陌生素材和已关闭的作品', async () => {
  await withMediaWork(async (host) => {
    await expect(host.readAssetUnderstanding('')).rejects.toThrow();
    await expect(host.readAssetUnderstanding('missing', 'true')).rejects.toThrow('读取选项无效');
    await expect(host.readAssetUnderstanding('missing')).rejects.toThrow('素材未登记');
    await host.dispatch({ type: 'close_work' });
    await expect(host.readAssetUnderstanding('missing')).rejects.toThrow('打开作品');
  });
});

it.skipIf(!testFfmpeg)('导演重试在核查首帧期间取消，停止后续读取且不触发后台重建', async () => {
  const root = rootDir();
  const f = setup(root);
  const path = join(root, 'retry.mp4');
  makeAnalysisVideo(path);
  f.service.reconcile([record(path, 'a', 'video')]);
  await f.service.settled();
  expect(f.service.understanding('a')?.keyframes.length).toBeGreaterThan(1);
  const cancel = new AbortController();
  const read = vi.spyOn(AssetAnalysisCache.prototype, 'frame').mockImplementationOnce(async () => {
    cancel.abort(new Error('取消核查'));
    return Buffer.alloc(0);
  });
  f.changed.mockClear();
  await expect(f.service.retry('a', 'director', cancel.signal)).rejects.toThrow('取消核查');
  expect(read).toHaveBeenCalledOnce();
  expect(f.changed).not.toHaveBeenCalled();
  expect(f.service.status('a')?.status).toBe('done');
});

it.skipIf(!testFfmpeg)('构图缺失、过期或损坏均仅补一次构图，保留其他阶段和转写', async () => {
  const root = rootDir();
  const first = setup(root);
  const path = join(root, 'shot.mp4');
  makeAnalysisVideo(path);
  const asset = record(path, 'a', 'video');
  Object.assign(first.config, { configured: true, driver: 'mcp' });
  first.service.reconcile([asset]);
  await first.service.settled();
  first.abort.abort();
  const original = first.service.understanding('a');
  assert(
    original?.shots[0]?.composition &&
      original.qualityRevision &&
      original.transcript.status === 'done',
  );
  const file = cacheFile(first.directory, asset);
  const detect = vi.spyOn(media, 'detectShots');
  const frames = vi.spyOn(media, 'extractShotKeyframes');
  const audio = vi.spyOn(media, 'analyzeAudio');
  const grade = vi.spyOn(quality, 'analyzeShotQuality');
  for (const kind of ['missing', 'stale', 'broken']) {
    const old = structuredClone(original);
    if (kind === 'missing') {
      delete old.compositionRevision;
      for (const shot of old.shots) delete shot.composition;
    } else if (kind === 'stale') old.compositionRevision = composition.COMPOSITION_REVISION + 1;
    else {
      const face = old.shots[0]?.composition?.faces[0];
      assert(face);
      face.confidence = 2;
    }
    writeFileSync(file, JSON.stringify(old));
    const next = setup(root);
    next.compose.mockClear();
    next.service.reconcile([asset, { ...asset, id: 'b' }]);
    await next.service.settled();
    expect(next.service.understanding('b')).toEqual(original);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(original);
    expect(next.compose).toHaveBeenCalledTimes(1);
    expect(next.transcribe).not.toHaveBeenCalled();
    expect((await next.service.readDetail('a', true)).shots[0]?.composition).toEqual(
      original.shots[0].composition,
    );
    next.abort.abort();
  }
  for (const spy of [detect, frames, audio, grade]) expect(spy).not.toHaveBeenCalled();
});

it.skipIf(!testFfmpeg)(
  '模型校验失败保留质量与转写，取消构图不发布半份结果，重开后自愈',
  async () => {
    const root = rootDir();
    const f = setup(root);
    const path = join(root, 'bad.mp4');
    makeAnalysisVideo(path);
    const asset = record(path, 'a', 'video');
    Object.assign(f.config, { configured: true, driver: 'mcp' });
    f.compose.mockRejectedValueOnce(new CompositionAssetError());
    f.service.reconcile([asset]);
    await f.service.settled();
    expect(f.service.status('a')).toMatchObject({
      status: 'done',
      error: expect.stringContaining('校验失败'),
      transcriptStatus: 'done',
    });
    const file = cacheFile(f.directory, asset);
    const cached = readFileSync(file, 'utf8');
    expect(JSON.parse(cached).qualityRevision).toBe(quality.QUALITY_REVISION);
    expect(JSON.parse(cached).compositionRevision).toBeUndefined();
    const gate = analysisGate();
    f.compose.mockImplementationOnce(async (_ffmpeg, _path, _shots, { signal, onProgress }) => {
      onProgress(1);
      gate.resolve();
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      );
    });
    await f.service.retry('a');
    await gate.promise;
    expect(f.service.status('a')).toMatchObject({ status: 'running', stage: 'composition' });
    f.abort.abort();
    await f.service.settled();
    expect(readFileSync(file, 'utf8')).toBe(cached);
    const next = setup(root);
    next.service.reconcile([asset]);
    await next.service.settled();
    expect(next.service.status('a')?.error).toBeUndefined();
    expect(next.service.understanding('a')?.compositionRevision).toBe(
      composition.COMPOSITION_REVISION,
    );
    expect(next.transcribe).not.toHaveBeenCalled();
  },
);
