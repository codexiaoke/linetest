import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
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
  MEDIA_ERROR_HEADER,
  openProxyFileForRead,
  parseByteRange,
  parseMediaProtocolUrl,
  type MediaProtocolErrorCode,
} from '../media-protocol.js';
import { readReadyVideoProxy } from '../proxy-manager.js';
import { PROXY_TRANSIENT_RETRY_MS, WorkbenchHostController } from '../workbench-controller.js';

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
    proxySha256: sha(payload),
    proxySizeBytes: payload.byteLength,
    sourceWidthPx: 1920,
    sourceHeightPx: 1080,
    ticksPerSecond: TICKS_PER_SECOND,
    sourceFrameTicks: [900, 2900, 6900],
  };
  writeFileSync(indexPath, JSON.stringify(index));
  return { proxyPath, indexPath, index };
}

/** 在仅接管 setTimeout/clearTimeout 的假时钟下，借助真实 setImmediate 等待底层异步 FS 哈希回调完成。 */
async function waitWithImmediate(predicate: () => boolean, maxTicks = 500): Promise<void> {
  for (let i = 0; i < maxTicks; i += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 断言非 2xx 媒体协议错误响应返回空正文，并携带统一错误码头、no-store 与 CORS 头，绝不泄露本机路径。 */
async function expectMediaErrorResponse(
  res: Response,
  expectedStatus: number,
  expectedCode: MediaProtocolErrorCode,
  forbiddenSubstrings: readonly string[] = [],
) {
  expect(res.status).toBe(expectedStatus);
  expect(res.headers.get(MEDIA_ERROR_HEADER)).toBe(expectedCode);
  expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  expect(res.headers.get('content-length')).toBe('0');
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('access-control-allow-origin')).toBe('*');
  expect(res.headers.get('access-control-expose-headers')).toBe(MEDIA_ERROR_HEADER);
  const bytes = await res.arrayBuffer();
  expect(bytes.byteLength).toBe(0);
  const headerValues = [...res.headers.values()].join('\n');
  for (const forbidden of forbiddenSubstrings) {
    expect(headerValues).not.toContain(forbidden);
  }
}

it('协议地址只接受 asset/proxy、单个合法 ID 与可选代数查询参数 g，拒绝其余查询串、片段与穿越', () => {
  expect(parseMediaProtocolUrl('linetest-media://asset/video-1')).toEqual({
    kind: 'asset',
    assetId: 'video-1',
  });
  expect(parseMediaProtocolUrl('linetest-media://proxy/clip_02')).toEqual({
    kind: 'proxy',
    assetId: 'clip_02',
  });
  expect(parseMediaProtocolUrl('linetest-media://asset/video-1?g=0')).toEqual({
    kind: 'asset',
    assetId: 'video-1',
  });
  expect(parseMediaProtocolUrl('linetest-media://proxy/clip_02?g=123')).toEqual({
    kind: 'proxy',
    assetId: 'clip_02',
  });
  expect(parseMediaProtocolUrl('linetest-media://asset/video-1?g=123456789012345')).toEqual({
    kind: 'asset',
    assetId: 'video-1',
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
    'linetest-media://asset/video-1?',
    'linetest-media://asset/video-1?g=',
    'linetest-media://asset/video-1?g=abc',
    'linetest-media://asset/video-1?g=-1',
    'linetest-media://asset/video-1?G=1',
    'linetest-media://asset/video-1?g=1&g=2',
    'linetest-media://asset/video-1?x=1',
    'linetest-media://asset/video-1?g=1&x=2',
    'linetest-media://asset/video-1?g=1234567890123456',
    'linetest-media://asset/video-1?path=/etc/passwd',
    'linetest-media://asset/video-1#frag',
    'linetest-media://asset/video-1?g=1#frag',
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
    // 未打开作品前统一拒绝（403 空正文 + 错误码头）
    const beforeOpen = await handle(new Request('linetest-media://asset/vid-1'));
    await expectMediaErrorResponse(beforeOpen, 403, 'forbidden', [root]);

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

    // 起点越界 Range 返回 416 空正文 + 错误码头与 CORS
    const oob = await handle(
      new Request('linetest-media://asset/vid-1?g=7', { headers: { Range: 'bytes=100-200' } }),
    );
    await expectMediaErrorResponse(oob, 416, 'range_not_satisfiable');
    expect(oob.headers.get('content-range')).toBe(`bytes */${sourceText.length}`);
    expect(oob.headers.get('accept-ranges')).toBe('bytes');

    // 已就绪代理流式读取（206，携带代数参数 ?g=12 不影响路由解析）
    const proxyRes = await handle(
      new Request('linetest-media://proxy/vid-1?g=12', { headers: { Range: 'bytes=0-4' } }),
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
      new Request('linetest-media://asset/vid-ext?g=0', { headers: { Range: 'bytes=9-13' } }),
    );
    expect(extRes.status).toBe(206);
    expect(await extRes.text()).toBe('VIDEO');

    // 代理文件磁盘大小被篡改后返回 404 空正文 + 错误码头、不泄露路径并触发自愈重试
    const readyProxyPath = join(
      workDir,
      '.linetest',
      'proxies',
      `${sourceSha.slice(0, 16)}.720p.mp4`,
    );
    writeFileSync(readyProxyPath, proxyText + 'TAMPERED');
    const tamperedProxy = await handle(new Request('linetest-media://proxy/vid-1'));
    await expectMediaErrorResponse(tamperedProxy, 404, 'not_found', [workDir]);

    // 未登记素材 404；非视频素材 403；路径段或查询串非法地址 404；非只读方法 405
    await expectMediaErrorResponse(
      await handle(new Request('linetest-media://asset/unknown')),
      404,
      'not_found',
    );
    await expectMediaErrorResponse(
      await handle(new Request('linetest-media://proxy/unknown')),
      404,
      'not_found',
    );
    await expectMediaErrorResponse(
      await handle(new Request('linetest-media://asset/img-1')),
      403,
      'forbidden',
    );
    await expectMediaErrorResponse(
      await handle(new Request('linetest-media://asset/assets/clip.mp4')),
      404,
      'invalid_url',
    );
    await expectMediaErrorResponse(
      await handle(new Request('linetest-media://asset/vid-1?g=1&x=2')),
      404,
      'invalid_url',
    );
    const postRes = await handle(new Request('linetest-media://asset/vid-1', { method: 'POST' }));
    await expectMediaErrorResponse(postRes, 405, 'method_not_allowed');
    expect(postRes.headers.get('allow')).toBe('GET, HEAD');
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
    await expectMediaErrorResponse(overwrittenRes, 403, 'forbidden');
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
    await expectMediaErrorResponse(symlinkReplaced, 403, 'forbidden');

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

    // 2. 归档素材变成硬链时拒绝（403 空正文 + 错误码头）且不泄露磁盘路径
    await host.dispatch({
      type: 'command',
      command: { type: 'update_asset', asset },
    });
    linkSync(clipPath, join(root, 'hardlink.mp4'));
    const hardlinkRes = await handle(new Request('linetest-media://asset/vid-a'));
    await expectMediaErrorResponse(hardlinkRes, 403, 'forbidden', [root]);
    rmSync(join(root, 'hardlink.mp4'));

    // 3. 归档素材被替换为指向作品外的软链时拒绝（403 空正文 + 错误码头）
    rmSync(clipPath);
    symlinkSync(outside, clipPath);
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
    ensureVideoProxy: async (
      _dir,
      asset,
      _ffmpegPath,
      signal,
      _onVerified,
      verifySourceIdentity,
    ) => {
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
          signal,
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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset: asset1 } });
    // 等待后台代理先进入共享哈希，再并发发起 3 个原件请求，全部共享同一在途哈希 Promise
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
    // 导入预热命中后，代理生成和首次原件读取均未触发 hashFileHandle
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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset: asset2 } });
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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-idx-heal']?.status).toBe('ready'),
    );
    expect(existsSync(proxyFile)).toBe(true);
    expect(existsSync(indexFile)).toBe(true);

    // 删除代理视频（但故意保留旧索引文件），调用 readVideoProxyIndex 应触发自愈：
    // 1. 抛“尚未就绪”错误并广播 failed
    // 2. 自动重试前将残留的索引与代理文件全部删除，真正重新生成（不复用旧文件）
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

    // 第二次删除代理后再读索引：变 failed，但同一作品内不再自动重试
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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });

    // 首次请求哈希 1 次并因不符返回 403（空正文 + forbidden 错误码头）
    const first = await handle(new Request('linetest-media://asset/vid-neg'));
    await expectMediaErrorResponse(first, 403, 'forbidden');
    expect(hashSpy).toHaveBeenCalledTimes(1);

    // 同一身份的后续请求直接命中负缓存返回 403，不再重复整段哈希
    const second = await handle(new Request('linetest-media://asset/vid-neg'));
    await expectMediaErrorResponse(second, 403, 'forbidden');
    expect(hashSpy).toHaveBeenCalledTimes(1);

    // 文件内容/身份恢复为正确原件后，负缓存失效并重新哈希通过（200）
    writeFileSync(clipPath, expectedContent);
    const restored = await handle(new Request('linetest-media://asset/vid-neg'));
    expect(restored.status).toBe(200);
    expect(await restored.text()).toBe(expectedContent);
    expect(hashSpy).toHaveBeenCalledTimes(2);
  } finally {
    await host.close();
  }
});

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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });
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

    // 更新身份后再次请求仍命中缓存，不再重复哈希
    const afterTouchCached = await handle(
      new Request('linetest-media://proxy/vid-hash', { headers: { Range: 'bytes=0-3' } }),
    );
    expect(afterTouchCached.status).toBe(206);
    expect(hashProxySpy).toHaveBeenCalledTimes(2);

    // 3. 往已 ready 的代理头部原地写入 4 KiB 垃圾数据（大小完全不变、mtime/ctime 改变）：
    //    必须识别为损坏，不覆盖身份、删除旧文件并自动重新生成 1 次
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

    // 重新生成后可正常读取 GEN2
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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });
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
    // 先关闭再重开作品以重置代理状态，验证 EACCES 路径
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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-report']?.status).toBe('ready'),
    );

    // 预热会话内哈希缓存
    const warmRes = await handle(new Request('linetest-media://proxy/vid-report'));
    expect(warmRes.status).toBe(200);
    expect(hashProxySpy).toHaveBeenCalledTimes(1);

    // 1. assetId 不属于当前作品或 sourceSha256 不一致 -> 静默忽略，不触发哈希也不改状态
    await host.reportProxyDecodeFailure({ assetId: 'unknown-asset', sourceSha256: sourceSha });
    await host.reportProxyDecodeFailure({ assetId: 'vid-report', sourceSha256: 'b'.repeat(64) });
    expect(hashProxySpy).toHaveBeenCalledTimes(1);
    expect(host.getSnapshot().videoProxies['vid-report']?.status).toBe('ready');

    // 2. 代理被原地同大小改写后收到上报 -> 强制重新哈希发现不一致 -> 走 handleProxyCorruption 删除并重建 1 次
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

    // 3. 新代理文件完好（哈希一致）但 Chromium 仍报解码失败 -> 强制哈希通过后置 failed（原因固定），不删文件也不重建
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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-m1']?.status).toBe('ready'));

    // 场景 1：尚未预热缓存时并发连发 5 次上报 + 2 个普通流请求 -> force 哈希写入在途表，全部复用同一次哈希（总计 1 次）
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
    // 在途普通流请求复用 force 哈希结果，不额外发起哈希；代理最终置为无法解码
    expect([206, 403]).toContain(s1.status);
    expect([206, 403]).toContain(s2.status);
    expect(hashProxySpy).toHaveBeenCalledTimes(1);
    expect(host.getSnapshot().videoProxies['vid-m1']).toEqual({
      status: 'failed',
      sourceSha256: sourceSha,
      reason: '代理无法在预览中解码',
    });

    // 场景 2：重开作品并预热缓存后，force 哈希进行中不清空缓存，普通流请求直接命中缓存不再触发额外哈希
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
    // 普通流请求命中已有缓存，重复上报直接返回，哈希仍停在 3 次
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
        // 模拟旧代 E1 哈希滞后返回不匹配指纹（corrupt）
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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-l1']?.status).toBe('ready'));
    expect(ensureProxySpy).toHaveBeenCalledTimes(1);

    // 1. 请求 R1 持有旧代 E1 进入哈希并挂起
    const req1 = handle(new Request('linetest-media://proxy/vid-l1'));
    await vi.waitFor(() => expect(hashProxySpy).toHaveBeenCalledTimes(1));

    // 2. R1 挂起期间磁盘代理缺失，R2 触发损坏重建生成全新 E2（GEN-2）并进入 ready
    rmSync(proxyFile);
    const req2 = await handle(new Request('linetest-media://proxy/vid-l1'));
    expect(req2.status).toBe(404);
    await vi.waitFor(() => expect(ensureProxySpy).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-l1']?.status).toBe('ready'));

    // 3. 放行旧代 E1 的哈希并让其返回 corrupt：绝不误伤 E2，E2 保持 ready 且可正常读取 GEN-2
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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-l2']?.status).toBe('ready'));

    // 1. 第一次哈希期间文件被 touch 一次（changed），自动重查一次成功，正常返回 206，不重建
    touchTimesRemaining = 1;
    const recoveredOnRetry = await handle(
      new Request('linetest-media://proxy/vid-l2', { headers: { Range: 'bytes=0-3' } }),
    );
    expect(recoveredOnRetry.status).toBe(206);
    expect(await recoveredOnRetry.text()).toBe('L2-P');
    expect(hashProxySpy).toHaveBeenCalledTimes(2);
    expect(ensureProxySpy).toHaveBeenCalledTimes(1);
    expect(host.getSnapshot().videoProxies['vid-l2']?.status).toBe('ready');

    // 2. 连续两次哈希均遇到身份变化（两次 changed）：按暂时性错误处理（403 + failed），不删文件、不重建、不消耗重试额度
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

    // 同一会话内经暂态自动恢复回到 ready 后，真正删除代理文件仍享有完整的 1 次损坏自动重建额度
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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-l2-open']?.status).toBe('ready'),
    );

    // 1. 首次打开抛出“读取期间代理文件身份已变化” -> 重查 ok 后重新打开成功返回 206
    openChangedFailuresRemaining = 1;
    const retriedOk = await handle(
      new Request('linetest-media://proxy/vid-l2-open', { headers: { Range: 'bytes=0-6' } }),
    );
    expect(retriedOk.status).toBe(206);
    expect(await retriedOk.text()).toBe('L2-OPEN');
    expect(host.getSnapshot().videoProxies['vid-l2-open']?.status).toBe('ready');

    // 2. 连续两次打开均抛出身份变化 -> 按暂时性错误处理（403 + failed），不删文件、不重建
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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });
    await vi.waitFor(() => expect(host.getSnapshot().videoProxies['vid-l3']?.status).toBe('ready'));
    expect(ensureProxySpy).toHaveBeenCalledTimes(1);

    // 1. 会话中途将索引替换为缺少 proxySha256 的旧格式 v2 索引（且大小匹配磁盘代理文件）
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

    // 2. 验证升级路径没有消耗损坏自动重试额度：随后真正删除代理文件仍可自动重建 1 次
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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });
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
    await host.dispatch({ type: 'command', command: { type: 'register_asset', asset } });
    await vi.waitFor(() =>
      expect(host.getSnapshot().videoProxies['vid-recover']?.status).toBe('ready'),
    );

    // 启用仅接管 setTimeout/clearTimeout 的假时钟，避免影响底层 FS 异步 I/O
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    // 1. 触发 EMFILE 进入 failed；14,999 ms 时仍为 failed，解除错误后满 15,000 ms 自动复核并恢复 ready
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

    // 2. 再次触发暂时性错误后错误持续不解除：15 s 到期重查一次仍失败保持 failed，后续再推进 45 s 不再继续重试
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

    // 3. 切换或关闭作品时清理待触发定时器：推进时间不再触发旧作品复核哈希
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
