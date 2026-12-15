import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { TICKS_PER_SECOND } from '@linetest/contracts';
import {
  ANALYSIS_INPUT_ARGS,
  createAbortError,
  detectUnsupportedCodecError,
  extractStreamCodecName,
  runFfmpegProcess,
  summarizeFfmpegErrorTail,
  validateFfmpegAndSource,
} from './ffmpeg-runner.js';
import {
  DEFAULT_KEYFRAME_CONCURRENCY,
  DEFAULT_KEYFRAME_WIDTH_PX,
  MediaAnalysisError,
  type ExtractShotKeyframesOptions,
  type Shot,
  type ShotKeyframe,
} from './types.js';

/** JPEG 帧头标记（SOF0~SOF15，排除 DHT 0xC4、JPG 0xC8、DAC 0xCC）。 */
const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function isStandaloneJpegMarker(marker: number): boolean {
  return marker === 1 || (marker >= 0xd0 && marker <= 0xd8);
}

function readSofDimensions(
  jpeg: Buffer,
  offset: number,
  length: number,
): { widthPx: number; heightPx: number } | undefined {
  if (length < 7) return undefined;
  const heightPx = jpeg.readUInt16BE(offset + 3);
  const widthPx = jpeg.readUInt16BE(offset + 5);
  return widthPx && heightPx ? { widthPx, heightPx } : undefined;
}

/** 仅解析本次 FFmpeg 输出的 JPEG 段头，返回落盘像素尺寸，拒绝缺少结束标记的截断文件。 */
export function parseJpegDimensions(bytes: Uint8Array): { widthPx: number; heightPx: number } {
  const jpeg = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    jpeg.length < 4 ||
    jpeg.readUInt16BE(0) !== 0xffd8 ||
    jpeg.readUInt16BE(jpeg.length - 2) !== 0xffd9
  ) {
    throw new MediaAnalysisError('FFMPEG_FAILED', '生成的关键帧文件不是完整的 JPEG 图像');
  }
  let offset = 2;
  while (offset + 3 < jpeg.length && jpeg[offset] === 0xff) {
    while (jpeg[offset] === 0xff) offset++;
    if (offset + 2 >= jpeg.length) break;
    const marker = jpeg.readUInt8(offset++);
    if (marker === 0xda || marker === 0xd9) break;
    if (isStandaloneJpegMarker(marker)) continue;
    const length = jpeg.readUInt16BE(offset);
    if (length < 2 || offset + length > jpeg.length) break;
    if (JPEG_SOF_MARKERS.has(marker)) {
      const dims = readSofDimensions(jpeg, offset, length);
      if (dims) return dims;
      break;
    }
    offset += length;
  }
  throw new MediaAnalysisError('FFMPEG_FAILED', '无法从生成的关键帧 JPEG 中解析图像尺寸');
}

function validateShotList(shots: readonly Shot[]): void {
  const seenIndices = new Set<number>();
  for (const shot of shots) {
    if (!Number.isSafeInteger(shot.index) || shot.index < 0) {
      throw new MediaAnalysisError('INVALID_INPUT', '镜头序号必须是非负整数');
    }
    if (seenIndices.has(shot.index)) {
      throw new MediaAnalysisError('INVALID_INPUT', `存在重复的镜头序号：${shot.index}`);
    }
    seenIndices.add(shot.index);
    const validTicks =
      Number.isSafeInteger(shot.startTick) &&
      Number.isSafeInteger(shot.endTick) &&
      shot.startTick >= 0 &&
      shot.endTick > shot.startTick;
    if (!validTicks) {
      throw new MediaAnalysisError(
        'INVALID_INPUT',
        `镜头 #${shot.index} 的时间区间无效：[${shot.startTick}, ${shot.endTick})`,
      );
    }
  }
}

function validateKeyframeInputs(
  shots: readonly Shot[],
  options: ExtractShotKeyframesOptions,
): { widthPx: number; concurrency: number } {
  const { outputDir } = options;
  if (!isAbsolute(outputDir)) {
    throw new MediaAnalysisError('INVALID_INPUT', '关键帧输出目录必须是本机绝对路径');
  }
  const dirStat = statSync(outputDir, { throwIfNoEntry: false });
  if (dirStat && !dirStat.isDirectory()) {
    throw new MediaAnalysisError('INVALID_INPUT', `关键帧输出路径不是目录：${outputDir}`);
  }

  const widthPx = options.widthPx ?? DEFAULT_KEYFRAME_WIDTH_PX;
  if (!Number.isSafeInteger(widthPx) || widthPx < 2 || widthPx % 2 !== 0) {
    throw new MediaAnalysisError('INVALID_INPUT', '关键帧宽度必须是大于等于 2 的正偶数');
  }

  const concurrency = options.concurrency ?? DEFAULT_KEYFRAME_CONCURRENCY;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) {
    throw new MediaAnalysisError('INVALID_INPUT', '关键帧提取并发数必须是正整数');
  }

  validateShotList(shots);
  return { widthPx, concurrency };
}

interface SampleShotRequest {
  readonly ffmpegPath: string;
  readonly sourcePath: string;
  readonly shot: Shot;
  readonly signal: AbortSignal;
  readonly output: { path: string; widthPx: number } | { chunks: Buffer[] };
}

/**
 * 从镜头中点向前定位到可解码的关键帧。fps 滤镜用相邻源帧 PTS 判定在该刻度实际显示哪一帧，
 * 只输出一个采样点。即使中点落在很长的 VFR 帧内，也不会跨到下一个镜头。
 */
async function sampleShot(request: SampleShotRequest) {
  const { ffmpegPath, sourcePath, shot, signal, output } = request;
  const midpoint = shot.startTick + Math.floor((shot.endTick - shot.startTick) / 2);
  const seconds = (midpoint / TICKS_PER_SECOND).toFixed(6);
  const filters = [
    `settb=1/${TICKS_PER_SECOND}`,
    `trim=start_pts=${shot.startTick}:end_pts=${shot.endTick}`,
    'showinfo=checksum=0',
    `fps=${TICKS_PER_SECOND}:start_time=${seconds}:eof_action=pass`,
    'trim=end_frame=1',
    'path' in output
      ? `scale=${output.widthPx}:-2:reset_sar=1`
      : 'scale=960:960:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1:flags=bicubic+accurate_rnd+bitexact',
  ];
  let frameTick: number | undefined;
  let codec: string | undefined;
  const result = await runFfmpegProcess(
    ffmpegPath,
    [
      ...ANALYSIS_INPUT_ARGS,
      // 构图输入固定解码、缩放和 JPEG 编码线程数，避免随机器核数改变分片方式。
      ...('chunks' in output ? ['-threads', '1', '-filter_threads', '1'] : []),
      '-copyts',
      '-start_at_zero',
      '-noaccurate_seek',
      '-ss',
      seconds,
      '-i',
      sourcePath,
      '-map',
      '0:V:0',
      '-vf',
      filters.join(','),
      '-frames:v',
      '1',
      '-fps_mode',
      'passthrough',
      '-q:v',
      '3',
      ...('path' in output
        ? ['-update', '1', output.path]
        : ['-c:v', 'mjpeg', '-threads', '1', '-flags', '+bitexact', '-f', 'image2pipe', 'pipe:1']),
    ],
    {
      signal,
      ...('chunks' in output && { onStdout: (chunk: Buffer) => output.chunks.push(chunk) }),
      onStderrLine(line) {
        codec ??= extractStreamCodecName(line, 'video');
        const match = /^\[Parsed_showinfo_\d+ @ [^\]]+\]\s+n:\s*\d+\s+pts:\s*(-?\d+)/.exec(line);
        if (!match) return;
        const tick = Number(match[1]);
        // 延迟开始的视频轨在中点之前可能没有画面，fps 此时选用镜头内第一张可用帧。
        if (frameTick === undefined || tick <= midpoint) frameTick = tick;
      },
    },
  );
  if (result.exitCode !== 0 || frameTick === undefined) {
    const log = result.stderrHead + '\n' + result.stderrTail;
    const unsupported = detectUnsupportedCodecError(log, 'video', codec);
    if (unsupported) throw unsupported;
    if (/^Stream map .* matches no streams/m.test(log)) {
      throw new MediaAnalysisError('NOT_VIDEO', '该文件不包含视频轨，无法提取镜头关键帧');
    }
    throw new MediaAnalysisError(
      'FFMPEG_FAILED',
      `提取镜头 #${shot.index} 关键帧失败：${summarizeFfmpegErrorTail(result.stderrTail)}`,
    );
  }
  return frameTick;
}

/** 与代表帧按相同镜头边界和时刻采样。仅用于构图，不把高分辨率副本写入作品。 */
export async function extractCompositionFrame(
  ffmpeg: string,
  path: string,
  shot: Shot,
  signal: AbortSignal,
) {
  const chunks: Buffer[] = [];
  await sampleShot({ ffmpegPath: ffmpeg, sourcePath: path, shot, signal, output: { chunks } });
  const jpeg = Buffer.concat(chunks);
  parseJpegDimensions(jpeg);
  return jpeg;
}

async function extractSingleShotKeyframe(input: {
  ffmpegPath: string;
  sourcePath: string;
  shot: Shot;
  directory: string;
  widthPx: number;
  signal: AbortSignal;
}): Promise<ShotKeyframe> {
  const { ffmpegPath, sourcePath, shot, directory, widthPx, signal } = input;
  const path = join(directory, `shot-${String(shot.index).padStart(4, '0')}.jpg`);
  const frameTick = await sampleShot({
    ffmpegPath,
    sourcePath,
    shot,
    signal,
    output: { path, widthPx },
  });
  return {
    shotIndex: shot.index,
    tick: frameTick,
    path,
    ...parseJpegDimensions(readFileSync(path)),
  };
}

/**
 * 在调用方目录内为本次请求分配独立子目录，返回按输入顺序排列的 JPEG。
 * 所有 worker 结束后才交付路径。失败或取消时只清理本批次，不覆盖以往结果。
 */
export async function extractShotKeyframes(
  ffmpegPath: string,
  sourcePath: string,
  shots: readonly Shot[],
  options: ExtractShotKeyframesOptions,
): Promise<ShotKeyframe[]> {
  if (options.signal?.aborted) throw createAbortError(options.signal);
  validateFfmpegAndSource(ffmpegPath, sourcePath);
  const { widthPx, concurrency } = validateKeyframeInputs(shots, options);
  if (!shots.length) return [];
  mkdirSync(options.outputDir, { recursive: true });
  const directory = mkdtempSync(join(options.outputDir, 'shots-'));
  const failure = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, failure.signal])
    : failure.signal;
  const results: ShotKeyframe[] = [];
  const queue = shots.entries();
  async function worker() {
    for (const [index, shot] of queue) {
      if (signal.aborted) break;
      try {
        results[index] = await extractSingleShotKeyframe({
          ffmpegPath,
          sourcePath,
          shot,
          directory,
          widthPx,
          signal,
        });
      } catch (error) {
        failure.abort(error);
        break;
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, shots.length) }, worker));
    if (options.signal?.aborted) throw createAbortError(options.signal);
    failure.signal.throwIfAborted();
    return results;
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
