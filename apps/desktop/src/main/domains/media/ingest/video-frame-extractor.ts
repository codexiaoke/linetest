import { spawn } from 'node:child_process';
import { lstatSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { AssetRecord, RationalFps } from '@linetest/contracts';
import { frameToTickRange } from '@linetest/core';
import type { MediaSource } from '@linetest/scene-runtime';
import { canonicalPath, workPath } from '../../../infra/acp-policy.js';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import type { OffscreenControls } from '../../../infra/rasterizer-port.js';
import { fileDigest, mediaMime, sameFileIdentity, type FileIdentity } from './asset-ingest.js';
import { readReadyVideoProxy, verifyVideoProxyFileHash, type ProxyIndex } from './proxy-manager.js';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IEND = Buffer.from([
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

/** 从标准 PNG 的 IHDR 块解析像素宽高，避免为每段视频额外启动 ffprobe。 */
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

function runFfmpegPngPipe(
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

interface VerifiedVideoAsset {
  readonly asset: AssetRecord;
  readonly file: string;
  readonly mimeType: string;
  readonly proxy?: { index: ProxyIndex; identity: FileIdentity };
  size?: { widthPx: number; heightPx: number };
}

/** 代理以首帧归零。按原片显示刻度取不晚于目标的最后一帧，FFmpeg 精确 seek 须落在该帧起点。 */
function proxyFrameSeconds(index: ProxyIndex, sourceTick: number) {
  const ticks = index.sourceFrameTicks;
  const first = ticks[0] ?? 0;
  let low = 0;
  let high = ticks.length;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if ((ticks[mid] ?? first) <= sourceTick) low = mid;
    else high = mid;
  }
  return ((ticks[low] ?? first) - first) / index.ticksPerSecond;
}

/** 多帧质检期间缓存可能被后台替换，重新打开前只认本次已校验的独立文件。 */
function proxyUnchanged(entry: VerifiedVideoAsset) {
  if (!entry.proxy) return true;
  if (canonicalPath(entry.file) !== entry.file) return false;
  const stat = lstatSync(entry.file, { bigint: true, throwIfNoEntry: false });
  return stat?.isFile() && stat.nlink === 1n && sameFileIdentity(stat, entry.proxy.identity);
}

type CallPage = <K extends keyof OffscreenControls>(
  method: K,
  ...args: Parameters<OffscreenControls[K]>
) => Promise<Awaited<ReturnType<OffscreenControls[K]>>>;

/** `OffscreenVideoDecoder.decodeFrame` 解码参数。 */
export interface DecodeVideoFrameRequest {
  readonly assetId: string;
  readonly sourceFrame: number;
  readonly fps: Readonly<RationalFps>;
  readonly purpose: 'inspect' | 'export';
  readonly signal: AbortSignal;
  readonly ffmpeg?: VerifiedFfmpeg | undefined;
  readonly callPage?: CallPage | undefined;
}

/**
 * 离屏视频/录屏源帧解码器：
 * - 优先走经 LGPL 校验的 FFmpeg，顺序导出时按批次连续抽帧，单帧质检时精确 seek，并维护有界 LRU 缓存；
 * - 无外部 FFmpeg 时回退到离屏 Chromium 内的 WebCodecs/<video> 取帧；
 * - 严格遵守安全边界：外部路径仅在用户主动导出（allowExternal=true）且内容指纹匹配后允许读取。
 */
export class OffscreenVideoDecoder {
  private readonly videos = new Map<string, VerifiedVideoAsset>();
  private readonly cache = new Map<string, string>();
  private readonly uploadedToPage = new Set<string>();
  private readonly maxCacheEntries = 64;
  private readonly batchSize = 24;

  private async registerExternalProxy(
    asset: AssetRecord,
    directory: string,
    signal: AbortSignal,
  ): Promise<void> {
    // 质检只查作品内已有的代理，不探测外部原件，也不触发代理重建。
    try {
      const ready = readReadyVideoProxy(directory, asset);
      if (!ready?.index.proxySha256) return;
      const { proxyPath, index } = ready;
      const checked = await verifyVideoProxyFileHash(
        proxyPath,
        ready.index.proxySha256,
        index.proxySizeBytes,
        { signal },
      );
      if (checked.status !== 'ok') return;
      this.videos.set(asset.id, {
        asset,
        file: proxyPath,
        mimeType: 'video/mp4',
        proxy: { index, identity: checked.identity },
        size: { widthPx: index.sourceWidthPx, heightPx: index.sourceHeightPx },
      });
    } catch {
      // 丢失、越界或损坏的代理均由合成时按实际命中的图层报告占位。
      signal.throwIfAborted();
    }
  }

  async register(
    asset: AssetRecord,
    directory: string,
    allowExternal: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    if (asset.kind !== 'video') return;
    if (asset.location.kind === 'external' && !allowExternal) {
      await this.registerExternalProxy(asset, directory, signal);
      return;
    }
    const file =
      asset.location.kind === 'archived'
        ? workPath(directory, asset.location.path)
        : asset.location.path;
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) return;
    if (asset.location.kind === 'archived' && stat.nlink !== 1)
      throw new Error('视频素材必须是作品内的独立文件');
    if (asset.location.kind === 'external') {
      const digest = await fileDigest(file, signal);
      signal.throwIfAborted();
      if (digest !== asset.sha256) throw new Error('素材内容与登记指纹不符：' + asset.id);
    }
    const mimeType = mediaMime(file) ?? 'video/mp4';
    this.videos.set(asset.id, { asset, file, mimeType });
  }

  has(assetId: string): boolean {
    return this.videos.has(assetId);
  }

  knownSize(assetId: string): MediaSource | undefined {
    const entry = this.videos.get(assetId);
    if (!entry?.size) return undefined;
    return {
      ...entry.size,
      ...(entry.asset.durationTicks !== undefined
        ? { durationTicks: entry.asset.durationTicks }
        : {}),
    };
  }

  private remember(key: string, dataUrl: string) {
    this.cache.delete(key);
    this.cache.set(key, dataUrl);
    if (this.cache.size > this.maxCacheEntries) {
      const oldest = this.cache.keys().next();
      if (!oldest.done) this.cache.delete(oldest.value);
    }
  }

  private async decodeFfmpegBatch(
    entry: VerifiedVideoAsset,
    seconds: number,
    request: DecodeVideoFrameRequest & { ffmpeg: VerifiedFfmpeg },
  ): Promise<string | undefined> {
    const { assetId, sourceFrame, fps, signal, ffmpeg } = request;
    // 顺序导出时一次性抽取一小段连续帧，大幅减少 FFmpeg 进程启动次数。
    const raw = await runFfmpegPngPipe(
      ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        String(Math.max(0, seconds)),
        '-i',
        entry.file,
        '-vf',
        `fps=${fps.numerator}/${fps.denominator}`,
        '-frames:v',
        String(this.batchSize),
        '-f',
        'image2pipe',
        '-vcodec',
        'png',
        '-',
      ],
      signal,
    );
    const frames = splitPngStream(raw);
    const first = frames[0];
    if (!first) return undefined;
    const firstSize = readPngSize(first);
    if (firstSize) entry.size = firstSize;
    for (const [i, buf] of frames.entries()) {
      this.remember(
        assetId + ':' + (sourceFrame + i),
        'data:image/png;base64,' + buf.toString('base64'),
      );
    }
    return this.cache.get(assetId + ':' + sourceFrame);
  }

  private async decodeFfmpegSingle(
    entry: VerifiedVideoAsset,
    seconds: number,
    key: string,
    options: { ffmpeg: VerifiedFfmpeg; signal: AbortSignal },
  ): Promise<string | undefined> {
    if (!proxyUnchanged(entry)) return undefined;
    const single = await runFfmpegPngPipe(
      options.ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        String(Math.max(0, seconds)),
        ...(entry.proxy ? ['-f', 'mov', '-protocol_whitelist', 'file'] : []),
        '-i',
        entry.file,
        '-frames:v',
        '1',
        '-f',
        'image2pipe',
        '-vcodec',
        'png',
        '-',
      ],
      options.signal,
    );
    const [frame] = splitPngStream(single);
    if (!frame) return undefined;
    const size = readPngSize(frame);
    if (size && !entry.proxy) entry.size = size;
    const dataUrl = 'data:image/png;base64,' + frame.toString('base64');
    this.remember(key, dataUrl);
    return dataUrl;
  }

  private async decodeWithFfmpeg(
    entry: VerifiedVideoAsset,
    seconds: number,
    key: string,
    request: DecodeVideoFrameRequest & { ffmpeg: VerifiedFfmpeg },
  ): Promise<string | undefined> {
    try {
      if (request.purpose === 'export') {
        const hit = await this.decodeFfmpegBatch(entry, seconds, request);
        if (hit) return hit;
      }
      // 单帧抽检或批次在片尾不足时，按精确时刻单帧兜底（若超片尾则回退末帧）。
      return await this.decodeFfmpegSingle(entry, seconds, key, {
        ffmpeg: request.ffmpeg,
        signal: request.signal,
      });
    } catch (error) {
      request.signal.throwIfAborted();
      void error;
      return undefined;
    }
  }

  private async decodeWithPage(
    entry: VerifiedVideoAsset,
    seconds: number,
    key: string,
    options: { assetId: string; callPage: CallPage; signal: AbortSignal },
  ): Promise<string | undefined> {
    const { assetId, callPage, signal } = options;
    try {
      if (!this.uploadedToPage.has(assetId)) {
        if (!proxyUnchanged(entry)) return undefined;
        const bytes = await readFile(entry.file, { signal });
        await callPage('loadVideoAsset', assetId, entry.mimeType, bytes.toString('base64'));
        this.uploadedToPage.add(assetId);
      }
      const decoded = await callPage('decodeVideoFrame', assetId, seconds);
      // 画布超出浏览器上限时 toDataURL 会返回空的 data:,，不能把它当作可合成的帧。
      if (!decoded.dataUrl.startsWith('data:image/png;base64,')) return undefined;
      if (!entry.proxy && decoded.widthPx > 0 && decoded.heightPx > 0) {
        entry.size = { widthPx: decoded.widthPx, heightPx: decoded.heightPx };
      }
      this.remember(key, decoded.dataUrl);
      return decoded.dataUrl;
    } catch (error) {
      signal.throwIfAborted();
      void error;
      return undefined;
    }
  }

  async decodeFrame(request: DecodeVideoFrameRequest): Promise<string | undefined> {
    const { assetId, sourceFrame, fps, purpose, signal, ffmpeg, callPage } = request;
    const entry = this.videos.get(assetId);
    if (!entry) return undefined;
    // 即使调用方复用同一解码器，质检和导出也不能混用外部原片与代理的缓存。
    const externalPurpose = entry.proxy ? 'inspect' : 'export';
    if (entry.asset.location.kind === 'external' && purpose !== externalPurpose) return undefined;
    const key = assetId + ':' + sourceFrame;
    const cached = this.cache.get(key);
    if (cached) {
      this.remember(key, cached);
      return cached;
    }
    const seconds = entry.proxy
      ? proxyFrameSeconds(entry.proxy.index, frameToTickRange(sourceFrame, fps).startTick)
      : (sourceFrame * fps.denominator) / fps.numerator;
    if (ffmpeg) {
      const decoded = await this.decodeWithFfmpeg(entry, seconds, key, { ...request, ffmpeg });
      if (decoded || !callPage) return decoded;
    }
    if (callPage) {
      return this.decodeWithPage(entry, seconds, key, { assetId, callPage, signal });
    }
    return undefined;
  }
}
