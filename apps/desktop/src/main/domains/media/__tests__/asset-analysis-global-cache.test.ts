import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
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
import { dirname, join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { AssetRecord, AssetUnderstanding } from '@linetest/contracts';
import {
  analysisGate,
  makeAnalysisVideo,
  testFfmpeg,
} from '../../../__tests__/fixtures/asset-analysis-fixtures.js';
import { currentWork, tone, withMediaWork } from '../../../__tests__/fixtures/media-fixtures.js';
import { AssetAnalysisCache } from '../analysis/asset-analysis-cache.js';
import { GlobalAnalysisCache } from '../analysis/asset-analysis-global-cache.js';
import { analysisEligibility } from '../analysis/asset-analysis-service.js';
import * as media from '../engine/index.js';
import * as quality from '../engine/shot-quality.js';
import { createAnalysisTestHarness } from './asset-analysis-test-helpers.js';

const { rootDir, record, setup, cacheFile, sharedFixture, cleanup } = createAnalysisTestHarness();

afterEach(cleanup);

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
    for (const f of [first, next]) {
      expect((await f.service.readDetail(asset.id, true)).shots[0]?.jpeg).toBeInstanceOf(
        Uint8Array,
      );
    }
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
    for (const id of ['tts', 'bgm', 'sfx', 'voice-extract']) {
      expect(privateWork.service.status(id)?.status).toBe('skipped');
    }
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
    const a = make('a');
    const b = make('bb');
    const c = make('ccc');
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
      for (const filePath of [first, second]) {
        await host.dispatch({ type: 'import_asset', filePath });
      }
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
      for (const id of ['tts-old', 'bgm-old', 'sfx-old', 'voice-ext-old']) {
        expect(
          analysisEligibility({ ...legacy, id, location: { kind: 'external', path: second } }),
        ).toBe('skip');
      }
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
      await shared.global.restore({ local, sha: asset.sha256, kind: 'audio', signal }),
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
