import { constants, lstatSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import type {
  AssetRecord,
  VideoProxyIndex,
  VideoProxyState,
  WorkDocument,
} from '@linetest/contracts';
import { awaitWithAbort } from '../../../infra/abort.js';
import { mediaMime, type FileIdentity } from './asset-ingest.js';
import type { MediaStreamResolution } from './media-protocol.js';
import type { SourceIdentityVerificationResult } from './proxy-manager.js';
import { resolveMediaStream } from './media-stream-resolver.js';
import { clearAllProxyTransientRetryTimers } from './proxy-lifecycle.js';
import {
  readVideoProxyIndex,
  reconcileVideoProxies,
  reportProxyDecodeFailure,
  resetUnavailableProxies,
} from './proxy-reconcile.js';
import {
  PROXY_TRANSIENT_RETRY_MS,
  createMediaSessionState,
  findActiveSessionAsset,
  type MediaSessionState,
  type WorkMediaSessionDeps,
  type WorkMediaSessionOptions,
} from './session-types.js';
import { verifyAssetIdentity } from './source-verification.js';

export {
  PROXY_TRANSIENT_RETRY_MS,
  awaitWithAbort,
  type WorkMediaSessionDeps,
  type WorkMediaSessionOptions,
};

function isValidOpenedExport(
  stat: { isFile: () => boolean; dev: bigint; ino: bigint; size: bigint },
  expected: { dev: bigint; ino: bigint },
  sizeBytes: number,
): boolean {
  return (
    stat.isFile() &&
    stat.dev === expected.dev &&
    stat.ino === expected.ino &&
    Number.isSafeInteger(sizeBytes) &&
    sizeBytes > 0
  );
}

/**
 * 单个打开作品的媒体访问状态：720p 视频代理表、原件与代理的内容指纹身份缓存、在途哈希去重、
 * 暂时性错误延迟复核与坏损自愈，以及供只读媒体协议使用的原件/代理流解析。
 * 生命周期与作品打开期一致：`isActive()` 为假或 `signal` 中止后，所有异步结果都不得再写入状态或广播。
 */
export class WorkMediaSession {
  private readonly state: MediaSessionState;

  constructor(options: WorkMediaSessionOptions) {
    this.state = createMediaSessionState(options);
  }

  /** 标记编辑器当前可能处于试看态；仅进入 review_card(preview) 时置 true，观测到 base 态即归 false。 */
  get mayHavePreview(): boolean {
    return this.state.mayHavePreview;
  }

  set mayHavePreview(value: boolean) {
    this.state.mayHavePreview = value;
  }

  /** 素材后台理解在各计算阶段前让已排队的预览代理先完成；关闭作品时取消等待。 */
  waitForVideoProxies(signal: AbortSignal) {
    return awaitWithAbort(this.state.proxyQueue, signal);
  }

  /** 只输出与当前作品（含试看投影）登记指纹一致的代理状态，供工作台快照使用。 */
  proxyStates(work: WorkDocument | undefined): Record<string, VideoProxyState> {
    if (!work) return {};
    const assetsById = new Map(work.assets.map((asset) => [asset.id, asset]));
    const proxies: Record<string, VideoProxyState> = {};
    for (const [assetId, entry] of this.state.videoProxies) {
      const asset = assetsById.get(assetId);
      if (asset?.kind === 'video' && asset.sha256 === entry.state.sourceSha256) {
        proxies[assetId] = entry.state;
      }
    }
    return proxies;
  }

  reconcileVideoProxies(notify = true, force = false) {
    reconcileVideoProxies(this.state, notify, force);
  }

  verifyAssetIdentity(
    asset: AssetRecord,
    identity: FileIdentity,
    requestSignal?: AbortSignal,
  ): Promise<SourceIdentityVerificationResult> {
    return verifyAssetIdentity(this.state, asset, identity, requestSignal);
  }

  clearAllProxyTransientRetryTimers() {
    clearAllProxyTransientRetryTimers(this.state);
  }

  findActiveAsset(id: string) {
    return findActiveSessionAsset(this.state, id);
  }

  /** 导入已对原件做过流式 SHA-256 且前后 stat 一致时预热身份缓存，避免首播与代理生成重复整段哈希。 */
  rememberVerifiedAsset(assetId: string, sha256: string, identity: FileIdentity) {
    this.state.rejectedAssets.delete(assetId);
    this.state.verifiedAssets.set(assetId, { sha256, ...identity });
  }

  resetUnavailableProxies() {
    resetUnavailableProxies(this.state);
  }

  resolveMediaStream(
    kind: 'asset' | 'proxy',
    id: string,
    signal?: AbortSignal,
  ): Promise<MediaStreamResolution> {
    return resolveMediaStream(this.state, kind, id, signal);
  }

  /** 以只读无跟随方式打开当前作品已完成的导出成片文件，供应用内弹窗按 Range 流式播放。 */
  async resolveExportedStream(filePath: string): Promise<MediaStreamResolution> {
    if (!this.state.isActive()) return { status: 'forbidden' };
    const mimeType = mediaMime(filePath);
    if (!mimeType?.startsWith('video/')) return { status: 'forbidden' };
    const expected = lstatSync(filePath, { bigint: true, throwIfNoEntry: false });
    if (!expected) return { status: 'not_found' };
    if (!expected.isFile()) return { status: 'forbidden' };
    const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
    let handle: FileHandle | undefined;
    try {
      const opened = await open(filePath, flags);
      handle = opened;
      const stat = await opened.stat({ bigint: true });
      const sizeBytes = Number(stat.size);
      if (!this.state.isActive() || !isValidOpenedExport(stat, expected, sizeBytes)) {
        await opened.close().catch(() => {});
        return { status: 'forbidden' };
      }
      const { size, mtimeNs, ctimeNs } = stat;
      return {
        status: 'ok',
        handle: opened,
        mimeType,
        sizeBytes,
        isStillValid: () => this.state.isActive(),
        verifyFileUnchanged: async () => {
          if (!this.state.isActive()) return false;
          try {
            const next = await opened.stat({ bigint: true });
            return (
              next.isFile() &&
              next.size === size &&
              next.mtimeNs === mtimeNs &&
              next.ctimeNs === ctimeNs
            );
          } catch {
            return false;
          }
        },
      };
    } catch {
      await handle?.close().catch(() => {});
      return { status: 'forbidden' };
    }
  }

  readVideoProxyIndex(id: string): Promise<VideoProxyIndex> {
    return readVideoProxyIndex(this.state, id);
  }

  reportProxyDecodeFailure(assetId: string, sourceSha256: string): Promise<void> {
    return reportProxyDecodeFailure(this.state, assetId, sourceSha256);
  }
}
