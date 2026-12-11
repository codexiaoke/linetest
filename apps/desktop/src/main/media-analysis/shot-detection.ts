import { TICKS_PER_SECOND } from '@linetest/contracts';
import {
  ANALYSIS_INPUT_ARGS,
  createAbortError,
  detectUnsupportedCodecError,
  extractStreamCodecName,
  parseHmsTimestampSeconds,
  runFfmpegProcess,
  summarizeFfmpegErrorTail,
  validateFfmpegAndSource,
} from './ffmpeg-runner.js';
import {
  DEFAULT_MIN_SHOT_DURATION_TICKS,
  DEFAULT_SHOT_DETECTION_THRESHOLD,
  MediaAnalysisError,
  type DetectShotsOptions,
  type Shot,
} from './types.js';

/** `scdet` 检出的原始切点（基于容器起点归零后的精确整数 ticks）。 */
export interface RawSceneCut {
  readonly tick: number;
  readonly score: number;
}

/** 将切点按素材刻度归并，消除不足最短时长的弱边界，首尾始终覆盖完整视频。 */
export function buildShotsFromCuts(
  durationTicks: number,
  rawCuts: readonly RawSceneCut[],
  minShotDurationTicks: number = DEFAULT_MIN_SHOT_DURATION_TICKS,
): Shot[] {
  if (!Number.isSafeInteger(durationTicks) || durationTicks <= 0) {
    throw new MediaAnalysisError('INVALID_INPUT', '视频时长必须是正整数 ticks');
  }
  if (!Number.isSafeInteger(minShotDurationTicks) || minShotDurationTicks <= 0) {
    throw new MediaAnalysisError('INVALID_INPUT', '最短镜头时长必须是正整数 ticks');
  }

  const boundaries: RawSceneCut[] = [{ tick: 0, score: 0 }];
  const sortedCuts = rawCuts
    .filter((cut) => Number.isSafeInteger(cut.tick) && cut.tick > 0 && cut.tick < durationTicks)
    .sort((a, b) => a.tick - b.tick || b.score - a.score);
  // 从左向右保留强边界。太靠近片头或片尾的切点只能并入唯一邻居。
  for (const cut of sortedCuts) {
    const previous = boundaries.at(-1);
    if (!previous || durationTicks - cut.tick < minShotDurationTicks) continue;
    if (cut.tick - previous.tick >= minShotDurationTicks) {
      boundaries.push(cut);
    } else if (previous.tick > 0 && cut.score > previous.score) {
      boundaries[boundaries.length - 1] = cut;
    }
  }
  return boundaries.map((cut, index) => ({
    index,
    startTick: cut.tick,
    endTick: boundaries[index + 1]?.tick ?? durationTicks,
    score: cut.score,
  }));
}

function validateDetectShotsOptions(options: DetectShotsOptions): {
  threshold: number;
  minShotDurationTicks: number;
} {
  const threshold = options.threshold ?? DEFAULT_SHOT_DETECTION_THRESHOLD;
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
    throw new MediaAnalysisError('INVALID_INPUT', '镜头切分阈值必须是 0 到 100 之间的有限数值');
  }
  const minShotDurationTicks = options.minShotDurationTicks ?? DEFAULT_MIN_SHOT_DURATION_TICKS;
  if (!Number.isSafeInteger(minShotDurationTicks) || minShotDurationTicks <= 0) {
    throw new MediaAnalysisError('INVALID_INPUT', '最短镜头时长必须是正整数 ticks');
  }
  return { threshold, minShotDurationTicks };
}

/**
 * 使用 FFmpeg `scdet` 滤镜对视频执行镜头切分。
 *
 * 实现要点：
 * - 先经 `scale=320:-2` 缩放到宽 320 再做 `scdet` 检测以提升解码分析吞吐；
 * - 通过 showinfo 读取滤镜时间基和真实 PTS。帧结束时间先在源时间基内相加，再一次性换算为整数 ticks。
 * - 对纯图片、纯音频或当前 FFmpeg 无法解码的编码（如 AV1）抛出带明确中文原因的 `MediaAnalysisError`。
 */
export async function detectShots(
  ffmpegPath: string,
  sourcePath: string,
  options: DetectShotsOptions = {},
): Promise<Shot[]> {
  if (options.signal?.aborted) throw createAbortError(options.signal);
  validateFfmpegAndSource(ffmpegPath, sourcePath);
  const { threshold, minShotDurationTicks } = validateDetectShotsOptions(options);

  let imageContainer = false;
  let timeBaseNumerator = 0;
  let timeBaseDenominator = 0;
  let containerDurationSeconds: number | undefined;
  let videoCodec: string | undefined;
  let frameCount = 0;
  let lastPts: number | undefined;
  let lastDuration: number | undefined;
  let lastFrameDelta: number | undefined;
  let pendingCutScore: number | undefined;
  const rawCuts: RawSceneCut[] = [];

  const toTicks = (pts: number) =>
    Math.round((pts * timeBaseNumerator * TICKS_PER_SECOND) / timeBaseDenominator);
  const filterGraph = `scale=320:-2,scdet=t=${threshold},showinfo=checksum=0`;
  const args = [
    ...ANALYSIS_INPUT_ARGS,
    '-copyts',
    '-start_at_zero',
    '-i',
    sourcePath,
    '-map',
    '0:V:0',
    '-an',
    '-fps_mode',
    'passthrough',
    '-vf',
    filterGraph,
    '-f',
    'null',
    '-',
  ];

  const runResult = await runFfmpegProcess(ffmpegPath, args, {
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    onStderrLine: (line) => {
      if (line.startsWith('Input #0,')) {
        const demuxers = /^Input #0, ([^ ]+), from /.exec(line)?.[1]?.split(',') ?? [];
        imageContainer = demuxers.some(
          (name) =>
            name.endsWith('_pipe') ||
            ['image2', 'image2pipe', 'mjpeg', 'gif', 'apng', 'ico'].includes(name),
        );
      }
      const timeBase = /^\[Parsed_showinfo_\d+ @ [^\]]+\] config in time_base:\s*(\d+)\/(\d+)/.exec(
        line,
      );
      if (timeBase) {
        timeBaseNumerator = Number(timeBase[1]);
        timeBaseDenominator = Number(timeBase[2]);
      }
      if (containerDurationSeconds === undefined) {
        const durationMatch = /^\s*Duration:\s*([^,\s]+)/.exec(line);
        if (durationMatch?.[1] && durationMatch[1] !== 'N/A') {
          containerDurationSeconds = parseHmsTimestampSeconds(durationMatch[1]);
        }
      }

      if (videoCodec === undefined) {
        videoCodec = extractStreamCodecName(line, 'video');
      }

      const scdetMatch =
        /\[Parsed_scdet_\d+ @ [^\]]+\]\s+lavfi\.scd\.score:\s*([0-9.]+),\s*lavfi\.scd\.time:\s*([0-9.eE+-]+)/.exec(
          line,
        );
      if (scdetMatch?.[1]) {
        const score = Number(scdetMatch[1]);
        if (Number.isFinite(score)) {
          pendingCutScore = score;
        }
        return;
      }

      const showinfoMatch = /\[Parsed_showinfo_\d+ @ [^\]]+\]\s+n:\s*(\d+)\s+pts:\s*(-?\d+)\b/.exec(
        line,
      );
      if (!showinfoMatch?.[2]) return;

      const pts = Number(showinfoMatch[2]);
      if (!Number.isSafeInteger(pts)) return;

      if (lastPts !== undefined && pts > lastPts) {
        lastFrameDelta = pts - lastPts;
      }
      lastPts = pts;
      frameCount += 1;

      const durationMatch = /\bduration:\s*(\d+)\b/.exec(line);
      lastDuration = Number(durationMatch?.[1]);
      if (pendingCutScore !== undefined) {
        rawCuts.push({ tick: toTicks(pts), score: pendingCutScore });
        pendingCutScore = undefined;
      }
    },
  });

  const stderrCombined = `${runResult.stderrHead}\n${runResult.stderrTail}`;
  if (runResult.exitCode !== 0) {
    const codecError = detectUnsupportedCodecError(stderrCombined, 'video', videoCodec);
    if (codecError) throw codecError;

    const noVideoStream =
      /^Stream map .* matches no streams/m.test(stderrCombined) && videoCodec === undefined;
    if (noVideoStream) {
      throw new MediaAnalysisError('NOT_VIDEO', '该文件不包含视频轨，无法执行镜头切分');
    }

    throw new MediaAnalysisError(
      'FFMPEG_FAILED',
      `FFmpeg 镜头切分失败（退出码 ${String(runResult.exitCode)}）：${summarizeFfmpegErrorTail(runResult.stderrTail)}`,
    );
  }

  if (frameCount === 0 || lastPts === undefined || !timeBaseNumerator || !timeBaseDenominator) {
    const codecError = detectUnsupportedCodecError(stderrCombined, 'video', videoCodec);
    if (codecError) throw codecError;
    throw new MediaAnalysisError('FFMPEG_FAILED', '未能从视频中解码出任何有效帧，无法执行镜头切分');
  }

  if (imageContainer && frameCount === 1) {
    throw new MediaAnalysisError('NOT_VIDEO', '该文件为静态图片，无法执行镜头切分');
  }

  let durationTicks: number;
  if (lastDuration !== undefined && lastDuration > 0) {
    durationTicks = toTicks(lastPts + lastDuration);
  } else if (lastFrameDelta !== undefined && lastFrameDelta > 0) {
    durationTicks = toTicks(lastPts + lastFrameDelta);
  } else if (containerDurationSeconds !== undefined && containerDurationSeconds > 0) {
    durationTicks = Math.max(
      toTicks(lastPts) + 1,
      Math.round(containerDurationSeconds * TICKS_PER_SECOND),
    );
  } else {
    throw new MediaAnalysisError('FFMPEG_FAILED', '无法确定视频有效时长，无法完成镜头切分');
  }

  return buildShotsFromCuts(durationTicks, rawCuts, minShotDurationTicks);
}
