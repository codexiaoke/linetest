import type { VideoProxyIndex } from '@linetest/contracts';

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

/** 一次取帧内处理过期 seeked 事件或未解出当前帧时的最大补救次数。 */
export const STALE_SEEK_RETRIES = 2;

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

/** 视频解码器可选配置；传入已就绪代理索引时改为流式读取代理并按原件尺寸回报，传入 generation 绕过 Chromium 媒体缓存。 */
export interface VideoFramesOptions {
  proxyIndex?: VideoProxyIndex;
  /** 递增加载代数（非负整数），拼入 `?g=<generation>` 避免新建 `<video>` 命中无视 `no-store` 的旧媒体缓存。 */
  generation?: number;
}

/** 单次等待 `<video>` 事件的参数。 */
export interface MediaEventOptions {
  type: string;
  signal: AbortSignal;
  timeoutMs: number;
  stage: 'load' | 'seek';
  start: () => void;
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
  const prevTick = ticks[frameIndex - 1] ?? startTick;
  const seekTick =
    nextTick !== undefined ? (startTick + nextTick) / 2 : startTick + (startTick - prevTick) / 2;
  return Math.max(0, (seekTick - firstTick) / index.ticksPerSecond);
}

/** 叠加中止信号等待异步操作，中止时立即按信号原因拒绝。 */
export function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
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

/** `<video>` 尚未解出当前播放位置的画面（低于 HAVE_CURRENT_DATA）；测试替身未实现 readyState 时视为已就绪。 */
export function frameNotDecoded(video: HTMLVideoElement): boolean {
  return typeof video.readyState === 'number' && video.readyState < 2;
}

/** 读取 `<video>` 当前错误码（缺失或非数字时返回 undefined）。 */
export function readMediaErrorCode(video: HTMLVideoElement): number | undefined {
  return typeof video.error?.code === 'number' ? video.error.code : undefined;
}

/** 监听单次 `<video>` 生命周期事件，统一收敛错误、超时与外部取消。 */
export function mediaEvent(video: HTMLVideoElement, options: MediaEventOptions): Promise<void> {
  const { type, signal, timeoutMs, stage, start } = options;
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
      done(
        new VideoFrameError(video.error?.message || '视频解码失败', {
          kind: 'media_error',
          stage,
          mediaErrorCode: readMediaErrorCode(video),
        }),
      );
    };
    const aborted = () => done(signal.reason);
    const timer = setTimeout(
      () => done(new VideoFrameError('读取视频帧超时', { kind: 'timeout', stage })),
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

/** 将已就绪 `<video>` 当前帧按最长边 ≤ 1280 缩放到离屏 Canvas 并编码为 JPEG Data URL。 */
export function drawVideoFrameJpeg(video: HTMLVideoElement): string {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 1280 / Math.max(1, video.videoWidth, video.videoHeight));
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) throw Error('无法创建视频取帧画布');
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.86);
}
