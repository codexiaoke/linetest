import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  rmSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { AssetRecordSchema } from '@linetest/contracts';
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

it('代理首次使用校验哈希并按身份缓存；同大小原地改写识别为损坏并最多重试一次；touch 不重建并更新身份', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sourceText = 'SOURCE-VIDEO-FOR-PROXY-HASH';
  const sourceSha = sha(sourceText);
  const proxyPayload = Buffer.alloc(8192, 0x50); // 8 KiB 合成代理
  const garbage4KiB = Buffer.alloc(4096, 0xee); // 4 KiB 头部垃圾数据

  const hashProxySpy = vi.fn(hashFileHandle);
  let genCount = 0;
  const ensureProxySpy = vi.fn(async (dir: string, asset: { sha256: string }) => {
    genCount += 1;
    const bytes = Buffer.from(proxyPayload);
    bytes.write(`GEN${genCount}`, 0, 'ascii');
    const ready = writeReadyProxy(dir, asset.sha256, bytes);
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
      title: '代理内容指纹与原地改写',
      directory: workDir,
    });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets', 'clip.mp4'), sourceText);
    const asset = AssetRecordSchema.parse({
      id: 'vid-hash',
      kind: 'video',
      sha256: sourceSha,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-hash']?.status).toBe('ready'),
    );
    expect(ensureProxySpy).toHaveBeenCalledTimes(1);
    expect(hashProxySpy).toHaveBeenCalledTimes(0);

    // 1. 本会话首次使用校验 1 次哈希，之后同一身份连续请求命中缓存不再重复哈希
    const first = await handle(
      new Request('linetest-media://proxy/vid-hash', { headers: { Range: 'bytes=0-3' } }),
    );
    expect(first.status).toBe(206);
    expect(await first.text()).toBe('GEN1');
    expect(hashProxySpy).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 3; i++) {
      const cached = await handle(
        new Request('linetest-media://proxy/vid-hash', { headers: { Range: 'bytes=0-3' } }),
      );
      expect(cached.status).toBe(206);
      expect(await cached.text()).toBe('GEN1');
    }
    expect(hashProxySpy).toHaveBeenCalledTimes(1);

    // 2. 身份变化但内容未变（touch 代理文件）：重新校验哈希通过，不重新生成并更新身份缓存
    const proxyPath = join(workDir, '.linetest', 'proxies', `${sourceSha.slice(0, 16)}.720p.mp4`);
    const touchedTime = new Date(Date.now() + 8_000);
    utimesSync(proxyPath, touchedTime, touchedTime);
    const afterTouch = await handle(
      new Request('linetest-media://proxy/vid-hash', { headers: { Range: 'bytes=0-3' } }),
    );
    expect(afterTouch.status).toBe(206);
    expect(await afterTouch.text()).toBe('GEN1');
    expect(hashProxySpy).toHaveBeenCalledTimes(2);
    expect(ensureProxySpy).toHaveBeenCalledTimes(1);

    const afterTouchCached = await handle(
      new Request('linetest-media://proxy/vid-hash', { headers: { Range: 'bytes=0-3' } }),
    );
    expect(afterTouchCached.status).toBe(206);
    expect(hashProxySpy).toHaveBeenCalledTimes(2);

    // 3. 往已 ready 的代理头部原地写入 4 KiB 垃圾数据（大小完全不变、mtime/ctime 改变）
    const sizeBefore = lstatSync(proxyPath).size;
    const fd1 = openSync(proxyPath, 'r+');
    try {
      writeSync(fd1, garbage4KiB, 0, garbage4KiB.byteLength, 0);
    } finally {
      closeSync(fd1);
    }
    expect(lstatSync(proxyPath).size).toBe(sizeBefore);

    const corruptFirst = await handle(
      new Request('linetest-media://proxy/vid-hash', { headers: { Range: 'bytes=0-3' } }),
    );
    expect(corruptFirst.status).toBe(404);
    await vi.waitFor(() => expect(ensureProxySpy).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-hash']?.status).toBe('ready'),
    );

    const healed = await handle(
      new Request('linetest-media://proxy/vid-hash', { headers: { Range: 'bytes=0-3' } }),
    );
    expect(healed.status).toBe(206);
    expect(await healed.text()).toBe('GEN2');

    // 4. 第二次同大小原地改写 -> 状态置为 failed，不再自动重新生成（防止死循环）
    const fd2 = openSync(proxyPath, 'r+');
    try {
      writeSync(fd2, garbage4KiB, 0, garbage4KiB.byteLength, 0);
    } finally {
      closeSync(fd2);
    }
    const corruptSecond = await handle(
      new Request('linetest-media://proxy/vid-hash', { headers: { Range: 'bytes=0-3' } }),
    );
    expect(corruptSecond.status).toBe(404);
    expect(host.getSnapshot().videoProxies['vid-hash']?.status).toBe('failed');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ensureProxySpy).toHaveBeenCalledTimes(2);
  } finally {
    await host.close();
  }
});

it('代理遇到 EACCES/EMFILE 等暂时性或权限错误时不删除磁盘文件，状态置为 failed 并带可读原因', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sourceText = 'SOURCE-VIDEO-TRANSIENT-FS';
  const sourceSha = sha(sourceText);
  const stem = sourceSha.slice(0, 16);
  const proxyFile = join(workDir, '.linetest', 'proxies', `${stem}.720p.mp4`);
  const indexFile = join(workDir, '.linetest', 'proxies', `${stem}.index.json`);

  let injectHashError: NodeJS.ErrnoException | undefined;
  const ensureProxySpy = vi.fn(async (dir: string, asset: { sha256: string }) => {
    const ready = writeReadyProxy(dir, asset.sha256, 'HEALTHY-PROXY-BYTES');
    return { status: 'ready' as const, ...ready, reused: false };
  });

  const host = new WorkbenchHostController({
    config,
    ensureVideoProxy: ensureProxySpy,
    hashProxyFileHandle: async (fileHandle, sig) => {
      if (injectHashError) throw injectHashError;
      return hashFileHandle(fileHandle, sig);
    },
  });
  const handle = createMediaProtocolHandler((kind, assetId, signal) =>
    host.resolveMediaStream(kind, assetId, signal),
  );

  try {
    await host.dispatch({ type: 'create_work', title: '代理错误分类测试', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets', 'clip.mp4'), sourceText);
    const asset = AssetRecordSchema.parse({
      id: 'vid-transient',
      kind: 'video',
      sha256: sourceSha,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-transient']?.status).toBe('ready'),
    );
    expect(existsSync(proxyFile)).toBe(true);
    expect(existsSync(indexFile)).toBe(true);

    // 1. 模拟 EMFILE：不删代理文件、不触发重建、状态置 failed 并带可读原因
    injectHashError = Object.assign(new Error(`EMFILE: too many open files, open '${proxyFile}'`), {
      code: 'EMFILE',
    });
    const emfileRes = await handle(new Request('linetest-media://proxy/vid-transient'));
    await expectMediaErrorResponse(emfileRes, 403, 'forbidden', [workDir]);
    const stateAfterEmfile = host.getSnapshot().videoProxies['vid-transient'];
    expect(stateAfterEmfile?.status).toBe('failed');
    if (stateAfterEmfile?.status === 'failed') {
      expect(stateAfterEmfile.reason).toContain('打开文件数');
      expect(stateAfterEmfile.reason).not.toContain(workDir);
    }
    expect(existsSync(proxyFile)).toBe(true);
    expect(existsSync(indexFile)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ensureProxySpy).toHaveBeenCalledTimes(1);

    // 2. 模拟 EACCES（使用真实 chmod 0o000，非 root 环境）：同样不删代理文件，状态带权限原因
    injectHashError = undefined;
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory: workDir });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-transient']?.status).toBe('ready'),
    );
    if (process.getuid && process.getuid() !== 0) {
      chmodSync(proxyFile, 0o000);
      try {
        await expect(host.readVideoProxyIndex('vid-transient')).rejects.toThrow('权限');
        const stateAfterEacces = host.getSnapshot().videoProxies['vid-transient'];
        expect(stateAfterEacces?.status).toBe('failed');
        if (stateAfterEacces?.status === 'failed') {
          expect(stateAfterEacces.reason).toContain('权限');
          expect(stateAfterEacces.reason).not.toMatch(/[/\\]/);
        }
        expect(existsSync(proxyFile)).toBe(true);
        expect(existsSync(indexFile)).toBe(true);
        expect(ensureProxySpy).toHaveBeenCalledTimes(2);
      } finally {
        chmodSync(proxyFile, 0o600);
      }
    }
  } finally {
    await host.close();
  }
});

it('reportProxyDecodeFailure：哈希不一致触发重建，哈希一致置 failed 不重建，不匹配上报被忽略', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sourceText = 'SOURCE-VIDEO-DECODE-REPORT';
  const sourceSha = sha(sourceText);
  const stem = sourceSha.slice(0, 16);
  const proxyFile = join(workDir, '.linetest', 'proxies', `${stem}.720p.mp4`);

  let genCount = 0;
  const hashProxySpy = vi.fn(hashFileHandle);
  const ensureProxySpy = vi.fn(async (dir: string, asset: { sha256: string }) => {
    genCount += 1;
    const ready = writeReadyProxy(dir, asset.sha256, `PROXY-DECODE-GEN-${genCount}`);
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
    await host.dispatch({ type: 'create_work', title: '代理解码失败上报测试', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets', 'clip.mp4'), sourceText);
    const asset = AssetRecordSchema.parse({
      id: 'vid-report',
      kind: 'video',
      sha256: sourceSha,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-report']?.status).toBe('ready'),
    );

    const warmRes = await handle(new Request('linetest-media://proxy/vid-report'));
    expect(warmRes.status).toBe(200);
    expect(hashProxySpy).toHaveBeenCalledTimes(1);

    await host.reportProxyDecodeFailure({ assetId: 'unknown-asset', sourceSha256: sourceSha });
    await host.reportProxyDecodeFailure({ assetId: 'vid-report', sourceSha256: 'b'.repeat(64) });
    expect(hashProxySpy).toHaveBeenCalledTimes(1);
    expect(host.getSnapshot().videoProxies['vid-report']?.status).toBe('ready');

    const fd = openSync(proxyFile, 'r+');
    try {
      writeSync(fd, Buffer.from('BAD!'), 0, 4, 0);
    } finally {
      closeSync(fd);
    }
    await host.reportProxyDecodeFailure({ assetId: 'vid-report', sourceSha256: sourceSha });
    expect(hashProxySpy).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(ensureProxySpy).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-report']?.status).toBe('ready'),
    );

    await host.reportProxyDecodeFailure({ assetId: 'vid-report', sourceSha256: sourceSha });
    expect(hashProxySpy).toHaveBeenCalledTimes(3);
    expect(host.getSnapshot().videoProxies['vid-report']).toEqual({
      status: 'failed',
      sourceSha256: sourceSha,
      reason: '代理无法在预览中解码',
    });
    expect(existsSync(proxyFile)).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ensureProxySpy).toHaveBeenCalledTimes(2);
  } finally {
    await host.close();
  }
});

it('M1：并发 reportProxyDecodeFailure 去重且 force 哈希入在途表，不清空缓存导致普通请求重复哈希', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sourceText = 'SOURCE-VIDEO-M1-CONCURRENT-REPORT';
  const sourceSha = sha(sourceText);

  let holdHash = false;
  const waiters: Array<() => void> = [];
  const releaseAllHashes = () => {
    holdHash = false;
    for (const resume of waiters.splice(0)) resume();
  };
  const hashProxySpy = vi.fn(
    async (fileHandle: Parameters<typeof hashFileHandle>[0], sig?: AbortSignal) => {
      if (holdHash) {
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
        });
      }
      return hashFileHandle(fileHandle, sig);
    },
  );
  const ensureProxySpy = vi.fn(async (dir: string, asset: { sha256: string }) => {
    const ready = writeReadyProxy(dir, asset.sha256, 'M1-PROXY-PAYLOAD');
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
    await host.dispatch({ type: 'create_work', title: 'M1 并发上报去重', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets', 'clip.mp4'), sourceText);
    const asset = AssetRecordSchema.parse({
      id: 'vid-m1',
      kind: 'video',
      sha256: sourceSha,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-m1']?.status).toBe('ready'));

    holdHash = true;
    const reports = Array.from({ length: 5 }, () =>
      host.reportProxyDecodeFailure({ assetId: 'vid-m1', sourceSha256: sourceSha }),
    );
    await vi.waitFor(() => expect(hashProxySpy).toHaveBeenCalledTimes(1));
    const concurrentStream1 = handle(
      new Request('linetest-media://proxy/vid-m1', { headers: { Range: 'bytes=0-3' } }),
    );
    const concurrentStream2 = handle(
      new Request('linetest-media://proxy/vid-m1', { headers: { Range: 'bytes=4-7' } }),
    );
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(hashProxySpy).toHaveBeenCalledTimes(1);

    releaseAllHashes();
    await Promise.all(reports);
    const [s1, s2] = await Promise.all([concurrentStream1, concurrentStream2]);
    expect([206, 403]).toContain(s1.status);
    expect([206, 403]).toContain(s2.status);
    expect(hashProxySpy).toHaveBeenCalledTimes(1);
    expect(host.getSnapshot().videoProxies['vid-m1']).toEqual({
      status: 'failed',
      sourceSha256: sourceSha,
      reason: '代理无法在预览中解码',
    });

    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory: workDir });
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-m1']?.status).toBe('ready'));
    const warm = await handle(
      new Request('linetest-media://proxy/vid-m1', { headers: { Range: 'bytes=0-3' } }),
    );
    expect(warm.status).toBe(206);
    expect(hashProxySpy).toHaveBeenCalledTimes(2);

    holdHash = true;
    const reportDuringWarm = host.reportProxyDecodeFailure({
      assetId: 'vid-m1',
      sourceSha256: sourceSha,
    });
    const dupReport = host.reportProxyDecodeFailure({
      assetId: 'vid-m1',
      sourceSha256: sourceSha,
    });
    await vi.waitFor(() => expect(hashProxySpy).toHaveBeenCalledTimes(3));
    const normalWhileForce = await handle(
      new Request('linetest-media://proxy/vid-m1', { headers: { Range: 'bytes=0-3' } }),
    );
    expect(normalWhileForce.status).toBe(206);
    expect(await normalWhileForce.text()).toBe('M1-P');
    expect(hashProxySpy).toHaveBeenCalledTimes(3);

    releaseAllHashes();
    await Promise.all([reportDuringWarm, dupReport]);
    expect(hashProxySpy).toHaveBeenCalledTimes(3);
  } finally {
    releaseAllHashes();
    await host.close();
  }
});

it('L1：旧代 entry 哈希进行中代理被重新生成为新 entry，旧结果（corrupt/transient）滞后返回不影响新 entry', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sourceText = 'SOURCE-VIDEO-L1-STALE-ENTRY';
  const sourceSha = sha(sourceText);
  const stem = sourceSha.slice(0, 16);
  const proxyFile = join(workDir, '.linetest', 'proxies', `${stem}.720p.mp4`);

  let genCount = 0;
  let hashCallCount = 0;
  let releaseFirstHash: (() => void) | undefined;
  const hashProxySpy = vi.fn(
    async (fileHandle: Parameters<typeof hashFileHandle>[0], sig?: AbortSignal) => {
      hashCallCount += 1;
      if (hashCallCount === 1) {
        await new Promise<void>((resolve) => {
          releaseFirstHash = resolve;
        });
        return '0'.repeat(64);
      }
      return hashFileHandle(fileHandle, sig);
    },
  );
  const ensureProxySpy = vi.fn(async (dir: string, asset: { sha256: string }) => {
    genCount += 1;
    const ready = writeReadyProxy(dir, asset.sha256, `L1-PROXY-GEN-${genCount}`);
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
    await host.dispatch({ type: 'create_work', title: 'L1 旧代 entry 竞态', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets', 'clip.mp4'), sourceText);
    const asset = AssetRecordSchema.parse({
      id: 'vid-l1',
      kind: 'video',
      sha256: sourceSha,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    applyFixture(host, { type: 'register_asset', asset });
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-l1']?.status).toBe('ready'));
    expect(ensureProxySpy).toHaveBeenCalledTimes(1);

    const req1 = handle(new Request('linetest-media://proxy/vid-l1'));
    await vi.waitFor(() => expect(hashProxySpy).toHaveBeenCalledTimes(1));

    rmSync(proxyFile);
    const req2 = await handle(new Request('linetest-media://proxy/vid-l1'));
    expect(req2.status).toBe(404);
    await vi.waitFor(() => expect(ensureProxySpy).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-l1']?.status).toBe('ready'));

    releaseFirstHash?.();
    await req1;
    expect(host.getSnapshot().videoProxies['vid-l1']?.status).toBe('ready');
    const afterStaleResult = await handle(new Request('linetest-media://proxy/vid-l1'));
    expect(afterStaleResult.status).toBe(200);
    expect(await afterStaleResult.text()).toBe('L1-PROXY-GEN-2');
    expect(ensureProxySpy).toHaveBeenCalledTimes(2);
  } finally {
    releaseFirstHash?.();
    await host.close();
  }
});
