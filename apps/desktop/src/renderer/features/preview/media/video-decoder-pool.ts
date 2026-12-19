import type { ProxyDecodeFailureReport, VideoProxyState } from '@linetest/contracts';
import type { AssetContent, VideoProxySource } from '../../../shared/state';
import { VideoFrameError, VideoFrames, type VideoFramesOptions } from '../video-frames';
import { VideoProxyTracker } from './video-proxy-tracker';

/** 解码器池消费的最小视频解码器接口，`VideoFrames` 默认满足该契约。 */
export interface VideoDecoderHandle {
  readonly isFailed: boolean;
  setPlaying?(ratio: number): void;
  frame(
    seconds: number,
    signal: AbortSignal,
  ): Promise<
    ({ image: string } | { canvas: HTMLCanvasElement | OffscreenCanvas }) & {
      widthPx: number;
      heightPx: number;
    }
  >;
  dispose(): void;
}

interface VideoDecoderEntry {
  decoder: VideoDecoderHandle;
  mode: 'asset' | 'proxy';
}

/** 单次从解码器池取帧的参数。 */
export interface DecodeFrameRequest {
  readonly content: AssetContent;
  readonly mode: 'asset' | 'proxy';
  readonly seconds: number;
  readonly readIndex: VideoProxySource['readIndex'];
  readonly signal: AbortSignal;
}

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
  /** 记录每个解码器实例的模式，用于在加载失败时只对原件解码器施加退避。 */
  private readonly decoderModes = new WeakMap<VideoDecoderHandle, 'asset' | 'proxy'>();
  private readonly tracker: VideoProxyTracker;
  private disposed = false;
  private ratio = 0;

  /** 暂停时立即释放预读队列，保留原件定位能力供逐帧检查。 */
  setPlaying(ratio: number) {
    this.ratio = ratio;
    for (const { decoder } of this.entries.values()) decoder.setPlaying?.(ratio);
  }

  constructor(
    private readonly createDecoder: (
      content: AssetContent,
      options?: VideoFramesOptions,
    ) => VideoDecoderHandle = (content, options) => new VideoFrames(content, options),
    /** 退避计时用的单调时钟，测试可注入；只用于 I/O 重试节流，不参与任何画面求值。 */
    now: () => number = () => performance.now(),
    /** 代理发生永久解码失败（MEDIA_ERR_DECODE / MEDIA_ERR_SRC_NOT_SUPPORTED）时通知主进程强制复核。 */
    onProxyDecodeFailure?: (report: ProxyDecodeFailureReport) => void | Promise<void>,
  ) {
    this.tracker = new VideoProxyTracker(now, onProxyDecodeFailure);
  }

  private static allocateGeneration(): number {
    return VideoDecoderPool.nextGeneration++;
  }

  private trackDecoder(decoder: VideoDecoderHandle, mode: 'asset' | 'proxy') {
    decoder.setPlaying?.(this.ratio);
    this.decoderModes.set(decoder, mode);
    return decoder;
  }

  /** 销毁并移除指定解码器（仅当池中当前槽位仍指向该实例时删除）。 */
  private evictDecoder(content: AssetContent, decoder: VideoDecoderHandle) {
    decoder.dispose();
    if (this.entries.get(content)?.decoder === decoder) {
      this.entries.delete(content);
    }
  }

  private isLiveProxyDecoder(content: AssetContent, decoder: VideoDecoderHandle): boolean {
    const entry = this.entries.get(content);
    return entry?.decoder === decoder && entry.mode === 'proxy';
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
    decoder: VideoDecoderHandle,
    seconds: number,
    signal: AbortSignal,
  ) {
    const isAsset = this.decoderModes.get(decoder) === 'asset';
    try {
      const frame = await decoder.frame(seconds, signal);
      if (isAsset) this.tracker.clearAssetBackoff(content);
      return frame;
    } catch (error) {
      const isSeekTimeout =
        error instanceof VideoFrameError && error.kind === 'timeout' && error.stage === 'seek';
      if (decoder.isFailed) {
        this.evictDecoder(content, decoder);
        if (isAsset && !signal.aborted && !this.disposed) {
          this.tracker.recordAssetFailure(content, error);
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
    this.tracker.syncProxyStates(proxies, readyRevisions);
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

  private getReusableEntry(
    content: AssetContent,
    effectiveMode: 'asset' | 'proxy',
  ): VideoDecoderEntry | undefined {
    const entry = this.entries.get(content);
    if (!entry) return undefined;
    if (entry.decoder.isFailed || (effectiveMode === 'asset' && entry.mode === 'proxy')) {
      entry.decoder.dispose();
      this.entries.delete(content);
      return undefined;
    }
    return entry;
  }

  private async tryUpgradeToProxy(
    content: AssetContent,
    readIndex: NonNullable<VideoProxySource['readIndex']>,
    signal: AbortSignal,
  ): Promise<VideoDecoderEntry | undefined> {
    try {
      const index = await readIndex(content.assetId, content.sha256);
      signal.throwIfAborted();
      if (this.disposed) throw new Error('预览已卸载');
      if (index.sourceSha256 !== content.sha256) return undefined;
      const latest = this.entries.get(content);
      if (latest?.mode === 'proxy' && !latest.decoder.isFailed) return latest;
      // 代理在会话中途就绪时销毁旧的原件解码器，避免继续占用流式连接与解码资源。
      latest?.decoder.dispose();
      const entry: VideoDecoderEntry = {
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
      return entry;
    } catch (error) {
      if (signal.aborted || this.disposed) throw error;
      // 代理索引暂不可用时静默回退原件流式解码，不打扰用户。
      return undefined;
    }
  }

  private createAssetEntry(content: AssetContent, signal: AbortSignal): VideoDecoderEntry {
    signal.throwIfAborted();
    if (this.disposed) throw new Error('预览已卸载');
    // 原件上次加载失败仍在退避窗口内时直接复用上次的错误，不新建解码器、不再发协议请求。
    const backoffError = this.tracker.getActiveAssetBackoffError(content);
    if (backoffError !== undefined) throw backoffError;
    const entry: VideoDecoderEntry = {
      decoder: this.trackDecoder(
        this.createDecoder(content, { generation: VideoDecoderPool.allocateGeneration() }),
        'asset',
      ),
      mode: 'asset',
    };
    this.entries.set(content, entry);
    return entry;
  }

  /** 按当前代理状态取得或升级视频解码器；代理刚就绪时先销毁原件解码器再换用代理。 */
  async resolve(
    content: AssetContent,
    mode: 'asset' | 'proxy',
    readIndex: VideoProxySource['readIndex'],
    signal: AbortSignal,
  ): Promise<VideoDecoderHandle> {
    const effectiveMode: 'asset' | 'proxy' =
      mode === 'proxy' && !this.tracker.isBlacklisted(content) ? 'proxy' : 'asset';
    let entry = this.getReusableEntry(content, effectiveMode);
    if (effectiveMode === 'proxy' && entry?.mode !== 'proxy' && readIndex) {
      entry = (await this.tryUpgradeToProxy(content, readIndex, signal)) ?? entry;
    }
    entry ??= this.createAssetEntry(content, signal);
    return entry.decoder;
  }

  private async fallbackToAsset(content: AssetContent, seconds: number, signal: AbortSignal) {
    const fallback = await this.resolve(content, 'asset', undefined, signal);
    return this.runDecoderFrame(content, fallback, seconds, signal);
  }

  private async retryTransientProxyFailure(request: DecodeFrameRequest) {
    const { content, seconds, readIndex, signal } = request;
    // 暂时性错误：销毁旧代理解码器后立即用新的代理解码器重试一次。
    const retryDecoder = await this.resolve(content, 'proxy', readIndex, signal);
    if (!this.isLiveProxyDecoder(content, retryDecoder)) {
      return this.runDecoderFrame(content, retryDecoder, seconds, signal);
    }
    try {
      const retried = await this.runDecoderFrame(content, retryDecoder, seconds, signal);
      this.tracker.clearTransientProxyFailure(content);
      return retried;
    } catch (retryError) {
      if (signal.aborted || this.disposed) throw retryError;
      this.evictDecoder(content, retryDecoder);
      if (this.tracker.isPermanentProxyFailure(content, retryError)) {
        this.tracker.markPermanentProxyFailure(content, retryError, this.disposed);
      } else {
        this.tracker.recordTransientProxyFailure(content);
      }
      return this.fallbackToAsset(content, seconds, signal);
    }
  }

  /**
   * 为指定视频素材抽取给定秒数的帧：
   * - 原件或代理初始加载失败时，必然把损坏解码器从池中移除，下次请求重建；
   * - 代理遇永久性错误（DECODE / SRC_NOT_SUPPORTED / 快照已非 ready 时的加载失败）立即拉黑并回退原件；
   * - 代理遇暂时性错误（超时 / NETWORK / ABORTED）先销毁并用新的代理解码器重试一次，仍失败才本次回退原件，
   *   连续暂时性失败达上限（MAX_TRANSIENT_PROXY_FAILURES）后拉黑。
   */
  async decodeFrame(request: DecodeFrameRequest) {
    const { content, mode, seconds, readIndex, signal } = request;
    const decoder = await this.resolve(content, mode, readIndex, signal);
    const usedProxy = this.isLiveProxyDecoder(content, decoder);
    try {
      const frame = await this.runDecoderFrame(content, decoder, seconds, signal);
      if (usedProxy) this.tracker.clearTransientProxyFailure(content);
      return frame;
    } catch (error) {
      if (!usedProxy || signal.aborted || this.disposed) throw error;
      this.evictDecoder(content, decoder);
      if (this.tracker.isPermanentProxyFailure(content, error)) {
        this.tracker.markPermanentProxyFailure(content, error, this.disposed);
        return this.fallbackToAsset(content, seconds, signal);
      }
      return this.retryTransientProxyFailure(request);
    }
  }

  /** 组件卸载时释放全部活跃解码器，后续迟到异步回调不会再登记新实例。 */
  disposeAll() {
    this.disposed = true;
    for (const entry of this.entries.values()) entry.decoder.dispose();
    this.entries.clear();
    this.tracker.reset();
  }

  /** 重新激活（供 React StrictMode 二次挂载复用同一状态实例）。 */
  activate() {
    this.disposed = false;
  }
}
