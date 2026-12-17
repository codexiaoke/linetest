import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  analysisGate,
  expectReaped,
  fakeAnalysisBinary,
  makeAnalysisVideo,
  makeManyShots,
  testFfmpeg,
} from '../../../__tests__/fixtures/asset-analysis-fixtures.js';
import { tone, withMediaWork } from '../../../__tests__/fixtures/media-fixtures.js';
import * as media from '../engine/index.js';
import * as quality from '../engine/shot-quality.js';
import { createAnalysisTestHarness } from './asset-analysis-test-helpers.js';

const { rootDir, record, setup, cacheFile, cleanup } = createAnalysisTestHarness();

afterEach(cleanup);

it.skipIf(!testFfmpeg)(
  '有声视频切分、代表帧、静音响度和本机转写落盘；同指纹登记及重新打开不再调用 FFmpeg',
  async () => {
    const root = rootDir();
    const f = setup(root);
    const path = join(root, 'cut.mp4');
    makeAnalysisVideo(path);
    const a = record(path, 'a', 'video');
    const b = { ...a, id: 'b' };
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
    const file = cacheFile(f.directory, a);
    const cached = JSON.parse(readFileSync(file, 'utf8'));
    expect(cached).toMatchObject({
      sha256: a.sha256,
      audio: { hasAudio: true },
      transcript: { result: { segments: [{ text: '合成台词' }] } },
    });
    for (const k of cached.keyframes) {
      expect(statSync(join(file, '..', k.file)).size).toBeGreaterThan(10);
    }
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
    const root = rootDir();
    const first = setup(root);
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
  const root = rootDir();
  const first = setup(root);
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
    const root = rootDir();
    const f = setup(root);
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
    const frame = join(cacheFile(f.directory, a), '..', original.keyframes[0].file);
    const mtime = statSync(frame).mtimeMs;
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
    const root = rootDir();
    const path = join(root, 'silent.mp4');
    makeAnalysisVideo(path, false);
    const a = record(path, 'a', 'video');
    for (const damage of ['initial', 'json', 'old', 'missingFrame', 'corruptFrame', 'collision']) {
      const f = setup(root);
      const file = cacheFile(f.directory, a);
      if (damage === 'json') writeFileSync(file, '{');
      if (damage === 'old' || damage === 'collision') {
        const data = JSON.parse(readFileSync(file, 'utf8'));
        if (damage === 'old') data.analyzerRevision = 0;
        else data.sha256 = data.sha256.slice(0, 16) + '0'.repeat(48);
        writeFileSync(file, JSON.stringify(data));
      }
      if (damage === 'corruptFrame') {
        const framePath = join(file, '..', 'keyframes', 'shot-0000.jpg');
        writeFileSync(framePath, readFileSync(join(file, '..', 'keyframes', 'shot-0001.jpg')));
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
  '作品素材替换和删除撤销旧任务；伪装图片解码失败、替换原件指纹不符失败；恢复后允许重排',
  async () => {
    const root = rootDir();
    const f = setup(root);
    const path = join(root, 'a.wav');
    writeFileSync(path, tone());
    const old = record(path, 'a', 'audio');
    const other = join(root, 'b.wav');
    writeFileSync(other, tone(12000));
    const fresh = record(other, 'a', 'audio');
    let release = () => {};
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
      image: { status: 'failed', stage: 'composition' },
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
    await f.service.retry('a');
    await f.service.settled();
    expect(f.service.status('a')?.status).toBe('done');
  },
);

it.skipIf(process.platform === 'win32')(
  '不可解码的合成输入映射为 unsupported，并输出不含路径的中文原因',
  async () => {
    const root = rootDir();
    const fake = fakeAnalysisBinary(root, 'unsupported');
    const f = setup(root, fake.command);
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
    const root = rootDir();
    const f = setup(root);
    const path = join(root, 'voice.wav');
    writeFileSync(path, tone());
    const a = record(path, 'first', 'audio');
    const b = { ...a, id: 'second' };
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
  const root = rootDir();
  const f = setup(root, fakeAnalysisBinary(root, 'unsupported').command);
  const path = join(root, 'invalid.mp4');
  writeFileSync(path, 'synthetic');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    f.service.reconcile([record(path, 'video', 'video')]);
    await f.service.settled();
    await f.service.retry('video');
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
  const root = rootDir();
  const base = join(root, 'work', '.linetest', 'analysis');
  for (const name of ['.building-abandoned', 'valid-cache']) {
    mkdirSync(join(base, name), { recursive: true });
  }
  writeFileSync(join(base, '.building-abandoned', 'partial.jpg'), 'partial');
  const f = setup(root);
  await f.service.settled();
  expect(readdirSync(base)).toEqual(['valid-cache']);
});

it.skipIf(!testFfmpeg)('补转写时整个队列保留已有镜头，原片暂时缺失只令转写失败', async () => {
  const root = rootDir();
  const f = setup(root);
  const path = join(root, 'source.mp4');
  makeAnalysisVideo(path);
  const a = record(path, 'a', 'video');
  const b = { ...a, id: 'b' };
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
