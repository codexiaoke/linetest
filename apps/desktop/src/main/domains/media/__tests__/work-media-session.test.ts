import { open } from 'node:fs/promises';

import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssetRecordSchema, type AssetRecord, type WorkDocument } from '@linetest/contracts';
import type { WorkEditorReadPort } from '../../../infra/editor-ports.js';
import { basicDomain } from '../../../infra/ports.js';
import { hashFileHandle, toFileIdentity } from '../ingest/asset-ingest.js';
import { createMediaProtocolHandler } from '../ingest/media-protocol.js';
import {
  PROXY_TRANSIENT_RETRY_MS,
  WorkMediaSession,
  type WorkMediaSessionDeps,
} from '../ingest/work-media-session.js';
import {
  createProtocolTestHarness,
  sha,
  waitWithImmediate,
  writeReadyProxy,
} from './media-protocol-test-helpers.js';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open) };
});

const harness = createProtocolTestHarness();
afterEach(() => harness.cleanup());

function createSessionFixture(
  videoBytes: Buffer,
  deps?: WorkMediaSessionDeps,
  options?: { isActive?: () => boolean; ffmpegPath?: () => string | undefined },
) {
  const dir = harness.createTempRoot('lt-media-session-');
  const assetRel = 'assets/clip.mp4';
  const assetPath = join(dir, assetRel);
  mkdirSync(join(dir, 'assets'), { recursive: true });
  writeFileSync(assetPath, videoBytes);
  const asset: AssetRecord = AssetRecordSchema.parse({
    id: 'video-1',
    kind: 'video',
    sha256: sha(videoBytes),
    location: { kind: 'archived', path: assetRel },
    licenseStatus: 'owned',
  });
  const work: WorkDocument = {
    ...basicDomain.create('媒体会话单测', '16:9'),
    assets: [asset],
  };
  const editor: WorkEditorReadPort = {
    repo: { work, directory: dir, requiresReopen: false },
    domain: basicDomain,
    view: () => ({ work, status: 'base' }),
  };
  const abort = new AbortController();
  const broadcasts: number[] = [];
  const session = new WorkMediaSession({
    editor,
    signal: abort.signal,
    isActive: options?.isActive ?? (() => true),
    broadcast: () => broadcasts.push(Date.now()),
    ffmpegPath: options?.ffmpegPath ?? (() => '/fake/ffmpeg'),
    deps,
  });
  return { dir, assetPath, asset, work, abort, broadcasts, session };
}

describe('WorkMediaSession 模块化直接单测', () => {
  it('协调代理、缓存指纹并支持原件与代理 Range 流式读取及索引读取', async () => {
    const assetBytes = Buffer.from('0123456789abcdef-video-source');
    const proxyBytes = Buffer.from('PROXY-BYTES-0123456789');
    const hashSpy = vi.fn(hashFileHandle);
    const proxyHashSpy = vi.fn(hashFileHandle);
    const ensureVideoProxy = vi.fn(async (dir: string, record: AssetRecord) => ({
      status: 'ready' as const,
      reused: false,
      ...writeReadyProxy(dir, record.sha256, proxyBytes),
    }));
    const { dir, work, abort, broadcasts, session } = createSessionFixture(assetBytes, {
      ensureVideoProxy,
      hashFileHandle: hashSpy,
      hashProxyFileHandle: proxyHashSpy,
    });

    session.reconcileVideoProxies();
    await session.waitForVideoProxies(abort.signal);

    expect(ensureVideoProxy).toHaveBeenCalledTimes(1);
    expect(broadcasts.length).toBeGreaterThanOrEqual(1);
    expect(session.proxyStates(work)['video-1']).toMatchObject({
      status: 'ready',
      sourceSha256: work.assets[0]?.sha256,
      frameCount: 3,
    });
    expect((await session.readVideoProxyIndex('video-1')).sourceFrameTicks).toEqual([
      900, 2900, 6900,
    ]);

    const handler = createMediaProtocolHandler(async (kind, id, signal) =>
      kind === 'guide' || kind === 'export'
        ? { status: 'not_found' }
        : session.resolveMediaStream(kind, id, signal),
    );
    const assetRes = await handler(
      new Request('linetest-media://asset/video-1', { headers: { Range: 'bytes=0-9' } }),
    );
    expect(assetRes.status).toBe(206);
    expect(await assetRes.text()).toBe('0123456789');
    expect(hashSpy).toHaveBeenCalledTimes(1);

    const first = await handler(
      new Request('linetest-media://proxy/video-1', { headers: { Range: 'bytes=0-4' } }),
    );
    expect(first.status).toBe(206);
    expect(await first.text()).toBe('PROXY');
    const second = await handler(
      new Request('linetest-media://proxy/video-1', { headers: { Range: 'bytes=6-10' } }),
    );
    expect(second.status).toBe(206);
    expect(await second.text()).toBe('BYTES');

    // 导出成片流支持 Range 206，拒绝非视频或缺失文件
    const exportedFile = join(dir, 'exports-demo.mp4');
    writeFileSync(exportedFile, '0123456789EXPORT');
    const txtFile = join(dir, 'notes.txt');
    writeFileSync(txtFile, 'plain text');
    const exportHandler = createMediaProtocolHandler((kind, id) =>
      kind === 'export' && id === 'job-1'
        ? session.resolveExportedStream(exportedFile)
        : kind === 'export' && id === 'job-txt'
          ? session.resolveExportedStream(txtFile)
          : kind === 'export' && id === 'job-missing'
            ? session.resolveExportedStream(join(dir, 'missing.mp4'))
            : Promise.resolve({ status: 'not_found' as const }),
    );
    const expRes = await exportHandler(
      new Request('linetest-media://export/job-1', { headers: { Range: 'bytes=10-15' } }),
    );
    expect(expRes.status).toBe(206);
    expect(await expRes.text()).toBe('EXPORT');
    expect((await exportHandler(new Request('linetest-media://export/job-txt'))).status).toBe(403);
    expect((await exportHandler(new Request('linetest-media://export/job-missing'))).status).toBe(
      404,
    );
    // 第二次命中物理身份缓存，不重复哈希代理文件。
    expect(proxyHashSpy).toHaveBeenCalledTimes(1);
  });

  it('verifyAssetIdentity 缓存已核验身份、去重并发哈希并负缓存篡改文件', async () => {
    const assetBytes = Buffer.from('original-video-payload-1234');
    let releaseHash!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseHash = resolve;
    });
    const hashSpy = vi.fn(
      async (fh: Parameters<typeof hashFileHandle>[0], signal?: AbortSignal) => {
        await gate;
        return hashFileHandle(fh, signal);
      },
    );
    const { assetPath, asset, session } = createSessionFixture(assetBytes, {
      hashFileHandle: hashSpy,
    });
    const identity = toFileIdentity(statSync(assetPath, { bigint: true }));

    const callerAbort = new AbortController();
    const p1 = session.verifyAssetIdentity(asset, identity, callerAbort.signal);
    const p2 = session.verifyAssetIdentity(asset, identity);
    callerAbort.abort();
    releaseHash();
    await expect(p1).rejects.toMatchObject({ name: 'AbortError' });
    expect(await p2).toBe('verified');
    expect(hashSpy).toHaveBeenCalledTimes(1);
    expect(await session.verifyAssetIdentity(asset, identity)).toBe('verified');
    expect(hashSpy).toHaveBeenCalledTimes(1);

    writeFileSync(assetPath, Buffer.from('TAMPERED-video-payload-9999'));
    const tamperedId = toFileIdentity(statSync(assetPath, { bigint: true }));
    expect(await session.verifyAssetIdentity(asset, tamperedId)).toBe('mismatch');
    expect(hashSpy).toHaveBeenCalledTimes(2);
    expect(await session.verifyAssetIdentity(asset, tamperedId)).toBe('mismatch');
    expect(hashSpy).toHaveBeenCalledTimes(2);

    session.rememberVerifiedAsset(asset.id, asset.sha256, tamperedId);
    expect(await session.verifyAssetIdentity(asset, tamperedId)).toBe('verified');
    expect(hashSpy).toHaveBeenCalledTimes(2);
  });

  it('代理损坏时触发单次自愈，reportProxyDecodeFailure 按指纹决定是否重建', async () => {
    const assetBytes = Buffer.from('source-video-for-decode-failure');
    const goodProxy = Buffer.from('GOOD-PROXY-STREAM-001');
    const rebuiltProxy = Buffer.from('GOOD-PROXY-STREAM-002');
    let buildCount = 0;
    const ensureVideoProxy = vi.fn(async (dir: string, record: AssetRecord) => {
      buildCount += 1;
      return {
        status: 'ready' as const,
        reused: false,
        ...writeReadyProxy(dir, record.sha256, buildCount === 1 ? goodProxy : rebuiltProxy),
      };
    });
    const { dir, asset, work, abort, session } = createSessionFixture(assetBytes, {
      ensureVideoProxy,
    });

    session.reconcileVideoProxies();
    await session.waitForVideoProxies(abort.signal);
    expect(buildCount).toBe(1);

    const proxyPath = join(dir, '.linetest', 'proxies', `${asset.sha256.slice(0, 16)}.720p.mp4`);
    writeFileSync(proxyPath, Buffer.from('CORRUPTED-STREAM-XXXX'));
    await session.reportProxyDecodeFailure(asset.id, asset.sha256);
    await session.waitForVideoProxies(abort.signal);
    expect(session.proxyStates(work)[asset.id]).toMatchObject({ status: 'ready' });
    expect(buildCount).toBe(2);

    // 哈希一致但解码失败：置为 failed 且不重建。
    await session.reportProxyDecodeFailure(asset.id, asset.sha256);
    await session.waitForVideoProxies(abort.signal);
    expect(buildCount).toBe(2);
    expect(session.proxyStates(work)[asset.id]?.status).toBe('failed');
  });

  it('暂时性权限错误保留代理文件并在延迟窗口后自动复核恢复，非活跃会话与重置行为正确', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const assetBytes = Buffer.from('source-video-transient');
    const proxyBytes = Buffer.from('TRANSIENT-PROXY-BYTES');
    const ensureVideoProxy = vi.fn(async (dir: string, record: AssetRecord) => ({
      status: 'ready' as const,
      reused: false,
      ...writeReadyProxy(dir, record.sha256, proxyBytes),
    }));
    const { dir, asset, work, abort, session } = createSessionFixture(assetBytes, {
      ensureVideoProxy,
    });

    session.reconcileVideoProxies();
    await session.waitForVideoProxies(abort.signal);

    const proxyPath = join(dir, '.linetest', 'proxies', `${asset.sha256.slice(0, 16)}.720p.mp4`);
    expect(statSync(proxyPath).isFile()).toBe(true);
    // Windows 的 chmod 不会禁止读取，直接让首次打开代理文件返回真实系统错误码。
    vi.mocked(open).mockRejectedValueOnce(
      Object.assign(new Error('permission denied'), { code: 'EACCES' }),
    );
    try {
      const blocked = await session.resolveMediaStream('proxy', asset.id);
      expect(blocked.status).toBe('forbidden');
      expect(session.proxyStates(work)[asset.id]?.status).toBe('failed');
      vi.advanceTimersByTime(PROXY_TRANSIENT_RETRY_MS + 50);
      await waitWithImmediate(() => session.proxyStates(work)[asset.id]?.status === 'ready');
      expect(session.proxyStates(work)[asset.id]?.status).toBe('ready');
      expect(ensureVideoProxy).toHaveBeenCalledTimes(1);
    } finally {
      session.clearAllProxyTransientRetryTimers();
    }

    const inactive = createSessionFixture(assetBytes, undefined, { isActive: () => false });
    inactive.session.reconcileVideoProxies();
    expect(inactive.session.proxyStates(inactive.work)).toEqual({});
    expect(inactive.broadcasts).toHaveLength(0);
  });
});
