import { TICKS_PER_SECOND } from '@linetest/contracts';
import { detectAudioBeats } from './beat-detection.js';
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
  DEFAULT_MIN_SILENCE_SECONDS,
  DEFAULT_SILENCE_THRESHOLD_DB,
  MediaAnalysisError,
  type AnalyzeAudioOptions,
  type AudioAnalysisResult,
  type SilenceRange,
} from './types.js';

/** `ebur128` 汇总块解析状态机，按节识别避免把 `Threshold` 误认成目标指标。 */
type Ebur128SummarySection = 'none' | 'root' | 'integrated' | 'range' | 'true_peak';

function parseEbur128Number(rawValue: string): number | undefined {
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === '-inf' || normalized === '-infinity') {
    return -Infinity;
  }
  if (normalized === 'inf' || normalized === '+inf' || normalized === 'infinity') {
    return Infinity;
  }
  const value = Number(normalized);
  return Number.isNaN(value) ? undefined : value;
}

function secondsToTicks(seconds: number): number {
  return Math.max(0, Math.round(seconds * TICKS_PER_SECOND));
}

function validateAudioOptions(options: AnalyzeAudioOptions): {
  silenceThresholdDb: number;
  minSilenceSeconds: number;
} {
  const silenceThresholdDb = options.silenceThresholdDb ?? DEFAULT_SILENCE_THRESHOLD_DB;
  if (!Number.isFinite(silenceThresholdDb) || silenceThresholdDb > 0) {
    throw new MediaAnalysisError('INVALID_INPUT', '静音阈值必须是不大于 0 的 dBFS 有限数值');
  }
  const minSilenceSeconds = options.minSilenceSeconds ?? DEFAULT_MIN_SILENCE_SECONDS;
  if (!Number.isFinite(minSilenceSeconds) || minSilenceSeconds <= 0) {
    throw new MediaAnalysisError('INVALID_INPUT', '最短静音时长必须是大于 0 秒的有限数值');
  }
  return { silenceThresholdDb, minSilenceSeconds };
}

/**
 * 解析 FFmpeg `silencedetect` 与 `ebur128` 组合输出的纯状态收集器（单遍扫描）。
 */
export interface ParsedAudioLog {
  readonly silences: SilenceRange[];
  readonly integratedLoudnessLufs: number | undefined;
  readonly loudnessRangeLu: number | undefined;
  readonly truePeakDbtp: number | undefined;
}

interface AudioParserState {
  audioCodec: string | undefined;
  lastProgressSeconds: number | undefined;
  openSilenceStartSeconds: number | undefined;
  readonly silences: SilenceRange[];
  summarySection: Ebur128SummarySection;
  integratedLoudnessLufs: number | undefined;
  loudnessRangeLu: number | undefined;
  truePeakDbtp: number | undefined;
}

const EBUR128_SECTION_HEADERS: Readonly<Record<string, Ebur128SummarySection>> = {
  'Integrated loudness:': 'integrated',
  'Loudness range:': 'range',
  'True peak:': 'true_peak',
};

function parseSilenceLine(line: string, state: AudioParserState): boolean {
  const silenceStartMatch =
    /^\[(?:Parsed_)?silencedetect[^\]]*\]\s+silence_start:\s*([-+\d.eE]+)/.exec(line);
  if (silenceStartMatch?.[1]) {
    const startSeconds = Number(silenceStartMatch[1]);
    if (Number.isFinite(startSeconds)) {
      state.openSilenceStartSeconds = Math.max(0, startSeconds);
    }
    return true;
  }

  const silenceEndMatch = /^\[(?:Parsed_)?silencedetect[^\]]*\]\s+silence_end:\s*([-+\d.eE]+)/.exec(
    line,
  );
  if (!silenceEndMatch?.[1]) return false;

  const endSeconds = Number(silenceEndMatch[1]);
  if (Number.isFinite(endSeconds) && state.openSilenceStartSeconds !== undefined) {
    const startTick = secondsToTicks(state.openSilenceStartSeconds);
    const endTick = secondsToTicks(endSeconds);
    if (endTick > startTick) {
      state.silences.push({ startTick, endTick });
    }
    state.openSilenceStartSeconds = undefined;
  }
  return true;
}

function parseEbur128Metric(trimmed: string, state: AudioParserState): void {
  if (state.summarySection === 'integrated') {
    const match = /^I:\s*([+-]?(?:\d+(?:\.\d+)?|inf(?:inity)?))\s+LUFS$/i.exec(trimmed);
    if (match?.[1]) state.integratedLoudnessLufs = parseEbur128Number(match[1]);
    return;
  }
  if (state.summarySection === 'range') {
    const match = /^LRA:\s*([+-]?(?:\d+(?:\.\d+)?|inf(?:inity)?))\s+LU$/i.exec(trimmed);
    if (match?.[1]) state.loudnessRangeLu = parseEbur128Number(match[1]);
    return;
  }
  if (state.summarySection === 'true_peak') {
    const match = /^Peak:\s*([+-]?(?:\d+(?:\.\d+)?|inf(?:inity)?))\s+dBFS$/i.exec(trimmed);
    if (match?.[1]) state.truePeakDbtp = parseEbur128Number(match[1]);
  }
}

function parseEbur128Line(line: string, state: AudioParserState): void {
  if (/\[Parsed_ebur128_\d+ @ [^\]]+\]\s+Summary:/.test(line)) {
    state.summarySection = 'root';
    return;
  }
  if (state.summarySection === 'none') return;

  const trimmed = line.trim();
  const nextSection = EBUR128_SECTION_HEADERS[trimmed];
  if (nextSection) {
    state.summarySection = nextSection;
    return;
  }
  if (trimmed.startsWith('[')) {
    state.summarySection = 'none';
    return;
  }
  parseEbur128Metric(trimmed, state);
}

/** 构造逐行解析器，同时收集静音区间与 EBU R128 汇总响度指标。 */
export function createAudioStderrParser(minSilenceSeconds: number): {
  feedLine: (line: string) => void;
  finalize: () => ParsedAudioLog;
  getAudioCodec: () => string | undefined;
} {
  const state: AudioParserState = {
    audioCodec: undefined,
    lastProgressSeconds: undefined,
    openSilenceStartSeconds: undefined,
    silences: [],
    summarySection: 'none',
    integratedLoudnessLufs: undefined,
    loudnessRangeLu: undefined,
    truePeakDbtp: undefined,
  };

  const feedLine = (line: string) => {
    state.audioCodec ??= extractStreamCodecName(line, 'audio');
    const progressTimeMatch = /\btime=(\d+:\d{2}:\d{2}(?:\.\d+)?)\b/.exec(line);
    const parsedTime = progressTimeMatch?.[1]
      ? parseHmsTimestampSeconds(progressTimeMatch[1])
      : undefined;
    if (parsedTime !== undefined) state.lastProgressSeconds = parsedTime;
    if (parseSilenceLine(line, state)) return;
    parseEbur128Line(line, state);
  };

  const finalize = (): ParsedAudioLog => {
    // 某些编码在音轨尾部持续静音到 EOF 时仅输出 silence_start，未打印 silence_end；按实际输出的音轨末端补全，视频轨可能更长。
    if (state.openSilenceStartSeconds !== undefined) {
      const totalSeconds = state.lastProgressSeconds;
      if (totalSeconds !== undefined && totalSeconds > state.openSilenceStartSeconds) {
        const startTick = secondsToTicks(state.openSilenceStartSeconds);
        const endTick = secondsToTicks(totalSeconds);
        const minSilenceTicks = Math.round(minSilenceSeconds * TICKS_PER_SECOND);
        if (endTick - startTick >= minSilenceTicks && endTick > startTick) {
          state.silences.push({ startTick, endTick });
        }
      }
      state.openSilenceStartSeconds = undefined;
    }

    return {
      silences: state.silences,
      integratedLoudnessLufs: state.integratedLoudnessLufs,
      loudnessRangeLu: state.loudnessRangeLu,
      truePeakDbtp: state.truePeakDbtp,
    };
  };

  return {
    feedLine,
    finalize,
    getAudioCodec: () => state.audioCodec,
  };
}

/**
 * 首遍解码源媒体首条音轨，同时计算静音区间（`silencedetect`）与 EBU R128 响度指标（`ebur128`）。
 *
 * 开启节拍分析时，额外解码非全静音音轨的开头以检测拍速和拍点。
 * 约定：
 * - 默认静音参数为 `-38 dB`、`0.8 秒`，与 `asr-align.ts` 中 `detectSilenceRanges` 保持一致；
 * - 源文件不包含音轨（如纯画面视频或静态图片）时返回 `{ hasAudio: false }`，不抛错；
 * - 源文件存在音轨但编码无法解码或统计失败时抛出明确的 `MediaAnalysisError`，严禁伪装成无音轨。
 */
export async function analyzeAudio(
  ffmpegPath: string,
  sourcePath: string,
  options: AnalyzeAudioOptions = {},
): Promise<AudioAnalysisResult> {
  if (options.signal?.aborted) throw createAbortError(options.signal);
  validateFfmpegAndSource(ffmpegPath, sourcePath);
  const { silenceThresholdDb, minSilenceSeconds } = validateAudioOptions(options);

  const parser = createAudioStderrParser(minSilenceSeconds);
  const filterGraph = `silencedetect=n=${silenceThresholdDb}dB:d=${minSilenceSeconds},ebur128=peak=true:framelog=quiet`;
  const args = [
    ...ANALYSIS_INPUT_ARGS,
    '-i',
    sourcePath,
    '-map',
    '0:a:0',
    '-vn',
    '-af',
    filterGraph,
    '-f',
    'null',
    '-',
  ];

  const runResult = await runFfmpegProcess(ffmpegPath, args, {
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    onStderrLine: parser.feedLine,
  });

  const stderrCombined = `${runResult.stderrHead}\n${runResult.stderrTail}`;
  const audioCodec = parser.getAudioCodec();

  if (runResult.exitCode !== 0) {
    const noAudioStream =
      /^Stream map .* matches no streams/m.test(stderrCombined) && audioCodec === undefined;
    if (noAudioStream) {
      return { hasAudio: false };
    }

    const codecError = detectUnsupportedCodecError(stderrCombined, 'audio', audioCodec);
    if (codecError) throw codecError;
    throw new MediaAnalysisError(
      'FFMPEG_FAILED',
      `FFmpeg 音频统计失败（退出码 ${String(runResult.exitCode)}）：${summarizeFfmpegErrorTail(runResult.stderrTail)}`,
    );
  }

  const parsed = parser.finalize();
  if (
    parsed.integratedLoudnessLufs === undefined ||
    parsed.loudnessRangeLu === undefined ||
    parsed.truePeakDbtp === undefined
  ) {
    const codecError = detectUnsupportedCodecError(stderrCombined, 'audio', audioCodec);
    if (codecError) throw codecError;
    throw new MediaAnalysisError('FFMPEG_FAILED', 'FFmpeg 未输出完整的 EBU R128 响度统计结果');
  }

  const beatGrid =
    options.detectBeats && parsed.truePeakDbtp !== -Infinity
      ? await detectAudioBeats(ffmpegPath, sourcePath, options)
      : undefined;
  return {
    hasAudio: true,
    ...beatGrid,
    silences: parsed.silences,
    integratedLoudnessLufs: parsed.integratedLoudnessLufs,
    loudnessRangeLu: parsed.loudnessRangeLu,
    truePeakDbtp: parsed.truePeakDbtp,
  };
}
