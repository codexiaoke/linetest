import { spawn } from 'node:child_process';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Buffer.from([
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

/** 从标准 PNG 的 IHDR 块解析像素宽高，以解码后的实际显示尺寸合成。 */
export function readPngSize(bytes: Buffer): { widthPx: number; heightPx: number } | undefined {
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIG)) return undefined;
  const widthPx = bytes.readUInt32BE(16);
  const heightPx = bytes.readUInt32BE(20);
  if (widthPx > 0 && heightPx > 0) return { widthPx, heightPx };
  return undefined;
}

/** 将 FFmpeg image2pipe 连续输出的 PNG 字节流精确切分为逐帧 Buffer。 */
export function splitPngStream(stream: Buffer): Buffer[] {
  const frames: Buffer[] = [];
  let offset = 0;
  while (offset < stream.length) {
    const start = stream.indexOf(PNG_SIG, offset);
    if (start < 0) break;
    const endMarker = stream.indexOf(PNG_IEND, start + PNG_SIG.length);
    if (endMarker < 0) break;
    const end = endMarker + PNG_IEND.length;
    frames.push(stream.subarray(start, end));
    offset = end;
  }
  return frames;
}

/** 进程与本次抽帧共用取消信号，终止或退出后解除监听。 */
export function runFfmpegPngPipe(
  ffmpeg: VerifiedFfmpeg,
  args: string[],
  signal: AbortSignal,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(ffmpeg.command, args, {
      windowsHide: true,
      env: ffmpeg.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const chunks: Buffer[] = [];
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4096);
    });
    const onAbort = () => {
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 300).unref();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (error) => {
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      if (code !== 0) {
        reject(new Error('FFmpeg 抽帧失败：' + (stderr.trim() || String(code))));
        return;
      }
      resolve(Buffer.concat(chunks));
    });
  });
}

/** 离屏视频帧缓存配置，兼顾多路内嵌素材并发导出命中率与峰值内存上限。 */
export interface VideoFrameCacheOptions {
  readonly minEntries?: number;
  readonly maxEntries?: number;
  readonly entriesPerVideo?: number;
  readonly maxBytes?: number;
  readonly recentWindow?: number;
  readonly maxSequentialStep?: number;
}

/**
 * 离屏视频帧有界 LRU 缓存：
 * - 按当前活跃视频素材数动态扩容条目上限，避免多路 `lt-asset://` 同屏导出时批量解码互相顶出造成缓存抖动；
 * - 跟踪单素材最近访问的源帧号集合，仅在连续前进（含倍速与快门邻帧）时触发批量抽帧，静止定格走单帧常驻；
 * - 以估算字节预算兜底，防止超高分辨率素材无界占用内存。
 */
export class VideoFrameCache {
  private readonly entries = new Map<string, { dataUrl: string; bytes: number }>();
  private readonly recentFrames = new Map<string, number[]>();
  private readonly minEntries: number;
  private readonly maxEntries: number;
  private readonly entriesPerVideo: number;
  private readonly maxBytes: number;
  private readonly recentWindow: number;
  private readonly maxSequentialStep: number;
  private totalBytes = 0;

  constructor(options: VideoFrameCacheOptions = {}) {
    this.minEntries = options.minEntries ?? 64;
    this.maxEntries = options.maxEntries ?? 384;
    this.entriesPerVideo = options.entriesPerVideo ?? 28;
    this.maxBytes = options.maxBytes ?? 384 * 1024 * 1024;
    this.recentWindow = options.recentWindow ?? 6;
    this.maxSequentialStep = options.maxSequentialStep ?? 4;
  }

  get size(): number {
    return this.entries.size;
  }

  /** 读取命中帧并刷新 LRU 热度，同时记录源帧号使批次末尾无缝衔接下一批连续抽帧。 */
  get(key: string, assetId: string, sourceFrame: number): string | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    this.entries.delete(key);
    this.entries.set(key, hit);
    this.recordAccess(assetId, sourceFrame);
    return hit.dataUrl;
  }

  /** 判断本次未命中是否属于同一素材的顺序推进（静止定格 `?at=` 与随机跳转返回 false，只走单帧抽帧）。 */
  shouldBatchOnMiss(assetId: string, sourceFrame: number): boolean {
    const recent = this.recentFrames.get(assetId);
    const sequential = Boolean(
      recent?.some((prev) => sourceFrame > prev && sourceFrame - prev <= this.maxSequentialStep),
    );
    this.recordAccess(assetId, sourceFrame);
    return sequential;
  }

  /** 写入缓存并按活跃视频数量和字节预算淘汰最冷条目，但保留当前帧工作集下限。 */
  remember(key: string, dataUrl: string, activeVideos: number): void {
    const existing = this.entries.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.entries.delete(key);
    }
    const bytes = dataUrl.length;
    this.entries.set(key, { dataUrl, bytes });
    this.totalBytes += bytes;
    this.evict(activeVideos);
  }

  private recordAccess(assetId: string, sourceFrame: number): void {
    const list = this.recentFrames.get(assetId) ?? [];
    const existingIndex = list.indexOf(sourceFrame);
    if (existingIndex >= 0) list.splice(existingIndex, 1);
    list.push(sourceFrame);
    if (list.length > this.recentWindow) list.shift();
    this.recentFrames.set(assetId, list);
  }

  private evict(activeVideos: number): void {
    const videos = Math.max(1, activeVideos);
    const entryLimit = Math.max(
      this.minEntries,
      Math.min(this.maxEntries, videos * this.entriesPerVideo),
    );
    const floorEntries = Math.max(16, Math.min(entryLimit, videos * 2));
    while (
      this.entries.size > entryLimit ||
      (this.totalBytes > this.maxBytes && this.entries.size > floorEntries)
    ) {
      const oldest = this.entries.entries().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value[0]);
      this.totalBytes -= oldest.value[1].bytes;
    }
  }
}
