import type { VideoProxyIndex } from '@linetest/contracts';
import { videoMediaUrl, type AssetContent } from '../../shared/state';

/** 允许极小浮点容差（1e-6 tick ≈ 16.7 ps），吸收 frame * denominator / numerator * 60000 的 IEEE-754 舍入误差。 */
const SEEK_TICK_EPSILON = 1e-6;

/**
 * 将原件播放时间（秒）换算为 720p 代理视频中的目标播放时间（秒）。
 * 索引数组下标为代理帧号，值为原件显示时间的整数刻度；代理视频以首个视频帧刻度为零点。
 * 目标时间早于首帧时取首帧（0 秒），落在两帧之间时取不晚于目标时间的最近一帧，超出末尾时取末帧。
 */
export function proxySeekSeconds(
  index: { readonly ticksPerSecond: number; readonly sourceFrameTicks: readonly number[] },
  sourceSeconds: number,
): number {
  const ticks = index.sourceFrameTicks;
  const firstTick = ticks[0];
  if (firstTick === undefined || !Number.isFinite(sourceSeconds)) return 0;
  const targetTick = sourceSeconds * index.ticksPerSecond + SEEK_TICK_EPSILON;
  if (targetTick <= firstTick) return 0;
  let low = 0;
  let high = ticks.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    const midTick = ticks[mid];
    if (midTick !== undefined && midTick <= targetTick) low = mid;
    else high = mid - 1;
  }
  const matchedTick = ticks[low] ?? firstTick;
  return Math.max(0, (matchedTick - firstTick) / index.ticksPerSecond);
}

/** 视频解码器可选配置；传入已就绪代理索引时改为流式读取代理并按原件尺寸回报。 */
export interface VideoFramesOptions {
  proxyIndex?: VideoProxyIndex;
}

function mediaEvent(video: HTMLVideoElement, type: string, signal: AbortSignal, start: () => void) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const done = (error?: unknown) => {
      clearTimeout(timer);
      video.removeEventListener(type, ready);
      video.removeEventListener('error', failed);
      signal.removeEventListener('abort', aborted);
      if (error) reject(error);
      else resolve();
    };
    const ready = () => done();
    const failed = () => done(new Error(video.error?.message || '视频解码失败'));
    const aborted = () => done(signal.reason);
    const timer = setTimeout(() => done(new Error('读取视频帧超时')), 10000);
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
  private proxyIndex: VideoProxyIndex | undefined;
  private ready: Promise<void>;
  private queue = Promise.resolve();
  private frames = new Map<number, string>();

  constructor(content: AssetContent, options?: VideoFramesOptions) {
    this.proxyIndex = options?.proxyIndex;
    const url = this.proxyIndex
      ? videoMediaUrl('proxy', content.assetId)
      : videoMediaUrl('asset', content.assetId);
    this.video.muted = true;
    this.video.preload = 'auto';
    this.ready = mediaEvent(this.video, 'loadeddata', this.life.signal, () => {
      this.video.src = url;
    });
  }

  /** 读取给定原件秒数对应的画面 JPEG 与原件像素尺寸；取消或销毁时会立刻中止等待。 */
  async frame(seconds: number, signal: AbortSignal) {
    const video = this.video;
    const canceled = AbortSignal.any([signal, this.life.signal]);
    await this.ready;
    const capture = async () => {
      canceled.throwIfAborted();
      const targetSeconds = this.proxyIndex ? proxySeekSeconds(this.proxyIndex, seconds) : seconds;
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
      if (video.seeking || Math.abs(video.currentTime - at) > 0.000001)
        await mediaEvent(video, 'seeked', canceled, () => {
          video.currentTime = at;
        });
      canceled.throwIfAborted();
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
    this.life.abort();
    this.video.removeAttribute('src');
    this.video.load();
    this.frames.clear();
  }
}
