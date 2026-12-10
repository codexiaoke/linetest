import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ProxyDecodeFailureReport, VideoProxyState } from '@linetest/contracts';
import type {
  EvaluatedFrame,
  MediaFrameImages,
  MediaSource,
  ProjectedWork,
} from '@linetest/scene-runtime';
import {
  AssetReaderContext,
  useVideoProxies,
  type AssetContent,
  type VideoProxySource,
} from '../../shared/state';
import {
  MEDIA_ERR_DECODE,
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  VideoFrameError,
  VideoFrames,
  type VideoFramesOptions,
} from './video-frames';

/** 同一视频素材代理连续发生暂时性失败（超时、网络、中止）达到该上限后拉黑，避免每帧反复重建解码器。 */
export const MAX_TRANSIENT_PROXY_FAILURES = 3;
/**
 * 原件解码器加载失败后的重建退避：首次失败后 1 秒内不再新建解码器，之后每次连续失败翻倍，最长 30 秒。
 * 原件永久不可读（外部文件被移走、指纹不符返回 403）且没有可用代理时，避免每帧新建 `<video>` 并重复请求协议。
 */
export const ASSET_RELOAD_BACKOFF_INITIAL_MS = 1_000;
export const ASSET_RELOAD_BACKOFF_MAX_MS = 30_000;

interface FrameImages {
  pending: boolean;
  frames: MediaFrameImages;
  sizes: Record<string, MediaSource>;
}
interface VideoDecoderEntry {
  decoder: VideoFrames;
  mode: 'asset' | 'proxy';
}
const EMPTY: FrameImages = { pending: false, frames: {}, sizes: {} };

const PENDING = { ...EMPTY, pending: true };

/**
 * 管理当前活跃视频解码器集合：支持按需创建原件流式解码器、在代理就绪时销毁旧解码器并无缝切换至代理、
 * 在代理解码失败时销毁并静默回退原件解码器，以及在图层离开当前帧或组件卸载时确定性释放所有解码器。
 */
export class VideoDecoderPool {
  /**
   * 渲染进程内单调递增的媒体加载代数计数器（跨作品切换、关闭重开与多解码器池持续递增，绝不归零）。
   * Chromium `<video>` 媒体缓存无视 `Cache-Control: no-store`，会按完整 URL 复用正向数据与 403/404 负向状态，
   * 每创建一个新解码器（原件或代理）都分配新的 `?g=<generation>` 以彻底绕过旧缓存。
   */
  private static nextGeneration = 0;

  private readonly entries = new Map<AssetContent, VideoDecoderEntry>();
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
  private readonly assetReloadBackoff = new Map<
    string,
    { until: number; delayMs: number; error: unknown }
  >();
  /** 记录每个解码器实例的模式，用于在加载失败时只对原件解码器施加退避。 */
  private readonly decoderModes = new WeakMap<VideoFrames, 'asset' | 'proxy'>();
  private hasSyncedProxies = false;
  private latestProxies: Readonly<Record<string, VideoProxyState>> = {};
  private disposed = false;

  constructor(
    private readonly createDecoder: (
      content: AssetContent,
      options?: VideoFramesOptions,
    ) => VideoFrames = (content, options) => new VideoFrames(content, options),
    /** 退避计时用的单调时钟，测试可注入；只用于 I/O 重试节流，不参与任何画面求值。 */
    private readonly now: () => number = () => performance.now(),
    /** 代理发生永久解码失败（MEDIA_ERR_DECODE / MEDIA_ERR_SRC_NOT_SUPPORTED）时通知主进程强制复核。 */
    private readonly onProxyDecodeFailure?: (
      report: ProxyDecodeFailureReport,
    ) => void | Promise<void>,
  ) {}

  private static allocateGeneration(): number {
    return VideoDecoderPool.nextGeneration++;
  }

  private trackDecoder(decoder: VideoFrames, mode: 'asset' | 'proxy') {
    this.decoderModes.set(decoder, mode);
    return decoder;
  }

  private static proxyKey(assetId: string, sha256: string) {
    return `${assetId}:${sha256}`;
  }

  private static proxyStatusToken(state: VideoProxyState | undefined): string {
    return state ? `${state.status}:${state.sourceSha256}` : 'none';
  }

  /** 判断当前已同步快照中该素材代理是否已不再处于 ready 态。 */
  private isProxySnapshotNotReady(assetId: string, sha256: string): boolean {
    if (!this.hasSyncedProxies) return false;
    const state = this.latestProxies[assetId];
    return state?.status !== 'ready' || state.sourceSha256 !== sha256;
  }

  /** 判断错误是否属于 Chromium 明确回报的解码/不支持源永久失败（需要通知主进程复核代理指纹）。 */
  private static isDecodePermanentError(error: unknown): boolean {
    return (
      error instanceof VideoFrameError &&
      (error.mediaErrorCode === MEDIA_ERR_DECODE ||
        error.mediaErrorCode === MEDIA_ERR_SRC_NOT_SUPPORTED)
    );
  }

  /**
   * 仅向主进程发送结构化上报命令，不在渲染进程自建代理状态机；
   * 同一“素材 ID + sha256 + ready 代数”只上报一次，ready 代数递增后才允许再次上报。
   */
  private reportPermanentProxyDecodeFailure(content: AssetContent) {
    if (this.disposed || !this.onProxyDecodeFailure) return;
    const key = VideoDecoderPool.proxyKey(content.assetId, content.sha256);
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

  /**
   * 判定代理失败是否属于需要拉黑的永久性错误：
   * 渲染层无法从 <video> 元素读取底层自定义协议的 HTTP 404/403 状态码，
   * 因此仅将 MEDIA_ERR_DECODE、MEDIA_ERR_SRC_NOT_SUPPORTED，或加载失败且快照里状态已不是 ready 判为永久性错误；
   * 超时、MEDIA_ERR_NETWORK、MEDIA_ERR_ABORTED 在快照仍为 ready 时视为暂时性错误，先重建代理重试一次。
   */
  private isPermanentProxyFailure(content: AssetContent, error: unknown): boolean {
    const snapshotNotReady = this.isProxySnapshotNotReady(content.assetId, content.sha256);
    if (VideoDecoderPool.isDecodePermanentError(error)) {
      return true;
    }
    if (error instanceof VideoFrameError) {
      if (error.stage === 'load' && snapshotNotReady) {
        return true;
      }
      return false;
    }
    return snapshotNotReady;
  }

  /** 销毁并移除指定解码器（仅当池中当前槽位仍指向该实例时删除）。 */
  private evictDecoder(content: AssetContent, decoder: VideoFrames) {
    decoder.dispose();
    if (this.entries.get(content)?.decoder === decoder) {
      this.entries.delete(content);
    }
  }

  /**
   * 执行单帧读取：
   * - 解码器进入终止失败态（首次加载失败/超时，或 `loadeddata` 之后触发 `<video>` 的 `error` 事件）时立即驱逐销毁；
   *   原件模式施加 1 s → 30 s 翻倍退避，代理模式交由 `decodeFrame` 按错误码区分永久/暂时策略；
   * - seek 超时（10 秒）后解码器管线已不可信，同样立即驱逐销毁以释放 Range 连接；
   *   对原件 seek 超时不施加退避：单次超时本身已耗时 10 秒不会引发高频风暴，允许切帧时立刻用新代数重建恢复。
   */
  private async runDecoderFrame(
    content: AssetContent,
    decoder: VideoFrames,
    seconds: number,
    signal: AbortSignal,
  ) {
    const backoffKey = VideoDecoderPool.proxyKey(content.assetId, content.sha256);
    const isAsset = this.decoderModes.get(decoder) === 'asset';
    try {
      const frame = await decoder.frame(seconds, signal);
      if (isAsset) this.assetReloadBackoff.delete(backoffKey);
      return frame;
    } catch (error) {
      const isSeekTimeout =
        error instanceof VideoFrameError && error.kind === 'timeout' && error.stage === 'seek';
      if (decoder.isFailed) {
        this.evictDecoder(content, decoder);
        if (isAsset && !signal.aborted && !this.disposed) {
          const previous = this.assetReloadBackoff.get(backoffKey);
          const delayMs = previous
            ? Math.min(previous.delayMs * 2, ASSET_RELOAD_BACKOFF_MAX_MS)
            : ASSET_RELOAD_BACKOFF_INITIAL_MS;
          this.assetReloadBackoff.set(backoffKey, { until: this.now() + delayMs, delayMs, error });
        }
      } else if (isSeekTimeout) {
        this.evictDecoder(content, decoder);
      }
      throw error;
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
      const sep = key.lastIndexOf(':');
      if (sep <= 0) {
        this.failedProxyKeys.delete(key);
        this.transientProxyFailures.delete(key);
        this.reportedProxyFailureRevisions.delete(key);
        continue;
      }
      const assetId = key.slice(0, sep);
      const sha256 = key.slice(sep + 1);
      const state = proxies[assetId];
      const prevStatus = this.proxyStatuses.get(assetId);
      const nextStatus = VideoDecoderPool.proxyStatusToken(state);
      const prevRevision = this.syncedReadyRevisions.get(assetId);
      const nextRevision = readyRevisions?.[assetId];
      const leftReady = state?.status !== 'ready' || state.sourceSha256 !== sha256;
      const reenteredReady =
        !leftReady &&
        ((prevStatus !== undefined && prevStatus !== nextStatus) ||
          (prevRevision !== undefined &&
            nextRevision !== undefined &&
            nextRevision !== prevRevision));
      if (leftReady || reenteredReady) {
        this.failedProxyKeys.delete(key);
        this.transientProxyFailures.delete(key);
      }
      // 未显式传入 readyRevisions 时，离开 ready 后重新进入 ready 解除同组合已上报去重标记。
      if (nextRevision === undefined && reenteredReady) {
        this.reportedProxyFailureRevisions.delete(key);
      }
    }
    const seenAssetIds = new Set([...this.proxyStatuses.keys(), ...Object.keys(proxies)]);
    for (const assetId of seenAssetIds) {
      const state = proxies[assetId];
      this.proxyStatuses.set(assetId, VideoDecoderPool.proxyStatusToken(state));
      const rev = readyRevisions?.[assetId];
      if (rev !== undefined) {
        this.syncedReadyRevisions.set(assetId, rev);
      }
    }
  }

  /** 清理已不在活跃请求集合中的旧视频解码器。 */
  retain(activeContents: ReadonlySet<AssetContent>) {
    for (const [content, entry] of this.entries) {
      if (!activeContents.has(content)) {
        entry.decoder.dispose();
        this.entries.delete(content);
      }
    }
  }

  /** 按当前代理状态取得或升级视频解码器；代理刚就绪时先销毁原件解码器再换用代理。 */
  async resolve(
    content: AssetContent,
    mode: 'asset' | 'proxy',
    readIndex: VideoProxySource['readIndex'],
    signal: AbortSignal,
  ): Promise<VideoFrames> {
    const key = VideoDecoderPool.proxyKey(content.assetId, content.sha256);
    const effectiveMode: 'asset' | 'proxy' =
      mode === 'proxy' && !this.failedProxyKeys.has(key) ? 'proxy' : 'asset';
    let entry = this.entries.get(content);
    if (entry?.decoder.isFailed) {
      entry.decoder.dispose();
      this.entries.delete(content);
      entry = undefined;
    }
    if (effectiveMode === 'asset' && entry?.mode === 'proxy') {
      entry.decoder.dispose();
      this.entries.delete(content);
      entry = undefined;
    }
    if (effectiveMode === 'proxy' && entry?.mode !== 'proxy' && readIndex) {
      try {
        const index = await readIndex(content.assetId, content.sha256);
        signal.throwIfAborted();
        if (this.disposed) throw new Error('预览已卸载');
        if (index.sourceSha256 === content.sha256) {
          const latest = this.entries.get(content);
          if (latest?.mode === 'proxy' && !latest.decoder.isFailed) {
            entry = latest;
          } else {
            // 代理在会话中途就绪时销毁旧的原件解码器，避免继续占用流式连接与解码资源。
            latest?.decoder.dispose();
            entry = {
              decoder: this.trackDecoder(
                this.createDecoder(content, {
                  proxyIndex: index,
                  generation: VideoDecoderPool.allocateGeneration(),
                }),
                'proxy',
              ),
              mode: 'proxy',
            };
            this.entries.set(content, entry);
          }
        }
      } catch (error) {
        if (signal.aborted || this.disposed) throw error;
        // 代理索引暂不可用时静默回退原件流式解码，不打扰用户。
      }
    }
    if (!entry) {
      signal.throwIfAborted();
      if (this.disposed) throw new Error('预览已卸载');
      // 原件上次加载失败仍在退避窗口内时直接复用上次的错误，不新建解码器、不再发协议请求。
      const backoff = this.assetReloadBackoff.get(key);
      if (backoff && this.now() < backoff.until) throw backoff.error;
      entry = {
        decoder: this.trackDecoder(
          this.createDecoder(content, { generation: VideoDecoderPool.allocateGeneration() }),
          'asset',
        ),
        mode: 'asset',
      };
      this.entries.set(content, entry);
    }
    return entry.decoder;
  }

  /**
   * 为指定视频素材抽取给定秒数的帧：
   * - 原件或代理初始加载失败时，必然把损坏解码器从池中移除，下次请求重建；
   * - 代理遇永久性错误（DECODE / SRC_NOT_SUPPORTED / 快照已非 ready 时的加载失败）立即拉黑并回退原件；
   * - 代理遇暂时性错误（超时 / NETWORK / ABORTED）先销毁并用新的代理解码器重试一次，仍失败才本次回退原件，
   *   连续暂时性失败达上限（MAX_TRANSIENT_PROXY_FAILURES）后拉黑。
   */
  async decodeFrame(
    content: AssetContent,
    mode: 'asset' | 'proxy',
    seconds: number,
    readIndex: VideoProxySource['readIndex'],
    signal: AbortSignal,
  ) {
    const key = VideoDecoderPool.proxyKey(content.assetId, content.sha256);
    const decoder = await this.resolve(content, mode, readIndex, signal);
    const currentEntry = this.entries.get(content);
    const usedProxy = currentEntry?.decoder === decoder && currentEntry.mode === 'proxy';
    try {
      const frame = await this.runDecoderFrame(content, decoder, seconds, signal);
      if (usedProxy) this.transientProxyFailures.delete(key);
      return frame;
    } catch (error) {
      if (!usedProxy || signal.aborted || this.disposed) throw error;
      this.evictDecoder(content, decoder);
      if (this.isPermanentProxyFailure(content, error)) {
        this.failedProxyKeys.add(key);
        this.transientProxyFailures.delete(key);
        if (VideoDecoderPool.isDecodePermanentError(error)) {
          this.reportPermanentProxyDecodeFailure(content);
        }
        const fallback = await this.resolve(content, 'asset', undefined, signal);
        return this.runDecoderFrame(content, fallback, seconds, signal);
      }
      // 暂时性错误：销毁旧代理解码器后立即用新的代理解码器重试一次。
      const retryDecoder = await this.resolve(content, 'proxy', readIndex, signal);
      const retryEntry = this.entries.get(content);
      const retryUsedProxy = retryEntry?.decoder === retryDecoder && retryEntry.mode === 'proxy';
      if (!retryUsedProxy) {
        return this.runDecoderFrame(content, retryDecoder, seconds, signal);
      }
      try {
        const retried = await this.runDecoderFrame(content, retryDecoder, seconds, signal);
        this.transientProxyFailures.delete(key);
        return retried;
      } catch (retryError) {
        if (signal.aborted || this.disposed) throw retryError;
        this.evictDecoder(content, retryDecoder);
        if (this.isPermanentProxyFailure(content, retryError)) {
          this.failedProxyKeys.add(key);
          this.transientProxyFailures.delete(key);
          if (VideoDecoderPool.isDecodePermanentError(retryError)) {
            this.reportPermanentProxyDecodeFailure(content);
          }
        } else {
          const consecutive = (this.transientProxyFailures.get(key) ?? 0) + 1;
          if (consecutive >= MAX_TRANSIENT_PROXY_FAILURES) {
            this.failedProxyKeys.add(key);
            this.transientProxyFailures.delete(key);
          } else {
            this.transientProxyFailures.set(key, consecutive);
          }
        }
        const fallback = await this.resolve(content, 'asset', undefined, signal);
        return this.runDecoderFrame(content, fallback, seconds, signal);
      }
    }
  }

  /** 组件卸载时释放全部活跃解码器，后续迟到异步回调不会再登记新实例。 */
  disposeAll() {
    this.disposed = true;
    for (const entry of this.entries.values()) entry.decoder.dispose();
    this.entries.clear();
    this.failedProxyKeys.clear();
    this.transientProxyFailures.clear();
    this.assetReloadBackoff.clear();
    this.proxyStatuses.clear();
    this.syncedReadyRevisions.clear();
    this.reportedProxyFailureRevisions.clear();
    this.hasSyncedProxies = false;
    this.latestProxies = {};
  }

  /** 重新激活（供 React StrictMode 二次挂载复用同一状态实例）。 */
  activate() {
    this.disposed = false;
  }
}

/** 单次媒体取帧请求项。 */
export interface MediaFrameRequest {
  readonly asset: ProjectedWork['assets'][number];
  readonly frame: number;
  readonly mode: 'asset' | 'proxy';
  readonly content: AssetContent;
}

/**
 * 执行一批当前帧的媒体取图请求；视频走解码器池（含代理失败自动回退原件），
 * 仅在非中止且最终仍失败（如原件本身解码失败）时回调 report。
 */
export async function loadMediaFrameBatch(
  requests: readonly MediaFrameRequest[],
  pool: VideoDecoderPool,
  fps: { readonly numerator: number; readonly denominator: number },
  readIndex: VideoProxySource['readIndex'],
  signal: AbortSignal,
  report: (e: unknown) => void,
): Promise<FrameImages> {
  const frames: Record<string, Record<number, string>> = Object.create(null);
  const sizes: Record<string, MediaSource> = Object.create(null);
  async function load({ asset, frame, mode, content }: MediaFrameRequest) {
    const { image, widthPx, heightPx } =
      asset.kind === 'video'
        ? await pool.decodeFrame(
            content,
            mode,
            (frame * fps.denominator) / fps.numerator,
            readIndex,
            signal,
          )
        : await content.image();
    (frames[asset.id] ??= {})[frame] = image;
    sizes[asset.id] = { widthPx, heightPx };
  }
  await Promise.all(
    requests.map((r) =>
      load(r).catch((e) => {
        if (!signal.aborted) report(e);
      }),
    ),
  );
  return { pending: false, frames, sizes };
}

/**
 * 只为当前求值帧的真实图层取图。相同帧请求共用结果，跳转或切换候选时丢弃旧应答。
 * 视频图层默认走流式协议；当后台 720p 代理变为就绪时自动丢弃原件解码器并切换为代理解码器，回报原件尺寸。
 */
export function useMediaFrames(
  work: ProjectedWork,
  evaluated: EvaluatedFrame | undefined,
  report: (e: unknown) => void,
) {
  const cache = useContext(AssetReaderContext);
  const proxySource = useVideoProxies();
  const [pool] = useState(
    () =>
      new VideoDecoderPool(undefined, undefined, (failure) => {
        const reporter =
          typeof window !== 'undefined' ? window.linetest?.reportProxyDecodeFailure : undefined;
        return reporter?.(failure);
      }),
  );
  const poolRef = useRef(pool);
  poolRef.current = pool;
  const signature = JSON.stringify(
    evaluated?.layers.flatMap(({ media }) => {
      if (!media) return [];
      const asset = work.assets.find((a) => a.id === media.assetId);
      const proxy = proxySource.proxies[media.assetId];
      const mode =
        asset?.kind === 'video' &&
        proxy?.status === 'ready' &&
        proxy.sourceSha256 === asset.sha256 &&
        Boolean(proxySource.readIndex)
          ? 'proxy'
          : 'asset';
      const readyRev = mode === 'proxy' ? (proxySource.readyRevisions?.[media.assetId] ?? 0) : 0;
      return [[media.assetId, media.sourceFrame, mode, readyRev]];
    }) ?? [],
  );
  const requests = useMemo<MediaFrameRequest[]>(() => {
    const tuples: [string, number, 'asset' | 'proxy', number][] = JSON.parse(signature);
    return tuples.flatMap(([id, frame, mode]) => {
      const asset = work.assets.find((a) => a.id === id);
      return asset && cache && (asset.kind === 'image' || asset.kind === 'video')
        ? [{ asset, frame, mode, content: cache.get(asset) }]
        : [];
    });
  }, [signature, work.assets, cache]);
  const [result, setResult] = useState<{ requests: typeof requests; images: FrameImages }>();
  const { numerator, denominator } = work.fps;
  useEffect(() => {
    const currentPool = poolRef.current;
    currentPool.activate();
    return () => currentPool.disposeAll();
  }, []);
  useEffect(() => {
    poolRef.current.syncProxyStates(proxySource.proxies, proxySource.readyRevisions);
  }, [proxySource.proxies, proxySource.readyRevisions]);
  useEffect(() => {
    const currentPool = poolRef.current;
    currentPool.retain(new Set(requests.map((r) => r.content)));
    if (!requests.length) {
      setResult(undefined);
      return;
    }
    const task = new AbortController();
    void loadMediaFrameBatch(
      requests,
      currentPool,
      { numerator, denominator },
      proxySource.readIndex,
      task.signal,
      report,
    ).then((images) => {
      if (!task.signal.aborted) setResult({ requests, images });
    });
    return () => task.abort();
  }, [requests, numerator, denominator, report, proxySource.readIndex]);
  if (result?.requests === requests) return result.images;
  return requests.length ? PENDING : EMPTY;
}
