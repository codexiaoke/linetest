import type { Input, VideoSample, WrappedCanvas } from 'mediabunny';
import { awaitWithAbort, VIDEO_SEEK_TIMEOUT_MS } from './video-frame-utils';

/** 只接受覆盖目标时刻的样本。时间戳空洞、倒放及不支持的封装回到精确定位。 */
export function coversTime(sample: Pick<WrappedCanvas, 'timestamp' | 'duration'>, at: number) {
  return sample.timestamp <= at && at < sample.timestamp + sample.duration;
}

type Canvas = WrappedCanvas['canvas'];
type VideoSource = Pick<HTMLVideoElement, 'src' | 'videoWidth' | 'videoHeight'>;

/** 每段连续播放独占一个有界的顺序解码队列，取帧时间由作品帧号决定。 */
class Sequence {
  private input?: Input;
  private samples?: AsyncGenerator<VideoSample, void>;
  private context?: CanvasRenderingContext2D;
  private sample: WrappedCanvas | undefined;
  private closed = false;

  async open(video: VideoSource, at: number) {
    const { Input, UrlSource, VideoSampleSink, MP4, WEBM } = await import('mediabunny');
    if (this.closed) return;
    const source = new UrlSource(video.src, {
      maxCacheSize: 4 * 1024 * 1024,
      parallelism: 1,
      getRetryDelay: () => null,
    });
    const input = new Input({ formats: [MP4, WEBM], source });
    this.input = input;
    const track = await input.getPrimaryVideoTrack();
    // 非零起始时间的容器可能带编辑列表，以 Chromium 的媒体时间轴为准。
    if (
      !track ||
      (await track.getFirstTimestamp()) !== 0 ||
      !(await track.canDecode()) ||
      this.closed
    )
      return;
    const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
    // 预览只绘制目标时刻。直接投到有尺寸上限的位图，避免 4K 缩小时再创建中间纹理。
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) return;
    this.context = context;
    this.samples = new VideoSampleSink(track, { optimizeForLatency: true }).samples(at);
  }

  async read(at: number) {
    const ctx = this.context;
    if (!this.samples || !ctx) return;
    if (this.sample && coversTime(this.sample, at)) return this.sample.canvas;
    // 追赶播放头时跳过中间画面，样本即使超时、跳转或绘制异常也必须关闭。
    for (let i = 0; i < 32 && !this.closed; i++) {
      const next = await this.samples.next();
      if (next.done) return;
      const sample = next.value;
      try {
        if (this.closed || sample.timestamp > at) return;
        if (!coversTime(sample, at)) continue;
        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        sample.drawWithFit(ctx, { fit: 'fill' });
        this.sample = {
          timestamp: sample.timestamp,
          duration: sample.duration,
          canvas: ctx.canvas,
        };
        return ctx.canvas;
      } finally {
        sample.close();
      }
    }
    return;
  }

  dispose() {
    this.closed = true;
    void this.samples?.return().catch(() => {});
    this.input?.dispose();
    this.sample = undefined;
  }
}

/** 复用已授权的同一素材协议地址，失败时该轮播放继续用原生视频元素解码。 */
export class PlaybackFrames {
  private sequence: Sequence | undefined;
  private ratio = 0;
  private previous = -1;

  setPlaying(ratio: number) {
    if (ratio !== this.ratio) this.reset();
    this.ratio = typeof VideoDecoder !== 'undefined' ? ratio : 0;
  }

  private reset() {
    this.sequence?.dispose();
    this.sequence = undefined;
    this.previous = -1;
  }

  async read(video: VideoSource, at: number, signal: AbortSignal): Promise<Canvas | undefined> {
    if (!this.ratio || video.videoWidth / video.videoHeight !== this.ratio) return;
    if (this.previous >= 0 && (at < this.previous || at - this.previous > 0.5)) {
      if (at < this.previous) this.setPlaying(0);
      else this.reset();
      return;
    }
    const fresh = !this.sequence;
    const sequence = (this.sequence ??= new Sequence());
    this.previous = at;
    const canceled = AbortSignal.any([signal, AbortSignal.timeout(VIDEO_SEEK_TIMEOUT_MS)]);
    try {
      if (fresh) await awaitWithAbort(sequence.open(video, at), canceled);
      const image = await awaitWithAbort(sequence.read(at), canceled);
      if (image && this.sequence === sequence) return image;
    } catch {
      // 加速通道不支持的格式仍须走原有错误分类、代理回退和退避。
    }
    if (this.sequence === sequence) this.setPlaying(0);
    signal.throwIfAborted();
    return;
  }
}
