import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { promisify } from 'node:util';
import { findVerifiedFfmpeg } from '../../infra/media/ffmpeg-bin.js';

const run = promisify(execFile);

export interface ExportVerificationOptions {
  readonly expectedWidthPx?: number | undefined;
  readonly expectedHeightPx?: number | undefined;
  readonly expectedFps?: number | undefined;
  readonly expectAudio?: boolean | undefined;
  readonly targetLufs?: number | undefined;
  readonly ffmpegPath?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface ExportVerificationResult {
  readonly ok: boolean;
  readonly widthPx?: number | undefined;
  readonly heightPx?: number | undefined;
  readonly fps?: number | undefined;
  readonly durationSec?: number | undefined;
  readonly audioDurationSec?: number | undefined;
  readonly durationDriftMs?: number | undefined;
  readonly lufs?: number | undefined;
  readonly truePeakDb?: number | undefined;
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

function parseClockSeconds(hh: string, mm: string, ss: string): number {
  return Math.round((Number(hh) * 3600 + Number(mm) * 60 + Number(ss)) * 1000) / 1000;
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

function parseClockMatch(match: RegExpMatchArray | null | undefined): number | undefined {
  if (!match) return undefined;
  return parseClockSeconds(match[1] ?? '0', match[2] ?? '0', match[3] ?? '0');
}

function parseLoudnessMetrics(stderr: string) {
  const summaryIdx = stderr.lastIndexOf('Summary:');
  const summary = summaryIdx >= 0 ? stderr.slice(summaryIdx) : stderr;
  const lufsMatch = /\bI:\s*(-?\d+(?:\.\d+)?)\s*LUFS/.exec(summary);
  const peakMatch = /\bPeak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/.exec(summary);
  return {
    lufs: lufsMatch ? Number(lufsMatch[1]) : undefined,
    truePeakDb: peakMatch ? Number(peakMatch[1]) : undefined,
  };
}

function parseVerifyMetrics(stderr: string): ParsedVerifyMetrics {
  const durationSec = parseClockMatch(/Duration:\s*(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(stderr));
  const video = parseVideoStreamMeta(stderr);
  const hasAudioStream = /Stream #\d+:\d+[^\n]*Audio:/.test(stderr);
  const { lufs, truePeakDb } = parseLoudnessMetrics(stderr);
  const blackSegments = stderr.match(/black_duration:\s*\d+(?:\.\d+)?/g)?.length ?? 0;

  const timeMatches = [...stderr.matchAll(/time=(\d{2}):(\d{2}):(\d{2}(?:\.\d+)?)/g)];
  const decodedSec = parseClockMatch(timeMatches[timeMatches.length - 1]);
  const audioDurationSec = hasAudioStream ? (decodedSec ?? durationSec) : undefined;
  const durationDriftMs =
    durationSec !== undefined && audioDurationSec !== undefined
      ? Math.round(Math.abs(durationSec - audioDurationSec) * 1000)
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
  if (metrics.durationDriftMs !== undefined && metrics.durationDriftMs > 300) {
    warnings.push(`解码时长与封装时长偏差 ${metrics.durationDriftMs} ms`);
  }
  return warnings;
}

/** 从 FFmpeg `blackdetect + ebur128` 标准错误日志解析实文件画幅、时长、响度与黑场信息。 */
export function parseFfmpegVerifyOutput(
  stderr: string,
  sizeBytes: number,
  options: ExportVerificationOptions = {},
): ExportVerificationResult {
  const metrics = parseVerifyMetrics(stderr);
  const warnings = [
    ...collectVideoWarnings(metrics, options),
    ...collectAudioWarnings(metrics, options),
    ...collectTimingWarnings(metrics),
  ];
  const { lufs, truePeakDb } = metrics;
  return {
    ok: warnings.length === 0,
    ...(metrics.widthPx !== undefined ? { widthPx: metrics.widthPx } : {}),
    ...(metrics.heightPx !== undefined ? { heightPx: metrics.heightPx } : {}),
    ...(metrics.fps !== undefined ? { fps: metrics.fps } : {}),
    ...(metrics.durationSec !== undefined ? { durationSec: metrics.durationSec } : {}),
    ...(metrics.audioDurationSec !== undefined
      ? { audioDurationSec: metrics.audioDurationSec }
      : {}),
    ...(metrics.durationDriftMs !== undefined ? { durationDriftMs: metrics.durationDriftMs } : {}),
    ...(lufs !== undefined && Number.isFinite(lufs) ? { lufs } : {}),
    ...(truePeakDb !== undefined && Number.isFinite(truePeakDb) ? { truePeakDb } : {}),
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

/** 导出写盘后立即用随包 LGPL FFmpeg 对真实成片做一次快速核验（画幅、帧率、响度与黑场）。 */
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
  if (!ffmpeg) return undefined;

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
    return parseFfmpegVerifyOutput(stderr, sizeBytes, options);
  } catch (err) {
    options.signal?.throwIfAborted();
    // 若成片本身无音轨导致 -af ebur128 报错，降级为纯视频流核验再试一次。
    const rawStderr = extractStderrFromError(err);
    return rawStderr.includes('Video:')
      ? parseFfmpegVerifyOutput(rawStderr, sizeBytes, options)
      : undefined;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
}
