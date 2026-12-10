import { createHash } from 'node:crypto';
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { AssetRecordSchema, TICKS_PER_SECOND, type VideoProxyIndex } from '@linetest/contracts';
import { AppConfigStore } from '../config-store.js';
import {
  createMediaProtocolHandler,
  parseByteRange,
  parseMediaProtocolUrl,
} from '../media-protocol.js';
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

it('Range 解析覆盖整段、部分、后缀与越界拦截', () => {
  expect(parseByteRange('bytes=0-3', 10)).toEqual({ start: 0, end: 3 });
  expect(parseByteRange('bytes=4-', 10)).toEqual({ start: 4, end: 9 });
  expect(parseByteRange('bytes=-4', 10)).toEqual({ start: 6, end: 9 });
  expect(parseByteRange('bytes=-99', 10)).toEqual({ start: 0, end: 9 });
  expect(parseByteRange('bytes=5-99', 10)).toEqual({ start: 5, end: 9 });
  for (const invalid of [
    'bytes=10-12',
    'bytes=5-3',
    'bytes=-0',
    'bytes=-',
    'bytes=0-1,2-3',
    'items=0-3',
  ]) {
    expect(parseByteRange(invalid, 10)).toBeUndefined();
  }
  expect(parseByteRange('bytes=0-0', 0)).toBeUndefined();
});

it('按 Range 流式读取归档视频与已就绪代理，处理越界与非法地址且不泄露路径', async () => {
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
  const handle = createMediaProtocolHandler((kind, assetId) =>
    host.resolveMediaStream(kind, assetId),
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

    // 重开作品以触发打开补生成代理并就绪
    await host.dispatch({ type: 'close_work' });
    await host.dispatch({ type: 'open_work', directory: workDir });
    await new Promise((resolve) => setTimeout(resolve, 30));

    // 整段读取（200）
    const full = await handle(new Request('linetest-media://asset/vid-1'));
    expect(full.status).toBe(200);
    expect(full.headers.get('content-type')).toBe('video/mp4');
    expect(full.headers.get('accept-ranges')).toBe('bytes');
    expect(full.headers.get('content-length')).toBe(String(sourceText.length));
    expect(await full.text()).toBe(sourceText);

    // 部分 Range 读取（206）
    const partial = await handle(
      new Request('linetest-media://asset/vid-1', { headers: { Range: 'bytes=2-7' } }),
    );
    expect(partial.status).toBe(206);
    expect(partial.headers.get('content-range')).toBe(`bytes 2-7/${sourceText.length}`);
    expect(partial.headers.get('content-length')).toBe('6');
    expect(partial.headers.get('accept-ranges')).toBe('bytes');
    expect(await partial.text()).toBe('234567');

    // 后缀 Range + HEAD
    const suffix = await handle(
      new Request('linetest-media://asset/vid-1', {
        method: 'HEAD',
        headers: { Range: 'bytes=-4' },
      }),
    );
    expect(suffix.status).toBe(206);
    expect(suffix.headers.get('content-range')).toBe('bytes 12-15/16');
    expect(suffix.headers.get('content-length')).toBe('4');
    expect(await suffix.text()).toBe('');

    // 越界 Range 返回 416
    const oob = await handle(
      new Request('linetest-media://asset/vid-1', { headers: { Range: 'bytes=100-200' } }),
    );
    expect(oob.status).toBe(416);
    expect(oob.headers.get('content-range')).toBe(`bytes */${sourceText.length}`);

    // 已就绪代理流式读取（206）
    const proxyRes = await handle(
      new Request('linetest-media://proxy/vid-1', { headers: { Range: 'bytes=0-4' } }),
    );
    expect(proxyRes.status).toBe(206);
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

    // 代理文件磁盘大小被篡改后拒绝（403）且不泄露磁盘路径
    const readyProxyPath = join(
      workDir,
      '.linetest',
      'proxies',
      `${sourceSha.slice(0, 16)}.720p.mp4`,
    );
    writeFileSync(readyProxyPath, proxyText + 'TAMPERED');
    const tamperedProxy = await handle(new Request('linetest-media://proxy/vid-1'));
    expect(tamperedProxy.status).toBe(403);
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
  const handle = createMediaProtocolHandler((kind, assetId) =>
    host.resolveMediaStream(kind, assetId),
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
