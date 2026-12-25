import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { promisify } from 'node:util';
import { findVerifiedFfmpeg } from '../../infra/media/ffmpeg-bin.js';
import {
  auditExportedAudio,
  probeStreamMetadata,
  type ExportAudioAuditResult,
  type ProbedStreamMeta,
} from './export-audio-audit.js';

export type { ProbedStreamMeta };

const run = promisify(execFile);

export interface ExportVerificationOptions {
  readonly expectedWidthPx?: number | undefined;
  readonly expectedHeightPx?: number | undefined;
  readonly expectedFps?: number | undefined;
  readonly expectAudio?: boolean | undefined;
  readonly targetLufs?: number | undefined;
  /** 为 true 时在片尾 50 ms 未衰减直接硬切时输出告警（默认关闭以兼容合成测试短音）。 */
  readonly checkTailDecay?: boolean | undefined;
  readonly ffmpegPath?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface ExportVerificationResult {
  readonly ok: boolean;
  readonly widthPx?: number | undefined;
  readonly heightPx?: number | undefined;
  readonly fps?: number | undefined;
  /** 主视频流的实际时长，不能用容器总时长代替。 */
  readonly durationSec?: number | undefined;
  /** 主音频流的实际时长，无音轨或无法测量时省略。 */
  readonly audioDurationSec?: number | undefined;
  /** 两条流的时长绝对差，不表示播放时的同步偏移。 */
  readonly durationDriftMs?: number | undefined;
  readonly lufs?: number | undefined;
  readonly truePeakDb?: number | undefined;
  readonly colorTagsOk?: boolean | undefined;
  readonly monoFoldDropDb?: number | undefined;
  readonly tailPeakDb?: number | undefined;
  readonly blackSegments: number;
  readonly sizeBytes: number;
  readonly warnings: string[];
}

interface ParsedVerifyMetrics {
  readonly videoLine: string | undefined;
  readonly widthPx: number | undefined;
  readonly heightPx: number | undefined;
  readonly fps: number | undefined;
  readonly hasAudioStream: boolean;
  readonly durationSec: number | undefined;
  readonly audioDurationSec: number | undefined;
  readonly durationDriftMs: number | undefined;
  readonly lufs: number | undefined;
  readonly truePeakDb: number | undefined;
  readonly blackSegments: number;
}

function parseVideoStreamMeta(stderr: string) {
  const videoLine = /Stream #\d+:\d+[^\n]*Video:[^\n]+/.exec(stderr)?.[0];
  if (!videoLine) return { videoLine, widthPx: undefined, heightPx: undefined, fps: undefined };
  const dim = /,\s*(\d{2,5})x(\d{2,5})(?:\s|,|\[)/.exec(videoLine);
  const fpsMatch = /(\d+(?:\.\d+)?)\s*fps/.exec(videoLine);
  return {
    videoLine,
    widthPx: dim ? Number(dim[1]) : undefined,
    heightPx: dim ? Number(dim[2]) : undefined,
    fps: fpsMatch ? Math.round(Number(fpsMatch[1]) * 100) / 100 : undefined,
  };
}

/** 两次混音与成片复核共用 R128 汇总格式。负无穷代表静音，缺字段才表示探测失败。 */
export function parseLoudnessMetrics(stderr: string) {
  const summaryIdx = stderr.lastIndexOf('Summary:');
  const summary = summaryIdx >= 0 ? stderr.slice(summaryIdx) : stderr;
  const lufsMatch = /\bI:\s*(-?\d+(?:\.\d+)?|-inf)\s*LUFS/.exec(summary);
  const peakMatch = /\bPeak:\s*(-?\d+(?:\.\d+)?|-inf)\s*dBFS/.exec(summary);
  const value = (token: string | undefined) =>
    token === '-inf' ? -Infinity : token === undefined ? undefined : Number(token);
  return {
    lufs: value(lufsMatch?.[1]),
    truePeakDb: value(peakMatch?.[1]),
  };
}

function parseVerifyMetrics(stderr: string, streams: string): ParsedVerifyMetrics {
  const video = parseVideoStreamMeta(stderr);
  const hasAudioStream = /^audio,/m.test(streams) || /Stream #\d+:\d+[^\n]*Audio:/.test(stderr);
  const { lufs, truePeakDb } = parseLoudnessMetrics(stderr);
  const blackSegments = stderr.match(/black_duration:\s*\d+(?:\.\d+)?/g)?.length ?? 0;

  // FFmpeg 的 Duration 和 time= 都可能跟随较长的流。只读 ffprobe 的流级秒数，保留微秒精度。
  const videoSeconds = /^video,(\d+(?:\.\d+)?)/m.exec(streams)?.[1];
  const audioSeconds = /^audio,(\d+(?:\.\d+)?)/m.exec(streams)?.[1];
  const durationSec = videoSeconds === undefined ? undefined : Number(videoSeconds);
  const audioDurationSec = audioSeconds === undefined ? undefined : Number(audioSeconds);
  const durationDriftMs =
    durationSec !== undefined && audioDurationSec !== undefined
      ? Math.round(Math.abs(durationSec - audioDurationSec) * 1_000_000) / 1000
      : undefined;

  return {
    ...video,
    hasAudioStream,
    durationSec,
    audioDurationSec,
    durationDriftMs,
    lufs,
    truePeakDb,
    blackSegments,
  };
}

function collectVideoWarnings(
  metrics: ParsedVerifyMetrics,
  options: ExportVerificationOptions,
): string[] {
  const { videoLine, widthPx, heightPx, fps } = metrics;
  if (!videoLine || widthPx === undefined || heightPx === undefined) {
    return ['未能解析成片视频流尺寸'];
  }
  const warnings: string[] = [];
  if (
    options.expectedWidthPx !== undefined &&
    options.expectedHeightPx !== undefined &&
    (widthPx !== options.expectedWidthPx || heightPx !== options.expectedHeightPx)
  ) {
    warnings.push(
      `实际分辨率 ${widthPx}×${heightPx} 与目标 ${options.expectedWidthPx}×${options.expectedHeightPx} 不一致`,
    );
  }
  if (
    options.expectedFps !== undefined &&
    fps !== undefined &&
    Math.abs(fps - options.expectedFps) > 0.5
  ) {
    warnings.push(`实际帧率 ${fps} fps 与目标 ${options.expectedFps} fps 偏差过大`);
  }
  return warnings;
}

function collectAudioWarnings(
  metrics: ParsedVerifyMetrics,
  options: ExportVerificationOptions,
): string[] {
  const warnings: string[] = [];
  if (options.expectAudio && !metrics.hasAudioStream) {
    warnings.push('预期包含音轨但导出文件未检出音频流');
  }
  const { lufs, truePeakDb } = metrics;
  if (lufs !== undefined && Number.isFinite(lufs)) {
    if (lufs <= -40) {
      warnings.push(`成片响度过低（${lufs.toFixed(1)} LUFS），疑似静音或音轨未混入`);
    } else if (options.targetLufs !== undefined && Math.abs(lufs - options.targetLufs) > 3.5) {
      warnings.push(
        `综合响度 ${lufs.toFixed(1)} LUFS 偏离目标 ${options.targetLufs.toFixed(1)} LUFS 超过 3.5 LU`,
      );
    }
  }
  if (truePeakDb !== undefined && Number.isFinite(truePeakDb) && truePeakDb > -0.2) {
    warnings.push(`音频真峰值 ${truePeakDb.toFixed(1)} dBFS 接近削波上限`);
  }
  return warnings;
}

function collectTimingWarnings(metrics: ParsedVerifyMetrics): string[] {
  const warnings: string[] = [];
  if (metrics.blackSegments > 0) {
    warnings.push(`检出 ${metrics.blackSegments} 处持续 ≥ 0.4 秒的黑场画面`);
  }
  const { durationSec, audioDurationSec, durationDriftMs } = metrics;
  if (durationSec === undefined || (metrics.hasAudioStream && audioDurationSec === undefined)) {
    warnings.push(
      '没能读出成片里画面和音轨各自的时长，音画是否等长没有核对。告诉用户这一项没核对，请用户播放片尾确认声音完整。',
    );
  } else if (
    durationDriftMs !== undefined &&
    durationDriftMs > 100 &&
    audioDurationSec !== undefined
  ) {
    const difference = Number((durationDriftMs / 1000).toFixed(6));
    const lengths = `导出的音轨长 ${audioDurationSec} 秒，画面长 ${durationSec} 秒，相差 ${difference} 秒`;
    warnings.push(
      audioDurationSec < durationSec
        ? lengths +
            '，结尾有一段没有声音轨。重新导出一次；仍不一致就如实告诉用户，并说明是结尾哪一段没有声音。'
        : lengths +
            '，音轨比画面多出一段。重新导出一次；仍不一致就如实告诉用户，片尾多出的声音播放时可能被截掉。',
    );
  }
  return warnings;
}

function collectExtraWarnings(
  probe: ProbedStreamMeta | undefined,
  audioAudit: ExportAudioAuditResult | undefined,
  options: ExportVerificationOptions,
): string[] {
  const warnings: string[] = [];
  if (probe?.colorTagsOk === false) {
    warnings.push(
      `视频流色彩标记不符合有限范围 Rec.709（${probe.colorDetail ?? '未知'}），跨播放器可能出现色偏或发灰`,
    );
  }
  if (audioAudit?.monoFoldDropDb !== undefined && audioAudit.monoFoldDropDb >= 6) {
    warnings.push(
      `立体声在单声道外放时存在明显相位抵消（第 ${audioAudit.monoFoldDropAtSec ?? 0} 秒衰减 ${audioAudit.monoFoldDropDb.toFixed(1)} dB），建议检查配乐或混音`,
    );
  }
  if (options.checkTailDecay && audioAudit?.tailAbrupt) {
    warnings.push(
      `成片片尾音频疑似硬切截断（末 50 ms 峰值 ${audioAudit.tailPeakDb?.toFixed(1) ?? '0.0'} dBFS），建议为结尾底乐或音轨加短淡出`,
    );
  }
  return warnings;
}

/** 探测附加输入：兼容既有 CSV 字符串或包含色彩与音频体检的结构体。 */
export type VerifyProbeInput =
  string | (ProbedStreamMeta & { readonly audioAudit?: ExportAudioAuditResult | undefined });

function optionalVideoTimingFields(metrics: ParsedVerifyMetrics) {
  return {
    ...(metrics.widthPx !== undefined ? { widthPx: metrics.widthPx } : {}),
    ...(metrics.heightPx !== undefined ? { heightPx: metrics.heightPx } : {}),
    ...(metrics.fps !== undefined ? { fps: metrics.fps } : {}),
    ...(metrics.durationSec !== undefined ? { durationSec: metrics.durationSec } : {}),
    ...(metrics.audioDurationSec !== undefined
      ? { audioDurationSec: metrics.audioDurationSec }
      : {}),
    ...(metrics.durationDriftMs !== undefined ? { durationDriftMs: metrics.durationDriftMs } : {}),
  };
}

function optionalQualityFields(
  metrics: ParsedVerifyMetrics,
  probe: ProbedStreamMeta | undefined,
  audioAudit: ExportAudioAuditResult | undefined,
) {
  const { lufs, truePeakDb } = metrics;
  return {
    ...(lufs !== undefined && Number.isFinite(lufs) ? { lufs } : {}),
    ...(truePeakDb !== undefined && Number.isFinite(truePeakDb) ? { truePeakDb } : {}),
    ...(probe?.colorTagsOk !== undefined ? { colorTagsOk: probe.colorTagsOk } : {}),
    ...(audioAudit?.monoFoldDropDb !== undefined
      ? { monoFoldDropDb: audioAudit.monoFoldDropDb }
      : {}),
    ...(audioAudit?.tailPeakDb !== undefined ? { tailPeakDb: audioAudit.tailPeakDb } : {}),
  };
}

/** 流时长来自 ffprobe，画幅、响度与黑场来自 FFmpeg 解码日志，可选附带色彩与相位/尾音体检。 */
export function parseFfmpegVerifyOutput(
  stderr: string,
  sizeBytes: number,
  options: ExportVerificationOptions = {},
  streams: VerifyProbeInput = '',
): ExportVerificationResult {
  const probe = typeof streams === 'string' ? undefined : streams;
  const audioAudit = probe?.audioAudit;
  const metrics = parseVerifyMetrics(
    stderr,
    typeof streams === 'string' ? streams : streams.streamsCsv,
  );
  const warnings = [
    ...collectVideoWarnings(metrics, options),
    ...collectAudioWarnings(metrics, options),
    ...collectTimingWarnings(metrics),
    ...collectExtraWarnings(probe, audioAudit, options),
  ];
  return {
    ok: warnings.length === 0,
    ...optionalVideoTimingFields(metrics),
    ...optionalQualityFields(metrics, probe, audioAudit),
    blackSegments: metrics.blackSegments,
    sizeBytes,
    warnings,
  };
}

function readArtifactSize(filePath: string): number | undefined {
  try {
    return statSync(filePath).size;
  } catch {
    return undefined;
  }
}

function extractStderrFromError(err: unknown): string {
  return err && typeof err === 'object' && 'stderr' in err && typeof err.stderr === 'string'
    ? err.stderr
    : '';
}

/** 导出写盘后立即用随包 LGPL FFmpeg 对真实成片做一次快速核验（画幅、帧率、色彩、响度、相位与黑场）。 */
export async function verifyExportArtifact(
  filePath: string,
  options: ExportVerificationOptions = {},
): Promise<ExportVerificationResult | undefined> {
  const sizeBytes = readArtifactSize(filePath);
  if (sizeBytes === undefined) return undefined;
  if (sizeBytes <= 0) {
    return { ok: false, blackSegments: 0, sizeBytes: 1, warnings: ['导出文件为空（0 字节）'] };
  }
  const ffmpeg = await findVerifiedFfmpeg(options.ffmpegPath, options.signal).catch(
    () => undefined,
  );
  options.signal?.throwIfAborted();
  if (!ffmpeg) return undefined;
  const probed = await probeStreamMetadata(filePath, ffmpeg, options.signal);
  options.signal?.throwIfAborted();
  const audioAudit =
    options.expectAudio === false
      ? undefined
      : await auditExportedAudio(filePath, ffmpeg, options.signal);
  options.signal?.throwIfAborted();
  const probeInput: VerifyProbeInput = { ...probed, audioAudit };

  const args = [
    '-nostdin',
    '-hide_banner',
    '-i',
    filePath,
    '-vf',
    'blackdetect=d=0.4:pix_th=0.05',
    ...(options.expectAudio === false ? ['-an'] : ['-af', 'ebur128=peak=true']),
    '-f',
    'null',
    '-',
  ];
  const query = run(ffmpeg.command, args, {
    windowsHide: true,
    env: ffmpeg.env,
    timeout: 25_000,
    maxBuffer: 4 * 1024 * 1024,
    killSignal: 'SIGKILL',
  });
  const onAbort = () => {
    if (query.child.pid) query.child.kill('SIGKILL');
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const { stderr } = await query;
    return parseFfmpegVerifyOutput(stderr, sizeBytes, options, probeInput);
  } catch (err) {
    options.signal?.throwIfAborted();
    // 解码失败时保留日志中已取得的指标。
    const rawStderr = extractStderrFromError(err);
    return rawStderr.includes('Video:')
      ? parseFfmpegVerifyOutput(rawStderr, sizeBytes, options, probeInput)
      : undefined;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
}
