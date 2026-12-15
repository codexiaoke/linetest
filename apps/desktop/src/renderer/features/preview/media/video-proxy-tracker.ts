import type { ProxyDecodeFailureReport, VideoProxyState } from '@linetest/contracts';
import type { AssetContent } from '../../../shared/state';
import {
  MEDIA_ERR_DECODE,
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  VideoFrameError,
} from './video-frame-utils';

/** 同一视频素材代理连续发生暂时性失败（超时、网络、中止）达到该上限后拉黑，避免每帧反复重建解码器。 */
export const MAX_TRANSIENT_PROXY_FAILURES = 3;
/**
 * 原件解码器加载失败后的重建退避：首次失败后 1 秒内不再新建解码器，之后每次连续失败翻倍，最长 30 秒。
 * 原件永久不可读（外部文件被移走、指纹不符返回 403）且没有可用代理时，避免每帧新建 `<video>` 并重复请求协议。
 */
export const ASSET_RELOAD_BACKOFF_INITIAL_MS = 1_000;
export const ASSET_RELOAD_BACKOFF_MAX_MS = 30_000;

interface BackoffRecord {
  until: number;
  delayMs: number;
  error: unknown;
}

function proxyKey(assetId: string, sha256: string): string {
  return `${assetId}:${sha256}`;
}

function proxyStatusToken(state: VideoProxyState | undefined): string {
  return state ? `${state.status}:${state.sourceSha256}` : 'none';
}

function splitProxyKey(key: string): { assetId: string; sha256: string } | undefined {
  const sep = key.lastIndexOf(':');
  if (sep <= 0) return undefined;
  return { assetId: key.slice(0, sep), sha256: key.slice(sep + 1) };
}

/** 判断错误是否属于 Chromium 明确回报的解码/不支持源永久失败（需要通知主进程复核代理指纹）。 */
export function isDecodePermanentError(error: unknown): boolean {
  return (
    error instanceof VideoFrameError &&
    (error.mediaErrorCode === MEDIA_ERR_DECODE ||
      error.mediaErrorCode === MEDIA_ERR_SRC_NOT_SUPPORTED)
  );
}

/**
 * 追踪每个视频素材的代理降级黑名单、连续暂时性失败次数、已上报的永久解码失败代数与原件重载退避窗口。
 * 与 `<video>` 实例池解耦，使代理解码状态转换逻辑保持独立可维护。
 */
export class VideoProxyTracker {
  /** 记录已被拉黑的“素材 ID + sha256”键；在该组合离开 ready 后再次变为 ready 前不再尝试代理。 */
  private readonly failedProxyKeys = new Set<string>();
  /** 记录同一“素材 ID + sha256”连续暂时性代理失败次数（成功或离开 ready 后归零）。 */
  private readonly transientProxyFailures = new Map<string, number>();
  /** 记忆上次同步时各素材的“状态 + sha256”指纹，用于识别离开 ready 后重新进入 ready 的转换。 */
  private readonly proxyStatuses = new Map<string, string>();
  /** 记忆上次同步时各素材的 ready 代数，用于在主进程快速 failed→ready 批处理时解除拉黑。 */
  private readonly syncedReadyRevisions = new Map<string, number>();
  /** 记录已向主进程上报代理解码永久失败的“素材 ID + sha256”对应的 ready 代数；同一代数只报一次，代数变化后才能再报。 */
  private readonly reportedProxyFailureRevisions = new Map<string, number>();
  /** 记录原件解码器加载失败后的退避窗口（键为“素材 ID + sha256”），成功取帧后清除。 */
  private readonly assetReloadBackoff = new Map<string, BackoffRecord>();
  private hasSyncedProxies = false;
  private latestProxies: Readonly<Record<string, VideoProxyState>> = {};

  constructor(
    /** 退避计时用的单调时钟，测试可注入；只用于 I/O 重试节流，不参与任何画面求值。 */
    private readonly now: () => number,
    /** 代理发生永久解码失败（MEDIA_ERR_DECODE / MEDIA_ERR_SRC_NOT_SUPPORTED）时通知主进程强制复核。 */
    private readonly onProxyDecodeFailure?: (
      report: ProxyDecodeFailureReport,
    ) => void | Promise<void>,
  ) {}

  isBlacklisted(content: AssetContent): boolean {
    return this.failedProxyKeys.has(proxyKey(content.assetId, content.sha256));
  }

  private isProxySnapshotNotReady(assetId: string, sha256: string): boolean {
    if (!this.hasSyncedProxies) return false;
    const state = this.latestProxies[assetId];
    return state?.status !== 'ready' || state.sourceSha256 !== sha256;
  }

  /**
   * 判定代理失败是否属于需要拉黑的永久性错误：
   * 渲染层无法从 <video> 元素读取底层自定义协议的 HTTP 404/403 状态码，
   * 因此仅将 MEDIA_ERR_DECODE、MEDIA_ERR_SRC_NOT_SUPPORTED，或加载失败且快照里状态已不是 ready 判为永久性错误；
   * 超时、MEDIA_ERR_NETWORK、MEDIA_ERR_ABORTED 在快照仍为 ready 时视为暂时性错误，先重建代理重试一次。
   */
  isPermanentProxyFailure(content: AssetContent, error: unknown): boolean {
    if (isDecodePermanentError(error)) return true;
    const snapshotNotReady = this.isProxySnapshotNotReady(content.assetId, content.sha256);
    if (error instanceof VideoFrameError) return error.stage === 'load' && snapshotNotReady;
    return snapshotNotReady;
  }

  clearTransientProxyFailure(content: AssetContent) {
    this.transientProxyFailures.delete(proxyKey(content.assetId, content.sha256));
  }

  /** 记录代理永久性失败并按 ready 代数去重上报主进程。 */
  markPermanentProxyFailure(content: AssetContent, error: unknown, disposed: boolean) {
    const key = proxyKey(content.assetId, content.sha256);
    this.failedProxyKeys.add(key);
    this.transientProxyFailures.delete(key);
    if (isDecodePermanentError(error)) {
      this.reportPermanentProxyDecodeFailure(content, disposed);
    }
  }

  /** 累加暂时性失败计数，达到上限后将代理拉黑。 */
  recordTransientProxyFailure(content: AssetContent) {
    const key = proxyKey(content.assetId, content.sha256);
    const consecutive = (this.transientProxyFailures.get(key) ?? 0) + 1;
    if (consecutive >= MAX_TRANSIENT_PROXY_FAILURES) {
      this.failedProxyKeys.add(key);
      this.transientProxyFailures.delete(key);
      return;
    }
    this.transientProxyFailures.set(key, consecutive);
  }

  private reportPermanentProxyDecodeFailure(content: AssetContent, disposed: boolean) {
    if (disposed || !this.onProxyDecodeFailure) return;
    const key = proxyKey(content.assetId, content.sha256);
    const revision = this.syncedReadyRevisions.get(content.assetId) ?? 0;
    if (this.reportedProxyFailureRevisions.get(key) === revision) return;
    this.reportedProxyFailureRevisions.set(key, revision);
    try {
      void Promise.resolve(
        this.onProxyDecodeFailure({
          assetId: content.assetId,
          sourceSha256: content.sha256,
        }),
      ).catch(() => {});
    } catch {
      // 上报异常不阻断原件回退解码。
    }
  }

  getActiveAssetBackoffError(content: AssetContent): unknown | undefined {
    const backoff = this.assetReloadBackoff.get(proxyKey(content.assetId, content.sha256));
    return backoff && this.now() < backoff.until ? backoff.error : undefined;
  }

  clearAssetBackoff(content: AssetContent) {
    this.assetReloadBackoff.delete(proxyKey(content.assetId, content.sha256));
  }

  recordAssetFailure(content: AssetContent, error: unknown) {
    const key = proxyKey(content.assetId, content.sha256);
    const previous = this.assetReloadBackoff.get(key);
    const delayMs = previous
      ? Math.min(previous.delayMs * 2, ASSET_RELOAD_BACKOFF_MAX_MS)
      : ASSET_RELOAD_BACKOFF_INITIAL_MS;
    this.assetReloadBackoff.set(key, { until: this.now() + delayMs, delayMs, error });
  }

  private reconcileTrackedKey(
    key: string,
    proxies: Readonly<Record<string, VideoProxyState>>,
    readyRevisions?: Readonly<Record<string, number>>,
  ) {
    const parsed = splitProxyKey(key);
    if (!parsed) {
      this.failedProxyKeys.delete(key);
      this.transientProxyFailures.delete(key);
      this.reportedProxyFailureRevisions.delete(key);
      return;
    }
    const state = proxies[parsed.assetId];
    const leftReady = state?.status !== 'ready' || state.sourceSha256 !== parsed.sha256;
    const statusChanged =
      this.proxyStatuses.has(parsed.assetId) &&
      this.proxyStatuses.get(parsed.assetId) !== proxyStatusToken(state);
    const prevRevision = this.syncedReadyRevisions.get(parsed.assetId);
    const nextRevision = readyRevisions?.[parsed.assetId];
    const revisionChanged =
      prevRevision !== undefined && nextRevision !== undefined && nextRevision !== prevRevision;
    const reenteredReady = !leftReady && (statusChanged || revisionChanged);
    if (leftReady || reenteredReady) {
      this.failedProxyKeys.delete(key);
      this.transientProxyFailures.delete(key);
    }
    // 未显式传入 readyRevisions 时，离开 ready 后重新进入 ready 解除同组合已上报去重标记。
    if (nextRevision === undefined && reenteredReady) {
      this.reportedProxyFailureRevisions.delete(key);
    }
  }

  /** 根据最新代理状态快照解除已离开 ready 态或重新进入新 ready 代数的降级/计数标记，使自愈后恢复热切换。 */
  syncProxyStates(
    proxies: Readonly<Record<string, VideoProxyState>>,
    readyRevisions?: Readonly<Record<string, number>>,
  ) {
    this.hasSyncedProxies = true;
    this.latestProxies = proxies;
    const trackedKeys = new Set([
      ...this.failedProxyKeys,
      ...this.transientProxyFailures.keys(),
      ...this.reportedProxyFailureRevisions.keys(),
    ]);
    for (const key of trackedKeys) {
      this.reconcileTrackedKey(key, proxies, readyRevisions);
    }
    const seenAssetIds = new Set([...this.proxyStatuses.keys(), ...Object.keys(proxies)]);
    for (const assetId of seenAssetIds) {
      this.proxyStatuses.set(assetId, proxyStatusToken(proxies[assetId]));
      const rev = readyRevisions?.[assetId];
      if (rev !== undefined) this.syncedReadyRevisions.set(assetId, rev);
    }
  }

  reset() {
    this.failedProxyKeys.clear();
    this.transientProxyFailures.clear();
    this.assetReloadBackoff.clear();
    this.proxyStatuses.clear();
    this.syncedReadyRevisions.clear();
    this.reportedProxyFailureRevisions.clear();
    this.hasSyncedProxies = false;
    this.latestProxies = {};
  }
}
