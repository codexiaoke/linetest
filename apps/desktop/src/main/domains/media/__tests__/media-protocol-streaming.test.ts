import { existsSync, linkSync, lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { fixtureLink } from '../../__tests__/fixture-link.js';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AssetRecordSchema, type VideoProxyState } from '@linetest/contracts';
import { applyFixture } from '../../../__tests__/fixtures/media-fixtures.js';
import { AppConfigStore } from '../../../infra/config/config-store.js';
import { WorkbenchHostController } from '../../../workbench/workbench-controller.js';
import { hashFileHandle } from '../ingest/asset-ingest.js';
import { createMediaProtocolHandler } from '../ingest/media-protocol.js';
import {
  createProtocolTestHarness,
  expectMediaErrorResponse,
  sha,
  writeReadyProxy,
} from './media-protocol-test-helpers.js';

const { createTempRoot, cleanup } = createProtocolTestHarness();

afterEach(cleanup);

it('流空闲超时关闭句柄、中止后以错误结束且句柄关闭、handle.close 拒绝不产生 unhandledRejection', async () => {
  const root = createTempRoot();
  const sampleFile = join(root, 'sample.mp4');
  writeFileSync(sampleFile, Buffer.alloc(128 * 1024, 0x41));
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);

  try {
    // 1. 空闲超时：40ms 内没有 pull 自动关闭真实句柄并结束流
    const idleHandle = await open(sampleFile, 'r');
    const idleCloseSpy = vi.spyOn(idleHandle, 'close');
    const idleHandler = createMediaProtocolHandler(
      async () => ({
        status: 'ok',
        handle: idleHandle,
        mimeType: 'video/mp4',
        sizeBytes: 128 * 1024,
        isStillValid: () => true,
      }),
      { idleTimeoutMs: 40 },
    );
    const idleRes = await idleHandler(new Request('linetest-media://asset/vid-idle'));
    expect(idleRes.status).toBe(200);
    await vi.waitFor(() => expect(idleCloseSpy).toHaveBeenCalledOnce());
    const idleReader = idleRes.body?.getReader();
    if (!idleReader) throw new Error('缺少流');
    await expect(idleReader.read()).rejects.toThrow('空闲超时');

    // 2. 中止且 handle.close() 被拒绝：读取方收到错误不挂起，句柄 close 被调且无 unhandledRejection
    const abortHandle = await open(sampleFile, 'r');
    const originalRead = abortHandle.read.bind(abortHandle);
    const originalClose = abortHandle.close.bind(abortHandle);
    let releaseRead: (() => void) | undefined;
    vi.spyOn(abortHandle, 'read').mockImplementation((async (
      ...args: Parameters<typeof originalRead>
    ) => {
      await new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      return originalRead(...args);
    }) as typeof abortHandle.read);
    const abortCloseSpy = vi.spyOn(abortHandle, 'close').mockImplementation(async () => {
      await originalClose();
      throw new Error('模拟 close 失败');
    });
    const abortHandler = createMediaProtocolHandler(
      async () => ({
        status: 'ok',
        handle: abortHandle,
        mimeType: 'video/mp4',
        sizeBytes: 128 * 1024,
        isStillValid: () => true,
      }),
      { idleTimeoutMs: 5_000 },
    );
    const abortController = new AbortController();
    const abortRes = await abortHandler(
      new Request('linetest-media://asset/vid-abort', { signal: abortController.signal }),
    );
    const abortReader = abortRes.body?.getReader();
    if (!abortReader) throw new Error('缺少流');
    const pendingRead = abortReader.read();
    await new Promise((resolve) => setTimeout(resolve, 10));
    abortController.abort(new Error('用户切换镜头'));
    releaseRead?.();
    await expect(pendingRead).rejects.toThrow('用户切换镜头');
    await vi.waitFor(() => expect(abortCloseSpy).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(unhandled).toEqual([]);

    // 3. 解析完成后 signal 已中止或 isStillValid 为假时，关闭句柄并返回空正文 403 + 对应错误码头
    const postAbortHandle = await open(sampleFile, 'r');
    const postAbortClose = vi.spyOn(postAbortHandle, 'close');
    const postAbortController = new AbortController();
    const postAbortHandler = createMediaProtocolHandler(async () => {
      postAbortController.abort(new Error('解析期间取消'));
      return {
        status: 'ok',
        handle: postAbortHandle,
        mimeType: 'video/mp4',
        sizeBytes: 128 * 1024,
        isStillValid: () => true,
      };
    });
    const postAbortRes = await postAbortHandler(
      new Request('linetest-media://asset/vid-post-abort?g=3', {
        signal: postAbortController.signal,
      }),
    );
    await expectMediaErrorResponse(postAbortRes, 403, 'canceled');
    expect(postAbortClose).toHaveBeenCalledOnce();

    const invalidStateHandle = await open(sampleFile, 'r');
    const invalidStateClose = vi.spyOn(invalidStateHandle, 'close');
    const invalidStateHandler = createMediaProtocolHandler(async () => ({
      status: 'ok',
      handle: invalidStateHandle,
      mimeType: 'video/mp4',
      sizeBytes: 128 * 1024,
      isStillValid: () => false,
    }));
    const invalidStateRes = await invalidStateHandler(
      new Request('linetest-media://asset/vid-invalid-state?g=4'),
    );
    await expectMediaErrorResponse(invalidStateRes, 403, 'forbidden');
    expect(invalidStateClose).toHaveBeenCalledOnce();
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

it('作品切换、sha256 变更或归档素材被替换为软链/硬链后拒绝读取且不泄露路径', async () => {
  const root = createTempRoot();
  const workA = join(root, 'work-a');
  const workB = join(root, 'work-b');
  const outside = join(root, 'outside.mp4');
  writeFileSync(outside, 'SECRET-OUTSIDE-VIDEO');
  const config = new AppConfigStore(join(root, 'cfg'));

  const host = new WorkbenchHostController({
    config,
    ensureVideoProxy: async () => ({ status: 'unavailable', reason: '无 FFmpeg' }),
  });
  const handle = createMediaProtocolHandler((kind, assetId, signal) =>
    host.resolveMediaStream(kind, assetId, signal),
  );

  try {
    await host.dispatch({ type: 'create_work', title: '作品 A', directory: workA });
    const bytes = 'A'.repeat(128 * 1024);
    const clipPath = join(workA, 'assets', 'clip.mp4');
    mkdirSync(join(workA, 'assets'), { recursive: true });
    writeFileSync(clipPath, bytes);
    const asset = AssetRecordSchema.parse({
      id: 'vid-a',
      kind: 'video',
      sha256: sha(bytes),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });

    // 1. 开始流式读取，在读取完第一块后变更素材 sha256，后续块必须中止拒绝
    const streamRes = await handle(new Request('linetest-media://asset/vid-a'));
    expect(streamRes.status).toBe(200);
    const reader = streamRes.body?.getReader();
    if (!reader) throw new Error('缺少响应流');
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    applyFixture(host, { type: 'update_asset', asset: { ...asset, sha256: 'f'.repeat(64) } });
    await expect(reader.read()).rejects.toThrow('已变更');

    // 2. 归档素材变成硬链时拒绝（403 空正文 + 错误码头）且不泄露磁盘路径
    applyFixture(host, { type: 'update_asset', asset });
    linkSync(clipPath, join(root, 'hardlink.mp4'));
    const hardlinkRes = await handle(new Request('linetest-media://asset/vid-a'));
    await expectMediaErrorResponse(hardlinkRes, 403, 'forbidden', [root]);
    rmSync(join(root, 'hardlink.mp4'));

    // 3. 归档素材被替换为指向作品外的软链时拒绝（403 空正文 + 错误码头）
    rmSync(clipPath);
    fixtureLink(outside, clipPath);
    const symlinkRes = await handle(new Request('linetest-media://asset/vid-a'));
    await expectMediaErrorResponse(symlinkRes, 403, 'forbidden', [outside]);

    // 4. 切换到作品 B 后，作品 A 的素材不可再读
    await host.dispatch({ type: 'create_work', title: '作品 B', directory: workB });
    const afterSwitch = await handle(new Request('linetest-media://asset/vid-a'));
    await expectMediaErrorResponse(afterSwitch, 404, 'not_found');
  } finally {
    await host.close();
  }
});

it('原件首次哈希在途去重、单请求中止不打断共享哈希、作品关闭中止共享哈希，导入预热与代理生成共享缓存跳过重复哈希', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));

  let releaseHash: (() => void) | undefined;
  let observedHashSignal: AbortSignal | undefined;
  const hashSpy = vi.fn(
    async (fileHandle: Parameters<typeof hashFileHandle>[0], sig?: AbortSignal) => {
      observedHashSignal = sig;
      if (releaseHash) {
        await new Promise<void>((resolve, reject) => {
          const prev = releaseHash;
          releaseHash = () => {
            sig?.removeEventListener('abort', onAbort);
            prev?.();
            resolve();
          };
          const onAbort = () => reject(sig?.reason ?? new Error('aborted'));
          if (sig?.aborted) {
            onAbort();
            return;
          }
          sig?.addEventListener('abort', onAbort, { once: true });
        });
      }
      return hashFileHandle(fileHandle, sig);
    },
  );

  const proxyVerifications: Array<Promise<'verified' | 'mismatch' | 'changed'>> = [];
  const host = new WorkbenchHostController({
    config,
    hashFileHandle: hashSpy,
    ensureVideoProxy: async (_dir, asset, options) => {
      const verifySourceIdentity = options?.verifySourceIdentity;
      if (verifySourceIdentity) {
        const stat = lstatSync(
          asset.location.kind === 'archived'
            ? join(workDir, asset.location.path)
            : asset.location.path,
          { bigint: true },
        );
        const task = verifySourceIdentity(
          {
            dev: stat.dev,
            ino: stat.ino,
            size: stat.size,
            mtimeNs: stat.mtimeNs,
            ctimeNs: stat.ctimeNs,
          },
          options?.signal,
        );
        proxyVerifications.push(task);
        const outcome = await task;
        if (outcome !== 'verified') return { status: 'failed', reason: '指纹核验未通过' };
      }
      const ready = writeReadyProxy(workDir, asset.sha256, 'PROXY-OK');
      return { status: 'ready', ...ready, reused: false };
    },
  });
  const handle = createMediaProtocolHandler((kind, assetId, signal) =>
    host.resolveMediaStream(kind, assetId, signal),
  );

  try {
    await host.dispatch({ type: 'create_work', title: '在途去重与预热', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });

    // 1. 同一素材并发 3 个原件请求（先阻塞哈希），只哈希 1 次；中止第 1 个请求不会中止共享哈希，其余 2 个正常返回
    const data1 = 'CONCURRENT-VIDEO-DATA-01';
    writeFileSync(join(workDir, 'assets', 'v1.mp4'), data1);
    const asset1 = AssetRecordSchema.parse({
      id: 'vid-dedupe',
      kind: 'video',
      sha256: sha(data1),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/v1.mp4' },
    });
    releaseHash = () => {};
    applyFixture(host, { type: 'register_asset', asset: asset1 });
    await vi.waitFor(() => expect(hashSpy).toHaveBeenCalledTimes(1));

    const abort1 = new AbortController();
    const req1 = handle(
      new Request('linetest-media://asset/vid-dedupe', {
        signal: abort1.signal,
        headers: { Range: 'bytes=0-9' },
      }),
    );
    const req2 = handle(
      new Request('linetest-media://asset/vid-dedupe', { headers: { Range: 'bytes=0-9' } }),
    );
    const req3 = handle(
      new Request('linetest-media://asset/vid-dedupe', { headers: { Range: 'bytes=10-15' } }),
    );
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(hashSpy).toHaveBeenCalledTimes(1);

    // 仅中止第 1 个请求：第 1 个立刻 403（canceled，空正文），共享哈希信号未被中止
    abort1.abort(new Error('单请求取消'));
    await expectMediaErrorResponse(await req1, 403, 'canceled');
    expect(observedHashSignal?.aborted).toBe(false);

    // 放行共享哈希：其余 2 个请求与代理生成全部命中同一结果，hashSpy 始终只调 1 次
    const releaseFirst = releaseHash;
    releaseHash = undefined;
    releaseFirst?.();
    const [res2, res3] = await Promise.all([req2, req3]);
    expect(res2.status).toBe(206);
    expect(await res2.text()).toBe('CONCURRENT');
    expect(res3.status).toBe(206);
    expect(await res3.text()).toBe('-VIDEO');
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-dedupe']?.status).toBe('ready'),
    );
    expect(hashSpy).toHaveBeenCalledTimes(1);

    // 2. 通过 import_asset 导入新视频：导入预热 verifiedAssets，首次原件请求与代理生成均不再调用 hashFileHandle
    const importedPath = join(root, 'imported.mp4');
    const importedData = 'IMPORTED-PREWARMED-VIDEO';
    writeFileSync(importedPath, importedData);
    await host.dispatch({ type: 'import_asset', filePath: importedPath });
    const view = host.getSnapshot().view;
    if (view.status === 'empty') throw new Error('作品未打开');
    const importedAsset = view.work.assets.find((item) => item.sha256 === sha(importedData));
    if (!importedAsset) throw new Error('未找到导入视频');
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies[importedAsset.id]?.status).toBe('ready'),
    );
    const firstImportedRes = await handle(
      new Request(`linetest-media://asset/${importedAsset.id}`),
    );
    expect(firstImportedRes.status).toBe(200);
    expect(await firstImportedRes.text()).toBe(importedData);
    expect(hashSpy).toHaveBeenCalledTimes(1);

    // 3. 作品关闭会中止进行中的共享哈希
    const data2 = 'CLOSE-ABORT-VIDEO-DATA';
    writeFileSync(join(workDir, 'assets', 'v2.mp4'), data2);
    const asset2 = AssetRecordSchema.parse({
      id: 'vid-close-abort',
      kind: 'video',
      sha256: sha(data2),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/v2.mp4' },
    });
    releaseHash = () => {};
    applyFixture(host, { type: 'register_asset', asset: asset2 });
    await vi.waitFor(() => expect(hashSpy).toHaveBeenCalledTimes(2));
    const pendingBeforeClose = handle(new Request('linetest-media://asset/vid-close-abort'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(observedHashSignal?.aborted).toBe(false);
    await host.dispatch({ type: 'close_work' });
    expect(observedHashSignal?.aborted).toBe(true);
    expect((await pendingBeforeClose).status).toBe(403);
  } finally {
    releaseHash?.();
    await host.close();
  }
});

it('readVideoProxyIndex 校验失败触发坏损自愈，且自愈重试前删除旧代理与索引文件确保重新生成', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sourceText = 'SOURCE-FOR-INDEX-HEAL-AND-CLEANUP';
  const sourceSha = sha(sourceText);
  const stem = sourceSha.slice(0, 16);
  const proxyFile = join(workDir, '.linetest', 'proxies', `${stem}.720p.mp4`);
  const indexFile = join(workDir, '.linetest', 'proxies', `${stem}.index.json`);

  let filesExistedAtRetryStart: { proxy: boolean; index: boolean } | undefined;
  let proxyCallCount = 0;
  const ensureProxySpy = vi.fn(async (dir: string, asset: { sha256: string }) => {
    proxyCallCount += 1;
    if (proxyCallCount === 2) {
      filesExistedAtRetryStart = {
        proxy: existsSync(proxyFile),
        index: existsSync(indexFile),
      };
    }
    const ready = writeReadyProxy(dir, asset.sha256, `PROXY-GEN-${proxyCallCount}`);
    return { status: 'ready' as const, ...ready, reused: false };
  });

  const host = new WorkbenchHostController({
    config,
    ensureVideoProxy: ensureProxySpy,
  });
  const observed: Array<VideoProxyState | undefined> = [];
  const unsubscribe = host.subscribe((snap) => observed.push(snap.videoProxies['vid-idx-heal']));
  const handle = createMediaProtocolHandler((kind, assetId, signal) =>
    host.resolveMediaStream(kind, assetId, signal),
  );

  try {
    await host.dispatch({ type: 'create_work', title: '索引自愈与坏缓存清理', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets', 'clip.mp4'), sourceText);
    const asset = AssetRecordSchema.parse({
      id: 'vid-idx-heal',
      kind: 'video',
      sha256: sourceSha,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-idx-heal']?.status).toBe('ready'),
    );
    expect(existsSync(proxyFile)).toBe(true);
    expect(existsSync(indexFile)).toBe(true);

    observed.length = 0;
    rmSync(proxyFile);
    expect(existsSync(indexFile)).toBe(true);
    await expect(host.readVideoProxyIndex('vid-idx-heal')).rejects.toThrow('尚未就绪');
    expect(observed.some((state) => state?.status === 'failed')).toBe(true);

    await vi.waitFor(() => expect(ensureProxySpy).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-idx-heal']?.status).toBe('ready'),
    );
    expect(filesExistedAtRetryStart).toEqual({ proxy: false, index: false });

    const healedRes = await handle(new Request('linetest-media://proxy/vid-idx-heal'));
    expect(healedRes.status).toBe(200);
    expect(await healedRes.text()).toBe('PROXY-GEN-2');

    rmSync(proxyFile);
    await expect(host.readVideoProxyIndex('vid-idx-heal')).rejects.toThrow('尚未就绪');
    expect(host.getSnapshot().videoProxies['vid-idx-heal']?.status).toBe('failed');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ensureProxySpy).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
    await host.close();
  }
});

it('原件指纹不符记入负缓存：同一身份重复请求直接 403 不再哈希，身份变化后重新哈希', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const hashSpy = vi.fn(hashFileHandle);

  const host = new WorkbenchHostController({
    config,
    hashFileHandle: hashSpy,
    ensureVideoProxy: async () => ({ status: 'unavailable', reason: '无 FFmpeg' }),
  });
  const handle = createMediaProtocolHandler((kind, assetId, signal) =>
    host.resolveMediaStream(kind, assetId, signal),
  );

  try {
    await host.dispatch({ type: 'create_work', title: '负缓存测试', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    const clipPath = join(workDir, 'assets', 'tampered.mp4');
    const expectedContent = 'EXPECTED-GOOD-VIDEO-CONTENT';
    writeFileSync(clipPath, 'TAMPERED-BAD-CONTENT-1');
    const asset = AssetRecordSchema.parse({
      id: 'vid-neg',
      kind: 'video',
      sha256: sha(expectedContent),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/tampered.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });

    const first = await handle(new Request('linetest-media://asset/vid-neg'));
    await expectMediaErrorResponse(first, 403, 'forbidden');
    expect(hashSpy).toHaveBeenCalledTimes(1);

    const second = await handle(new Request('linetest-media://asset/vid-neg'));
    await expectMediaErrorResponse(second, 403, 'forbidden');
    expect(hashSpy).toHaveBeenCalledTimes(1);

    writeFileSync(clipPath, expectedContent);
    const restored = await handle(new Request('linetest-media://asset/vid-neg'));
    expect(restored.status).toBe(200);
    expect(await restored.text()).toBe(expectedContent);
    expect(hashSpy).toHaveBeenCalledTimes(2);
  } finally {
    await host.close();
  }
});
