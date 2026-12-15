import { existsSync, lstatSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AssetRecordSchema, TICKS_PER_SECOND } from '@linetest/contracts';
import { applyFixture } from '../../../__tests__/fixtures/media-fixtures.js';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import {
  PROXY_TRANSIENT_RETRY_MS,
  WorkbenchHostController,
} from '../../../workbench/workbench-controller.js';
import { hashFileHandle } from '../ingest/asset-ingest.js';
import { createMediaProtocolHandler, openProxyFileForRead } from '../ingest/media-protocol.js';
import {
  createProtocolTestHarness,
  expectMediaErrorResponse,
  sha,
  waitWithImmediate,
  writeReadyProxy,
} from './media-protocol-test-helpers.js';

const { createTempRoot, cleanup } = createProtocolTestHarness();

afterEach(cleanup);

it('L2：哈希期间身份变化先重查一次；连续两次 changed 按暂时性错误处理，不删文件也不消耗重试额度', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sourceText = 'SOURCE-VIDEO-L2-CHANGED';
  const sourceSha = sha(sourceText);
  const stem = sourceSha.slice(0, 16);
  const proxyFile = join(workDir, '.linetest', 'proxies', `${stem}.720p.mp4`);
  const indexFile = join(workDir, '.linetest', 'proxies', `${stem}.index.json`);

  let touchTimesRemaining = 0;
  let touchStep = 1;
  const hashProxySpy = vi.fn(
    async (fileHandle: Parameters<typeof hashFileHandle>[0], sig?: AbortSignal) => {
      const digest = await hashFileHandle(fileHandle, sig);
      if (touchTimesRemaining > 0) {
        touchTimesRemaining -= 1;
        touchStep += 1;
        const t = new Date(Date.now() + touchStep * 5_000);
        utimesSync(proxyFile, t, t);
      }
      return digest;
    },
  );
  let genCount = 0;
  const ensureProxySpy = vi.fn(async (dir: string, asset: { sha256: string }) => {
    genCount += 1;
    const ready = writeReadyProxy(dir, asset.sha256, `L2-PROXY-GEN-${genCount}`);
    return { status: 'ready' as const, ...ready, reused: false };
  });

  const host = new WorkbenchHostController({
    config,
    hashProxyFileHandle: hashProxySpy,
    ensureVideoProxy: ensureProxySpy,
  });
  const handle = createMediaProtocolHandler((kind, assetId, signal) =>
    host.resolveMediaStream(kind, assetId, signal),
  );

  try {
    await host.dispatch({
      type: 'create_work',
      title: 'L2 changed 重试与暂态降级',
      directory: workDir,
    });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets', 'clip.mp4'), sourceText);
    const asset = AssetRecordSchema.parse({
      id: 'vid-l2',
      kind: 'video',
      sha256: sourceSha,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-l2']?.status).toBe('ready'));

    touchTimesRemaining = 1;
    const recoveredOnRetry = await handle(
      new Request('linetest-media://proxy/vid-l2', { headers: { Range: 'bytes=0-3' } }),
    );
    expect(recoveredOnRetry.status).toBe(206);
    expect(await recoveredOnRetry.text()).toBe('L2-P');
    expect(hashProxySpy).toHaveBeenCalledTimes(2);
    expect(ensureProxySpy).toHaveBeenCalledTimes(1);
    expect(host.getSnapshot().videoProxies['vid-l2']?.status).toBe('ready');

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    touchStep += 1;
    const preTouch = new Date(Date.now() + touchStep * 5_000);
    utimesSync(proxyFile, preTouch, preTouch);
    touchTimesRemaining = 2;
    const doubleChanged = await handle(
      new Request('linetest-media://proxy/vid-l2', { headers: { Range: 'bytes=0-3' } }),
    );
    await expectMediaErrorResponse(doubleChanged, 403, 'forbidden', [workDir]);
    expect(host.getSnapshot().videoProxies['vid-l2']?.status).toBe('failed');
    expect(existsSync(proxyFile)).toBe(true);
    expect(existsSync(indexFile)).toBe(true);
    expect(ensureProxySpy).toHaveBeenCalledTimes(1);

    touchTimesRemaining = 0;
    await vi.advanceTimersByTimeAsync(PROXY_TRANSIENT_RETRY_MS);
    await waitWithImmediate(() => host.getSnapshot().videoProxies['vid-l2']?.status === 'ready');
    expect(host.getSnapshot().videoProxies['vid-l2']?.status).toBe('ready');
    vi.useRealTimers();

    rmSync(proxyFile);
    const afterRealCorrupt = await handle(
      new Request('linetest-media://proxy/vid-l2', { headers: { Range: 'bytes=0-3' } }),
    );
    expect(afterRealCorrupt.status).toBe(404);
    await vi.waitFor(() => expect(ensureProxySpy).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-l2']?.status).toBe('ready'));
  } finally {
    vi.useRealTimers();
    await host.close();
  }
});

it('L2：openProxyFileForRead 抛出身份变化时重查再试一次，连续两次变化按暂时性错误处理且不删文件', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sourceText = 'SOURCE-VIDEO-L2-OPEN-CHANGED';
  const sourceSha = sha(sourceText);
  const stem = sourceSha.slice(0, 16);
  const proxyFile = join(workDir, '.linetest', 'proxies', `${stem}.720p.mp4`);
  const indexFile = join(workDir, '.linetest', 'proxies', `${stem}.index.json`);

  let openChangedFailuresRemaining = 0;
  const openProxySpy = vi.fn(async (proxyPath: string, expectedSizeBytes: number) => {
    if (openChangedFailuresRemaining > 0) {
      openChangedFailuresRemaining -= 1;
      throw new Error('读取期间代理文件身份已变化');
    }
    return openProxyFileForRead(proxyPath, expectedSizeBytes);
  });
  const ensureProxySpy = vi.fn(async (dir: string, asset: { sha256: string }) => {
    const ready = writeReadyProxy(dir, asset.sha256, 'L2-OPEN-CHANGED-BYTES');
    return { status: 'ready' as const, ...ready, reused: false };
  });

  const host = new WorkbenchHostController({
    config,
    ensureVideoProxy: ensureProxySpy,
    openProxyFileForRead: openProxySpy,
  });
  const handle = createMediaProtocolHandler((kind, assetId, signal) =>
    host.resolveMediaStream(kind, assetId, signal),
  );

  try {
    await host.dispatch({
      type: 'create_work',
      title: 'L2 openProxyFileForRead 身份变化',
      directory: workDir,
    });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets', 'clip.mp4'), sourceText);
    const asset = AssetRecordSchema.parse({
      id: 'vid-l2-open',
      kind: 'video',
      sha256: sourceSha,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-l2-open']?.status).toBe('ready'),
    );

    openChangedFailuresRemaining = 1;
    const retriedOk = await handle(
      new Request('linetest-media://proxy/vid-l2-open', { headers: { Range: 'bytes=0-6' } }),
    );
    expect(retriedOk.status).toBe(206);
    expect(await retriedOk.text()).toBe('L2-OPEN');
    expect(host.getSnapshot().videoProxies['vid-l2-open']?.status).toBe('ready');

    openChangedFailuresRemaining = 2;
    const failedTransient = await handle(
      new Request('linetest-media://proxy/vid-l2-open', { headers: { Range: 'bytes=0-6' } }),
    );
    await expectMediaErrorResponse(failedTransient, 403, 'forbidden', [workDir]);
    expect(host.getSnapshot().videoProxies['vid-l2-open']?.status).toBe('failed');
    expect(existsSync(proxyFile)).toBe(true);
    expect(existsSync(indexFile)).toBe(true);
    expect(ensureProxySpy).toHaveBeenCalledTimes(1);
  } finally {
    await host.close();
  }
});

it('L3：会话中途代理索引被替换成缺 proxySha256 的旧格式索引时走升级路径且不消耗损坏重试额度', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sourceText = 'SOURCE-VIDEO-L3-LEGACY-INDEX';
  const sourceSha = sha(sourceText);
  const stem = sourceSha.slice(0, 16);
  const proxyFile = join(workDir, '.linetest', 'proxies', `${stem}.720p.mp4`);
  const indexFile = join(workDir, '.linetest', 'proxies', `${stem}.index.json`);

  let genCount = 0;
  const ensureProxySpy = vi.fn(async (dir: string, asset: { sha256: string }) => {
    genCount += 1;
    const ready = writeReadyProxy(dir, asset.sha256, `L3-PROXY-GEN-${genCount}`);
    return { status: 'ready' as const, ...ready, reused: false };
  });

  const host = new WorkbenchHostController({
    config,
    ensureVideoProxy: ensureProxySpy,
  });
  const handle = createMediaProtocolHandler((kind, assetId, signal) =>
    host.resolveMediaStream(kind, assetId, signal),
  );

  try {
    await host.dispatch({ type: 'create_work', title: 'L3 旧索引升级路径', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets', 'clip.mp4'), sourceText);
    const asset = AssetRecordSchema.parse({
      id: 'vid-l3',
      kind: 'video',
      sha256: sourceSha,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-l3']?.status).toBe('ready'));
    expect(ensureProxySpy).toHaveBeenCalledTimes(1);

    const proxySize = lstatSync(proxyFile).size;
    writeFileSync(
      indexFile,
      JSON.stringify({
        version: 2,
        sourceSha256: sourceSha,
        proxySizeBytes: proxySize,
        sourceWidthPx: 1920,
        sourceHeightPx: 1080,
        ticksPerSecond: TICKS_PER_SECOND,
        sourceFrameTicks: [900, 2900, 6900],
      }),
    );

    const upgradeRes = await handle(
      new Request('linetest-media://proxy/vid-l3', { headers: { Range: 'bytes=0-3' } }),
    );
    expect(upgradeRes.status).toBe(404);
    await vi.waitFor(() => expect(ensureProxySpy).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-l3']?.status).toBe('ready'));

    rmSync(proxyFile);
    const afterRealCorrupt = await handle(new Request('linetest-media://proxy/vid-l3'));
    expect(afterRealCorrupt.status).toBe(404);
    await vi.waitFor(() => expect(ensureProxySpy).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-l3']?.status).toBe('ready'));
  } finally {
    await host.close();
  }
});

it('L4：哈希通过后、打开前代理文件被 touch，重新校验 ok 后用新身份重新打开并返回 206', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sourceText = 'SOURCE-VIDEO-L4-TOUCH-BEFORE-OPEN';
  const sourceSha = sha(sourceText);

  let touchOnceBeforeOpen = true;
  const openProxySpy = vi.fn(async (proxyPath: string, expectedSizeBytes: number) => {
    if (touchOnceBeforeOpen) {
      touchOnceBeforeOpen = false;
      const touched = new Date(Date.now() + 9_000);
      utimesSync(proxyPath, touched, touched);
    }
    return openProxyFileForRead(proxyPath, expectedSizeBytes);
  });
  const ensureProxySpy = vi.fn(async (dir: string, asset: { sha256: string }) => {
    const ready = writeReadyProxy(dir, asset.sha256, 'L4-TOUCHED-PROXY-BYTES');
    return { status: 'ready' as const, ...ready, reused: false };
  });

  const host = new WorkbenchHostController({
    config,
    ensureVideoProxy: ensureProxySpy,
    openProxyFileForRead: openProxySpy,
  });
  const handle = createMediaProtocolHandler((kind, assetId, signal) =>
    host.resolveMediaStream(kind, assetId, signal),
  );

  try {
    await host.dispatch({ type: 'create_work', title: 'L4 打开前 touch 恢复', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets', 'clip.mp4'), sourceText);
    const asset = AssetRecordSchema.parse({
      id: 'vid-l4',
      kind: 'video',
      sha256: sourceSha,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-l4']?.status).toBe('ready'));

    const res = await handle(
      new Request('linetest-media://proxy/vid-l4', { headers: { Range: 'bytes=0-9' } }),
    );
    expect(res.status).toBe(206);
    expect(await res.text()).toBe('L4-TOUCHED');
    expect(openProxySpy).toHaveBeenCalledTimes(2);
    expect(host.getSnapshot().videoProxies['vid-l4']?.status).toBe('ready');
    expect(ensureProxySpy).toHaveBeenCalledTimes(1);
  } finally {
    await host.close();
  }
});

it('暂时性错误置为 failed 后经 PROXY_TRANSIENT_RETRY_MS 自动复核一次：成功恢复 ready，再次失败不再循环，关闭作品清理定时器', async () => {
  expect(PROXY_TRANSIENT_RETRY_MS).toBe(15_000);
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const workDir2 = join(root, 'work-2');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sourceText = 'SOURCE-VIDEO-TRANSIENT-AUTO-RECOVER';
  const sourceSha = sha(sourceText);

  let injectHashError: NodeJS.ErrnoException | undefined;
  const hashProxySpy = vi.fn(
    async (fileHandle: Parameters<typeof hashFileHandle>[0], sig?: AbortSignal) => {
      if (injectHashError) throw injectHashError;
      return hashFileHandle(fileHandle, sig);
    },
  );
  const ensureProxySpy = vi.fn(async (dir: string, asset: { sha256: string }) => {
    const ready = writeReadyProxy(dir, asset.sha256, 'RECOVERABLE-PROXY-DATA');
    return { status: 'ready' as const, ...ready, reused: false };
  });

  const host = new WorkbenchHostController({
    config,
    ensureVideoProxy: ensureProxySpy,
    hashProxyFileHandle: hashProxySpy,
  });
  const handle = createMediaProtocolHandler((kind, assetId, signal) =>
    host.resolveMediaStream(kind, assetId, signal),
  );

  try {
    await host.dispatch({ type: 'create_work', title: '暂时性错误自动恢复', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets', 'clip.mp4'), sourceText);
    const asset = AssetRecordSchema.parse({
      id: 'vid-recover',
      kind: 'video',
      sha256: sourceSha,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-recover']?.status).toBe('ready'),
    );

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    injectHashError = Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' });
    const firstFail = await handle(new Request('linetest-media://proxy/vid-recover'));
    await expectMediaErrorResponse(firstFail, 403, 'forbidden');
    expect(host.getSnapshot().videoProxies['vid-recover']?.status).toBe('failed');
    expect(hashProxySpy).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(PROXY_TRANSIENT_RETRY_MS - 1);
    expect(host.getSnapshot().videoProxies['vid-recover']?.status).toBe('failed');
    expect(hashProxySpy).toHaveBeenCalledTimes(1);

    injectHashError = undefined;
    await vi.advanceTimersByTimeAsync(1);
    await waitWithImmediate(
      () => host.getSnapshot().videoProxies['vid-recover']?.status === 'ready',
    );
    expect(host.getSnapshot().videoProxies['vid-recover']?.status).toBe('ready');
    expect(hashProxySpy).toHaveBeenCalledTimes(2);
    const afterRecover = await handle(
      new Request('linetest-media://proxy/vid-recover', { headers: { Range: 'bytes=0-10' } }),
    );
    expect(afterRecover.status).toBe(206);
    expect(await afterRecover.text()).toBe('RECOVERABLE');

    const proxyPath = join(workDir, '.linetest', 'proxies', `${sourceSha.slice(0, 16)}.720p.mp4`);
    const touched = new Date(Date.now() + 20_000);
    utimesSync(proxyPath, touched, touched);
    injectHashError = Object.assign(new Error('EIO: disk error'), { code: 'EIO' });
    const secondFail = await handle(new Request('linetest-media://proxy/vid-recover'));
    await expectMediaErrorResponse(secondFail, 403, 'forbidden');
    expect(host.getSnapshot().videoProxies['vid-recover']?.status).toBe('failed');
    const callsAfterSecondFail = hashProxySpy.mock.calls.length;

    await vi.advanceTimersByTimeAsync(PROXY_TRANSIENT_RETRY_MS);
    await waitWithImmediate(() => hashProxySpy.mock.calls.length >= callsAfterSecondFail + 1);
    expect(host.getSnapshot().videoProxies['vid-recover']?.status).toBe('failed');
    expect(hashProxySpy.mock.calls.length).toBe(callsAfterSecondFail + 1);

    await vi.advanceTimersByTimeAsync(PROXY_TRANSIENT_RETRY_MS * 3);
    await waitWithImmediate(() => false, 10);
    expect(host.getSnapshot().videoProxies['vid-recover']?.status).toBe('failed');
    expect(hashProxySpy.mock.calls.length).toBe(callsAfterSecondFail + 1);

    vi.useRealTimers();
    injectHashError = undefined;
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory: workDir });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-recover']?.status).toBe('ready'),
    );

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    injectHashError = Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' });
    const thirdFail = await handle(new Request('linetest-media://proxy/vid-recover'));
    await expectMediaErrorResponse(thirdFail, 403, 'forbidden');
    const callsBeforeSwitch = hashProxySpy.mock.calls.length;

    await host.dispatch({ type: 'create_work', title: '作品二', directory: workDir2 });
    await vi.advanceTimersByTimeAsync(PROXY_TRANSIENT_RETRY_MS * 2);
    await waitWithImmediate(() => false, 10);
    expect(hashProxySpy.mock.calls.length).toBe(callsBeforeSwitch);
  } finally {
    vi.useRealTimers();
    await host.close();
  }
});
