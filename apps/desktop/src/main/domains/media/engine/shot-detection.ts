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

const IMAGE_DEMUXERS = new Set(['image2', 'image2pipe', 'mjpeg', 'gif', 'apng', 'ico']);

interface ShotStderrState {
  imageContainer: boolean;
  timeBaseNumerator: number;
  timeBaseDenominator: number;
  containerDurationSeconds: number | undefined;
  videoCodec: string | undefined;
  frameCount: number;
  lastPts: number | undefined;
  lastDuration: number | undefined;
  lastFrameDelta: number | undefined;
  pendingCutScore: number | undefined;
  readonly rawCuts: RawSceneCut[];
}

function toShotTicks(state: ShotStderrState, pts: number): number {
  return Math.round((pts * state.timeBaseNumerator * TICKS_PER_SECOND) / state.timeBaseDenominator);
}

function parseShotHeaderLine(line: string, state: ShotStderrState): void {
  if (line.startsWith('Input #0,')) {
    const demuxers = /^Input #0, ([^ ]+), from /.exec(line)?.[1]?.split(',') ?? [];
    state.imageContainer = demuxers.some(
      (name) => name.endsWith('_pipe') || IMAGE_DEMUXERS.has(name),
    );
  }
  const timeBase = /^\[Parsed_showinfo_\d+ @ [^\]]+\] config in time_base:\s*(\d+)\/(\d+)/.exec(
    line,
  );
  if (timeBase) {
    state.timeBaseNumerator = Number(timeBase[1]);
    state.timeBaseDenominator = Number(timeBase[2]);
  }
  if (state.containerDurationSeconds === undefined) {
    const durationMatch = /^\s*Duration:\s*([^,\s]+)/.exec(line);
    if (durationMatch?.[1] && durationMatch[1] !== 'N/A') {
      state.containerDurationSeconds = parseHmsTimestampSeconds(durationMatch[1]);
    }
  }
  state.videoCodec ??= extractStreamCodecName(line, 'video');
}

function parseShotFrameLine(line: string, state: ShotStderrState): void {
  const scdetMatch =
    /\[Parsed_scdet_\d+ @ [^\]]+\]\s+lavfi\.scd\.score:\s*([0-9.]+),\s*lavfi\.scd\.time:\s*([0-9.eE+-]+)/.exec(
      line,
    );
  if (scdetMatch?.[1]) {
    const score = Number(scdetMatch[1]);
    if (Number.isFinite(score)) state.pendingCutScore = score;
    return;
  }

  const showinfoMatch = /\[Parsed_showinfo_\d+ @ [^\]]+\]\s+n:\s*(\d+)\s+pts:\s*(-?\d+)\b/.exec(
    line,
  );
  if (!showinfoMatch?.[2]) return;
  const pts = Number(showinfoMatch[2]);
  if (!Number.isSafeInteger(pts)) return;

  if (state.lastPts !== undefined && pts > state.lastPts) {
    state.lastFrameDelta = pts - state.lastPts;
  }
  state.lastPts = pts;
  state.frameCount += 1;

  const durationMatch = /\bduration:\s*(\d+)\b/.exec(line);
  state.lastDuration = Number(durationMatch?.[1]);
  if (state.pendingCutScore !== undefined) {
    state.rawCuts.push({ tick: toShotTicks(state, pts), score: state.pendingCutScore });
    state.pendingCutScore = undefined;
  }
}

function assertShotDetectionSuccess(
  runResult: { exitCode: number | null; stderrHead: string; stderrTail: string },
  state: ShotStderrState,
): void {
  const stderrCombined = `${runResult.stderrHead}\n${runResult.stderrTail}`;
  if (runResult.exitCode !== 0) {
    const codecError = detectUnsupportedCodecError(stderrCombined, 'video', state.videoCodec);
    if (codecError) throw codecError;
    const noVideoStream =
      /^Stream map .* matches no streams/m.test(stderrCombined) && state.videoCodec === undefined;
    if (noVideoStream) {
      throw new MediaAnalysisError('NOT_VIDEO', '该文件不包含视频轨，无法执行镜头切分');
    }
    throw new MediaAnalysisError(
      'FFMPEG_FAILED',
      `FFmpeg 镜头切分失败（退出码 ${String(runResult.exitCode)}）：${summarizeFfmpegErrorTail(runResult.stderrTail)}`,
    );
  }
  if (
    state.frameCount === 0 ||
    state.lastPts === undefined ||
    !state.timeBaseNumerator ||
    !state.timeBaseDenominator
  ) {
    const codecError = detectUnsupportedCodecError(stderrCombined, 'video', state.videoCodec);
    if (codecError) throw codecError;
    throw new MediaAnalysisError('FFMPEG_FAILED', '未能从视频中解码出任何有效帧，无法执行镜头切分');
  }
  if (state.imageContainer && state.frameCount === 1) {
    throw new MediaAnalysisError('NOT_VIDEO', '该文件为静态图片，无法执行镜头切分');
  }
}

function resolveVideoDurationTicks(state: ShotStderrState): number {
  const lastPts = state.lastPts ?? 0;
  if (state.lastDuration !== undefined && state.lastDuration > 0) {
    return toShotTicks(state, lastPts + state.lastDuration);
  }
  if (state.lastFrameDelta !== undefined && state.lastFrameDelta > 0) {
    return toShotTicks(state, lastPts + state.lastFrameDelta);
  }
  if (state.containerDurationSeconds !== undefined && state.containerDurationSeconds > 0) {
    return Math.max(
      toShotTicks(state, lastPts) + 1,
      Math.round(state.containerDurationSeconds * TICKS_PER_SECOND),
    );
  }
  throw new MediaAnalysisError('FFMPEG_FAILED', '无法确定视频有效时长，无法完成镜头切分');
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

  const state: ShotStderrState = {
    imageContainer: false,
    timeBaseNumerator: 0,
    timeBaseDenominator: 0,
    containerDurationSeconds: undefined,
    videoCodec: undefined,
    frameCount: 0,
    lastPts: undefined,
    lastDuration: undefined,
    lastFrameDelta: undefined,
    pendingCutScore: undefined,
    rawCuts: [],
  };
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
    `scale=320:-2,scdet=t=${threshold},showinfo=checksum=0`,
    '-f',
    'null',
    '-',
  ];

  const runResult = await runFfmpegProcess(ffmpegPath, args, {
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    onStderrLine: (line) => {
      parseShotHeaderLine(line, state);
      parseShotFrameLine(line, state);
    },
  });

  assertShotDetectionSuccess(runResult, state);
  return buildShotsFromCuts(resolveVideoDurationTicks(state), state.rawCuts, minShotDurationTicks);
}
