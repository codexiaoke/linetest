import { createHash } from 'node:crypto';
import {
  appendFileSync,
  closeSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import {
  AssetRecordSchema,
  TICKS_PER_SECOND,
  type VideoProxyIndex,
  type VideoProxyState,
} from '@linetest/contracts';
import { hashFileHandle } from '../asset-ingest.js';
import { AppConfigStore } from '../config-store.js';
import {
  createMediaProtocolHandler,
  parseByteRange,
  parseMediaProtocolUrl,
} from '../media-protocol.js';
import { readReadyVideoProxy } from '../proxy-manager.js';
import { WorkbenchHostController } from '../workbench-controller.js';

const roots: string[] = [];

function createTempRoot(prefix = 'lt-media-proto-') {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(root);
  return root;
}

function sha(text: string | Uint8Array) {
  return createHash('sha256').update(text).digest('hex');
}

function writeReadyProxy(
  workDir: string,
  sourceSha256: string,
  proxyBytes: string | Uint8Array,
): { proxyPath: string; indexPath: string; index: VideoProxyIndex } {
  const dir = join(workDir, '.linetest', 'proxies');
  mkdirSync(dir, { recursive: true });
  const stem = sourceSha256.slice(0, 16);
  const proxyPath = join(dir, `${stem}.720p.mp4`);
  const indexPath = join(dir, `${stem}.index.json`);
  const payload =
    typeof proxyBytes === 'string' ? Buffer.from(proxyBytes) : Buffer.from(proxyBytes);
  writeFileSync(proxyPath, payload);
  const index: VideoProxyIndex = {
    version: 2,
    sourceSha256,
    proxySizeBytes: payload.byteLength,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [900, 2900, 6900],
  };
  writeFileSync(indexPath, JSON.stringify(index));
  return { proxyPath, indexPath, index };
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('协议地址只接受 asset/proxy 与单个合法 ID，拒绝路径片段与穿越', () => {
  expect(parseMediaProtocolUrl('linetest-media://asset/video-1')).toEqual({
    kind: 'asset',
    assetId: 'video-1',
  });
  expect(parseMediaProtocolUrl('linetest-media://proxy/clip_02')).toEqual({
    kind: 'proxy',
    assetId: 'clip_02',
  });
  for (const bad of [
    'linetest-media://asset/',
    'linetest-media://asset/a/b',
    'linetest-media://asset/../secret',
    'linetest-media://asset/..',
    'linetest-media://asset/.',
    'linetest-media://asset/%2e%2e',
    'linetest-media://asset/foo%2Fbar',
    'linetest-media://asset/foo%5Cbar',
    'linetest-media://asset/foo%00bar',
    'linetest-media://asset/video-1?path=/etc/passwd',
    'linetest-media://asset/video-1#frag',
    'linetest-media://user@asset/video-1',
    'linetest-media://file/etc/passwd',
    'file:///tmp/video.mp4',
  ]) {
    expect(parseMediaProtocolUrl(bad)).toBeUndefined();
  }
});

it('Range 解析对齐 RFC 9110：合法单段、超大 end 截断、多段/非法忽略、起点越界不可满足', () => {
  expect(parseByteRange('bytes=0-3', 10)).toEqual({ kind: 'range', start: 0, end: 3 });
  expect(parseByteRange('bytes=4-', 10)).toEqual({ kind: 'range', start: 4, end: 9 });
  expect(parseByteRange('bytes=-4', 10)).toEqual({ kind: 'range', start: 6, end: 9 });
  expect(parseByteRange('bytes=-99', 10)).toEqual({ kind: 'range', start: 0, end: 9 });
  expect(parseByteRange('bytes=5-99', 10)).toEqual({ kind: 'range', start: 5, end: 9 });
  // 超出安全整数的 end 截断到文件末尾
  expect(parseByteRange('bytes=0-99999999999999999999999999999', 10)).toEqual({
    kind: 'range',
    start: 0,
    end: 9,
  });
  // 多段与语法不合法应忽略（返回 200 全量）
  for (const ignored of ['bytes=5-3', 'bytes=-', 'bytes=0-1,2-3', 'items=0-3', 'bytes=abc-1']) {
    expect(parseByteRange(ignored, 10)).toEqual({ kind: 'ignore' });
  }
  // 起点越界或空后缀/空文件返回不可满足（416）
  for (const oob of ['bytes=10-12', 'bytes=10-', 'bytes=99999999999999999999999-']) {
    expect(parseByteRange(oob, 10)).toEqual({ kind: 'unsatisfiable' });
  }
  expect(parseByteRange('bytes=-0', 10)).toEqual({ kind: 'unsatisfiable' });
  expect(parseByteRange('bytes=0-0', 0)).toEqual({ kind: 'unsatisfiable' });
});

it('按 Range 流式读取归档视频与已就绪代理，附带 CORS 头、对齐 RFC 9110 并对损坏代理自愈', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sourceText = '0123456789ABCDEF';
  const proxyText = 'PROXY-0123456789';
  const sourceSha = sha(sourceText);

  const host = new WorkbenchHostController({
    config,
    ensureVideoProxy: async (dir, asset) => {
      const ready = writeReadyProxy(dir, asset.sha256, proxyText);
      return { status: 'ready', ...ready, reused: false };
    },
  });
  const handle = createMediaProtocolHandler((kind, assetId, signal) =>
    host.resolveMediaStream(kind, assetId, signal),
  );

  try {
    // 未打开作品前统一拒绝（403）
    const beforeOpen = await handle(new Request('linetest-media://asset/vid-1'));
    expect(beforeOpen.status).toBe(403);
    expect(await beforeOpen.text()).not.toContain(root);

    await host.dispatch({ type: 'create_work', title: '流式协议测试', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets', 'clip.mp4'), sourceText);
    writeFileSync(join(workDir, 'assets', 'poster.png'), 'pngbytes');

    const videoAsset = AssetRecordSchema.parse({
      id: 'vid-1',
      kind: 'video',
      sha256: sourceSha,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    const imageAsset = AssetRecordSchema.parse({
      id: 'img-1',
      kind: 'image',
      sha256: sha('pngbytes'),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/poster.png' },
    });
    await host.dispatch({
      type: 'commands',
      commands: [
        { type: 'register_asset', asset: videoAsset },
        { type: 'register_asset', asset: imageAsset },
      ],
    });
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-1']?.status).toBe('ready'));

    // 整段读取（200）含 CORS
    const full = await handle(new Request('linetest-media://asset/vid-1'));
    expect(full.status).toBe(200);
    expect(full.headers.get('access-control-allow-origin')).toBe('*');
    expect(full.headers.get('content-type')).toBe('video/mp4');
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    expect(full.headers.get('content-length')).toBe(String(sourceText.length));
    expect(await full.text()).toBe(sourceText);

    // 部分 Range 读取（206）含 CORS
    const partial = await handle(
      new Request('linetest-media://asset/vid-1', { headers: { Range: 'bytes=2-7' } }),
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get('access-control-allow-origin')).toBe('*');
    expect(partial.headers.get('content-range')).toBe(`bytes 2-7/${sourceText.length}`);
    expect(partial.headers.get('content-length')).toBe('6');
    expect(partial.headers.get('accept-ranges')).toBe('bytes');
    expect(await partial.text()).toBe('234567');

    // 超出安全整数的 end 截断至文件末尾返回 206
    const hugeEnd = await handle(
      new Request('linetest-media://asset/vid-1', {
        headers: { Range: 'bytes=0-99999999999999999999999999' },
      }),
    );
    expect(hugeEnd.status).toBe(206);
    expect(hugeEnd.headers.get('content-range')).toBe(
      `bytes 0-${sourceText.length - 1}/${sourceText.length}`,
    );
    expect(await hugeEnd.text()).toBe(sourceText);

    // 多段 Range 与非法 Range 按 RFC 9110 忽略，返回 200 全量
    for (const ignoredRange of ['bytes=0-1,2-3', 'items=0-3', 'bytes=5-3', 'bytes=-']) {
      const res = await handle(
        new Request('linetest-media://asset/vid-1', { headers: { Range: ignoredRange } }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect(await res.text()).toBe(sourceText);
    }

    // 后缀 Range + HEAD 含 CORS
    const suffix = await handle(
      new Request('linetest-media://asset/vid-1', {
        method: 'HEAD',
        headers: { Range: 'bytes=-4' },
      }),
    );
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get('access-control-allow-origin')).toBe('*');
    expect(suffix.headers.get('content-range')).toBe('bytes 12-15/16');
    expect(suffix.headers.get('content-length')).toBe('4');
    expect(await suffix.text()).toBe('');

    // 起点越界 Range 返回 416 且含 CORS
    const oob = await handle(
      new Request('linetest-media://asset/vid-1', { headers: { Range: 'bytes=100-200' } }),
    );
    expect(oob.status).toBe(416);
    expect(oob.headers.get('access-control-allow-origin')).toBe('*');
    expect(oob.headers.get('content-range')).toBe(`bytes */${sourceText.length}`);

    // 已就绪代理流式读取（206）
    const proxyRes = await handle(
      new Request('linetest-media://proxy/vid-1', { headers: { Range: 'bytes=0-4' } }),
    );
    expect(proxyRes.status).toBe(206);
    expect(proxyRes.headers.get('access-control-allow-origin')).toBe('*');
    expect(proxyRes.headers.get('content-type')).toBe('video/mp4');
    expect(proxyRes.headers.get('content-range')).toBe(`bytes 0-4/${proxyText.length}`);
    expect(await proxyRes.text()).toBe('PROXY');

    // 外部登记视频支持按 Range 流式读取
    const externalPath = join(root, 'external.mp4');
    writeFileSync(externalPath, 'EXTERNAL-VIDEO-DATA');
    const externalAsset = AssetRecordSchema.parse({
      id: 'vid-ext',
      kind: 'video',
      sha256: sha('EXTERNAL-VIDEO-DATA'),
      licenseStatus: 'owned',
      location: { kind: 'external', path: externalPath },
    });
    await host.dispatch({
      type: 'command',
      command: { type: 'register_asset', asset: externalAsset },
    });
    const extRes = await handle(
      new Request('linetest-media://asset/vid-ext', { headers: { Range: 'bytes=9-13' } }),
    );
    expect(extRes.status).toBe(206);
    expect(await extRes.text()).toBe('VIDEO');

    // 代理文件磁盘大小被篡改后返回 404（not_found）、不泄露路径并触发自愈重试
    const readyProxyPath = join(
      workDir,
      '.linetest',
      'proxies',
      `${sourceSha.slice(0, 16)}.720p.mp4`,
    );
    writeFileSync(readyProxyPath, proxyText + 'TAMPERED');
    const tamperedProxy = await handle(new Request('linetest-media://proxy/vid-1'));
    expect(tamperedProxy.status).toBe(404);
    expect(await tamperedProxy.text()).not.toContain(workDir);

    // 未登记素材 404；非视频素材 403；路径段非法地址 404；非只读方法 405
    expect((await handle(new Request('linetest-media://asset/unknown'))).status).toBe(404);
    expect((await handle(new Request('linetest-media://proxy/unknown'))).status).toBe(404);
    expect((await handle(new Request('linetest-media://asset/img-1'))).status).toBe(403);
    expect((await handle(new Request('linetest-media://asset/assets/clip.mp4'))).status).toBe(404);
    expect(
      (await handle(new Request('linetest-media://asset/vid-1', { method: 'POST' }))).status,
    ).toBe(405);
  } finally {
    await host.close();
  }
});

it('原件流式读取核对内容指纹与身份缓存：同 inode 原地改写、外部软链替换被拒，未变命中缓存，中途追加写入中止流', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const hashSpy = vi.fn(hashFileHandle);

  const host = new WorkbenchHostController({
    config,
    ensureVideoProxy: async () => ({ status: 'unavailable', reason: '无 FFmpeg' }),
    hashFileHandle: hashSpy,
  });
  const handle = createMediaProtocolHandler((kind, assetId, signal) =>
    host.resolveMediaStream(kind, assetId, signal),
  );

  try {
    await host.dispatch({ type: 'create_work', title: '指纹核验测试', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });

    // 1. 归档视频：首次请求流式哈希 1 次，未变化时第二次请求命中缓存不再重新哈希
    const clipPath = join(workDir, 'assets', 'clip.mp4');
    const initialBytes = Buffer.from('A'.repeat(32 * 1024));
    writeFileSync(clipPath, initialBytes);
    const statBefore = lstatSync(clipPath, { bigint: true });
    const archivedAsset = AssetRecordSchema.parse({
      id: 'vid-arch',
      kind: 'video',
      sha256: sha(initialBytes),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    await host.dispatch({
      type: 'command',
      command: { type: 'register_asset', asset: archivedAsset },
    });

    const firstRes = await handle(
      new Request('linetest-media://asset/vid-arch', { headers: { Range: 'bytes=0-15' } }),
    );
    expect(firstRes.status).toBe(206);
    expect(await firstRes.text()).toBe('A'.repeat(16));
    expect(hashSpy).toHaveBeenCalledTimes(1);

    const secondRes = await handle(
      new Request('linetest-media://asset/vid-arch', { headers: { Range: 'bytes=0-15' } }),
    );
    expect(secondRes.status).toBe(206);
    expect(await secondRes.text()).toBe('A'.repeat(16));
    expect(hashSpy).toHaveBeenCalledTimes(1);

    // 2. 同一 inode 原地改写内容（保持硬链接数为 1），必须重新哈希并拒绝（403）
    const fd = openSync(clipPath, 'r+');
    try {
      writeSync(fd, Buffer.from('TAMPERED-IN-PLACE'), 0);
    } finally {
      closeSync(fd);
    }
    const statAfterOverwrite = lstatSync(clipPath, { bigint: true });
    expect(statAfterOverwrite.ino).toBe(statBefore.ino);
    expect(statAfterOverwrite.nlink).toBe(1n);
    const overwrittenRes = await handle(new Request('linetest-media://asset/vid-arch'));
    expect(overwrittenRes.status).toBe(403);
    expect(hashSpy).toHaveBeenCalledTimes(2);

    // 3. 外部素材路径被替换为指向别的文件的软链接，必须拒绝（403）
    const externalPath = join(root, 'ext.mp4');
    const decoyPath = join(root, 'decoy.mp4');
    writeFileSync(externalPath, 'REAL-EXTERNAL-VIDEO');
    writeFileSync(decoyPath, 'SECRET-OTHER-FILE!!');
    const extAsset = AssetRecordSchema.parse({
      id: 'vid-ext',
      kind: 'video',
      sha256: sha('REAL-EXTERNAL-VIDEO'),
      licenseStatus: 'owned',
      location: { kind: 'external', path: externalPath },
    });
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset: extAsset } });
    expect((await handle(new Request('linetest-media://asset/vid-ext'))).status).toBe(200);

    rmSync(externalPath);
    symlinkSync(decoyPath, externalPath);
    const symlinkReplaced = await handle(new Request('linetest-media://asset/vid-ext'));
    expect(symlinkReplaced.status).toBe(403);

    // 4. 流读取中途原件被追加写入，跨越 4 MiB / 64 块节流 fstat 复核阈值后流以错误结束
    const largePath = join(workDir, 'assets', 'large.mp4');
    const largeBytes = Buffer.alloc(4 * 1024 * 1024 + 256 * 1024, 0x42);
    writeFileSync(largePath, largeBytes);
    const largeAsset = AssetRecordSchema.parse({
      id: 'vid-large',
      kind: 'video',
      sha256: sha(largeBytes),
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/large.mp4' },
    });
    await host.dispatch({
      type: 'command',
      command: { type: 'register_asset', asset: largeAsset },
    });

    const streamRes = await handle(new Request('linetest-media://asset/vid-large'));
    expect(streamRes.status).toBe(200);
    const reader = streamRes.body?.getReader();
    if (!reader) throw new Error('缺少响应流');
    const chunk1 = await reader.read();
    expect(chunk1.done).toBe(false);
    appendFileSync(largePath, Buffer.from('APPENDED-MID-STREAM'));

    let streamFailed: unknown;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
      }
    } catch (error) {
      streamFailed = error;
    }
    expect(streamFailed).toBeInstanceOf(Error);
    expect((streamFailed as Error).message).toContain('已变更');
  } finally {
    await host.close();
  }
});

it('代理就绪后连续多次请求复用内存索引缓存，文件被删除后变 failed 并广播且最多自动重试 1 次', async () => {
  const root = createTempRoot();
  const workDir = join(root, 'work');
  const config = new AppConfigStore(join(root, 'cfg'));
  const sourceText = 'SOURCE-VIDEO-FOR-PROXY-HEAL';
  const proxyText = 'PROXY-DATA-BYTES';
  const sourceSha = sha(sourceText);

  const readReadySpy = vi.fn(readReadyVideoProxy);
  const ensureProxySpy = vi.fn(async (dir: string, asset: { sha256: string }) => {
    const ready = writeReadyProxy(dir, asset.sha256, proxyText);
    return { status: 'ready' as const, ...ready, reused: false };
  });

  const host = new WorkbenchHostController({
    config,
    ensureVideoProxy: ensureProxySpy,
    readReadyVideoProxy: readReadySpy,
  });
  const observed: Array<VideoProxyState | undefined> = [];
  const unsubscribe = host.subscribe((snap) => observed.push(snap.videoProxies['vid-heal']));
  const handle = createMediaProtocolHandler((kind, assetId, signal) =>
    host.resolveMediaStream(kind, assetId, signal),
  );

  try {
    await host.dispatch({ type: 'create_work', title: '代理缓存与自愈', directory: workDir });
    mkdirSync(join(workDir, 'assets'), { recursive: true });
    writeFileSync(join(workDir, 'assets', 'clip.mp4'), sourceText);
    const asset = AssetRecordSchema.parse({
      id: 'vid-heal',
      kind: 'video',
      sha256: sourceSha,
      licenseStatus: 'owned',
      location: { kind: 'archived', path: 'assets/clip.mp4' },
    });
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-heal']?.status).toBe('ready'),
    );
    expect(ensureProxySpy).toHaveBeenCalledTimes(1);

    // 1. 连续多次代理 Range 请求与索引查询，均命中 lstat 身份缓存，不再调用 readReadyVideoProxy
    for (let i = 0; i < 4; i++) {
      const res = await handle(
        new Request('linetest-media://proxy/vid-heal', { headers: { Range: 'bytes=0-4' } }),
      );
      expect(res.status).toBe(206);
      expect(await res.text()).toBe('PROXY');
      const idx = await host.readVideoProxyIndex('vid-heal');
      expect(idx.sourceSha256).toBe(sourceSha);
    }
    expect(readReadySpy).toHaveBeenCalledTimes(0);

    // 2. 更改索引文件 mtime（身份变化但内容仍合法）触发 1 次重读，随后再次命中缓存
    const indexPath = join(workDir, '.linetest', 'proxies', `${sourceSha.slice(0, 16)}.index.json`);
    const future = new Date(Date.now() + 5000);
    utimesSync(indexPath, future, future);
    const afterTouch = await handle(
      new Request('linetest-media://proxy/vid-heal', { headers: { Range: 'bytes=0-4' } }),
    );
    expect(afterTouch.status).toBe(206);
    expect(await afterTouch.text()).toBe('PROXY');
    expect(readReadySpy).toHaveBeenCalledTimes(1);

    const cachedAgain = await handle(
      new Request('linetest-media://proxy/vid-heal', { headers: { Range: 'bytes=0-4' } }),
    );
    expect(cachedAgain.status).toBe(206);
    expect(readReadySpy).toHaveBeenCalledTimes(1);

    // 3. 删除代理文件 -> 返回 404 (not_found)，广播 failed（不含路径），随后自动重试 1 次恢复 ready
    const proxyPath = join(workDir, '.linetest', 'proxies', `${sourceSha.slice(0, 16)}.720p.mp4`);
    observed.length = 0;
    rmSync(proxyPath);
    const missingFirst = await handle(new Request('linetest-media://proxy/vid-heal'));
    expect(missingFirst.status).toBe(404);
    const failedEvent = observed.find((state) => state?.status === 'failed');
    expect(failedEvent).toBeDefined();
    if (failedEvent?.status === 'failed') {
      expect(failedEvent.reason).not.toContain(workDir);
      expect(failedEvent.reason).not.toMatch(/[/\\]/);
    }
    await vi.waitFor(() => expect(ensureProxySpy).toHaveBeenCalledTimes(2));
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-heal']?.status).toBe('ready'),
    );

    // 4. 再次删除代理文件 -> 返回 404，变 failed 并广播，但同一打开作品内不再自动重试（避免死循环）
    observed.length = 0;
    rmSync(proxyPath);
    const missingSecond = await handle(new Request('linetest-media://proxy/vid-heal'));
    expect(missingSecond.status).toBe(404);
    expect(host.getSnapshot().videoProxies['vid-heal']?.status).toBe('failed');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ensureProxySpy).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
    await host.close();
  }
});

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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });

    // 1. 开始流式读取，在读取完第一块后变更素材 sha256，后续块必须中止拒绝
    const streamRes = await handle(new Request('linetest-media://asset/vid-a'));
    expect(streamRes.status).toBe(200);
    const reader = streamRes.body?.getReader();
    if (!reader) throw new Error('缺少响应流');
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    await host.dispatch({
      type: 'command',
      command: { type: 'update_asset', asset: { ...asset, sha256: 'f'.repeat(64) } },
    });
    await expect(reader.read()).rejects.toThrow('已变更');

    // 2. 归档素材变成硬链时拒绝（403）且不泄露磁盘路径
    await host.dispatch({
      type: 'command',
      command: { type: 'update_asset', asset },
    });
    linkSync(clipPath, join(root, 'hardlink.mp4'));
    const hardlinkRes = await handle(new Request('linetest-media://asset/vid-a'));
    expect(hardlinkRes.status).toBe(403);
    expect(await hardlinkRes.text()).not.toContain(root);
    rmSync(join(root, 'hardlink.mp4'));

    // 3. 归档素材被替换为指向作品外的软链时拒绝（403）
    rmSync(clipPath);
    symlinkSync(outside, clipPath);
    const symlinkRes = await handle(new Request('linetest-media://asset/vid-a'));
    expect(symlinkRes.status).toBe(403);
    expect(await symlinkRes.text()).not.toContain(outside);

    // 4. 切换到作品 B 后，作品 A 的素材不可再读
    await host.dispatch({ type: 'create_work', title: '作品 B', directory: workB });
    const afterSwitch = await handle(new Request('linetest-media://asset/vid-a'));
    expect(afterSwitch.status).toBe(404);
  } finally {
    await host.close();
  }
});
