import type { VideoProxyIndex } from '@linetest/contracts';
import { videoMediaUrl, type AssetContent } from '../../shared/state';
import { PlaybackFrames } from './media/playback-frames';
import {
  ASSET_LOAD_TIMEOUT_MS,
  PROXY_LOAD_TIMEOUT_MS,
  STALE_SEEK_RETRIES,
  VIDEO_SEEK_NUDGE_SECONDS,
  VIDEO_SEEK_TIMEOUT_MS,
  VideoFrameError,
  awaitWithAbort,
  drawVideoFrameJpeg,
  frameNotDecoded,
  mediaEvent,
  proxySeekSeconds,
  readMediaErrorCode,
  type VideoFramesOptions,
} from './media/video-frame-utils';

export {
  ASSET_LOAD_TIMEOUT_MS,
  MEDIA_ERR_ABORTED,
  MEDIA_ERR_DECODE,
  MEDIA_ERR_NETWORK,
  MEDIA_ERR_SRC_NOT_SUPPORTED,
  PROXY_LOAD_TIMEOUT_MS,
  STALE_SEEK_RETRIES,
  VIDEO_SEEK_NUDGE_SECONDS,
  VIDEO_SEEK_TIMEOUT_MS,
  VideoFrameError,
  proxySeekSeconds,
  type VideoFrameFailureKind,
  type VideoFramesOptions,
} from './media/video-frame-utils';

/**
 * 每个活跃视频复用一个无声、脱离文档的流式解码器，直接经 linetest-media:// 协议按 Range 读取。
 * 代理就绪时优先读取 720p 代理并按索引换算时间、回报原件宽高；串行 seek 避免同素材多处取段互相串帧。
 * 不再使用或切换代理时必须调用 dispose() 中止在途请求并释放解码器。
 */
export class VideoFrames {
  private video = document.createElement('video');
  private life = new AbortController();
  private failureController = new AbortController();
  private proxyIndex: VideoProxyIndex | undefined;
  private ready: Promise<void>;
  /**
   * 解码器生命周期状态转换：
   * - `loading` → `ready`：首次 `loadeddata` 触发，随即挂上持久 `error` 监听；
   * - `loading` → `failed`：首次加载收到 `error` 或超时；
   * - `ready` → `failed`：`loadeddata` 之后 `<video>` 收到 `error`（如大文件原地改写后 Range 403），
   *   立即清空 `src` 并调用 `load()` 停止后续 Range 请求、清空帧缓存并唤醒终止在途 seek；
   * - 任意状态 → `disposed`：外部调用 `dispose()` 回收解码器。
   */
  private state: 'loading' | 'ready' | 'failed' | 'disposed' = 'loading';
  private failureError: Error | undefined;
  private sourceDetached = false;
  private metadata?: Pick<HTMLVideoElement, 'src' | 'duration' | 'videoWidth' | 'videoHeight'>;
  /** 最近一次经 `loadeddata` 或 `seeked` 确认解码就绪的秒数，避免未完成 seek 的残余 `currentTime` 跳过寻帧误绘旧帧。 */
  private lastSeekedAt: number | undefined;
  private queue = Promise.resolve();
  private frames = new Map<number, string>();
  private readonly playback = new PlaybackFrames();

  /** 顺播可复用解码器。暂停后释放其预读帧，任意定位仍走原有 seek 管道。 */
  setPlaying(ratio: number) {
    const index = this.proxyIndex;
    this.playback.setPlaying(
      index && index.sourceWidthPx / index.sourceHeightPx !== ratio ? 0 : ratio,
    );
  }

  private readonly onLoadedData = () => {
    this.video.removeEventListener('loadeddata', this.onLoadedData);
    if (this.state !== 'loading') return;
    this.state = 'ready';
    const { src, duration, videoWidth, videoHeight } = this.video;
    this.metadata = { src, duration, videoWidth, videoHeight };
    this.lastSeekedAt = this.video.currentTime;
    this.video.addEventListener('error', this.onPostLoadError);
  };

  private readonly onPostLoadError = () => {
    if (this.state !== 'ready') return;
    // 必须在清空 src 与调用 load() 之前读取 video.error，避免浏览器重置错误对象丢失 MediaError 错误码。
    const code = readMediaErrorCode(this.video);
    const message = this.video.error?.message || '视频解码失败';
    this.enterFailedState(
      new VideoFrameError(message, {
        kind: 'media_error',
        stage: 'seek',
        mediaErrorCode: code,
      }),
    );
  };

  constructor(content: AssetContent, options?: VideoFramesOptions) {
    this.proxyIndex = options?.proxyIndex;
    const url = this.proxyIndex
      ? videoMediaUrl('proxy', content.assetId, options?.generation)
      : videoMediaUrl('asset', content.assetId, options?.generation);
    // 必须在设置 src 之前声明 crossOrigin，使 file:///http://localhost 渲染页读取 linetest-media:// 像素时不污染画布。
    this.video.crossOrigin = 'anonymous';
    this.video.muted = true;
    this.video.preload = 'auto';
    this.ready = this.loadSource(url);
  }

  private loadSource(url: string) {
    this.state = 'loading';
    this.sourceDetached = false;
    const loadTimeoutMs = this.proxyIndex ? PROXY_LOAD_TIMEOUT_MS : ASSET_LOAD_TIMEOUT_MS;
    const load = mediaEvent(this.video, {
      type: 'loadeddata',
      signal: this.life.signal,
      timeoutMs: loadTimeoutMs,
      stage: 'load',
      start: () => {
        this.video.addEventListener('loadeddata', this.onLoadedData);
        this.video.src = url;
      },
    }).catch((error: unknown) => {
      this.video.removeEventListener('loadeddata', this.onLoadedData);
      if (this.state === 'loading') {
        this.enterFailedState(error instanceof Error ? error : new Error(String(error)));
      }
      throw error;
    });
    // 防止解码器销毁或尚未调用 frame() 时 ready 拒绝演变为未处理的 rejection。
    void load.catch(() => {});
    return load;
  }

  private detachVideoSource() {
    this.video.removeEventListener('loadeddata', this.onLoadedData);
    this.video.removeEventListener('error', this.onPostLoadError);
    if (this.sourceDetached) return;
    this.sourceDetached = true;
    this.video.removeAttribute('src');
    this.video.load();
  }

  private enterFailedState(error: Error) {
    if (this.state === 'failed' || this.state === 'disposed') return;
    this.state = 'failed';
    this.playback.setPlaying(0);
    this.failureError = error;
    this.lastSeekedAt = undefined;
    this.detachVideoSource();
    this.frames.clear();
    this.failureController.abort(error);
  }

  /** 标识解码器是否已进入终止失败态（首次加载失败/超时，或 `loadeddata` 之后触发 `<video>` 的 `error`）；失败后必须移出池并在退避后重建。 */
  get isFailed(): boolean {
    return this.state === 'failed';
  }

  private resolveTargetTime(seconds: number): number {
    const targetSeconds = this.proxyIndex
      ? proxySeekSeconds(this.proxyIndex, seconds)
      : seconds + VIDEO_SEEK_NUDGE_SECONDS;
    const duration = this.metadata?.duration ?? this.video.duration;
    const maxAt = Number.isFinite(duration) && duration > 0 ? Math.max(0, duration - 0.000001) : 0;
    return Math.max(0, Math.min(targetSeconds, maxAt));
  }

  private readCachedFrame(at: number): string | undefined {
    const cached = this.frames.get(at);
    if (!cached) return undefined;
    this.frames.delete(at);
    this.frames.set(at, cached);
    return cached;
  }

  private storeCachedFrame(at: number, image: string) {
    this.frames.set(at, image);
    const oldest = this.frames.keys().next();
    if (this.frames.size > 16 && !oldest.done) this.frames.delete(oldest.value);
  }

  private needsSeek(at: number): boolean {
    return (
      this.video.seeking ||
      this.lastSeekedAt !== at ||
      Math.abs(this.video.currentTime - at) > 0.000001
    );
  }

  private async seekToPosition(at: number, canceled: AbortSignal): Promise<void> {
    const video = this.video;
    this.lastSeekedAt = undefined;
    const seekTo = () =>
      mediaEvent(video, {
        type: 'seeked',
        signal: canceled,
        timeoutMs: VIDEO_SEEK_TIMEOUT_MS,
        stage: 'seek',
        start: () => {
          video.currentTime = at;
        },
      });
    await seekTo();
    // 快速拖动时上一次被取消的 seek 可能残留一个过期的 seeked 事件，恰好落在本次监听窗口内：
    // 此时 <video> 仍处于 seeking，或尚未解出当前帧（readyState < 2）。再等一次真正属于本次的 seeked，
    // 或重发一次 seek，最多 STALE_SEEK_RETRIES 次，避免把正常拖动误报为“尚未解码就绪”。
    for (let retry = 0; retry < STALE_SEEK_RETRIES; retry++) {
      if (video.seeking === true) {
        await mediaEvent(video, {
          type: 'seeked',
          signal: canceled,
          timeoutMs: VIDEO_SEEK_TIMEOUT_MS,
          stage: 'seek',
          start: () => {},
        });
      } else if (frameNotDecoded(video)) {
        await seekTo();
      } else {
        break;
      }
      if (this.failureError) throw this.failureError;
    }
    this.lastSeekedAt = at;
  }

  private async captureFrame(seconds: number, canceled: AbortSignal) {
    if (this.failureError) throw this.failureError;
    canceled.throwIfAborted();
    const at = this.resolveTargetTime(seconds);
    const source = this.metadata ?? this.video;
    const sequential = await this.playback.read(source, at, canceled);
    canceled.throwIfAborted();
    if (sequential) {
      // 顺播首帧成功后释放原生解码器，避免 4K 素材同时驻留两组解码表面。
      if (!this.sourceDetached) this.detachVideoSource();
      return { canvas: sequential };
    }
    const cached = this.readCachedFrame(at);
    if (cached) return { image: cached };
    if (this.sourceDetached) {
      this.ready = this.loadSource(source.src);
      await awaitWithAbort(this.ready, canceled);
    }
    if (this.needsSeek(at)) await this.seekToPosition(at, canceled);
    if (this.failureError) throw this.failureError;
    canceled.throwIfAborted();
    if (frameNotDecoded(this.video)) {
      throw new VideoFrameError('当前视频帧尚未解码就绪', {
        kind: 'media_error',
        stage: 'seek',
        mediaErrorCode: readMediaErrorCode(this.video),
      });
    }
    const image = drawVideoFrameJpeg(this.video);
    this.storeCachedFrame(at, image);
    return { image };
  }

  /** 读取给定原件秒数对应的画面（顺播位图或定位 JPEG）与原件像素尺寸；取消、出错或销毁时会立刻中止等待。 */
  async frame(seconds: number, signal: AbortSignal) {
    const canceled = AbortSignal.any([signal, this.life.signal, this.failureController.signal]);
    if (this.failureError) throw this.failureError;
    await awaitWithAbort(this.ready, canceled);
    if (this.failureError) throw this.failureError;
    const next = this.queue.then(() => this.captureFrame(seconds, canceled));
    this.queue = next.then(
      () => {},
      () => {},
    );
    return {
      ...(await next),
      widthPx: this.proxyIndex?.sourceWidthPx ?? this.metadata?.videoWidth ?? this.video.videoWidth,
      heightPx:
        this.proxyIndex?.sourceHeightPx ?? this.metadata?.videoHeight ?? this.video.videoHeight,
    };
  }

  /** 中止在途事件与 Range 拉取，重置 `<video>` 并清空帧缓存。 */
  dispose() {
    this.state = 'disposed';
    this.playback.setPlaying(0);
    this.lastSeekedAt = undefined;
    this.detachVideoSource();
    this.life.abort();
    this.frames.clear();
  }
}
