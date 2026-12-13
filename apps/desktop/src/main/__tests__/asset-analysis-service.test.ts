import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import * as wav from '../speech-recognition-wav.js';
import * as images from '../asset-analysis-images.js';
import * as media from '../media-analysis/index.js';
import * as composition from '../media-analysis/shot-composition.js';
import { CompositionAssetError } from '../media-analysis/composition-assets.js';
import * as quality from '../media-analysis/shot-quality.js';
import { GlobalAnalysisCache } from '../asset-analysis-global-cache.js';
import { AssetAnalysisCache, ANALYZER_REVISION } from '../asset-analysis-cache.js';
import {
  AssetUnderstandingDetailSchema,
  DEFAULT_SPEECH_RECOGNITION_SUMMARY,
  type AssetRecord,
  type AssetUnderstanding,
  type RecognitionTranscript,
} from '@linetest/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { hashFileHandle, openRegisteredAssetForRead } from '../asset-ingest.js';
import { AssetAnalysisService, analysisEligibility } from '../asset-analysis-service.js';
import { withMediaWork, tone, currentWork } from './media-fixtures.js';
import {
  fixtureComposition,
  expectReaped,
  fakeAnalysisBinary,
  analysisGate,
  makeAnalysisVideo,
  makeManyShots,
  testFfmpeg,
} from './asset-analysis-fixtures.js';

const roots: string[] = [];
const active: { abort: AbortController; service: AssetAnalysisService }[] = [];
afterEach(async () => {
  for (const { abort, service } of active.splice(0)) {
    abort.abort();
    await service.settled();
  }
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function rootDir(parent = tmpdir()) {
  const root = mkdtempSync(join(parent, 'lt-asset-analysis-'));
  roots.push(root);
  return root;
}
function record(path: string, id: string, kind: AssetRecord['kind']): AssetRecord {
  return {
    id,
    kind,
    sha256: createHash('sha256').update(readFileSync(path)).digest('hex'),
    location: { kind: 'external', path },
    licenseStatus: 'unconfirmed',
  };
}
function setup(root: string, binary = testFfmpeg, globalCache?: GlobalAnalysisCache) {
  const compose = vi
    .spyOn(composition, 'analyzeShotComposition')
    .mockImplementation(fixtureComposition);
  const directory = join(root, 'work');
  mkdirSync(directory, { recursive: true });
  const config = DEFAULT_SPEECH_RECOGNITION_SUMMARY();
  const transcript: RecognitionTranscript = {
    protocol: 'linetest-asr/1',
    engine: { name: '测试引擎', model: '测试模型' },
    segments: [{ text: '合成台词', startTick: 0, endTick: 60000, words: [] }],
  };
  const transcribe = vi.fn(async () => transcript);
  const changed = vi.fn();
  const waitForProxies = vi.fn(async () => {});
  const abort = new AbortController();
  const ffmpegPath = vi.fn(() => binary);
  const service = new AssetAnalysisService({
    directory,
    ...(globalCache && { globalCache }),
    signal: abort.signal,
    ffmpegPath,
    mediaSession: {
      async verifyAssetIdentity(asset, _identity, signal) {
        const source = await openRegisteredAssetForRead(directory, asset);
        try {
          return (await hashFileHandle(source.handle, signal)) === asset.sha256
            ? 'verified'
            : 'mismatch';
        } finally {
          await source.handle.close();
        }
      },
    },
    recognition: { summary: () => config, transcribe },
    dictionary: () => [{ id: 'p', term: '术语', reading: '读音' }],
    waitForProxies,
    changed,
  });
  active.push({ service, abort });
  return {
    directory,
    config,
    abort,
    transcribe,
    changed,
    service,
    ffmpegPath,
    waitForProxies,
    compose,
  };
}
function cacheFile(dir: string, asset: AssetRecord) {
  return join(dir, '.linetest', 'analysis', asset.sha256.slice(0, 16), 'understanding.json');
}

it.skipIf(!testFfmpeg)(
  '有声视频切分、代表帧、静音响度和本机转写落盘；同指纹登记及重新打开不再调用 FFmpeg',
  async () => {
    const root = rootDir(),
      f = setup(root);
    const path = join(root, 'cut.mp4');
    makeAnalysisVideo(path);
    const a = record(path, 'a', 'video'),
      b = { ...a, id: 'b' };
    Object.assign(f.config, { configured: true, driver: 'mcp' });
    f.service.reconcile([a, b]);
    await f.service.settled();
    expect(f.transcribe).toHaveBeenCalledTimes(1);
    expect(f.transcribe).toHaveBeenCalledWith(
      { kind: 'file', filePath: expect.any(String) },
      { pronunciationDict: [{ id: 'p', term: '术语', reading: '读音' }] },
      expect.any(AbortSignal),
    );
    expect(f.service.states()).toMatchObject({
      a: { status: 'done', shotCount: 2, segmentCount: 1, transcriptStatus: 'done' },
      b: { status: 'done', shotCount: 2 },
    });
    const file = cacheFile(f.directory, a),
      cached = JSON.parse(readFileSync(file, 'utf8'));
    expect(cached).toMatchObject({
      sha256: a.sha256,
      audio: { hasAudio: true },
      transcript: { result: { segments: [{ text: '合成台词' }] } },
    });
    for (const k of cached.keyframes)
      expect(statSync(join(file, '..', k.file)).size).toBeGreaterThan(10);
    f.abort.abort();
    const second = setup(root);
    second.service.reconcile([b, a]);
    await second.service.settled();
    expect(second.ffmpegPath).not.toHaveBeenCalled();
    expect(second.transcribe).not.toHaveBeenCalled();
    expect(second.service.states()).toEqual(f.service.states());
  },
);
it.skipIf(!testFfmpeg)(
  '旧缓存、过期版本和坏质量字段只补画面质量，重复登记只算一次，保留已付费转写',
  async () => {
    const root = rootDir(),
      first = setup(root);
    const path = join(root, 'old.mp4');
    makeAnalysisVideo(path);
    const asset = record(path, 'a', 'video');
    first.config.configured = true;
    first.service.reconcile([asset]);
    await first.service.settled();
    first.service.transcribe(asset.id);
    await first.service.settled();
    const original = first.service.understanding(asset.id);
    assert(original?.shots[0]?.quality && original.transcript.status === 'done');
    expect(first.transcribe).toHaveBeenCalledTimes(1);
    first.abort.abort();
    const file = cacheFile(first.directory, asset);
    const detect = vi.spyOn(media, 'detectShots');
    const frames = vi.spyOn(media, 'extractShotKeyframes');
    const audio = vi.spyOn(media, 'analyzeAudio');
    const compute = vi.spyOn(quality, 'analyzeShotQuality');
    for (const kind of ['missing', 'stale', 'broken']) {
      const old = structuredClone(original);
      if (kind === 'missing') {
        delete old.qualityRevision;
        for (const shot of old.shots) delete shot.quality;
      } else if (kind === 'stale') old.qualityRevision = quality.QUALITY_REVISION + 1;
      else {
        assert(old.shots[0]?.quality);
        old.shots[0].quality.shadowClipRatio = 2;
      }
      writeFileSync(file, JSON.stringify(old));
      const next = setup(root);
      next.config.configured = true;
      next.service.reconcile([asset, { ...asset, id: 'b' }]);
      await next.service.settled();
      expect(next.service.understanding('b')).toEqual(original);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(original);
      expect(next.transcribe).not.toHaveBeenCalled();
      expect(compute).toHaveBeenCalledTimes(1);
      compute.mockClear();
      next.abort.abort();
    }
    expect(detect).not.toHaveBeenCalled();
    expect(frames).not.toHaveBeenCalled();
    expect(audio).not.toHaveBeenCalled();
  },
);

it.skipIf(!testFfmpeg)('质量阶段失败仍能读镜头和转写，重试或取消不破坏基础缓存', async () => {
  const root = rootDir(),
    first = setup(root);
  const path = join(root, 'retry.mp4');
  makeAnalysisVideo(path);
  const asset = record(path, 'a', 'video');
  Object.assign(first.config, { configured: true, driver: 'mcp' });
  const compute = vi.spyOn(quality, 'analyzeShotQuality').mockRejectedValueOnce(new Error(path));
  first.service.reconcile([asset]);
  await first.service.settled();
  expect(first.service.status(asset.id)).toMatchObject({
    status: 'done',
    error: '无法分析画面质量',
    transcriptStatus: 'done',
  });
  expect((await first.service.readDetail(asset.id, true)).shots).toHaveLength(2);
  const file = cacheFile(first.directory, asset);
  const old = readFileSync(file, 'utf8');
  const detect = vi.spyOn(media, 'detectShots');
  const offline = join(root, 'offline.mp4');
  renameSync(path, offline);
  await first.service.retry(asset.id);
  await first.service.settled();
  expect(first.service.status(asset.id)).toMatchObject({ status: 'failed', stage: 'quality' });
  renameSync(offline, path);
  const gate = analysisGate();
  compute.mockImplementationOnce(async (_ffmpeg, _path, _shots, signal) => {
    gate.resolve();
    return new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
    );
  });
  await first.service.retry(asset.id);
  await gate.promise;
  expect(first.service.status(asset.id)).toMatchObject({ status: 'running', stage: 'quality' });
  first.abort.abort();
  await first.service.settled();
  expect(readFileSync(file, 'utf8')).toBe(old);
  const next = setup(root);
  next.service.reconcile([asset]);
  await next.service.settled();
  expect(next.service.understanding(asset.id)?.qualityRevision).toBe(quality.QUALITY_REVISION);
  expect(next.service.status(asset.id)?.error).toBeUndefined();
  expect(detect).not.toHaveBeenCalled();
  expect(first.transcribe).toHaveBeenCalledTimes(1);
  expect(next.transcribe).not.toHaveBeenCalled();
});

it.skipIf(!testFfmpeg)(
  '未配置后只补转写；云端逐素材同意，转写失败脱敏且保留镜头和音频，再确认可重试',
  async () => {
    const root = rootDir(),
      f = setup(root);
    const path = join(root, 'cut.mp4');
    makeAnalysisVideo(path);
    const a = record(path, 'a', 'video');
    const otherPath = join(root, 'tone.wav');
    writeFileSync(otherPath, tone());
    const b = record(otherPath, 'b', 'audio');
    f.service.reconcile([a, b]);
    await f.service.settled();
    expect(f.service.status('a')?.transcriptStatus).toBe('not_configured');
    const original = f.service.understanding('a');
    assert(original?.keyframes[0]);
    const frame = join(cacheFile(f.directory, a), '..', original.keyframes[0].file),
      mtime = statSync(frame).mtimeMs;
    f.config.configured = true;
    f.service.configChanged();
    await f.service.settled();
    expect(f.service.status('a')?.transcriptStatus).toBe('awaiting_consent');
    expect(f.transcribe).not.toHaveBeenCalled();
    f.transcribe.mockRejectedValueOnce(new Error('/private/path?token=private-secret'));
    f.service.transcribe('a');
    await f.service.settled();
    expect(f.transcribe).toHaveBeenCalledTimes(1);
    expect(f.service.understanding('a')).toMatchObject({
      audio: original.audio,
      shots: original.shots,
      keyframes: original.keyframes,
      transcript: { status: 'failed' },
    });
    expect(readFileSync(cacheFile(f.directory, a), 'utf8')).not.toContain('private-secret');
    f.service.transcribe('a');
    await f.service.settled();
    expect(f.service.status('b')?.transcriptStatus).toBe('awaiting_consent');
    expect(f.service.status('a')?.segmentCount).toBe(1);
    expect(statSync(frame).mtimeMs).toBe(mtime);
    f.config.driver = 'mcp';
    f.service.configChanged();
    await f.service.settled();
    expect(f.service.status('b')?.transcriptStatus).toBe('done');
    expect(f.service.understanding('a')?.analyzedAt).toBe(original.analyzedAt);
  },
);
it.skipIf(!testFfmpeg)(
  '损坏、过期、前缀相同但完整指纹不同以及缺帧缓存依次重算，无音轨不转写',
  async () => {
    const root = rootDir(),
      path = join(root, 'silent.mp4');
    makeAnalysisVideo(path, false);
    const a = record(path, 'a', 'video');
    for (const damage of ['initial', 'json', 'old', 'missingFrame', 'corruptFrame', 'collision']) {
      const f = setup(root),
        file = cacheFile(f.directory, a);
      if (damage === 'json') writeFileSync(file, '{');
      if (damage === 'old' || damage === 'collision') {
        const data = JSON.parse(readFileSync(file, 'utf8'));
        if (damage === 'old') data.analyzerRevision = 0;
        else data.sha256 = data.sha256.slice(0, 16) + '0'.repeat(48);
        writeFileSync(file, JSON.stringify(data));
      }
      if (damage === 'corruptFrame') {
        const path = join(file, '..', 'keyframes', 'shot-0000.jpg');
        writeFileSync(path, readFileSync(join(file, '..', 'keyframes', 'shot-0001.jpg')));
      }
      if (damage === 'missingFrame') rmSync(join(file, '..', 'keyframes', 'shot-0000.jpg'));
      f.service.reconcile([a]);
      await f.service.settled();
      expect(f.ffmpegPath).toHaveBeenCalledTimes(1);
      expect(f.service.status(a.id)).toMatchObject({
        status: 'done',
        transcriptStatus: 'no_audio',
        shotCount: 2,
      });
      expect(f.transcribe).not.toHaveBeenCalled();
      f.abort.abort();
    }
  },
);
it.skipIf(!testFfmpeg)(
  '作品素材替换和删除撤销旧任务；图像跳过、替换原件指纹不符失败；恢复后允许重排',
  async () => {
    const root = rootDir(),
      f = setup(root);
    const path = join(root, 'a.wav');
    writeFileSync(path, tone());
    const old = record(path, 'a', 'audio');
    const other = join(root, 'b.wav');
    writeFileSync(other, tone(12000));
    const fresh = record(other, 'a', 'audio');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    f.waitForProxies.mockImplementationOnce(() => gate);
    f.service.reconcile([old, { ...old, id: 'drop' }]);
    await vi.waitFor(() => expect(f.waitForProxies).toHaveBeenCalled());
    f.service.reconcile([fresh, { ...old, id: 'image', kind: 'image' }]);
    release();
    await f.service.settled();
    expect(f.service.states()).toMatchObject({
      a: { status: 'done' },
      image: { status: 'skipped' },
    });
    expect(f.service.status('drop')).toBeUndefined();
    expect(readdirSync(join(f.directory, '.linetest', 'analysis'))).toEqual([
      fresh.sha256.slice(0, 16),
    ]);
    f.service.reconcile([]);
    writeFileSync(other, tone(3000));
    f.service.reconcile([fresh]);
    await f.service.settled();
    expect(f.service.status('a')).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('指纹'),
    });
    writeFileSync(other, tone(12000));
    f.service.retry('a');
    await f.service.settled();
    expect(f.service.status('a')?.status).toBe('done');
  },
);
it.skipIf(process.platform === 'win32')(
  '不可解码的合成输入映射为 unsupported，并输出不含路径的中文原因',
  async () => {
    const root = rootDir(),
      fake = fakeAnalysisBinary(root, 'unsupported'),
      f = setup(root, fake.command);
    const path = join(root, 'invalid.mp4');
    writeFileSync(path, 'fixture');
    f.service.reconcile([record(path, 'a', 'video')]);
    await f.service.settled();
    expect(f.service.status('a')).toMatchObject({
      status: 'unsupported',
      error: '该视频编码（av1）当前无法解码',
    });
  },
);
it.skipIf(process.platform === 'win32').each(['close_work', 'exit'] as const)(
  '%s 返回时在途分析子进程已被操作系统回收',
  async (action) => {
    await withMediaWork(async (host, dir, root) => {
      const fake = fakeAnalysisBinary(root, 'hold');
      await host.dispatch({ type: 'set_ffmpeg_path', path: fake.command });
      const path = join(root, 'voice.wav');
      writeFileSync(path, tone());
      await host.dispatch({ type: 'import_asset', filePath: path });
      const pid = await fake.pid();
      if (action === 'exit') await host.close();
      else await host.dispatch({ type: 'close_work' });
      await expectReaped(pid);
      const cache = join(dir, '.linetest', 'analysis');
      expect(existsSync(cache) ? readdirSync(cache) : []).toEqual([]);
    });
  },
);

it.skipIf(!testFfmpeg)('超过 24 镜时只生成一张有首尾镜头与抽样说明的 JPEG 拼图', async () => {
  const root = rootDir();
  const f = setup(root);
  const path = join(root, 'many.mp4');
  makeManyShots(path);
  f.service.reconcile([record(path, 'many', 'video')]);
  await f.service.settled();
  expect(f.service.status('many')?.shotCount).toBe(26);
  const sheet = await f.service.contactSheet('many', new AbortController().signal);
  assert('contactSheet' in sheet && sheet.contactSheet);
  expect(sheet.sampling).toContain('26 个镜头，拼图均匀抽取 24 个（含首尾）');
  expect(sheet.contactSheet.mimeType).toBe('image/jpeg');
  expect(Buffer.from(sheet.contactSheet.data, 'base64').readUInt16BE(0)).toBe(0xffd8);
});

it.skipIf(!testFfmpeg)(
  '多条同指纹登记在本地识别配置可用后只补转写一次，两条状态同步更新',
  async () => {
    const root = rootDir(),
      f = setup(root);
    const path = join(root, 'voice.wav');
    writeFileSync(path, tone());
    const a = record(path, 'first', 'audio'),
      b = { ...a, id: 'second' };
    f.service.reconcile([a, b]);
    await f.service.settled();
    const original = f.service.understanding(a.id);
    Object.assign(f.config, { driver: 'mcp', configured: true });
    f.service.configChanged();
    await f.service.settled();
    expect(f.transcribe).toHaveBeenCalledTimes(1);
    for (const asset of [a, b]) {
      expect(f.service.status(asset.id)?.transcriptStatus).toBe('done');
      expect(f.service.understanding(asset.id)?.analyzedAt).toBe(original?.analyzedAt);
    }
  },
);
it.skipIf(process.platform === 'win32')('短时间连续阶段与重试合并为一次快照广播', async () => {
  const root = rootDir(),
    f = setup(root, fakeAnalysisBinary(root, 'unsupported').command);
  const path = join(root, 'invalid.mp4');
  writeFileSync(path, 'synthetic');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    f.service.reconcile([record(path, 'video', 'video')]);
    await f.service.settled();
    f.service.retry('video');
    await f.service.settled();
    vi.advanceTimersByTime(249);
    expect(f.changed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(f.changed).toHaveBeenCalledTimes(1);
    expect(f.service.status('video')?.status).toBe('unsupported');
  } finally {
    vi.useRealTimers();
  }
});

it('打开作品时只清理遗留的分析暂存目录', async () => {
  const root = rootDir(),
    base = join(root, 'work', '.linetest', 'analysis');
  for (const name of ['.building-abandoned', 'valid-cache'])
    mkdirSync(join(base, name), { recursive: true });
  writeFileSync(join(base, '.building-abandoned', 'partial.jpg'), 'partial');
  const f = setup(root);
  await f.service.settled();
  expect(readdirSync(base)).toEqual(['valid-cache']);
});

it.skipIf(!testFfmpeg)('补转写时整个队列保留已有镜头，原片暂时缺失只令转写失败', async () => {
  const root = rootDir(),
    f = setup(root),
    path = join(root, 'source.mp4');
  makeAnalysisVideo(path);
  const a = record(path, 'a', 'video'),
    b = { ...a, id: 'b' };
  f.service.reconcile([a, b]);
  await f.service.settled();
  Object.assign(f.config, { configured: true, driver: 'mcp' });
  rmSync(path);
  f.service.configChanged();
  for (const id of ['a', 'b']) {
    expect(f.service.status(id)).toMatchObject({
      status: 'done',
      transcriptStatus: 'transcribing',
    });
    expect(f.service.understanding(id)?.shots).toHaveLength(2);
  }
  await f.service.settled();
  for (const id of ['a', 'b']) {
    expect(f.service.status(id)).toMatchObject({ status: 'done', transcriptStatus: 'failed' });
    expect(f.service.understanding(id)?.transcript).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('素材'),
    });
  }
});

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
  const name = 'assets/voice-rec-a.wav',
    path = join(f.directory, name);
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
  const root = rootDir(),
    cache = new AssetAnalysisCache(root),
    signal = new AbortController().signal;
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
  for (const expected of [updated, first])
    expect(await cache.load(expected.sha256, 'audio', signal)).toEqual(expected);
});

it.skipIf(!testFfmpeg)('直接读原片，分析中换片不发布缓存', async () => {
  const root = rootDir(),
    f = setup(root),
    path = join(root, 'recording.wav');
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
  const root = rootDir(),
    f = setup(root),
    path = join(root, 'source.mp4');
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
  const root = rootDir(),
    f = setup(root),
    path = join(root, 'source.mp4');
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
  const root = rootDir(),
    f = setup(root),
    path = join(root, 'source.mp4');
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
  const root = rootDir(),
    f = setup(root),
    path = join(root, 'short-video.mp4');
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
    images.extractSourceFrames(testFfmpeg, path, [3], undefined, new AbortController().signal),
  ).rejects.toThrow('抽帧时间超出素材画面时长');
});

it.skipIf(!testFfmpeg)(
  '抽屉只投影镜头与台词，坏帧和缺帧不遮住其余结果，读取不会重新排队',
  async () => {
    const root = rootDir(),
      f = setup(root);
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
  const root = rootDir(),
    first = setup(root);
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
  const detect = vi.spyOn(media, 'detectShots'),
    frames = vi.spyOn(media, 'extractShotKeyframes'),
    audio = vi.spyOn(media, 'analyzeAudio'),
    grade = vi.spyOn(quality, 'analyzeShotQuality');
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
    const root = rootDir(),
      f = setup(root);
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
    f.compose.mockImplementationOnce(async (_ffmpeg, _path, _shots, signal, progress) => {
      progress(1);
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

function sharedFixture(volume?: string) {
  const configDir = rootDir(volume);
  const global = new GlobalAnalysisCache(configDir);
  return {
    global,
    configDir,
    directory: join(configDir, 'cache', 'analysis'),
    work: () => setup(rootDir(), testFfmpeg, global),
  };
}

it.skipIf(!testFfmpeg)(
  '全局复用已确认云端转写，复制文件可跨卷，清空后各作品仍可独立读取',
  async () => {
    // 可指定另一个临时挂载卷，在独占子目录中验证真实跨设备复制。
    const volume = process.env.LINETEST_TEST_CACHE_VOLUME;
    const shared = sharedFixture(volume);
    const first = shared.work();
    if (volume) expect(statSync(shared.configDir).dev).not.toBe(statSync(first.directory).dev);
    const source = join(rootDir(), '私有原片.mp4');
    makeAnalysisVideo(source);
    const asset = record(source, 'video', 'video');
    const shots = vi.spyOn(media, 'detectShots');
    first.config.configured = true;
    first.service.reconcile([asset]);
    await first.service.settled();
    expect(first.service.status(asset.id)?.transcriptStatus).toBe('awaiting_consent');
    first.transcribe.mockResolvedValueOnce({
      protocol: 'linetest-asr/1',
      engine: { name: source, model: '/private/模型' },
      segments: [{ startTick: 0, endTick: 60000, text: '跨作品', words: [] }],
    });
    first.service.transcribe(asset.id);
    await first.service.settled();
    const sharedDir = join(shared.directory, asset.sha256);
    expect(readdirSync(shared.directory)).toEqual([asset.sha256]);
    expect(readFileSync(join(sharedDir, 'understanding.json'), 'utf8')).not.toMatch(
      /私有原片|private/,
    );
    expect(first.transcribe).toHaveBeenCalledTimes(1);
    const next = shared.work();
    next.config.configured = true;
    next.service.reconcile([asset]);
    await next.service.settled();
    expect(next.service.understanding(asset.id)?.transcript).toMatchObject({
      status: 'done',
      result: { segments: [{ text: '跨作品' }] },
    });
    expect(next.ffmpegPath).not.toHaveBeenCalled();
    expect(next.transcribe).not.toHaveBeenCalled();
    expect(shots).toHaveBeenCalledTimes(1);
    const frame = 'keyframes/shot-0000.jpg';
    const other = join(dirname(cacheFile(next.directory, asset)), frame);
    expect(readFileSync(other)).toEqual(readFileSync(join(sharedDir, frame)));
    expect(statSync(other).nlink).toBe(1);
    expect(statSync(join(sharedDir, frame)).nlink).toBe(1);
    expect(shared.global.bytes).toBeGreaterThan(0);
    await shared.global.clear();
    expect(shared.global.bytes).toBe(0);
    expect(existsSync(sharedDir)).toBe(false);
    for (const f of [first, next])
      expect((await f.service.readDetail(asset.id, true)).shots[0]?.jpeg).toBeInstanceOf(
        Uint8Array,
      );
  },
);

it.skipIf(!testFfmpeg)(
  '全局过期画质与构图各自补算一次；作品内的缺项直接从完整全局结果补回',
  async () => {
    const shared = sharedFixture();
    const source = join(rootDir(), 'sample.mp4');
    makeAnalysisVideo(source);
    const asset = record(source, 'video', 'video');
    const first = shared.work();
    const detect = vi.spyOn(media, 'detectShots');
    const grade = vi.spyOn(quality, 'analyzeShotQuality');
    Object.assign(first.config, { configured: true, driver: 'mcp' });
    first.service.reconcile([asset]);
    await first.service.settled();
    first.abort.abort();
    const file = join(shared.directory, asset.sha256, 'understanding.json');
    const original: AssetUnderstanding = JSON.parse(readFileSync(file, 'utf8'));
    for (const field of ['qualityRevision', 'compositionRevision'] as const) {
      const stale = JSON.stringify({ ...original, [field]: 999 });
      writeFileSync(file, stale);
      const other = shared.work();
      grade.mockClear();
      other.compose.mockClear();
      other.service.reconcile([asset]);
      await other.service.settled();
      expect(grade).toHaveBeenCalledTimes(field === 'qualityRevision' ? 1 : 0);
      expect(other.compose).toHaveBeenCalledTimes(field === 'compositionRevision' ? 1 : 0);
      expect(other.transcribe).not.toHaveBeenCalled();
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(original);
      expect(other.service.status(asset.id)?.transcriptStatus).toBe('done');
      writeFileSync(cacheFile(first.directory, asset), stale);
      const reopen = setup(dirname(first.directory), testFfmpeg, shared.global);
      reopen.service.reconcile([asset]);
      await reopen.service.settled();
      expect(reopen.ffmpegPath).not.toHaveBeenCalled();
      expect(JSON.parse(readFileSync(cacheFile(first.directory, asset), 'utf8'))).toEqual(original);
      reopen.abort.abort();
    }
    expect(detect).toHaveBeenCalledTimes(1);
  },
);

it.skipIf(!testFfmpeg)(
  '全局缓存缺帧、内容损坏、基础版本或完整指纹不符都丢弃重建，未核验原件不落地',
  async () => {
    const shared = sharedFixture();
    const path = join(rootDir(), 'cut.mp4');
    makeAnalysisVideo(path, false);
    const asset = record(path, 'video', 'video');
    const file = join(shared.directory, asset.sha256, 'understanding.json');
    const frame = join(dirname(file), 'keyframes', 'shot-0000.jpg');
    for (const damage of ['initial', 'missing', 'corrupt', 'manifest', 'revision', 'sha']) {
      if (damage === 'missing') rmSync(frame);
      if (damage === 'corrupt') writeFileSync(frame, 'bad');
      if (damage === 'manifest') writeFileSync(file, '{');
      if (damage === 'revision' || damage === 'sha') {
        const old: AssetUnderstanding = JSON.parse(readFileSync(file, 'utf8'));
        if (damage === 'revision') old.analyzerRevision++;
        else old.sha256 = 'a'.repeat(64);
        writeFileSync(file, JSON.stringify(old));
      }
      const f = shared.work();
      f.service.reconcile([asset]);
      await f.service.settled();
      expect(f.ffmpegPath).toHaveBeenCalledTimes(1);
      expect(f.service.status(asset.id)?.status).toBe('done');
      expect(readFileSync(frame).length).toBeGreaterThan(10);
    }
    writeFileSync(path, 'changed');
    const rejected = shared.work();
    rejected.service.reconcile([asset]);
    await rejected.service.settled();
    expect(rejected.service.status(asset.id)?.status).toBe('failed');
    expect(existsSync(cacheFile(rejected.directory, asset))).toBe(false);
  },
);

it.skipIf(!testFfmpeg)('两个作品同时导入相同素材只计算一次，等待方关闭不取消首个分析', async () => {
  const shared = sharedFixture();
  const [first, second, cancelled] = [shared.work(), shared.work(), shared.work()] as const;
  const path = join(rootDir(), 'cut.mp4');
  makeAnalysisVideo(path, false);
  const asset = record(path, 'video', 'video');
  const gate = analysisGate();
  first.waitForProxies.mockImplementationOnce(() => gate.promise);
  const shots = vi.spyOn(media, 'detectShots');
  first.service.reconcile([asset]);
  await vi.waitFor(() => expect(first.waitForProxies).toHaveBeenCalled());
  second.service.reconcile([asset]);
  cancelled.service.reconcile([asset]);
  cancelled.abort.abort();
  await cancelled.service.settled();
  gate.resolve();
  await Promise.all([first.service.settled(), second.service.settled()]);
  expect(first.service.status(asset.id)?.status).toBe('done');
  expect(second.service.understanding(asset.id)).toEqual(first.service.understanding(asset.id));
  expect(shots).toHaveBeenCalledTimes(1);
  expect(readdirSync(shared.directory)).toEqual([asset.sha256]);
});

it.skipIf(!testFfmpeg)(
  '清空与分析并发不回填旧任务，口播录音和宿主合成、抽取音频不共享',
  async () => {
    const shared = sharedFixture();
    const f = shared.work();
    const path = join(rootDir(), 'music.wav');
    writeFileSync(path, tone());
    const asset = record(path, 'music', 'audio');
    const gate = analysisGate();
    f.waitForProxies.mockImplementationOnce(() => gate.promise);
    f.service.reconcile([asset]);
    await vi.waitFor(() => expect(f.waitForProxies).toHaveBeenCalled());
    await shared.global.clear();
    gate.resolve();
    await f.service.settled();
    expect(f.service.status(asset.id)?.status).toBe('done');
    expect(shared.global.bytes).toBe(0);
    const privateWork = shared.work();
    mkdirSync(join(privateWork.directory, 'assets'));
    const privateAssets = ['voice-rec', 'tts', 'bgm', 'sfx', 'voice-extract'].map(
      (id, i): AssetRecord => {
        const name = 'assets/' + id + '-a.wav';
        const file = join(privateWork.directory, name);
        writeFileSync(file, tone(8100 + i));
        return { ...record(file, id, 'audio'), location: { kind: 'archived', path: name } };
      },
    );
    privateWork.service.reconcile(privateAssets);
    await privateWork.service.settled();
    expect(privateWork.service.status('voice-rec')?.transcriptStatus).toBe('not_applicable');
    for (const id of ['tts', 'bgm', 'sfx', 'voice-extract'])
      expect(privateWork.service.status(id)?.status).toBe('skipped');
    await shared.global.refresh();
    expect(readdirSync(shared.directory)).toEqual([]);
  },
);

it.skipIf(!testFfmpeg)(
  '重启后按最近访问淘汰共享条目，不删作品缓存，同目录中断暂存一并清理',
  async () => {
    const shared = sharedFixture();
    const f = shared.work();
    const make = (id: string) => {
      const path = join(rootDir(), id + '.wav');
      writeFileSync(path, tone(8000 + id.length * 100));
      return record(path, id, 'audio');
    };
    const a = make('a'),
      b = make('bb'),
      c = make('ccc');
    f.service.reconcile([a, b]);
    await f.service.settled();
    const bytes = shared.global.bytes;
    assert(bytes);
    const reuse = shared.work();
    reuse.service.reconcile([a]);
    await reuse.service.settled();
    expect(reuse.ffmpegPath).not.toHaveBeenCalled();
    mkdirSync(join(shared.directory, '.building-dead'));
    const restarted = new GlobalAnalysisCache(shared.configDir, bytes + 60);
    const next = setup(rootDir(), testFfmpeg, restarted);
    next.service.reconcile([c]);
    await next.service.settled();
    expect(readdirSync(shared.directory).sort()).toEqual([a.sha256, c.sha256].sort());
    expect(existsSync(cacheFile(f.directory, b))).toBe(true);
    expect(restarted.bytes).toBeLessThanOrEqual(bytes + 60);
  },
);

it.skipIf(!testFfmpeg)(
  '口播录音改名并重新关联，重开仍只做作品内统计，旧作品在换路径前迁移',
  async () => {
    await withMediaWork(async (host, directory, root) => {
      await host.dispatch({
        type: 'save_recorded_voice',
        wavBase64: tone().toString('base64'),
        startTick: 0,
        autoAlign: false,
      });
      const original = currentWork(host).assets[0];
      assert(original);
      expect.soft(original).toMatchObject({ audioSource: 'recording' });
      // 旧版录音使用随机 ID，来源只在被替换前的归档路径中。
      const legacy: AssetRecord = {
        ...original,
        id: 'legacy',
        sha256: createHash('sha256').update(tone(8200)).digest('hex'),
        location: { kind: 'archived', path: 'assets/voice-rec-old.wav' },
      };
      delete legacy.audioSource;
      const editor = host['current']?.editor;
      assert(editor);
      editor.edit({ ...currentWork(host), assets: [original, legacy] });
      await host['current']?.analysis.settled();
      const first = join(root, 'new-name.wav');
      const second = join(root, 'other.wav');
      renameSync(join(directory, original.location.path), first);
      writeFileSync(second, tone(8200));
      for (const filePath of [first, second])
        await host.dispatch({ type: 'import_asset', filePath });
      await host.dispatch({ type: 'close_work' });
      await host.dispatch({ type: 'open_work', directory });
      const current = host['current'];
      assert(current);
      await current.analysis.settled();
      for (const asset of currentWork(host).assets) {
        expect.soft(asset.location.kind).toBe('external');
        expect.soft(current.analysis.status(asset.id)?.transcriptStatus).toBe('not_applicable');
        expect.soft(existsSync(join(root, 'config/cache/analysis', asset.sha256))).toBe(false);
        expect.soft(asset).toMatchObject({ audioSource: 'recording' });
      }
      for (const id of ['tts-old', 'bgm-old', 'sfx-old', 'voice-ext-old'])
        expect(
          analysisEligibility({ ...legacy, id, location: { kind: 'external', path: second } }),
        ).toBe('skip');
    });
  },
);

it.skipIf(!testFfmpeg)(
  '只补算画质时，作品自带转写与其他来源不明的字段不能发布给另一作品',
  async () => {
    const shared = sharedFixture();
    const a = shared.work();
    const path = join(rootDir(), 'video.mp4');
    makeAnalysisVideo(path);
    const asset = record(path, 'source', 'video');
    Object.assign(a.config, { configured: true, driver: 'mcp' });
    a.service.reconcile([asset]);
    await a.service.settled();
    a.abort.abort();
    const file = cacheFile(a.directory, asset);
    const data: AssetUnderstanding = JSON.parse(readFileSync(file, 'utf8'));
    assert(data.transcript.status === 'done' && data.transcript.result.segments[0]);
    data.transcript.result.segments[0].text = '作品专属文本';
    data.qualityRevision = 999;
    writeFileSync(file, JSON.stringify(data));
    await shared.global.clear();
    const reopen = setup(dirname(a.directory), testFfmpeg, shared.global);
    const detect = vi.spyOn(media, 'detectShots');
    reopen.service.reconcile([asset]);
    await reopen.service.settled();
    expect(detect).not.toHaveBeenCalled();
    expect(reopen.service.understanding(asset.id)?.qualityRevision).toBe(quality.QUALITY_REVISION);
    expect(reopen.service.understanding(asset.id)?.transcript).toEqual(data.transcript);
    const b = shared.work();
    b.service.reconcile([asset]);
    await b.service.settled();
    expect(b.service.status(asset.id)?.transcriptStatus).toBe('not_configured');
    expect(
      readFileSync(join(shared.directory, asset.sha256, 'understanding.json'), 'utf8'),
    ).not.toContain('作品专属文本');
  },
);

it.skipIf(!testFfmpeg)(
  '错误的媒体类型按未命中处理，作品内与全局都保留付费转写和命中资格',
  async () => {
    const shared = sharedFixture();
    const a = shared.work();
    const path = join(rootDir(), 'source.mp4');
    makeAnalysisVideo(path);
    const asset = record(path, 'source', 'video');
    Object.assign(a.config, { configured: true, driver: 'mcp' });
    a.service.reconcile([asset]);
    await a.service.settled();
    const local = new AssetAnalysisCache(a.directory);
    const { signal } = a.abort;
    expect(await local.load(asset.sha256, 'audio', signal)).toBeUndefined();
    expect(
      await shared.global.restore(local, asset.sha256, 'audio', undefined, signal),
    ).toBeUndefined();
    expect.soft((await local.load(asset.sha256, 'video', signal))?.transcript.status).toBe('done');
    const b = shared.work();
    b.service.reconcile([asset]);
    await b.service.settled();
    expect(b.service.understanding(asset.id)?.transcript.status).toBe('done');
    expect(b.ffmpegPath).not.toHaveBeenCalled();
  },
);

it.skipIf(!testFfmpeg)('导入改为音频扩展名的视频仍以实际视频流登记', async () => {
  await withMediaWork(async (host, _directory, root) => {
    const path = join(root, 'video.mp4');
    makeAnalysisVideo(path);
    const renamed = join(root, 'video.m4a');
    renameSync(path, renamed);
    await host.dispatch({ type: 'import_asset', filePath: renamed });
    expect(currentWork(host).assets[0]?.kind).toBe('video');
  });
});

it.skipIf(!testFfmpeg)(
  '全局有基础缓存时，补画质仅合并本次结果，不捎带作品内的转写和构图',
  async () => {
    const shared = sharedFixture();
    const a = shared.work();
    const path = join(rootDir(), 'sample.mp4');
    makeAnalysisVideo(path);
    const asset = record(path, 'video', 'video');
    a.service.reconcile([asset]);
    await a.service.settled();
    a.abort.abort();
    const file = cacheFile(a.directory, asset);
    const globalFile = join(shared.directory, asset.sha256, 'understanding.json');
    const data: AssetUnderstanding = JSON.parse(readFileSync(file, 'utf8'));
    data.qualityRevision = 999;
    writeFileSync(globalFile, JSON.stringify({ ...data, compositionRevision: 999 }));
    data.transcript = {
      status: 'done',
      result: {
        protocol: 'linetest-asr/1',
        segments: [{ text: '私人旁白', words: [], startTick: 0, endTick: 1000 }],
      },
    };
    writeFileSync(file, JSON.stringify(data));
    const reopen = setup(dirname(a.directory), testFfmpeg, shared.global);
    reopen.service.reconcile([asset]);
    await reopen.service.settled();
    const stored: AssetUnderstanding = JSON.parse(readFileSync(globalFile, 'utf8'));
    expect(stored.qualityRevision).toBe(quality.QUALITY_REVISION);
    expect(stored.transcript.status).toBe('not_configured');
    expect(stored.compositionRevision).toBeUndefined();
    expect(stored.shots.some((s) => s.composition)).toBe(false);
  },
);
