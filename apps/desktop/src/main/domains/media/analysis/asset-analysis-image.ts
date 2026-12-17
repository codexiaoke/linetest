import { rm } from 'node:fs/promises';
import type { AssetUnderstanding } from '@linetest/contracts';
import { CompositionAssetError } from '../engine/composition-assets.js';
import { ANALYSIS_INPUT_ARGS, runFfmpegProcess } from '../engine/ffmpeg-runner.js';
import { parseJpegDimensions } from '../engine/keyframe-extractor.js';
import { analyzeImageComposition, COMPOSITION_REVISION } from '../engine/shot-composition.js';
import { ANALYZER_REVISION, type AssetAnalysisCache } from './asset-analysis-cache.js';
import { analysisFfmpeg, withAnalysisSource } from './asset-analysis-source.js';
import type { AnalysisEntry, AssetAnalysisServiceOptions } from './asset-analysis-types.js';

// 只放行登记支持的单图解码器，不允许 image2 按文件名模式读取同目录其他图片。
// 在缩放前记录解码尺寸，离屏构图仅接收长边不超过 960 像素的 JPEG，不将图片副本写入清单。
async function decodeImage(ffmpeg: string, path: string, signal: AbortSignal) {
  const chunks: Buffer[] = [];
  let imageSize: AssetUnderstanding['imageSize'];
  const run = await runFfmpegProcess(
    ffmpeg,
    [
      ...ANALYSIS_INPUT_ARGS,
      '-f',
      'image2pipe',
      '-codec_whitelist',
      'mjpeg,png,webp',
      '-i',
      path,
      '-map',
      '0:v:0',
      '-vf',
      "showinfo=checksum=0,scale='min(960,iw)':'min(960,ih)':force_original_aspect_ratio=decrease:reset_sar=1",
      '-frames:v',
      '1',
      '-q:v',
      '3',
      '-c:v',
      'mjpeg',
      '-f',
      'image2pipe',
      'pipe:1',
    ],
    {
      signal,
      onStdout: (chunk) => chunks.push(chunk),
      onStderrLine(line) {
        const match = /^\[Parsed_showinfo_\d+ @ [^\]]+\].*\bs:(\d+)x(\d+)/u.exec(line);
        if (match) imageSize = { widthPx: Number(match[1]), heightPx: Number(match[2]) };
      },
    },
  );
  if (run.exitCode !== 0 || !imageSize) throw new Error('无法解码登记图片');
  const imageJpeg = Buffer.concat(chunks);
  parseJpegDimensions(imageJpeg);
  return { imageSize, imageJpeg };
}

/** 图片复用原件前后核验。模型不可用时仍发布已核实的原图尺寸，重试只补缺项。 */
export async function analyzeRegisteredImage(
  options: AssetAnalysisServiceOptions,
  cache: AssetAnalysisCache,
  entry: AnalysisEntry,
  input: { cached: AssetUnderstanding | undefined; signal: AbortSignal },
) {
  const { cached, signal } = input;
  const { asset } = entry;
  delete entry.compositionError;
  const { result, imageJpeg } = await withAnalysisSource(options, asset, signal, async (path) => {
    if (cached?.imageSize && cached.composition && (!options.describeVisual || cached.visualNote))
      return { result: cached, imageJpeg: undefined };
    const binary = await analysisFfmpeg(options.ffmpegPath(), signal);
    const decoded = await decodeImage(binary, path, signal);
    const result: AssetUnderstanding = cached
      ? { ...cached, imageSize: decoded.imageSize }
      : {
          kind: 'image',
          analyzerRevision: ANALYZER_REVISION,
          sha256: asset.sha256,
          imageSize: decoded.imageSize,
          shots: [],
          keyframes: [],
          audio: { hasAudio: false },
          transcript: { status: 'no_audio' },
          analyzedAt: new Date().toISOString(),
        };
    if (!result.composition) {
      try {
        result.composition = await analyzeImageComposition(decoded.imageJpeg, signal);
        result.compositionRevision = COMPOSITION_REVISION;
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof CompositionAssetError) entry.compositionError = error.message;
      }
    }
    return { result, imageJpeg: decoded.imageJpeg };
  });
  if (cached) {
    if (result !== cached) await cache.update(result, signal);
  } else {
    const staging = await cache.stage();
    try {
      await cache.publish(staging, result, undefined, signal);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }
  return { result, imageJpeg };
}
