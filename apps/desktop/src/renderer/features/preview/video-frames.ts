import type { VideoProxyIndex } from '@linetest/contracts';
import { videoMediaUrl, type AssetContent } from '../../shared/state';

/** 允许极小浮点容差（1e-6 tick ≈ 16.7 ps），吸收 frame * denominator / numerator * 60000 的 IEEE-754 舍入误差。 */
const SEEK_TICK_EPSILON = 1e-6;

/**
 * 原件模式 seek 向后微移 0.1 毫秒：Chromium 把 `currentTime` 截断到整微秒、却把帧时间戳就近舍入到微秒，
 * 帧起点为循环小数（如 30 fps 第 860 帧 28.6666…s）时会落到前一帧。微移远小于任何实际帧间隔（5000 fps 才 0.2 ms），
 * 与 FFmpeg `-ss` 导出取到同一帧。离屏导出 `offscreen/index.ts` 的 `VIDEO_SEEK_NUDGE_SECONDS` 必须保持一致。
 */
export const VIDEO_SEEK_NUDGE_SECONDS = 0.0001;

/** 原件模式（linetest-media://asset/…）loadeddata 超时（60 秒）：首次读取大文件可能等待主进程完成整段 SHA-256 指纹核验。 */
export const ASSET_LOAD_TIMEOUT_MS = 60_000;

/** 代理模式（linetest-media://proxy/…）loadeddata 超时（10 秒）。 */
export const PROXY_LOAD_TIMEOUT_MS = 10_000;

/** 单次 seeked 事件等待超时（10 秒）。 */
export const VIDEO_SEEK_TIMEOUT_MS = 10_000;

/** 标准 HTMLMediaElement MediaError 错误码常量（与 W3C HTML 规范一致，避免测试环境依赖全局 MediaError 构造器）。 */
export const MEDIA_ERR_ABORTED = 1;
export const MEDIA_ERR_NETWORK = 2;
export const MEDIA_ERR_DECODE = 3;
export const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;

/** 视频解码失败的分类原因。 */
export type VideoFrameFailureKind = 'media_error' | 'timeout';

/**
 * 携带底层 MediaError 错误码与失败阶段的视频取帧错误。
 * 渲染层无法从 <video> 元素读取自定义协议的 HTTP 404/403 状态码，
 * 因此通过 mediaErrorCode 与 stage 配合主进程代理快照状态来区分永久损坏与暂时性错误。
 */
export class VideoFrameError extends Error {
  readonly kind: VideoFrameFailureKind;
  readonly stage: 'load' | 'seek';
  readonly mediaErrorCode: number | undefined;

  constructor(
    message: string,
    options: {
      kind: VideoFrameFailureKind;
      stage: 'load' | 'seek';
      mediaErrorCode?: number | undefined;
    },
  ) {
    super(message);
    this.name = 'VideoFrameError';
    this.kind = options.kind;
    this.stage = options.stage;
    this.mediaErrorCode = options.mediaErrorCode;
  }
}

/**
 * 将原件播放时间（秒）换算为 720p 代理视频中的目标播放时间（秒）。
 * 索引数组下标为代理帧号，值为原件显示时间的整数刻度；代理视频以首个视频帧刻度为零点。
 * 先按目标时间定位目标帧 k（早于首帧取第 0 帧，落在两帧之间取不晚于目标时间的最近一帧，超出末尾取末帧）；
 * 为避免解码器按帧边界 seek 时因时间基或浮点向下舍入落到前一帧，改为定位到目标帧区间 [tick_k, tick_{k+1}) 的中点；
 * 最后一帧定位到“起点 + 前一帧时长的一半”，只有一帧时定位到起点（0 秒）。
 */
export function proxySeekSeconds(
  index: { readonly ticksPerSecond: number; readonly sourceFrameTicks: readonly number[] },
  sourceSeconds: number,
): number {
  const ticks = index.sourceFrameTicks;
  const firstTick = ticks[0];
  if (firstTick === undefined || !Number.isFinite(sourceSeconds)) return 0;
  if (ticks.length === 1) return 0;
  const targetTick = sourceSeconds * index.ticksPerSecond + SEEK_TICK_EPSILON;
  let frameIndex = 0;
  if (targetTick > firstTick) {
    let low = 0;
    let high = ticks.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      const midTick = ticks[mid];
      if (midTick !== undefined && midTick <= targetTick) low = mid;
      else high = mid - 1;
    }
    frameIndex = low;
  }
  const startTick = ticks[frameIndex] ?? firstTick;
  const nextTick = ticks[frameIndex + 1];
  let seekTick: number;
  if (nextTick !== undefined) {
    seekTick = (startTick + nextTick) / 2;
  } else {
    const prevTick = ticks[frameIndex - 1] ?? startTick;
    seekTick = startTick + (startTick - prevTick) / 2;
  }
  return Math.max(0, (seekTick - firstTick) / index.ticksPerSecond);
}

/** 视频解码器可选配置；传入已就绪代理索引时改为流式读取代理并按原件尺寸回报，传入 generation 绕过 Chromium 媒体缓存。 */
export interface VideoFramesOptions {
  proxyIndex?: VideoProxyIndex;
  /** 递增加载代数（非负整数），拼入 `?g=<generation>` 避免新建 `<video>` 命中无视 `no-store` 的旧媒体缓存。 */
  generation?: number;
}

function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/** 一次取帧内处理过期 seeked 事件或未解出当前帧时的最大补救次数。 */
export const STALE_SEEK_RETRIES = 2;

/** `<video>` 尚未解出当前播放位置的画面（低于 HAVE_CURRENT_DATA）；测试替身未实现 readyState 时视为已就绪。 */
function frameNotDecoded(video: HTMLVideoElement) {
  return typeof video.readyState === 'number' && video.readyState < 2;
}

function mediaEvent(
  video: HTMLVideoElement,
  type: string,
  signal: AbortSignal,
  timeoutMs: number,
  stage: 'load' | 'seek',
  start: () => void,
) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const done = (error?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.removeEventListener(type, ready);
      video.removeEventListener('error', failed);
      signal.removeEventListener('abort', aborted);
      if (error) reject(error);
      else resolve();
    };
    const ready = () => done();
    const failed = () => {
      const code = typeof video.error?.code === 'number' ? video.error.code : undefined;
      done(
        new VideoFrameError(video.error?.message || '视频解码失败', {
          kind: 'media_error',
          stage,
          mediaErrorCode: code,
        }),
      );
    };
    const aborted = () => done(signal.reason);
    const timer = setTimeout(
      () =>
        done(
          new VideoFrameError('读取视频帧超时', {
            kind: 'timeout',
            stage,
          }),
        ),
      timeoutMs,
    );
    video.addEventListener(type, ready);
    video.addEventListener('error', failed);
    signal.addEventListener('abort', aborted);
    try {
      start();
    } catch (error) {
      done(error);
    }
  });
}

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
  /** 最近一次经 `loadeddata` 或 `seeked` 确认解码就绪的秒数，避免未完成 seek 的残余 `currentTime` 跳过寻帧误绘旧帧。 */
  private lastSeekedAt: number | undefined;
  private queue = Promise.resolve();
  private frames = new Map<number, string>();

  private readonly onLoadedData = () => {
    this.video.removeEventListener('loadeddata', this.onLoadedData);
    if (this.state !== 'loading') return;
    this.state = 'ready';
    this.lastSeekedAt = this.video.currentTime;
    this.video.addEventListener('error', this.onPostLoadError);
  };

  private readonly onPostLoadError = () => {
    if (this.state !== 'ready') return;
    // 必须在清空 src 与调用 load() 之前读取 video.error，避免浏览器重置错误对象丢失 MediaError 错误码。
    const code = typeof this.video.error?.code === 'number' ? this.video.error.code : undefined;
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
    const loadTimeoutMs = this.proxyIndex ? PROXY_LOAD_TIMEOUT_MS : ASSET_LOAD_TIMEOUT_MS;
    this.ready = mediaEvent(
      this.video,
      'loadeddata',
      this.life.signal,
      loadTimeoutMs,
      'load',
      () => {
        this.video.addEventListener('loadeddata', this.onLoadedData);
        this.video.src = url;
      },
    ).catch((error: unknown) => {
      this.video.removeEventListener('loadeddata', this.onLoadedData);
      if (this.state === 'loading') {
        this.enterFailedState(error instanceof Error ? error : new Error(String(error)));
      }
      throw error;
    });
    // 防止解码器销毁或尚未调用 frame() 时 ready 拒绝演变为未处理的 rejection。
    void this.ready.catch(() => {});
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

  /** 读取给定原件秒数对应的画面 JPEG 与原件像素尺寸；取消、出错或销毁时会立刻中止等待。 */
  async frame(seconds: number, signal: AbortSignal) {
    const video = this.video;
    const canceled = AbortSignal.any([signal, this.life.signal, this.failureController.signal]);
    if (this.failureError) throw this.failureError;
    await awaitWithAbort(this.ready, canceled);
    if (this.failureError) throw this.failureError;
    const capture = async () => {
      if (this.failureError) throw this.failureError;
      canceled.throwIfAborted();
      const targetSeconds = this.proxyIndex
        ? proxySeekSeconds(this.proxyIndex, seconds)
        : seconds + VIDEO_SEEK_NUDGE_SECONDS;
      const maxAt =
        Number.isFinite(video.duration) && video.duration > 0
          ? Math.max(0, video.duration - 0.000001)
          : 0;
      const at = Math.max(0, Math.min(targetSeconds, maxAt));
      const cached = this.frames.get(at);
      if (cached) {
        this.frames.delete(at);
        this.frames.set(at, cached);
        return cached;
      }
      if (
        video.seeking ||
        this.lastSeekedAt !== at ||
        Math.abs(video.currentTime - at) > 0.000001
      ) {
        this.lastSeekedAt = undefined;
        const seekTo = () =>
          mediaEvent(video, 'seeked', canceled, VIDEO_SEEK_TIMEOUT_MS, 'seek', () => {
            video.currentTime = at;
          });
        await seekTo();
        // 快速拖动时上一次被取消的 seek 可能残留一个过期的 seeked 事件，恰好落在本次监听窗口内：
        // 此时 <video> 仍处于 seeking，或尚未解出当前帧（readyState < 2）。再等一次真正属于本次的 seeked，
        // 或重发一次 seek，最多 STALE_SEEK_RETRIES 次，避免把正常拖动误报为“尚未解码就绪”。
        for (let retry = 0; retry < STALE_SEEK_RETRIES; retry++) {
          if (video.seeking === true) {
            await mediaEvent(video, 'seeked', canceled, VIDEO_SEEK_TIMEOUT_MS, 'seek', () => {});
          } else if (frameNotDecoded(video)) {
            await seekTo();
          } else {
            break;
          }
          if (this.failureError) throw this.failureError;
        }
        this.lastSeekedAt = at;
      }
      if (this.failureError) throw this.failureError;
      canceled.throwIfAborted();
      if (frameNotDecoded(video)) {
        throw new VideoFrameError('当前视频帧尚未解码就绪', {
          kind: 'media_error',
          stage: 'seek',
          mediaErrorCode: typeof video.error?.code === 'number' ? video.error.code : undefined,
        });
      }
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 1280 / Math.max(1, video.videoWidth, video.videoHeight));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) throw Error('无法创建视频取帧画布');
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL('image/jpeg', 0.86);
      this.frames.set(at, image);
      const oldest = this.frames.keys().next();
      if (this.frames.size > 16 && !oldest.done) this.frames.delete(oldest.value);
      return image;
    };
    const next = this.queue.then(capture);
    this.queue = next.then(
      () => {},
      () => {},
    );
    return {
      image: await next,
      widthPx: this.proxyIndex?.sourceWidthPx ?? video.videoWidth,
      heightPx: this.proxyIndex?.sourceHeightPx ?? video.videoHeight,
    };
  }

  /** 中止在途事件与 Range 拉取，重置 `<video>` 并清空帧缓存。 */
  dispose() {
    this.state = 'disposed';
    this.lastSeekedAt = undefined;
    this.detachVideoSource();
    this.life.abort();
    this.frames.clear();
  }
}
