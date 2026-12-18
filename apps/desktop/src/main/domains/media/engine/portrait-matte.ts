import { constants, lstatSync, mkdirSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { crc32 } from 'node:zlib';
import type { AssetMatteRequest, AssetRecord, RationalFps } from '@linetest/contracts';
import { awaitWithAbort } from '../../../infra/abort.js';
import { workPath } from '../../../infra/acp-policy.js';
import { writeFileAtomic } from '../../../infra/atomic-fs.js';
import type { VerifiedFfmpeg } from '../../../infra/media/ffmpeg-bin.js';
import { runWithRasterizer, type OffscreenPageCaller } from '../../../infra/rasterizer-port.js';
import { ANALYSIS_FORMATS } from '../analysis/asset-analysis-source.js';
import { readPngSize } from '../ingest/video-frame-extractor.js';
import { ANALYSIS_INPUT_ARGS, runFfmpegProcess } from './ffmpeg-runner.js';
import {
  loadVerifiedPortraitModel,
  portraitMatteModels,
  readPortraitMatteRuntime,
  type PortraitMatteVariant,
} from './portrait-matte-models.js';

/**
 * 只接收宿主授权并核验的原片路径。普通导出批次的 fps 滤镜会从批首重置相位，
 * 跨帧率素材随机跳转时可能与顺序解码相差一帧。抠像从关键帧开始解码，按目标时刻
 * 向上取整各帧显示时间，取仍在显示的最后一帧，原图与前景共享同一 PNG。
 */
export async function decodePortraitVideoFrame(input: {
  readonly file: string;
  readonly ffmpeg: VerifiedFfmpeg;
  readonly fps: RationalFps;
  readonly sourceFrame: number;
  readonly signal: AbortSignal;
}) {
  const { fps, sourceFrame, signal } = input;
  const chunks: Buffer[] = [];
  const seconds = (sourceFrame * fps.denominator) / fps.numerator;
  const args = [
    ...ANALYSIS_INPUT_ARGS,
    '-format_whitelist',
    ANALYSIS_FORMATS,
    '-ss',
    String(seconds),
    '-noaccurate_seek',
    '-i',
    input.file,
    '-map',
    '0:V:0',
    '-vf',
    `fps=${fps.numerator}/${fps.denominator}:start_time=0:round=up`,
    '-frames:v',
    '1',
    '-f',
    'image2pipe',
    '-vcodec',
    'png',
    '-',
  ];
  const result = await runFfmpegProcess(input.ffmpeg.command, args, {
    signal,
    onStdout: (chunk) => chunks.push(chunk),
  });
  if (result.exitCode !== 0) return;
  const imageBytes = Buffer.concat(chunks);
  const size = readPngSize(imageBytes);
  if (size) return { imageBytes, mimeType: 'image/png', ...size };
}

interface SourceImage {
  readonly imageBytes: Uint8Array;
  readonly mimeType: string;
}

/** 原图可由导出已解码帧提供，工作台视频则等磁盘缓存未命中后才在同页解码。 */
export type PortraitMatteFrameInput = {
  readonly directory?: string | undefined;
  readonly asset: Pick<AssetRecord, 'kind' | 'sha256'>;
  readonly sourceFrame: number;
  readonly fps?: RationalFps;
  readonly mode: AssetMatteRequest['matte'];
  readonly quality?: AssetMatteRequest['matteQuality'];
  readonly callPage?: OffscreenPageCaller | undefined;
  readonly signal: AbortSignal;
  readonly runtimeDir?: string;
  readonly runtimeBytes?: Uint8Array;
  readonly modelLoader?: (
    variant: PortraitMatteVariant,
    signal: AbortSignal,
  ) => Promise<Uint8Array>;
} & (SourceImage | { loadImage: (page: OffscreenPageCaller) => Promise<SourceImage> });

/** 画质仅由素材类别和场景显式参数确定，不按设备或访问顺序降档。 */
export function resolvePortraitMatteVariant(
  assetKind: 'image' | 'video',
  quality?: 'fast' | 'hair',
): PortraitMatteVariant {
  if (quality) return quality === 'fast' ? 'pphumanseg' : 'modnet';
  return assetKind === 'image' ? 'modnet' : 'pphumanseg';
}

/** 只接受既有图片加载器或视频解码器生成的本地位图，禁止把 URL 交给页面请求。 */
export function portraitMatteSource(dataUrl: string): SourceImage {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,/i.exec(dataUrl);
  if (!match?.[1]) throw new Error('人像抠像源帧格式无效');
  return { imageBytes: Buffer.from(dataUrl.slice(match[0].length), 'base64'), mimeType: match[1] };
}

const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex');
const inFlight = new Map<string, Promise<Uint8Array>>();
const pages = new WeakMap<OffscreenPageCaller, Map<PortraitMatteVariant, Promise<void>>>();

// PNG 签名和首个 IHDR 块共 33 字节。把帧率与像素原子写在同一文件，避免更换导出
// 帧率后同一帧号误用另一时刻的前景。读回时移除本服务的 tEXt 块，保持原始编码字节不变。
const afterHeader = 33;
const ratePrefix = Buffer.from('tEXtLinetestFPS\0');

function rateChunk(rate: string) {
  const payload = Buffer.concat([ratePrefix, Buffer.from(rate)]);
  const chunk = Buffer.alloc(payload.length + 8);
  chunk.writeUInt32BE(payload.length - 4);
  payload.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(payload), payload.length + 4);
  return chunk;
}

function cachedPixels(bytes: Buffer, rate: string) {
  if (!bytes.subarray(0, 8).equals(pngHeader)) return;
  const start = afterHeader + 4;
  if (!bytes.subarray(start, start + ratePrefix.length).equals(ratePrefix)) return bytes;
  const chunk = rateChunk(rate);
  const end = afterHeader + chunk.length;
  if (bytes.subarray(afterHeader, end).equals(chunk)) {
    return Buffer.concat([bytes.subarray(0, afterHeader), bytes.subarray(end)]);
  }
}

async function cachedFrame(path: string, signal: AbortSignal, rate: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('人像抠像缓存必须是独立文件');
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const actual = await file.stat();
    if (actual.ino !== stat.ino || actual.dev !== stat.dev || actual.nlink !== 1) {
      throw new Error('人像抠像缓存已被替换');
    }
    return cachedPixels(await file.readFile({ signal }), rate);
  } finally {
    await file.close();
  }
}

async function uploadModel(
  input: PortraitMatteFrameInput,
  page: OffscreenPageCaller,
  variant: PortraitMatteVariant,
) {
  const { signal, runtimeBytes, runtimeDir, modelLoader } = input;
  const runtime = runtimeBytes ?? (await readPortraitMatteRuntime(signal, runtimeDir));
  const model = modelLoader
    ? await modelLoader(variant, signal)
    : await loadVerifiedPortraitModel(portraitMatteModels[variant], signal);
  signal.throwIfAborted();
  await page('loadPortraitMatteModel', { runtime, model, variant });
}

async function compute(
  input: PortraitMatteFrameInput,
  page: OffscreenPageCaller,
  variant: PortraitMatteVariant,
) {
  const { imageBytes, mimeType } = 'loadImage' in input ? await input.loadImage(page) : input;
  // 记录在途上传而非裸档位。并发帧共享初始化，失败可重试，页面销毁不再保留模型字节。
  const loaded = pages.get(page) ?? new Map<PortraitMatteVariant, Promise<void>>();
  pages.set(page, loaded);
  let ready = loaded.get(variant);
  if (!ready) {
    ready = uploadModel(input, page, variant).catch((error) => {
      loaded.delete(variant);
      throw error;
    });
    loaded.set(variant, ready);
  }
  await awaitWithAbort(ready, input.signal);
  input.signal.throwIfAborted();
  const { pngBytes } = await page('computePortraitMatte', {
    imageBytes,
    mimeType,
    mode: input.mode,
    variant,
  });
  if (!Buffer.from(pngBytes.subarray(0, 8)).equals(pngHeader)) {
    throw new Error('人像抠像未返回有效的 PNG');
  }
  return pngBytes;
}

async function resolveFrame(
  input: PortraitMatteFrameInput,
  variant: PortraitMatteVariant,
  relative: string,
  rate: string,
) {
  const { signal, callPage, directory } = input;
  if (directory) {
    const cached = await cachedFrame(workPath(directory, relative), signal, rate);
    if (cached) return cached;
  }
  signal.throwIfAborted();
  const bytes = callPage
    ? await compute(input, callPage, variant)
    : await runWithRasterizer(
        { aspectRatio: '16:9', widthPx: 320, heightPx: 180 },
        signal,
        async (page) => {
          if (!page.callPage) throw new Error('离屏人像抠像不可用');
          return compute(input, page.callPage, variant);
        },
      );
  signal.throwIfAborted();
  if (directory) {
    // 推理期间目录可能发生变化，落盘前重新解析真实路径，拒绝所有目录别名和末端软链。
    const path = workPath(directory, relative);
    mkdirSync(dirname(path), { recursive: true });
    const stored =
      rate && bytes.length > afterHeader
        ? Buffer.concat([
            bytes.subarray(0, afterHeader),
            rateChunk(rate),
            bytes.subarray(afterHeader),
          ])
        : bytes;
    writeFileAtomic(workPath(directory, relative), stored);
  }
  return bytes;
}

/** 整数源帧与内容指纹决定唯一缓存项；不同作品不共享文件或在途推理。 */
export async function resolvePortraitMatteFrame(input: PortraitMatteFrameInput) {
  const { asset, directory, signal, mode } = input;
  signal.throwIfAborted();
  if (asset.kind !== 'image' && asset.kind !== 'video') throw new Error('仅图片和视频支持人像抠像');
  const frame = asset.kind === 'image' ? 0 : input.sourceFrame;
  if (!/^[a-f0-9]{64}$/i.test(asset.sha256) || !Number.isSafeInteger(frame) || frame < 0) {
    throw new Error('人像抠像素材指纹或帧号无效');
  }
  const variant = resolvePortraitMatteVariant(asset.kind, input.quality);
  // 高速视频抠像启用 RGB 导向滤波细化后升级缓存键，自动失效旧版模糊缓存而不影响 MODNet 缓存。
  const cacheDir =
    variant === 'pphumanseg'
      ? [asset.sha256, variant, mode, 'gf1'].join('-')
      : [asset.sha256, variant, mode].join('-');
  const relative = join('.linetest', 'cache', 'mattes', cacheDir, frame + '.png');
  const rate =
    asset.kind === 'video' && input.fps ? input.fps.numerator + '/' + input.fps.denominator : '';
  const key = directory && workPath(directory, relative) + '\0' + rate;
  let result = key ? inFlight.get(key) : undefined;
  if (!result) {
    result = resolveFrame(input, variant, relative, rate).finally(() => {
      if (key) inFlight.delete(key);
    });
    if (key) inFlight.set(key, result);
  }
  return { mimeType: 'image/png' as const, bytes: await awaitWithAbort(result, signal) };
}
