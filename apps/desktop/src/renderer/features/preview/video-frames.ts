import type { AssetContent } from '../../shared/state';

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

/** 每个活跃视频复用一个无声、脱离文档的解码器。串行 seek 避免同素材多处取段互相串帧。 */
export class VideoFrames {
  private video = document.createElement('video');
  private life = new AbortController();
  private url?: string;
  private ready: Promise<void>;
  private queue = Promise.resolve();
  private frames = new Map<number, string>();

  constructor(content: AssetContent) {
    this.video.muted = true;
    this.video.preload = 'auto';
    this.ready = content.blob().then((blob) => {
      this.life.signal.throwIfAborted();
      const url = URL.createObjectURL(blob);
      this.url = url;
      return mediaEvent(this.video, 'loadeddata', this.life.signal, () => {
        this.video.src = url;
      });
    });
  }

  async frame(seconds: number, signal: AbortSignal) {
    const video = this.video;
    const canceled = AbortSignal.any([signal, this.life.signal]);
    await this.ready;
    const capture = async () => {
      canceled.throwIfAborted();
      const cached = this.frames.get(seconds);
      if (cached) {
        this.frames.delete(seconds);
        this.frames.set(seconds, cached);
        return cached;
      }
      const at = Math.max(0, Math.min(seconds, video.duration - 0.000001));
      if (video.seeking || Math.abs(video.currentTime - at) > 0.000001)
        await mediaEvent(video, 'seeked', canceled, () => {
          video.currentTime = at;
        });
      canceled.throwIfAborted();
      const canvas = document.createElement('canvas');
      const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
      const context = canvas.getContext('2d');
      if (!context) throw Error('无法创建视频取帧画布');
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      const image = canvas.toDataURL('image/jpeg', 0.86);
      this.frames.set(seconds, image);
      const oldest = this.frames.keys().next();
      if (this.frames.size > 16 && !oldest.done) this.frames.delete(oldest.value);
      return image;
    };
    const next = this.queue.then(capture);
    this.queue = next.then(
      () => {},
      () => {},
    );
    return { image: await next, widthPx: video.videoWidth, heightPx: video.videoHeight };
  }

  dispose() {
    this.life.abort();
    this.video.removeAttribute('src');
    this.video.load();
    if (this.url) URL.revokeObjectURL(this.url);
    this.frames.clear();
  }
}
